// 积木（规则）：规整、白话、常用效果的双向转换、导出时选择方式、备战解释器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRule, normalizeRules, ruleText, checkRule, flatten, defaults, valueText } from '../src/core/rules/ir.js';
import { TRIGGERS, CONDITIONS, ACTIONS, CATEGORIES, subjectWho } from '../src/core/rules/vocab.js';
import { bondEffectToRule, flatToBondEffect, traitEffectToRule, ruleToTraitEffect } from '../src/core/rules/presets.js';
import { lowerBondRules, lowerTraitRules, lowerBandRules } from '../src/core/rules/lower.js';
import { prepHandler } from '../src/core/rules/runtimePrep.js';
import { installRules } from '../src/core/rules/runtimeBattle.js';
import { simScript, metaScript } from '../src/core/script.js';
import { TRAIT_KINDS, newTraitEffect } from '../src/core/traits.js';

test('每块积木都有白话，默认参数规整后不变', () => {
  for (const [kind, table] of [['when', TRIGGERS], ['if', CONDITIONS], ['do', ACTIONS]]) {
    for (const key of Object.keys(table)) {
      const d = defaults(kind, key);
      assert.ok(d, `${kind}.${key}`);
      const rule = normalizeRule(kind === 'when' ? { when: d, do: [{ t: 'funds', value: 1 }] } : kind === 'if' ? { when: { t: 'roundStart' }, if: [d], do: [{ t: 'funds', value: 1 }] } : { when: { t: ACTIONS[key].side === 'prep' ? 'roundStart' : 'battleStart' }, do: [d] });
      assert.ok(rule, `${kind}.${key} 规整`);
      const text = ruleText(rule);
      assert.ok(text && !text.includes('undefined') && !text.includes('{'), `${kind}.${key}：${text}`);
      assert.deepEqual(normalizeRule(rule), rule, `${kind}.${key} 规整两次一样`);
    }
  }
});

test('积木盒分类：每块积木都属于词表里的一类，每类都有积木', () => {
  for (const [kind, table] of [['when', TRIGGERS], ['if', CONDITIONS], ['do', ACTIONS]]) {
    const used = new Set();
    for (const [k, def] of Object.entries(table)) {
      assert.ok(CATEGORIES[kind][def.cat], `${kind}.${k} 的分类 ${def.cat}`);
      used.add(def.cat);
    }
    assert.deepEqual(Object.keys(CATEGORIES[kind]).filter((c) => !used.has(c)), [], `${kind} 没有空的分类`);
  }
});

test('合并的积木：旧工程里合并前的写法规整成现在的积木，白话不变；只能用在战斗里的选项放进备战报问题', () => {
  const r = normalizeRule({
    id: 'a', when: { t: 'roundStart' },
    if: [{ t: 'roundFrom', n: 3 }, { t: 'isElite', who: 'self' }],
    do: [{ t: 'randomItem', count: { n: 2 } }, { t: 'randomChess', bond: 'yan', tier: 'same' }],
  });
  assert.deepEqual(r.if, [{ t: 'round', mode: 'from', n: 3 }, { t: 'state', who: 'self', state: 'elite', neg: 'no' }]);
  assert.deepEqual(r.do.map((a) => [a.t, a.source]), [['item', 'random'], ['chess', 'random']]);
  assert.equal(ruleText(r), '第3回合起，每回合开始时，本干员是精锐时，获得2件随机装备（不高于调度中心等级）；获得1名【yan】干员（同等阶）');
  const b = normalizeRule({ id: 'b', when: { t: 'attack', who: 'self' }, if: [{ t: 'onlyOne', who: 'members' }, { t: 'roundEvery', n: 2, from: 1 }, { t: 'blocking', who: 'self' }], do: [{ t: 'dp', value: 1 }] });
  assert.deepEqual(b.if.slice(0, 2), [{ t: 'onBoard', cmp: 'only', n: 1, who: 'members' }, { t: 'round', mode: 'every', n: 2, from: 1 }]);
  assert.equal(ruleText(b), '本干员攻击时，场上只有1名本盟约干员且每2个回合（从第1回合起）且本干员正在阻挡敌人时，获得1点部署费用');
  const prep = normalizeRule({ id: 'c', when: { t: 'roundStart' }, if: [{ t: 'state', who: 'self', state: 'blocking' }], do: [{ t: 'funds', value: 1 }] });
  assert.ok(checkRule(prep, { attach: 'trait' }).problems.includes('“正在阻挡敌人”只能用在战斗里。'));
  assert.deepEqual(checkRule(normalizeRule({ ...prep, if: [{ t: 'state', who: 'self', state: 'elite' }] }), { attach: 'trait' }).problems, []);
});

test('规整：认不得的积木丢掉，数值、id 去重、上限', () => {
  const rules = normalizeRules([
    { id: 'a', when: { t: 'nope' }, do: [] },
    { id: 'a', when: { t: 'roundStart' }, do: [{ t: 'funds', value: '3' }, { t: 'zzz' }] },
    { id: 'a', when: { t: 'roundStart' }, if: [{ t: 'round', n: 999 }], do: [{ t: 'if', cond: { t: 'chance', p: 0.5 }, do: [{ t: 'funds', value: { n: 1, layer: { add: 0.5, every: 0 } } }] }] },
  ]);
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[0].do, [{ t: 'funds', value: { n: 3 } }]);
  assert.equal(rules[1].id, 'ax');
  assert.equal(rules[1].if[0].n, 99);
  assert.deepEqual(rules[1].do[0].do[0].value, { n: 1, layer: { add: 0.5, every: 1, bond: 'this' } });
  assert.equal(flatten(rules[1]).length, 1);
  assert.equal(flatten(rules[1])[0].if.length, 2, '“如果”块的条件并进去');
});

test('白话：层数、精锐、每有几个、上限', () => {
  assert.equal(valueText({ n: 0.05, layer: { add: 0.015 } }, { pct: true, signed: true, names: { thisBond: '拉特兰', bond: (x) => x } }), '+5%，【拉特兰】每有1层再+1.5%');
  assert.equal(valueText({ n: 2, elite: 4 }), '2（精锐4）');
  assert.equal(valueText({ n: 0, per: { add: 1, what: 'roundGain' } }), '本回合每获得1名干员+1');
  assert.equal(valueText({ n: 1, max: 5, per: { add: 1, what: 'elite', every: 2 } }), '1，场上每有2名精锐干员再+1（至多5）');
  const r = normalizeRule({ when: { t: 'roundStart' }, if: [{ t: 'round', n: 4 }], do: [{ t: 'item', item: 'x', count: 1 }] });
  assert.equal(ruleText(r, { item: () => '剑' }), '第4回合开始时，获得1件“剑”');
});

test('检查：战斗动作不能接备战触发，只能照搬官方的积木报问题，召唤物要选', () => {
  const bad = normalizeRule({ when: { t: 'roundStart' }, do: [{ t: 'buff', who: 'members', stat: 'atkPct', value: 0.1 }] });
  assert.match(checkRule(bad, { attach: 'bond', tiers: 2 }).problems.join(), /战斗里的动作/);
  const off = normalizeRule({ when: { t: 'battleStart' }, do: [{ t: 'official', text: 'x' }] });
  assert.match(checkRule(off, { attach: 'bond', tiers: 2 }).problems.join(), /照搬官方/);
  const tok = normalizeRule({ tier: 3, when: { t: 'battleStart' }, do: [{ t: 'summon', token: '' }] });
  const p = checkRule(tok, { attach: 'bond', tiers: 2 }).problems.join();
  assert.match(p, /召唤物/);
  assert.match(p, /第 3 档/);
  const self = normalizeRule({ when: { t: 'gain', who: 'self' }, do: [{ t: 'funds', value: 1 }] });
  assert.match(checkRule(self, { attach: 'bond', tiers: 2 }).problems.join(), /本干员/);
  assert.deepEqual(checkRule(self, { attach: 'trait' }).problems, []);
});

test('以前的盟约效果 ↔ 规则：来回一样', () => {
  const effects = [
    { id: 'e1', tier: 1, kind: 'stat', stat: 'atkPct', value: 0.2 },
    { id: 'e2', tier: 2, kind: 'summon', summon: 's1', count: 2, place: 'left', atkPerLayer: 0.02, aspdPerLayer: 1 },
    { id: 'e3', tier: 1, kind: 'coldWind', interval: 10, duration: 3 },
    { id: 'e4', tier: 1, kind: 'ammoGain', base: 0.05, perLayer: 0.015 },
    { id: 'e5', tier: 2, kind: 'ammoSummon', summon: 's2', ammo: 5, sp: 1 },
    { id: 'e6', tier: 2, kind: 'ammoAtk', value: 0.03, cap: 0.3 },
    { id: 'e7', tier: 1, kind: 'funds', value: 2 },
    { id: 'e8', tier: 1, kind: 'income', value: 1 },
    { id: 'e9', tier: 1, kind: 'layers', value: 3 },
    { id: 'e10', tier: 1, kind: 'item', item: 'it', round: 4 },
  ];
  const low = lowerBondRules(effects.map(bondEffectToRule), { bond: 'b', core: false });
  assert.deepEqual(low.battle, []);
  assert.deepEqual(low.prep, []);
  assert.deepEqual(low.problems, []);
  assert.deepEqual(low.legacy.map(({ id, ...e }) => e), effects.map(({ id, ...e }) => e), '合并了填充弹药和回复技力');
  for (const e of effects) assert.ok(flatten(bondEffectToRule(e)).some((f) => flatToBondEffect(f)), e.kind);
});

test('官方特质 ↔ 规则：来回一样（精锐的数也在）', () => {
  for (const [kind, spec] of Object.entries(TRAIT_KINDS)) {
    if (!spec.official) continue;
    const e = { ...newTraitEffect(kind, [], { bond: 'lateranoShip' }), bonds: spec.bonds ? ['lateranoShip'] : [], item: spec.item ? 'it' : '' };
    const r = traitEffectToRule(e);
    assert.ok(r, kind);
    const back = ruleToTraitEffect(r);
    assert.equal(back?.kind, kind, `${kind}：${ruleText(r)}`);
    assert.deepEqual([back.normal, back.elite], [e.normal, e.elite], kind);
  }
});

test('导出找路：特质先照搬官方，自选干员走 DSL，再不行走通用解释器', () => {
  const gainLayers = normalizeRule({ id: 't1', when: { t: 'gain', who: 'self' }, do: [{ t: 'layers', which: 'pick', bond: ['x'], value: { n: 2, elite: 4 }, needActive: 'no' }] });
  const shop = lowerTraitRules([gainLayers], { char: 'c', shop: true });
  assert.equal(shop.official[0].kind, 'gain.bond');
  const diy = lowerTraitRules([gainLayers], { char: 'c', shop: false });
  assert.equal(diy.dsl[0].kind, 'gain.layers');
  const odd = normalizeRule({ id: 't2', when: { t: 'refresh' }, if: [{ t: 'first', per: 'round' }], do: [{ t: 'funds', value: 1 }] });
  const g = lowerTraitRules([odd], { char: 'c', shop: true });
  assert.equal(g.prep.length, 1);
  assert.deepEqual(g.prep[0].owner, { kind: 'trait', char: 'c' });
  const fight = normalizeRule({ id: 'b1', tier: 2, when: { t: 'kill', who: 'members' }, do: [{ t: 'dp', value: 1 }] });
  const b = lowerBondRules([fight], { bond: 'bx', core: true });
  assert.deepEqual(b.battle[0].owner, { kind: 'bond', bond: 'bx', tier: 2, core: true });
  const band = lowerBandRules([normalizeRule({ when: { t: 'battleStart' }, do: [{ t: 'official', text: 'x' }] })], { band: 'band_x' });
  assert.match(band.problems[0], /照搬官方/);
});

