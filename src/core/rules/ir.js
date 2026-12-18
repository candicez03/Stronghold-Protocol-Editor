// 效果的中间表示（IR）：规整、检查、生成白话。浏览器和服务器共用。
//
// 一条效果（Rule）：
//   { id, tier?, when: { t, ...参数 }, if: Cond[], do: Step[], limit?: { perBattle?, perRound?, cooldown?, every? }, at?: { x, y } }
//   limit.every：触发每 N 次才生效一次（战斗中按规则、玩家和触发者分别计数，备战中按规则和玩家计数），先计数再判断条件
//   Cond = { t, ...参数 }（CONDITIONS 的键）
//   Step = 动作 { t, ...参数 }（ACTIONS 的键），或“如果”块 { t: 'if', cond: Cond, do: Step[] }（可以多层嵌套）
//   tier：写在盟约档位上的效果所属的档位（新盟约、官方盟约）；特质、策略没有
//   at：积木在画布上的位置（仅供编辑界面使用）
//   grant：{ who, whoBond? } 把这条效果授予其他干员（vocab.js 的 GRANT），他们作为效果里的“本干员”；只用于战斗中的效果

import { TRIGGERS, CONDITIONS, ACTIONS, WHO, STATS, STATUSES, DAMAGE, DURATIONS, PLACES, LAYER_BONDS, VALUE_PER, subjectWho, textOf, optionLabel, optionText, optionSide, whenOk, MANY_MAX, GRANT } from './vocab.js';

export const RULE_LIMITS = Object.freeze({ rules: 32, steps: 16, conds: 6, depth: 3 });

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (n) => Math.round(n * 10000) / 10000;

/** 数值表达式 → 规整的对象（数字也转为 { n }）。 */
export function normalizeValue(v, def = 0) {
  if (typeof v === 'number' || typeof v === 'string') return { n: num(v, def) };
  if (!v || typeof v !== 'object') return { n: num(def, 0) };
  const out = { n: num(v.n, num(def, 0)) };
  if (v.layer && Number(v.layer.add)) {
    // bond 为一个盟约，或多个盟约（多个已激活盟约的层数合计，与官方“【A】【B】每叠加3层”相同）
    const b = Array.isArray(v.layer.bond) ? [...new Set(v.layer.bond.map(String).filter(Boolean))].slice(0, 4) : null;
    out.layer = { add: num(v.layer.add, 0), every: Math.max(1, Math.trunc(num(v.layer.every, 1))), bond: b && b.length > 1 ? b : b ? b[0] ?? 'this' : String(v.layer.bond || 'this') };
  }
  if (v.per && Number(v.per.add) && VALUE_PER[v.per.what]) {
    out.per = { add: num(v.per.add, 0), what: v.per.what };
    if (VALUE_PER[v.per.what].bond && v.per.bond) out.per.bond = String(v.per.bond).slice(0, 64);
    if (Number(v.per.every) > 1) out.per.every = Math.trunc(Number(v.per.every));
    // 特质的精锐：每次增加的量和每多少个计一次可以与普通不同
    if (v.per.eliteAdd != null && Number(v.per.eliteAdd) !== out.per.add) out.per.eliteAdd = num(v.per.eliteAdd, out.per.add);
    if (Number(v.per.eliteEvery) > 0 && Math.trunc(Number(v.per.eliteEvery)) !== (out.per.every ?? 1)) out.per.eliteEvery = Math.trunc(Number(v.per.eliteEvery));
  }
  // 每次触发后升级（备战）：已触发的次数每满 every 次再加 add
  if (v.grow && Number(v.grow.add)) out.grow = { add: num(v.grow.add, 0), every: Math.max(1, Math.trunc(num(v.grow.every, 1))) };
  if (Number(v.max)) out.max = num(v.max, 0);
  // 精锐与普通相同时不写（同一个数只有一种写法，照搬官方特质时才能识别）
  if (v.elite != null && Number.isFinite(Number(v.elite)) && Number(v.elite) !== out.n) out.elite = Number(v.elite);
  return out;
}

/** 数值只是一个数（没有层数、上限等）时返回该数。 */
export const plainValue = (v) => (v && !v.layer && !v.per && !v.grow && !v.max && v.elite == null ? v.n : null);

