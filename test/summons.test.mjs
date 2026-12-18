import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addSummon, updateSummon, normalizeSummon, buildSummons, summonRecordId, ATTACK_STYLES, rangeGrid, checkSummon, RANGE_PRESETS, RANGE_FAR, summonFromToken } from '../src/core/summons.js';
import { addBond, updateBond, buildBonds } from '../src/core/bonds.js';
import { simScript } from '../src/core/script.js';
import { newProject } from '../src/core/project.js';
import { openInstall } from '../src/server/install.js';
import { buildPlugin } from '../src/server/exporter.js';
import { createEditor } from '../src/server/app.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));
const ICON = fs.readFileSync(new URL('./fixtures/icon.png', import.meta.url)).toString('base64');

test('normalizeSummon：属性夹在范围里，不攻击的召唤物攻击力是 0', () => {
  const s = normalizeSummon({ key: 's1', name: 'x', style: 'wall', stats: { maxHp: 999999, atk: 500, bat: 0.01, res: 'x' } });
  assert.equal(s.stats.maxHp, 50000);
  assert.equal(s.stats.atk, 0);
  assert.equal(s.stats.bat, 0.2);
  assert.equal(s.stats.res, 0);
  assert.equal(normalizeSummon({ key: 's1', style: 'nope' }).style, 'melee');
});

test('攻击范围：自己画的格子去重排序、编辑器外的去掉；往右延伸的行一直到地图尽头；没画用攻击方式的默认范围', () => {
  const s = normalizeSummon({ key: 's1', name: 'x', style: 'ranged', range: { cells: [[0, 1], [0, 1], [-9, 0], [1, 2], [0, 'x']], far: [0, 0, 99] } });
  assert.deepEqual(s.range, { cells: [[0, 1], [1, 2]], far: [0] });
  const g = rangeGrid(s);
  assert.deepEqual(g.slice(0, 2), [[0, 1], [1, 2]]);
  assert.deepEqual(g.at(-1), [0, RANGE_FAR]);
  assert.equal(g.length, 2 + RANGE_FAR - 9);
  assert.deepEqual(rangeGrid(normalizeSummon({ key: 's1', name: 'x', style: 'ranged' })), ATTACK_STYLES.ranged.record.rangeGrid);
  // 不攻击的召唤物没有攻击范围
  assert.equal(normalizeSummon({ key: 's1', name: 'x', style: 'wall', range: { cells: [[0, 1]], far: [] } }).range, null);
  // 空范围提醒
  const empty = normalizeSummon({ key: 's1', name: 'x', style: 'melee', range: { cells: [], far: [] }, look: { ref: 'a' } });
  assert.match(checkSummon(empty, { looks: { a: 1 } }).warnings.map((w) => w.message).join(), /攻击范围为空/);
  // 记录中写入的就是该范围
  const p = updateSummon(addSummon({ pluginId: 'p' }, { name: '机枪' }).project, 's1', { style: 'ranged', range: RANGE_PRESETS.find((x) => x.id === 'row').range });
  const out = buildSummons(p, { looks: {} });
  assert.deepEqual(out.entries[0].value.rangeGrid, rangeGrid(p.summons[0]));
  assert.equal(out.entries[0].value.rangeGrid.length, RANGE_FAR + 1);
  // 恢复默认
  assert.equal(updateSummon(p, 's1', { range: null }).summons[0].range, null);
});

