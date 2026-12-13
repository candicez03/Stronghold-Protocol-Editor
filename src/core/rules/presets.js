// 常用效果：编辑器早期的“效果种类”以积木（规则）表示。两个用途：
//   1. 积木面板中的“常用”：一键放入一整条效果，由作者再修改
//   2. 导出：一条规则恰好符合某个常用效果时，按原有方式导出（新盟约、官方盟约使用原版 DSL 或编辑器脚本中
//      已测试的几段逻辑；特质照搬官方特质），其他规则交给通用解释器（runtime.js）
// 浏览器和服务器共用，纯函数。

import { normalizeRule, normalizeValue, plainValue } from './ir.js';
import { TRAIT_KINDS } from '../traits.js';

const V = (n) => ({ n });

/** 数值表达式只有基础值时返回基础值；有层数时返回 { base, perLayer }。 */
function layerValue(v, bond = 'this') {
  const val = normalizeValue(v);
  if (val.per || val.grow || val.max || val.elite != null) return null;
  if (!val.layer) return { base: val.n, perLayer: 0 };
  if (val.layer.every !== 1 || val.layer.bond !== bond) return null;
  return { base: val.n, perLayer: val.layer.add };
}

// ---- 盟约（新盟约、官方盟约）的常用效果 ----------------------------------------------------------------------

/** 早期的盟约效果（bonds.js 的 BondEffect）→ 规则。 */
export function bondEffectToRule(e) {
  const base = { id: e.id, tier: e.tier };
  switch (e.kind) {
    case 'stat': return normalizeRule({ ...base, when: { t: 'always' }, do: [{ t: 'buff', who: 'members', stat: e.stat, value: V(e.value), dur: 'battle' }] });
    case 'summon':
      return normalizeRule({ ...base, when: { t: 'battleStart' }, do: [{ t: 'summon', token: e.summon, count: e.count, place: e.place, atkPerLayer: e.atkPerLayer, aspdPerLayer: e.aspdPerLayer }] });
    case 'coldWind': return normalizeRule({ ...base, when: { t: 'every', sec: e.interval }, do: [{ t: 'wind', sec: e.duration }] });
    case 'ammoGain': return normalizeRule({ ...base, when: { t: 'skillStart', who: 'members' }, do: [{ t: 'ammo', who: 'self', value: { n: e.base, layer: e.perLayer ? { add: e.perLayer } : undefined } }] });
    case 'ammoSummon': {
      const steps = [];
      if (e.ammo > 0) steps.push({ t: 'refill', who: 'summons', token: e.summon, value: V(e.ammo) });
      if (e.sp > 0) steps.push({ t: 'sp', who: 'summons', token: e.summon, value: V(e.sp) });
      return normalizeRule({ ...base, when: { t: 'ammoUsed', who: 'members' }, do: steps });
    }
    case 'ammoAtk':
      return normalizeRule({ ...base, when: { t: 'ammoUsed', who: 'members' }, do: [{ t: 'buff', who: 'otherMembers', stat: 'atkPct', value: V(e.value), dur: 'skill', max: V(e.cap || 0) }] });
    case 'funds': return normalizeRule({ ...base, when: { t: 'roundStart' }, do: [{ t: 'funds', value: V(e.value) }] });
    case 'income': return normalizeRule({ ...base, when: { t: 'income' }, do: [{ t: 'funds', value: V(e.value) }] });
    case 'layers': return normalizeRule({ ...base, when: { t: 'roundStart' }, do: [{ t: 'layers', which: 'this', value: V(e.value), needActive: 'yes' }] });
    case 'item': return normalizeRule({ ...base, when: { t: 'roundStart' }, if: [{ t: 'round', mode: 'at', n: e.round }], do: [{ t: 'item', item: e.item, count: V(1) }] });
    default: return null;
  }
}

const BOND_STAT_DSL = new Set(['atkPct', 'defPct', 'hpPct', 'resFlat', 'aspd']);

/**
 * 一条“触发 + 条件 + 一个动作”（ir.js flatten 的一项）恰好符合某个早期盟约效果时，返回该效果（不带 id）；否则返回 null。
 * “技能期间每消耗1发弹药”的填充弹药和回复技力是两步，单独无法识别，交给 bondLegacy 合并。
 */