/** 规整一个参数（按词表中的定义）。 */
function param(def, v) {
  switch (def.type) {
    case 'int': return clamp(Math.trunc(num(v, def.def)), def.min ?? -1e9, def.max ?? 1e9);
    case 'num': case 'pct': case 'sec': return clamp(num(v, def.def), def.min ?? -1e9, def.max ?? 1e9);
    case 'value': return normalizeValue(v, def.def);
    case 'who': return WHO[v] ? v : def.def;
    case 'stat': return STATS[v] ? v : def.def;
    case 'status': {
      if (!def.many || !Array.isArray(v)) return STATUSES[v] ? v : def.def;
      const list = [...new Set(v.filter((x) => STATUSES[x]))].slice(0, MANY_MAX.status);
      return list.length > 1 ? list : list[0] ?? def.def;
    }
    case 'dmg': return DAMAGE[v] ? v : def.def;
    case 'enum': return def.options[v] ? v : def.def;
    case 'bond': case 'chess': case 'item': {
      if (!def.many) return String(v ?? def.def ?? '').slice(0, 200);
      const list = Array.isArray(v) ? v : v ? [v] : def.def ? [def.def] : [];
      return [...new Set(list.map(String).filter(Boolean))].slice(0, MANY_MAX[def.type]);
    }
    case 'token': case 'text': return String(v ?? def.def ?? '').slice(0, 200);
    default: return v;
  }
}

/**
 * 按词表规整参数。不适用的参数不保存：when 不满足的，以及只在另一边（战斗 / 备战）有意义的（side 为效果所在的一边，不知道时都保留）。
 */
function params(defs, src, side) {
  const out = {};
  for (const [k, def] of Object.entries(defs ?? {})) out[k] = param(def, src?.[k]);
  for (const [k, def] of Object.entries(defs ?? {})) {
    if (!whenOk(def, out)) delete out[k];
    else if (def.side && side && side !== 'both' && def.side !== side) delete out[k];
  }
  return out;
}

/**
 * 合并前的积木 → 现在的写法。旧工程和 AI 的回答里可能还有旧写法，规整时换掉；只增不删。
 * 键为旧积木，值把旧参数换成新积木的参数（新积木的规整再补齐默认值）。
 */
export const LEGACY = Object.freeze({
  if: {
    roundFrom: (c) => ({ ...c, t: 'round', mode: 'from' }),
    roundEvery: (c) => ({ ...c, t: 'round', mode: 'every' }),
    isElite: (c) => ({ ...c, t: 'state', state: 'elite' }),
    equipped: (c) => ({ ...c, t: 'state', state: 'equipped' }),
    blocking: (c) => ({ ...c, t: 'state', state: 'blocking' }),
    onlyOne: (c) => ({ ...c, t: 'onBoard', cmp: 'only', n: 1 }),
  },
  do: {
    randomItem: (a) => ({ ...a, t: 'item', source: 'random' }),
    randomChess: (a) => ({ ...a, t: 'chess', source: 'random' }),
    triggerGain: ({ who, ...a }) => ({ ...a, t: 'triggerTrait', dir: who === 'behind' ? 'behind' : 'front', kind: 'gain' }),
    // 战斗里的加层数：盟约列表中的 ownActive 是“自身已激活的盟约”
    battleLayers(a) {
      const list = [a.bond ?? 'this'].flat();
      if (list.includes('ownActive')) return { ...a, t: 'layers', which: 'ownActive', bond: [] };
      if (list.length === 1 && list[0] === 'this') return { ...a, t: 'layers', which: 'this', bond: [] };
      return { ...a, t: 'layers', which: 'pick', bond: list };
    },
  },
  // 整条效果的旧写法（依次检查，返回 null 表示不适用）
  rule: [
    // 2026-12 以前，购买价格和售出价格不看时机，从说明文字读出时接在“获得本干员时”。
    // 现在价格接在其他时机后面表示“从那时起永久生效”，因此换成原来的意思：“调度中心计算购买价格时”“售出本干员时”。
    (r) => {
      const steps = Array.isArray(r.do) ? r.do : [];
      if (r.when?.t !== 'gain' || (r.when.who ?? 'self') !== 'self' || !steps.length) return null;
      if (steps.every((s) => s?.t === 'price')) return { ...r, when: { t: 'pricing' } };
      if (steps.every((s) => s?.t === 'sellPrice')) return { ...r, when: { t: 'sold', who: 'self' } };
      return null;
    },
  ],
});
const upgrade = (kind, x) => (x && LEGACY[kind][x.t] ? LEGACY[kind][x.t](x) : x);
const upgradeRule = (r) => {
  for (const f of LEGACY.rule) {
    const out = r && f(r);
    if (out) return out;
  }
  return r;
};

/**
 * 对象的附加参数：动作的对象为“召唤物”时的具体种类（token），战斗中按盟约筛选（whoBond，见 WHO 的 byBond）。
 * out 为已规整的积木（触发的 when、条件或动作），src 为原样。
 */
function whoExtras(out, src, side, { token = false } = {}) {
  if (token && out.who === 'summons' && !('token' in out)) out.token = String(src.token ?? '');
  const list = WHO[out.who]?.byBond && side !== 'prep' ? param({ type: 'bond', many: true }, src.whoBond) : [];
  if (list.length) out.whoBond = list;
  return out;
}

export function normalizeCond(c0, side) {
  const c = upgrade('if', c0);
  const def = CONDITIONS[c?.t];
  return def ? whoExtras({ t: c.t, ...params(def.params, c, side) }, c, side) : null;
}

