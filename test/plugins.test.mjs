// 插件管理：列出、删除（移到 _removed）、恢复、彻底删除；游戏运行时交给原版的插件工作室。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { PluginShelf, parseRemovedName, stamp, REMOVED_DIR } from '../src/server/plugins.js';
import { MARKER } from '../src/server/exporter.js';
import { createEditor } from '../src/server/app.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));
let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-plugins-test-'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function makePlugins(name) {
  const dir = path.join(tmp, name, 'plugins');
  const plugin = (id, manifest, readme) => {
    fs.mkdirSync(path.join(dir, id, 'data'), { recursive: true });
    if (manifest) fs.writeFileSync(path.join(dir, id, 'plugin.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(dir, id, 'data', 'x.json'), '{"a":1}');
    if (readme) fs.writeFileSync(path.join(dir, id, 'README.md'), readme);
  };
  plugin('marathon', { id: 'marathon', name: { zh: '马拉松模式', en: 'Marathon' }, version: '0.2.0', class: 'content', authors: ['小明'], license: 'CC-BY-4.0', versions: ['demo@B'], app: '>=0.4.0 <0.5.0' });
  plugin('edit-abc12345', { id: 'edit-abc12345', name: { zh: '拉特兰盟约' }, version: '0.1.0', class: 'script' }, `# 拉特兰盟约\n\n<!-- ${MARKER}abc12345 -->\n`);
  plugin('broken', null);
  plugin('_template', { id: '_template' });
  fs.mkdirSync(path.join(dir, 'Bad_Name'));
  fs.writeFileSync(path.join(dir, 'README.md'), 'readme');
  fs.writeFileSync(path.join(dir, '.studio-key'), 'k'.repeat(22));
  fs.symlinkSync(path.join(dir, 'marathon'), path.join(dir, 'linked'));
  return dir;
}

function shelfFor(dir, o = {}) {
  return new PluginShelf({
    pluginsDir: () => dir,
    gameInfo: async () => o.game ?? { status: 'stopped' },
    versionLabel: (id) => (id === 'demo@B' ? '演示 B' : null),
    projectName: (id) => (id === 'abc12345' ? '拉特兰盟约' : null),
    reveal: o.reveal ?? (() => {}),
    fetchImpl: o.fetchImpl ?? fetch,
  });
}

test('移走的文件夹名：和原版一样是 <id>-<UTC 时间>', () => {
  const s = stamp(new Date(Date.UTC(2026, 11, 8, 17, 5, 9, 42)));
  assert.equal(s, '20261208-170509-042');
  assert.deepEqual(parseRemovedName(`edit-abc12345-${s}`), { id: 'edit-abc12345', removedAt: '2026-12-08T17:05:09.042Z' });
  assert.deepEqual(parseRemovedName(`marathon-${s}-2`), { id: 'marathon', removedAt: '2026-12-08T17:05:09.042Z' });
  assert.equal(parseRemovedName('marathon'), null);
  assert.equal(parseRemovedName(`../x-${s}`), null);
});

test('列出插件：读 plugin.json，认出本编辑器做的，跳过模板、文件、符号链接和不合法的名字', async () => {
  const dir = makePlugins('list');
  const out = await shelfFor(dir).list();
  assert.deepEqual(out.plugins.map((p) => p.id).sort(), ['broken', 'edit-abc12345', 'marathon']);
  const m = out.plugins.find((p) => p.id === 'marathon');
  assert.equal(m.name, '马拉松模式');
  assert.equal(m.kind, '内容');
  assert.deepEqual(m.authors, ['小明']);
  assert.equal(m.license, 'CC-BY-4.0');
  assert.deepEqual(m.versions, [{ id: 'demo@B', label: '演示 B' }]);
  assert.ok(m.size > 0);
  assert.equal(m.editor, null);
  const mine = out.plugins.find((p) => p.id === 'edit-abc12345');
  assert.deepEqual(mine.editor, { projectId: 'abc12345', projectName: '拉特兰盟约' });
  assert.equal(mine.kind, '脚本');
  assert.equal(out.plugins.find((p) => p.id === 'broken').problem, '没有 plugin.json');
  assert.deepEqual(out.removed, []);
  assert.equal(out.gameRunning, false);
});

test('删除、恢复、彻底删除；不合法的名字和符号链接都拒绝', async () => {
  const dir = makePlugins('remove');
  const shelf = shelfFor(dir);
  const out = await shelf.remove('marathon');
  assert.equal(out.via, 'disk');
  assert.match(out.to, /^_removed\/marathon-\d{8}-\d{6}-\d{3}$/);
  assert.equal(fs.existsSync(path.join(dir, 'marathon')), false);
  const entry = out.to.split('/')[1];
  assert.ok(fs.existsSync(path.join(dir, REMOVED_DIR, entry, 'data', 'x.json')));
  const listed = await shelf.list();
  assert.equal(listed.removed[0].entry, entry);
  assert.equal(listed.removed[0].name, '马拉松模式');

  // 删除后又出现了同名插件：不能恢复覆盖它
  fs.mkdirSync(path.join(dir, 'marathon'));
  await assert.rejects(shelf.restore(entry), (e) => e.status === 409 && /已存在名为 marathon/.test(e.message));
  fs.rmdirSync(path.join(dir, 'marathon'));
  const back = await shelf.restore(entry);
  assert.equal(back.restored, 'marathon');
  assert.ok(fs.existsSync(path.join(dir, 'marathon', 'plugin.json')));

  // 同一时刻删除两次也不会重名
  const a = await shelf.remove('marathon');
  fs.cpSync(path.join(dir, REMOVED_DIR, a.to.split('/')[1]), path.join(dir, 'marathon'), { recursive: true });
  const b = await shelf.remove('marathon');
  assert.notEqual(a.to, b.to);
  shelf.purge(a.to.split('/')[1]);
  assert.equal(fs.existsSync(path.join(dir, a.to)), false);
  assert.ok(fs.existsSync(path.join(dir, b.to)));

  for (const id of ['../marathon', '_template', 'Bad_Name', 'a/b', '', 'linked', 'missing']) {
    await assert.rejects(shelf.remove(id), (e) => e.status === 400 || e.status === 404, id);
  }
  assert.ok(fs.existsSync(path.join(dir, '_template', 'plugin.json')));
  assert.throws(() => shelf.purge('../../etc-20261208-170509-042'), (e) => e.status === 400 || e.status === 404);
  assert.throws(() => shelf.purge('marathon'), (e) => e.status === 400);
  await assert.rejects(shelf.restore('nothing-20261208-170509-042'), (e) => e.status === 404);
});

test('在文件夹中显示：只显示插件、删掉的那一份或 plugins 文件夹本身', async () => {
  const dir = makePlugins('show');
  const shown = [];
  const shelf = shelfFor(dir, { reveal: (p) => shown.push(p) });
  await shelf.show({ id: 'marathon' });
  await shelf.show();
  assert.deepEqual(shown, [path.join(dir, 'marathon'), dir]);
  await assert.rejects(shelf.show({ id: '../x' }), (e) => e.status === 400);
});

test('游戏在运行时：通过原版的插件工作室删除，正在被房间使用的拒绝', async () => {
  const dir = makePlugins('studio');
  const seen = [];
  const studio = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    seen.push({ url: req.url, key: req.headers['x-sp-studio'], body: JSON.parse(body) });
    const id = JSON.parse(body).ids[0];
    res.writeHead(200, { 'content-type': 'application/json' });
    if (id === 'marathon') res.end(JSON.stringify({ removed: [], refused: [{ id, error: 'PLUGIN_STUDIO_IN_USE', params: { rooms: 'ABCD' } }] }));
    else res.end(JSON.stringify({ removed: [{ id, to: `_removed/${id}-20261208-170509-042` }], refused: [] }));
  });
  await new Promise((r) => studio.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${studio.address().port}/`;
  try {
    const shelf = shelfFor(dir, { game: { status: 'running', url } });
    await assert.rejects(shelf.remove('marathon'), (e) => e.status === 409 && /房间 ABCD/.test(e.message));
    const out = await shelf.remove('edit-abc12345');
    assert.equal(out.via, 'studio');
    assert.equal(out.to, '_removed/edit-abc12345-20261208-170509-042');
    assert.equal(seen[0].url, '/studio/api/plugins/remove');
    assert.equal(seen[0].key, 'k'.repeat(22));
    assert.deepEqual(seen[1].body, { ids: ['edit-abc12345'] });
    // 编辑器自身未移动文件夹（由工作室处理）
    assert.ok(fs.existsSync(path.join(dir, 'marathon')));

    // 没有密钥或无法连接工作室：提示用户先停止游戏
    fs.rmSync(path.join(dir, '.studio-key'));
    await assert.rejects(shelf.remove('broken'), (e) => e.status === 409 && /先停止游戏/.test(e.message));
    fs.writeFileSync(path.join(dir, '.studio-key'), 'k'.repeat(22));
    await assert.rejects(shelfFor(dir, { game: { status: 'running', url: 'http://127.0.0.1:1/' } }).remove('broken'), (e) => e.status === 409 && /先停止游戏/.test(e.message));
  } finally {
    await new Promise((r) => studio.close(r));
  }
});

test('编辑器接口：导出的插件出现在列表里，可以删除和恢复', async () => {
  const game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
  const shown = [];
  // 游戏端口使用一个空闲端口（开发者本机正运行游戏时，默认的 3000 会被误认为“游戏正在运行”）
  const gamePort = await new Promise((resolve) => {
    const s = http.createServer().listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });
  const editor = await createEditor({ dataDir: path.join(tmp, 'data'), gameDir: game, port: 0, gamePort, reveal: (p) => shown.push(p) });
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  try {
    const st = await call('POST', 'projects', { name: '插件管理', gameVersion: 'demo@B' });
    const pluginId = st.project.pluginId;
    fs.mkdirSync(path.join(game, 'plugins', pluginId), { recursive: true });
    fs.writeFileSync(path.join(game, 'plugins', pluginId, 'plugin.json'), JSON.stringify({ id: pluginId, name: { zh: '插件管理' }, version: '0.1.0', class: 'content' }));
    fs.writeFileSync(path.join(game, 'plugins', pluginId, 'README.md'), `<!-- ${MARKER}${st.project.id} -->`);
    const list = await call('GET', 'plugins');
    const row = list.plugins.find((p) => p.id === pluginId);
    assert.equal(row.editor.projectName, '插件管理');
    await call('POST', 'plugins/show', { id: pluginId });
    assert.deepEqual(shown, [path.join(game, 'plugins', pluginId)]);
    const removed = await call('POST', 'plugins/remove', { id: pluginId });
    assert.equal(removed.plugins.some((p) => p.id === pluginId), false);
    assert.equal(removed.removed[0].id, pluginId);
    const restored = await call('POST', 'plugins/restore', { entry: removed.removed[0].entry });
    assert.ok(restored.plugins.some((p) => p.id === pluginId));
    await assert.rejects(call('POST', 'plugins/remove', { id: '../../x' }), (e) => e.status === 400);
  } finally {
    await editor.close();
  }
});
