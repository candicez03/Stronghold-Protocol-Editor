// 新盟约：工程中的形式 → 原版插件的各部分（浏览器和服务器共用，不读取文件）。
//
// 原版的做法（docs/PLUGINS.md“Other records”、PLUGIN-DSL.md，与原版 Studio 的盟约模板一致）：
//   - 盟约记录：records 文件里 { file: 'bonds', id: 'bond_x_<命名空间>_<名字>', value: { name, desc, thresholds, countMode, isCore } }
//   - 成员：在商店干员的棋子记录（普通和精英）的 bonds 中追加该 id；自选干员修改 backups.diy.operators[charId].bonds
//   - 战斗效果：给成员添加“特性”，DSL 天赋带 bondActive 条件（盟约达到指定档位才生效），保留官方技能和特性
//   - 备战效果：一份 dsl 文件的 meta.on，funds / layers / gainItem，同样带 bondActive 条件
//   - 图标：assets.bonds[盟约 id]，借用一个官方盟约的图标（ref）或上传的 PNG
//   - 召唤物出场、寒风、“成员每消耗1发弹药”：原版的数据和 DSL 无法实现，生成一段沙箱脚本（script.js）
//
// 官方盟约（例如拉特兰）也可以添加同样的效果（BondAddon）：效果挂在官方盟约的档位上，
// 也可以整档去掉官方的效果（原版用 `*_bond_char_cnt` 判断高档位，设为 64 即无法达到），说明文字随之修改。

import { summonRecordId, ATTACK_STYLES } from './summons.js';
import { stripRich, replaceLiteral, literalMentions } from './desc.js';
import { isShopRecord } from './roster.js';
import { ruleText, checkRule, flatten, sideOf, splitRules, newRuleId, RULE_LIMITS } from './rules/ir.js';
import { bondEffectToRule } from './rules/presets.js';
import { lowerBondRules } from './rules/lower.js';
import { PLACES, PLACE_HINTS } from './rules/vocab.js';

/**
 * @typedef {{ id: string, tier: number, kind: string, stat?: string, value?: number, item?: string, round?: number,
 *   summon?: string, count?: number, place?: 'near' | 'left', atkPerLayer?: number, aspdPerLayer?: number,
 *   ammo?: number, sp?: number, cap?: number, interval?: number, duration?: number, base?: number, perLayer?: number }} BondEffect
 * @typedef {{ bond: string, effects: BondEffect[], dropTiers: number[], autoDesc: boolean, desc: string }} BondAddon
 */
/**
 * @typedef {{ key: string, name: string, desc: string, autoDesc: boolean, thresholds: number[], countMode: string, isCore: boolean,
 *   members: string[], diyMembers: string[], effects: BondEffect[], icon: { ref?: string, png?: string } | null, intent: string }} NewBond
 */

export const COUNT_MODES = Object.freeze([
  { id: 'BOARD', label: '在场的不同干员', phrase: (n, name) => `在场${n}名不同【${name}】干员` },
  { id: 'BOARD_AND_DECK', label: '在场和备战席的不同干员', phrase: (n, name) => `在场和备战席${n}名不同【${name}】干员` },
  { id: 'BOARD_ALL_CHESS', label: '在场的所有棋子（精英、重复的也算）', phrase: (n, name) => `在场${n}个【${name}】棋子` },
]);

/** 成员的战斗属性（DSL buff 的 mods，名字为原版战斗引擎识别的名字）。pct：数值为比例，界面上按百分比显示。 */
export const BOND_STATS = Object.freeze({
  atkPct: { label: '攻击力', pct: true, max: 5 },
  defPct: { label: '防御力', pct: true, max: 5 },
  hpPct: { label: '生命上限', pct: true, max: 5 },
  resFlat: { label: '法术抗性', pct: false, max: 100 },
  aspd: { label: '攻击速度', pct: false, max: 200 },
});

/** 效果种类。battle：战斗中对成员生效；prep：备战阶段生效；script：需要用原版的沙箱脚本实现（见 script.js）。 */
export const EFFECT_KINDS = Object.freeze({
  stat: { label: '成员属性提升', side: 'battle' },
  summon: { label: '战斗开始时出现召唤物', side: 'script' },
  coldWind: { label: '寒风：每隔几秒让全场敌人寒冷', side: 'script' },
  ammoGain: { label: '成员开启弹药型技能时，获得的弹药量提升（可随层数）', side: 'script' },
  ammoSummon: { label: '成员技能期间每消耗1发弹药：给召唤物填充弹药、回复技力', side: 'script' },
  ammoAtk: { label: '成员技能期间每消耗1发弹药：其他成员攻击力提升', side: 'script' },
  funds: { label: '每回合开始获得资金', side: 'prep' },
  income: { label: '每回合收入增加', side: 'prep' },
  layers: { label: '每回合开始本盟约层数增加', side: 'prep' },
  item: { label: '某个回合开始时获得装备', side: 'prep' },
});

/** 召唤物出现的位置。 */
export const SUMMON_PLACES = Object.freeze({
  near: { label: PLACES.near, text: '' },
  left: { label: PLACES.left, hint: PLACE_HINTS.left, text: '（地图最左侧）' },
});

/** 每名玩家的自选位数量（原版 docs/DATA.md §18：自选编队有 4 个位置）。 */
export const DIY_SLOTS = 4;

export const BOND_LIMITS = Object.freeze({ thresholds: 16, thresholdMax: 100, members: 64, nameMax: 24, descMax: 2000, iconBytes: 512 * 1024, iconSide: 2048 });

/**
 * 势力的中文名。数据中只有 id（商店干员的 nationId、自选干员的 powers），名字由编辑器自带；
 * 无法识别的 id 在界面上显示为成员名字。
 */