function normalizeStep(s, depth = 0, side) {
  if (s?.t === 'if') {
    const cond = normalizeCond(s.cond, side);
    if (!cond || depth >= RULE_LIMITS.depth) return null;
    return { t: 'if', cond, do: (Array.isArray(s.do) ? s.do : []).map((x) => normalizeStep(x, depth + 1, side)).filter(Boolean).slice(0, RULE_LIMITS.steps) };
  }
  s = upgrade('do', s);
  const def = ACTIONS[s?.t];
  if (!def) return null;
  return whoExtras({ t: s.t, ...params(def.params, s, side) }, s, side, { token: true });
}

/**
 * 尚未接上“当…时”的一组积木（拖到画布上的动作、条件，或从效果中拖出的部分）：触发写为 { t: 'none' }。
 * 保存在 loose 中，不生效、不导出，也不计入效果条数；接上“当…时”后才回到 rules（splitRules）。
 */
export const LOOSE = 'none';
export const isLoose = (r) => r?.when?.t === LOOSE;

/** 规整一条效果。无法识别的触发返回 null。 */
export function normalizeRule(r0, i = 0) {
  const r = upgradeRule(r0);
  const loose = isLoose(r);
  const tdef = loose ? {} : TRIGGERS[r?.when?.t];
  if (!tdef) return null;
  const when = loose ? { t: LOOSE } : { t: r.when.t, ...params(tdef.params, r.when) };
  if (tdef.who) whoExtras(Object.assign(when, { who: subjectWho(r.when.t).includes(r.when.who) ? r.when.who : tdef.who }), r.when, tdef.side);
  const out = {
    id: String(r.id || `r${i + 1}`).slice(0, 16),
    when,
    if: (Array.isArray(r.if) ? r.if : []).map((c) => normalizeCond(c, tdef.side)).filter(Boolean).slice(0, RULE_LIMITS.conds),
    do: (Array.isArray(r.do) ? r.do : []).map((s) => normalizeStep(s, 0, tdef.side)).filter(Boolean).slice(0, RULE_LIMITS.steps),
  };
  if (r.tier != null) out.tier = Math.max(1, Math.trunc(num(r.tier, 1)));
  const lim = {};
  for (const k of ['perBattle', 'perRound', 'cooldown']) if (Number(r.limit?.[k]) > 0) lim[k] = num(r.limit[k], 0);
  // 每 N 次：1 次等于不限，不写
  if (Number(r.limit?.every) > 1) lim.every = Math.min(999, Math.trunc(Number(r.limit.every)));
  if (Object.keys(lim).length) out.limit = lim;
  if (r.grant && tdef.side === 'battle') out.grant = whoExtras({ who: GRANT.who.includes(r.grant.who) ? r.grant.who : GRANT.def }, r.grant, 'battle');
  if (r.at && Number.isFinite(Number(r.at.x)) && Number.isFinite(Number(r.at.y))) out.at = { x: Math.round(Number(r.at.x)), y: Math.round(Number(r.at.y)) };
  if (r.official) out.official = String(r.official).slice(0, 120);
  return out;
}

export function normalizeRules(list) {
  const out = [];
  const seen = new Set();
  for (const [i, r] of (Array.isArray(list) ? list : []).entries()) {
    const n = normalizeRule(r, i);
    if (!n) continue;
    while (seen.has(n.id)) n.id = `${n.id}x`;
    seen.add(n.id);
    out.push(n);
    if (out.length >= RULE_LIMITS.rules) break;
  }
  return out;
}

/**
 * 保存到工程时分开存放：已接好的效果在 rules，尚未接上“当…时”的在 loose（为空时不写）。
 * 编辑器中两者位于同一块画布，保存时一起发送，在此处分开；两边的 id 也不重复。
 * 不保留空的散积木（动作和条件都已移走）。
 */
export function splitRules(rules, loose) {
  const all = normalizeRules([...(Array.isArray(rules) ? rules : []), ...(Array.isArray(loose) ? loose : [])]);
  const out = { rules: all.filter((r) => !isLoose(r)) };
  const rest = all.filter((r) => isLoose(r) && (r.do.length || r.if.length));
  if (rest.length) out.loose = rest;
  return out;
}

/** 新效果的 id（与已有的不重复）。 */
export function newRuleId(existing) {
  const used = new Set((existing ?? []).map((r) => r.id));
  for (let i = 1; ; i++) if (!used.has(`r${i}`)) return `r${i}`;
}

/** 一条效果拆成“触发 + 条件 + 一个动作”的平铺列表（“如果”块的条件加到其中的动作上）。 */
export function flatten(rule) {
  const out = [];
  const walk = (steps, conds) => {
    for (const s of steps) {
      if (s.t === 'if') walk(s.do, [...conds, s.cond]);
      else out.push({ when: rule.when, if: conds, act: s, limit: rule.limit, tier: rule.tier, id: rule.id, ...(rule.grant ? { grant: rule.grant } : {}) });
    }
  };
  walk(rule.do, rule.if);
  return out;
}

