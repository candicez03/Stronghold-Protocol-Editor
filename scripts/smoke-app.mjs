// 安装包冒烟测试：启动打包好的桌面应用，像用户一样走一遍最常用的路。
//
//   node scripts/smoke-app.mjs --app <应用的可执行文件> --game <原版目录> [--expect-version x.y.z]
//
// 检查：应用能启动、编辑器页面能打开、版本号对、认得原版；新建工程、改一个数值、导出并通过原版检查
// （打包后的检查子进程能跑）；启动原版游戏服务器并能打开游戏；停止游戏；关掉应用。
// 数据目录放在带中文和空格的临时文件夹里。导出的测试插件最后会删掉。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    app: { type: 'string' },
    game: { type: 'string' },
    'expect-version': { type: 'string' },
    port: { type: 'string', default: '3199' },
  },
});
if (!values.app || !values.game) {
  console.error('用法：node scripts/smoke-app.mjs --app <可执行文件> --game <原版目录>');
  process.exit(2);
}

const port = Number(values.port);
const base = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), '卫戍 冒烟 '));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];
const step = (msg) => console.log(`✔ ${msg}`);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(values.app, [`--data=${dataDir}`, `--game=${path.resolve(values.game)}`, `--port=${port}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
for (const s of [app.stdout, app.stderr]) s.on('data', (d) => log.push(String(d)));
let exited = null;
app.on('exit', (code, signal) => (exited = { code, signal }));

async function call(method, route, body) {
  const res = await fetch(`${base}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json();
  if (!res.ok) throw new Error(`${method} ${route}：HTTP ${res.status} ${out.error ?? ''}`);
  return out;
}

async function waitFor(what, fn, ms) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    if (exited) throw new Error(`应用退出了（${exited.signal ?? exited.code}），${what}`);
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await sleep(1000);
  }
  throw new Error(`等了 ${ms / 1000} 秒：${what}${last instanceof Error ? `（${last.message}）` : ''}`);
}

function killApp() {
  if (exited) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {}
  } else app.kill('SIGTERM');
}

let pluginDir = null;
let failed = false;
try {
  let state = await waitFor('编辑器启动', () => call('GET', 'state'), 120_000);
  step(`应用启动，编辑器版本 ${state.editorVersion}`);
  if (values['expect-version']) {
    if (state.editorVersion !== values['expect-version']) throw new Error(`版本号是 ${state.editorVersion}，应该是 ${values['expect-version']}`);
    step('版本号对');
  }
  if (!state.install) throw new Error(`没认出原版：${state.installError ?? ''}`);
  step(`认出原版 ${state.install.appVersion}，${state.install.versions.length} 个游戏版本`);

  const page = await fetch(`${base}/editor/`);
  const html = await page.text();
  if (page.status !== 200 || !html.includes('<script')) throw new Error(`编辑器页面打不开：HTTP ${page.status}`);
  for (const file of ['main.js', 'style.css', 'vendor/preact.mjs']) {
    const r = await fetch(`${base}/editor/${file}`);
    if (r.status !== 200) throw new Error(`页面文件 ${file}：HTTP ${r.status}`);
  }
  step('编辑器页面和它的文件都能打开');

  state = await call('POST', 'projects', { name: '冒烟测试 🍦' });
  await call('POST', 'project', { authors: 'smoke-test', license: 'CC0-1.0' });
  const list = await call('GET', 'list?kind=enemy');
  let changed = false;
  for (const row of list.rows.slice(0, 20)) {
    const rec = await call('GET', `record?kind=enemy&id=${encodeURIComponent(row.id)}`);
    const field = rec.fields?.find((f) => typeof f.value === 'number' && f.value > 0 && !f.readonly);
    if (!field) continue;
    await call('POST', 'change', { file: rec.file, id: row.id, path: field.path, value: Math.round(field.value * 1.5) || field.value + 1 });
    changed = true;
    break;
  }
  if (!changed) throw new Error('找不到能改的敌人数值');
  step('新建工程、改了一个数值');

  const exported = await call('POST', 'export');
  pluginDir = exported.dir ?? null;
  if (!exported.ok) throw new Error(`导出没有通过原版检查：${JSON.stringify(exported.problems ?? exported, null, 2)}`);
  const readme = fs.readFileSync(path.join(pluginDir, 'README.md'), 'utf8');
  if (!readme.includes('smoke-test')) throw new Error('插件 README 里没有作者');
  step('导出并通过原版检查（打包后的检查子进程能运行）');

  await call('POST', 'game/start');
  const g = await waitFor('游戏服务器启动', async () => {
    const info = await call('GET', 'game');
    if (info.status === 'error') throw new Error(`游戏服务器出错：${info.error}\n${(info.log ?? []).join('\n')}`);
    return info.status === 'running' ? info : null;
  }, 240_000);
  const home = await fetch(g.url.replace('localhost', '127.0.0.1'));
  if (home.status !== 200) throw new Error(`游戏首页：HTTP ${home.status}`);
  step(`游戏服务器启动，首页能打开（${g.url}）`);
  await call('POST', 'game/stop');
  await waitFor('游戏服务器停止', async () => (await call('GET', 'game')).status === 'stopped', 30_000);
  step('游戏服务器停止');
} catch (err) {
  failed = true;
  console.error(`✘ ${err instanceof Error ? err.message : err}`);
  console.error('--- 应用输出 ---');
  console.error(log.join('').slice(-6000));
} finally {
  killApp();
  await sleep(1500);
  if (pluginDir && path.basename(pluginDir).startsWith('edit-')) fs.rmSync(pluginDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(failed ? '\n冒烟测试没通过。' : '\n冒烟测试通过。');
process.exit(failed ? 1 : 0);