test('生成的脚本：带上解释器，满足原版沙箱的写法', () => {
  const generic = [{ id: 'r1', owner: { kind: 'bond', bond: 'b', tier: 1 }, when: { t: 'kill', who: 'members' }, if: [], act: { t: 'dp', value: { n: 1 } } }];
  const sim = simScript({ summons: [], winds: [], ammo: [], generic });
  assert.match(sim, /function installRules\(battle, RULES, hooks\)/);
  assert.match(sim, /installRules\(battle, RULES, \{/);
  const meta = metaScript('sp-editor-x', [{ id: 'p1', owner: { kind: 'band', band: 'band_x' }, when: { t: 'roundStart' }, if: [], act: { t: 'funds', value: { n: 1 } } }]);
  assert.match(meta, /sp\.meta\.register\("global:sp-editor-x", prepHandler\(RULES\)\)/);
  for (const src of [sim, meta]) {
    for (const bad of [/Math\.random/, /\bDate\b/, /globalThis/, /\beval\(/, /localeCompare/, /\brequire\(/]) assert.doesNotMatch(src, bad);
    // 能被解析为模块
    assert.doesNotThrow(() => new Function(src.replace(/export default /, '')), src.slice(0, 200));
  }
  assert.equal(typeof installRules, 'function');
});

/** 备战解释器使用的模拟 ctx（原版 META §2.4 的一部分）。 */
function fakeCtx(over = {}) {
  const log = [];
  const counters = {};
  const board = over.board ?? [];
  const records = over.records ?? {};
  const bonds = over.bonds ?? {};
  return {
    log,
    round: over.round ?? 3,
    bandId: () => over.bandId ?? null,
    bond: (id) => bonds[id] ?? null,
    bonds: () => bonds,
    layers: (id) => bonds[id]?.layers ?? 0,
    board: () => board,
    hand: () => over.hand ?? [],
    chessRecord: (id) => records[id] ?? null,
    pieceBonds: (uid) => records[board.find((p) => p.uid === uid)?.id]?.bonds ?? [],
    pieceAt: (r, c) => board.find((p) => p.row === r && p.col === c) ?? null,
    shopLevel: () => over.shopLevel ?? 4,
    roundStats: () => over.roundStats ?? { gainedChess: 0, refreshes: 0, spent: 0 },
    rng: Object.assign(() => 0.1, { pick: (a) => a[0] }),
    counter: (k) => counters[k] ?? 0,
    setCounter: (k, v) => { counters[k] = v; },
    incCounter: (k, n) => { counters[k] = (counters[k] ?? 0) + n; },
    addFunds: (n) => log.push(['funds', n]),
    addPendingFunds: (n) => log.push(['nextFunds', n]),
    addLayers: (b, n, o) => log.push(['layers', b, n, !!o?.requireActive]),
    grantItem: (id) => log.push(['item', id]),
    grantChess: (id) => log.push(['chess', id]),
    rollChess: (o) => `rolled:${o.bond ?? ''}:${o.maxTier ?? ''}`,
    rollItem: () => 'rolledItem',
    grantFreeRefresh: (n) => log.push(['refresh', n]),
    addDeployCap: (n) => log.push(['deployCap', n]),
    setBondCountBonus: (b, n) => log.push(['count', b, n]),
    promote: (uid) => log.push(['promote', uid]),
    triggerGarrisons: (uid, ev) => log.push(['trigger', uid, ev]),
    modifyPrice: (n) => log.push(['price', n]),
    setPrice: (n) => log.push(['setPrice', n]),
  };
}

const flatOf = (rule, owner) => flatten(normalizeRule(rule)).map((f, i) => ({ id: `${f.id}.${i}`, owner, when: f.when, if: f.if, act: f.act, ...(f.limit ? { limit: f.limit } : {}) }));

test('备战解释器：盟约档位、策略、特质各自生效；层数、每有几个、只第一次', () => {
  const bondRule = flatOf({ id: 'a', when: { t: 'roundStart' }, if: [{ t: 'roundFrom', n: 2 }], do: [{ t: 'funds', value: { n: 0, per: { add: 1, what: 'shopLevel', every: 2 } } }] }, { kind: 'bond', bond: 'b', tier: 2 });
  const bandRule = flatOf({ id: 'c', when: { t: 'refresh' }, if: [{ t: 'first', per: 'round' }], do: [{ t: 'freeRefresh', value: 1 }] }, { kind: 'band', band: 'band_x' });
  const traitRule = flatOf({ id: 'd', when: { t: 'prepEnd', who: 'self' }, do: [{ t: 'layers', which: 'top', value: { n: 2, elite: 5 }, needActive: 'yes' }] }, { kind: 'trait', char: 'char_1' });
  const h = prepHandler({ prep: [...bondRule, ...bandRule, ...traitRule] });
  assert.deepEqual(Object.keys(h).sort(), ['onPrepEnd', 'onRefresh', 'onRoundStart']);

  const ctx = fakeCtx({ bonds: { b: { active: true, tier: 1, layers: 0 } }, bandId: 'band_x', shopLevel: 5 });
  h.onRoundStart(ctx, { round: 3 });
  assert.deepEqual(ctx.log, [], '第 1 档不够');
  const ctx2 = fakeCtx({ bonds: { b: { active: true, tier: 2, layers: 0 } }, shopLevel: 5 });
  h.onRoundStart(ctx2, { round: 3 });
  assert.deepEqual(ctx2.log, [['funds', 2]], '调度中心每 2 级 +1');

  h.onRefresh(ctx, {});
  h.onRefresh(ctx, {});
  assert.deepEqual(ctx.log, [['refresh', 1]], '每回合第一次');

  const board = [{ uid: 1, id: 'chess_1_a', row: 10, col: 3 }, { uid: 2, id: 'chess_1_b', golden: true, row: 10, col: 4 }, { uid: 3, id: 'chess_2', row: 11, col: 3 }];
  const ctx3 = fakeCtx({ board, records: { chess_1_a: { charId: 'char_1' }, chess_1_b: { charId: 'char_1', isGolden: true }, chess_2: { charId: 'char_2' } }, bonds: { x: { active: true, tier: 1, layers: 9 }, y: { active: true, tier: 1, layers: 3 } } });
  h.onPrepEnd(ctx3, { round: 3 });
  assert.deepEqual(ctx3.log, [['layers', 'x', 2, true], ['layers', 'x', 5, true]], '场上每一个这名干员各触发一次，精锐用精锐的数');
});

test('备战解释器：花费、层数里程碑、售价、购买价格', () => {
  const spend = flatOf({ id: 's', when: { t: 'spend', n: 5 }, do: [{ t: 'layers', which: 'this', value: 1, needActive: 'no' }] }, { kind: 'bond', bond: 'b', tier: 1 });
  const reach = flatOf({ id: 'r', when: { t: 'layersReach', bond: 'this', n: 50 }, do: [{ t: 'item', item: 'gift', count: 1 }] }, { kind: 'bond', bond: 'b', tier: 1 });
  const sold = flatOf({ id: 'o', when: { t: 'sold', who: 'self' }, do: [{ t: 'sellPrice', value: 2 }] }, { kind: 'trait', char: 'char_1' });
  const price = flatOf({ id: 'p', when: { t: 'pricing' }, do: [{ t: 'price', who: 'members', value: -1 }] }, { kind: 'bond', bond: 'b', tier: 1 });
  const h = prepHandler({ prep: [...spend, ...reach, ...sold, ...price] });
  const ctx = fakeCtx({ bonds: { b: { active: true, tier: 1, layers: 0 } }, records: { c1: { charId: 'char_1', bonds: ['b'] }, c2: { charId: 'char_2', bonds: [] } } });
  h.onSpend(ctx, { amount: 3 });
  h.onSpend(ctx, { amount: 8 });
  assert.deepEqual(ctx.log, [['layers', 'b', 1, false], ['layers', 'b', 1, false]], '3 + 8 = 11：跨过 5 和 10');
  ctx.log.length = 0;
  h.onLayers(ctx, { bondId: 'b', from: 40, to: 52 });
  h.onLayers(ctx, { bondId: 'b', from: 52, to: 60 });
  assert.deepEqual(ctx.log, [['item', 'gift']]);
  const ev = { piece: { uid: 9, id: 'c1' }, gain: 3 };
  h.onSold(ctx, ev);
  assert.equal(ev.gain, 5);
  ctx.log.length = 0;
  h.onPrice(ctx, { kind: 'chess', id: 'c1', price: 3 });
  h.onPrice(ctx, { kind: 'chess', id: 'c2', price: 3 });
  assert.deepEqual(ctx.log, [['price', -1]], '只有本盟约干员便宜');
});

test('备战解释器：其他时机下的购买价格从此永久生效；售出价格记在棋子上，合成精锐时保留', () => {
  const bond = { kind: 'bond', bond: 'b', tier: 1 };
  const reach = flatOf({ id: 'r', when: { t: 'layersReach', bond: 'this', n: 80 }, do: [{ t: 'price', who: 'members', value: -1 }] }, bond);
  const round = flatOf({ id: 'q', when: { t: 'roundStart' }, do: [{ t: 'price', who: 'allies', value: -1 }] }, bond);
  const fixed = flatOf({ id: 'f', when: { t: 'pricing' }, do: [{ t: 'price', who: 'self', value: 1, set: 'set' }] }, { kind: 'trait', char: 'char_2' });
  const grow = flatOf({ id: 'g', when: { t: 'prepEnd', who: 'self' }, do: [{ t: 'sellPrice', value: { n: 1, max: 3 } }] }, { kind: 'trait', char: 'char_1' });
  const h = prepHandler({ prep: [...reach, ...round, ...fixed, ...grow] });
  const piece = { uid: 1, id: 'c1', row: 10, col: 3 };
  const ctx = fakeCtx({
    board: [piece],
    bonds: { b: { active: true, tier: 1, layers: 0 } },
    records: { c1: { charId: 'char_1', bonds: ['b'], sellPrice: 1 }, c2: { charId: 'char_2', bonds: [] }, e1: { charId: 'char_1', bonds: ['b'], sellPrice: 2, isGolden: true } },
  });
  h.onPrice(ctx, { kind: 'chess', id: 'c1' });
  assert.deepEqual(ctx.log, [], '尚未触发');
  h.onLayers(ctx, { bondId: 'b', from: 70, to: 85 });
  h.onLayers(ctx, { bondId: 'b', from: 85, to: 99 });
  h.onRoundStart(ctx, {});
  h.onRoundStart(ctx, {});
  assert.deepEqual(ctx.log, [], '触发时只记下，不改价格');
  h.onPrice(ctx, { kind: 'chess', id: 'c1' });
  h.onPrice(ctx, { kind: 'chess', id: 'c2' });
  assert.deepEqual(ctx.log, [['price', -1], ['price', -2], ['setPrice', 1], ['price', -2]], '首次达到只记一次，每回合累计；先改为再加减');
  for (let i = 0; i < 3; i++) h.onPrepEnd(ctx, {});
  const ev = { piece, gain: 1 };
  h.onSold(ctx, ev);
  assert.equal(ev.gain, 3, '1 + 1 + 1，至多为 3');
  const elite = { uid: 7, id: 'e1' };
  h.onMerge(ctx, { kind: 'chess', piece: elite, consumed: [1, 2] });
  const ev2 = { piece: elite, gain: 2 };
  h.onSold(ctx, ev2);
  assert.equal(ev2.gain, 3, '合成后保留较高的售出价格');
});

test('价格的时机：计算购买价格时只读、其他时机读作“永久”；旧工程中接在“获得本干员时”的价格换成原来的意思', () => {
  const pricing = normalizeRule({ when: { t: 'pricing' }, if: [{ t: 'first', per: 'round' }], do: [{ t: 'price', who: 'members', value: -1 }, { t: 'funds', value: 1 }] });
  const { problems } = checkRule(pricing, { attach: 'bond' });
  assert.ok(problems.some((p) => p.includes('不能接“获得1资金”')), problems.join('\n'));
  assert.ok(problems.some((p) => p.includes('不能判断“每回合第一次”')), problems.join('\n'));
  assert.equal(ruleText(normalizeRule({ when: { t: 'layersReach', bond: 'this', n: 80 }, do: [{ t: 'price', who: 'members', value: -1 }] }), { thisBond: '远见' }), '【远见】首次达到80层时，本盟约干员的购买价格永久-1');
  assert.equal(ruleText(normalizeRule({ when: { t: 'pricing' }, do: [{ t: 'price', who: 'allies', value: -1 }] })), '调度中心计算购买价格时，所有干员的购买价格-1');
  const old = normalizeRule({ when: { t: 'gain', who: 'self' }, do: [{ t: 'price', who: 'self', value: 1, set: 'set' }] });
  assert.deepEqual(old.when, { t: 'pricing' });
  const oldSell = normalizeRule({ when: { t: 'gain', who: 'self' }, do: [{ t: 'sellPrice', value: 3, set: 'set' }] });
  assert.deepEqual(oldSell.when, { t: 'sold', who: 'self' });
  const mixed = normalizeRule({ when: { t: 'gain', who: 'self' }, do: [{ t: 'price', who: 'self', value: 1 }, { t: 'funds', value: 1 }] });
  assert.equal(mixed.when.t, 'gain', '还有其他动作的不换');
});

test('积木编辑：挪动作（同一层前后、进出“如果”块）、条件、拆块、套太深时不放', async () => {
  const E = await import('../src/core/rules/edit.js');
  const { normalizeRules } = await import('../src/core/rules/ir.js');
  let rules = [E.makeRule([], { when: 'always', step: E.makeStep('heal') })];
  const id = rules[0].id;
  rules = E.putStep(rules, { rule: id, parent: [], index: 1 }, E.makeStep('sp'));
  rules = E.putStep(rules, { rule: id, parent: [], index: 2 }, E.makeStep('if'));
  const ts = () => rules[0].do.map((s) => s.t);
  assert.deepEqual(ts(), ['heal', 'sp', 'if']);
  // 同一层从前向后移动：移除后位置前移
  rules = E.moveStep(rules, { rule: id, path: [0] }, { rule: id, parent: [], index: 2 });
  assert.deepEqual(ts(), ['sp', 'heal', 'if']);
  // 放入“如果”块（它在后面，移除前面的动作后其位置会变化）
  rules = E.moveStep(rules, { rule: id, path: [0] }, { rule: id, parent: [2], index: 0 });
  assert.deepEqual(ts(), ['heal', 'if']);
  assert.deepEqual(rules[0].do[1].do.map((s) => s.t), ['sp']);
  // “如果”块不能放入自身
  assert.equal(E.moveStep(rules, { rule: id, path: [1] }, { rule: id, parent: [1], index: 0 }), rules);
  // 条件：加到开头，再移入“如果”块（替换其原有条件）
  rules = E.putCond(rules, { rule: id, path: null }, { t: 'chance', p: 0.3 });
  rules = E.moveCond(rules, { rule: id, path: null, i: 0 }, { rule: id, path: [1] });
  assert.equal(rules[0].if.length, 0);
  assert.equal(rules[0].do[1].cond.p, 0.3);
  // 移除“如果”块的条件：块被拆开，其中的动作留在原位
  rules = E.removeCond(rules, { rule: id, path: [1] });
  assert.deepEqual(ts(), ['heal', 'sp']);
  // 嵌套三层可以，四层不放
  let deep = E.makeStep('if');
  deep.do.push(E.makeStep('if'));
  deep.do[0].do.push(E.makeStep('if'));
  const before = rules;
  rules = E.putStep(rules, { rule: id, parent: [], index: 0 }, deep);
  assert.notEqual(rules, before);
  assert.equal(E.putStep(rules, { rule: id, parent: [0, 0, 0], index: 0 }, E.makeStep('if')), rules);
  // 修改后的结果经规整后不变（编辑器写出的就是合法的）
  assert.deepEqual(normalizeRules(rules), rules);
  // 拖出后单独成一条：更换触发时保留可保留的对象
  rules = E.addRule(rules, E.makeRule(rules, { when: 'kill', at: { x: 10.4, y: -3 } }));
  assert.deepEqual(rules[1].at, { x: 10, y: 0 });
  rules = E.patchTrigger(rules, rules[1].id, { who: 'allies' });
  rules = E.setTrigger(rules, rules[1].id, 'skillStart');
  assert.deepEqual(rules[1].when, { t: 'skillStart', who: 'allies' });
});

test('导出：通用解释器接不住的触发（放上场时）报问题，不悄悄丢掉', async () => {
  const { lowerBondRules, lowerTraitRules } = await import('../src/core/rules/lower.js');
  const { normalizeRules } = await import('../src/core/rules/ir.js');
  const rules = normalizeRules([{ id: 'r1', tier: 1, when: { t: 'place', who: 'members' }, do: [{ t: 'funds', value: 2 }] }]);
  const out = lowerBondRules(rules, { bond: 'x', core: false });
  assert.equal(out.prep.length, 0);
  assert.match(out.problems.join(), /放上场时/);
  // 特质中的简单效果使用原版 DSL，可以导出
  const t = lowerTraitRules(normalizeRules([{ id: 'r1', when: { t: 'place', who: 'self' }, do: [{ t: 'funds', value: 2 }] }]), { char: 'c', shop: true });
  assert.deepEqual(t.problems, []);
  assert.equal(t.dsl.length, 1);
});

test('官方说明解析成积木：整行认出来或者整行留下；认出来的读回去和原文一个意思', async () => {
  const { parseLine, parseText } = await import('../src/core/rules/parse.js');
  const { ruleText } = await import('../src/core/rules/ir.js');
  const names = { 测试盟约: 'testShip', 另一个: 'otherShip' };
  const ctx = { attach: 'trait', bondByName: (n) => names[n] ?? null, itemByName: (n) => (n === '短剑' ? 'item_x' : null) };
  const one = (line, c = ctx) => {
    const got = parseLine(line, c);
    assert.ok(got && got.length === 1, `认不出来：${line}`);
    return got[0];
  };
  const text = (r) => ruleText(r, { bond: (id) => ({ testShip: '测试盟约', otherShip: '另一个' })[id] ?? id, item: () => '短剑' });
  // 备战：时机、层数、无需激活、整备区、每有…、上限
  assert.equal(text(one('<休整期结束时>使已激活的【测试盟约】层数+4')), '休整期结束时，使已激活的【测试盟约】层数+4');
  assert.deepEqual(one('<获得时>【测试盟约】【另一个】层数+5（无需激活盟约）').do[0], { t: 'layers', which: 'pick', bond: ['testShip', 'otherShip'], value: { n: 5 }, needActive: 'no' });
  assert.deepEqual(one('<获得时>【测试盟约】层数+6、【另一个】层数+3（无需激活盟约）').do.map((s) => [s.bond, s.value.n]), [[['testShip'], 6], [['otherShip'], 3]]);
  const top = one('<休整期结束时>当前激活且层数最多的盟约层数+2，此干员在整备区时也有效');
  assert.deepEqual(top.if, [{ t: 'inBench', need: 'always' }]);
  assert.deepEqual(one('<休整期结束时>本回合每花费3资金，使已激活的【测试盟约】层数+2').do[0].value, { n: 0, per: { add: 2, what: 'roundSpend', every: 3 } });
  assert.deepEqual(one('<休整期结束时>本回合每获得过1名干员(已获得{showtag_value_1}名)，使已激活的【测试盟约】层数+1（每回合至多叠加12层）').do[0].value, { n: 0, per: { add: 1, what: 'roundGain' }, max: 12 });
  assert.equal(one('<售出时>进入下个休整期额外获得2资金').do[0].t, 'nextFunds');
  assert.deepEqual(one('<获得时>获得1件“短剑”').do[0], { t: 'item', source: 'pick', item: 'item_x', count: { n: 1 } });
  assert.deepEqual(one('<刷新时>若为本回合首次主动刷新，使已激活的【测试盟约】层数+4（此干员在整备区也生效）').if, [{ t: 'first', per: 'round' }, { t: 'inBench', need: 'always' }]);
  // 战斗：随层数变化的属性（多个盟约合计）、开启技能时加层（每场上限）、首次、常驻属性
  const attr = one('【测试盟约】【另一个】每叠加3层，本干员攻击力+1%');
  assert.deepEqual(attr.when, { t: 'always' });
  assert.deepEqual(attr.do[0].value, { n: 0, layer: { add: 0.01, every: 3, bond: ['testShip', 'otherShip'] } });
  assert.match(text(attr), /【测试盟约】【另一个】每叠加3层\+1%/);
  const sk = one('<战斗中>每次开启技能时使已激活的【测试盟约】层数+1（每回合至多叠加5层）');
  assert.deepEqual([sk.when, sk.do[0].t, sk.do[0].cap], [{ t: 'skillStart', who: 'self' }, 'layers', 5]);
  assert.deepEqual(one('<战斗中>首次开启技能时，使已激活的【测试盟约】层数+5').if, [{ t: 'first', per: 'battle' }]);
  assert.deepEqual(one('<战斗中>开启技能时，使自身已激活的盟约层数+2（每场作战至多6层）').do[0].which, 'ownActive');
  assert.deepEqual(one('攻击力和生命值+20%').do.map((s) => [s.stat, s.value.n]), [['atkPct', 0.2], ['hpPct', 0.2]]);
  assert.equal(parseLine('攻击力和生命值+20%；【测试盟约】每叠加3层，本干员攻击力+1%', ctx).length, 2);
  // 无法识别的整行保留：找不到的盟约、只能识别半句的行
  assert.equal(parseLine('<休整期结束时>使已激活的【没有这个】层数+4', ctx), null);
  assert.equal(parseLine('只需2个相同的本干员即可合成精锐', ctx), null);
  assert.equal(parseLine('<休整期结束时>使已激活的【测试盟约】层数+4（若已激活【没有这个】此特质在整备区也有效）', ctx), null);
  // “若已激活【A】/【B】此特质在整备区也有效”：其中任意一个已激活时才算上整备区
  assert.deepEqual(one('<休整期结束时>使已激活的【测试盟约】层数+4（若已激活【另一个】此特质在整备区也有效）').if, [{ t: 'inBench', need: 'active', bond: ['otherShip'] }]);
  // 盟约：在场N名 → 档位；每叠加 / 达到N层
  const bctx = { attach: 'addon', bondByName: (n) => names[n] ?? null, thisBond: '测试盟约', tierOf: (n) => [3, 6].indexOf(n) + 1 || null };
  assert.equal(one('<在场6名不同【测试盟约】干员>所有干员攻击速度+50', bctx).tier, 2);
  assert.deepEqual(one('<每叠加10层>获得一次2资金', bctx).when, { t: 'layersEvery', bond: 'this', n: 10 });
  assert.deepEqual(one('<达到50层>所有干员攻击速度+50', bctx).if, [{ t: 'layers', bond: 'this', n: 50 }]);
  // 策略：名字和提示不是效果；回合、复活
  const band = { attach: 'band', bondByName: (n) => names[n] ?? null, itemByName: (n) => (n === '突变细胞' ? 'item_c' : null) };
  assert.deepEqual(parseLine('【不稳定要素】', band), []);
  assert.deepEqual(parseLine('在<测试盟约>部分干员缺席时体验可能不完整', band), []);
  const r3 = one('【不稳定要素】第3回合获得1件特殊装备<突变细胞>', band);
  // 没写时间的“第3回合获得”与原版的 preparation_start_gain_chess_from_round 相同，在进入休整期时
  assert.deepEqual([r3.when, r3.if, r3.do[0].item], [{ t: 'prepStart' }, [{ t: 'round', mode: 'at', n: 3 }], 'item_c']);
  const rv = one('【命结之秘】战斗中前3个被击倒的干员立刻复活！', band);
  assert.deepEqual([rv.when.t, rv.do[0].t, rv.limit], ['death', 'revive', { perBattle: 3 }]);
  // 多行：识别出的编号，无法识别的列出
  const out = parseText('<获得时>获得1次免费刷新\n<获得时>获得1个野鬃或灰毫，小概率获得远牙\n<售出时>获得1次免费刷新', ctx);
  assert.deepEqual(out.rules.map((r) => r.id), ['r1', 'r2']);
  assert.deepEqual(out.rest, ['<获得时>获得1个野鬃或灰毫，小概率获得远牙']);
});

test('作者的写法：“3人：…”表示档位，“所有成员”“【本盟约】干员”表示本盟约的干员', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'bond', bondByName: () => null, thisBond: '拉特兰', tierOf: (n) => [3, 6].indexOf(n) + 1 || null };
  const one = (line) => {
    const got = parseLine(line, ctx);
    assert.ok(got && got.length === 1, `认不出来：${line}`);
    return got[0];
  };
  const r3 = one('3人：所有成员攻击力+20%');
  assert.deepEqual([r3.tier, r3.when, r3.do[0].who, r3.do[0].stat, r3.do[0].value], [1, { t: 'always' }, 'members', 'atkPct', { n: 0.2 }]);
  assert.equal(one('6 人时：【拉特兰】干员攻击力和生命值+10%').do.length, 2);
  const start = one('6人：战斗开始时所有成员攻击力+20%');
  assert.deepEqual([start.tier, start.when], [2, { t: 'battleStart' }]);
  // 没有这一档、其他盟约的干员、特质中的“成员”：不识别
  assert.equal(parseLine('4人：攻击力+20%', ctx), null);
  assert.equal(parseLine('3人：【炎】干员攻击力+20%', ctx), null);
  assert.equal(parseLine('3人：所有成员攻击力+20%', { attach: 'trait', bondByName: () => null }), null);
});

test('作者的写法：在场上放工程里的召唤物，按名字查找；没有这个召唤物、没写时机时不识别', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'bond', bondByName: () => null, thisBond: '拉特兰', tierOf: (n) => [3, 6].indexOf(n) + 1 || null, tokenByName: (n) => (n === '冰淇淋机' ? 's1' : null) };
  const act = (line, c = ctx) => parseLine(line, c)?.[0] ?? null;
  for (const [line, count, place] of [
    ['6人：战斗开始时在场上放一台冰淇淋机', 1, 'near'],
    ['6人：战斗开始时，场上出现2个“冰淇淋机”', 2, 'near'],
    ['6人：战斗开始时召唤冰淇淋机', 1, 'near'],
    ['6人：战斗开始时在地图最左侧放置两台冰淇淋机', 2, 'left'],
  ]) {
    const r = act(line);
    assert.ok(r, `认不出来：${line}`);
    assert.deepEqual([r.tier, r.when.t, r.do[0].t, r.do[0].token, r.do[0].count, r.do[0].place], [2, 'battleStart', 'summon', 's1', count, place], line);
  }
  assert.equal(act('6人：战斗开始时在场上放一台电风扇'), null);
  assert.equal(act('6人：在场上放一台冰淇淋机'), null);
  assert.equal(act('战斗开始时在场上放9台冰淇淋机'), null);
  // 没有召唤物名单的场合（官方说明的覆盖率统计）不受影响
  assert.equal(act('战斗开始时在场上放一台冰淇淋机', { attach: 'trait', bondByName: () => null }), null);
});

