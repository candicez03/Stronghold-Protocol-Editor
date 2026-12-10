// 商店和自选（roster.js）、“开启技能时弹药量提升”效果、官方盟约数值按档位分组。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRoster, setRoster, normalizeRoster, rosterChessIds, isShopRecord, moveMemberSide, diyUnitFor } from '../src/core/roster.js';
import { normalizeBond, effectText, checkEffects, buildBonds, tierNumberKeys, EFFECT_KINDS } from '../src/core/bonds.js';
import { simScript } from '../src/core/script.js';

const piece = (chessId, charId, o = {}) => ({ chessId, baseId: chessId, charId, name: charId, tier: 3, isDiy: false, isGolden: false, visible: true, status: { phase: 2, level: 1, skillLevel: 4, equipLevel: 0 }, bonds: [], ...o });
const golden = (chessId, charId, o = {}) => piece(chessId, charId, { isGolden: true, status: { phase: 2, level: 60, skillLevel: 7, equipLevel: 1 }, ...o });

function tables() {
  return {
    chess: {
      a1: piece('a1', 'char_shop', { goldenId: 'b1', upgradeChessId: 'b1' }),
      b1: golden('b1', 'char_shop'),
    },
    backups: {
      units: { char_diy: { forms: { '2/1/4/0': { stats: { atk: 999 } } } }, char_other: { forms: {} } },
      tokens: {},
      diy: { ownedPool: ['char_diy', 'char_other'], operators: { char_diy: { name: '自选甲', bonds: [] }, char_other: { name: '自选乙', bonds: [] }, char_nodata: { name: '没资料' } } },
    },
    bonds: { lateranoShip: {} },
    garrisons: { g1: {} },
    tokens: {},
  };
}

/** 其他版本：char_diy 在商店中，带一个召唤物 */
const source = (c) =>
  c === 'char_diy'
    ? {
        version: 'v2',
        label: '第二期',
        normal: piece('s_a', 'char_diy', { goldenId: 's_b', upgradeChessId: 's_b', bonds: ['lateranoShip', 'gone'], garrisonIds: ['g1', 'g9'], tokens: ['token_x1'], skills: [{ overrideTokenKey: 'token_x1' }], backup: { charId: 'char_csnipe', skillIndex: 2 }, chessType: 'NORMAL' }),
        elite: golden('s_b', 'char_diy', { baseId: 's_a', tokens: ['token_x1'], chessType: 'NORMAL' }),
        tokens: { token_x1: { tokenId: 'token_x1', variants: { s_a: { atk: 1 }, s_b: { atk: 2 } } } },
      }
    : null;

test('没有改动时就是官方数据', () => {
  const t = tables();
  const out = applyRoster({ pluginId: 'p', roster: undefined }, t, source);
  assert.equal(out.chess, t.chess);
  assert.equal(out.backups, t.backups);
  assert.deepEqual(out.ops, []);
});