export const FACTIONS = Object.freeze({
  laterano: '拉特兰', rhodes: '罗德岛', lungmen: '龙门', yan: '炎', victoria: '维多利亚', columbia: '哥伦比亚', ursus: '乌萨斯',
  siracusa: '叙拉古', sargon: '萨尔贡', kazimierz: '卡西米尔', kjerag: '谢拉格', egir: '阿戈尔', iberia: '伊比利亚',
  leithanien: '莱塔尼亚', higashi: '东国', minos: '米诺斯', sami: '萨米', bolivar: '玻利瓦尔', rim: '雷姆必拓', babel: '巴别塔',
  lgd: '近卫局', elite: '精英干员', penguin: '企鹅物流', glasgow: '格拉斯哥帮', rhine: '莱茵生命', karlan: '喀兰贸易',
  student: '乌萨斯学生自治团', lee: '鲤氏侦探事务所', siesta: '汐斯塔', sui: '岁', tara: '塔拉',
});

/**
 * 检查上传的盟约图标：原版只接受 8 位 RGB / RGBA 的 PNG，边长不超过 2048。
 * @param {Uint8Array} bytes
 * @returns {string | null} 不合格的原因
 */
export function pngProblem(bytes) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 33 || sig.some((b, i) => bytes[i] !== b)) return '不是 PNG 图片。';
  if (bytes.length > BOND_LIMITS.iconBytes) return '图片超过 512 KB。';
  const u32 = (o) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  const w = u32(16);
  const h = u32(20);
  if (!w || !h || w > BOND_LIMITS.iconSide || h > BOND_LIMITS.iconSide) return `图片边长必须在 1 到 ${BOND_LIMITS.iconSide} 像素之间。`;
  if (bytes[24] !== 8 || ![2, 6].includes(bytes[25])) return '只支持 8 位 RGB / RGBA 的 PNG。';
  return null;
}

const KEY_RE = /^[a-z0-9]{1,12}$/;

/** 插件中该新盟约的记录 id。 */
export function bondRecordId(pluginId, key) {
  return `bond_x_${String(pluginId).replace(/-/g, '_')}_${key}`;
}

/**
 * 一个新的空盟约。
 * @param {NewBond[]} existing 工程中已有的新盟约（用于生成不重复的 key）
 * @param {Partial<NewBond>} [init]
 * @returns {NewBond}
 */
export function newBond(existing, init = {}) {
  let n = existing.length + 1;
  const taken = new Set(existing.map((b) => b.key));
  while (taken.has(`b${n}`)) n++;
  return normalizeBond({
    key: `b${n}`,
    name: '新盟约',
    desc: '',
    autoDesc: true,
    thresholds: [3, 6],
    countMode: 'BOARD',
    isCore: false,
    members: [],
    diyMembers: [],
    effects: [],
    icon: null,
    ...init,
  });
}

/** 把界面传入的盟约整理为规整的形式（去重、排序、截断），不做业务校验。 */
export function normalizeBond(b) {
  const uniq = (list) => [...new Set((Array.isArray(list) ? list : []).map(String))];
  const thresholds = [...new Set((Array.isArray(b.thresholds) ? b.thresholds : []).map(Number).filter((n) => Number.isInteger(n)))].sort((x, y) => x - y);
  return {
    key: KEY_RE.test(String(b.key)) ? String(b.key) : 'b1',
    name: String(b.name ?? '').slice(0, BOND_LIMITS.nameMax),
    desc: String(b.desc ?? '').slice(0, BOND_LIMITS.descMax),
    autoDesc: b.autoDesc !== false,
    thresholds,
    countMode: COUNT_MODES.some((m) => m.id === b.countMode) ? b.countMode : 'BOARD',
    isCore: !!b.isCore,
    members: uniq(b.members),
    diyMembers: uniq(b.diyMembers),
    effects: (Array.isArray(b.effects) ? b.effects : []).filter((e) => e && EFFECT_KINDS[e.kind]).map((e, i) => normalizeEffect(e, i)),
    // 积木写的效果（rules/ir.js）。存在时导出只使用它，effects 为旧写法
    ...(Array.isArray(b.rules) || Array.isArray(b.loose) ? splitRules(b.rules, b.loose) : {}),
    icon: b.icon && (typeof b.icon.ref === 'string' || typeof b.icon.png === 'string') ? (b.icon.ref ? { ref: b.icon.ref } : { png: b.icon.png }) : null,
    // 作者用自己的话写的效果（供 AI 翻译，不写入插件）
    intent: String(b.intent ?? '').slice(0, 4000),
  };
}

function normalizeEffect(e, i) {
  const out = { id: String(e.id || `e${i + 1}`), tier: Math.max(1, Math.trunc(Number(e.tier) || 1)), kind: e.kind };
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  if (e.kind === 'summon') {
    out.summon = String(e.summon ?? '');
    out.count = Math.trunc(num(e.count, 1));
    out.place = SUMMON_PLACES[e.place] ? e.place : 'near';
    out.atkPerLayer = num(e.atkPerLayer, 0);
    out.aspdPerLayer = num(e.aspdPerLayer, 0);
    return out;
  }
  if (e.kind === 'ammoSummon') {
    out.summon = String(e.summon ?? '');
    out.ammo = Math.trunc(num(e.ammo, 5));
    out.sp = num(e.sp, 0);
    return out;
  }
  if (e.kind === 'ammoGain') {
    out.base = num(e.base, 0.05);
    out.perLayer = num(e.perLayer, 0);
    return out;
  }
  if (e.kind === 'ammoAtk') {
    out.value = num(e.value, 0.03);
    out.cap = num(e.cap, 0);
    return out;
  }
  if (e.kind === 'coldWind') {
    out.interval = num(e.interval, 10);
    out.duration = num(e.duration, 3);
    return out;
  }
  if (e.kind === 'stat') out.stat = BOND_STATS[e.stat] ? e.stat : 'atkPct';
  if (e.kind !== 'item') out.value = num(e.value, 0);
  if (e.kind === 'item') {
    out.item = String(e.item ?? '');
    out.round = Math.max(1, Math.trunc(Number(e.round) || 1));
  }
  return out;
}