test('官方说明的其他写法：<被击倒时>、两个时机并列、期数标注、回复技力、所有已激活的盟约', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 不屈: 'buqu', 远见: 'yuanjian', 卡西米尔: 'kazi' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const got = (line, c = ctx) => {
    const r = parseLine(line, c);
    assert.ok(r, `认不出来：${line}`);
    return r;
  };
  const [death] = got('<被击倒时>使已激活的【不屈】层数+2');
  assert.deepEqual([death.when, death.do[0].t, death.do[0].bond], [{ t: 'death', who: 'self', swap: 'no' }, 'layers', ['buqu']]);
  // 两个备战时机：各成一条效果，动作相同
  const two = got('<进入休整期时><休整期结束时>使已激活的【远见】层数+4');
  assert.deepEqual(two.map((r) => r.when.t), ['prepStart', 'prepEnd']);
  assert.deepEqual(two[0].do, two[1].do);
  // “【145】”只是期数标注
  const [kazi] = got('【145】【卡西米尔】每叠加3层，本干员攻击速度+0.5');
  assert.deepEqual(kazi.do[0].value.layer, { add: 0.5, every: 3, bond: 'kazi' });
  assert.equal(got('<获得时>自身所属的盟约层数+8')[0].do[0].which, 'own');
  assert.equal(got('<进入休整期时>使自身及身前一格干员已激活的盟约层数+2')[0].do[0].which, 'neighbors');
  assert.equal(got('【卡西米尔】每叠加10层，本干员自然技力回复速度+0.15/秒')[0].do[0].stat, 'spRegen');
  const [sp] = got('<战斗中>每次开启技能时使身前一格干员回复2点技力');
  assert.deepEqual([sp.when.t, sp.do[0]], ['skillStart', { t: 'sp', who: 'front', value: { n: 2 } }]);
  const bond = { attach: 'addon', thisBond: '助力', bondByName: () => null, tierOf: () => null };
  const [all] = got('休整期结束时，使当前所有已激活的盟约层数+2', bond);
  assert.deepEqual([all.when.t, all.do[0].which], ['prepEnd', 'allActive']);
  // 不识别：没有时机的回复技力；“战斗中”与备战时机并列；盟约中的期数标注
  assert.equal(parseLine('自身获得2点sp', ctx), null);
  assert.equal(parseLine('<战斗中><休整期结束时>使已激活的【远见】层数+4', ctx), null);
  assert.equal(parseLine('【145】所有干员攻击力+10%', bond), null);
});


test('普通和精锐两种写法合成一条：只差数字时精锐数写进 elite，别的不一样就不合', async () => {
  const { parseLine, mergeElite } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: (n) => (n === '炎' ? 'yan' : null) };
  const one = (s) => parseLine(s, ctx)[0];
  const m = mergeElite(one('<休整期结束时>使已激活的【炎】层数+4'), one('<休整期结束时>使已激活的【炎】层数+8'));
  assert.deepEqual(m.do[0].value, { n: 4, elite: 8 });
  const p = mergeElite(one('<休整期结束时>本回合每花费3资金，使已激活的【炎】层数+2'), one('<休整期结束时>本回合每花费2资金，使已激活的【炎】层数+4'));
  assert.equal(p.do[0].value.per.eliteAdd, 4);
  assert.equal(p.do[0].value.per.eliteEvery, 2);
  assert.equal(mergeElite(one('<休整期结束时>使已激活的【炎】层数+4'), one('<获得时>获得1次免费刷新')), null);
});

test('AI 兜底：说明由词表生成；回答逐条规整检查，词表外的积木和找不到的盟约都标出来', async () => {
  const { blocksDoc, blocksTask, checkBlocksReply } = await import('../src/core/rules/aiBlocks.js');
  const { TRIGGERS, CONDITIONS, ACTIONS } = await import('../src/core/rules/vocab.js');
  const doc = blocksDoc();
  for (const k of [...Object.keys(TRIGGERS), ...Object.keys(CONDITIONS), ...Object.keys(ACTIONS).filter((x) => x !== 'official')]) assert.ok(doc.includes(`\`${k}\``), k);
  const task = blocksTask({ attach: 'trait', lines: ['甲行', '', '乙行'], bonds: [{ id: 'yan', name: '炎' }] });
  assert.match(task, /1\. 甲行\n2\. 乙行/);
  assert.match(task, /`yan` 炎/);
  const out = checkBlocksReply({
    rules: [
      { line: 1, when: { t: 'kill', who: 'self' }, do: [{ t: 'dp', value: 1 }], tier: 2 },
      { line: 2, when: { t: 'prepEnd' }, do: [{ t: 'layers', which: 'pick', bond: ['nope'], value: 2 }] },
      { line: 9, when: { t: 'kill' }, do: [{ t: 'official', text: 'x' }] },
      { when: { t: 'teleport' }, do: [] },
    ],
    unsupported: ['乙行', 3],
  }, { attach: 'trait', lines: ['甲行', '乙行'], bonds: (id) => id === 'yan' });
  assert.equal(out.rules[0].problems.length, 0);
  assert.equal(out.rules[0].rule.tier, undefined);
  assert.equal(out.rules[0].line, 1);
  assert.match(out.rules[1].problems.join(), /找不到盟约“nope”/);
  assert.equal(out.rules[2].line, null);
  assert.match(out.rules[2].problems.join(), /只能照搬官方/);
  assert.equal(out.rules[3].rule, null);
  assert.deepEqual(out.unsupported, ['乙行']);
  assert.match(checkBlocksReply({}, { attach: 'band', lines: [] }).problems[0], /没有 rules/);
  // 新建的召唤物：积木引用它的 id 时写成 new:<id>，与工程中同名的 key 不混淆；没有新建的 id 视为不存在
  assert.match(doc, /`maxHp`[\s\S]*`trigger`/);
  const made = checkBlocksReply({
    rules: [
      { line: 1, when: { t: 'battleStart' }, do: [{ t: 'if', cond: { t: 'chance', pct: 0.5 }, do: [{ t: 'summon', token: 's1', count: 1 }] }] },
      { line: 2, when: { t: 'battleStart' }, do: [{ t: 'summon', token: 'zz', count: 1 }] },
    ],
    summons: [{ id: 's1', name: '冰淇淋机', style: 'wall', stats: { maxHp: 3000, atk: 0 } }],
    balance: ['偏强', 7],
  }, { attach: 'addon', lines: ['甲行', '乙行'], tokens: new Set(['s1']) });
  assert.match(JSON.stringify(made.rules[0].rule), /"token":"new:s1"/);
  assert.match(made.rules[0].text, /冰淇淋机/);
  assert.match(made.rules[1].problems.join(), /召唤物“zz”/);
  assert.deepEqual([made.summons.map((s) => [s.ref, s.name, s.stats.maxHp]), made.balance], [[['s1', '冰淇淋机', 3000]], ['偏强']]);
  assert.match(checkBlocksReply({ rules: [], summons: [{ id: 's1', name: '甲', style: 'wall', stats: { maxHp: -5 } }] }, { attach: 'band', lines: [] }).problems.join(), /生命/);
});

test('导出：交给通用解释器的规则里，召唤物的工程 key 换成导出的记录 id（策略、特质、盟约的积木都一样）', async () => {
  const { resolveTokens } = await import('../src/server/exporter.js');
  const project = { pluginId: 'my-plugin', summons: [{ key: 's1' }] };
  const rules = [
    { id: 'a', owner: { kind: 'band', band: 'b' }, when: { t: 'battleStart' }, if: [], act: { t: 'summon', token: 's1', count: 1, place: 'near' } },
    { id: 'b', owner: { kind: 'bond', bond: 'x' }, when: { t: 'every', sec: 5 }, if: [], act: { t: 'refill', who: 'summons', token: 's1', value: { n: 1 } } },
    { id: 'c', owner: { kind: 'trait', char: 'c' }, when: { t: 'battleStart' }, if: [], act: { t: 'summon', token: 'token_official', count: 1 } },
  ];
  const out = resolveTokens(rules, project);
  assert.equal(out[0].act.token, 'token_x_my_plugin_s1');
  assert.equal(out[1].act.token, 'token_x_my_plugin_s1');
  assert.equal(out[2].act.token, 'token_official', '不是工程里的召唤物就不动');
  assert.equal(rules[0].act.token, 's1', '不改原来的规则');
});

test('白话：“获得{value}资金”这类积木里受层数影响的数值，盟约写名字（几个盟约连着写），不写 id', async () => {
  const { ruleText } = await import('../src/core/rules/ir.js');
  const names = { thisBond: '拉特兰', bond: (id) => ({ a1: '甲盟约', b1: '乙盟约' })[id] ?? id };
  const one = { id: 'r', when: { t: 'roundStart' }, if: [], do: [{ t: 'funds', value: { n: 2, layer: { add: 1, every: 3, bond: 'a1' } } }] };
  assert.equal(ruleText(one, names), '每回合开始时，获得2，【甲盟约】每叠加3层再+1资金');
  const two = { ...one, do: [{ t: 'funds', value: { n: 0, layer: { add: 1, every: 1, bond: ['a1', 'b1'] } } }] };
  assert.match(ruleText(two, names), /【甲盟约】【乙盟约】每有1层\+1资金/);
  assert.doesNotMatch(ruleText(two, names), /a1|b1/);
});

test('散积木（还没接“当…时”）：单独存在 loose 里，不生效、不进说明、不导出', async () => {
  const { splitRules, isLoose } = await import('../src/core/rules/ir.js');
  const { normalizeBandAddon, setBandAddon } = await import('../src/core/bands.js');
  const { normalizeTrait } = await import('../src/core/traits.js');
  const { normalizeBond, normalizeAddon, addonUsed } = await import('../src/core/bonds.js');
  const funds = { t: 'funds', value: { n: 2 } };
  const real = { id: 'r1', when: { t: 'roundStart' }, if: [], do: [funds] };
  const loose = { id: 'r1', when: { t: 'none' }, if: [], do: [funds], at: { x: 5, y: 9 } };
  const empty = { id: 'r3', when: { t: 'none' }, if: [], do: [] };
  assert.equal(isLoose(loose), true);
  assert.deepEqual(normalizeRule(loose).when, { t: 'none' });
  // 保存时分开；两边的 id 不重复；不保留空项
  const s = splitRules([real, loose, empty]);
  assert.deepEqual(s.rules.map((r) => r.id), ['r1']);
  assert.deepEqual(s.loose.map((r) => [r.id, r.at]), [['r1x', { x: 5, y: 9 }]]);
  assert.deepEqual(splitRules([real]), { rules: [s.rules[0]] });
  // 检查：只是提示，不算问题；说明中没有触发
  const c = checkRule(normalizeRule(loose), { attach: 'band' });
  assert.deepEqual(c.problems, []);
  assert.match(c.warnings[0], /尚未接上“当…时”/);
  // 四个挂载点都分开保存
  assert.deepEqual(normalizeBandAddon({ band: 'b', rules: [loose] }).rules, []);
  assert.equal(normalizeBandAddon({ band: 'b', rules: [loose] }).loose.length, 1);
  assert.equal(normalizeTrait({ charId: 'c', rules: [real, loose] }).loose.length, 1);
  assert.equal(normalizeBond({ key: 'k', name: 'x', thresholds: [3], rules: [loose] }).loose.length, 1);
  const a = normalizeAddon({ bond: 'testShip', rules: [], loose: [loose] });
  assert.equal(a.loose.length, 1);
  assert.equal(addonUsed(a), true, '只有散积木也留着这条，不丢');
  // 只有散积木的策略也保留；全部删除后才移除
  let p = setBandAddon({ bandAddons: [] }, 'b', { rules: [], loose: [loose] });
  assert.equal(p.bandAddons.length, 1);
  p = setBandAddon(p, 'b', { rules: [], loose: [] });
  assert.equal(p.bandAddons.length, 0);
  // 导出：降级时只看 rules
  const band = normalizeBandAddon({ band: 'b', rules: [real, loose] });
  assert.equal(lowerBandRules(band.rules, { band: 'b' }).prep.length + lowerBandRules(band.rules, { band: 'b' }).battle.length >= 1, true);
  assert.ok(band.rules.every((r) => !isLoose(r)));
});

test('每 N 次：“自身每消耗7发子弹”“每击倒2名敌人”读成次数限制，白话按“每 N 次”读；条件和触发不在同一边时不识别', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 拉特兰: 'lat', 远见: 'visi', 突袭: 'raid' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const names = { bond: (id) => Object.keys(ids).find((k) => ids[k] === id) ?? id };
  const [ammo] = parseLine('<战斗中>自身每消耗7发子弹，使已激活的【拉特兰】层数+7、【远见】层数+3（每场战斗分别至多触发7次）', ctx);
  assert.deepEqual([ammo.when, ammo.limit], [{ t: 'ammoUsed', who: 'self' }, { perBattle: 7, every: 7 }]);
  assert.deepEqual(ammo.do.map((a) => [a.t, a.bond]), [['layers', ['lat']], ['layers', ['visi']]], '“已激活的”对后面一项同样有效');
  assert.equal(ruleText(ammo, names), '本干员每消耗7发弹药时，使已激活的【拉特兰】层数+7；使已激活的【远见】层数+3（每场战斗至多7次）');
  const [kill] = parseLine('<战斗中>每击倒2名敌人时，使已激活的【突袭】层数+1', ctx);
  assert.deepEqual([kill.when.t, kill.limit], ['kill', { every: 2 }]);
  assert.equal(parseLine('<战斗中>每击倒1名敌人时，使已激活的【突袭】层数+1', ctx)[0].limit, undefined, '每 1 次即不限');
  const [row] = parseLine('<战斗中>自身每消耗10发子弹，若同一行有3名干员，使已激活的【拉特兰】层数+2', ctx);
  assert.deepEqual(row.if, [{ t: 'sameRow', n: 3 }]);
  // 没有“每 N 次”读法的触发：在后面注明
  const hp = normalizeRule({ when: { t: 'hpBelow', who: 'self', p: 0.5 }, do: [{ t: 'dp', value: 1 }], limit: { every: 2 } });
  assert.match(ruleText(hp), /（每2次生效1次）$/);
  // 备战才有的条件用在战斗的效果里：不识别
  assert.equal(parseLine('<战斗中>开启技能时，若当前为奇数回合，使已激活的【突袭】层数+1', ctx), null);
});