test('buildSummons：完整的召唤物记录，借用官方外观只写引用，上传的图片进插件', () => {
  let p = newProject({ id: 'p', name: 't', pluginId: 'my-plugin', gameVersion: 'v' });
  const a = addSummon(p, {});
  p = updateSummon(a.project, a.summon.key, { name: '冰淇淋机', style: 'arts', stats: { maxHp: 4000 }, look: { ref: 'token_demo' } });
  const b = addSummon(p, {});
  p = updateSummon(b.project, b.summon.key, { name: '第二个', look: { png: ICON } });
  const out = buildSummons(p, { looks: { token_demo: {} } });
  assert.deepEqual(out.problems, []);
  const [first, second] = out.entries;
  assert.equal(first.id, summonRecordId('my-plugin', 's1'));
  assert.equal(first.value.kind, 'summon');
  assert.equal(first.value.dmgType, 'arts');
  assert.equal(first.value.stats.maxHp, 4000);
  assert.deepEqual(first.value.assets, { avatar: 'token_demo', spine: 'token_demo' });
  assert.equal(first.value.variants, undefined);
  assert.deepEqual(second.value.assets, { avatar: second.id, spine: second.id });
  assert.deepEqual(out.looks, { [second.id]: { avatar: 'assets/summons/s2.png' } });
  assert.equal(out.pngs['assets/summons/s2.png'], ICON);
  // 尚未选择外观：提醒
  const c = addSummon(p, {});
  assert.ok(buildSummons(c.project, { looks: {} }).warnings.some((w) => /外观/.test(w.message)));
});

test('新盟约的召唤物和寒风效果 → 脚本规则；脚本里写着这些规则', () => {
  let p = newProject({ id: 'p', name: 't', pluginId: 'my-plugin', gameVersion: 'v' });
  const s = addSummon(p, {});
  p = updateSummon(s.project, s.summon.key, { name: '冰淇淋机', style: 'ranged' });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '拉特兰', thresholds: [3, 6], members: ['char_a'],
    effects: [{ tier: 2, kind: 'summon', summon: 's1', count: 2 }, { tier: 2, kind: 'coldWind', interval: 8, duration: 3 }],
  });
  const tables = { chess: { a1: { chessId: 'a1', charId: 'char_a', tier: 1, bonds: [] } }, backups: {}, items: {}, bonds: {} };
  const out = buildBonds(p, tables);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.script.summons, [{ bond: 'bond_x_my_plugin_b1', tier: 2, core: false, token: 'token_x_my_plugin_s1', count: 2, ranged: true, place: 'near', grow: null }]);
  assert.deepEqual(out.script.winds, [{ bond: 'bond_x_my_plugin_b1', tier: 2, interval: 8, duration: 3 }]);
  assert.match(out.entries[0].value.desc, /战斗开始时，场上出现2个“冰淇淋机”/);
  const src = simScript(out.script);
  assert.match(src, /export default function setup\(sp\)/);
  assert.match(src, /"token": "token_x_my_plugin_s1"/);
  // 不含原版沙箱词法检查拒绝的任何写法
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const bad of [/\bDate\b/, /Math\.random/, /localeCompare/, /\*\*/, /\beval\b/, /\bimport\(/, /\brequire\b/, /globalThis/, /\bprocess\b/]) assert.doesNotMatch(code, bad);
  // 召唤物删除后，相关效果变为问题
  const broken = updateBond(p, 'b1', { effects: [{ tier: 2, kind: 'summon', summon: 'gone', count: 1 }] });
  assert.ok(buildBonds(broken, tables).problems.some((x) => /召唤物/.test(x.message)));
});

let tmp;
let game;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-summons-'));
  game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('导出：有召唤物出场时插件是 script 类型，带 sim/index.js 和 sim.code 权限', async () => {
  const inst = await openInstall(game);
  let p = newProject({ id: 'e1', name: '导出', pluginId: 'my-plugin', gameVersion: 'demo@B' });
  const s = addSummon(p, {});
  p = updateSummon(s.project, s.summon.key, { name: '冰淇淋机', look: { png: ICON } });
  let built = buildPlugin(p, inst);
  // 只有召唤物、没有盟约使用它：不需要脚本
  assert.equal(built.manifest.class, 'content');
  assert.deepEqual(built.manifest.assets, { tokens: { token_x_my_plugin_s1: { avatar: 'assets/summons/s1.png' } } });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, { name: '拉特兰', thresholds: [2], members: ['char_a'], effects: [{ tier: 1, kind: 'summon', summon: 's1', count: 1 }] });
  built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  assert.equal(built.manifest.class, 'script');
  assert.deepEqual(built.manifest.entry, { sim: 'sim/index.js' });
  assert.equal(built.manifest.permissions[0], 'sim.code');
  assert.ok(built.files['sim/index.js'].includes('token_x_my_plugin_s1'));
  assert.equal(JSON.parse(built.files['data/records.json']).entries.map((e) => e.file).join(','), 'bonds,tokens');
});