/** 效果的白话，例如“攻击力 +20%”“每回合开始获得 2 资金”。bondName：盟约名（写入“【拉特兰】干员…”）。 */
export function effectText(e, itemName = (id) => id, summonName = (key) => key, bondName = '本盟约') {
  if (e.kind === 'summon') {
    const where = SUMMON_PLACES[e.place]?.text ?? '';
    const grow = [e.atkPerLayer > 0 ? `攻击力+${round(e.atkPerLayer * 100)}%` : '', e.aspdPerLayer > 0 ? `攻击速度+${round(e.aspdPerLayer)}` : ''].filter(Boolean);
    return `战斗开始时，场上出现${e.count > 1 ? `${e.count}个` : ''}“${summonName(e.summon)}”${where}${grow.length ? `，【${bondName}】每有1层使其${grow.join('、')}` : ''}`;
  }
  if (e.kind === 'ammoSummon') {
    return `【${bondName}】干员技能期间每消耗1发弹药，为“${summonName(e.summon)}”填充${e.ammo}发弹药${e.sp > 0 ? `并回复${round(e.sp)}点技力` : ''}`;
  }
  if (e.kind === 'ammoGain') {
    const per = e.perLayer > 0 ? `，【${bondName}】每有1层再+${round(e.perLayer * 100)}%` : '';
    return `【${bondName}】干员开启弹药型技能时，获得的弹药量+${round(e.base * 100)}%${per}`;
  }
  if (e.kind === 'ammoAtk') {
    return `【${bondName}】干员技能期间每消耗1发弹药，其他【${bondName}】干员攻击力+${round(e.value * 100)}%，持续至该干员技能结束${e.cap > 0 ? `（至多+${round(e.cap * 100)}%）` : ''}`;
  }
  if (e.kind === 'coldWind') return `战斗中每${e.interval}秒刮一次寒风，所有敌人寒冷${e.duration}秒（再次寒冷会冻结）`;
  if (e.kind === 'stat') {
    const s = BOND_STATS[e.stat];
    const v = s.pct ? `${round(e.value * 100)}%` : `${round(e.value)}`;
    return `${s.label}${e.value >= 0 ? '+' : ''}${v}`;
  }
  if (e.kind === 'funds') return `每回合开始时获得${e.value}资金`;
  if (e.kind === 'income') return `每回合收入+${e.value}`;
  if (e.kind === 'layers') return `每回合开始时本盟约层数+${e.value}`;
  if (e.kind === 'item') return `第${e.round}回合开始时获得“${itemName(e.item)}”`;
  return '';
}

const round = (n) => Math.round(n * 1000) / 1000;

/**
 * 按效果生成盟约描述（官方的写法：“<在场3名不同【X】干员>…”）。
 * @param {NewBond} b
 */
export function describeBond(b, itemName, summonName) {
  const mode = COUNT_MODES.find((m) => m.id === b.countMode) ?? COUNT_MODES[0];
  const lines = [];
  b.thresholds.forEach((n, i) => {
    if (b.rules) {
      const said = rulesTierText(b.rules, i + 1, b.name, itemName, summonName);
      if (said) lines.push(`<${mode.phrase(n, b.name)}>${said}`);
      return;
    }
    const list = b.effects.filter((e) => e.tier === i + 1);
    if (!list.length) return;
    lines.push(`<${mode.phrase(n, b.name)}>${tierText(list, b.name, itemName, summonName)}`);
  });
  return lines.join('\n');
}

/** 积木写的一档效果连成一句（ir.js 的白话）。 */
export function rulesTierText(rules, tier, name, itemName = (id) => id, summonName = (k) => k) {
  const names = { thisBond: name, item: itemName, token: summonName };
  return rules.filter((r) => (r.tier ?? 1) === tier).map((r) => ruleText(r, names)).join('；');
}

/** 一档中的所有效果连成一句：属性提升合并在“【X】干员…”中，其余用分号分隔。 */
function tierText(list, name, itemName, summonName) {
  const battle = list.filter((e) => e.kind === 'stat').map((e) => effectText(e, itemName));
  const rest = list.filter((e) => e.kind !== 'stat').map((e) => effectText(e, itemName, summonName, name));
  const parts = [];
  if (battle.length) parts.push(`【${name}】干员${battle.join('，')}`);
  parts.push(...rest);
  return parts.join('；');
}

/**
 * 检查一个新盟约。problems 会阻止导出，warnings 只是提醒。
 * @param {NewBond} b
 * @param {{ chess: Record<string, any>, diy: Record<string, any>, units: Record<string, any>, items: Record<string, any>, officialNames: Set<string>,
 *   summons?: { key: string, name: string }[] }} ctx summons：工程中的新召唤物
 */