test('从商店撤下、加进商店（照着别的期，改名召唤物、按这一期的练度和属性）、改自选池', () => {
  const t = tables();
  const official = { inShop: (c) => c === 'char_shop', inPool: (c) => ['char_diy', 'char_other'].includes(c) };
  let p = { pluginId: 'my-pack' };
  p = setRoster(p, { shop: { char_shop: false, char_diy: true }, diy: { char_diy: false } }, official);
  // 与官方相同的设置不记录；null 恢复官方
  p = setRoster(p, { diy: { char_other: true } }, official);
  assert.deepEqual(p.roster, { shop: { char_shop: false, char_diy: true }, diy: { char_diy: false }, tier: {} });
  const out = applyRoster(p, t, source);
  assert.deepEqual(out.problems, []);
  // 撤下：普通棋子设置 isHidden
  assert.equal(out.chess.a1.isHidden, true);
  assert.equal(isShopRecord(out.chess.a1), false);
  assert.deepEqual(out.ops.find((o) => o.id === 'a1'), { op: 'set', file: 'chess', id: 'a1', path: ['isHidden'], value: true });
  // 加入商店
  const ids = rosterChessIds('my-pack', 'char_diy');
  assert.deepEqual(ids, { normal: 'chess_x_my_pack_diy_a', elite: 'chess_x_my_pack_diy_b' });
  const n = out.chess[ids.normal];
  assert.equal(isShopRecord(n), true);
  assert.equal(n.chessType, 'PRESET');
  assert.equal(n.backup.charId, 'char_diy', '特许棋子的补位是自己');
  assert.equal(n.goldenId, ids.elite);
  assert.equal(n.upgradeChessId, ids.elite);
  assert.equal(out.chess[ids.elite].baseId, ids.normal);
  assert.deepEqual(n.bonds, ['lateranoShip'], '这一期没有的盟约去掉');
  assert.deepEqual(n.garrisonIds, ['g1']);
  assert.deepEqual(n.stats, { atk: 999 }, '这一期有这个练度的资料时用这一期的属性');
  assert.deepEqual(n.tokens, ['token_x_my_pack_x1']);
  assert.equal(n.skills[0].overrideTokenKey, 'token_x_my_pack_x1');
  assert.deepEqual(Object.keys(out.tokens.token_x_my_pack_x1.variants), [ids.normal, ids.elite]);
  const adds = out.ops.filter((o) => o.op === 'add').map((o) => `${o.file}/${o.id}`);
  assert.deepEqual(adds, [`chess/${ids.normal}`, `chess/${ids.elite}`, 'tokens/token_x_my_pack_x1']);
  // 自选池整体替换
  assert.deepEqual(out.backups.diy.ownedPool, ['char_other']);
  assert.deepEqual(out.ops.at(-1), { op: 'set', file: 'backups', path: ['diy', 'ownedPool'], value: ['char_other'] });
  assert.deepEqual(out.added.char_diy.from, '第二期');
});

test('一名干员不能同时在商店和自选里：加进一边就从另一边去掉', () => {
  const official = { inShop: (c) => c === 'char_shop', inPool: (c) => ['char_diy', 'char_other'].includes(c) };
  let p = { pluginId: 'p' };
  // 可自选的干员加入商店：自动从自选中移除
  p = setRoster(p, { shop: { char_diy: true } }, official);
  assert.deepEqual(p.roster, { shop: { char_diy: true }, diy: { char_diy: false }, tier: {} });
  // 再勾选自选：从商店撤下（去掉加入商店的设置）
  p = setRoster(p, { diy: { char_diy: true } }, official);
  assert.equal(p.roster, undefined, '回到官方：只能自选');
  // 官方商店干员勾选自选：从商店撤下
  p = setRoster(p, { diy: { char_shop: true } }, official);
  assert.deepEqual(p.roster, { shop: { char_shop: false }, diy: { char_shop: true }, tier: {} });
  // 恢复官方商店：自选中移除
  p = setRoster(p, { shop: { char_shop: null } }, official);
  assert.equal(p.roster, undefined);
  // 旧工程中两边都有：导出时在商店中的从自选中移除，并提醒
  const t = tables();
  const out = applyRoster({ pluginId: 'p', roster: normalizeRoster({ shop: { char_diy: true }, diy: { char_diy: true } }) }, t, source);
  assert.deepEqual(out.backups.diy.ownedPool, ['char_other']);
  assert.match(out.warnings.find((w) => w.side === 'diy').message, /不能同时自选/);
});

