// 安装包冒烟测试：启动打包好的桌面应用，模拟用户走一遍最常用的流程。
//
//   node scripts/smoke-app.mjs --app <应用的可执行文件> --game <原版目录> [--expect-version x.y.z]
//
// 检查：应用能启动、编辑器页面能打开、版本号正确、能识别原版；新建工程、修改一个数值、导出并通过原版检查
// （打包后的检查子进程能运行）；再导出一个脚本插件（召唤物 + 寒风），通过原版进入房间时的检查（在沙箱子进程中试运行脚本，
// 需要使用安装包自带的真正的 Node 才能通过）；用自带的 Node 启动原版游戏服务器并打开游戏；停止游戏；关闭应用。
// 数据目录放在带中文和空格的临时文件夹中。导出的测试插件最后会被删除。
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

/** @type {string[]} */
const pluginDirs = [];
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
  if (exported.dir) pluginDirs.push(exported.dir);
  if (!exported.ok) throw new Error(`导出没有通过原版检查：${JSON.stringify(exported.problems ?? exported, null, 2)}`);
  const readme = fs.readFileSync(path.join(exported.dir, 'README.md'), 'utf8');
  if (!readme.includes('smoke-test')) throw new Error('插件 README 里没有作者');
  step('导出并通过原版检查（打包后的检查子进程能运行）');

  // 脚本插件：新召唤物 + 新盟约（2 人档召唤一个、触发寒风）
  await call('POST', 'projects', { name: '冒烟测试 脚本' });
  await call('POST', 'project', { authors: 'smoke-test', license: 'CC0-1.0' });
  const summon = (await call('POST', 'newsummon', { init: {} })).view.summon;
  await call('POST', 'newsummon/update', { key: summon.key, patch: { name: '冒烟机', style: 'melee', stats: { maxHp: 1000, atk: 100 } } });
  const opts = await call('GET', 'newbond/options');
  const bond = (await call('POST', 'newbond', { init: {} })).view.bond;
  await call('POST', 'newbond/update', {
    key: bond.key,
    patch: {
      name: '冒烟测试', thresholds: [1, 2], members: [opts.shop[0].charId],
      effects: [{ tier: 2, kind: 'summon', summon: summon.key, count: 1 }, { tier: 2, kind: 'coldWind', interval: 2, duration: 1 }],
    },
  });
  const scripted = await call('POST', 'export');
  if (scripted.dir) pluginDirs.push(scripted.dir);
  if (!scripted.script) throw new Error('这个插件应该是脚本插件');
  if (!scripted.ok) throw new Error(`脚本插件没有通过原版检查（含进房间时的检查）：${JSON.stringify(scripted.problems ?? scripted, null, 2)}`);
  step('脚本插件导出，通过进房间时的检查（沙箱子进程能运行）');

  await call('POST', 'game/start');
  const g = await waitFor('游戏服务器启动', async () => {
    const info = await call('GET', 'game');
    if (info.status === 'error') throw new Error(`游戏服务器出错：${info.error}\n${(info.log ?? []).join('\n')}`);
    return info.status === 'running' ? info : null;
  }, 240_000);
  const home = await fetch(g.url.replace('localhost', '127.0.0.1'));
  if (home.status !== 200) throw new Error(`游戏首页：HTTP ${home.status}`);
  step(`游戏服务器启动，首页能打开（${g.url}）`);
  if (g.runtimeWarning || !/安装包自带的 Node/.test(g.runtime ?? '')) throw new Error(`游戏应该用安装包自带的 Node 运行，实际是：${g.runtime}`);
  step(`游戏用的是${g.runtime}`);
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
  for (const dir of pluginDirs) if (path.basename(dir).startsWith('edit-')) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(failed ? '\n冒烟测试没通过。' : '\n冒烟测试通过。');
process.exit(failed ? 1 : 0);