export function checkBond(b, ctx) {
  const problems = [];
  const warnings = [];
  const at = (section, message) => ({ bond: b.key, section, message });
  if (!b.name.trim()) problems.push(at('basic', '盟约尚未命名。'));
  else if (ctx.officialNames.has(b.name.trim())) warnings.push(at('basic', `官方已经有一个叫“${b.name}”的盟约，玩家可能分不清。`));
  if (!b.thresholds.length) problems.push(at('basic', '至少要有一个人数档位。'));
  if (b.thresholds.length > BOND_LIMITS.thresholds) problems.push(at('basic', `人数档位最多 ${BOND_LIMITS.thresholds} 个。`));
  if (b.thresholds.some((n) => n < 1 || n > BOND_LIMITS.thresholdMax)) problems.push(at('basic', `人数档位必须在 1 到 ${BOND_LIMITS.thresholdMax} 之间。`));
  const shop = b.members.filter((c) => Object.values(ctx.chess).some((r) => r.charId === c && isShopRecord(r)));
  const nameOf = (c) => Object.values(ctx.chess).find((r) => r.charId === c)?.name ?? ctx.diy[c]?.name ?? c;
  const hidden = b.members.filter((c) => !shop.includes(c) && Object.values(ctx.chess).some((r) => r.charId === c && !r.isDiy && r.isHidden));
  const missing = b.members.filter((c) => !shop.includes(c) && !hidden.includes(c));
  if (missing.length) problems.push(at('members', `这个游戏版本的商店中没有这些干员：${missing.join('、')}。请从成员中移除，或者在“商店和自选”中把他们加入商店。`));
  if (hidden.length) warnings.push(at('members', `${hidden.map(nameOf).join('、')} 已在“商店和自选”中从商店撤下，玩家无法购买，不计入人数。`));
  const diyMissing = b.diyMembers.filter((c) => !ctx.diy[c]);
  if (diyMissing.length) problems.push(at('members', `这个游戏版本的自选中没有这些干员：${diyMissing.join('、')}。请从成员中移除。`));
  const notPooled = ctx.pool ? b.diyMembers.filter((c) => ctx.diy[c] && !ctx.pool.has(c)) : [];
  if (notPooled.length) warnings.push(at('members', `${notPooled.map(nameOf).join('、')} 不在自选池中，玩家无法选择。可以在“商店和自选”中开启。`));
  const total = b.members.length + b.diyMembers.length;
  if (!total) problems.push(at('members', '尚未添加成员。'));
  if (total > BOND_LIMITS.members) problems.push(at('members', `成员最多 ${BOND_LIMITS.members} 名。`));
  // 一名玩家最多能凑出的不同成员数：商店成员 + 自选位（每人 DIY_SLOTS 个）
  const diyHave = b.diyMembers.filter((c) => ctx.diy[c] && (!ctx.pool || ctx.pool.has(c))).length;
  const reach = shop.length + Math.min(DIY_SLOTS, diyHave);
  const unreachable = b.thresholds.filter((n) => n > reach);
  if (total && unreachable.length && b.countMode !== 'BOARD_ALL_CHESS') {
    const why = diyHave > DIY_SLOTS ? `商店 ${shop.length} 名 + 自选位最多 ${DIY_SLOTS} 名` : `商店 ${shop.length} 名 + 自选 ${diyHave} 名`;
    warnings.push(
      at(
        'members',
        `一名玩家最多凑齐 ${reach} 名不同成员（${why}），${unreachable.join('、')} 人档在正常对局中无法凑齐。可以增加商店成员，把档位降到 ${reach} 人以内，或者把计数方式改为“在场的所有棋子”（重复和精英棋子也计入）。`,
      ),
    );
  }
  if (!(b.rules ?? b.effects).length) warnings.push(at('effects', '还没有任何效果。盟约会显示，但激活后不会产生任何效果。'));
  const fx = b.rules ? checkBondRules(b.rules, b.thresholds, ctx, at) : checkEffects(b.effects, b.thresholds, ctx, at, b.name);
  problems.push(...fx.problems);
  warnings.push(...fx.warnings);
  const battle = rulesOf(b).some((r) => sideOf(r) === 'battle');
  const noTrait = b.diyMembers.filter((c) => ctx.diy[c] && !ctx.units[c]);
  if (battle && noTrait.length) {
    warnings.push(at('members', `自选干员 ${noTrait.map((c) => ctx.diy[c].name ?? c).join('、')} 会计入人数，但无法获得战斗中的属性提升（原版只允许给有完整资料的干员添加特性）。`));
  }
  if (b.icon?.png && b.icon.png.length > (BOND_LIMITS.iconBytes * 4) / 3 + 8) problems.push(at('basic', '图标图片过大，请换一张 512 KB 以内的 PNG。'));
  return { problems, warnings };
}

/**
 * 检查一组档位效果（新盟约和官方盟约共用）。
 * @param {BondEffect[]} effects @param {number[]} thresholds
 * @param {{ items: Record<string, any>, summons?: import('./summons.js').NewSummon[], spawned?: Set<string> }} ctx
 *   spawned：工程中有盟约使其出场的召唤物
 * @param {(section: string, message: string) => any} at @param {string} name 盟约名
 */
export function checkEffects(effects, thresholds, ctx, at, name) {
  const problems = [];
  const warnings = [];
  const summons = ctx.summons ?? [];
  const summonOf = (key) => summons.find((x) => x.key === key);
  const spawned = ctx.spawned ?? new Set(effects.filter((e) => e.kind === 'summon').map((e) => e.summon));
  for (const e of effects) {
    const text = effectText(e, (id) => ctx.items[id]?.name ?? id, (k) => summonOf(k)?.name ?? '？', name);
    if (e.tier > thresholds.length) problems.push(at('effects', `“${text}”挂在不存在的第 ${e.tier} 档上。`));
    if (e.kind === 'summon') {
      if (!summonOf(e.summon)) problems.push(at('effects', '“战斗开始时出现召唤物”尚未选择召唤物，或者所选的召唤物已被删除。'));
      if (!Number.isInteger(e.count) || e.count < 1 || e.count > 3) problems.push(at('effects', '每次出现的召唤物数量必须是 1 到 3。'));
      if (!(e.atkPerLayer >= 0 && e.atkPerLayer <= 0.5)) problems.push(at('effects', '召唤物每层的攻击力提升必须在 0 到 50% 之间。'));
      if (!(e.aspdPerLayer >= 0 && e.aspdPerLayer <= 20)) problems.push(at('effects', '召唤物每层的攻击速度提升必须在 0 到 20 之间。'));
    } else if (e.kind === 'ammoSummon') {
      const s = summonOf(e.summon);
      if (!s) problems.push(at('effects', '“给召唤物填充弹药”尚未选择召唤物，或者所选的召唤物已被删除。'));
      if (!Number.isInteger(e.ammo) || e.ammo < 0 || e.ammo > 99) problems.push(at('effects', '每次填充的弹药必须是 0 到 99 发。'));
      if (!(e.sp >= 0 && e.sp <= 50)) problems.push(at('effects', '每次回复的技力必须在 0 到 50 之间。'));
      if (e.ammo === 0 && !(e.sp > 0)) problems.push(at('effects', '“给召唤物填充弹药”的弹药和技力都是 0，不会产生任何效果。'));
      if (s && !spawned.has(e.summon)) warnings.push(at('effects', `没有盟约效果让“${s.name}”出场。需要另外添加一条“战斗开始时出现召唤物”，填充才有对象。`));
      else if (s && !s.skill) warnings.push(at('effects', `“${s.name}”没有技能，填充的弹药和技力无法使用。请在召唤物页面为它添加技能。`));
      else if (s && s.skill.kind !== 'ammo' && e.ammo > 0) warnings.push(at('effects', `“${s.name}”的技能不是弹药型，填充的弹药无法使用（回复技力仍然有效）。`));
    } else if (e.kind === 'ammoGain') {
      if (!(e.base >= 0 && e.base <= 5)) problems.push(at('effects', '开启技能时弹药量的提升必须在 0 到 500% 之间。'));
      if (!(e.perLayer >= 0 && e.perLayer <= 1)) problems.push(at('effects', '每层弹药量的提升必须在 0 到 100% 之间。'));
      if (e.base === 0 && !(e.perLayer > 0)) problems.push(at('effects', '“开启技能时弹药量提升”的两个数值都是 0，不会产生任何效果。'));
    } else if (e.kind === 'ammoAtk') {
      if (!(e.value > 0 && e.value <= 1)) problems.push(at('effects', '每发弹药的攻击力提升必须在 0 到 100% 之间。'));
      if (!(e.cap >= 0 && e.cap <= 20)) problems.push(at('effects', '攻击力提升的上限必须在 0 到 2000% 之间（0 表示没有上限）。'));
      else if (e.cap > 0 && e.cap < e.value) problems.push(at('effects', '攻击力提升的上限小于每发的提升。'));
    } else if (e.kind === 'coldWind') {
      if (!(e.interval >= 1 && e.interval <= 60)) problems.push(at('effects', '寒风的间隔必须在 1 到 60 秒之间。'));
      if (!(e.duration > 0 && e.duration <= 30)) problems.push(at('effects', '寒冷的时间必须在 0 到 30 秒之间。'));
    } else if (e.kind === 'stat') {
      const st = BOND_STATS[e.stat];
      if (!(e.value > 0) || e.value > st.max) problems.push(at('effects', `${st.label}的提升必须在 0 到 ${st.pct ? `${st.max * 100}%` : st.max} 之间。`));
    } else if (e.kind === 'item') {
      if (!ctx.items[e.item]) problems.push(at('effects', `找不到装备“${e.item}”。`));
    } else if (!Number.isInteger(e.value) || e.value < 1 || e.value > 99) {
      problems.push(at('effects', `“${EFFECT_KINDS[e.kind].label}”的数量必须是 1 到 99 的整数。`));
    }
  }
  return { problems, warnings };
}