test('接口：新建召唤物、列表、被盟约用着时不能删', async () => {
  const editor = await createEditor({ dataDir: path.join(tmp, 'data-api'), gameDir: game, port: 0 });
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  try {
    await call('POST', 'projects', { name: '召唤物接口', gameVersion: 'demo@B' });
    const opts = await call('GET', 'newsummon/options');
    assert.deepEqual(opts.styles.map((x) => x.id), Object.keys(ATTACK_STYLES));
    const created = await call('POST', 'newsummon', {});
    const key = created.view.summon.key;
    let out = await call('POST', 'newsummon/update', { key, patch: { name: '冰淇淋机', stats: { atk: 777 } } });
    assert.equal(out.view.summon.stats.atk, 777);
    assert.equal(out.view.summon.stats.maxHp, 3000);
    const list = await call('GET', 'list?kind=token');
    assert.equal(list.rows[0].id, `new:${key}`);
    const bond = await call('POST', 'newbond', {});
    out = await call('POST', 'newbond/update', { key: bond.view.bond.key, patch: { effects: [{ tier: 1, kind: 'summon', summon: key, count: 1 }] } });
    assert.deepEqual(out.view.summons, [{ key, name: '冰淇淋机', skill: null, thumb: null }]);
    await assert.rejects(call('POST', 'newsummon/remove', { key }), (e) => e.status === 409 && /仍在使用/.test(e.message));
    const view = await call('GET', `newsummon?key=${key}`);
    assert.equal(view.usedBy.length, 1);
    await call('POST', 'newbond/remove', { key: bond.view.bond.key });
    out = await call('POST', 'newsummon/remove', { key });
    assert.equal(out.state.project.changes, 0);
  } finally {
    await editor.close();
  }
});

test('借用官方外观时读入官方召唤物的属性、攻击方式和攻击范围', () => {
  const ranged = summonFromToken({ stats: { maxHp: 1200, atk: 350, def: 80, res: 10, blockCnt: 0, bat: 1.6 }, attackKind: 'ranged', dmgType: 'arts', rangeGrid: [[0, 0], [0, 1], [0, 15], [-1, 1]] });
  assert.deepEqual(ranged.stats, { maxHp: 1200, atk: 350, def: 80, res: 10, blockCnt: 0, bat: 1.6 });
  assert.equal(ranged.style, 'arts');
  assert.deepEqual(ranged.range, { cells: [[-1, 1], [0, 0], [0, 1]], far: [0] }, '超出编辑器的行记为延伸到地图尽头');
  assert.equal(summonFromToken({ stats: { atk: 200 }, attackKind: 'ranged', dmgType: 'phys', rangeGrid: [] }).style, 'ranged');
  assert.deepEqual(summonFromToken({ stats: { atk: 200 }, position: 'MELEE', rangeGrid: [] }).range, null, '没有范围时用攻击方式的默认范围');
  const wall = summonFromToken({ stats: { maxHp: 3000, atk: 0, blockCnt: 0 }, attackKind: 'melee', rangeGrid: [[0, 0]] });
  assert.deepEqual([wall.style, wall.range, wall.stats.atk], ['wall', null, 0], '攻击力为 0 时不攻击');
  assert.equal(wall.stats.bat, 1.2, '缺少的属性用默认值');
  assert.equal(summonFromToken(null), null);
  assert.equal(summonFromToken({ name: '没有属性' }), null);
});