test('商店阶级：普通和精锐一起改，售价跟着这一期同阶的走；加进商店的干员按新阶级的练度', () => {
  const t = tables();
  // 该版本还有一名 1 阶干员（用于确定 1 阶的练度和价格）
  Object.assign(t.chess, {
    c1: piece('c1', 'char_cheap', { tier: 1, price: 1, sellPrice: 1, goldenId: 'd1', status: { phase: 1, level: 55, skillLevel: 4, equipLevel: 0 } }),
    d1: golden('d1', 'char_cheap', { tier: 1, price: 1, sellPrice: 2, status: { phase: 2, level: 50, skillLevel: 7, equipLevel: 1 } }),
  });
  t.chess.a1.price = 3;
  t.chess.b1.price = 3;
  const official = { inShop: (c) => ['char_shop', 'char_cheap'].includes(c), inPool: () => false, tierOf: (c) => ({ char_shop: 3, char_cheap: 1, char_diy: 3 })[c] ?? null };
  let p = { pluginId: 'p' };
  p = setRoster(p, { tier: { char_shop: 1, char_cheap: 1 } }, official);
  assert.deepEqual(p.roster.tier, { char_shop: 1 }, '和官方一样的阶级不记');
  p = setRoster(p, { tier: { char_shop: 9 } }, official);
  assert.deepEqual(p.roster.tier, { char_shop: 1 }, '超出范围的不收');
  let out = applyRoster(p, t, source);
  assert.deepEqual(out.problems, []);
  assert.deepEqual([out.chess.a1.tier, out.chess.a1.price, out.chess.a1.sellPrice], [1, 1, 1]);
  assert.deepEqual([out.chess.b1.tier, out.chess.b1.price, out.chess.b1.sellPrice], [1, 1, 2]);
  assert.deepEqual(out.chess.a1.status, t.chess.a1.status, '官方干员练度不变');
  assert.deepEqual(
    out.ops.filter((o) => o.id === 'a1').map((o) => [o.path[0], o.value]),
    [['tier', 1], ['price', 1], ['sellPrice', 1]],
  );
  // 加入商店的干员改为 1 阶：练度按该版本 1 阶的设置
  p = setRoster(p, { shop: { char_diy: true }, tier: { char_diy: 1 } }, official);
  out = applyRoster(p, t, source);
  const ids = rosterChessIds('p', 'char_diy');
  assert.equal(out.chess[ids.normal].tier, 1);
  assert.equal(out.chess[ids.elite].tier, 1);
  assert.deepEqual(out.chess[ids.normal].status, t.chess.c1.status);
  assert.equal(out.chess[ids.elite].sellPrice, 2);
  // 该版本没有的阶级：说明原因
  out = applyRoster({ pluginId: 'p', roster: normalizeRoster({ tier: { char_shop: 6 } }) }, t, source);
  assert.match(out.problems[0].message, /没有 6 阶干员/);
  // 不在商店中的干员：该设置不适用
  out = applyRoster({ pluginId: 'p', roster: normalizeRoster({ tier: { char_other: 2 } }) }, t, source);
  assert.match(out.warnings[0].message, /不在这一期的商店中/);
});

test('成员换边：每个新盟约和官方盟约里插件加的名单一起换，没有这名干员的不动', () => {
  const p = {
    pluginId: 'p',
    bonds: [{ key: 'a', members: ['c1', 'c2'], diyMembers: [] }, { key: 'b', members: [], diyMembers: ['c9'] }],
    joins: [{ bond: 'lateranoShip', members: ['c1'], diyMembers: [] }],
  };
  const { project, moved } = moveMemberSide(p, 'c1', 'diy');
  assert.deepEqual(moved, [{ bond: 'a', isNew: true }, { bond: 'lateranoShip', isNew: false }]);
  assert.deepEqual(project.bonds[0], { key: 'a', members: ['c2'], diyMembers: ['c1'] });
  assert.equal(project.bonds[1], p.bonds[1], '没有这名干员的盟约不动');
  assert.deepEqual(project.joins[0], { bond: 'lateranoShip', members: [], diyMembers: ['c1'] });
  // 换回商店；已在该侧的不重复
  const back = moveMemberSide({ ...project, bonds: [{ key: 'a', members: ['c1'], diyMembers: ['c1'] }] }, 'c1', 'shop');
  assert.deepEqual(back.project.bonds[0], { key: 'a', members: ['c1'], diyMembers: [] });
  // 两边都没有：原样返回
  assert.equal(moveMemberSide(p, 'nobody', 'shop').project, p);
});

