import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  addBond, updateBond, removeBond, newBond, normalizeBond, checkBond, buildBonds, describeBond, bondRecordId, pngProblem,
} from '../src/core/bonds.js';
import { newProject } from '../src/core/project.js';
import { openInstall } from '../src/server/install.js';
import { buildPlugin } from '../src/server/exporter.js';
import { createEditor } from '../src/server/app.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));

/** 与测试数据对应的一份官方数据。 */
function tables() {
  return {
    chess: {
      a1: { chessId: 'a1', charId: 'char_a', tier: 1, isDiy: false, bonds: ['testShip'] },
      a2: { chessId: 'a2', charId: 'char_a', isDiy: false, isGolden: true, bonds: ['testShip'] },
      b1: { chessId: 'b1', charId: 'char_b', tier: 1, isDiy: false, bonds: [] },
      d1: { chessId: 'd1', charId: null, isDiy: true, bonds: [] },
    },
    backups: { units: { char_c: {} }, diy: { operators: { char_c: { name: '丙' }, char_d: { name: '丁' } } } },
    items: { item_x: { name: '短剑' } },
    bonds: { testShip: { name: '测试盟约' } },
    icons: { lateranoShip: '/assets/bond/lateranoShip.png' },
  };
}

function project(bond) {
  const p = newProject({ id: 'p1', name: 't', pluginId: 'my-plugin', gameVersion: 'v' });
  const { project: q, bond: b } = addBond(p, {});
  return updateBond(q, b.key, bond);
}

const LATERANO = {
  name: '拉特兰',
  thresholds: [3, 6],
  members: ['char_a'],
  diyMembers: ['char_c', 'char_d'],
  effects: [
    { tier: 1, kind: 'stat', stat: 'atkPct', value: 0.2 },
    { tier: 2, kind: 'funds', value: 2 },
    { tier: 2, kind: 'item', item: 'item_x', round: 5 },
  ],
  icon: { ref: 'lateranoShip' },
};

test('新盟约：key 不重复，id 带插件命名空间', () => {
  const a = newBond([]);
  const b = newBond([a]);
  assert.notEqual(a.key, b.key);
  assert.equal(bondRecordId('my-plugin', 'b1'), 'bond_x_my_plugin_b1');
  assert.match(bondRecordId('my-plugin', 'b1'), /^bond_x_my_plugin_[A-Za-z0-9_-]+$/);
});

test('normalizeBond：档位去重排序，丢掉不认识的效果', () => {
  const b = normalizeBond({ key: 'b1', name: 'x', thresholds: [6, 3, 3, 'x'], effects: [{ kind: 'nope' }, { kind: 'stat', stat: 'zzz', value: '0.1', tier: 1 }] });
  assert.deepEqual(b.thresholds, [3, 6]);
  assert.equal(b.effects.length, 1);
  assert.equal(b.effects[0].stat, 'atkPct');
  assert.equal(b.effects[0].value, 0.1);
});

test('buildBonds：记录、成员（商店普通和精英、自选）、特性、备战效果、图标', () => {
  const p = project(LATERANO);
  const out = buildBonds(p, tables());
  assert.deepEqual(out.problems, []);
  const id = 'bond_x_my_plugin_b1';
  assert.equal(out.entries.length, 1);
  assert.deepEqual(out.entries[0].value.thresholds, [3, 6]);
  assert.match(out.entries[0].value.desc, /<在场3名不同【拉特兰】干员>【拉特兰】干员攻击力\+20%/);
  // 商店中 char_a 的普通和精英棋子都追加；自选修改 backups
  assert.deepEqual(out.ops.filter((o) => o.file === 'chess').map((o) => o.id).sort(), ['a1', 'a2']);
  assert.deepEqual(out.ops.filter((o) => o.file === 'backups').map((o) => o.path[2]), ['char_c', 'char_d']);
  assert.ok(out.ops.every((o) => o.op === 'append' && o.value[0] === id));
  // 特性只给有完整资料的干员：char_a（商店）和 char_c（有 units）；char_d 没有 → 提醒
  assert.deepEqual(out.operators.map((o) => o.charId).sort(), ['char_a', 'char_c']);
  assert.deepEqual(out.operators[0].trait.dsl.talents[0], { when: 'deploy', if: { bondActive: { id, tier: 1 } }, do: [{ buff: { mods: { atkPct: 0.2 } } }] });
  assert.ok(out.warnings.some((w) => /丁/.test(w.message)));
  assert.equal(out.dsl.meta.key, 'effect:my-plugin:bonds');
  assert.deepEqual(out.dsl.meta.on.map((r) => r.when), ['roundStart', 'roundStart']);
  assert.deepEqual(out.dsl.meta.on[1].if, { bondActive: { id, tier: 2 }, round: 5 });
  assert.deepEqual(out.icons, { [id]: { ref: 'lateranoShip' } });
});