export function flatToBondEffect(f) {
  const { when, act } = f;
  const conds = f.if;
  const tier = f.tier ?? 1;
  const only = (...ts) => conds.every((c) => ts.includes(c.t));
  if (conds.some((c) => c.t !== 'round' || c.mode !== 'at') || (conds.length && !(when.t === 'roundStart' && act.t === 'item'))) return null;
  if (f.limit) return null;
  const p = plainValue(act.value);
  switch (act.t) {
    case 'buff':
      if ((when.t === 'always' || (when.t === 'deploy' && when.who === 'members')) && act.who === 'members' && act.dur === 'battle' && BOND_STAT_DSL.has(act.stat) && p != null && !plainValue(act.max)) {
        return { tier, kind: 'stat', stat: act.stat, value: p };
      }
      if (when.t === 'ammoUsed' && when.who === 'members' && act.who === 'otherMembers' && act.stat === 'atkPct' && act.dur === 'skill' && p != null) {
        const cap = plainValue(act.max);
        return cap == null ? null : { tier, kind: 'ammoAtk', value: p, cap };
      }
      return null;
    case 'summon':
      return when.t === 'battleStart' && act.place !== 'around' ? { tier, kind: 'summon', summon: act.token, count: act.count, place: act.place, atkPerLayer: act.atkPerLayer, aspdPerLayer: act.aspdPerLayer } : null;
    case 'wind': return when.t === 'every' && typeof when.sec === 'number' && plainValue(act.sec) != null ? { tier, kind: 'coldWind', interval: when.sec, duration: plainValue(act.sec) } : null;
    case 'ammo': {
      const lv = layerValue(act.value);
      return when.t === 'skillStart' && when.who === 'members' && act.who === 'self' && lv ? { tier, kind: 'ammoGain', base: lv.base, perLayer: lv.perLayer } : null;
    }
    case 'refill': return when.t === 'ammoUsed' && when.who === 'members' && act.who === 'summons' && p != null && Number.isInteger(p) ? { tier, kind: 'ammoSummon', summon: act.token, ammo: p, sp: 0 } : null;
    case 'sp': return when.t === 'ammoUsed' && when.who === 'members' && act.who === 'summons' && p != null ? { tier, kind: 'ammoSummon', summon: act.token, ammo: 0, sp: p } : null;
    case 'funds':
      if (p == null || !Number.isInteger(p) || p < 1) return null;
      if (when.t === 'roundStart' && only()) return { tier, kind: 'funds', value: p };
      if (when.t === 'income' && only()) return { tier, kind: 'income', value: p };
      return null;
    case 'layers':
      return when.t === 'roundStart' && act.which === 'this' && act.needActive === 'yes' && p != null && Number.isInteger(p) && p >= 1 && !conds.length ? { tier, kind: 'layers', value: p } : null;
    case 'item': {
      const r = conds.find((c) => c.t === 'round');
      return when.t === 'roundStart' && act.source === 'pick' && plainValue(act.count) === 1 && r && conds.length === 1 ? { tier, kind: 'item', item: act.item, round: r.n } : null;
    }
    default: return null;
  }
}

// ---- 干员特质的常用效果（照搬官方特质） ------------------------------------------------------------------------

/**
 * 官方特质（traits.js TRAIT_KINDS 中带 official 的）与规则的对应关系：when 时机、动作。
 * 特质的数值有普通、精锐两个：规则中写为 value { n: 普通, elite: 精锐 }。
 */
