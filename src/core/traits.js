// 干员特质和“加入官方盟约”：工程中的形式 → 原版插件的各部分（浏览器和服务器共用，不读取文件）。
//
// 特质（游戏中称“特质”，原版数据中称 garrison）有两种做法：
//   1. 参照官方特质（仅限商店干员）：用原版的 records 克隆一条官方特质（base + set），替换数值、盟约和描述，
//      再用 patch 挂到该干员的普通、精锐棋子上（追加，或替换原有特质）。原版按 effectKey 查找处理器，
//      因此“休整期结束时”这类官方时机都可以使用。注意：原版从描述文字中读取“是否需要盟约已激活”
//      （server/sim/content/garrisons/meta.js requireActiveOf：“无需激活”→ 不需要；“已激活”“激活且”→ 需要），
//      因此描述必须沿用官方写法。此处按模板生成，不由作者手写。
//   2. 自定义效果（商店和自选干员都可使用）：原版的干员特质 DSL（docs/PLUGIN-DSL.md §10），
//      时机为获得、部署、回合开始、合成、调度中心升级、战斗结束，动作为资金、盟约层数、装备。
//      自选干员只能使用这一种：自选位的棋子记录是共用的，无法挂上单个干员的官方特质。
//
// 加入官方盟约：商店干员在普通、精锐棋子的 bonds 中追加盟约 id；自选干员修改 backups.diy.operators[charId].bonds；
// 再把普通棋子追加到盟约的 members / visibleMembers（原版的图鉴和盟约面板读取这两个列表，组合时不会为官方盟约重新计算）。

/**
 * @typedef {{ id: string, kind: string, normal: Record<string, number>, elite: Record<string, number>,
 *   bonds: string[], item: string, dir: 'front' | 'behind', cond: { bond: string, tier: number } | null }} TraitEffect
 * @typedef {{ charId: string, keepOfficial: boolean, effects: TraitEffect[] }} OperatorTrait
 * @typedef {{ bond: string, members: string[], diyMembers: string[], leave?: string[], diyLeave?: string[] }} BondJoin
 *   members / diyMembers：加入该官方盟约的商店 / 自选干员；leave / diyLeave：从该官方盟约移出的官方成员
 */
import { ruleText, checkRule, splitRules } from './rules/ir.js';
import { lowerTraitRules } from './rules/lower.js';
import { summonKeys, summonName } from './summons.js';


export const TRAIT_LIMITS = Object.freeze({ effects: 8, bonds: 4 });

/** 时机。official：官方特质有此时机（仅限商店干员）；dsl：自定义效果有此时机。 */
export const TRAIT_WHEN = Object.freeze([
  { id: 'gain', label: '获得时', tag: '<获得时>', official: true, dsl: 'gain' },
  { id: 'prepStart', label: '进入休整期时', tag: '<进入休整期时>', official: true },
  { id: 'prepEnd', label: '休整期结束时', tag: '<休整期结束时>', official: true },
  { id: 'sold', label: '售出时', tag: '<售出时>', official: true },
  { id: 'deploy', label: '从手里放上场时', tag: '<部署时>', dsl: 'deploy' },
  { id: 'roundStart', label: '每回合开始时', tag: '<回合开始时>', dsl: 'roundStart' },
  { id: 'merge', label: '玩家每次合成精锐时', tag: '<合成精锐时>', dsl: 'merge' },
  { id: 'levelUp', label: '调度中心升级时', tag: '<调度中心升级时>', dsl: 'levelUp' },
  { id: 'battleResult', label: '每场战斗结束后', tag: '<战斗结束后>', dsl: 'battleResult' },
]);

const INBOARD = 'character_target_inboard';

/** 数值：普通 / 精锐的默认值和范围。 */
const num = (label, normal, elite, max, min = 1) => ({ label, normal, elite, min, max });

/**
 * 效果种类。键为“时机.动作”。
 * official：{ event, effectKey, bbStr(作者的选择) }，克隆一条同类官方特质；dsl：自定义效果的动作。
 * text(值, 名字) 返回描述的各段：字符串原样输出，{ n } 为需要高亮的数字（原版 descRaw 的 <@ba.vup>…</>）。
 * bonds：需要选择盟约（'many' 可多选，'one' 单选）；item：需要选择装备；dir：身前 / 身后；dupOf：商店干员改用这一条官方特质。
 */