test('buildBonds：同一个干员在两个新盟约里，特性合并成一条', () => {
  let p = project(LATERANO);
  const second = addBond(p, {});
  p = updateBond(second.project, second.bond.key, { name: '第二个', thresholds: [2], members: ['char_a'], effects: [{ tier: 1, kind: 'stat', stat: 'defPct', value: 0.1 }] });
  const out = buildBonds(p, tables());
  const a = out.operators.filter((o) => o.charId === 'char_a');
  assert.equal(a.length, 1);
  assert.equal(a[0].trait.dsl.talents.length, 2);
  assert.equal(a[0].trait.desc.split('\n').length, 2);
});

test('checkBond：找不到的干员和装备、超范围的数值、挂在不存在档位上的效果', () => {
  const t = tables();
  const ctx = { chess: t.chess, diy: t.backups.diy.operators, units: t.backups.units, items: t.items, officialNames: new Set(['测试盟约']) };
  const b = normalizeBond({
    key: 'b1', name: '测试盟约', thresholds: [3], members: ['char_zzz'], diyMembers: ['char_yyy'],
    effects: [{ tier: 2, kind: 'funds', value: 1 }, { tier: 1, kind: 'stat', stat: 'atkPct', value: 9 }, { tier: 1, kind: 'item', item: 'nope', round: 1 }],
  });
  const { problems, warnings } = checkBond(b, ctx);
  const text = problems.map((p) => p.message).join('\n');
  assert.match(text, /char_zzz/);
  assert.match(text, /char_yyy/);
  assert.match(text, /第 2 档/);
  assert.match(text, /攻击力/);
  assert.match(text, /nope/);
  assert.ok(warnings.some((w) => /官方已经有/.test(w.message)));
  // 有问题的盟约不导出
  const p = { pluginId: 'x', bonds: [b] };
  assert.equal(buildBonds(p, t).entries.length, 0);
});

test('checkBond：成员不够最高档时提醒', () => {
  const t = tables();
  const ctx = { chess: t.chess, diy: t.backups.diy.operators, units: t.backups.units, items: t.items, officialNames: new Set() };
  const { warnings } = checkBond(normalizeBond({ key: 'b1', name: 'x', thresholds: [3, 6], members: ['char_a'], effects: [] }), ctx);
  assert.ok(warnings.some((w) => /无法凑齐/.test(w.message)));
  assert.ok(warnings.some((w) => /还没有任何效果/.test(w.message)));
});

test('describeBond：每档一行，没有效果的档位不写', () => {
  const b = normalizeBond({ key: 'b1', name: '甲', thresholds: [2, 4], countMode: 'BOARD_AND_DECK', effects: [{ tier: 2, kind: 'layers', value: 1 }] });
  assert.equal(describeBond(b), '<在场和备战席4名不同【甲】干员>每回合开始时本盟约层数+1');
});

test('removeBond / updateBond', () => {
  const p = project(LATERANO);
  assert.throws(() => updateBond(p, 'nope', {}), /找不到/);
  assert.equal(removeBond(p, 'b1').bonds.length, 0);
});