const TRAIT_SHAPES = {
  'gain.topBond': { when: 'gain', act: (v) => ({ t: 'layers', which: 'top', value: v.count, needActive: 'yes' }) },
  'gain.nextFunds': { when: 'gain', act: (v) => ({ t: 'nextFunds', value: v.count }) },
  'gain.item': { when: 'gain', act: (v, e) => ({ t: 'item', item: e.item, count: v.count }) },
  'gain.refresh': { when: 'gain', act: (v) => ({ t: 'freeRefresh', value: v.count }) },
  'gain.bond': { when: 'gain', act: (v, e) => ({ t: 'layers', which: 'pick', bond: e.bonds, value: v.count, needActive: 'no' }) },
  'gain.ownBonds': { when: 'gain', act: (v) => ({ t: 'layers', which: 'own', value: v.count, needActive: 'no' }) },
  'prepStart.bond': { when: 'prepStart', act: (v, e) => ({ t: 'layers', which: 'pick', bond: e.bonds, value: v.count, needActive: 'yes' }) },
  'prepStart.ownBonds': { when: 'prepStart', act: (v) => ({ t: 'layers', which: 'ownActive', value: v.count, needActive: 'yes' }) },
  'prepStart.neighbor': { when: 'prepStart', act: (v, e) => ({ t: 'layers', which: 'neighbors', dir: e.dir, value: v.count, needActive: 'yes' }) },
  'prepStart.refresh': { when: 'prepStart', act: (v) => ({ t: 'freeRefresh', value: v.count }) },
  'prepEnd.bond': { when: 'prepEnd', act: (v, e) => ({ t: 'layers', which: 'pick', bond: e.bonds, value: v.count, needActive: 'yes' }) },
  'prepEnd.ownBonds': { when: 'prepEnd', act: (v) => ({ t: 'layers', which: 'ownActive', value: v.count, needActive: 'yes' }) },
  'prepEnd.topBond': { when: 'prepEnd', act: (v) => ({ t: 'layers', which: 'top', value: v.count, needActive: 'yes' }), cond: [{ t: 'inBench' }] },
  'prepEnd.perGain': {
    when: 'prepEnd',
    act: (v, e) => ({ t: 'layers', which: 'pick', bond: e.bonds, value: { n: 0, per: { add: v.multi.n, what: 'roundGain', eliteAdd: v.multi.elite } }, needActive: 'yes' }),
  },
  'prepEnd.perSpend': {
    when: 'prepEnd',
    act: (v, e) => ({ t: 'layers', which: 'pick', bond: e.bonds, value: { n: 0, per: { add: v.layer.n, what: 'roundSpend', every: v.count.n, eliteAdd: v.layer.elite, eliteEvery: v.count.elite } }, needActive: 'yes' }),
  },
  'prepEnd.neighbor': { when: 'prepEnd', act: (v, e) => ({ t: 'layers', which: 'neighbors', dir: e.dir, value: v.count, needActive: 'yes' }) },
  'prepEnd.nextFunds': { when: 'prepEnd', act: (v) => ({ t: 'nextFunds', value: v.count }), cond: (e) => [{ t: 'inBench', need: 'active', bond: e.bonds }] },
  'sold.nextFunds': { when: 'sold', act: (v) => ({ t: 'nextFunds', value: v.count }) },
  'sold.refresh': { when: 'sold', act: (v) => ({ t: 'freeRefresh', value: v.count }) },
};

/** 特质的数值：{ 名字: { n: 普通, elite: 精锐 } }。 */
const traitNums = (e) => Object.fromEntries(Object.keys(e.normal ?? {}).map((k) => [k, { n: e.normal[k], elite: e.elite?.[k] ?? e.normal[k] }]));

/** 早期的特质效果（traits.js 的 TraitEffect）→ 规则。无法识别的种类返回 null。 */
export function traitEffectToRule(e) {
  const [when, what] = String(e.kind).split('.');
  const nums = traitNums(e);
  const shape = TRAIT_SHAPES[e.kind];
  if (shape) {
    const act = shape.act(nums, e);
    const extra = typeof shape.cond === 'function' ? shape.cond(e) : shape.cond ?? [];
    return normalizeRule({ id: e.id, when: { t: shape.when, who: 'self' }, if: extra, do: [act] });
  }
  // 自定义（DSL）：资金、盟约层数（无需激活）、装备；条件“某个盟约达到指定档位”
  const w = { gain: 'gain', deploy: 'place', roundStart: 'roundStart', merge: 'merge', levelUp: 'levelUp', battleResult: 'battleEnd' }[when];
  if (!w) return null;
  const condList = e.cond?.bond ? [{ t: 'active', bond: e.cond.bond }, ...(e.cond.tier > 1 ? [{ t: 'tier', n: e.cond.tier }] : [])] : [];
  const whenObj = w === 'gain' || w === 'place' ? { t: w, who: 'self' } : { t: w };
  if (what === 'funds') return normalizeRule({ id: e.id, when: whenObj, if: condList, do: [{ t: 'funds', value: nums.amount }] });
  if (what === 'layers') return normalizeRule({ id: e.id, when: whenObj, if: condList, do: [{ t: 'layers', which: 'pick', bond: e.bonds, value: nums.amount, needActive: 'no' }] });
  if (what === 'gainItem') return normalizeRule({ id: e.id, when: whenObj, if: condList, do: [{ t: 'item', item: e.item, count: nums.count ?? V(1) }] });
  return null;
}

/**
 * 规则恰好符合某个官方特质时，返回早期的特质效果（{ kind, normal, elite, bonds, item, dir, cond }）；否则返回 null。
 * 用于照搬官方特质（仅限商店干员）。
 */