test('触发者：“攻击范围内每有一名敌人被击倒”“身前一格的干员每消耗7发弹药”“对每名敌人首次造成伤害时”等读成对应的触发者和条件', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 拉特兰: 'lat', 阿戈尔: 'egir', 迅捷: 'swift', 炎: 'yan' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const names = { bond: (id) => Object.keys(ids).find((k) => ids[k] === id) ?? id };
  const one = (line) => {
    const r = parseLine(line, ctx);
    assert.ok(r && r.length === 1, line);
    return r[0];
  };
  const kill = one('<战斗中>攻击范围内每有一名敌人被击倒使已激活的【拉特兰】层数+1（每回合至多叠加8层）');
  assert.deepEqual([kill.when, kill.do[0].cap], [{ t: 'death', who: 'enemiesInRange', swap: 'no' }, 8]);
  assert.equal(ruleText(kill, names), '攻击范围内的敌人被击倒时，使已激活的【拉特兰】层数+1（每场战斗至多8层）');
  assert.deepEqual(one('<战斗中>攻击范围内每有一名敌人被击倒，使已激活的【拉特兰】层数+1').when, { t: 'death', who: 'enemiesInRange', swap: 'no' });
  assert.deepEqual(one('<战斗中>攻击范围内每有一名我方干员部署使已激活的【阿戈尔】层数+2（每场战斗至多叠加20层）').when, { t: 'deploy', who: 'alliesInRange' });
  for (const [where, who] of [['身前一格的', 'front'], ['自身周围4格的', 'around4'], ['周围八格', 'around8']]) {
    const r = one(`<战斗中>${where}干员每消耗7发弹药，使已激活的【拉特兰】层数+1`);
    assert.deepEqual([r.when, r.limit], [{ t: 'ammoUsed', who }, { every: 7 }], where);
  }
  const cold = one('<战斗中>对每名敌人首次造成伤害时使目标陷入2秒寒冷');
  assert.deepEqual([cold.when, cold.if, cold.do[0].who, cold.do[0].status, cold.do[0].sec], [{ t: 'hitDealt', who: 'self' }, [{ t: 'firstOnTarget' }], 'target', 'cold', { n: 2 }]);
  assert.equal(ruleText(cold), '本干员造成伤害时，对这名目标是第一次时，使目标敌人寒冷2秒');
  assert.deepEqual(one('<战斗中>周围八格每有一名敌人触发元素损伤爆发使自身已激活的盟约层数+1（每回合至多叠加8层）').when, { t: 'elementBurst', who: 'enemiesAround' });
  assert.deepEqual(one('<战斗中>攻击范围内每有一名敌人触发元素损伤爆发使已激活的【炎】层数+1').when, { t: 'elementBurst', who: 'enemiesInRange' });
  assert.deepEqual(one('<战斗中>攻击范围内每有一名敌人陷入恐惧使已激活的【迅捷】层数+4（每回合至多叠加20层）').when, { t: 'enemyStatus', who: 'enemiesInRange', status: 'fear' });
  assert.deepEqual(one('<战斗中>攻击范围内每有一名敌人进入冻结，使已激活的【迅捷】层数+1').when.status, 'freeze');
  assert.deepEqual(one('<战斗中>攻击范围内每有一名敌人陷入法术脆弱使已激活的【迅捷】层数+1').when.status, 'artsFragile', '长的状态名优先');
  assert.deepEqual(one('<战斗中>攻击范围内每有一名敌人陷入眩晕使已激活的【迅捷】层数+1').when.status, 'stun', '官方的另一种叫法');
  // 触发只在战斗中：写成备战的时机不识别
  assert.equal(parseLine('<休整期结束时>攻击范围内每有一名敌人被击倒使已激活的【拉特兰】层数+1', ctx), null);
});

test('触发者：每种触发只能选对得上的一方；规整时选错的换成默认', () => {
  for (const t of Object.keys(TRIGGERS)) {
    const list = subjectWho(t);
    if (!TRIGGERS[t].who) {
      assert.deepEqual(list, [], t);
      continue;
    }
    assert.ok(list.includes(TRIGGERS[t].who), `${t} 的默认触发者可选`);
    for (const w of list) assert.equal(normalizeRule({ when: { t, who: w }, do: [{ t: 'dp', value: 1 }] })?.when.who ?? w, w, `${t}.${w}`);
  }
  assert.ok(subjectWho('death').includes('enemiesInRange') && subjectWho('death').includes('members'), '被击倒时两方都行');
  assert.ok(!subjectWho('hitDealt').includes('enemies'), '造成伤害的只能是我方');
  assert.ok(!subjectWho('enemyStatus').includes('members'), '陷入状态的只能是敌人');
  assert.ok(!subjectWho('buy').includes('front'), '身前一格只在战斗中能作为触发者');
  assert.equal(normalizeRule({ when: { t: 'hitDealt', who: 'enemies' }, do: [{ t: 'dp', value: 1 }] }).when.who, 'members');
});

test('战斗的触发和条件：击倒单位、被击倒或与替身切换、范围内的敌人和干员进入沉睡或晕眩；攻击海怪敌人时攻击力提升至150%、攻击束缚和停顿状态的敌人造成的伤害提升', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 阿戈尔: 'egir', 不屈: 'buqu', 萨尔贡: 'sargon', 精准: 'prec', 炎: 'yan', 突袭: 'assault' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const names = { bond: (id) => Object.keys(ids).find((k) => ids[k] === id) ?? id };
  const one = (line) => {
    const r = parseLine(line, ctx);
    assert.ok(r && r.length === 1, line);
    return r[0];
  };
  const unit = one('<战斗中>每击倒2名单位时，使已激活的【阿戈尔】层数+1');
  assert.deepEqual([unit.when, unit.limit], [{ t: 'kill', who: 'self', victim: 'unit' }, { every: 2 }]);
  assert.equal(ruleText(unit, names), '本干员每击倒2名单位时，使已激活的【阿戈尔】层数+1');
  assert.equal(one('<战斗中>首次击倒敌人或我方干员时，使已激活的【阿戈尔】层数+3').when.victim, 'unit');
  assert.equal(one('击倒敌人时，使已激活的【阿戈尔】层数+2').when.victim, 'enemy');
  const swap = parseLine('<战斗中>自身被击倒或替身与本体进行切换时，使已激活的【阿戈尔】层数+5、【不屈】层数+5', ctx)[0];
  assert.deepEqual(swap.when, { t: 'death', who: 'self', swap: 'yes' });
  assert.equal(ruleText(swap, names), '本干员被击倒或与替身切换时，使已激活的【阿戈尔】层数+5；使已激活的【不屈】层数+5');
  assert.equal(one('<战斗中>自身被击倒或与傀儡发生替换时使已激活的【不屈】层数+2').when.swap, 'yes');
  const sleep = one('<战斗中>每当范围内有敌人或干员进入沉睡或晕眩时，使已激活的【萨尔贡】【精准】层数+1（每场战斗至多24层）');
  assert.deepEqual(sleep.when, { t: 'enemyStatus', who: 'unitsInRange', status: ['sleep', 'stun'] });
  assert.equal(ruleText(sleep, names), '攻击范围内的敌人和干员陷入沉睡或晕眩时，使已激活的【萨尔贡】【精准】层数+1（每场战斗至多24层）');
  assert.equal(one('<战斗中>周围八格每有一名敌人或干员进入沉睡或眩晕时使身后一格干员已激活的盟约层数+1').when.who, 'unitsAround8');
  // 状态选几种：去掉重复和不认识的，只剩一种时存回字符串
  assert.deepEqual(normalizeRule({ when: { t: 'enemyStatus', status: ['sleep', 'sleep', 'nope', 'stun', 'freeze', 'cold'] }, do: [{ t: 'dp' }] }).when.status, ['sleep', 'stun', 'freeze']);
  assert.equal(normalizeRule({ when: { t: 'enemyStatus', status: ['nope', 'stun'] }, do: [{ t: 'dp' }] }).when.status, 'stun');
  assert.equal(normalizeRule({ when: { t: 'enemyStatus', status: 'cold' }, do: [{ t: 'dp' }] }).when.status, 'cold');
  // 攻击某种敌人、处于某种状态的敌人：伤害结算之前
  const sea = one('攻击海怪敌人时攻击力提升至150%');
  assert.deepEqual([sea.when, sea.if, sea.do], [{ t: 'beforeHit', who: 'self' }, [{ t: 'enemyKind', who: 'target', kind: 'seamonster' }], [{ t: 'hitScale', mode: 'atk', value: { n: 1.5 } }]]);
  assert.equal(ruleText(sea, names), '本干员即将对敌人造成伤害时，目标敌人是海怪时，这次攻击力提升至150%');
  assert.equal(one('攻击无人机敌人时攻击力提升至200%').if[0].kind, 'drone');
  const bind = one('【炎】【突袭】每叠加3层，本干员攻击束缚和停顿状态的敌人造成的伤害提升1%');
  assert.deepEqual(bind.if, [{ t: 'has', who: 'target', status: ['bind', 'sluggish'], neg: 'no' }]);
  assert.deepEqual(bind.do[0], { t: 'hitScale', mode: 'add', value: { n: 0, layer: { add: 0.01, every: 3, bond: ['yan', 'assault'] } } });
  // “这次伤害提升”只能接在“即将对敌人造成伤害时”后面；不是这个时机的“攻击力提升至…”不认
  assert.deepEqual(checkRule(normalizeRule({ when: { t: 'attack', who: 'self' }, do: [{ t: 'hitScale' }] }), { attach: 'trait' }).warnings, ['“这次伤害”只在“即将对敌人造成伤害时”有效。']);
  assert.deepEqual(checkRule(sea, { attach: 'trait' }).warnings, []);
  assert.equal(parseLine('<战斗中>攻击力提升至150%', ctx), null);
  // 触发者：陷入状态的可以是敌人，或者“敌人和干员”；不能只是我方
  assert.ok(subjectWho('enemyStatus').includes('unitsInRange') && !subjectWho('enemyStatus').includes('allies'));
  assert.ok(!subjectWho('kill').includes('unitsInRange'));
});

test('对象按盟约筛选：“周围八格的【阿戈尔】干员”“所有【叙拉古】干员每击倒一名敌人”；只在战斗中、只有能筛选的对象才保留；叠层上限只能照搬官方', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 阿戈尔: 'egir', 叙拉古: 'syr' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const names = { bond: (id) => Object.keys(ids).find((k) => ids[k] === id) ?? id };
  const [sp] = parseLine('<战斗中>自身被击倒或与替身发生替换时使周围八格的【阿戈尔】干员回复5点技力', ctx);
  assert.deepEqual(sp.do, [{ t: 'sp', who: 'around8', value: { n: 5 }, whoBond: ['egir'] }]);
  assert.equal(ruleText(sp, names), '本干员被击倒或与替身切换时，为周围8格的【阿戈尔】干员回复5点技力');
  const [kill] = parseLine('<战斗中>所有【叙拉古】干员每击倒一名敌人使已激活的【叙拉古】层数+4（每场战斗至多叠加40层）', ctx);
  assert.deepEqual(kill.when, { t: 'kill', who: 'allies', victim: 'enemy', whoBond: ['syr'] });
  assert.equal(ruleText(kill, names), '所有【叙拉古】干员击倒敌人时，使已激活的【叙拉古】层数+4（每场战斗至多40层）');
  assert.equal(parseLine('<战斗中>所有【没有这个】干员每击倒一名敌人使已激活的【叙拉古】层数+4', ctx), null, '找不到的盟约整行不认');
  // 规整：不能筛选的对象、备战中的效果去掉 whoBond；重复的去掉
  const keep = normalizeRule({ when: { t: 'battleStart' }, if: [{ t: 'onBoard', who: 'allies', whoBond: ['egir', 'egir'] }], do: [{ t: 'heal', who: 'front', whoBond: ['egir'] }] });
  assert.deepEqual([keep.if[0].whoBond, keep.do[0].whoBond], [['egir'], ['egir']]);
  assert.equal(normalizeRule({ when: { t: 'battleStart' }, do: [{ t: 'heal', who: 'self', whoBond: ['egir'] }] }).do[0].whoBond, undefined);
  assert.equal(normalizeRule({ when: { t: 'prepEnd' }, do: [{ t: 'price', who: 'allies', whoBond: ['egir'] }] }).do[0].whoBond, undefined);
  assert.deepEqual(checkRule(keep, { attach: 'trait', bonds: (b) => b === 'syr' }).problems, ['找不到盟约“egir”。']);
  // 官方特质的叠层上限可以用积木改
  const cap = normalizeRule({ when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'self', stat: 'layerCap', value: 5 }] });
  assert.deepEqual(checkRule(cap, { attach: 'trait' }).problems, []);
});

test('授予特质：“使身前一格干员获得特质“…””按一行读出引号里的效果再授予；只用于战斗；由通用解释器运行', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 精准: 'prec', 谢拉格: 'kj', 卡西米尔: 'kz' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const names = { bond: (id) => Object.keys(ids).find((k) => ids[k] === id) ?? id };
  const read = (line) => {
    const r = parseLine(line, ctx);
    assert.ok(r, line);
    return r.map((x) => ruleText(x, names));
  };
  assert.deepEqual(read('<战斗开始时>使身前一格干员获得特质“开启技能时使已激活【精准】层数+1”（每场战斗至多10层）'),
    ['使身前一格的干员获得这条特质“本干员开启技能时，使已激活的【精准】层数+1（每场战斗至多10层）”']);
  assert.deepEqual(read('<战斗开始时>使身前一格干员获得特质“<开启技能时>使自身已激活的盟约层数+1（每回合至多叠加7层）”'),
    ['使身前一格的干员获得这条特质“本干员开启技能时，使自身已激活的盟约层数+1（每场战斗至多7层）”']);
  assert.deepEqual(read('<战斗开始时>使同一行最右边一名干员获得特质“<部署时>使已激活的【卡西米尔】【精准】层数+4（每场作战至多24层）”'),
    ['使同一行最右边的干员获得这条特质“本干员部署时，使已激活的【卡西米尔】【精准】层数+4（每场战斗至多24层）”']);
  const [kj] = parseLine('<战斗开始时>使身前一格【谢拉格】干员获得特质“范围内1名敌人进入冻结时，有60%概率使已激活的【谢拉格】层数+1”', ctx);
  assert.deepEqual(kj.grant, { who: 'front', whoBond: ['kj'] });
  assert.equal(kj.when.who, 'enemiesInRange');
  const [kz] = parseLine('【145】<战斗开始时>使自身和身前一格干员获得特质“【卡西米尔】每叠加3层，攻击速度+1”', ctx);
  assert.deepEqual([kz.when.t, kz.grant.who, kz.do[0].who], ['always', 'selfFront', 'self']);
  assert.equal(parseLine('<战斗开始时>使身前一格干员获得特质“<进入休整期时>获得1资金”', ctx), null, '引号里只能是战斗中的效果');
  assert.equal(parseLine('<战斗开始时>使身前一格【没有这个】干员获得特质“开启技能时使已激活【精准】层数+1”', ctx), null, '找不到的盟约整行不认');
  // 规整：备战中的效果去掉 grant；不能授予的对象改为默认的身前一格
  assert.equal(normalizeRule({ when: { t: 'prepEnd' }, do: [{ t: 'funds', value: 1 }], grant: { who: 'front' } }).grant, undefined);
  assert.deepEqual(normalizeRule({ when: { t: 'battleStart' }, do: [{ t: 'dp', value: 1 }], grant: { who: 'enemies' } }).grant, { who: 'front' });
  assert.deepEqual(checkRule(kj, { attach: 'trait', bonds: (b) => b === 'prec' }).problems, ['找不到盟约“kj”。']);
  // 授予的效果不照搬官方特质、不用特质 DSL，交给通用解释器并带上 grant
  const deploy = normalizeRule({ when: { t: 'deploy', who: 'self' }, do: [{ t: 'layers', which: 'pick', bond: ['prec'], value: 4 }], grant: { who: 'rowEnd' } });
  const low = lowerTraitRules([deploy], { char: 'c1', shop: true });
  assert.deepEqual([low.official.length, low.dsl.length, low.battle.length], [0, 0, 1]);
  assert.deepEqual(low.battle[0].grant, { who: 'rowEnd' });
});

test('官方盟约说明的 {i}（受层数影响）读成随本盟约层数增长的数值；盟约的主体和时机写法；伤害提升至、不处于某种状态', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 炎: 'yan', 谢拉格: 'kj', 维多利亚: 'vic' };
  const ctx = (thisBond, params) => ({ attach: 'addon', thisBond, bondByName: (n) => ids[n] ?? null, tierOf: (n) => [3, 6].indexOf(n) + 1 || null, templateParams: new Map(params) });
  const one = (line, c) => {
    const r = parseLine(line, c);
    assert.ok(r, line);
    return r;
  };
  const yan = ctx('炎', [[0, { base: 0.23, perStack: 0.009 }]]);
  const [atk] = one('【炎】干员攻击力+{0:0%}（受层数影响）', yan);
  assert.deepEqual(atk.do, [{ t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0.23, layer: { add: 0.009, every: 1, bond: 'this' } }, dur: 'battle', max: { n: 0 }, stack: 'auto' }]);
  assert.equal(ruleText(atk, { thisBond: '炎' }), '本盟约干员攻击力+23%，【炎】每有1层再+0.9%');
  // 概率、叠加上限、持续秒数也可以随层数变化
  const [swift] = one('【炎】干员技能结束时有{0:0%}概率（受层数影响）立刻回复12点技力', ctx('炎', [[0, { base: 0.2, perStack: 0.0035 }]]));
  assert.deepEqual([swift.when, swift.if, swift.do], [{ t: 'skillEnd', who: 'members' }, [{ t: 'chance', p: { n: 0.2, layer: { add: 0.0035, every: 1, bond: 'this' } } }], [{ t: 'sp', who: 'self', value: { n: 12 } }]]);
  const [kz] = one('每次有干员部署时【炎】干员攻击力+20%（至多+{0:0%}），持续至战斗结束（受层数影响）', ctx('炎', [[0, { base: 0.5, perStack: 0.01 }]]));
  assert.deepEqual([kz.when, kz.do[0].max], [{ t: 'deploy', who: 'allies' }, { n: 0.5, layer: { add: 0.01, every: 1, bond: 'this' } }]);
  const [sy] = one('【炎】干员部署后攻击速度+{0:0}，持续{1:0}秒（受层数影响）', ctx('炎', [[0, { base: 25, perStack: 0.8 }], [1, { base: 32, perStack: 0.4 }]]));
  assert.deepEqual([sy.when, sy.do[0].value, sy.do[0].dur, sy.do[0].sec], [{ t: 'deploy', who: 'members' }, { n: 25, layer: { add: 0.8, every: 1, bond: 'this' } }, 'sec', { n: 32, layer: { add: 0.4, every: 1, bond: 'this' } }]);
  const [wind] = one('<在场6名不同【谢拉格】干员>战场上每25秒吹过一阵寒风使敌人寒冷{1:0}秒（受层数影响）', ctx('谢拉格', [[1, { base: 20, perStack: 0.1 }]]));
  assert.deepEqual([wind.tier, wind.when, wind.do], [2, { t: 'every', sec: 25 }, [{ t: 'wind', sec: { n: 20, layer: { add: 0.1, every: 1, bond: 'this' } } }]]);
  // “对寒冷和冻结敌人额外提升至”：拆成不处于、处于这两种状态的两条
  const kj = one('【谢拉格】干员伤害提升至125%，对寒冷和冻结敌人额外提升至{0:0%}（受层数影响）', ctx('谢拉格', [[0, { base: 1.35, perStack: 0.01 }]]));
  assert.deepEqual(kj.map((r) => [r.when, r.if, r.do[0].mode, r.do[0].value]), [
    [{ t: 'beforeHit', who: 'members' }, [{ t: 'has', who: 'target', status: ['cold', 'freeze'], neg: 'yes' }], 'to', { n: 1.25 }],
    [{ t: 'beforeHit', who: 'members' }, [{ t: 'has', who: 'target', status: ['cold', 'freeze'], neg: 'no' }], 'to', { n: 1.35, layer: { add: 0.01, every: 1, bond: 'this' } }],
  ]);
  const [vic] = one('携带装备的【维多利亚】干员伤害提升至{0:0%}（受层数影响）', ctx('维多利亚', [[0, { base: 1.25, perStack: 0.008 }]]));
  assert.deepEqual(vic.when, { t: 'beforeHit', who: 'equipped', whoBond: ['this'] });
  // 没有数值、数值落在不能随层数变化的参数上时整行不认
  assert.equal(parseLine('【炎】干员攻击力+{0:0%}（受层数影响）', ctx('炎', [])), null);
  assert.equal(parseLine('【炎】干员攻击力+{0:0%}（受层数影响）', { ...yan, templateParams: undefined }), null);
  assert.equal(parseLine('第{0:0}回合开始时获得1资金', ctx('炎', [[0, { base: 3, perStack: 0 }]])), null);
  // 主体：高台、精锐、所有【X】干员、自身和周围8格；受到的伤害、技力消耗
  const plain = ctx('炎', []);
  assert.deepEqual(one('高台干员攻击力+10%', plain)[0].do[0].who, 'ranged');
  assert.deepEqual(one('<在场6名不同【炎】干员>精锐状态的干员技力消耗-30%', plain)[0].do[0], { t: 'buff', who: 'elite', stat: 'spCostPct', value: { n: -0.3 }, dur: 'battle', max: { n: 0 }, stack: 'auto' });
  assert.deepEqual(one('所有【谢拉格】干员攻击速度+12（至多+300），持续8秒', plain)[0].do[0], { t: 'buff', who: 'allies', stat: 'aspd', value: { n: 12 }, dur: 'sec', sec: { n: 8 }, max: { n: 300 }, stack: 'auto', whoBond: ['kj'] });
  assert.equal(one('【炎】干员及周围8格的干员攻击速度+10', plain)[0].do[0].who, 'selfAround8');
  // 只写“受到的伤害”时包括真实伤害；写明“物理和法术”时只算这两种（与原版【协防干员】相同）
  assert.deepEqual(one('所有干员受到的物理和法术伤害-20%', plain)[0].do[0].stat, 'physArtsTakenPct');
  assert.deepEqual(one('所有干员受到的伤害-20%', plain)[0].do[0].stat, 'takenPct');
  // 乌萨斯：属性和“击倒其他单位时”各成一条
  const us = one('【炎】干员攻击力+5%，【炎】干员击倒其他单位时为【炎】叠加2层临时层数', plain);
  assert.deepEqual(us.map((r) => r.when), [{ t: 'always' }, { t: 'kill', who: 'members', victim: 'unit' }]);
  assert.deepEqual(us[1].do[0], { t: 'layers', which: 'pick', bond: ['this'], value: { n: 2 }, temp: 'yes', cap: 0 });
  assert.deepEqual(one('地面干员被击倒时，有20%概率立刻重新部署', plain)[0].do, [{ t: 'revive', who: 'self' }]);
  assert.deepEqual(one('刷新调度中心时，有20%概率使下次刷新不消耗资金', plain)[0].do, [{ t: 'freeRefresh', value: { n: 1 } }]);
});