// ---- 白话 -----------------------------------------------------------------------------------------------------

/**
 * names：{ bond(id) → 名字, item(id), chess(id), token(key), thisBond }，提供积木和说明中的名字。
 */
const defaultNames = { bond: (id) => id, item: (id) => id, chess: (id) => id, token: (k) => k, thisBond: '本盟约' };

const pctText = (x) => `${round(x * 100)}%`;
const sign = (x) => (x >= 0 ? '+' : '');

/** 数值的白话。pct：按百分数书写。signed：带正负号。 */
export function valueText(v, { pct = false, signed = false, names = defaultNames } = {}) {
  const val = normalizeValue(v);
  const f = (x) => (pct ? pctText(x) : `${round(x)}`);
  const parts = [];
  // 只有“每…再加”时不写 +0
  if (val.n !== 0 || (!val.layer && !val.per)) {
    let s = `${signed ? sign(val.n) : ''}${f(val.n)}`;
    if (val.elite != null) s += `（精锐${signed ? sign(val.elite) : ''}${f(val.elite)}）`;
    parts.push(s);
  }
  const lead = parts.length ? '再' : '';
  if (val.layer) {
    const b = [val.layer.bond].flat().map((x) => bondName(x, names)).join('');
    parts.push(`${b}每${val.layer.every > 1 ? `叠加${val.layer.every}` : '有1'}层${lead}${sign(val.layer.add)}${f(val.layer.add)}`);
  }
  const P = val.per && VALUE_PER[val.per.what];
  if (P?.same && !parts.length && val.per.add === 1 && !(val.per.every > 1) && val.per.eliteAdd == null && val.per.eliteEvery == null) {
    parts.push(P.same);
  } else if (val.per) {
    const k = val.per.every > 1 ? val.per.every : 1;
    const pb = val.per.bond ? (val.per.bond === 'top' ? '层数最多的已激活盟约的' : bondName(val.per.bond, names)) : '';
    let s = `${VALUE_PER[val.per.what].text(k, pb)}${parts.length ? '再' : ''}${sign(val.per.add)}${f(val.per.add)}`;
    if (val.per.eliteAdd != null || val.per.eliteEvery != null) s += `（精锐${val.per.eliteEvery ? `每${val.per.eliteEvery}` : ''}${sign(val.per.eliteAdd ?? val.per.add)}${f(val.per.eliteAdd ?? val.per.add)}）`;
    parts.push(s);
  }
  let out = parts.join('，');
  if (val.grow) out += `（每${val.grow.every > 1 ? `触发${val.grow.every}次` : '次触发'}后升级${sign(val.grow.add)}${f(val.grow.add)}）`;
  if (val.max) out += `（至多${f(val.max)}）`;
  return out;
}

/** 对象的文字：召唤物写出具体种类，按盟约筛选时写出盟约名（“周围8格的【阿戈尔】干员”）。x 为带 who 的积木。 */
export function whoText(x, names = defaultNames) {
  const w = WHO[x?.who];
  if (!w) return '';
  if (x.who === 'summons' && x.token) return `“${names.token(x.token)}”`;
  if (w.byBond && x.whoBond?.length) return w.byBond.replace('{bond}', x.whoBond.map((b) => bondName(b, names)).join(''));
  return w.label;
}

const bondName = (id, names) => (id === 'core' ? '核心盟约' : !id || id === 'this' ? `【${names.thisBond}】` : `【${names.bond(id)}】`);

function fill(text, p, names, defs = {}) {
  return text.replace(/\{(\w+)\}/g, (_, k) => {
    const v = p[k];
    if (defs[k]?.type === 'enum' && k !== 'per') return fill(optionText(defs[k].options[v ?? defs[k].def]), p, names, defs);
    switch (k) {
      case 'who': return whoText(p, names);
      case 'status': return [v].flat().map((x) => STATUSES[x] ?? x).join('或');
      case 'bond': return defs[k]?.extra?.[v] ?? (Array.isArray(v) ? v.map((b) => bondName(b, names)).join('') : bondName(v, names));
      case 'sec': return typeof v === 'object' ? valueText(v, { names }) : `${round(v)}`;
      case 'p': return typeof v === 'object' && v ? valueText(v, { names, pct: true }) : pctText(v);
      case 'token': return `“${names.token(v) || '（未选择召唤物）'}”`;
      case 'item': return `“${names.item(v) || '（未选择装备）'}”`;
      case 'chess': return names.chess(v) || '（未选择干员）';
      case 'per': return CONDITIONS.first.params.per.options[v] ?? v;
      case 'dmg': return DAMAGE[v] ?? v;
      default: return typeof v === 'object' && v ? valueText(v, { names, pct: !!defs[k]?.pct, signed: !!defs[k]?.signed }) : String(v ?? '');
    }
  });
}

