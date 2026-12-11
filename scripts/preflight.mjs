// 联机预检：在本机实际开启一次 Cloudflare 免注册隧道，从公网绕回，检查朋友会经过的每一段路径。
//
//   node scripts/preflight.mjs --game <原版目录> [--data <数据目录>] [--keep]
//
// 检查：隧道获得链接、编辑器自身的健康检查、首页和游戏代码可以下载（同时测量速度）、
// WebSocket 可以升级、插件工作室和写操作被屏蔽、朋友建议页可以打开并提交建议。
// 结束后关闭隧道和游戏。默认使用临时数据目录，不影响日常使用的工程和设置。
// 注意：检查期间游戏会在一个随机的公网链接上暴露一两分钟。
import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createEditor } from '../src/server/app.js';

const { values } = parseArgs({
  options: {
    game: { type: 'string' },
    data: { type: 'string' },
    keep: { type: 'boolean', default: false },
    'game-port': { type: 'string', default: '3060' },
  },
});
if (!values.game) {
  console.error('用法：node scripts/preflight.mjs --game <原版目录>');
  process.exit(2);
}

const dataDir = values.data ? path.resolve(values.data) : fs.mkdtempSync(path.join(os.tmpdir(), 'sp-preflight-'));
const results = [];
const step = (ok, name, detail = '') => {
  results.push({ ok, name, detail });
  console.log(`${ok ? '✔' : '✘'} ${name}${detail ? `：${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// trycloudflare 的新域名刚生成时，本机 DNS 常常尚未收录（甚至缓存了“不存在”），因此与编辑器一样查询公共 DNS
const resolver = new dns.promises.Resolver();
resolver.setServers(['1.1.1.1', '8.8.8.8']);
const lookup = (host, options, cb) => {
  resolver.resolve4(host).then(
    (list) => (options?.all ? cb(null, list.map((address) => ({ address, family: 4 }))) : cb(null, list[0], 4)),
    (err) => cb(err),
  );
};

/** 经公网发送请求。返回状态码、头、正文和用时。 */
function request(url, { method = 'GET', headers = {}, body = null, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const req = https.request(url, { method, headers, lookup, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), ms: Date.now() - t0 }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('超时')));
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

/** WebSocket 升级：只检查能否获得 101。 */
function upgrade(url) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      lookup,
      timeout: 30_000,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': Buffer.from(String(Math.random())).toString('base64').slice(0, 24).padEnd(24, '=') },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('timeout', () => req.destroy(new Error('超时')));
    req.on('error', reject);
    req.end();
  });
}

/** 原版 public/ 中一个 2–8 MB 的文件，用于测量速度。 */
function largeAsset(gameDir) {
  const root = path.join(gameDir, 'public');
  const stack = [root];
  let seen = 0;
  while (stack.length && seen < 20000) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of entries) {
      seen++;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) stack.push(full);
      else if (d.isFile()) {
        const size = fs.statSync(full).size;
        if (size > 2 * 1048576 && size < 8 * 1048576) return { url: `/${path.relative(root, full).split(path.sep).map(encodeURIComponent).join('/')}`, size };
      }
    }
  }
  return null;
}