export function ruleToTraitEffect(rule) {
  if (rule.do.length !== 1 || rule.do[0].t === 'if' || rule.limit) return null;
  const act = rule.do[0];
  for (const [kind, shape] of Object.entries(TRAIT_SHAPES)) {
    if (rule.when.t !== shape.when || (rule.when.who ?? 'self') !== 'self') continue;
    const spec = TRAIT_KINDS[kind];
    if (!spec?.official) continue;
    const effect = guessTraitEffect(kind, spec, act, rule);
    if (!effect) continue;
    const again = traitEffectToRule({ id: rule.id, ...effect });
    if (again && sameRule(again, rule)) return effect;
  }
  return null;
}

/** 从动作中读取特质效果的参数（数值、盟约、装备、方向）。 */
function guessTraitEffect(kind, spec, act, rule) {
  const val = normalizeValue(act.t === 'item' ? act.count : act.value);
  const keys = Object.keys(spec.nums ?? {});
  const normal = {};
  const elite = {};
  if (kind === 'prepEnd.perGain') {
    if (!val.per) return null;
    normal.multi = val.per.add;
    elite.multi = val.per.eliteAdd ?? val.per.add;
  } else if (kind === 'prepEnd.perSpend') {
    if (!val.per) return null;
    normal.count = val.per.every ?? 1;
    elite.count = val.per.eliteEvery ?? normal.count;
    normal.layer = val.per.add;
    elite.layer = val.per.eliteAdd ?? val.per.add;
  } else {
    if (val.layer || val.per || val.grow || val.max) return null;
    normal[keys[0]] = val.n;
    elite[keys[0]] = val.elite ?? val.n;
  }
  const fromCond = rule.if.find((c) => c.t === 'active')?.bond;
  const benchBonds = rule.if.find((c) => c.t === 'inBench' && c.need === 'active')?.bond ?? [];
  const bonds = Array.isArray(act.bond) ? act.bond : benchBonds.length ? benchBonds : fromCond ? [fromCond] : [];
  return { kind, normal, elite, bonds, item: act.item ?? '', dir: act.dir ?? 'front', cond: null };
}

function sameRule(a, b) {
  const strip = (r) => JSON.stringify({ when: r.when, if: r.if, do: r.do });
  return strip(a) === strip(b);
}

/** 积木面板的“常用”：按挂载点列出几条可一键放入的效果。 */
export const PRESETS = Object.freeze({
  bond: [
    { label: '成员攻击力提升', rule: { when: { t: 'always' }, do: [{ t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0.1 }, dur: 'battle' }] } },
    { label: '战斗开始时出现召唤物', rule: { when: { t: 'battleStart' }, do: [{ t: 'summon', token: '', count: 1, place: 'near' }] } },
    { label: '每隔几秒刮寒风', rule: { when: { t: 'every', sec: 10 }, do: [{ t: 'wind', sec: 3 }] } },
    { label: '开技能时弹药量提升（随层数）', rule: { when: { t: 'skillStart', who: 'members' }, do: [{ t: 'ammo', who: 'self', value: { n: 0.05, layer: { add: 0.015 } } }] } },
    { label: '每回合开始获得资金', rule: { when: { t: 'roundStart' }, do: [{ t: 'funds', value: { n: 2 } }] } },
    { label: '每回合开始本盟约层数增加', rule: { when: { t: 'roundStart' }, do: [{ t: 'layers', which: 'this', value: { n: 2 }, needActive: 'yes' }] } },
  ],
  trait: [
    { label: '获得时：指定盟约层数增加', rule: { when: { t: 'gain', who: 'self' }, do: [{ t: 'layers', which: 'pick', bond: [], value: { n: 2, elite: 4 }, needActive: 'no' }] } },
    { label: '获得时：下个休整期额外资金', rule: { when: { t: 'gain', who: 'self' }, do: [{ t: 'nextFunds', value: { n: 1, elite: 2 } }] } },
    { label: '休整期结束时：已激活的盟约层数增加', rule: { when: { t: 'prepEnd', who: 'self' }, do: [{ t: 'layers', which: 'pick', bond: [], value: { n: 4, elite: 8 }, needActive: 'yes' }] } },
    { label: '售出时：获得免费刷新', rule: { when: { t: 'sold', who: 'self' }, do: [{ t: 'freeRefresh', value: { n: 1, elite: 2 } }] } },
  ],
});