test('获得：随机装备、几枚指定的装备、从几名干员中随机、当前人数最多盟约的干员；奇数回合；括号里的“；”不分句', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const chess = { 斯卡蒂: 'sk', 幽灵鲨: 'gs', 深巡: 'ds' };
  const ctx = { attach: 'trait', bondByName: () => null, itemByName: (n) => (n === '盟约之币' ? 'coin' : null), chessByName: (n) => chess[n] ?? null };
  const names = { item: (id) => id, chess: (id) => Object.keys(chess).find((k) => chess[k] === id) ?? id };
  const read = (line) => {
    const r = parseLine(line, ctx);
    assert.ok(r, line);
    return r.map((x) => ruleText(x, names));
  };
  assert.deepEqual(read('<进入休整期时>若当前为奇数回合，获得2件随机装备'), ['进入休整期时，当前为奇数回合时，获得2件随机装备（不高于调度中心等级）']);
  assert.deepEqual(read('<获得时>获得两枚“盟约之币”'), ['获得本干员时，获得2件“coin”']);
  assert.deepEqual(read('<进入休整期时>若同一行有3名干员，获得1个斯卡蒂、幽灵鲨或深巡，重复2次'), ['进入休整期时，同一行至少有3名干员时，获得2名干员：从斯卡蒂、幽灵鲨、深巡中随机']);
  assert.deepEqual(read('<进入休整期时>随机获得1名当前人数最多盟约的干员'), ['进入休整期时，获得1名当前人数最多盟约的干员（不高于调度中心等级）']);
  assert.deepEqual(read('<售出时>随机获得一名当前人数最多盟约的干员（不高于当前调度中心等级；无法获得自身）'), ['售出本干员时，获得1名当前人数最多盟约的干员（不高于调度中心等级，不会是本干员）']);
  // 找不到的干员：整句不识别
  assert.equal(parseLine('<进入休整期时>获得1个斯卡蒂、没有或深巡', ctx), null);
});

test('随机获得几件中的一件、小概率改为另一件：概率按原版随机池的权重算（精锐的装备池可以另有一组权重），算不出时不识别；“重复一次”共两件', async () => {
  const { parseLine, mergeElite } = await import('../src/core/rules/parse.js');
  const { poolList, rareChance, poolOdds } = await import('../src/core/rules/pools.js');
  const pools = poolList({
    coins: { kind: 'equip', weighted: [['coin', 45], ['tea', 45], ['compass', 10]], goldenWeights: [40, 40, 20] },
    wolves: { kind: 'chess', weighted: [['w1_a', 10], ['w2_a', 10], ['w3_a', 3]], goldenWeights: [1, 1, 1] },
    odd: { kind: 'chess', weighted: [['w1_a', 10], ['w2_a', 5], ['w3_a', 3]] },
    short: { kind: 'equip', weighted: [['coin', 1], ['tea', 1]], goldenWeights: [1] },
  }, (id) => ({ w1_a: 'w1', w2_a: 'w2', w3_a: 'w3' })[id]);
  assert.equal(pools.find((p) => p.kind === 'chess').golden, null, '干员池不区分精锐（与原版 SERVER_POOL_CHAR 相同）');
  assert.equal(pools.at(-1).golden, null, 'goldenWeights 与 weighted 不一样长时不用（与原版相同）');
  assert.equal(rareChance(pools, { kind: 'item', common: ['coin', 'tea'], rare: ['compass'] }), 0.1);
  assert.equal(rareChance(pools, { kind: 'item', common: ['coin', 'tea'], rare: ['compass'], elite: true }), 0.2);
  assert.equal(rareChance(pools, { kind: 'chess', common: ['w1', 'w2'], rare: ['w3'] }), 0.1304, '3 / 23，保留 4 位小数');
  assert.equal(rareChance(pools, { kind: 'chess', common: ['w1', 'w3'], rare: ['w2'] }), null, '权重不相同的分不成两组');
  assert.equal(rareChance(pools, { kind: 'item', common: ['coin'], rare: ['compass'] }), null, '没有恰好由这些装备组成的池');
  assert.equal(rareChance(pools, { kind: 'item', common: ['coin'], rare: ['tea'] }), 0.5);

  const items = { 盟约之币: 'coin', 萨尔贡浓茶: 'tea', 黄沙罗盘: 'compass', 手套: 'g', 狙击镜: 's', 身份牌: 'id' };
  const chess = { 野鬃: 'w1', 灰毫: 'w2', 远牙: 'w3' };
  const ctx = {
    attach: 'trait', bondByName: () => null, itemByName: (n) => items[n] ?? null, chessByName: (n) => chess[n] ?? null,
    poolOdds: (q) => poolOdds(pools, q),
  };
  const names = { item: (id) => Object.keys(items).find((k) => items[k] === id) ?? id, chess: (id) => Object.keys(chess).find((k) => chess[k] === id) ?? id };
  const one = (line, c = ctx) => {
    const r = parseLine(line, c);
    assert.ok(r, line);
    return r[0];
  };
  const coin = one('<进入休整期时>获得1件“盟约之币”或“萨尔贡浓茶”，有小概率发现“黄沙罗盘”');
  assert.deepEqual(coin.do, [{ t: 'item', source: 'odds', pool: ['coin', 'tea'], rare: ['compass'], chance: { n: 0.1 }, count: { n: 1 } }]);
  assert.equal(ruleText(coin, names), '进入休整期时，获得1件装备：从“盟约之币”、“萨尔贡浓茶”中随机，每件有10%的概率改为从“黄沙罗盘”中随机');
  const elite = one('<进入休整期时>获得2件“盟约之币”或“萨尔贡浓茶”，有概率发现“黄沙罗盘”', { ...ctx, elite: true });
  assert.deepEqual(mergeElite(coin, elite).do[0], { t: 'item', source: 'odds', pool: ['coin', 'tea'], rare: ['compass'], chance: { n: 0.1, elite: 0.2 }, count: { n: 1, elite: 2 } });
  assert.deepEqual(one('<进入休整期时>获得1件盟约之币或萨尔贡浓茶，重复2次，有概率发现黄沙罗盘').do[0].count, { n: 2 });
  const wolf = one('<获得时>获得1个野鬃或灰毫，小概率获得远牙');
  assert.equal(ruleText(wolf, names), '获得本干员时，获得1名干员：从野鬃、灰毫中随机，每名有13.04%的概率改为从远牙中随机');
  const gloves = one('<获得时>获得一件手套、狙击镜或身份牌，重复一次');
  assert.deepEqual(gloves.do, [{ t: 'item', source: 'list', pool: ['g', 's', 'id'], count: { n: 2 } }], '官方数据中“重复一次”共两件');
  // 原版没有对应的池、没有提供随机池时：整句不识别
  assert.equal(parseLine('<获得时>获得1个野鬃或远牙，小概率获得灰毫', ctx), null);
  assert.equal(parseLine('<获得时>获得1个野鬃或灰毫，小概率获得远牙', { ...ctx, poolOdds: undefined }), null);

  // 检查：没选改为的装备、概率超出 0–100%、这一期没有的装备
  const odds = (a) => checkRule(normalizeRule({ id: 'x', when: { t: 'gain', who: 'self' }, do: [{ t: 'item', source: 'odds', pool: ['coin'], rare: [], chance: { n: 0.1 }, count: { n: 1 }, ...a }] }), { attach: 'trait', items: { coin: {}, tea: {} } }).problems;
  assert.deepEqual(odds({}), ['尚未选择改为的装备。']);
  assert.deepEqual(odds({ rare: ['tea'], chance: { n: 1.5 } }), ['改为另外几件装备的概率要在 0% 到 100% 之间。']);
  assert.deepEqual(odds({ rare: ['nope'] }), ['这一期没有装备“nope”。']);
});

test('加层数：战斗中加给层数最多的盟约和这些干员各自的盟约；核心盟约的层数；自身及周围四格的干员', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 阿戈尔: 'agl', 炎: 'yan' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const names = { bond: (id) => Object.keys(ids).find((k) => ids[k] === id) ?? id };
  const read = (line) => {
    const r = parseLine(line, ctx);
    assert.ok(r, line);
    return r.map((x) => ruleText(x, names));
  };
  assert.deepEqual(read('<战斗中>开启技能时，同一行每有1名干员，当前已激活且层数最多的盟约层数+2（每场作战至多20层）'), ['本干员开启技能时，使层数最多的已激活盟约层数：同一行每有1名干员+2（每场战斗至多20层）']);
  assert.deepEqual(read('<战斗中>部署时使自身及身后一格干员已激活的盟约层数+2（每场战斗至多叠加18层）'), ['本干员部署时，使自身和身后一格的干员各自的已激活盟约层数+2（每场战斗至多18层）']);
  assert.deepEqual(read('<休整期结束时>使自身以及身前一格干员已激活的盟约层数+9'), ['休整期结束时，使自身和身前一格干员各自的已激活盟约层数+9']);
  assert.deepEqual(read('<战斗中>部署时【阿戈尔】盟约每叠加10层，使自身及周围四格的干员攻击力+1%，持续30秒'), ['本干员部署时，自身和周围4格的干员攻击力【阿戈尔】每叠加10层+1%，持续30秒']);
  assert.deepEqual(read('核心盟约每叠加3层，本干员攻击力和生命值+1%'), ['本干员攻击力核心盟约每叠加3层+1%；本干员生命值核心盟约每叠加3层+1%']);
  // 战斗和备战共用一块积木：只能用在另一边的选项和参数在规整时去掉
  const [battle] = parseLine('<战斗中>开启技能时，当前已激活且层数最多的盟约层数+3', ctx);
  assert.deepEqual(battle.do[0], { t: 'layers', which: 'top', value: { n: 3 }, temp: 'no', cap: 0 });
  const [prep] = parseLine('<休整期结束时>使已激活的核心盟约层数+10', ctx);
  assert.deepEqual(prep.do[0], { t: 'layers', which: 'core', value: { n: 10 }, needActive: 'yes' });
});

test('数值：整备区人数、同一行人数、某盟约不同阶的干员数、售出价格合计、调度中心等级；加给核心、附加盟约和整备区、正前方的干员；一行几项各有上限时拆开', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 迅捷: 'swift', 维多利亚: 'vic', 奇迹: 'mira', 坚守: 'stead', 伊比利亚: 'iber', 炎: 'yan', 叙拉古: 'sira', 乌萨斯: 'ursus', 远见: 'visi' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const names = { bond: (id) => Object.keys(ids).find((k) => ids[k] === id) ?? id };
  const read = (line) => {
    const r = parseLine(line, ctx);
    assert.ok(r, line);
    return r.map((x) => ruleText(x, names));
  };
  assert.deepEqual(read('<休整期结束时>整备区每有1个干员，使已激活的【迅捷】层数+2'), ['休整期结束时，使已激活的【迅捷】层数：整备区每有1名干员+2']);
  assert.deepEqual(read('<休整期结束时>同一行每有1名干员，使已激活的【坚守】层数+1'), ['休整期结束时，使已激活的【坚守】层数：同一行每有1名干员+1']);
  assert.deepEqual(read('<休整期结束时>场上每有1名不同阶的【维多利亚】/【奇迹】干员使已激活的【维多利亚】层数+3/【奇迹】层数+2'), [
    '休整期结束时，使已激活的【维多利亚】层数：场上每有1名不同阶的【维多利亚】干员+3',
    '休整期结束时，使已激活的【奇迹】层数：场上每有1名不同阶的【奇迹】干员+2',
  ]);
  assert.deepEqual(read('<休整期结束时>当前已激活且层数最多的盟约每有1名不同阶干员在场，层数+2'), ['休整期结束时，使层数最多的已激活盟约层数：场上每有1名不同阶的层数最多的已激活盟约的干员+2']);
  assert.deepEqual(read('<休整期结束时>使已激活的【伊比利亚】叠加等同于场上所有干员售出价格2倍的层数（每回合至多叠加24层）'), ['休整期结束时，使已激活的【伊比利亚】层数：场上所有干员的售出价格每有1资金+2（至多24）']);
  assert.deepEqual(read('<获得时>获得等于两倍的当前调度中心等级的【炎】层数（无需激活盟约）'), ['获得本干员时，使【炎】层数：调度中心每1级+2（无需激活盟约）']);
  assert.deepEqual(read('<休整期结束时>使已激活的核心盟约层数+10'), ['休整期结束时，使已激活的核心盟约层数+10']);
  assert.deepEqual(read('<休整期结束时>整备区中每名干员所在的已激活盟约分别层数+2'), ['休整期结束时，使整备区每名干员各自的已激活盟约层数+2']);
  assert.deepEqual(read('<休整期结束时>自身正前方的所有干员所属已激活盟约分别各层数+4'), ['休整期结束时，使自身正前方所有干员各自的已激活盟约层数+4']);
  assert.deepEqual(read('<休整期结束时>本回合每进行过1次刷新，使已激活的【叙拉古】层数+2（每回合至多叠加8层），【奇迹】层数+1（每回合至多叠加4层）'), [
    '休整期结束时，使已激活的【叙拉古】层数：本回合每刷新1次+2（至多8）',
    '休整期结束时，使已激活的【奇迹】层数：本回合每刷新1次+1（至多4）',
  ]);
  assert.equal(read('<战斗中>攻击范围内每有一名敌人被击倒使已激活的【乌萨斯】层数+1（每场战斗至多叠加16层），【迅捷】层数+1（每场战斗至多叠加8层）').length, 2);
  // 一行写了两个时机：各自按一行读
  assert.equal(read('<获得时>自身所属盟约层数+4（无需激活盟约）；<战斗中>【维多利亚】【奇迹】每叠加5层，本干员攻击力+1%').length, 2);
  assert.deepEqual(read('<休整期开始时>使已激活的【远见】层数+3'), ['进入休整期时，使已激活的【远见】层数+3']);
  // 找不到的盟约：整句不识别
  assert.equal(parseLine('<休整期结束时>场上每有1名不同阶的【没有】干员，使已激活的【迅捷】层数+2', ctx), null);
});