test('别的期的干员加进商店：它带的官方盟约的成员名单也加上新棋子（局内盟约弹窗按名单画头像）', () => {
  const t = tables();
  t.bonds = { lateranoShip: { members: ['a1'], visibleMembers: ['a1'] } };
  const official = { inShop: (c) => c === 'char_shop', inPool: (c) => ['char_diy', 'char_other'].includes(c) };
  const p = setRoster({ pluginId: 'my-pack' }, { shop: { char_diy: true } }, official);
  const out = applyRoster(p, t, source);
  const ids = rosterChessIds('my-pack', 'char_diy');
  assert.deepEqual(out.bonds.lateranoShip, { members: ['a1', ids.normal], visibleMembers: ['a1', ids.normal] });
  assert.deepEqual(t.bonds.lateranoShip.members, ['a1'], '不改官方的表');
  assert.deepEqual(out.ops.filter((o) => o.file === 'bonds'), [
    { op: 'append', file: 'bonds', id: 'lateranoShip', path: ['members'], value: [ids.normal] },
    { op: 'append', file: 'bonds', id: 'lateranoShip', path: ['visibleMembers'], value: [ids.normal] },
  ]);
});

test('换边时官方盟约里移出的记录也跟着换', () => {
  const p = { joins: [{ bond: 'x', members: [], diyMembers: [], diyLeave: ['char_a'] }] };
  const { project, moved } = moveMemberSide(p, 'char_a', 'shop');
  assert.deepEqual(project.joins[0], { bond: 'x', members: [], diyMembers: [], diyLeave: [], leave: ['char_a'] });
  assert.deepEqual(moved, [{ bond: 'x', isNew: false }]);
});

test('加不进去的情况会说明原因', () => {
  const t = tables();
  const out = applyRoster({ pluginId: 'p', roster: normalizeRoster({ shop: { char_nowhere: true }, diy: { char_nodata: true } }) }, t, source);
  assert.equal(out.problems.length, 2);
  assert.match(out.problems[0].message, /在所有一期中都没有资料/);
  assert.match(out.problems[1].message, /“没资料”在所有一期中都没有完整资料/);
});

// 全干员：其他版本的自选资料（四个练度中只有两个）
const NORMAL = { phase: 2, level: 1, skillLevel: 4, equipLevel: 0 };
const ELITE = { phase: 2, level: 60, skillLevel: 7, equipLevel: 1 };
const form = (status, o = {}) => ({ status, stats: { atk: status.level * 10 }, rangeGrid: [[0, 1]], skills: [{ skillId: 's1', index: 0 }, { skillId: 's2', index: 1 }], talents: [], modules: [{ uniEquipId: 'm1' }], tokens: [], ...o });
const farUnit = (o = {}) => ({
  version: 'v2', label: '第二期',
  unit: { charId: 'char_far', name: '远方', rarity: 5, profession: 'SNIPER', subProfessionId: 'fastshot', position: 'RANGED', assets: { avatar: 'av' }, moduleNames: { m1: { name: 'X' } },
    forms: { '2/1/4/0': form(NORMAL), '2/50/7/1': form({ ...ELITE, level: 50 }), ...o } },
  operator: { name: '远方', rarity: 5, profession: 'SNIPER', subProfessionId: 'fastshot', obtainable: false, powers: ['p'], bonds: ['lateranoShip', 'gone'] },
});

