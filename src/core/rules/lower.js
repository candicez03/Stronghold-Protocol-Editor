// 规则 → 原版能跑的东西。每条规则按这个顺序找路（越靠前越省、越接近官方）：
//   1. 照搬官方：特质照搬官方特质（只给商店干员）
//   2. 编辑器以前的那条路：新盟约、官方盟约的常用效果走原版 DSL 或 script.js 里测过的那几段（presets.js）；
//      特质的自定义效果走原版的特质 DSL
//   3. 通用解释器：战斗里的（runtimeBattle.js）、备战的（runtimePrep.js）
// 只能照搬官方的积木（ACTIONS 的 run 只有 official）放在别处时报问题，不会悄悄丢掉。

import { flatten, actionText, triggerText } from './ir.js';
import { ACTIONS, TRIGGERS } from './vocab.js';
import { flatToBondEffect, ruleToTraitEffect } from './presets.js';

/** 通用解释器认得的动作（战斗 / 备战）。 */
const GENERIC = {
  battle: new Set(['buff', 'status', 'damage', 'heal', 'sp', 'ammo', 'refill', 'shield', 'revive', 'redeploy', 'summon', 'wind', 'battleLayers', 'dp']),
  prep: new Set(['funds', 'nextFunds', 'setIncome', 'layers', 'item', 'randomItem', 'chess', 'randomChess', 'freeRefresh', 'price', 'sellPrice', 'deployCap', 'extraCount', 'promote', 'triggerGain']),
};

/** 备战的通用解释器接得住的触发（runtimePrep.js 的 HOOK；原版的 meta 钩子里没有「放上场」）。 */
const GENERIC_PREP_TRIGGERS = new Set(['roundStart', 'income', 'prepStart', 'prepEnd', 'gain', 'sold', 'buy', 'refresh', 'levelUp', 'merge', 'spend', 'battleEnd', 'layersEvery', 'layersReach']);

const flatId = (f, i) => (i ? `${f.id}.${i}` : f.id);

/**
 * 盟约（新盟约、官方盟约）的规则。
 * @param {any[]} rules 规整过的规则（带 tier）
 * @param {{ bond: string, core: boolean }} owner
 * @returns {{ legacy: any[], battle: any[], prep: any[], problems: string[] }}
 *   legacy：以前的 BondEffect（交给 bonds.js 原来的 emit）；battle / prep：通用解释器的平铺规则
 */
export function lowerBondRules(rules, owner) {
  const legacy = [];
  const battle = [];
  const prep = [];
  const problems = [];
  for (const rule of rules) {
    if (rule.official) continue;
    const flats = flatten(rule).map((f) => ({ ...f, tier: rule.tier ?? 1 }));
    // 「每消耗1发弹药：填充 + 回复技力」是两步：同一个召唤物合成以前的一个效果
    const merged = [];
    flats.forEach((f, i) => {
      const e = flatToBondEffect(f);
      if (e && e.kind === 'ammoSummon') {
        const prev = merged.find((m) => m.e && m.e.kind === 'ammoSummon' && m.e.summon === e.summon && m.f.when.t === f.when.t && ((m.e.ammo === 0) !== (e.ammo === 0)));
        if (prev) {
          prev.e.ammo += e.ammo;
          prev.e.sp += e.sp;
          return;
        }
      }
      merged.push({ f, e, i });
    });
    for (const { f, e, i } of merged) {
      if (e) {
        legacy.push({ ...e, id: flatId(f, i) });
        continue;
      }
      const out = generic(f, { kind: 'bond', bond: owner.bond, tier: rule.tier ?? 1, core: !!owner.core }, i, problems);
      if (out) (out.side === 'battle' ? battle : prep).push(out.rule);
    }
  }
  return { legacy, battle, prep, problems };
}

/**
 * 干员特质的规则。
 * @param {any[]} rules
 * @param {{ char: string, shop: boolean }} owner shop：商店干员（能照搬官方特质）
 * @returns {{ official: any[], dsl: any[], battle: any[], prep: any[], problems: string[] }}
 *   official：照搬官方特质的 TraitEffect；dsl：特质 DSL 的 TraitEffect；battle / prep：通用解释器
 */
