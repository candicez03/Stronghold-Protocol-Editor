import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openInstall, InstallError } from '../src/server/install.js';
import { Catalog } from '../src/server/catalog.js';
import { createEditor } from '../src/server/app.js';
import { buildPlugin, writePlugin, ownedBy, ExportError } from '../src/server/exporter.js';
import { ProjectStore } from '../src/server/projects.js';
import { setNumber } from '../src/core/project.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));
let tmp;
let game;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-test-'));
  game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('openInstall：读取版本列表，跳过没有数据的版本', async () => {
  const inst = await openInstall(game);
  assert.deepEqual(inst.versions.map((v) => v.id), ['demo', 'demo@B']);
  assert.equal(inst.defaultVersion, 'demo@B');
  assert.equal(inst.appRange, '>=0.4.0 <0.5.0');
  assert.equal(inst.table('demo@B', 'bonds').testShip.name, '测试盟约');
});

test('openInstall：不是原版的文件夹给出中文原因', async () => {
  await assert.rejects(openInstall(path.join(tmp, 'nope')), (e) => e instanceof InstallError && e.code === 'INSTALL_MISSING');
  await assert.rejects(openInstall(tmp), (e) => e.code === 'INSTALL_NOT_GAME');
  const other = path.join(tmp, 'old');
  fs.cpSync(FIXTURE, other, { recursive: true });
  fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: 'stronghold-protocol-alliance', version: '0.3.3' }));
  await assert.rejects(openInstall(other), (e) => e.code === 'INSTALL_VERSION' && /0\.3\.3/.test(e.message));
});

test('Catalog：列表、搜索和详情', async () => {
  const inst = await openInstall(game);
  const cat = new Catalog(inst, 'demo@B');
  assert.deepEqual(cat.list('item').map((r) => r.name), ['测试短剑', '测试短剑（进阶）']);
  assert.equal(cat.list('band', '稳扎').length, 1);
  assert.equal(cat.list('band', '没有这个').length, 0);
  assert.equal(cat.heading('garrison', 'garrison_demo_a', inst.table('demo@B', 'garrisons').garrison_demo_a).name, '甲的特质');
  const bond = cat.detail('bond', 'testShip');
  assert.deepEqual(bond.bond.members.map((m) => m.name), ['甲', '乙']);
});