test('弱点伤害：特质和策略说明里的写法（去掉术语解释、句尾多出的“；”、“被动效果：”，“精锐干员额外获得”另起一句）；由通用解释器运行', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const trait = { attach: 'trait', bondByName: (n) => ({ 叙拉古: 'syr', 奇迹: 'mir' })[n] ?? null };
  const weak = (who) => ({ t: 'weakness', who, dur: 'battle' });
  const [w1] = parseLine('<战斗中>造成的伤害变为弱点伤害（根据敌人的防御力与法术抗性变换伤害类型）；', trait);
  assert.deepEqual([w1.when, w1.do], [{ t: 'always' }, [weak('self')]]);
  assert.equal(ruleText(w1), '本干员造成的物理和法术伤害变为弱点伤害');
  const [w2] = parseLine('<战斗中>攻击力和生命上限+25%，造成的伤害变为弱点伤害（根据敌人的防御力与法术抗性变换伤害类型）', trait);
  assert.deepEqual(w2.do.map((a) => a.t), ['buff', 'buff', 'weakness']);
  const syr = parseLine('【152】<战斗中>造成的伤害变为弱点伤害（基于敌人的防御力和法术抗性变换物理和法术伤害），前3次击倒敌人时使已激活的【叙拉古】层数+2、【奇迹】层数+1', trait);
  assert.deepEqual(syr.map((r) => r.when.t), ['always', 'kill']);
  assert.deepEqual(syr[1].limit, { perBattle: 3 });
  const band = { attach: 'band', bondByName: () => null };
  assert.deepEqual(parseLine('【以己之长】高台干员造成的物理和法术伤害变为弱点伤害（根据敌人的防御力和法术抗性变更伤害类型）', band)[0].do, [weak('ranged')]);
  const both = parseLine('被动效果：所有干员造成的物理和法术伤害变为弱点伤害（根据敌人的防御力和法术抗性变更伤害类型），精锐干员额外获得攻击力+16%，攻击速度+16', band);
  assert.deepEqual(both.map((r) => r.do.map((a) => [a.t, a.who])), [[['weakness', 'allies']], [['buff', 'elite'], ['buff', 'elite']]]);
  const sec = normalizeRule({ when: { t: 'skillStart', who: 'self' }, do: [{ t: 'weakness', who: 'self', dur: 'sec', sec: 8 }] });
  assert.equal(ruleText(sec), '本干员开启技能时，本干员造成的物理和法术伤害变为弱点伤害，持续8秒');
  const low = lowerTraitRules([normalizeRule({ id: 'w', when: { t: 'always' }, do: [weak('self')] })], { char: 'c', shop: true });
  assert.equal(low.battle.length, 1);
});

test('盟约和策略的被动写法：按精锐人数的档位、“开启技能还会使”、任意干员每消耗弹药、不带括号的上限、首次主动刷新后、每购买N名某盟约干员、等同于该干员等阶的层数、额外附加一次伤害', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 萨尔贡: 'sar', 拉特兰: 'lat', 卡西米尔: 'kz', 维多利亚: 'vic', 阿戈尔: 'egir', 奥术: 'arc' };
  const bond = (thisBond, th = [3, 6]) => ({ attach: 'addon', thisBond, bondByName: (n) => ids[n] ?? null, tierOf: (n) => th.indexOf(n) + 1 || null, templateParams: new Map([[0, { base: 0.2, perStack: 0.01 }]]) });
  const band = { attach: 'band', bondByName: (n) => ids[n] ?? null };
  const one = (line, c) => {
    const r = parseLine(line, c);
    assert.ok(r, line);
    return r[0];
  };
  assert.equal(one('<在场5名精锐状态的干员>精锐状态的干员技力消耗-30%', bond('绝技', [2, 5])).tier, 2);
  const sar = one('<在场6名不同【萨尔贡】干员>开启技能还会使所有【萨尔贡】干员攻击力+12%（至多+300%）', bond('萨尔贡'));
  assert.deepEqual([sar.when, sar.do[0].who, sar.do[0].max], [{ t: 'skillStart', who: 'members' }, 'members', { n: 3 }]);
  const lat = one('<在场6名不同【拉特兰】干员>任意【拉特兰】干员每消耗1发弹药，全体【拉特兰】干员攻击力+4%，至多+200%', bond('拉特兰'));
  assert.deepEqual([lat.when, lat.do[0].value, lat.do[0].max], [{ t: 'ammoUsed', who: 'members' }, { n: 0.04 }, { n: 2 }]);
  assert.deepEqual(one('<在场3名不同【不屈】干员>地面干员被击倒时使场上所有干员技力+5', bond('不屈')).do, [{ t: 'sp', who: 'allies', value: { n: 5 } }]);
  const arc = one('【奥术】干员造成伤害时额外附加一次{0:0%}（受层数影响）攻击力的法术伤害', bond('奥术'));
  assert.deepEqual([arc.when, arc.do[0].dmg, arc.do[0].value], [{ t: 'hitDealt', who: 'members' }, 'arts', { n: 0.2, layer: { add: 0.01, every: 1, bond: 'this' } }]);
  const refresh = one('被动效果：每回合首次主动刷新后获得1资金', band);
  assert.deepEqual([refresh.when, refresh.if], [{ t: 'refresh' }, [{ t: 'first', per: 'round' }]]);
  // 备战中的时机按盟约筛选写成条件“这名干员属于…”
  const kz = one('【业务指标】每购买一名<卡西米尔>干员，下回合开始时资金+1（每回合至多3资金）', band);
  assert.deepEqual([kz.when, kz.if, kz.do, kz.limit], [{ t: 'buy', who: 'allies' }, [{ t: 'memberOf', bond: ['kz'] }], [{ t: 'nextFunds', value: { n: 1 } }], { perRound: 3 }]);
  const vic = one('被动效果：每购买3名【维多利亚】干员，获得1件随机装备（等阶不高于当前调度中心）', band);
  assert.deepEqual([vic.if, vic.limit], [[{ t: 'memberOf', bond: ['vic'] }], { every: 3 }]);
  const egir = one('被动效果：【阿戈尔】干员被击倒时，使已激活的【阿戈尔】盟约叠加等同于该干员等阶的层数', band);
  assert.deepEqual([egir.when, egir.do[0].value], [{ t: 'death', swap: 'no', who: 'allies', whoBond: ['egir'] }, { n: 0, per: { what: 'subjectTier', add: 1 } }]);
  assert.equal(ruleText(egir, { bond: () => '阿戈尔' }), '所有【阿戈尔】干员被击倒时，使已激活的【阿戈尔】叠加等同于触发者等阶的层数');
});

test('特质的几种写法：售出时下回合额外获得资金、此特质在整备区也生效、同一行有至少N名、睡眠、上限只写给后一个盟约', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: (n) => ({ 拉特兰: 'lat', 远见: 'far', 坚守: 'def', 萨尔贡: 'sar', 精准: 'pre' })[n] ?? null };
  const [sold] = parseLine('<售出时>下回合额外获得2资金', ctx);
  assert.deepEqual([sold.when.t, sold.do], ['sold', [{ t: 'nextFunds', value: { n: 2 } }]]);
  const [bench] = parseLine('<休整期结束时>使下个休整期额外获得1资金（此特质在整备区也生效）', ctx);
  assert.deepEqual(bench.if, [{ t: 'inBench', need: 'always' }]);
  const [row] = parseLine('<休整期结束时>若同一行有至少3名干员，使已激活的【坚守】层数+6', ctx);
  assert.deepEqual(row.if, [{ t: 'sameRow', n: 3 }]);
  const [sleep] = parseLine('<战斗中>每当范围内有敌人或干员进入睡眠或晕眩时，使已激活的【萨尔贡】【精准】层数+2（每场战斗至多48层）', ctx);
  assert.deepEqual(sleep.when.status, ['sleep', 'stun']);
  const far = parseLine('<战斗中>自身每消耗7发子弹，使已激活的【拉特兰】层数+7、【远见】层数+3（【远见】每场战斗至多21层）', ctx);
  assert.deepEqual(far.map((r) => [r.do[0].bond, r.do[0].cap, r.limit]), [[['lat'], 0, { every: 7 }], [['far'], 21, { every: 7 }]]);
});

test('策略的几种写法：<盟约名>盟约层数、等同于该干员等阶、若仅激活了1个盟约否则、带引号的当前调度中心等级', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const band = { attach: 'band', bondByName: (n) => (n === '阿戈尔' ? 'egir' : null) };
  const [sac] = parseLine('【某策略】<阿戈尔>干员被击倒时，提供等同于该干员等阶的<阿戈尔>盟约层数', band);
  assert.deepEqual([sac.when.t, sac.when.whoBond, sac.do[0].bond, sac.do[0].value], ['death', ['egir'], ['egir'], { n: 0, per: { what: 'subjectTier', add: 1 } }]);
  const slow = parseLine('【某策略】第8回合开始时，若仅激活了1个盟约，使其增加36层；否则使所有已激活盟约增加12层', band);
  assert.deepEqual(slow.map((r) => [r.if[1], r.do[0].which, r.do[0].value.n]), [
    [{ t: 'activeBonds', cmp: 'only', n: 1 }, 'allActive', 36],
    [{ t: 'activeBonds', cmp: 'least', n: 2 }, 'allActive', 12],
  ]);
  assert.equal(ruleText(slow[0]), '第8回合开始时，已激活的盟约只有1种时，使所有已激活的盟约层数+36');
  const [spend] = parseLine('【某策略】每使用20资金，获得一名不高于“当前调度中心等级”的随机干员', band);
  assert.deepEqual([spend.when, spend.do[0].tier], [{ t: 'spend', n: 20 }, 'shop']);
});

test('不是效果的行：策略指令的解锁条件、核心盟约包含哪些、某策略下效果有变化', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const band = { attach: 'band', bondByName: () => null };
  for (const l of ['第4回合解锁', '消耗资金达到60时解锁', '调度中心等级达到4级解锁']) assert.deepEqual(parseLine(l, band), [], l);
  const bond = { attach: 'bond', bondByName: () => null };
  assert.deepEqual(parseLine('（核心盟约包含【炎】【萨尔贡】）', bond), []);
  assert.deepEqual(parseLine('选择策略【某策略】时，<在场6名不同【萨尔贡】干员>的效果会有所改变', bond), []);
});

test('特质的属性写法：基础攻击力和基础生命值、部署后N秒内、周围12格的敌人被击倒', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: (n) => (n === '卡西米尔' ? 'kaz' : null) };
  const kaz = parseLine('<战斗中>【卡西米尔】每叠加5层，本干员部署后100秒内基础攻击力+10、基础生命上限+50', ctx);
  assert.deepEqual(kaz[0].when, { t: 'always' });
  assert.deepEqual(kaz[0].do.map((b) => [b.stat, b.value.layer.add, b.value.layer.every, b.dur, b.sec]), [
    ['atkFlat', 10, 5, 'sec', { n: 100 }],
    ['hpFlat', 50, 5, 'sec', { n: 100 }],
  ]);
  const [near] = parseLine('<战斗中>周围12格每有一名敌人被击倒自身回复3点技力', ctx);
  assert.deepEqual([near.when, near.do], [{ t: 'death', who: 'enemiesAround12', swap: 'no' }, [{ t: 'sp', who: 'self', value: { n: 3 } }]]);
  assert.equal(ruleText(near), '周围12格的敌人被击倒时，为本干员回复3点技力');
});

test('触发其他干员的特质：“触发身前一格 / 两格的其他干员的“获得时”“休整期结束时”类效果”', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: () => null };
  const [two] = parseLine('<进入休整期时>触发身前两格的其他干员的“获得时”类效果', ctx);
  assert.deepEqual([two.when, two.do], [{ t: 'prepStart' }, [{ t: 'triggerTrait', dir: 'front2', kind: 'gain' }]]);
  assert.equal(ruleText(two), '进入休整期时，触发身前两格干员的“获得时”特质');
  const [fin] = parseLine('<进入休整期时>触发身前一格的其他干员的“休整期结束时”类效果', ctx);
  assert.deepEqual(fin.do, [{ t: 'triggerTrait', dir: 'front', kind: 'prepEnd', as: 'other' }]);
});

test('策略的备战写法：几个回合各一句、第N回合进入休整期时、从第N回合开始每M回合、每使用N资金、主动刷新N次后、等于调度中心等级的随机装备、写明等阶的随机干员', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const band = { attach: 'band', bondByName: (n) => ({ 维多利亚: 'vic', 叙拉古: 'syr' })[n] ?? null, itemByName: (n) => (n === '寻呼模块' ? 'pager' : null) };
  const pager = parseLine('被动效果：在第4、7、10、13回合进入休整期时获得1个<寻呼模块>', band);
  assert.deepEqual(pager.map((r) => [r.when.t, r.if[0].n, r.do[0].item]), [['prepStart', 4, 'pager'], ['prepStart', 7, 'pager'], ['prepStart', 10, 'pager'], ['prepStart', 13, 'pager']]);
  const [equip] = parseLine('被动效果：在第3、6、9、12、14回合进入休整期时获得1件当前调度中心等级的随机装备', band);
  assert.deepEqual(equip.do, [{ t: 'item', source: 'random', tier: 'exact', count: { n: 1 } }]);
  assert.equal(ruleText(equip), '进入休整期时，第3回合时，获得1件随机装备（等于调度中心等级）');
  const [box] = parseLine('被动效果：从第4回合开始每2回合获得1名【维多利亚】干员（等阶不高于当前调度中心）', band);
  assert.deepEqual([box.when, box.if, box.do[0].bond, box.do[0].tier], [{ t: 'roundStart' }, [{ t: 'round', mode: 'every', n: 2, from: 4 }], 'vic', 'shop']);
  const [spend] = parseLine('【通关奖励】每使用20资金，获得一名不高于当前调度中心等级的随机干员', band);
  assert.deepEqual([spend.when, spend.do[0].bond], [{ t: 'spend', n: 20 }, '']);
  const [gang] = parseLine('【团伙行动】主动刷新6次调度中心后获得一名不高于当前调度中心等级的<叙拉古>干员（每回合至多获得2名）', band);
  assert.deepEqual([gang.when, gang.limit, gang.do[0].bond], [{ t: 'refresh' }, { every: 6, perRound: 2 }, 'syr']);
  // 策略没写等阶的随机干员：与原版相同，先不高于调度中心等级，没有时任意等阶
  assert.equal(parseLine('【人才盲盒】从第4回合开始每2回合获得1名<维多利亚>干员', band)[0].do[0].tier, 'shopAny');
});

test('调度中心的写法：特殊刷新、刷新时改写调度中心、复制并冻结、拿走和交换、免费特殊招募、额外的晋升奖励、装备三选一、首名干员的价格', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const names = { 炎: 'yan', 萨尔贡: 'sar', 谢拉格: 'kj', 叙拉古: 'syr' };
  const band = { attach: 'band', bondByName: (n) => names[n] ?? null };
  const trait = { attach: 'trait', bondByName: (n) => names[n] ?? null };
  const one = (line, ctx) => {
    const rules = parseLine(line, ctx);
    assert.equal(rules?.length, 1, line);
    assert.deepEqual(checkRule(rules[0], { attach: ctx.attach }).problems, [], line);
    return rules[0];
  };
  const shape = (r) => [r.when, r.if, r.do, r.limit ?? null];
  assert.deepEqual(shape(one('<获得时>获得一次特殊刷新，下次刷新至少出现两名谢拉格干员', trait)),
    [{ t: 'gain', who: 'self' }, [], [{ t: 'specialRefresh', on: 'next', bond: 'kj', count: 2 }], null]);
  assert.deepEqual(shape(one('【博学多通】升级调度中心至2、4和6级后，获得1次特殊刷新：此次刷新出现的干员优先为<萨尔贡>干员', band)),
    [{ t: 'levelUp' }, [{ t: 'shopLevel', mode: 'even' }], [{ t: 'specialRefresh', on: 'manual', bond: 'sar', count: 6 }], null]);
  assert.deepEqual(shape(one('【广交豪杰】每回合前2次主动刷新为特殊刷新：优先刷新出1名<炎>干员', band)),
    [{ t: 'refresh' }, [], [{ t: 'shopChess', kind: 'bond', bond: 'yan', count: 1 }], { perRound: 2 }]);
  assert.deepEqual(one('【猎头顾问】每次主动刷新均变为特殊刷新：必定刷新2名同名干员，并冻结其中一名', band).do, [{ t: 'shopCopy' }]);
  assert.deepEqual(shape(one('【九流之缘】偶数回合的休整期开始时，随机获得调度中心的一名干员', band)),
    [{ t: 'prepStart' }, [{ t: 'round', mode: 'even' }], [{ t: 'takeShop', count: 1 }], null]);
  // 只算普通干员，先判断是不是精锐再计“每回合第一次”
  assert.deepEqual(shape(one('被动效果：每回合首次出售初始干员时，改为与调度中心中随机1名干员交换', band)),
    [{ t: 'sold', who: 'allies' }, [{ t: 'state', who: 'self', state: 'elite', neg: 'yes' }, { t: 'first', per: 'round' }], [{ t: 'swapShop' }], null]);
  assert.deepEqual(one('<售出时>进行一次V阶干员的免费特殊招募', trait).do, [{ t: 'recruit', tier: '5' }]);
  assert.deepEqual(shape(one('被动效果：每回合首次晋升精锐干员时，获得1次额外的晋升奖励', band)),
    [{ t: 'merge' }, [{ t: 'first', per: 'round' }], [{ t: 'recruit', tier: 'reward' }], null]);
  assert.deepEqual(shape(one('被动效果：每回合首次装备合并进阶时，在调度中心出现3件装备（可能出现更高一阶的装备）免费获取其中1件', band)),
    [{ t: 'itemMerge' }, [{ t: 'first', per: 'round' }], [{ t: 'offerItems', count: 3, tier: 'up' }], null]);
  assert.deepEqual(shape(one('被动效果：每回合首次购买的【谢拉格】干员消耗资金为1', band)),
    [{ t: 'pricing' }, [{ t: 'memberOf', bond: ['kj'] }, { t: 'firstBuy', bond: 'kj' }], [{ t: 'price', who: 'allies', value: { n: 1 }, set: 'set' }], null]);
  const gang = one('被动效果：每回合内主动刷新4次调度中心后，获得1名【叙拉古】干员（等阶不高于当前调度中心），每回合至多触发1次', band);
  assert.deepEqual([gang.when, gang.if, gang.do[0].bond, gang.limit], [{ t: 'refresh' }, [{ t: 'roundCount', what: 'refreshes', n: 4 }], 'syr', { perRound: 1 }]);
  // 盟约“达到 / 首次到达N层”接着刷新时：层数至少为 N
  const own = { attach: 'addon', bondByName: (n) => names[n] ?? null, thisBond: '奇迹' };
  assert.deepEqual(shape(one('<首次到达100层>调度中心刷新时至少出现一名等同于当前调度中心等级的干员', own)),
    [{ t: 'refresh' }, [{ t: 'layers', bond: 'this', n: 100 }], [{ t: 'shopChess', kind: 'tier', count: 1 }], null]);
  assert.deepEqual(shape(one('<达到20层>休整期首次主动刷新后的装备购买价格降低为1', own)),
    [{ t: 'refresh' }, [{ t: 'first', per: 'round' }, { t: 'layers', bond: 'this', n: 20 }], [{ t: 'slotPrice', count: 1, value: { n: 1 } }], null]);
  // 精锐特质的效果写在普通特质的说明里：不是效果（精锐特质另有一行）
  assert.deepEqual(parseLine('本干员合成为精锐状态后，上述特殊招募变为V阶干员', trait), []);
  // 只能接在对应的时机后面
  assert.equal(parseLine('<获得时>改为与调度中心中随机一名干员交换', trait), null);
  assert.equal(parseLine('<获得时>获得1次额外的晋升奖励', trait), null);
});