export function lowerTraitRules(rules, owner) {
  const official = [];
  const dsl = [];
  const battle = [];
  const prep = [];
  const problems = [];
  for (const rule of rules) {
    if (rule.official) continue;
    const off = owner.shop ? ruleToTraitEffect(rule) : null;
    if (off) {
      official.push({ ...off, id: rule.id });
      continue;
    }
    const d = traitDsl(rule);
    if (d) {
      dsl.push({ ...d, id: rule.id });
      continue;
    }
    flatten(rule).forEach((f, i) => {
      const out = generic(f, { kind: 'trait', char: owner.char }, i, problems);
      if (out) (out.side === 'battle' ? battle : prep).push(out.rule);
    });
  }
  return { official, dsl, battle, prep, problems };
}

/**
 * 策略（官方策略加的规则）。
 * @param {any[]} rules @param {{ band: string }} owner
 */
export function lowerBandRules(rules, owner) {
  const battle = [];
  const prep = [];
  const problems = [];
  for (const rule of rules) {
    if (rule.official) continue;
    flatten(rule).forEach((f, i) => {
      const out = generic(f, { kind: 'band', band: owner.band }, i, problems);
      if (out) (out.side === 'battle' ? battle : prep).push(out.rule);
    });
  }
  return { battle, prep, problems };
}

/** 一条平铺规则交给通用解释器。跑不了的写进 problems。 */
function generic(f, owner, i, problems) {
  const side = TRIGGERS[f.when.t].side;
  const def = ACTIONS[f.act.t];
  if (side === 'prep' && !GENERIC_PREP_TRIGGERS.has(f.when.t)) {
    problems.push(`“${triggerText(f.when)}”只能接一个简单的“获得资金 / 指定盟约层数 / 获得装备”（写在干员特质里，不带别的条件），“${actionText(f.act)}”这样的组合原版暂不支持。`);
    return null;
  }
  if (!GENERIC[side].has(f.act.t)) {
    const why = def?.run.length === 1 && def.run[0] === 'official' ? '只能照搬官方效果' : `不能接在“${triggerText(f.when)}”后面`;
    problems.push(`“${actionText(f.act)}”${why}。`);
    return null;
  }
  const rule = { id: flatId(f, i), owner, when: f.when, if: f.if, act: f.act };
  if (f.limit) rule.limit = f.limit;
  return { side, rule };
}

/** 特质 DSL（原版 PLUGIN-DSL §10）能写的规则 → 以前的 TraitEffect（`时机.funds / layers / gainItem`）。 */
function traitDsl(rule) {
  if (rule.do.length !== 1 || rule.do[0].t === 'if' || rule.limit) return null;
  const when = { gain: 'gain', place: 'deploy', roundStart: 'roundStart', merge: 'merge', levelUp: 'levelUp', battleEnd: 'battleResult' }[rule.when.t];
  if (!when || ((rule.when.t === 'gain' || rule.when.t === 'place') && rule.when.who !== 'self')) return null;
  // 条件：至多一个「某盟约已激活」加一个「本盟约达到第几档」（DSL 的 bondActive）
  const active = rule.if.filter((c) => c.t === 'active');
  const tier = rule.if.filter((c) => c.t === 'tier');
  if (rule.if.length !== active.length + tier.length || active.length > 1 || tier.length > 1 || (tier.length && !active.length)) return null;
  const cond = active.length ? { bond: active[0].bond, tier: tier[0]?.n ?? 1 } : null;
  const a = rule.do[0];
  const num = (v) => (v && !v.layer && !v.per && !v.max ? { n: v.n, elite: v.elite ?? v.n } : null);
  if (a.t === 'funds') {
    const v = num(a.value);
    return v ? { kind: `${when}.funds`, normal: { amount: v.n }, elite: { amount: v.elite }, bonds: [], item: '', dir: 'front', cond } : null;
  }
  if (a.t === 'layers' && a.which === 'pick' && a.needActive === 'no' && a.bond.length) {
    const v = num(a.value);
    return v ? { kind: `${when}.layers`, normal: { amount: v.n }, elite: { amount: v.elite }, bonds: a.bond, item: '', dir: 'front', cond } : null;
  }
  if (a.t === 'item') {
    const v = num(a.count);
    return v ? { kind: `${when}.gainItem`, normal: { count: v.n }, elite: { count: v.elite }, bonds: [], item: a.item, dir: 'front', cond } : null;
  }
  return null;
}