test('导出：写入 plugins/，不覆盖别人的插件', async () => {
  const inst = await openInstall(game);
  const store = new ProjectStore(path.join(tmp, 'data-export'));
  let p = store.create({ name: '导出测试', gameVersion: 'demo@B' });
  p = setNumber(p, { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1500 }, 1000);
  const built = buildPlugin(p, inst);
  assert.equal(built.manifest.versions[0], 'demo@B');
  assert.deepEqual(built.manifest.permissions, ['data.patch']);
  assert.deepEqual(JSON.parse(built.files['data/patch.json']).ops, [{ op: 'set', file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1500 }]);
  // 未填写作者：许可证使用默认值，不写 authors，提示前往工程设置
  assert.equal(built.manifest.license, 'CC-BY-4.0');
  assert.equal(built.manifest.authors, undefined);
  assert.ok(built.warnings.some((w) => w.key === 'settings|authors'));
  assert.match(built.files['README.md'], /作者和维护者 \| （未填写）/);
  // 只修改数值的插件不带脚本，放入 plugins/ 即可使用，不提沙箱
  assert.match(built.files['README.md'], /## 安装/);
  assert.doesNotMatch(built.files['README.md'], /sandbox/);
  const signed = buildPlugin({ ...p, authors: ['小明', 'xiaohong'], license: 'CC0-1.0', homepage: 'https://example.com/me' }, inst);
  assert.deepEqual(signed.manifest.authors, ['小明', 'xiaohong']);
  assert.equal(signed.manifest.license, 'CC0-1.0');
  assert.equal(signed.manifest.homepage, 'https://example.com/me');
  assert.ok(!signed.warnings.some((w) => w.key === 'settings|authors'));
  assert.match(signed.files['README.md'], /作者和维护者 \| 小明、xiaohong/);
  assert.match(signed.files['README.md'], /许可证 \| CC0-1\.0/);
  assert.match(signed.files['README.md'], /请到 https:\/\/example\.com\/me 联系作者/);
  assert.match(signed.files['README.md'], /请勿反馈到原版仓库/);
  const dir = writePlugin(p, inst, built);
  assert.ok(ownedBy(dir, p.id));
  assert.ok(fs.existsSync(path.join(dir, 'plugin.json')));
  // 再次导出可以覆盖自身的插件
  writePlugin(p, inst, built);
  // 不覆盖他人的同名插件
  const q = { ...p, id: 'other123' };
  assert.throws(() => writePlugin(q, inst, buildPlugin(q, inst)), (e) => e instanceof ExportError && e.code === 'EXPORT_OCCUPIED');
});

test('编辑器服务：建工程、改数值、看改动清单', async () => {
  const editor = await createEditor({ dataDir: path.join(tmp, 'data-api'), gameDir: game, port: 0 });
  const base = `http://127.0.0.1:${editor.port}`;
  const call = async (method, route, body) => {
    const res = await fetch(`${base}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  try {
    let r = await call('GET', 'state');
    assert.equal(r.body.install.defaultVersion, 'demo@B');
    assert.equal(r.body.project, null);
    r = await call('GET', 'list?kind=bond');
    assert.equal(r.status, 409);
    r = await call('POST', 'projects', { name: '接口测试' });
    assert.equal(r.body.project.name, '接口测试');
    r = await call('GET', 'list?kind=band');
    assert.deepEqual(r.body.rows.map((x) => x.name), ['测试策略']);
    r = await call('POST', 'change', { file: 'bands', id: 'band_demo', path: ['buffs', 0, 'bb', 'atk'], value: 0.3 });
    assert.equal(r.status, 200);
    const atk = r.body.record.fields.find((f) => f.bbKey === 'atk');
    assert.equal(atk.changed, true);
    assert.deepEqual(atk.mentions, ['20%']);
    assert.equal(r.body.state.project.changes, 1);
    r = await call('POST', 'change', { file: 'bands', id: 'band_demo', replace: { from: '+20%', to: '+30%' } });
    assert.match(r.body.record.descriptions[0].text, /\+30%/);
    assert.deepEqual(r.body.record.fields.find((f) => f.bbKey === 'atk').mentions, []);
    r = await call('GET', 'changes');
    assert.equal(r.body.rows.length, 2);
    r = await call('POST', 'change', { file: 'bands', id: 'band_demo', path: ['nope'], value: 1 });
    assert.equal(r.status, 400);
    r = await call('POST', 'project', { pluginId: 'Bad Id' });
    assert.equal(r.status, 400);
    // 作者、许可证、反馈地址
    r = await call('GET', 'state');
    assert.deepEqual(r.body.project.authors, []);
    assert.equal(r.body.project.license, 'CC-BY-4.0');
    r = await call('POST', 'project', { authors: ' 小明，xiaohong、小明 ', license: ' ', homepage: 'https://example.com/me' });
    assert.deepEqual(r.body.project.authors, ['小明', 'xiaohong']);
    assert.equal(r.body.project.license, 'CC-BY-4.0');
    assert.equal(r.body.project.homepage, 'https://example.com/me');
    r = await call('POST', 'project', { homepage: 'javascript:alert(1)' });
    assert.equal(r.status, 400);
    r = await call('POST', 'project', { license: 'x'.repeat(101) });
    assert.equal(r.status, 400);
    // 只接受本机地址（fetch 不允许修改 Host，因此使用 http.request）
    const status = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: editor.port, path: '/api/state', headers: { host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(status, 403);
    // 网页文件和第三方模块
    assert.equal((await fetch(`${base}/editor/`)).status, 200);
    assert.equal((await fetch(`${base}/editor/vendor/preact.mjs`)).status, 200);
    assert.equal((await fetch(`${base}/editor/../package.json`)).status, 404);
  } finally {
    await editor.close();
  }
});