export const TRAIT_KINDS = Object.freeze({
  // ---- 获得时（官方）----
  'gain.bond': {
    label: '指定盟约层数增加（不用激活）',
    official: { event: 'SERVER_GAIN', effectKey: 'SERVER_ADD_BOND', bbStr: (e) => ({ bond: e.bonds.join(',') }) },
    nums: { count: num('层数', 2, 4, 99) },
    bonds: 'many',
    text: (v, n) => [n.bondTags, '层数', { n: `+${v.count}` }, '（无需激活盟约）'],
  },
  'gain.ownBonds': {
    label: '自身所属盟约层数增加（不用激活）',
    official: { event: 'SERVER_GAIN', effectKey: 'SERVER_ADD_BOND_CHESS_ALL', bbStr: () => ({}) },
    nums: { count: num('层数', 2, 4, 99) },
    text: (v) => ['自身所属盟约层数', { n: `+${v.count}` }, '（无需激活盟约）'],
  },
  'gain.topBond': {
    label: '层数最多的已激活盟约层数增加',
    official: { event: 'SERVER_GAIN', effectKey: 'SERVER_ADD_BOND_ACTIVATED_MOST_LAYER', bbStr: () => ({}) },
    nums: { count: num('层数', 3, 6, 99) },
    text: (v) => ['当前激活且层数最多的盟约层数', { n: `+${v.count}` }],
  },
  'gain.nextFunds': {
    label: '下个休整期额外获得资金',
    official: { event: 'SERVER_GAIN', effectKey: 'SERVER_ONCE_GOLD', bbStr: () => ({}) },
    nums: { count: num('资金', 1, 2, 20) },
    text: (v) => ['使下个休整期额外获得', { n: v.count }, '资金'],
  },
  'gain.item': {
    label: '获得装备',
    official: { event: 'SERVER_GAIN', effectKey: 'SERVER_GAIN_EQUIP', bbStr: (e) => ({ chess: e.item }) },
    nums: { count: num('件数', 1, 2, 10) },
    item: true,
    text: (v, n) => ['获得', v.count, '件“', n.item, '”'],
  },
  'gain.refresh': {
    label: '获得免费刷新',
    official: { event: 'SERVER_GAIN', effectKey: 'SERVER_GAIN_FREE_REFRESH_COUNT', bbStr: () => ({}) },
    nums: { count: num('次数', 1, 2, 10) },
    text: (v) => ['获得', v.count, '次免费刷新'],
  },
  // ---- 进入休整期时（官方；在整备区中不生效）----
  'prepStart.bond': {
    label: '使已激活的指定盟约层数增加',
    official: { event: 'SERVER_PREP_START', effectKey: 'SERVER_ADD_BOND', bbStr: (e) => ({ bond: e.bonds.join(','), conditionkey: INBOARD }) },
    nums: { count: num('层数', 4, 8, 99) },
    bonds: 'many',
    text: (v, n) => ['使已激活的', n.bondTags, '层数', { n: `+${v.count}` }],
  },
  'prepStart.ownBonds': {
    label: '自身已激活的盟约层数增加',
    official: { event: 'SERVER_PREP_START', effectKey: 'SERVER_ADD_BOND_CHESS_ALL', bbStr: () => ({ conditionkey: INBOARD }) },
    nums: { count: num('层数', 2, 4, 99) },
    text: (v) => ['使自身已激活的盟约层数', { n: `+${v.count}` }],
  },
  'prepStart.neighbor': {
    label: '自身和相邻一格干员的已激活盟约层数增加',
    official: { event: 'SERVER_PREP_START', effectKey: 'SERVER_ADD_BOND_POSITION', bbStr: (e) => ({ dir: e.dir, conditionkey: INBOARD }) },
    nums: { count: num('层数', 3, 6, 99) },
    dir: true,
    text: (v, n) => [`使自身及${n.dir}一格干员的已激活盟约分别各层数`, { n: `+${v.count}` }],
  },
  'prepStart.refresh': {
    label: '获得免费刷新',
    official: { event: 'SERVER_PREP_START', effectKey: 'SERVER_GAIN_FREE_REFRESH_COUNT', bbStr: () => ({ conditionkey: INBOARD }) },
    nums: { count: num('次数', 1, 2, 10) },
    text: (v) => ['获得', v.count, '次免费刷新'],
  },
  // ---- 休整期结束时（官方）----
  'prepEnd.bond': {
    label: '使已激活的指定盟约层数增加',
    official: { event: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND', bbStr: (e) => ({ bond: e.bonds.join(','), conditionkey: INBOARD }) },
    nums: { count: num('层数', 4, 8, 99) },
    bonds: 'many',
    text: (v, n) => ['使已激活的', n.bondTags, '层数', { n: `+${v.count}` }],
  },
  'prepEnd.ownBonds': {
    label: '自身已激活的盟约层数增加',
    official: { event: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND_CHESS_ALL', bbStr: () => ({ conditionkey: INBOARD }) },
    nums: { count: num('层数', 5, 10, 99) },
    text: (v) => ['使自身已激活的盟约层数', { n: `+${v.count}` }],
  },
  'prepEnd.topBond': {
    label: '层数最多的已激活盟约层数增加（在整备区也有效）',
    official: { event: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND_ACTIVATED_MOST_LAYER', bbStr: () => ({}) },
    nums: { count: num('层数', 2, 4, 99) },
    text: (v) => ['当前激活且层数最多的盟约层数', { n: `+${v.count}` }, '，此干员在整备区时也有效'],
  },
  'prepEnd.perGain': {
    label: '本回合每获得一名干员，指定盟约层数增加',
    official: { event: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND_METHOD', bbStr: (e) => ({ add_method: 'round_gain_char', bond: e.bonds.join(','), conditionkey: INBOARD }) },
    nums: { multi: num('每名干员加几层', 1, 2, 20) },
    bonds: 'many',
    text: (v, n) => ['本回合每获得过1名干员，使已激活的', n.bondTags, '层数', { n: `+${v.multi}` }],
  },
  'prepEnd.perSpend': {
    label: '本回合每花一定资金，指定盟约层数增加',
    official: { event: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND_ROUND_COIN_COST', bbStr: (e) => ({ bond: e.bonds.join(','), conditionkey: INBOARD }) },
    nums: { count: num('每花多少资金', 3, 3, 20), layer: num('加几层', 2, 4, 99) },
    bonds: 'many',
    text: (v, n) => ['本回合每花费', { n: v.count }, '资金，使已激活的', n.bondTags, '层数', { n: `+${v.layer}` }],
  },
  'prepEnd.neighbor': {
    label: '自身和相邻一格干员的已激活盟约层数增加',
    official: { event: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND_POSITION', bbStr: (e) => ({ dir: e.dir, conditionkey: INBOARD }) },
    nums: { count: num('层数', 3, 6, 99) },
    dir: true,
    text: (v, n) => [`使自身及${n.dir}一格干员的已激活盟约分别各层数`, { n: `+${v.count}` }],
  },
  'prepEnd.nextFunds': {
    label: '下个休整期额外获得资金（盟约激活时在整备区也有效）',
    official: { event: 'SERVER_PREP_FIN', effectKey: 'SERVER_ONCE_GOLD_WITH_BOND_CONDITION', bbStr: (e) => ({ bond: e.bonds.join(',') }) },
    nums: { count: num('资金', 1, 2, 20) },
    bonds: 'many',
    text: (v, n) => ['使下个休整期额外获得', { n: v.count }, `资金（若已激活${n.bondSlash}此特质在整备区也有效）`],
  },
  // ---- 售出时（官方）----
  'sold.nextFunds': {
    label: '下个休整期额外获得资金',
    official: { event: 'SERVER_CHESS_SOLD', effectKey: 'SERVER_ONCE_GOLD', bbStr: () => ({}) },
    nums: { count: num('资金', 2, 4, 20) },
    text: (v) => ['进入下个休整期额外获得', v.count, '资金'],
  },
  'sold.refresh': {
    label: '获得免费刷新',
    official: { event: 'SERVER_CHESS_SOLD', effectKey: 'SERVER_GAIN_FREE_REFRESH_COUNT', bbStr: () => ({}) },
    nums: { count: num('次数', 1, 2, 10) },
    text: (v) => ['获得', v.count, '次免费刷新'],
  },
  // ---- 自定义效果（DSL，商店和自选干员都可使用）----
  ...Object.fromEntries(
    TRAIT_WHEN.filter((w) => w.dsl).flatMap((w) => [
      [
        `${w.id}.funds`,
        { label: '立即获得资金', dsl: 'funds', nums: { amount: num('资金', 1, 2, 20) }, cond: true, text: (v) => ['获得', { n: v.amount }, '资金'] },
      ],
      [
        `${w.id}.layers`,
        {
          label: '指定盟约层数增加（不用激活）',
          dsl: 'layers',
          nums: { amount: num('层数', 2, 4, 99) },
          bonds: 'many',
          cond: true,
          ...(w.id === 'gain' ? { dupOf: 'gain.bond' } : {}),
          text: (v, n) => [n.bondTags, '层数', { n: `+${v.amount}` }, '（无需激活盟约）'],
        },
      ],
      [
        `${w.id}.gainItem`,
        {
          label: '获得装备',
          dsl: 'gainItem',
          nums: { count: num('件数', 1, 2, 10) },
          item: true,
          cond: true,
          ...(w.id === 'gain' ? { dupOf: 'gain.item' } : {}),
          text: (v, n) => ['获得', v.count, '件“', n.item, '”'],
        },
      ],
    ]),
  ),
});

export const whenOf = (kind) => TRAIT_WHEN.find((w) => w.id === String(kind).split('.')[0]);

/**
 * 一名干员可用的效果种类，按时机分组。
 * @param {{ diy: boolean }} who 自选干员只能用自定义效果
 */
export function kindsFor({ diy }) {
  return TRAIT_WHEN.map((w) => ({
    when: w,
    kinds: Object.entries(TRAIT_KINDS)
      .filter(([k, d]) => k.startsWith(`${w.id}.`) && (d.official ? !diy : !(d.dupOf && !diy)))
      .map(([k, d]) => ({ kind: k, label: d.label, official: !!d.official })),
  })).filter((g) => g.kinds.length);
}

const ID_RE = /^[a-z0-9]{1,8}$/;

/** 一个新效果（默认值参照官方同类特质）。 */
export function newTraitEffect(kind, existing = [], defaults = {}) {
  const d = TRAIT_KINDS[kind];
  if (!d) throw new Error(`不认识的效果种类：${kind}`);
  let n = existing.length + 1;
  const taken = new Set(existing.map((e) => e.id));
  while (taken.has(`e${n}`)) n++;
  return normalizeEffect({
    id: `e${n}`,
    kind,
    normal: Object.fromEntries(Object.entries(d.nums).map(([k, v]) => [k, v.normal])),
    elite: Object.fromEntries(Object.entries(d.nums).map(([k, v]) => [k, v.elite])),
    bonds: d.bonds && defaults.bond ? [defaults.bond] : [],
    item: d.item ? defaults.item ?? '' : '',
    dir: 'behind',
    cond: null,
  });
}

function normalizeEffect(e) {
  const d = TRAIT_KINDS[e.kind];
  const vals = (src, which) =>
    Object.fromEntries(
      Object.entries(d.nums).map(([k, spec]) => {
        const v = Number(src?.[k]);
        return [k, Number.isFinite(v) ? Math.trunc(v) : spec[which]];
      }),
    );
  const cond = d.cond && e.cond && typeof e.cond.bond === 'string' && e.cond.bond ? { bond: e.cond.bond, tier: Math.max(1, Math.trunc(Number(e.cond.tier) || 1)) } : null;
  return {
    id: ID_RE.test(String(e.id)) ? String(e.id) : 'e1',
    kind: e.kind,
    normal: vals(e.normal, 'normal'),
    elite: vals(e.elite, 'elite'),
    bonds: d.bonds ? [...new Set((Array.isArray(e.bonds) ? e.bonds : []).map(String))].slice(0, d.bonds === 'one' ? 1 : TRAIT_LIMITS.bonds) : [],
    item: d.item ? String(e.item ?? '') : '',
    dir: e.dir === 'front' ? 'front' : 'behind',
    cond,
  };
}

/** 把界面传入的干员特质整理为规整的形式（去掉无法识别的效果种类），不做业务校验。 */
export function normalizeTrait(t) {
  const seen = new Set();
  const effects = [];
  for (const e of Array.isArray(t.effects) ? t.effects : []) {
    if (!e || !TRAIT_KINDS[e.kind]) continue;
    const ne = normalizeEffect(e);
    if (seen.has(ne.id)) continue;
    seen.add(ne.id);
    effects.push(ne);
  }
  return {
    charId: String(t.charId),
    keepOfficial: t.keepOfficial !== false,
    effects,
    // 积木写的特质（rules/ir.js）。存在时导出只使用它
    ...(Array.isArray(t.rules) || Array.isArray(t.loose) ? splitRules(t.rules, t.loose) : {}),
  };
}

/**
 * 一名干员的特质需要导出的各部分。积木写的效果先选择导出方式（rules/lower.js）：沿用官方特质、原版特质 DSL，其余交给通用解释器。
 * @returns {{ effects: TraitEffect[], battle: any[], prep: any[], problems: string[], generic: any[] }}
 *   effects：按旧写法导出的部分；generic：交给通用解释器的规则（用于说明文字）
 */
export function traitParts(t, op) {
  if (!t.rules) return { effects: t.effects, battle: [], prep: [], problems: [], generic: [] };
  const low = lowerTraitRules(t.rules, { char: t.charId, shop: !op.diy });
  const effects = [...low.official, ...low.dsl].map((e) => normalizeEffect(e));
  const done = new Set(effects.map((e) => e.id));
  return { effects, battle: low.battle, prep: low.prep, problems: low.problems, generic: t.rules.filter((r) => !done.has(r.id) && !r.official) };
}
const traitCount = (t) => (t.rules ?? t.effects).length;

export function normalizeJoin(j) {
  const uniq = (list) => [...new Set((Array.isArray(list) ? list : []).map(String))];
  const out = { bond: String(j.bond), members: uniq(j.members), diyMembers: uniq(j.diyMembers) };
  const leave = uniq(j.leave).filter((c) => !out.members.includes(c));
  const diyLeave = uniq(j.diyLeave).filter((c) => !out.diyMembers.includes(c));
  if (leave.length) out.leave = leave;
  if (diyLeave.length) out.diyLeave = diyLeave;
  return out;
}
/** 该记录没有任何改动（没有加入，也没有移出）。 */
export const joinEmpty = (j) => !j.members.length && !j.diyMembers.length && !(j.leave ?? []).length && !(j.diyLeave ?? []).length;

// ---- 描述 ----

/**
 * 效果的描述：游戏中显示的文字（desc）和带高亮的原文（descRaw）。
 * @param {TraitEffect} e
 * @param {'normal' | 'elite'} which
 * @param {{ bondName: (id: string) => string, itemName: (id: string) => string }} names
 */
export function traitEffectText(e, which, names) {
  const d = TRAIT_KINDS[e.kind];
  const w = whenOf(e.kind);
  const bondNames = e.bonds.map((b) => names.bondName(b));
  const n = {
    bondTags: bondNames.map((x) => `【${x}】`).join('') || '【？】',
    bondSlash: bondNames.map((x) => `【${x}】`).join('/') || '【？】',
    item: e.item ? names.itemName(e.item) : '？',
    dir: e.dir === 'front' ? '身前' : '身后',
  };
  const parts = d.text(e[which], n);
  let desc = w.tag;
  let raw = w.tag;
  for (const p of parts) {
    if (p && typeof p === 'object') {
      desc += String(p.n);
      raw += `<@ba.vup>${p.n}</>`;
    } else {
      desc += String(p);
      raw += String(p);
    }
  }
  if (d.dsl && e.cond) {
    const extra = `（需要【${names.bondName(e.cond.bond)}】${e.cond.tier > 1 ? `达到第${e.cond.tier}档` : '已激活'}）`;
    desc += extra;
    raw += extra;
  }
  return { desc, raw };
}

// ---- 记录 id ----

/** 32 位 FNV-1a，8 位十六进制。原版的记录 id 最长 64 个字符，干员 id 过长，因此使用其摘要。 */
function shortHash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * 一枚棋子的官方特质中，由另一条特质触发的部分（bbStr.garrison_trigger_buff_garrison_key 指向的条目，
 * 例如“使周围八格的【阿戈尔】干员回复5点技力”由“自身被击倒时…”触发）。触发它的那一行已写出完整的效果，
 * 读成积木时跳过这一行，以免重复。
 * @param {string[]} ids 棋子的 garrisonIds
 * @param {Record<string, any>} garrisons 特质表
 * @returns {Set<string>}
 */
export function triggeredParts(ids, garrisons) {
  const out = new Set();
  for (const id of ids) {
    const part = garrisons[id]?.bbStr?.garrison_trigger_buff_garrison_key;
    if (part && part !== id && ids.includes(part)) out.add(part);
  }
  return out;
}

/** 说明中写当前数值（{showtag_value_1}）的“每次触发后升级”特质。 */
const UPGRADE_KEYS = new Set(['SERVER_ADD_BOND_UPGRADE_LAYER', 'SERVER_GAIN_FREE_REFRESH_UPGRADE_COUNT']);

/**
 * 官方特质的说明文字。“每次触发后升级”的特质在游戏中显示当前的数值（{showtag_value_1}），
 * 编辑器中换成初始的数值（bb.count），以便阅读和读成积木。其他写 {showtag_value_1} 的特质（本回合的计数）不换。
 * @param {any} g 特质表中的记录
 * @returns {string}
 */
export function officialTraitText(g) {
  const desc = String(g?.desc ?? '');
  const n = g?.bb?.count;
  return UPGRADE_KEYS.has(g?.effectKey) && Number.isFinite(n) ? desc.replaceAll('{showtag_value_1}', String(n)) : desc;
}

/** 插件中该特质的记录 id（普通 _a，精锐 _b，与官方 garrison_N_a / _b 一致）。 */
export function traitGarrisonId(pluginId, charId, effectId, which) {
  return `garrison_x_${String(pluginId).replace(/-/g, '_')}_${shortHash(charId)}_${effectId}_${which === 'elite' ? 'b' : 'a'}`;
}

/** 克隆的官方特质：同时机、同 effectKey，且其 bb / bbStr 字段都包含在要写入的字段中（深合并不会留下多余字段）。 */
export function officialSample(kind, garrisons, wanted) {
  const d = TRAIT_KINDS[kind];
  if (!d?.official) return null;
  const bbKeys = new Set(Object.keys(d.nums));
  const strKeys = new Set(Object.keys(wanted));
  let best = null;
  for (const g of Object.values(garrisons)) {
    if (!g || g.operatorTrait || g.eventType !== d.official.event || g.effectKey !== d.official.effectKey) continue;
    if (!Object.keys(g.bb ?? {}).every((k) => bbKeys.has(k)) || !Object.keys(g.bbStr ?? {}).every((k) => strKeys.has(k))) continue;
    if (!best || (String(g.garrisonId).endsWith('_a') && !String(best.garrisonId).endsWith('_a'))) best = g;
  }
  return best?.garrisonId ?? null;
}

/**
 * 该版本没有可参照的官方特质时，从其他版本借用一条（整条照抄，作为插件中的新记录）。
 * 原版按 eventType + effectKey 执行特质，与版本无关。
 * @param {{ label: string, garrisons: Record<string, any> }[]} others 其他版本的特质表，按优先顺序
 * @returns {{ label: string, record: any } | null}
 */
export function borrowedSample(kind, others, wanted) {
  for (const o of others ?? []) {
    const id = officialSample(kind, o.garrisons, wanted);
    if (id) return { label: o.label, record: o.garrisons[id] };
  }
  return null;
}

// ---- 检查 ----

/**
 * @typedef {{ chess: Record<string, any>, diy: Record<string, any>, units: Record<string, any>, items: Record<string, any>,
 *   bonds: Record<string, any>, garrisons: Record<string, any>, newBonds: Map<string, string>,
 *   otherGarrisons?: { label: string, garrisons: Record<string, any> }[], versionLabel?: string | null }} TraitCtx
 *   newBonds：工程中新盟约的记录 id → 名字；otherGarrisons：其他版本的特质表（该版本没有的官方特质从中借用）；
 *   versionLabel：该工程所属的版本（用于提示）
 */

/** 该干员在这份数据中的身份：商店干员（普通、精锐棋子）或自选干员。 */
export function operatorOf(charId, ctx) {
  const pieces = Object.values(ctx.chess).filter((r) => !r.isDiy && r.charId === charId);
  if (pieces.length) {
    const normal = pieces.find((r) => !r.isGolden) ?? pieces[0];
    return { charId, diy: false, name: normal.name ?? charId, tier: normal.tier, pieces, bonds: normal.bonds ?? [] };
  }
  const d = ctx.diy[charId];
  if (d) return { charId, diy: true, name: d.name ?? charId, tier: null, pieces: [], bonds: d.bonds ?? [], hasUnit: !!ctx.units[charId] };
  return null;
}

const bondExists = (id, ctx) => !!ctx.bonds[id] || ctx.newBonds.has(id);

/**
 * 检查一名干员的特质。problems 会阻止导出，warnings 只是提醒。
 * @param {OperatorTrait} t
 * @param {TraitCtx} ctx
 */
export function checkTrait(t, ctx) {
  const problems = [];
  const warnings = [];
  const at = (section, message) => ({ charId: t.charId, section, message });
  const op = operatorOf(t.charId, ctx);
  if (!op) {
    problems.push(at('effects', `这个游戏版本中没有干员“${t.charId}”。请删除这名干员的特质。`));
    return { problems, warnings };
  }
  if (op.diy && !op.hasUnit) problems.push(at('effects', `自选干员“${op.name}”没有完整资料，原版不允许为它添加特质。`));
  if (traitCount(t) > TRAIT_LIMITS.effects) problems.push(at('effects', `一名干员最多 ${TRAIT_LIMITS.effects} 个特质效果。`));
  const parts = traitParts(t, op);
  if (t.rules) {
    const names = { bond: (id) => ctx.bonds[id]?.name ?? ctx.newBonds?.get(id) ?? id, item: (id) => ctx.items[id]?.name ?? id, token: summonName(ctx.summons), thisBond: '本盟约' };
    for (const r of t.rules) {
      const c = checkRule(r, { attach: 'trait', items: ctx.items, tokens: summonKeys(ctx.summons), bonds: (id) => bondExists(id, ctx), diy: op.diy });
      const head = `“${ruleText(r, names)}”`;
      problems.push(...c.problems.map((m) => at('effects', `${head}：${m}`)));
      warnings.push(...c.warnings.map((m) => at('effects', `${head}：${m}`)));
    }
    problems.push(...parts.problems.map((m) => at('effects', m)));
  }
  for (const e of parts.effects) {
    const d = TRAIT_KINDS[e.kind];
    const w = whenOf(e.kind);
    const label = `“${w.label}·${d.label}”`;
    if (d.official && op.diy) {
      problems.push(at('effects', `${label}基于官方特质制作，只能用于商店干员。自选干员请改用自定义效果。`));
      continue;
    }
    if (d.official) {
      const wanted = d.official.bbStr(e);
      if (!officialSample(e.kind, ctx.garrisons, wanted)) {
        const borrowed = borrowedSample(e.kind, ctx.otherGarrisons, wanted);
        const here = ctx.versionLabel ? `工程使用的“${ctx.versionLabel}”` : '这个游戏版本';
        if (borrowed) warnings.push(at('effects', `${here}的官方数据中没有${label}这种特质，因此借用“${borrowed.label}”的同类官方特质。插件会包含这条特质的数据，在这一期同样生效。`));
        else problems.push(at('effects', `${here}的官方数据中没有${label}这种特质，其他期也没有可借用的，无法使用。`));
      }
    }
    for (const [k, spec] of Object.entries(d.nums)) {
      for (const which of ['normal', 'elite']) {
        const v = e[which][k];
        if (!Number.isInteger(v) || v < spec.min || v > spec.max) {
          problems.push(at('effects', `${label}的${spec.label}（${which === 'elite' ? '精锐' : '普通'}）必须是 ${spec.min} 到 ${spec.max} 的整数。`));
        }
      }
    }
    if (d.bonds) {
      if (!e.bonds.length) problems.push(at('effects', `${label}尚未选择盟约。`));
      const gone = e.bonds.filter((b) => !bondExists(b, ctx));
      if (gone.length) problems.push(at('effects', `${label}所选的盟约已不存在：${gone.join('、')}。`));
    }
    if (d.item && !ctx.items[e.item]) problems.push(at('effects', `${label}尚未选择装备，或者这个游戏版本中没有这件装备。`));
    if (e.cond && !bondExists(e.cond.bond, ctx)) problems.push(at('effects', `${label}的条件盟约已不存在：${e.cond.bond}。`));
  }
  if (!traitCount(t) && t.keepOfficial) warnings.push(at('effects', `“${op.name}”还没有特质效果，导出时将跳过。`));
  if (!t.keepOfficial && !op.diy && !traitCount(t)) warnings.push(at('effects', `“${op.name}”的官方特质会被去掉，且没有新的特质效果。`));
  return { problems, warnings };
}

/**
 * 检查“加入官方盟约”。
 * @param {BondJoin} j
 * @param {TraitCtx} ctx
 */
export function checkJoin(j, ctx) {
  const problems = [];
  const warnings = [];
  const at = (message) => ({ bond: j.bond, section: 'join', message });
  const b = ctx.bonds[j.bond];
  if (!b) {
    problems.push(at(`这个游戏版本没有盟约“${j.bond}”。请删掉加进去的干员。`));
    return { problems, warnings };
  }
  for (const c of j.members) {
    const op = operatorOf(c, ctx);
    if (!op || op.diy) problems.push(at(`这个游戏版本的商店中没有干员“${c}”。`));
    else if (op.pieces.every((r) => (r.bonds ?? []).includes(j.bond))) warnings.push(at(`“${op.name}”本来就是【${b.name}】成员。`));
  }
  for (const c of j.diyMembers) {
    const d = ctx.diy[c];
    if (!d) problems.push(at(`这个游戏版本的自选中没有干员“${c}”。`));
    else if ((d.bonds ?? []).includes(j.bond)) warnings.push(at(`自选干员“${d.name ?? c}”本来就是【${b.name}】成员。`));
  }
  for (const c of j.leave ?? []) {
    const op = operatorOf(c, ctx);
    if (!op || op.diy || !op.pieces.some((r) => (r.bonds ?? []).includes(j.bond))) warnings.push(at(`“${op?.name ?? c}”本来就不是【${b.name}】成员，不用移出。`));
  }
  for (const c of j.diyLeave ?? []) {
    const d = ctx.diy[c];
    if (!d || !(d.bonds ?? []).includes(j.bond)) warnings.push(at(`自选干员“${d?.name ?? c}”本来就不是【${b.name}】成员，不用移出。`));
  }
  return { problems, warnings };
}

// ---- 导出 ----

/**
 * 工程中的干员特质和加入官方盟约 → 插件的各部分。
 * @param {{ pluginId: string, traits?: OperatorTrait[], joins?: BondJoin[], bonds?: any[] }} project
 * @param {TraitCtx} ctx
 * @param {{ op: 1, charId: string, trait: { desc: string, dsl: any } }[]} bondTraits buildBonds 给成员添加的特性（同一名干员合成一条记录）
 */
export function buildTraits(project, ctx, bondTraits = []) {
  const entries = [];
  const ops = [];
  const problems = [];
  const warnings = [];
  const names = { bondName: (id) => ctx.bonds[id]?.name ?? ctx.newBonds.get(id) ?? id, itemName: (id) => ctx.items[id]?.name ?? id };

  // 加入官方盟约
  for (const j of project.joins ?? []) {
    if (joinEmpty(j)) continue;
    const check = checkJoin(j, ctx);
    problems.push(...check.problems);
    warnings.push(...check.warnings);
    if (check.problems.length) continue;
    const newNormals = [];
    for (const c of j.members) {
      for (const r of operatorOf(c, ctx).pieces) {
        if ((r.bonds ?? []).includes(j.bond)) continue;
        ops.push({ op: 'append', file: 'chess', id: r.chessId, path: ['bonds'], value: [j.bond] });
        if (!r.isGolden) newNormals.push(r);
      }
    }
    for (const c of j.diyMembers) {
      if ((ctx.diy[c].bonds ?? []).includes(j.bond)) continue;
      ops.push({ op: 'append', file: 'backups', path: ['diy', 'operators', c, 'bonds'], value: [j.bond] });
    }
    const b = ctx.bonds[j.bond];
    const members = newNormals.map((r) => r.chessId).filter((id) => !(b.members ?? []).includes(id));
    const visible = newNormals.filter((r) => r.visible).map((r) => r.chessId).filter((id) => !(b.visibleMembers ?? []).includes(id));
    if (members.length && Array.isArray(b.members)) ops.push({ op: 'append', file: 'bonds', id: j.bond, path: ['members'], value: members });
    if (visible.length && Array.isArray(b.visibleMembers)) ops.push({ op: 'append', file: 'bonds', id: j.bond, path: ['visibleMembers'], value: visible });
    // 移出官方成员：棋子（普通和精锐）去掉该盟约，盟约的成员名单去掉该棋子
    for (const c of j.leave ?? []) {
      for (const r of operatorOf(c, ctx)?.pieces ?? []) {
        if (!(r.bonds ?? []).includes(j.bond)) continue;
        ops.push({ op: 'remove', file: 'chess', id: r.chessId, path: ['bonds'], match: j.bond });
        for (const field of ['members', 'visibleMembers']) {
          if (Array.isArray(b[field]) && b[field].includes(r.chessId)) ops.push({ op: 'remove', file: 'bonds', id: j.bond, path: [field], match: r.chessId });
        }
      }
    }
    for (const c of j.diyLeave ?? []) {
      if ((ctx.diy[c]?.bonds ?? []).includes(j.bond)) ops.push({ op: 'remove', file: 'backups', path: ['diy', 'operators', c, 'bonds'], match: j.bond });
    }
  }

  // 干员特质
  /** @type {Map<string, { normal: { talents: any[], on: any[], lines: string[] }, elite: { talents: any[], on: any[], lines: string[] } }>} */
  const dsl = new Map();
  const formsOf = (charId) => {
    if (!dsl.has(charId)) dsl.set(charId, { normal: { talents: [], on: [], lines: [] }, elite: { talents: [], on: [], lines: [] } });
    return dsl.get(charId);
  };
  for (const r of bondTraits) {
    const f = formsOf(r.charId);
    for (const which of ['normal', 'elite']) {
      f[which].talents.push(...r.trait.dsl.talents);
      f[which].lines.push(r.trait.desc);
    }
  }
  /** 通用解释器的规则（战斗 / 备战） */
  const battle = [];
  const prep = [];
  for (const t of project.traits ?? []) {
    const check = checkTrait(t, ctx);
    problems.push(...check.problems);
    warnings.push(...check.warnings);
    if (check.problems.length) continue;
    const op = operatorOf(t.charId, ctx);
    if (!traitCount(t) && t.keepOfficial) continue;
    const added = { normal: [], elite: [] };
    const parts = traitParts(t, op);
    battle.push(...parts.battle);
    prep.push(...parts.prep);
    for (const e of parts.effects) {
      const d = TRAIT_KINDS[e.kind];
      for (const which of ['normal', 'elite']) {
        const text = traitEffectText(e, which, names);
        if (d.official) {
          const id = traitGarrisonId(project.pluginId, t.charId, e.id, which);
          const bbStr = d.official.bbStr(e);
          const owners = op.pieces.filter((r) => !!r.isGolden === (which === 'elite')).map((r) => r.chessId);
          const set = { desc: text.desc, descRaw: text.raw, bb: { ...e[which] }, bbStr, owners };
          const base = officialSample(e.kind, ctx.garrisons, bbStr);
          if (base) entries.push({ file: 'garrisons', id, base, set });
          else {
            // 从其他版本借用的特质：整条照抄（数值、盟约、描述替换为工程中的设置）
            const { record } = /** @type {{ record: any }} */ (borrowedSample(e.kind, ctx.otherGarrisons, bbStr));
            entries.push({ file: 'garrisons', id, value: { ...structuredClone(record), ...set, garrisonId: id } });
          }
          added[which].push(id);
        } else {
          const v = e[which];
          const w = whenOf(e.kind);
          let actions;
          if (d.dsl === 'funds') actions = [{ funds: { amount: v.amount } }];
          else if (d.dsl === 'layers') actions = e.bonds.map((bond) => ({ layers: { bond, amount: v.amount } }));
          else actions = [{ gainItem: { item: e.item, count: v.count } }];
          const rule = { when: w.dsl, ...(e.cond ? { if: { bondActive: { id: e.cond.bond, tier: e.cond.tier } } } : {}), do: actions };
          const f = formsOf(t.charId)[which];
          f.on.push(rule);
          f.lines.push(text.desc);
        }
      }
    }
    // 交给通用解释器的部分：说明写在干员的特质 DSL 中（只有文字），排在后面
    if (parts.generic.length) {
      const rn = { bond: names.bondName, item: names.itemName, token: summonName(ctx.summons), thisBond: '本盟约' };
      for (const which of ['normal', 'elite']) formsOf(t.charId)[which].lines.push(...parts.generic.map((r) => ruleText(r, rn)));
    }
    if (op.diy) continue;
    for (const r of op.pieces) {
      const ids = r.isGolden ? added.elite : added.normal;
      if (t.keepOfficial) {
        if (ids.length) ops.push({ op: 'append', file: 'chess', id: r.chessId, path: ['garrisonIds'], value: ids });
      } else {
        ops.push({ op: 'set', file: 'chess', id: r.chessId, path: ['garrisonIds'], value: ids });
      }
    }
  }
  const operators = [];
  for (const [charId, f] of dsl) {
    const same = JSON.stringify(f.normal) === JSON.stringify(f.elite);
    const trait = (x) => ({
      desc: x.lines.join('\n'),
      dsl: { dsl: 1, talents: x.talents, ...(x.on.length ? { meta: { on: x.on } } : {}) },
    });
    if (same) operators.push({ op: 1, charId, trait: trait(f.normal) });
    else operators.push({ op: 1, charId, forms: { normal: { trait: trait(f.normal) }, elite: { trait: trait(f.elite) } } });
  }
  return { entries, ops, operators, problems, warnings, battle, prep };
}

// ---- 在工程中修改（返回新的工程对象）----

export function setTrait(project, charId, patch) {
  const list = project.traits ?? [];
  const i = list.findIndex((t) => t.charId === charId);
  const next = normalizeTrait({ ...(i >= 0 ? list[i] : { charId, keepOfficial: true, effects: [] }), ...patch, charId });
  const traits = i >= 0 ? list.map((t, j) => (j === i ? next : t)) : [...list, next];
  return { ...project, traits, updatedAt: new Date().toISOString() };
}
export function removeTrait(project, charId) {
  return { ...project, traits: (project.traits ?? []).filter((t) => t.charId !== charId), updatedAt: new Date().toISOString() };
}
export function setJoin(project, bond, patch) {
  const list = project.joins ?? [];
  const i = list.findIndex((j) => j.bond === bond);
  const next = normalizeJoin({ ...(i >= 0 ? list[i] : { bond, members: [], diyMembers: [] }), ...patch, bond });
  const empty = joinEmpty(next);
  const joins = empty ? list.filter((j) => j.bond !== bond) : i >= 0 ? list.map((j, k) => (k === i ? next : j)) : [...list, next];
  return { ...project, joins, updatedAt: new Date().toISOString() };
}