test('策略中没写时间的“第N回合获得”“初始获得”“每N回合获得”在进入休整期时；“第N回合开始时”在回合开始时', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const band = { attach: 'band', bondByName: () => null, itemByName: (n) => (n === '教鞭' ? 'whip' : n === '画卷' ? 'scroll' : null) };
  const whenOf = (line) => parseLine(line, band)?.map((r) => [r.when.t, r.if]);
  assert.deepEqual(whenOf('【幻画为真】第1回合获得1个特殊法术<画卷>'), [['prepStart', [{ t: 'round', mode: 'at', n: 1 }]]]);
  assert.deepEqual(whenOf('【商业包装】初始获得1个<画卷>'), [['prepStart', [{ t: 'round', mode: 'at', n: 1 }]]]);
  assert.deepEqual(whenOf('【加练！】每2个回合获得1个特殊法术<教鞭>'), [['prepStart', [{ t: 'round', mode: 'every', n: 2, from: 2 }]]]);
  assert.deepEqual(whenOf('【测试】第8回合开始时，获得1个<教鞭>'), [['roundStart', [{ t: 'round', mode: 'at', n: 8 }]]]);
});

test('特质的层数和资金写法：转化临时层数、每次触发后升级、若已激活某盟约此特质在整备区也有效、获得时的层数与原版一样不要求已激活', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const names = { 炎: 'yan', 投资人: 'inv', 乌萨斯: 'ursus', 谢拉格: 'kj' };
  const trait = { attach: 'trait', bondByName: (n) => names[n] ?? null };
  const one = (line) => {
    const rules = parseLine(line, trait);
    assert.equal(rules?.length, 1, line);
    assert.deepEqual(checkRule(rules[0], { attach: 'trait' }).problems, [], line);
    return rules[0];
  };
  const shape = (r) => [r.when, r.if, r.do];
  assert.deepEqual(shape(one('<进入休整期时>转化2层【乌萨斯】临时层数为固定层数')), [{ t: 'prepStart' }, [], [{ t: 'convertTemp', bond: 'ursus', value: { n: 2 } }]]);
  assert.deepEqual(one('<进入休整期时>场上每有一名【乌萨斯】干员，转化1层【乌萨斯】临时层数为固定层数').do[0].value, { n: 0, per: { add: 1, what: 'members', bond: 'ursus' } });
  assert.deepEqual(shape(one('<休整期结束时>使下个休整期额外获得1资金（若已激活【炎】/【投资人】此特质在整备区也有效）')),
    [{ t: 'prepEnd' }, [{ t: 'inBench', need: 'active', bond: ['yan', 'inv'] }], [{ t: 'nextFunds', value: { n: 1 } }]]);
  // 官方显示当前的数值，编辑器中为初始的数值
  assert.deepEqual(one('<获得时>【谢拉格】层数+1（每次触发后升级，至多叠加12层）').do,
    [{ t: 'layers', which: 'pick', bond: ['kj'], needActive: 'no', value: { n: 1, grow: { add: 1, every: 1 }, max: 12 } }]);
  assert.deepEqual(one('<获得时>获得1次免费刷新（触发2次后升级，至多获得3次免费刷新）').do, [{ t: 'freeRefresh', value: { n: 1, grow: { add: 1, every: 2 }, max: 3 } }]);
  // 原版的特质写了“已激活”才要求盟约已激活
  assert.equal(one('<获得时>【炎】层数+2').do[0].needActive, 'no');
  assert.equal(one('<休整期结束时>使已激活的【炎】层数+2').do[0].needActive, 'yes');
  // 战斗中不能“每次触发后升级”
  const battle = { id: 'r1', when: { t: 'battleStart' }, if: [], do: [{ t: 'layers', which: 'pick', bond: ['yan'], value: { n: 1, grow: { add: 1, every: 1 } } }] };
  assert.match(checkRule(battle, { attach: 'trait' }).problems.join(), /只能用在备战阶段/);
  // 选了“已激活某盟约时”却没有选盟约
  const empty = { id: 'r1', when: { t: 'prepEnd' }, if: [{ t: 'inBench', need: 'active', bond: [] }], do: [{ t: 'nextFunds', value: { n: 1 } }] };
  assert.match(checkRule(empty, { attach: 'trait' }).problems.join(), /尚未选择盟约/);
});

test('触发其他干员特质的写法：场上一名有这种特质的干员（两种顺序）、本干员的特质与身前一格相同、每个回合开始时', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const trait = { attach: 'trait', bondByName: () => null };
  const band = { attach: 'band', bondByName: () => null };
  const one = (line, ctx) => {
    const rules = parseLine(line, ctx);
    assert.equal(rules?.length, 1, line);
    assert.deepEqual(checkRule(rules[0], { attach: ctx.attach }).problems, [], line);
    return rules[0];
  };
  const shape = (r) => [r.when, r.if, r.do];
  assert.deepEqual(shape(one('<售出时>触发场上一名拥有“休整期结束时”的干员的特质（优先触发部署位置更靠上的和更靠右的）', trait)),
    [{ t: 'sold', who: 'self' }, [], [{ t: 'triggerTrait', dir: 'topRight', kind: 'prepEnd' }]]);
  assert.deepEqual(shape(one('身前一格干员若为“进入休整期时”特质，本干员的特质与其相同', trait)),
    [{ t: 'prepStart' }, [], [{ t: 'triggerTrait', dir: 'front', kind: 'prepStart', as: 'self' }]]);
  assert.deepEqual(one('身前一格干员若为“休整期结束时”特质，本干员的特质与其相同', trait).do[0].kind, 'prepEnd');
  assert.deepEqual(shape(one('【御守之力】每个回合开始时，触发战场上一名干员的获得时效果一次（优先选择最靠右和最靠下）', band)),
    [{ t: 'roundStart' }, [], [{ t: 'triggerTrait', dir: 'rightBottom', kind: 'gain' }]]);
  // 没写顺序时读不出；“与其相同”只能用在特质里
  assert.equal(parseLine('<售出时>触发场上一名拥有“休整期结束时”的干员的特质', trait), null);
  const copy = { id: 'r1', when: { t: 'prepEnd' }, if: [], do: [{ t: 'triggerTrait', dir: 'front', kind: 'prepEnd', as: 'self' }] };
  assert.match(checkRule(copy, { attach: 'band' }).problems.join(), /只能用在干员特质里/);
});

test('策略的战斗写法：按已激活的盟约数分档、每次部署叠加、场上剩余单位直到被击倒、同名干员、每有N名精锐干员、最右边一列获得护盾、周围随机一名回复技力、标准模拟', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const band = { attach: 'band', bondByName: () => null };
  const one = (l) => parseLine(l, band);
  const tiers = one('【某策略】场上存在3、4或5种以上激活盟约时，所有干员攻击力、生命值分别+20/30/40%');
  assert.deepEqual(tiers.map((r) => [r.if[0], r.do.map((b) => [b.who, b.stat, b.value.n])]), [
    [{ t: 'activeBonds', cmp: 'only', n: 3 }, [['allies', 'atkPct', 0.2], ['allies', 'hpPct', 0.2]]],
    [{ t: 'activeBonds', cmp: 'only', n: 4 }, [['allies', 'atkPct', 0.3], ['allies', 'hpPct', 0.3]]],
    [{ t: 'activeBonds', cmp: 'least', n: 5 }, [['allies', 'atkPct', 0.4], ['allies', 'hpPct', 0.4]]],
  ]);
  const [rush] = one('被动效果：我方干员每次部署后都会使自身在本场战斗内的再部署时间-50%');
  assert.deepEqual([rush.when, rush.do[0].who, rush.do[0].stat, rush.do[0].value, rush.do[0].stack], [{ t: 'deploy', who: 'allies' }, 'self', 'respawnPct', { n: -0.5 }, 'yes']);
  assert.equal(ruleText(rush), '所有我方干员部署时，本干员再部署时间-50%（每次触发叠加一层）');
  assert.deepEqual(one('【某策略】我方干员再部署时间减少50%')[0].do[0].stack, 'auto');
  const [moth] = one('【某策略】我方干员被击倒时，场上剩余我方单位攻击力+20%（最大200%，持续至该干员被击倒或战斗结束）');
  assert.deepEqual([moth.when.t, moth.do[0].who, moth.do[0].value, moth.do[0].max, moth.do[0].dur], ['death', 'units', { n: 0.2 }, { n: 2 }, 'death']);
  const [same] = one('【某策略】若你的场上存在同名干员，这些干员攻击力+30%');
  assert.deepEqual([same.when, same.do[0].who], [{ t: 'battleStart' }, 'sameName']);
  const [elite] = one('【某策略】战斗开始时，场上每有一个精锐干员，精锐干员的攻击力，生命值+10%');
  assert.deepEqual(elite.do.map((b) => [b.who, b.stat, b.value]), [
    ['elite', 'atkPct', { n: 0, per: { add: 0.1, what: 'elite' } }],
    ['elite', 'hpPct', { n: 0, per: { add: 0.1, what: 'elite' } }],
  ]);
  const [shield] = one('【某策略】战斗开始时，使最右边的所有我方单位获得效果：每次攻击时有25%的概率获得1层护盾（最多1层）');
  assert.deepEqual([shield.when, shield.if, shield.do], [{ t: 'attack', who: 'rightCol' }, [{ t: 'chance', p: { n: 0.25 } }], [{ t: 'shield', who: 'self', value: { n: 1 } }]]);
  // 护盾的上限与获得的层数不同、其他动作带“最多N层”时无法识别
  assert.equal(one('【某策略】战斗开始时，使最右边的所有我方单位获得效果：每次攻击时有25%的概率获得1层护盾（最多2层）'), null);
  assert.equal(one('【某策略】我方干员被击倒时，场上剩余我方单位攻击力+20%（最多1层）'), null);
  const [sp] = one('【某策略】地面干员技能结束时使周围四格随机1名干员获得3点技力');
  assert.deepEqual([sp.when, sp.do], [{ t: 'skillEnd', who: 'ground' }, [{ t: 'sp', who: 'around4One', value: { n: 3 } }]]);
  const [funny] = one('在<标准模拟>中所有干员攻击力、防御力、生命值+30%');
  assert.deepEqual([funny.if, funny.do.map((b) => b.stat)], [[{ t: 'difficulty', level: 'FUNNY' }], ['atkPct', 'defPct', 'hpPct']]);
  assert.equal(ruleText(funny).startsWith('当前为标准模拟时，'), true);
});

test('策略中特殊装备本身的说明不是效果；获得装备后附带的说明去掉；进阶装备；场上每个等阶随机1名干员的盟约', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const items = { 博士投影: 'i5', 进阶博士投影: 'i5b', 商业包装方案: 'i6', 寻呼模块: 'i4' };
  const band = { attach: 'band', bondByName: () => null, itemByName: (n) => items[n] ?? null };
  for (const l of ['<骑士储蓄罐>：装备时随机获得1~6资金并销毁', '进阶<博士投影>：任意干员可装备，立即使该干员晋升为精锐干员']) assert.deepEqual(parseLine(l, band), [], l);
  const [pack] = parseLine('【某策略】初始获得1个<商业包装方案>：每出售8名任意干员后，获得1名装备者的同名干员', band);
  assert.deepEqual([pack.when, pack.if, pack.do[0].item], [{ t: 'prepStart' }, [{ t: 'round', mode: 'at', n: 1 }], 'i6']);
  const [, pager] = parseLine('【某策略】每次主动刷新均变为特殊刷新：必定刷新2名同名干员，并冻结其中一名；第10回合获得1个<寻呼模块>：装备时刷新与目标干员相同盟约的干员', band);
  assert.deepEqual([pager.if, pager.do[0].item], [[{ t: 'round', mode: 'at', n: 10 }], 'i4']);
  const [gold] = parseLine('【某策略】在第1回合开始时获得一个进阶<博士投影>', band);
  assert.deepEqual([gold.when, gold.if, gold.do[0].item], [{ t: 'prepStart' }, [{ t: 'round', mode: 'at', n: 1 }], 'i5b']);
  const [care] = parseLine('【某策略】开始作战时，使场上每个不同等阶的1个随机我方干员的所属盟约层数+2', band);
  assert.deepEqual([care.when, care.do[0].which, care.do[0].needActive, care.do[0].value], [{ t: 'prepEnd' }, 'tierPick', 'no', { n: 2 }]);
  const [care2] = parseLine('被动效果：战斗开始时，使场上每个不同等阶的1个随机我方干员所属的已激活盟约层数+1', band);
  assert.deepEqual([care2.when, care2.do[0].needActive], [{ t: 'prepEnd' }, 'yes']);
});

test('每秒回复生命：随层数增长，与技力自然回复速度写在一起', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: (n) => (n === '阿戈尔' ? 'egir' : null) };
  const [r] = parseLine('【阿戈尔】每叠加10层，本干员每秒回复50生命，自然技力回复速度+0.15/秒', ctx);
  assert.deepEqual(r.do.map((b) => [b.stat, b.value.layer.add, b.value.layer.every]), [['hpRegen', 50, 10], ['spRegen', 0.15, 10]]);
});

test('部署所需费用：“所有干员的部署费用-50%”', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const [r] = parseLine('所有干员的部署费用-50%', { attach: 'bond', bondByName: () => null });
  assert.deepEqual([r.when, r.do[0].who, r.do[0].stat, r.do[0].value], [{ t: 'always' }, 'allies', 'costPct', { n: -0.5 }]);
});

test('官方特质的叠层上限：每场战斗 / 本回合战斗期，按层数或比例，在战斗开始时改', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 谢拉格: 'kj', 灵巧: 'sk' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const [front] = parseLine('<战斗中>身前一格【谢拉格】【灵巧】干员每场战斗的叠层上限+75%', ctx);
  assert.deepEqual([front.when, front.do], [{ t: 'battleStart' }, [{ t: 'buff', who: 'front', whoBond: ['kj', 'sk'], stat: 'layerCapPct', value: { n: 0.75 }, dur: 'battle', max: { n: 0 }, stack: 'auto' }]]);
  const [same] = parseLine('<战斗中>场上其他与自身拥有相同盟约的干员在本回合战斗期的叠层上限+7', ctx);
  assert.deepEqual([same.do[0].who, same.do[0].stat, same.do[0].value], ['sameBond', 'layerCap', { n: 7 }]);
  assert.equal(ruleText(same), '战斗开始时，场上其他与本干员有相同盟约的干员官方特质每场战斗的叠层上限+7');
});

test('因特质提升盟约层数时：“使其额外层数+1”“每次提升的层数额外+1（不受叠层上限影响）”', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: () => null };
  const [a] = parseLine('<战斗中>战斗中当本干员身前一格的干员因特质使层数提升时，使其额外层数+1', ctx);
  assert.deepEqual([a.when, a.do], [{ t: 'layerGain', who: 'front', from: 'trait' }, [{ t: 'layerBonus', value: { n: 1 } }]]);
  const [b] = parseLine('<战斗中>身前一格干员提升盟约层数时，每次提升的层数额外+2（不受叠层上限影响）', ctx);
  assert.deepEqual([b.when.from, b.do[0].value], ['traitItem', { n: 2 }]);
  assert.equal(parseLine('<战斗中>攻击力+10%（不受叠层上限影响）', ctx), null);
});

test('被击倒时召唤整备区的干员上场，可以同时加层数（每名干员每回合至多叠加N层）', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ids = { 卡西米尔: 'kz', 突袭: 'raid' };
  const ctx = { attach: 'trait', bondByName: (n) => ids[n] ?? null };
  const [a] = parseLine('<战斗中>被击倒时召唤整备区的一名【卡西米尔】干员（优先选择最右侧）上场', ctx);
  assert.deepEqual([a.when, a.do], [{ t: 'death', who: 'self', swap: 'no' }, [{ t: 'benchSummon', bond: ['kz'], withLayers: 'no' }]]);
  const [b] = parseLine('<战斗中>被击倒时召唤整备区最右侧的【卡西米尔】【突袭】干员上场，并使自身及被召唤干员已激活的盟约层数+6（每名干员每回合至多叠加12层）', ctx);
  assert.deepEqual(b.do, [{ t: 'benchSummon', bond: ['kz', 'raid'], withLayers: 'yes', layers: 6, cap: 12 }]);
  assert.equal(parseLine('<战斗中>被击倒时召唤整备区最右侧的【卡西米尔】干员上场，并使自身及被召唤干员已激活的盟约层数+6', ctx), null);
});

test('自身及身前一格干员已激活的盟约叠加等同于其售出价格（几倍）的层数', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: () => null };
  const [a] = parseLine('<休整期结束时>使自身及身前一格干员已激活的盟约叠加等同于其售出价格的层数', ctx);
  assert.deepEqual([a.when, a.do], [{ t: 'prepEnd' }, [{ t: 'sellLayers', dir: 'front', multi: 1 }]]);
  assert.equal(ruleText(a), '休整期结束时，使自身及身前一格干员已激活的盟约叠加等同于其售出价格的层数');
  const [b] = parseLine('<休整期结束时>使自身及身前一格干员已激活的盟约叠加等同于其售出价格2倍的层数', ctx);
  assert.equal(ruleText(b), '休整期结束时，使自身及身前一格干员已激活的盟约叠加等同于其售出价格2倍的层数');
});

test('再部署时间-N秒：攻击范围内及整备区中的干员（攻击范围内每有一名敌人被击倒）', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: () => null };
  const [r] = parseLine('<战斗中>攻击范围内每有一名敌人被击倒使攻击范围内及整备区中的干员再部署时间-3秒', ctx);
  assert.deepEqual([r.when.t, r.when.who, r.do], ['death', 'enemiesInRange', [{ t: 'respawnCut', scope: 'rangeBench', value: { n: 3 } }]]);
  assert.equal(ruleText(r), '攻击范围内的敌人被击倒时，使攻击范围内及整备区中的干员再部署时间-3秒');
});

