// 积木（规则）：规整、白话、常用效果的来回转换、导出时找路、备战解释器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRule, normalizeRules, ruleText, checkRule, flatten, defaults, valueText } from '../src/core/rules/ir.js';
import { TRIGGERS, CONDITIONS, ACTIONS } from '../src/core/rules/vocab.js';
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
  assert.equal(flatten(rules[1])[0].if.length, 2, '「如果」块的条件并进去');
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
  assert.match(sim, /if \(RULES\.generic\.length\) installRules\(battle, RULES\);/);
  const meta = metaScript('sp-editor-x', [{ id: 'p1', owner: { kind: 'band', band: 'band_x' }, when: { t: 'roundStart' }, if: [], act: { t: 'funds', value: { n: 1 } } }]);
  assert.match(meta, /sp\.meta\.register\("global:sp-editor-x", prepHandler\(RULES\)\)/);
  for (const src of [sim, meta]) {
    for (const bad of [/Math\.random/, /\bDate\b/, /globalThis/, /\beval\(/, /localeCompare/, /\brequire\(/]) assert.doesNotMatch(src, bad);
    // 能被解析成模块
    assert.doesNotThrow(() => new Function(src.replace(/export default /, '')), src.slice(0, 200));
  }
  assert.equal(typeof installRules, 'function');
});

/** 备战解释器用的假 ctx（原版 META §2.4 的一部分）。 */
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
  const price = flatOf({ id: 'p', when: { t: 'roundStart' }, do: [{ t: 'price', who: 'members', value: -1 }] }, { kind: 'bond', bond: 'b', tier: 1 });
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

test('积木编辑：挪动作（同一层前后、进出「如果」块）、条件、拆块、套太深时不放', async () => {
  const E = await import('../src/core/rules/edit.js');
  const { normalizeRules } = await import('../src/core/rules/ir.js');
  let rules = [E.makeRule([], { when: 'always', step: E.makeStep('heal') })];
  const id = rules[0].id;
  rules = E.putStep(rules, { rule: id, parent: [], index: 1 }, E.makeStep('sp'));
  rules = E.putStep(rules, { rule: id, parent: [], index: 2 }, E.makeStep('if'));
  const ts = () => rules[0].do.map((s) => s.t);
  assert.deepEqual(ts(), ['heal', 'sp', 'if']);
  // 同一层从前往后：拿掉以后位置往前挪
  rules = E.moveStep(rules, { rule: id, path: [0] }, { rule: id, parent: [], index: 2 });
  assert.deepEqual(ts(), ['sp', 'heal', 'if']);
  // 放进「如果」块（它在后面，拿掉前面的以后它的位置变了）
  rules = E.moveStep(rules, { rule: id, path: [0] }, { rule: id, parent: [2], index: 0 });
  assert.deepEqual(ts(), ['heal', 'if']);
  assert.deepEqual(rules[0].do[1].do.map((s) => s.t), ['sp']);
  // 「如果」块不能放进它自己
  assert.equal(E.moveStep(rules, { rule: id, path: [1] }, { rule: id, parent: [1], index: 0 }), rules);
  // 条件：加到开头，再挪进「如果」块（换掉它原来的条件）
  rules = E.putCond(rules, { rule: id, path: null }, { t: 'chance', p: 0.3 });
  rules = E.moveCond(rules, { rule: id, path: null, i: 0 }, { rule: id, path: [1] });
  assert.equal(rules[0].if.length, 0);
  assert.equal(rules[0].do[1].cond.p, 0.3);
  // 拿掉「如果」块的条件：块拆掉，里面的动作留在原地
  rules = E.removeCond(rules, { rule: id, path: [1] });
  assert.deepEqual(ts(), ['heal', 'sp']);
  // 套三层可以，四层不放
  let deep = E.makeStep('if');
  deep.do.push(E.makeStep('if'));
  deep.do[0].do.push(E.makeStep('if'));
  const before = rules;
  rules = E.putStep(rules, { rule: id, parent: [], index: 0 }, deep);
  assert.notEqual(rules, before);
  assert.equal(E.putStep(rules, { rule: id, parent: [0, 0, 0], index: 0 }, E.makeStep('if')), rules);
  // 改完的结果规整以后不变（编辑器写出来的就是合法的）
  assert.deepEqual(normalizeRules(rules), rules);
  // 拖出来单独成一条：换触发时能留的对象留下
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
  // 特质里简单的那种走原版 DSL，可以
  const t = lowerTraitRules(normalizeRules([{ id: 'r1', when: { t: 'place', who: 'self' }, do: [{ t: 'funds', value: 2 }] }]), { char: 'c', shop: true });
  assert.deepEqual(t.problems, []);
  assert.equal(t.dsl.length, 1);
});