/** 触发的白话。every > 1 时按“每 N 次”读（触发没有对应的读法时只读触发本身，由 ruleText 在后面注明）。 */
export function triggerText(when, names = defaultNames, every = 1) {
  const def = TRIGGERS[when.t];
  if (!def) return '';
  return every > 1 && def.every ? fill(def.every, { ...when, every }, { ...defaultNames, ...names }, def.params) : fill(textOf(def, when), when, { ...defaultNames, ...names }, def.params);
}

export function condText(c, names = defaultNames) {
  const def = CONDITIONS[c.t];
  return def ? fill(textOf(def, c), c, { ...defaultNames, ...names }, def.params) : '';
}

/** 增益类动作的持续时间（vocab.js 的 DURATIONS）：直到战斗结束时不写。 */
function durText(a, N) {
  if (a.dur === 'sec') return `，持续${valueText(a.sec, { names: N })}秒`;
  return a.dur === 'skill' ? '，直到这名干员的技能结束' : a.dur === 'death' ? '，直到这名干员被击倒' : '';
}

/** “从A、B中随机，每件有10%的概率改为从C中随机”（获得装备 / 干员的 list、odds）。 */
function poolText(a, name, unit, none, N) {
  const names = (list) => (list ?? []).map(name).join('、') || none;
  const base = `从${names(a.pool)}中随机`;
  return a.source === 'odds' ? `${base}，每${unit}有${valueText(a.chance, { names: N, pct: true })}的概率改为从${names(a.rare)}中随机` : base;
}

/** 一个动作的白话。when 为所在效果的触发（有的动作按触发换说法，例如其他时机下的购买价格为“永久”）。 */
export function actionText(a, names = defaultNames, when = null) {
  const N = { ...defaultNames, ...names };
  switch (a.t) {
    case 'buff': {
      const s = STATS[a.stat];
      const dur = durText(a, N);
      const cap = a.max && (a.max.layer || a.max.per || plainValue(a.max)) ? `（至多${valueText(a.max, { pct: !!s.pct, names: N })}）` : '';
      const stack = a.stack === 'yes' ? '（每次触发叠加一层）' : a.stack === 'no' ? '（再次触发时替换，不叠加）' : '';
      return `${whoText(a, N)}${s.label}${valueText(a.value, { pct: s.pct, signed: true, names: N })}${cap}${stack}${dur}`;
    }
    case 'weakness': return `${whoText(a, N)}造成的物理和法术伤害变为弱点伤害${durText(a, N)}`;
    case 'status': {
      const strength = plainValue(a.value) ? `（${pctText(plainValue(a.value))}）` : '';
      return `使${whoText(a, N)}${STATUSES[a.status]}${strength}${valueText(a.sec, { names: N })}秒`;
    }
    case 'damage':
      return `对${whoText(a, N)}造成${a.flat === 'flat' ? valueText(a.value, { names: N }) + '点' : valueText(a.value, { pct: true, names: N }) + '攻击力的'}${DAMAGE[a.dmg]}${['burn', 'erosion', 'neural', 'apoptosis'].includes(a.dmg) ? '' : '伤害'}`;
    case 'heal': return `为${whoText(a, N)}回复${valueText(a.value, { pct: true, names: N })}最大生命值${a.times > 1 ? `，共${a.times}次，每秒一次` : ''}`;
    case 'ammo': return `${whoText(a, N)}获得的弹药量${valueText(a.value, { pct: true, signed: true, names: N })}`;
    case 'summon': {
      const grow = [a.atkPerLayer > 0 ? `攻击力+${pctText(a.atkPerLayer)}` : '', a.aspdPerLayer > 0 ? `攻击速度+${round(a.aspdPerLayer)}` : ''].filter(Boolean);
      const where = a.place === 'left' ? '（地图最左侧）' : a.place === 'around' ? '（触发者周围）' : '';
      return `场上出现${a.count > 1 ? `${a.count}个` : ''}“${N.token(a.token) || '（未选择召唤物）'}”${where}${grow.length ? `，【${N.thisBond}】每有1层使其${grow.join('、')}` : ''}`;
    }
    case 'layers': {
      const which0 = a.which === 'pick' ? (a.bond?.length ? a.bond.map((b) => bondName(b, N)).join('') : '（未选择盟约）') : a.which === 'this' ? bondName('this', N)
        : a.which === 'units' ? `${whoText(a, N)}各自的已激活盟约` : optionLabel(LAYER_BONDS[a.which]);
      const active = a.needActive === 'no' ? '（无需激活盟约）' : '';
      const already = ['top', 'allActive', 'random', 'ownActive', 'neighbors', 'frontAll', 'benchEach', 'core', 'extra', 'units'].includes(a.which);
      const which = a.which === 'neighbors' ? `自身和${a.dir === 'behind' ? '身后' : '身前'}一格干员各自的已激活盟约` : which0;
      const vt = valueText(a.value, { names: N });
      const temp = a.temp === 'yes' ? '临时' : '';
      const cap = a.cap ? `（每场战斗至多${a.cap}层）` : '';
      // “+3”“+【X】每有1层…”；“等同于触发者等阶”读作“叠加等同于…的层数”
      const amount = /^[\d.]/.test(vt) ? `${temp}层数+${vt}` : vt.startsWith('等同于') ? `叠加${vt}的${temp}层数` : `${temp}层数：${vt}`;
      return `使${a.needActive !== 'no' && !already ? '已激活的' : ''}${which}${amount}${active}${cap}`;
    }
    case 'price': {
      const keep = when && when.t !== 'pricing' ? '永久' : '';
      // 调度中心里的干员还不是“我方”的
      const who = a.who === 'allies' ? '所有干员' : whoText(a, N);
      return `${who}的购买价格${keep}${a.set === 'set' ? '改为' + valueText(a.value, { names: N }) : valueText(a.value, { signed: true, names: N })}`;
    }
    case 'sellPrice': return `自身售出价格${a.set === 'set' ? '改为' + valueText(a.value, { names: N }) : valueText(a.value, { signed: true, names: N })}`;
    case 'item': {
      const n = valueText(a.count, { names: N });
      if (a.source === 'random') return `获得${n}件随机装备（${ACTIONS.item.params.tier.options[a.tier] ?? ACTIONS.item.params.tier.options.shop}）`;
      if (a.source === 'list' || a.source === 'odds') return `获得${n}件装备：${poolText(a, (i) => `“${N.item(i) || i}”`, '件', '（未选择装备）', N)}`;
      return `获得${n}件“${N.item(a.item) || '（未选择装备）'}”`;
    }
    case 'thorns': {
      const p = ACTIONS.thorns.params;
      const base = fill(ACTIONS.thorns.text, a, N, p);
      const cd = valueText(a.cd ?? p.cd.def, { names: N });
      const fragile = a.fragile && (a.fragile.n || a.fragile.layer) ? `，并使其受到${valueText(a.fragile, { names: N, pct: true })}的脆弱效果，持续${valueText(a.fragileSec ?? p.fragileSec.def, { names: N })}秒` : '';
      return `${base}（每名干员每${cd}秒至多1次）${fragile}`;
    }
    case 'chess': {
      const n = valueText(a.count ?? 1, { names: N });
      if (a.source === 'list' || a.source === 'odds') return `获得${n}名干员：${poolText(a, (c) => N.chess(c) || c, '名', '（未选择干员）', N)}`;
      if (a.source !== 'random') return `获得${n}名${N.chess(a.chess) || '（未选择干员）'}${a.fromPool === 'yes' ? '（从补给池中取）' : ''}`;
      const p = ACTIONS.chess.params;
      const bond = a.bond === 'most' ? '当前人数最多盟约的' : a.bond ? bondName(a.bond, N) : '';
      const tier = fill('{tier}', a, N, p);
      return `获得${n}名${a.elite === 'yes' ? '精锐' : ''}${bond}干员（${tier}${a.notSelf === 'yes' ? '，不会是本干员' : ''}）`;
    }
    case 'official': return a.text || '官方效果';
    default: {
      const def = ACTIONS[a.t];
      return def ? fill(textOf(def, a), a, N, def.params) : '';
    }
  }
}

