// 边界情况：工程文件损坏、原版被移动、plugins 无法写入、特殊的名字、游戏服务器崩溃、同时修改同一个工程。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditor } from '../src/server/app.js';
import { openInstall } from '../src/server/install.js';
import { buildPlugin, writePlugin, ExportError, fsReason } from '../src/server/exporter.js';
import { ProjectStore } from '../src/server/projects.js';
import { GameServer } from '../src/server/gameServer.js';
import { setNumber, parseAuthors, PROJECT_FORMAT } from '../src/core/project.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));
let tmp;

before(() => {
  // 带中文和空格的路径：许多用户名为中文
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), '卫戍 边界 '));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

function copyGame(name) {
  const dir = path.join(tmp, name);
  fs.cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

async function editorFor(gameDir, dataName) {
  const editor = await createEditor({ dataDir: path.join(tmp, dataName), gameDir, port: 0, gamePort: 0 });
  const base = `http://127.0.0.1:${editor.port}`;
  const call = async (method, route, body) => {
    const res = await fetch(`${base}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { editor, call };
}

test('工程文件：坏掉的、格式不认识的列出来但不删，旧格式挪到 _old，其他工程照常显示', async () => {
  const store = new ProjectStore(path.join(tmp, 'data-broken'));
  const good = store.create({ name: '好的', gameVersion: 'demo@B' });
  fs.writeFileSync(path.join(store.dir, 'aaaa0001.json'), `{"format": ${PROJECT_FORMAT}, "id": "aaaa0001", "name": "写了一半`);
  fs.writeFileSync(path.join(store.dir, 'aaaa0002.json'), JSON.stringify({ format: 99, id: 'aaaa0002' }));
  fs.writeFileSync(path.join(store.dir, 'aaaa0003.json'), JSON.stringify({ format: PROJECT_FORMAT, id: 'aaaa0003', name: '没有改动清单' }));
  fs.writeFileSync(path.join(store.dir, 'aaaa0004.json'), JSON.stringify({ format: 1, id: 'aaaa0004', name: '旧工程', changes: [] }));
  fs.writeFileSync(path.join(store.dir, 'notes.txt'), '不是工程');
  const { projects, broken, retired } = store.scan();
  assert.deepEqual(projects.map((p) => p.id), [good.id]);
  assert.deepEqual(broken.map((b) => b.file).sort(), ['aaaa0001.json', 'aaaa0002.json', 'aaaa0003.json']);
  // 1.0.0 之前的工程不迁移：移走，不删除
  assert.deepEqual(retired, ['旧工程']);
  assert.ok(fs.existsSync(path.join(store.dir, '_old', 'aaaa0004.json')));
  assert.ok(!fs.existsSync(path.join(store.dir, 'aaaa0004.json')));
  assert.deepEqual(store.scan().retired, []);
  assert.deepEqual(store.retired, ['旧工程']);
  assert.match(broken.find((b) => b.file === 'aaaa0001.json').reason, /不是完整的 JSON/);
  assert.match(broken.find((b) => b.file === 'aaaa0002.json').reason, /格式 99/);
  assert.ok(fs.existsSync(path.join(store.dir, 'aaaa0001.json')), '坏文件没有被删');
  // 不合法的 id 不会拼出其他路径
  assert.throws(() => store.get('../config'), /不合法/);
});

test('接口：坏掉的工程文件出现在 state 里；打开坏工程给出原因', async () => {
  const game = copyGame('game-state');
  const { editor, call } = await editorFor(game, 'data-state');
  try {
    fs.writeFileSync(path.join(tmp, 'data-state', 'projects', 'bbbb0001.json'), 'not json');
    const r = await call('GET', 'state');
    assert.equal(r.body.brokenProjects.files[0].file, 'bbbb0001.json');
    assert.equal((await call('POST', 'projects/open', { id: 'bbbb0001' })).status, 500);
    assert.equal((await call('POST', 'projects/open', { id: '../../x' })).status, 500);
  } finally {
    await editor.close();
  }
});

test('原版被挪走：导出、启动游戏、开房都给白话提示，不在原来的位置建文件夹', async () => {
  const game = copyGame('game-moved');
  const { editor, call } = await editorFor(game, 'data-moved');
  try {
    await call('POST', 'projects', { name: '挪走测试' });
    await call('POST', 'change', { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1500 });
    fs.renameSync(game, `${game}-挪走了`);
    let r = await call('GET', 'state');
    assert.equal(r.body.install.missing, true);
    r = await call('POST', 'export');
    assert.equal(r.status, 409);
    assert.match(r.body.error, /找不到原版/);
    assert.equal(fs.existsSync(game), false, '没有在原来的位置凭空建出文件夹');
    r = await call('POST', 'game/start');
    assert.equal(r.status, 409);
    assert.match(r.body.error, /找不到原版/);
    r = await call('POST', 'room/start', { id: 'lan' });
    assert.equal(r.status, 409);
    // 浏览和修改数值不受影响（数据已读入）
    r = await call('GET', 'list?kind=enemy');
    assert.equal(r.status, 200);
    // 换回原版
    fs.renameSync(`${game}-挪走了`, game);
    r = await call('GET', 'state');
    assert.equal(r.body.install.missing, false);
  } finally {
    await editor.close();
  }
});

test('换成另一份原版后，打开用了不存在的游戏版本的工程会说明原因', async () => {
  const game = copyGame('game-a');
  const other = copyGame('game-b');
  // 第二份原版只有 demo 一个游戏版本
  fs.writeFileSync(
    path.join(other, 'shared', 'versions.js'),
    `export const LOBBY_DEFAULT_VERSION = 'demo';\nexport const VERSIONS = [{ id: 'demo', season: 'demo', family: 'covenant', label: '演示上半', roomModes: ['solo'], dir: '' }];\n`,
  );
  const { editor, call } = await editorFor(game, 'data-switch');
  try {
    let r = await call('POST', 'projects', { name: 'B 版本的工程', gameVersion: 'demo@B' });
    const id = r.body.project.id;
    await call('POST', 'projects/close');
    r = await call('POST', 'install', { dir: other });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.install.versions.map((v) => v.id), ['demo']);
    r = await call('POST', 'projects/open', { id });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /在当前选择的原版中不存在/);
    assert.match(r.body.error, /换版本/);
    // 在工程列表中直接切换到这份原版中有的版本：预览、切换，切换后即打开
    r = await call('GET', `project/version-preview?id=${id}&to=demo`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.from.known, false);
    assert.equal(r.body.to.label, '演示上半');
    r = await call('POST', 'project/version', { id, to: 'demo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.project.id, id);
    assert.equal(r.body.project.gameVersion, 'demo');
  } finally {
    await editor.close();
  }
});

test('换游戏版本：先预览（新冒出来的问题、两期官方值不一样的改动），换过去什么都不删、换回来一样；拷贝是另一个工程、另一个插件 id', async () => {
  const game = copyGame('game-version');
  // demo 版本：训练假人生命 800（demo@B 为 1000），没有进阶短剑
  const edit = (file, fn) => {
    const f = path.join(game, 'data', `${file}.json`);
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    fn(t);
    fs.writeFileSync(f, JSON.stringify(t));
  };
  edit('enemies', (t) => { t.enemy_dummy.stats.maxHp = 800; });
  edit('items', (t) => { delete t.item_demo_b; });
  const { editor, call } = await editorFor(game, 'data-version');
  try {
    let r = await call('POST', 'projects', { name: '换版本', gameVersion: 'demo@B' });
    const { id, pluginId } = r.body.project;
    const labelOf = (v) => r.body.install.versions.find((x) => x.id === v).label;
    const [A, B] = [labelOf('demo'), labelOf('demo@B')];
    assert.equal((await call('POST', 'change', { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1500 })).status, 200);
    r = await call('POST', 'change', { file: 'items', id: 'item_demo_b', path: ['price'], value: 7 });
    assert.equal(r.status, 200, JSON.stringify(r.body));

    r = await call('GET', 'project/version-preview?to=demo');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.from.label, r.body.to.label, r.body.changes], [B, A, 2]);
    assert.ok(r.body.problems.some((x) => /item_demo_b/.test(x.message)), JSON.stringify(r.body.problems));
    assert.deepEqual(r.body.officialDiffs.map((x) => [x.name, x.from, x.to, x.value]), [['训练假人', 1000, 800, 1500]]);
    assert.deepEqual(r.body.fixed, []);
    // 预览不做任何修改
    assert.equal((await call('GET', 'state')).body.project.gameVersion, 'demo@B');

    // 切换后：两处改动都保留，目标版本没有的一条在导出检查中报告为问题
    r = await call('POST', 'project/version', { to: 'demo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.project.id, r.body.project.gameVersion, r.body.project.gameVersionLabel, r.body.project.changes], [id, 'demo', A, 2]);
    r = await call('GET', 'project/version-preview?to=demo@B');
    assert.equal(r.body.problems.length, 0);
    assert.ok(r.body.fixed.some((x) => /item_demo_b/.test(x.message)), '换回去问题就没了');
    // 换回后：与原来一致
    r = await call('POST', 'project/version', { to: 'demo@B' });
    assert.deepEqual([r.body.project.gameVersion, r.body.project.changes], ['demo@B', 2]);
    r = await call('GET', 'changes');
    assert.deepEqual(r.body.rows.map((x) => x.value).sort(), [1500, 7]);
    // 已是该版本、不存在该版本
    r = await call('POST', 'project/version', { to: 'demo@B' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /已经是/);
    assert.equal((await call('POST', 'project/version', { to: 'nope' })).status, 400);
    assert.equal((await call('GET', 'project/version-preview?to=nope')).status, 400);

    // 拷贝：新工程、新插件 id，打开的是拷贝；原工程不变
    r = await call('POST', 'project/version', { to: 'demo', copy: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const copy = r.body.project;
    assert.notEqual(copy.id, id);
    assert.notEqual(copy.pluginId, pluginId);
    assert.deepEqual([copy.name, copy.gameVersion, copy.changes], [`换版本（${A}）`, 'demo', 2]);
    const orig = r.body.projects.find((x) => x.id === id);
    assert.deepEqual([orig.gameVersion, orig.changes, orig.pluginId], ['demo@B', 2, pluginId]);
    // 拷贝与原工程分别修改
    await call('POST', 'change', { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1600 });
    r = await call('POST', 'projects/open', { id });
    r = await call('GET', 'changes');
    assert.ok(r.body.rows.some((x) => x.value === 1500));
    // 同一版本也可以拷贝（原样复制一份），可以自行命名
    r = await call('POST', 'project/version', { to: 'demo@B', copy: true, name: '再来一份' });
    assert.deepEqual([r.body.project.name, r.body.project.gameVersion], ['再来一份', 'demo@B']);
    assert.equal(new Set(r.body.projects.map((x) => x.pluginId)).size, 3, '三个工程的插件 id 都不一样');
  } finally {
    await editor.close();
  }
});

test('导出：plugins 写不进去时说明原因，原来导出的插件不动；中途失败不留半个插件', async (t) => {
  const game = copyGame('game-ro');
  const inst = await openInstall(game);
  const store = new ProjectStore(path.join(tmp, 'data-ro'));
  let p = store.create({ name: '只读测试', gameVersion: 'demo@B' });
  p = setNumber(p, { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1500 }, 1000);
  const dir = writePlugin(p, inst, buildPlugin(p, inst));
  const before = fs.readFileSync(path.join(dir, 'data', 'patch.json'), 'utf8');

  // 写入中途出错：模拟一个无法写入的文件
  const p2 = setNumber(p, { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 2000 }, 1000);
  const built = buildPlugin(p2, inst);
  built.files['data/bad\0name.json'] = 'x';
  assert.throws(() => writePlugin(p2, inst, built), (e) => e instanceof ExportError && e.code === 'EXPORT_WRITE' && /原来导出的插件没有动/.test(e.message));
  assert.equal(fs.readFileSync(path.join(dir, 'data', 'patch.json'), 'utf8'), before, '旧插件还在');
  assert.deepEqual(fs.readdirSync(inst.pluginsDir).filter((n) => n.startsWith('_sp-editor')), [], '没有留下临时文件夹');

  // 再次正常导出：替换为新内容，不留临时文件夹
  writePlugin(p2, inst, buildPlugin(p2, inst));
  assert.match(fs.readFileSync(path.join(dir, 'data', 'patch.json'), 'utf8'), /2000/);
  assert.deepEqual(fs.readdirSync(inst.pluginsDir).filter((n) => n.startsWith('_sp-editor')), []);

  assert.match(fsReason(Object.assign(new Error('x'), { code: 'ENOSPC' })), /磁盘满了/);
  assert.match(fsReason(Object.assign(new Error('x'), { code: 'EACCES' })), /没有写入权限/);

  if (process.platform === 'win32' || process.getuid?.() === 0) {
    t.diagnostic('Windows 和 root 下只读权限不生效，跳过只读文件夹的部分');
    return;
  }
  fs.chmodSync(inst.pluginsDir, 0o555);
  try {
    assert.throws(() => writePlugin(p, inst, buildPlugin(p, inst)), (e) => e.code === 'EXPORT_WRITE' && /没有写入权限/.test(e.message));
    assert.match(fs.readFileSync(path.join(dir, 'data', 'patch.json'), 'utf8'), /2000/, '旧插件还在');
  } finally {
    fs.chmodSync(inst.pluginsDir, 0o755);
  }
});

test('名字：很长、带 emoji、带 HTML 和换行的名字原样保存，导出的 README 不会被撑坏', async () => {
  const game = copyGame('game-names');
  const { editor, call } = await editorFor(game, 'data-names');
  try {
    const weird = '<img src=x onerror=alert(1)> 拉特兰🍦\n第二行 '.repeat(20);
    let r = await call('POST', 'projects', { name: weird });
    assert.equal(r.status, 200);
    r = await call('POST', 'project', { name: '  ', description: '' });
    assert.equal(r.body.project.name, weird.trim(), '空名字不覆盖原来的名字');
    r = await call('POST', 'project', { authors: '🍦 冰淇淋, , 🍦 冰淇淋, ' + 'x'.repeat(200) });
    assert.deepEqual(r.body.project.authors, ['🍦 冰淇淋', 'x'.repeat(80)]);
    assert.equal(parseAuthors(Array.from({ length: 40 }, (_, i) => `a${i}`).join(',')).length, 16);
    r = await call('POST', 'project', { pluginId: 'a' });
    assert.equal(r.status, 400, '太短的插件 id');
    r = await call('POST', 'project', { pluginId: 'x'.repeat(33) });
    assert.equal(r.status, 400, '太长的插件 id');
    r = await call('POST', 'project', { pluginId: '../evil' });
    assert.equal(r.status, 400);
    r = await call('POST', 'project', { pluginVersion: '1.0' });
    assert.equal(r.status, 400);
    r = await call('POST', 'project', { homepage: 'https://example.com/有 空格' });
    assert.equal(r.status, 400);
    // 请求过大：服务器拒收（客户端可能先看到连接被断开），之后照常工作
    const big = await fetch(`http://127.0.0.1:${editor.port}/api/project`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description: 'x'.repeat(1_100_000) }) }).then(
      (res) => res.status,
      () => 'reset',
    );
    assert.ok(big === 413 || big === 'reset', String(big));
    assert.notEqual((await call('GET', 'state')).body.project.description.length, 1_100_000);
    // 损坏的 JSON
    const bad = await fetch(`http://127.0.0.1:${editor.port}/api/project`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
    assert.ok(bad.status >= 400 && bad.status < 600);
    assert.equal((await call('GET', 'state')).status, 200, '坏请求之后服务还活着');
  } finally {
    await editor.close();
  }
});

test('同时改同一个工程（两个窗口）：两边的改动都留下，后改的同一项覆盖先改的', async () => {
  const game = copyGame('game-two');
  const { editor, call } = await editorFor(game, 'data-two');
  try {
    await call('POST', 'projects', { name: '两个窗口' });
    const a = call('POST', 'change', { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1500 });
    const b = call('POST', 'change', { file: 'bands', id: 'band_demo', path: ['buffs', 0, 'bb', 'atk'], value: 0.3 });
    const c = call('POST', 'project', { authors: '窗口二' });
    await Promise.all([a, b, c]);
    let r = await call('GET', 'changes');
    assert.equal(r.body.rows.length, 2);
    r = await call('GET', 'state');
    assert.deepEqual(r.body.project.authors, ['窗口二']);
    await Promise.all([
      call('POST', 'change', { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1600 }),
      call('POST', 'change', { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1700 }),
    ]);
    r = await call('GET', 'record?kind=enemy&id=enemy_dummy');
    assert.equal(r.body.fields.find((f) => f.key === 'stats.maxHp' || f.path.join('.') === 'stats.maxHp').value, 1700);
  } finally {
    await editor.close();
  }
});

test('游戏服务器：启动后崩溃时标成出错并保留输出；原版里没有启动脚本时也说清楚', async () => {
  // 模拟原版：scripts/launch.mjs 启动一个响应 /healthz 的服务器，一段时间后自行崩溃
  const root = path.join(tmp, 'crash-game');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'scripts', 'launch.mjs'),
    `import http from 'node:http';
const s = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, app: '0.4.2', content: 'x' })); });
s.listen(Number(process.env.PORT), '127.0.0.1', () => console.log('listening'));
setTimeout(() => { console.error('boom: out of memory'); process.exit(7); }, 1500);
`,
  );
  const port = await new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const game = new GameServer({ port });
  await game.start(root);
  await game.settled;
  assert.equal(game.info().status, 'running');
  for (let i = 0; i < 100 && game.info().status === 'running'; i++) await new Promise((r) => setTimeout(r, 50));
  const info = game.info();
  assert.equal(info.status, 'error');
  assert.match(info.error, /意外退出（退出码 7）/);
  assert.ok(info.log.some((l) => /boom/.test(l)), '保留了最后的输出');
  // 出错后可以再次启动
  await game.start(root);
  await game.settled;
  assert.equal(game.info().status, 'running');
  await game.stop();
  assert.equal(game.info().status, 'stopped');

  // 既没有启动脚本，也没有 server/index.js
  const empty = path.join(tmp, 'empty-game');
  fs.mkdirSync(empty, { recursive: true });
  const g2 = new GameServer({ port });
  await g2.start(empty);
  await g2.settled;
  for (let i = 0; i < 100 && g2.info().status === 'starting'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(g2.info().status, 'error');
});