/** 积木写的盟约效果的检查（ir.js checkRule）。 */
export function checkBondRules(rules, thresholds, ctx, at) {
  const problems = [];
  const warnings = [];
  const tokens = new Set((ctx.summons ?? []).map((x) => x.key));
  for (const r of rules) {
    const c = checkRule(r, { attach: 'bond', tiers: thresholds.length, tokens, items: ctx.items });
    const head = `“${ruleText(r, { token: (k) => (ctx.summons ?? []).find((x) => x.key === k)?.name ?? k, item: (id) => ctx.items[id]?.name ?? id })}”`;
    problems.push(...c.problems.map((m) => at('effects', `${head}：${m}`)));
    warnings.push(...c.warnings.map((m) => at('effects', `${head}：${m}`)));
  }
  return { problems, warnings };
}

// ---- 官方盟约的改动 ----

/** “去掉官方这一档的效果”：把判断高档位的人数改为原版允许的上限（10 × 官方值，至少 64），正常对局无法达到。 */
export const DROP_COUNT = 64;

/**
 * 官方盟约中可以整档去掉的效果。原版战斗用 blackboard 中的 `*_bond_char_cnt`（拉特兰 6 人档：power_bond_char_cnt = 6）
 * 判断高档位是否达到；其值等于某一档的人数时，该档可以去掉。
 * @param {any} record 官方盟约记录
 * @returns {{ tier: number, need: number, paths: (string|number)[][] }[]}
 */
export function droppableTiers(record) {
  const th = Array.isArray(record?.thresholds) ? record.thresholds : [];
  const out = [];
  const bb = record?.bb ?? {};
  for (const [key, v] of Object.entries(bb)) {
    if (!/_bond_char_cnt$/.test(key) || typeof v !== 'number') continue;
    const i = th.indexOf(v);
    if (i < 0) continue;
    const paths = [['bb', key]];
    (record.buffs ?? []).forEach((b, j) => {
      if (b?.bb?.[key] === v) paths.push(['buffs', j, 'bb', key]);
    });
    const have = out.find((x) => x.tier === i + 1);
    if (have) have.paths.push(...paths);
    else out.push({ tier: i + 1, need: v, paths });
  }
  return out.sort((a, b) => a.tier - b.tier);
}

/**
 * 官方说明按档位拆分：以“<在场6名…>”开头的行属于该档，没有前缀的行属于第一档。
 * @param {string} text @param {number[]} thresholds
 */
export function officialTierLines(text, thresholds) {
  return String(text ?? '')
    .split('\n')
    .filter((l) => l.trim())
    .map((line) => {
      const m = /^<([^>]*)>/.exec(stripRich(line));
      const n = m ? Number(/(\d+)/.exec(m[1])?.[1]) : NaN;
      const i = thresholds.indexOf(n);
      return { tier: i >= 0 ? i + 1 : 1, line };
    });
}

/**
 * 官方盟约 bb 中的数值分别属于哪一档：某一档的效果说明（effectDesc）中写有该数（例如“+4%”“+200%”）时，
 * 归入该档；各档都没有写的（例如用“{0:0%}”显示、随层数变化的数）归入第一档。判断档位的人数（*_bond_char_cnt）不计入。
 * @param {any} record @returns {Record<number, string[]>} 档位 → bb 的键
 */
export function tierNumberKeys(record) {
  const th = Array.isArray(record?.thresholds) ? record.thresholds : [];
  const lines = officialTierLines(record?.effectDesc ?? record?.desc ?? '', th);
  /** @type {Record<number, string[]>} */
  const out = {};
  for (const [key, v] of Object.entries(record?.bb ?? {})) {
    if (typeof v !== 'number' || /_bond_char_cnt$/.test(key)) continue;
    const hit = lines.find((l) => literalMentions(l.line, v).length > 0);
    const tier = hit ? hit.tier : 1;
    (out[tier] ??= []).push(key);
  }
  return out;
}