const editor = await createEditor({ dataDir, gameDir: path.resolve(values.game), port: 0, gamePort: Number(values['game-port']) });
const api = async (method, route, body) => {
  const res = await fetch(`${editor.url.replace(/\/editor\/?$/, '')}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json();
  if (!res.ok) throw new Error(`${route}：${out.error ?? res.status}`);
  return out;
};

let exitCode = 0;
try {
  if (!editor.install) throw new Error('打不开原版目录');
  await api('POST', 'projects', { name: '联机预检' });
  await api('POST', 'room/guests', { on: true });

  const t0 = Date.now();
  await api('POST', 'room/start', { id: 'cloudflare' });
  let e;
  for (;;) {
    e = (await api('GET', 'room')).entrances.find((x) => x.id === 'cloudflare');
    if (e.state === 'running' && e.health) break;
    if (e.state === 'error') throw new Error(`隧道没开起来：${e.error}\n${e.log.join('\n')}`);
    if (Date.now() - t0 > 180_000) throw new Error(`三分钟还没开好（现在是 ${e.state}${e.waiting ? `，${e.waiting}` : ''}）`);
    await sleep(1000);
  }
  const base = e.urls[0].replace(/\/+$/, '');
  step(true, '隧道拿到公网链接', `${Math.round((Date.now() - t0) / 1000)} 秒`);
  step(!!e.health.ok, '编辑器从公网访问自己', e.health.ok ? `${e.health.ms} ms` : e.health.error);

  const home = await request(`${base}/`);
  step(home.status === 200 && /<html/i.test(home.body.toString()), '游戏首页', `HTTP ${home.status}，${home.ms} ms`);

  // 测量速度：首页引用的脚本和样式（朋友首次进入时需要下载的内容的一小部分）
  const refs = [...home.body.toString().matchAll(/(?:src|href)="(\/[^"?#]+\.(?:js|css))"/g)].map((m) => m[1]).slice(0, 8);
  let bytes = 0;
  const t1 = Date.now();
  for (const ref of refs) {
    const r = await request(`${base}${ref}`);
    if (r.status === 200) bytes += r.body.length;
  }
  const secs = (Date.now() - t1) / 1000;
  step(bytes > 0, '游戏代码经隧道下载', `${refs.length} 个文件 ${(bytes / 1024).toFixed(0)} KB，${secs.toFixed(1)} 秒${secs > 0 ? `（约 ${((bytes * 8) / secs / 1e6).toFixed(1)} Mbit/s）` : ''}`);

  // 再获取一个几 MB 的素材测量实际上传速度：朋友首次进房需要下载几十 MB，主要取决于此
  const big = largeAsset(path.resolve(values.game));
  if (big) {
    const r = await request(`${base}${big.url}`, { timeoutMs: 120_000 });
    const mbit = (r.body.length * 8) / (r.ms / 1000) / 1e6;
    step(r.status === 200 && r.body.length === big.size, '大文件经隧道下载', `${(big.size / 1048576).toFixed(1)} MB，${(r.ms / 1000).toFixed(1)} 秒，约 ${mbit.toFixed(1)} Mbit/s；按这个速度，朋友第一次进房下 50 MB 约 ${Math.ceil((50 * 8) / mbit / 60)} 分钟`);
  }

  const ws = await upgrade(`${base}/ws`);
  step(ws === 101, 'WebSocket（对局通信）', `HTTP ${ws}`);

  const studio = await request(`${base}/studio/`);
  step(studio.status === 404, '插件工作室挡在外面', `HTTP ${studio.status}`);
  const post = await request(`${base}/api/anything`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  step(post.status === 405, '写操作挡在外面', `HTTP ${post.status}`);

  const page = await request(`${base}/editor/`);
  step(page.status === 200, '朋友建议页', `HTTP ${page.status}`);
  const view = JSON.parse((await request(`${base}/editor/api/view`)).body.toString());
  step(view.open === true && view.project?.name === '联机预检', '建议页看到工程');
  const sent = await request(`${base}/editor/api/suggest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: view.project.id, name: '预检', target: { kind: 'general' }, text: '这是联机预检发的测试建议。' }),
  });
  const state = await api('GET', 'state');
  step(sent.status === 200 && state.project.pending === 1, '建议进了待批准', `HTTP ${sent.status}，待批准 ${state.project.pending}`);

  const traffic = (await api('GET', 'room')).traffic;
  step(true, '入口流量统计', JSON.stringify(traffic.entrances?.cloudflare?.bytes ?? traffic.bytes ?? traffic));

  await api('POST', 'room/stop', { id: 'cloudflare' });
  let gone = false;
  for (let i = 0; i < 10 && !gone; i++) {
    await sleep(1500);
    gone = await request(`${base}/`, { timeoutMs: 8000 }).then((r) => r.status >= 500, () => true);
  }
  step(gone, '关掉入口后链接失效');
} catch (err) {
  step(false, '预检中断', err instanceof Error ? err.message : String(err));
} finally {
  await editor.close();
  if (!values.data && !values.keep) fs.rmSync(dataDir, { recursive: true, force: true });
  const bad = results.filter((r) => !r.ok);
  console.log(bad.length ? `\n${bad.length} 项没通过。` : '\n全部通过。');
  exitCode = bad.length ? 1 : 0;
}
process.exit(exitCode);