test('全干员：补自选资料（照抄别的期，缺的练度用最接近的）、会召唤东西的不补、没有阵营盟约时给协防', () => {
  const ok = (b) => b === 'lateranoShip' || b === 'emptyShip';
  const made = diyUnitFor('char_x_p_far', [NORMAL, ELITE], { unitSrc: farUnit(), bondOk: ok, fallbackBond: 'emptyShip' });
  assert.equal(made.exact, false);
  assert.equal(made.unit.charId, 'char_x_p_far');
  assert.deepEqual(Object.keys(made.unit.forms), ['2/1/4/0', '2/60/7/1']);
  // 精锐练度在其他版本只有 50 级：数值使用 50 级的，练度写该版本的
  assert.equal(made.unit.forms['2/60/7/1'].stats.atk, 500);
  assert.deepEqual(made.unit.forms['2/60/7/1'].status, ELITE);
  assert.deepEqual(made.operator.bonds, ['lateranoShip']);
  assert.equal(made.operator.obtainable, true);
  assert.equal(diyUnitFor('x', [NORMAL], { unitSrc: farUnit(), bondOk: () => false, fallbackBond: 'emptyShip' }).operator.bonds[0], 'emptyShip');
  const summoner = farUnit({ '2/1/4/0': form(NORMAL, { tokens: ['token_a'] }) });
  assert.equal(diyUnitFor('x', [NORMAL], { unitSrc: summoner, bondOk: ok }).problem, 'summons');
  assert.equal(diyUnitFor('x', [NORMAL], { bondOk: ok }).problem, 'none');
  // 只有其他版本的商店棋子：参照棋子生成（精锐使用不含模组加成的底数）
  const n = piece('s_a', 'char_far', { name: '远方', rarity: 5, stats: { atk: 1 }, skills: [{ skillId: 's1', index: 0, isDefault: true }], bonds: ['lateranoShip'], nationId: 'n1' });
  const e = golden('s_b', 'char_far', { name: '远方', stats: { atk: 9 }, statsBase: { atk: 5 }, modules: [{ uniEquipId: 'm1', name: 'X', typeName: 'X-Y' }] });
  const fromShop = diyUnitFor('x', [NORMAL, ELITE], { shopSrc: { label: '第一期', normal: n, elite: e }, bondOk: ok });
  assert.equal(fromShop.unit.forms['2/60/7/1'].stats.atk, 5);
  assert.deepEqual(fromShop.unit.forms['2/1/4/0'].modules, []);
  assert.deepEqual(fromShop.unit.moduleNames, { m1: { name: 'X', typeName: 'X-Y' } });
  assert.equal(fromShop.unit.forms['2/1/4/0'].skills[0].isDefault, undefined);
  assert.deepEqual(fromShop.operator.powers, ['n1']);
});

test('全干员：applyRoster 把别的期的干员放进自选（插件里的 id）、把只有自选资料的干员加进商店', () => {
  const t = tables();
  t.chess.a1.price = 3;
  t.chess.b1.price = 9;
  t.chess.slot_a = piece('slot_a', 'char_slot', { isDiy: true, tier: 5, status: NORMAL });
  t.chess.slot_b = golden('slot_b', 'char_slot', { isDiy: true, tier: 5, status: ELITE });
  t.backups.diy.slots = { slot_a: { goldenId: 'slot_b' } };
  t.backups.diy.operators.char_diy.bonds = ['lateranoShip'];
  t.backups.units.char_diy = farUnit().unit;
  const unitOf = (c) => (c === 'char_far' ? farUnit() : null);
  const p = { pluginId: 'my-pack', roster: normalizeRoster({ diy: { char_far: true }, shop: { char_diy: true }, tier: { char_diy: 3 } }) };
  const out = applyRoster(p, t, () => null, (c) => unitOf(c) ?? (t.backups.units[c] ? { label: '这一期', unit: t.backups.units[c], operator: t.backups.diy.operators[c] } : null), { aliasOf: (c) => (c === 'char_far' ? 'char_x_my_pack_far' : c) });
  assert.deepEqual(out.problems, []);
  const units = out.ops.find((o) => o.op === 'merge' && o.path.join('.') === 'units');
  assert.deepEqual(Object.keys(units.value), ['char_x_my_pack_far']);
  assert.ok(out.ops.some((o) => o.op === 'merge' && o.path.join('.') === 'diy.operators' && o.value.char_x_my_pack_far.name === '远方'));
  assert.ok(out.backups.diy.ownedPool.includes('char_x_my_pack_far'));
  assert.match(out.warnings.find((w) => w.side === 'diy').message, /最接近的练度/);
  // 商店：3 阶、价格与该版本的 3 阶棋子相同、技能使用最后一个、盟约与自选资料一致
  const ids = rosterChessIds('my-pack', 'char_diy');
  const added = out.ops.filter((o) => o.op === 'add').map((o) => o.value);
  assert.deepEqual(added.map((r) => r.chessId), [ids.normal, ids.elite]);
  assert.deepEqual([added[0].tier, added[0].price, added[1].price], [3, 3, 9]);
  assert.equal(added[0].backup.skillIndex, 1);
  assert.deepEqual(added[0].bonds, ['lateranoShip']);
  assert.equal(added[1].module.active, false);
  assert.equal(isShopRecord(out.chess[ids.normal]), true);
});