/** @returns {BondAddon} */
export function normalizeAddon(a) {
  return {
    bond: String(a.bond),
    effects: (Array.isArray(a.effects) ? a.effects : []).filter((e) => e && EFFECT_KINDS[e.kind]).map((e, i) => normalizeEffect(e, i)),
    dropTiers: [...new Set((Array.isArray(a.dropTiers) ? a.dropTiers : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1))].sort((x, y) => x - y),
    autoDesc: a.autoDesc !== false,
    desc: String(a.desc ?? '').slice(0, BOND_LIMITS.descMax),
    ...(Array.isArray(a.rules) || Array.isArray(a.loose) ? splitRules(a.rules, a.loose) : {}),
  };
}

/** 官方盟约是否需要在插件中修改：有新效果、去掉了某档，或者自己写了说明。 */
export const addonUsed = (a) => a.effects.length > 0 || (a.rules?.length ?? 0) > 0 || (a.loose?.length ?? 0) > 0 || a.dropTiers.length > 0 || !a.autoDesc;

/**
 * 官方盟约修改后游戏中显示的说明（desc、descRaw、effectDesc、effectDescRaw）。
 * 保留的官方档位照抄官方原文（含层数参数 {0:0%}），新效果按档位接在后面。
 * @param {any} record 官方盟约记录（已应用工程中对描述文字的修改）
 * @param {BondAddon} a
 */
export function addonTexts(record, a, itemName = (id) => id, summonName = (k) => k) {
  const th = record.thresholds ?? [];
  const name = record.name ?? a.bond;
  if (!a.autoDesc) {
    const t = a.desc.trim();
    return { desc: t, descRaw: t, effectDesc: t, effectDescRaw: t };
  }
  const mode = COUNT_MODES.find((m) => m.id === record.countMode) ?? COUNT_MODES[0];
  const make = (text) => {
    const official = officialTierLines(text, th);
    const own = a.rules ? a.rules.map((r) => r.tier ?? 1) : a.effects.map((e) => e.tier);
    const tiers = [...new Set([...official.map((l) => l.tier), ...own])].sort((x, y) => x - y);
    const out = [];
    for (const t of tiers) {
      if (!a.dropTiers.includes(t)) out.push(...official.filter((l) => l.tier === t).map((l) => l.line));
      const said = a.rules ? rulesTierText(a.rules, t, name, itemName, summonName) : (() => { const list = a.effects.filter((e) => e.tier === t); return list.length ? tierText(list, name, itemName, summonName) : ''; })();
      if (said && th[t - 1] != null) out.push(`<${mode.phrase(th[t - 1], name)}>${said}`);
    }
    return out.join('\n');
  };
  const out = {};
  for (const f of ['desc', 'descRaw', 'effectDesc', 'effectDescRaw']) if (typeof record[f] === 'string') out[f] = make(record[f]);
  return out;
}

/**
 * 检查一个官方盟约的改动。
 * @param {BondAddon} a
 * @param {{ bonds: Record<string, any>, items: Record<string, any>, summons?: any[], spawned?: Set<string> }} ctx
 */
export function checkAddon(a, ctx) {
  const problems = [];
  const warnings = [];
  const at = (section, message) => ({ bond: a.bond, section, message });
  const record = ctx.bonds[a.bond];
  if (!record) {
    problems.push(at('effects', `这个游戏版本没有盟约“${a.bond}”。请删掉给它加的效果。`));
    return { problems, warnings };
  }
  const can = droppableTiers(record).map((x) => x.tier);
  for (const t of a.dropTiers) if (!can.includes(t)) problems.push(at('effects', `官方【${record.name}】的第 ${t} 档效果无法去掉（只有按人数判断的高档位可以整档去掉）。`));
  const fx = a.rules ? checkBondRules(a.rules, record.thresholds ?? [], ctx, at) : checkEffects(a.effects, record.thresholds ?? [], ctx, at, record.name ?? a.bond);
  problems.push(...fx.problems);
  warnings.push(...fx.warnings);
  if (!a.autoDesc && !a.desc.trim()) problems.push(at('desc', '自己写的说明是空的。'));
  return { problems, warnings };
}

/** 官方盟约记录，已应用工程中对其描述文字的修改（改动清单中的“描述”）。 */
export function editedRecord(project, id, record) {
  const out = { ...record };
  for (const c of project.changes ?? []) {
    if (c.file !== 'bonds' || c.id !== id || !c.replace) continue;
    for (const f of ['desc', 'descRaw', 'effectDesc', 'effectDescRaw']) if (typeof out[f] === 'string') out[f] = replaceLiteral(out[f], c.replace.from, c.replace.to);
  }
  return out;
}

/** 在工程中修改官方盟约的效果（全部恢复为官方时删除这一条）。 */
export function setAddon(project, bond, patch) {
  const list = project.bondAddons ?? [];
  const i = list.findIndex((a) => a.bond === bond);
  const next = normalizeAddon({ ...(i >= 0 ? list[i] : { bond }), ...patch, bond });
  const bondAddons = !addonUsed(next) ? list.filter((a) => a.bond !== bond) : i >= 0 ? list.map((a, k) => (k === i ? next : a)) : [...list, next];
  return { ...project, bondAddons, updatedAt: new Date().toISOString() };
}

/**
 * 把召唤物放入一个盟约：第一档添加“战斗开始时，场上出现1个召唤物”。
 * @param {any} project @param {string} key 召唤物 @param {string} bond 官方盟约的 id，或 new:<新盟约的 key>
 */
export function placeSummon(project, key, bond) {
  const own = bond.startsWith('new:') ? bond.slice(4) : null;
  const at = own ? (project.bonds ?? []).find((b) => b.key === own) : (project.bondAddons ?? []).find((a) => a.bond === bond);
  if (own && !at) throw new Error('找不到这个新盟约。');
  const rules = at ? rulesOf(at) : [];
  if (rules.length + (at?.loose?.length ?? 0) >= RULE_LIMITS.rules) throw new Error(`这个盟约已有 ${RULE_LIMITS.rules} 条效果，请先删除一些。`);
  const rule = { id: newRuleId([...rules, ...(at?.loose ?? [])]), tier: 1, when: { t: 'battleStart' }, if: [], do: [{ t: 'summon', token: key, count: 1 }] };
  const patch = { rules: [...rules, rule], effects: [] };
  return own ? updateBond(project, own, patch) : setAddon(project, bond, patch);
}