test('造成伤害时使目标移动速度降低（随盟约层数），再次触发时替换', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: (n) => (n === '阿戈尔' ? 'egir' : null) };
  const [r] = parseLine('<战斗中>【阿戈尔】盟约每叠加20层，自身及周围四格干员每次造成伤害时使目标移动速度-1%，持续3秒', ctx);
  assert.deepEqual([r.when, r.do[0].who, r.do[0].stat, r.do[0].value, r.do[0].sec, r.do[0].stack], [
    { t: 'hitDealt', who: 'selfAround4' }, 'target', 'moveSpeedPct', { n: 0, layer: { add: -0.01, every: 20, bond: 'egir' } }, { n: 3 }, 'no',
  ]);
  // 没有目标的时机不读成积木
  assert.equal(parseLine('<战斗中>部署时使目标移动速度-1%，持续3秒', ctx), null);
});

test('回复最大生命值（“回复数次”为3次）、敌人元素损伤冷却恢复速度（随盟约层数）', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: (n) => (n === '阿戈尔' ? 'egir' : null) };
  const [h] = parseLine('<战斗中>每当范围内1名敌人进入冻结时，回复数次1.5%最大生命值', ctx);
  assert.deepEqual([h.when, h.do], [{ t: 'enemyStatus', status: 'freeze', who: 'enemiesInRange' }, [{ t: 'heal', who: 'self', value: { n: 0.015 }, times: 3 }]]);
  assert.equal(ruleText(h), '攻击范围内的敌人陷入冻结时，为本干员回复1.5%最大生命值，共3次，每秒一次');
  const [e] = parseLine('<战斗开始时>【阿戈尔】盟约每叠加20层，使场上所有敌人侵蚀损伤冷却恢复速度+1%', ctx);
  assert.deepEqual([e.when, e.do], [{ t: 'battleStart' }, [{ t: 'burstRecover', element: 'erosion', value: { n: 0, layer: { add: 0.01, every: 20, bond: 'egir' } } }]]);
});

test('售出时变为某干员（或对应的原型干员）；“同时为【A】【B】盟约形态”是说明，不是效果', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const ctx = { attach: 'trait', bondByName: () => null, chessByName: (n) => (n === '烛煌' ? 'char_blaze' : null) };
  const [r] = parseLine('<售出时>变为2个烛煌（或对应的原型干员）', ctx);
  assert.deepEqual([r.when, r.do], [{ t: 'sold', who: 'self' }, [{ t: 'chess', source: 'pick', chess: 'char_blaze', fromPool: 'yes', count: { n: 2 } }]]);
  assert.equal(parseLine('<获得时>变为烛煌', ctx), null);
  assert.equal(parseLine('<售出时>变为不存在的干员', ctx), null);
  assert.deepEqual(parseLine('烛煌同时为【炎】【维多利亚】盟约形态', ctx), []);
});

test('原版随机池：类别（“特殊维式重锤”）按池换成具体的装备，概率按权重算', async () => {
  const { poolOdds } = await import('../src/core/rules/pools.js');
  const { parseLine } = await import('../src/core/rules/parse.js');
  const pools = [
    { kind: 'item', weights: [['h', 90], ['h1', 2], ['h2', 2]], golden: null },
    { kind: 'item', weights: [['h1', 18], ['h2', 18], ['top', 10]], golden: null },
  ];
  const special = ['h1', 'h2', 'top'];
  assert.deepEqual(poolOdds(pools, { kind: 'item', common: ['h'], rare: [special] }), { common: ['h'], rare: ['h1', 'h2'], chance: 0.0426 });
  assert.deepEqual(poolOdds(pools, { kind: 'item', common: [['h1', 'h2']], rare: ['top'] }), { common: ['h1', 'h2'], rare: ['top'], chance: 0.2174 });
  assert.equal(poolOdds(pools, { kind: 'item', common: ['h'], rare: ['top'] }), null);
  const names = { 维式重锤: 'h', 战栗维式重锤: 'h1', 坚固维式重锤: 'h2', 终极维式重锤: 'top' };
  const ctx = {
    attach: 'trait', bondByName: () => null, itemByName: (n) => names[n] ?? null, poolOdds: (q) => poolOdds(pools, q),
    itemsEndingWith: (x) => Object.entries(names).filter(([n]) => n !== x && n.endsWith(x)).map(([, id]) => id),
  };
  const [a] = parseLine('<获得时>获得一件维式重锤，小概率获得特殊维式重锤', ctx);
  assert.deepEqual(a.do[0], { t: 'item', source: 'odds', pool: ['h'], rare: ['h1', 'h2'], chance: { n: 0.0426 }, count: { n: 1 } });
  const [b] = parseLine('<获得时>获得一件特殊维式重锤，小概率获得终极维式重锤', ctx);
  assert.deepEqual([b.do[0].pool, b.do[0].rare], [['h1', 'h2'], ['top']]);
  // 只写一件、没有“小概率”时不是这种写法；类别只能和“小概率”一起用
  assert.equal(parseLine('<获得时>获得一件特殊维式重锤', ctx), null);
});

test('官方盟约：【协防干员】精锐的伤害改为140%、【独行】人数多时失效、整备区和精锐状态的激活规则', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const addon = (name) => ({ attach: 'addon', bondByName: (n) => (n === name ? 'this' : null), thisBond: name, tierOf: (n) => (n === 1 ? 1 : null) });
  const empty = parseLine('所有干员受到的物理和法术伤害-20%；【协防干员】伤害提升至120%，精锐【协防干员】造成伤害提升至140%', addon('协防干员'));
  assert.deepEqual(empty.map((r) => [r.do[0].who, r.do[0].stat, r.do[0].value.n, r.do[0].whoBond]), [
    ['allies', 'physArtsTakenPct', -0.2, undefined], ['nonElite', 'dmgPct', 0.2, ['this']], ['elite', 'dmgPct', 0.4, ['this']],
  ]);
  const [solo] = parseLine('<在场1名【独行】干员>【独行】干员攻击力和生命值+60%，初始技力+15（在场2名及以上【独行】干员时失效）', addon('独行'));
  assert.deepEqual([solo.tier, solo.do.map((b) => [b.who, b.stat, b.value.n])], [1, [['members', 'atkPct', 0.6], ['members', 'hpPct', 0.6], ['members', 'initSp', 15]]]);
  // 激活规则来自原版的盟约数据：只有官方盟约本身的说明可以这样写，新建的盟约读不出
  assert.equal(parseLine('<在场1名【独行】干员>【独行】干员攻击力+60%（在场2名及以上【独行】干员时失效）', { ...addon('独行'), attach: 'bond' }), null);
  assert.deepEqual(parseLine('整备区的【远见】干员也可用于激活盟约', addon('远见')), []);
  assert.deepEqual(parseLine('（所有干员的精锐状态均可激活本盟约）', addon('绝技')), []);
  assert.equal(parseLine('整备区的【远见】干员也可用于激活盟约', addon('奇迹')), null);
  assert.equal(parseLine('整备区的【远见】干员也可用于激活盟约', { ...addon('远见'), attach: 'bond' }), null);
});

test('官方策略：从第N回合开始每M回合获得某盟约干员（没有时任意等阶）、累计花费后获得一名N阶及以上的精锐干员', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const band = { attach: 'band', bondByName: (n) => ({ 维多利亚: 'vic', 拉特兰: 'lat' })[n] ?? null };
  const [vic] = parseLine('从第4回合开始每2回合获得1名【维多利亚】干员', band);
  assert.deepEqual([vic.when, vic.if, vic.do[0].tier, vic.do[0].bond], [{ t: 'roundStart' }, [{ t: 'round', mode: 'every', n: 2, from: 4 }], 'shopAny', 'vic']);
  const [capped] = parseLine('从第4回合开始每2回合获得1名【维多利亚】干员（等阶不高于当前调度中心）', band);
  assert.equal(capped.do[0].tier, 'shop', '写明了等阶时没有时不发放');
  assert.equal(parseLine('获得1名【维多利亚】干员', { ...band, attach: 'trait' }), null, '特质不写等阶时读不出');
  assert.deepEqual(parseLine('【伊比利亚】盟约激活人数达到4时解锁', band), [], '策略指令的解锁条件不是效果');
  assert.deepEqual(parseLine('【坚不可摧】初始目标生命值为45点', band), [], '由策略的“初始生命值”一栏实现');
  for (const text of ['累计花费55资金后，获得1名4阶及以上随机的精锐【拉特兰】干员', '累计花费55资金后，获得1名4阶及以上随机的精锐拉特兰干员']) {
    const [lat] = parseLine(text, band);
    assert.deepEqual([lat.when, lat.if, lat.do[0]], [
      { t: 'spend', n: 55 }, [{ t: 'first', per: 'match' }],
      { t: 'chess', source: 'random', bond: 'lat', tier: 'min', minTier: 4, elite: 'yes', notSelf: 'no', count: { n: 1 } },
    ]);
  }
});

test('官方盟约：每携带1件装备攻击力提升，携带进阶装备改为更高（每名干员分别计算）', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const { checkRule, ruleText } = await import('../src/core/rules/ir.js');
  const addon = { attach: 'addon', bondByName: (n) => (n === '维多利亚' ? 'this' : null), thisBond: '维多利亚', tierOf: (n) => (n === 6 ? 2 : null) };
  const [r] = parseLine('<在场6名不同【维多利亚】干员>【维多利亚】干员每携带1件装备攻击力+50%，携带进阶装备改为+80%', addon);
  assert.deepEqual(r.do.map((b) => [b.who, b.stat, b.value.per]), [['members', 'atkPct', { what: 'items', add: 0.5 }], ['members', 'atkPct', { what: 'advItems', add: 0.3 }]]);
  assert.match(ruleText(r), /每携带1件进阶装备\+30%/);
  const prep = { id: 'p', when: { t: 'roundStart' }, if: [], do: [{ t: 'funds', value: { n: 0, per: { what: 'items', add: 1 } } }] };
  assert.match(checkRule(prep, { attach: 'band' }).problems.join(), /只能用在战斗中的属性提升里/);
});

test('官方盟约：【坚守】的伤害分摊和反伤', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const addon = { attach: 'addon', bondByName: (n) => (n === '坚守' ? 'this' : null), thisBond: '坚守', tierOf: (n) => (n === 3 ? 2 : null) };
  const [share] = parseLine('<在场3名不同【坚守】干员>场上非【坚守】干员受到伤害时，所受伤害的40%由所有【坚守】干员平均承担', addon);
  assert.deepEqual([share.tier, share.when, share.do], [2, { t: 'battleStart' }, [{ t: 'shareDamage', who: 'members', p: { n: 0.4 } }]]);
  const both = parseLine('<在场3名不同【坚守】干员>场上非【坚守】干员受到伤害时，所受伤害的40%由【坚守】干员平均承担；【坚守】干员受到伤害时，伤害来源受到850点法术伤害（每0.2秒至多触发1次）和持续5秒的40%的脆弱效果', addon);
  assert.deepEqual(both.map((r) => r.do[0].t), ['shareDamage', 'thorns']);
  const th = both[1].do[0];
  assert.deepEqual([th.who, th.value.n, th.dmg, th.cd.n, th.fragile.n, th.fragileSec.n], ['members', 850, 'arts', 0.2, 0.4, 5]);
  assert.equal(parseLine('场上非【坚守】干员受到伤害时，所受伤害的40%由【坚守】干员平均承担', { attach: 'bond', bondByName: () => null }), null, '找不到盟约时读不出');
});

test('官方盟约：【炎】每次攻击时造成随机元素损伤、全场敌人元素损伤恢复速度增加', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const addon = { attach: 'addon', bondByName: (n) => (n === '炎' ? 'this' : null), thisBond: '炎', tierOf: (n) => (n === 6 ? 2 : null) };
  const [rider, rec] = parseLine('<在场6名不同的【炎】干员>战斗开始时，【炎】干员每次攻击时造成攻击力6%的随机元素损伤；全场敌人元素损伤恢复速度增加40%', addon);
  assert.deepEqual([rider.tier, rider.when, rider.do[0]], [2, { t: 'battleStart' }, { t: 'elementRider', who: 'members', value: { n: 0.06 }, element: 'random' }]);
  assert.deepEqual([rec.tier, rec.do[0].t, rec.do[0].element, rec.do[0].value.n], [2, 'burstRecover', 'all', 0.4]);
});

test('官方盟约：【聚合】攻击范围内回复和庇护、第三期【叙拉古】随机异常状态和每秒伤害', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const addon = (name, tier) => ({ attach: 'addon', bondByName: (n) => (n === name ? 'this' : null), thisBond: name, tierOf: (n) => (n === tier ? 2 : null) });
  const [regen] = parseLine('【聚合】干员攻击范围内的我方单位每秒回复攻击力16%的生命值和攻击力8%的元素损伤', addon('聚合', 3));
  assert.deepEqual(regen.do[0], { t: 'rangeRegen', who: 'members', value: { n: 0.16 }, ep: { n: 0.08 } });
  const [shelter] = parseLine('<在场3名【聚合】干员>【聚合】干员攻击范围内的所有干员获得15%的庇护', addon('聚合', 3));
  assert.deepEqual([shelter.tier, shelter.do[0]], [2, { t: 'rangeShelter', who: 'members', value: { n: 0.15 } }]);
  const [st, burst] = parseLine('<在场6名不同的【叙拉古】干员>每次攻击时有30%概率为敌人随机附加一个异常状态，持续1秒；敌人存在2种或以上异常状态时，每秒对自身及周围一定范围内的敌人造成800点真实伤害', addon('叙拉古', 6));
  assert.deepEqual([st.tier, st.when, st.do[0]], [2, { t: 'battleStart' }, { t: 'randomStatus', who: 'members', p: { n: 0.3 }, sec: { n: 1 } }]);
  assert.deepEqual(burst.do[0], { t: 'abnormalBurst', who: 'members', n: 2, value: { n: 800 } });
  assert.equal(parseLine('每次攻击时有30%概率为敌人随机附加一个异常状态，持续1秒；敌人存在2种或以上异常状态时，每秒对自身及周围一定范围内的敌人造成800点真实伤害', { attach: 'trait', bondByName: () => null }), null, '特质里没有“本盟约”');
});

test('官方盟约：第二期【奥术】法术伤害提升（同一目标取最高）、第三期【奥术】法术抗性降低和隐匿失效', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const { ruleText } = await import('../src/core/rules/ir.js');
  const addon = { attach: 'addon', bondByName: (n) => (n === '奥术' ? 'this' : null), thisBond: '奥术', tierOf: (n) => (n === 3 ? 2 : null) };
  const [vuln] = parseLine('【奥术】干员造成法术伤害时使目标受到的法术伤害提升20%，持续3秒', addon);
  assert.deepEqual(vuln.do[0], { t: 'artsVuln', who: 'members', value: { n: 0.2 }, sec: { n: 3 } });
  const [shred, reveal] = parseLine('<在场3名不同【奥术】干员>场上所有敌人每次受到伤害时法术抗性-1（至多-30）；【奥术】干员攻击范围内的敌人隐匿效果失效', addon);
  assert.deepEqual([shred.tier, shred.when, shred.do[0]], [2, { t: 'battleStart' }, { t: 'resShred', step: 1, floor: { n: -30 } }]);
  assert.deepEqual([reveal.tier, reveal.do[0]], [2, { t: 'revealStealth', who: 'members' }]);
  assert.match(ruleText(shred, { bond: (id) => id }), /法术抗性-1（至多-30）/);
  assert.equal(parseLine('【奥术】干员造成法术伤害时使目标受到的法术伤害提升20%，持续3秒', { attach: 'trait', bondByName: () => null }), null, '特质里找不到盟约');
});

test('官方盟约：第二期【卡西米尔】阻挡时每2秒的真实伤害和晕眩、未阻挡时攻击附带真实伤害', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const addon = { attach: 'addon', bondByName: (n) => (n === '卡西米尔' ? 'this' : null), thisBond: '卡西米尔', tierOf: (n) => (n === 6 ? 2 : null) };
  const [pulse, rider] = parseLine('<在场6名不同【卡西米尔】干员>【卡西米尔】干员阻挡敌人时每2秒对周围敌人造成120%攻击力真实伤害和0.1秒晕眩，未阻挡敌人时攻击附带30%攻击力的真实伤害', addon);
  assert.deepEqual([pulse.tier, pulse.do[0]], [2, { t: 'blockPulse', who: 'members', every: 2, value: { n: 1.2 }, stun: { n: 0.1 }, radius: 0.8 }]);
  assert.deepEqual([rider.tier, rider.do[0]], [2, { t: 'unblockedRider', who: 'members', value: { n: 0.3 } }]);
});

test('官方盟约：第二期【叙拉古】部署后隐匿（时长取第1档的数值），隐匿期间按概率追加真实伤害和恐惧', async () => {
  const { parseLine } = await import('../src/core/rules/parse.js');
  const templateParams = new Map([[1, { base: 32, perStack: 0.4 }], [2, { base: 5000, perStack: 50 }]]);
  const addon = { attach: 'addon', bondByName: (n) => (n === '叙拉古' ? 'this' : null), thisBond: '叙拉古', tierOf: (n) => (n === 6 ? 2 : null), templateParams };
  const line = '<在场6名不同【叙拉古】干员>【叙拉古】干员部署后还会进入等时长的隐匿状态，【叙拉古】干员在隐匿状态和脱离隐匿10秒内对敌人攻击时有3%概率造成{2:0}（受层数影响）点真实伤害并恐惧目标3秒';
  const [r] = parseLine(line, addon);
  assert.deepEqual([r.tier, r.when, r.do[0]], [2, { t: 'battleStart' }, {
    t: 'stealthAmbush', who: 'members', sec: { n: 32, layer: { add: 0.4, every: 1, bond: 'this' } }, end: { n: 10 }, p: { n: 0.03 },
    value: { n: 5000, layer: { add: 50, every: 1, bond: 'this' } }, fear: { n: 3 },
  }]);
  assert.equal(parseLine(line, { ...addon, templateParams: new Map([[2, { base: 5000, perStack: 50 }]]) }), null, '没有第1档的时长时读不出');
});