test('开启弹药型技能时弹药量提升：文字、检查、脚本规则', () => {
  assert.ok(EFFECT_KINDS.ammoGain);
  const b = normalizeBond({ key: 'b1', name: '拉特兰', thresholds: [3, 6], members: ['c'], effects: [{ tier: 1, kind: 'ammoGain', base: 0.05, perLayer: 0.015 }] });
  const e = b.effects[0];
  assert.equal(effectText(e, undefined, undefined, '拉特兰'), '【拉特兰】干员开启弹药型技能时，获得的弹药量+5%，【拉特兰】每有1层再+1.5%');
  const at = (section, message) => ({ section, message });
  assert.deepEqual(checkEffects([e], [3, 6], { items: {} }, at, '拉特兰').problems, []);
  assert.equal(checkEffects([{ ...e, base: 0, perLayer: 0 }], [3, 6], { items: {} }, at, '拉特兰').problems.length, 1);
  assert.equal(checkEffects([{ ...e, base: 6 }], [3, 6], { items: {} }, at, '拉特兰').problems.length, 1);
  const built = buildBonds(
    { pluginId: 'p', bonds: [b] },
    { chess: { a: piece('a', 'c') }, backups: { diy: { operators: {}, ownedPool: [] }, units: {} }, items: {}, bonds: {} },
  );
  assert.deepEqual(built.problems, []);
  assert.deepEqual(built.script.ammo, [{ bond: 'bond_x_p_b1', tier: 1, core: false, gain: { base: 0.05, perLayer: 0.015 } }]);
  const js = simScript({ summons: [], winds: [], ammo: built.script.ammo, kits: {} });
  assert.match(js, /battle\.on\('skillStart'/);
  assert.match(js, /addAmmo\(n - skill\.ammoLeft\)/);
});

test('官方盟约的数值按说明里写在哪一档分组（拉特兰：弹药量在 3 人档，攻击力在 6 人档）', () => {
  const record = {
    thresholds: [3, 6],
    effectDesc: '【拉特兰】干员开启技能时获得的弹药量+{0:0%}（受层数影响）\n<在场6名不同【拉特兰】干员>任意【拉特兰】干员每消耗1发弹药，全体【拉特兰】干员攻击力+4%，至多+200%',
    bb: { base_ammo_percent: 0.05, ammo_percent_per_stack: 0.015, power_bond_char_cnt: 6, atk_per_consume: 0.04, max_atk_for_consume: 2 },
  };
  assert.deepEqual(tierNumberKeys(record), { 1: ['base_ammo_percent', 'ammo_percent_per_stack'], 2: ['atk_per_consume', 'max_atk_for_consume'] });
});