/** 盟约的效果以积木表示（旧写法临时换算）。 */
export const rulesOf = (b) => b.rules ?? (b.effects ?? []).map(bondEffectToRule).filter(Boolean);
/** 盟约中的所有动作（包括“如果”块中的动作）。 */
const actsOf = (b) => rulesOf(b).flatMap((r) => flatten(r).map((f) => f.act));

/** 工程中有盟约（新盟约或官方盟约的新效果）使其出场的召唤物。 */
export function spawnedSummons(project) {
  // 策略、干员特质的积木也可以使召唤物出场
  const blocks = [...(project.bandAddons ?? []), ...(project.traits ?? [])].flatMap((x) => (x.rules ?? []).flatMap((r) => flatten(r).map((f) => f.act)));
  return new Set([...[...(project.bonds ?? []), ...(project.bondAddons ?? [])].flatMap(actsOf), ...blocks].filter((a) => a.t === 'summon').map((a) => a.token));
}

const usesToken = (rules, key) => (rules ?? []).some((r) => flatten(r).some((f) => f.act.token === key));

/** 召唤物被哪些干员特质和策略使用。 */
export function summonOtherUsers(project, key, { operator = (id) => id, band = (id) => id } = {}) {
  return [
    ...(project.traits ?? []).filter((t) => usesToken(t.rules, key)).map((t) => ({ kind: 'trait', key: t.charId, name: operator(t.charId) })),
    ...(project.bandAddons ?? []).filter((a) => usesToken(a.rules, key)).map((a) => ({ kind: 'band', key: a.band, name: band(a.band) })),
  ];
}

/** 召唤物被哪些盟约使用（新盟约和官方盟约）。 */
export function summonUsers(project, key, officialName = (id) => id) {
  const uses = (b) => actsOf(b).some((a) => a.token === key);
  return [
    ...(project.bonds ?? []).filter(uses).map((b) => ({ key: b.key, name: b.name || b.key, official: false })),
    ...(project.bondAddons ?? []).filter(uses).map((a) => ({ key: a.bond, name: officialName(a.bond), official: true })),
  ];
}

/**
 * 工程中所有新盟约和官方盟约的新效果 → 插件的各部分。
 * @param {{ pluginId: string, bonds?: NewBond[], bondAddons?: BondAddon[], joins?: { bond: string, members: string[], diyMembers: string[], leave?: string[], diyLeave?: string[] }[],
 *   summons?: import('./summons.js').NewSummon[], changes?: any[] }} project
 * @param {{ chess: Record<string, any>, backups: any, items: Record<string, any>, bonds: Record<string, any>, icons?: Record<string, string> }} tables
 *   该游戏版本的官方数据；icons 为原版美术清单中的盟约图标
 */