/** 一条效果的白话，例如“拉特兰干员开启技能时，获得的弹药量+5%，【拉特兰】每有1层再+1.5%”。 */
export function ruleText(rule, names = defaultNames) {
  if (rule.official) return rule.official;
  const N = { ...defaultNames, ...names };
  const every = rule.limit?.every ?? 1;
  let head = triggerText(rule.when, N, every);
  let list = rule.if;
  // “第4回合”+“每回合开始时”读作“第4回合开始时”
  const r1 = list.find((c) => c.t === 'round' && c.mode === 'at');
  if (r1 && rule.when.t === 'roundStart') {
    head = `第${r1.n}回合开始时`;
    list = list.filter((c) => c !== r1);
  }
  // “第3回合起”+“每回合开始时”读作“第3回合起，每回合开始时”
  const r3 = list.find((c) => c.t === 'round' && c.mode === 'from');
  if (r3 && rule.when.t === 'roundStart' && !r1) {
    head = `第${r3.n}回合起，每回合开始时`;
    list = list.filter((c) => c !== r3);
  }
  const bench = list.find((c) => c.t === 'inBench');
  list = list.filter((c) => c.t !== 'inBench');
  const conds = list.map((c) => condText(c, N)).filter(Boolean);
  const steps = [];
  const walk = (list, prefix) => {
    for (const s of list) {
      if (s.t === 'if') walk(s.do, `${prefix}如果${condText(s.cond, N)}，`);
      else steps.push(prefix + actionText(s, N, rule.when));
    }
  };
  walk(rule.do, '');
  const L = rule.limit ?? {};
  let lim = [
    every > 1 && !TRIGGERS[rule.when.t]?.every ? `每${every}次生效1次` : '',
    L.perBattle ? `每场战斗至多${L.perBattle}次` : '',
    L.perRound ? `每回合至多${L.perRound}次` : '',
    L.cooldown ? `每${L.cooldown}秒至多1次` : '',
  ].filter(Boolean);
  const cond = conds.length ? `${conds.join('且')}时，` : '';
  const body = steps.join('；') || '（尚无动作）';
  if (bench) lim.push(condText(bench, N));
  const text = `${head && head !== '一直' ? `${head}，` : ''}${cond}${body}${lim.length ? `（${lim.join('，')}）` : ''}`;
  return rule.grant ? `${grantText(rule.grant, N)}“${text}”` : text;
}