/** 一张最小的 RGBA PNG。 */
function png(w = 4, h = 4, colorType = 6) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const px = colorType === 6 ? 4 : 3;
  const raw = Buffer.alloc((w * px + 1) * h, 0x80);
  for (let y = 0; y < h; y++) raw[y * (w * px + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('pngProblem：只收 8 位 RGB / RGBA，边长有上限', () => {
  assert.equal(pngProblem(png()), null);
  assert.equal(pngProblem(png(4, 4, 2)), null);
  assert.match(pngProblem(png(4, 4, 3)), /RGB/);
  assert.match(pngProblem(png(3000, 1)), /边长/);
  assert.match(pngProblem(Buffer.from('GIF89a........................................')), /不是 PNG/);
});

// ---- 与服务器、导出器一起测试 ----

let tmp;
let game;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-bonds-'));
  game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('导出：新盟约的几部分文件和权限；上传的图标写成 PNG 文件', async () => {
  const inst = await openInstall(game);
  const p0 = newProject({ id: 'e1', name: '导出', pluginId: 'my-plugin', gameVersion: 'demo@B' });
  const { project: p1, bond } = addBond(p0, {});
  const p = updateBond(p1, bond.key, {
    name: '拉特兰', thresholds: [2], members: ['char_a'], diyMembers: ['char_c'],
    effects: [{ tier: 1, kind: 'stat', stat: 'hpPct', value: 0.1 }, { tier: 1, kind: 'funds', value: 1 }],
    icon: { png: png().toString('base64') },
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  assert.deepEqual(built.manifest.permissions, ['data.add', 'data.patch', 'dsl', 'assets.add']);
  assert.deepEqual(built.manifest.data, ['data/records.json', 'data/patch.json']);
  assert.deepEqual(built.manifest.operators, ['data/operators.json']);
  assert.deepEqual(built.manifest.dsl, ['dsl/bonds.json']);
  assert.deepEqual(built.manifest.assets, { bonds: { bond_x_my_plugin_b1: 'assets/bonds/b1.png' } });
  assert.ok(Buffer.isBuffer(built.files['assets/bonds/b1.png']));
  assert.equal(pngProblem(built.files['assets/bonds/b1.png']), null);
  const patch = JSON.parse(built.files['data/patch.json']);
  assert.deepEqual(patch.ops.map((o) => `${o.file}:${o.id ?? o.path.join('.')}`).sort(), ['backups:diy.operators.char_c.bonds', 'chess:chess_a_1', 'chess:chess_a_2']);
});

test('接口：新建、修改、列表、改动清单、导出时的问题位置、删除', async () => {
  const dataDir = path.join(tmp, 'data-api');
  const editor = await createEditor({ dataDir, gameDir: game, port: 0 });
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  try {
    await call('POST', 'projects', { name: '盟约接口', gameVersion: 'demo@B' });
    const opts = await call('GET', 'newbond/options');
    assert.deepEqual(opts.shop.map((o) => o.charId), ['char_a', 'char_b']);
    assert.deepEqual(opts.diy.map((o) => o.charId), ['char_c', 'char_d']);
    const lat = opts.factions.find((f) => f.id === 'laterano');
    assert.equal(lat.label, '拉特兰');
    assert.deepEqual([lat.shop, lat.diy], [['char_a'], ['char_c', 'char_d']]);
    assert.deepEqual(opts.icons.map((i) => i.key).sort(), ['lateranoShip', 'testShip']);

    const created = await call('POST', 'newbond', {});
    const key = created.view.bond.key;
    assert.equal(created.state.project.changes, 1);
    // 一个问题：没有成员
    let out = await call('POST', 'export');
    assert.equal(out.written, false);
    assert.ok(out.problems.some((p) => p.where === `newbond.${key}.members`));

    out = await call('POST', 'newbond/update', { key, patch: { name: '拉特兰', thresholds: [2], members: ['char_a'], diyMembers: ['char_c'], effects: [{ tier: 1, kind: 'stat', stat: 'atkPct', value: 0.2 }] } });
    assert.deepEqual(out.view.problems, []);
    assert.match(out.view.generatedDesc, /攻击力\+20%/);
    await assert.rejects(call('POST', 'newbond/update', { key, patch: { icon: { png: Buffer.from('not a png').toString('base64') } } }), /不是 PNG/);

    const list = await call('GET', 'list?kind=bond');
    assert.equal(list.rows[0].id, `new:${key}`);
    assert.equal(list.rows[0].name, '拉特兰');
    const changes = await call('GET', 'changes');
    assert.equal(changes.rows[0].kindLabel, '新盟约');

    // 未下载美术：官方图标返回 404，界面显示文字
    await assert.rejects(call('GET', 'bond-icon?key=lateranoShip'), (e) => e.status === 404);
    fs.mkdirSync(path.join(game, 'public', 'assets', 'bond'), { recursive: true });
    fs.writeFileSync(path.join(game, 'public', 'assets', 'bond', 'lateranoShip.png'), png());
    const icon = await fetch(`http://127.0.0.1:${editor.port}/api/bond-icon?key=lateranoShip`);
    assert.equal(icon.headers.get('content-type'), 'image/png');

    out = await call('POST', 'newbond/remove', { key });
    assert.equal(out.state.project.changes, 0);
  } finally {
    await editor.close();
  }
});