export function buildBonds(project, tables) {
  const bonds = project.bonds ?? [];
  const diy = tables.backups?.diy?.operators ?? {};
  const units = tables.backups?.units ?? {};
  const summons = project.summons ?? [];
  const spawned = spawnedSummons(project);
  const pool = Array.isArray(tables.backups?.diy?.ownedPool) ? new Set(tables.backups.diy.ownedPool) : null;
  const ctx = { chess: tables.chess, diy, units, pool, items: tables.items, officialNames: new Set(Object.values(tables.bonds).map((r) => r.name)), summons, spawned };
  const itemName = (id) => tables.items[id]?.name ?? id;
  const summonName = (key) => summons.find((x) => x.key === key)?.name ?? key;
  /** @type {import('./script.js').ScriptRules} */
  const script = { summons: [], winds: [], ammo: [], generic: [] };
  /** 备战通用解释器（rules/runtimePrep.js）的规则 */
  const prepRules = [];
  const entries = [];
  const ops = [];
  /** @type {Map<string, { talents: object[], lines: string[] }>} charId → 特性 */
  const traits = new Map();
  const prep = [];
  const icons = {};
  /** @type {Record<string, string>} 插件中的 PNG 文件（相对路径 → base64） */
  const pngs = {};
  const problems = [];
  const warnings = [];

  /** 一个盟约（新盟约或官方盟约）各档的效果 → 特性、备战 DSL、脚本规则。 */
  const emit = ({ id, name, thresholds, effects, rules, holders, core, at }) => {
    const guard = (tier) => ({ bondActive: { id, tier } });
    // 积木写的效果：常用效果按旧方式导出，其余交给通用解释器
    const lowered = lowerBondRules(rules ?? effects.map(bondEffectToRule).filter(Boolean), { bond: id, core });
    script.generic.push(...lowered.battle);
    prepRules.push(...lowered.prep);
    for (const m of lowered.problems) problems.push(at('effects', m));
    for (const e of lowered.legacy) {
      if (e.kind === 'stat') {
        const talent = { when: 'deploy', if: guard(e.tier), do: [{ buff: { mods: { [e.stat]: e.value } } }] };
        const line = `【${name}】${thresholds[e.tier - 1]}人：${effectText(e)}`;
        for (const c of holders) {
          if (!traits.has(c)) traits.set(c, { talents: [], lines: [] });
          traits.get(c).talents.push(talent);
          traits.get(c).lines.push(line);
        }
      } else if (e.kind === 'summon') {
        const s = summons.find((x) => x.key === e.summon);
        script.summons.push({
          bond: id, tier: e.tier, core, token: summonRecordId(project.pluginId, e.summon), count: e.count,
          ranged: !!ATTACK_STYLES[s?.style]?.ranged, place: e.place,
          grow: e.atkPerLayer > 0 || e.aspdPerLayer > 0 ? { atk: e.atkPerLayer, aspd: e.aspdPerLayer } : null,
        });
      } else if (e.kind === 'ammoSummon') {
        script.ammo.push({ bond: id, tier: e.tier, core, refill: { token: summonRecordId(project.pluginId, e.summon), ammo: e.ammo, sp: e.sp } });
      } else if (e.kind === 'ammoGain') {
        script.ammo.push({ bond: id, tier: e.tier, core, gain: { base: e.base, perLayer: e.perLayer } });
      } else if (e.kind === 'ammoAtk') {
        script.ammo.push({ bond: id, tier: e.tier, core, atk: { value: e.value, maxStacks: e.cap > 0 ? Math.max(1, Math.floor(e.cap / e.value + 1e-9)) : 0 } });
      } else if (e.kind === 'coldWind') {
        script.winds.push({ bond: id, tier: e.tier, interval: e.interval, duration: e.duration });
      } else if (e.kind === 'funds') prep.push({ when: 'roundStart', if: guard(e.tier), do: [{ funds: { amount: e.value } }] });
      else if (e.kind === 'income') prep.push({ when: 'income', if: guard(e.tier), do: [{ funds: { amount: e.value } }] });
      else if (e.kind === 'layers') prep.push({ when: 'roundStart', if: guard(e.tier), do: [{ layers: { amount: e.value, bond: id } }] });
      else if (e.kind === 'item') prep.push({ when: 'roundStart', if: { ...guard(e.tier), round: e.round }, do: [{ gainItem: { item: e.item } }] });
    }
  };

  for (const b of bonds) {
    const check = checkBond(b, ctx);
    problems.push(...check.problems);
    warnings.push(...check.warnings);
    if (check.problems.length) continue;
    const id = bondRecordId(project.pluginId, b.key);
    const desc = b.autoDesc || !b.desc.trim() ? describeBond(b, itemName, summonName) || b.name : b.desc;
    entries.push({ file: 'bonds', id, value: { name: b.name, desc, thresholds: b.thresholds, countMode: b.countMode, isCore: b.isCore } });
    for (const r of Object.values(tables.chess)) {
      if (!r.isDiy && b.members.includes(r.charId)) ops.push({ op: 'append', file: 'chess', id: r.chessId, path: ['bonds'], value: [id] });
    }
    for (const c of b.diyMembers) ops.push({ op: 'append', file: 'backups', path: ['diy', 'operators', c, 'bonds'], value: [id] });
    emit({ id, name: b.name, thresholds: b.thresholds, effects: b.effects, rules: b.rules, holders: [...b.members, ...b.diyMembers.filter((c) => units[c])], core: b.isCore, at: (section, message) => ({ bond: b.key, section, message }) });
    if (b.icon?.ref) {
      if (tables.icons?.[b.icon.ref]) icons[id] = { ref: b.icon.ref };
      else warnings.push({ bond: b.key, section: 'basic', message: `这份原版中没有图标“${b.icon.ref}”，盟约会用默认图标。` });
    } else if (b.icon?.png) {
      const rel = `assets/bonds/${b.key}.png`;
      icons[id] = rel;
      pngs[rel] = b.icon.png;
    }
  }

  // 官方盟约的新效果：问题的 key 使用官方盟约 id（official: true）
  for (const a of project.bondAddons ?? []) {
    if (!addonUsed(a)) continue;
    const check = checkAddon(a, { ...ctx, bonds: tables.bonds });
    problems.push(...check.problems.map((p) => ({ ...p, official: true })));
    warnings.push(...check.warnings.map((w) => ({ ...w, official: true })));
    if (check.problems.length) continue;
    const record = tables.bonds[a.bond];
    for (const d of droppableTiers(record)) {
      if (a.dropTiers.includes(d.tier)) for (const path of d.paths) ops.push({ op: 'set', file: 'bonds', id: a.bond, path, value: DROP_COUNT });
    }
    // 说明：在工程对该记录描述文字的修改基础上生成
    const edited = editedRecord(project, a.bond, record);
    for (const [f, text] of Object.entries(addonTexts(edited, a, itemName, summonName))) {
      if (text !== record[f]) ops.push({ op: 'set', file: 'bonds', id: a.bond, path: [f], value: text });
    }
    const join = (project.joins ?? []).find((j) => j.bond === a.bond);
    const shop = [...new Set(Object.values(tables.chess).filter((r) => !r.isDiy && r.charId && (r.bonds ?? []).includes(a.bond)).map((r) => r.charId))];
    const diyHave = Object.entries(diy).filter(([, d]) => (d.bonds ?? []).includes(a.bond)).map(([c]) => c);
    // 不计入被移出的官方成员
    const left = new Set([...(join?.leave ?? []), ...(join?.diyLeave ?? [])]);
    const holders = [...new Set([...shop, ...(join?.members ?? []), ...[...diyHave, ...(join?.diyMembers ?? [])].filter((c) => units[c])])].filter((c) => !left.has(c));
    emit({ id: a.bond, name: record.name ?? a.bond, thresholds: record.thresholds ?? [], effects: a.effects, rules: a.rules, holders, core: !!record.isCore, at: (section, message) => ({ bond: a.bond, section, message, official: true }) });
  }

  const operators = [...traits].map(([charId, t]) => ({ op: 1, charId, trait: { desc: t.lines.join('\n'), dsl: { dsl: 1, talents: t.talents } } }));
  const dsl = prep.length ? { dsl: 1, pluginId: project.pluginId, meta: { key: `effect:${project.pluginId}:bonds`, on: prep } } : null;
  const hasScript = script.summons.length > 0 || script.winds.length > 0 || script.ammo.length > 0 || script.generic.length > 0;
  return { entries, ops, operators, dsl, icons, pngs, problems, warnings, script: hasScript ? script : null, prep: prepRules.length ? prepRules : null };
}

/** 在工程中新建 / 修改 / 删除新盟约（返回新的工程对象）。 */
export function addBond(project, init) {
  const list = project.bonds ?? [];
  const b = newBond(list, init);
  return { project: { ...project, bonds: [...list, b], updatedAt: new Date().toISOString() }, bond: b };
}
export function updateBond(project, key, patch) {
  const list = project.bonds ?? [];
  const i = list.findIndex((b) => b.key === key);
  if (i < 0) throw new Error('找不到这个新盟约。');
  const next = normalizeBond({ ...list[i], ...patch, key });
  return { ...project, bonds: list.map((b, j) => (j === i ? next : b)), updatedAt: new Date().toISOString() };
}
export function removeBond(project, key) {
  return { ...project, bonds: (project.bonds ?? []).filter((b) => b.key !== key), updatedAt: new Date().toISOString() };
}