/** 授予特质的白话：“使身前一格的干员获得这条特质”。 */
export function grantText(grant, names = defaultNames) {
  return GRANT.text.replace('{who}', whoText(grant, { ...defaultNames, ...names }));
}

// ---- 检查 -----------------------------------------------------------------------------------------------------

/**
 * 检查一条效果在指定挂载点能否使用。
 * @param {any} rule 已规整的效果
 * @param {{ attach: 'bond'|'addon'|'trait'|'band', tiers?: number, tokens?: Set<string>, items?: Record<string, any>,
 *   chess?: (id: string) => boolean, bonds?: (id: string) => boolean, diy?: boolean }} ctx
 * @returns {{ problems: string[], warnings: string[], side: 'battle'|'prep' }}
 */
export function checkRule(rule, ctx) {
  const problems = [];
  const warnings = [];
  if (isLoose(rule)) return { problems, warnings: ['尚未接上“当…时”，这组积木不会生效，也不会导出。请从左侧拖一块“当…时”放到它上方的虚线框中。'], side: 'battle' };
  const tdef = TRIGGERS[rule.when.t];
  const side = tdef.side;
  if (rule.official) return { problems, warnings, side };
  const flat = flatten(rule);
  if (!flat.length) problems.push('这条效果尚无动作。');
  if ((ctx.attach === 'bond' || ctx.attach === 'addon') && ctx.tiers && (rule.tier ?? 1) > ctx.tiers) problems.push(`这个盟约没有第 ${rule.tier} 档。`);
  if (rule.when.t === 'gain' || rule.when.t === 'sold') {
    if (ctx.attach !== 'trait' && rule.when.who === 'self') problems.push(`“${triggerText(rule.when)}”中的“本干员”只能用于干员特质，盟约和策略请改为“本盟约干员”或“所有我方干员”。`);
  }
  // 只能接某几种动作、只读的触发（“调度中心计算购买价格时”）
  if (tdef.acts) for (const f of flat) if (!tdef.acts.includes(f.act.t)) problems.push(`“${triggerText(rule.when)}”后面不能接“${actionText(f.act)}”。`);
  for (const c of [...rule.if, ...flat.flatMap((f) => f.if)]) {
    const def = CONDITIONS[c.t];
    if (tdef.pure && (c.t === 'first' || c.t === 'chance')) problems.push(`“${triggerText(rule.when)}”不能判断“${condText(c)}”：计算价格时不能计次数，也不能随机。`);
    if (def.side !== 'both' && def.side !== side) problems.push(`条件“${condText(c)}”用在${side === 'battle' ? '战斗' : '备战'}的效果里不成立。`);
    if (c.t === 'tier' && ctx.attach !== 'bond' && ctx.attach !== 'addon') problems.push('“本盟约达到第几档”只能写在盟约里。');
    if (c.t === 'inBench' && c.need === 'active' && !(c.bond ?? []).length) problems.push('“已激活某盟约时在整备区里也有效”尚未选择盟约。');
    optionSides(def, c, side, problems);
  }
  // 触发者、条件的对象和授予特质的对象按盟约筛选
  for (const b of [rule.when.whoBond, rule.grant?.whoBond, ...[...rule.if, ...flat.flatMap((f) => f.if)].map((c) => c.whoBond)].flat()) {
    if (b && b !== 'this' && ctx.bonds && !ctx.bonds(b)) problems.push(`找不到盟约“${b}”。`);
  }
  for (const f of flat) {
    const a = f.act;
    const def = ACTIONS[a.t];
    if (def.side !== 'both' && def.side !== side) {
      problems.push(`“${actionText(a)}”是${def.side === 'battle' ? '战斗里' : '备战阶段'}的动作，不能接在“${triggerText(rule.when)}”后面。`);
      continue;
    }
    if ((def.run.length === 1 && def.run[0] === 'official') || (a.t === 'buff' && STATS[a.stat]?.official)) problems.push(`“${actionText(a)}”只能照搬官方效果，不能新加。`);
    optionSides(def, a, side, problems);
    if (a.t === 'triggerTrait' && a.as === 'self' && ctx.attach !== 'trait') problems.push('“当作本干员的特质触发”只能用在干员特质里。');
    if (side === 'battle' && Object.values(a).some((v) => v && typeof v === 'object' && v.grow)) problems.push(`“${actionText(a)}”的“每次触发后升级”只能用在备战阶段。`);
    if (a.who && WHO[a.who] && WHO[a.who].side !== 'both' && WHO[a.who].side !== side) problems.push(`“${WHO[a.who].label}”在${side === 'battle' ? '战斗里' : '备战阶段'}找不到。`);
    if (a.t === 'summon' || (a.who === 'summons' && a.token !== undefined)) {
      if (!a.token) problems.push('尚未选择召唤物。');
      else if (ctx.tokens && !ctx.tokens.has(a.token)) problems.push(`召唤物“${a.token}”已经被删掉了。`);
    }
    if (a.t === 'item' && a.source === 'pick' && (!a.item || (ctx.items && !ctx.items[a.item]))) problems.push(a.item ? `这一期没有装备“${a.item}”。` : '尚未选择装备。');
    if (a.t === 'chess' && a.source === 'pick' && (!a.chess || (ctx.chess && !ctx.chess(a.chess)))) problems.push(a.chess ? `这一期没有干员“${a.chess}”。` : '尚未选择干员。');
    if ((a.t === 'chess' || a.t === 'item') && (a.source === 'list' || a.source === 'odds')) {
      const [noun, known] = a.t === 'chess' ? ['干员', (c) => !ctx.chess || ctx.chess(c)] : ['装备', (i) => !ctx.items || !!ctx.items[i]];
      if (!a.pool?.length) problems.push(`尚未选择${noun}。`);
      if (a.source === 'odds' && !a.rare?.length) problems.push(`尚未选择改为的${noun}。`);
      for (const c of [...(a.pool ?? []), ...(a.source === 'odds' ? a.rare ?? [] : [])]) if (!known(c)) problems.push(`这一期没有${noun}“${c}”。`);
      if (a.source === 'odds' && [a.chance?.n, a.chance?.elite].some((p) => p != null && (p < 0 || p > 1))) problems.push(`改为另外几${a.t === 'chess' ? '名' : '件'}${noun}的概率要在 0% 到 100% 之间。`);
    }
    for (const b of [a.bond, a.whoBond, a.value?.layer?.bond, a.value?.per?.bond === 'top' ? null : a.value?.per?.bond].flat()) {
      if (b && def.params?.bond?.extra?.[b]) continue;
      if (b && b !== 'this' && b !== 'ownActive' && b !== 'core' && ctx.bonds && !ctx.bonds(b)) problems.push(`找不到盟约“${b}”。`);
    }
    if (a.t === 'layers' && a.which === 'pick' && !a.bond?.length) problems.push('尚未选择要加层数的盟约。');
    if (VALUE_PER[a.value?.per?.what]?.target && !(a.t === 'buff' && side === 'battle')) {
      problems.push(`“${VALUE_PER[a.value.per.what].label}”只能用在战斗中的属性提升里。`);
    }
    if (def.only && rule.when.t !== def.only.after) warnings.push(`“${def.only.name}”只在“${triggerText({ t: def.only.after })}”有效。`);
    if ((a.t === 'buff' || a.t === 'weakness') && a.dur === 'skill' && !['skillStart', 'ammoUsed', 'attack', 'hitDealt'].includes(rule.when.t)) warnings.push('“直到这名干员的技能结束”建议接在“开启技能时”或“每消耗1发弹药时”之后。');
  }
  if (ctx.diy && side === 'prep' && ctx.attach === 'trait' && ['prepStart', 'prepEnd'].includes(rule.when.t)) warnings.push('自选干员不能沿用官方特质，这条效果由编辑器的脚本实现。');
  return { problems: [...new Set(problems)], warnings: [...new Set(warnings)], side };
}

/** 只能用在战斗里或备战阶段的选项（vocab.js 中写成 { label, side } 的 enum 选项）。 */
function optionSides(def, obj, side, problems) {
  for (const [k, d] of Object.entries(def.params ?? {})) {
    if (d.type !== 'enum') continue;
    const o = d.options[obj[k]];
    const s = optionSide(o);
    if (s !== 'both' && s !== side) problems.push(`“${optionLabel(o)}”只能用在${s === 'battle' ? '战斗里' : '备战阶段'}。`);
  }
}

/** 一条效果属于战斗还是备战。 */
export const sideOf = (rule) => TRIGGERS[rule.when.t]?.side ?? 'battle';

/** 积木的默认参数（新建时使用）。 */
export function defaults(kind, key) {
  const table = kind === 'when' ? TRIGGERS : kind === 'if' ? CONDITIONS : ACTIONS;
  const def = table[key];
  if (!def) return null;
  const p = Object.fromEntries(Object.entries(def.params ?? {}).map(([k, d]) => [k, d.type === 'value' ? normalizeValue(d.def) : d.def]));
  if (kind === 'when' && def.who) p.who = def.who;
  return { t: key, ...p };
}

export { PLACES, DURATIONS };
