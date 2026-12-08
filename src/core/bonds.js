// 新盟约：工程里的样子 → 原版插件的几部分（浏览器和服务器共用，不读文件）。
//
// 原版的做法（docs/PLUGINS.md「Other records」、PLUGIN-DSL.md，和它的 Studio 盟约模板一致）：
//   - 盟约记录：records 文件里 { file: 'bonds', id: 'bond_x_<命名空间>_<名字>', value: { name, desc, thresholds, countMode, isCore } }
//   - 成员：给商店干员的棋子记录（普通和精英）的 bonds 追加这个 id；自选干员改 backups.diy.operators[charId].bonds
//   - 战斗效果：给成员加「特性」，DSL 天赋带 bondActive 条件（盟约达到第几档才生效），保留官方技能和特性
//   - 备战效果：一份 dsl 文件的 meta.on，funds / layers / gainItem，同样带 bondActive 条件
//   - 图标：assets.bonds[盟约 id]，借用一个官方盟约的图标（ref）或者上传的 PNG
//   - 召唤物出场、寒风：原版的数据和 DSL 做不到，生成一段沙箱脚本（script.js）

import { summonRecordId, ATTACK_STYLES } from './summons.js';

/**
 * @typedef {{ id: string, tier: number, kind: string, stat?: string, value?: number, item?: string, round?: number,
 *   summon?: string, count?: number, interval?: number, duration?: number }} BondEffect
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

/** 成员的战斗属性（DSL buff 的 mods，名字是原版战斗引擎认的）。pct：数值是比例，界面上按百分比显示。 */
export const BOND_STATS = Object.freeze({
  atkPct: { label: '攻击力', pct: true, max: 5 },
  defPct: { label: '防御力', pct: true, max: 5 },
  hpPct: { label: '生命上限', pct: true, max: 5 },
  resFlat: { label: '法术抗性', pct: false, max: 100 },
  aspd: { label: '攻击速度', pct: false, max: 200 },
});

/** 效果种类。battle：战斗里对成员生效；prep：备战阶段生效；script：要用原版的沙箱脚本实现（见 script.js）。 */
export const EFFECT_KINDS = Object.freeze({
  stat: { label: '成员属性提升', side: 'battle' },
  summon: { label: '战斗开始时出现召唤物', side: 'script' },
  coldWind: { label: '寒风：每隔几秒让全场敌人寒冷', side: 'script' },
  funds: { label: '每回合开始获得资金', side: 'prep' },
  income: { label: '每回合收入增加', side: 'prep' },
  layers: { label: '每回合开始本盟约层数增加', side: 'prep' },
  item: { label: '某个回合开始时获得装备', side: 'prep' },
});

/** 每名玩家的自选位数量（原版 docs/DATA.md §18：自选编队有 4 个位置）。 */
export const DIY_SLOTS = 4;

export const BOND_LIMITS = Object.freeze({ thresholds: 16, thresholdMax: 100, members: 64, nameMax: 24, descMax: 2000, iconBytes: 512 * 1024, iconSide: 2048 });

/**
 * 势力的中文名。数据里只有 id（商店干员的 nationId、自选干员的 powers），名字是编辑器自己带的；
 * 不认识的 id 在界面上显示成员名字。
 */
export const FACTIONS = Object.freeze({
  laterano: '拉特兰', rhodes: '罗德岛', lungmen: '龙门', yan: '炎', victoria: '维多利亚', columbia: '哥伦比亚', ursus: '乌萨斯',
  siracusa: '叙拉古', sargon: '萨尔贡', kazimierz: '卡西米尔', kjerag: '谢拉格', egir: '阿戈尔', iberia: '伊比利亚',
  leithanien: '莱塔尼亚', higashi: '东国', minos: '米诺斯', sami: '萨米', bolivar: '玻利瓦尔', rim: '雷姆必拓', babel: '巴别塔',
  lgd: '近卫局', elite: '精英干员', penguin: '企鹅物流', glasgow: '格拉斯哥帮', rhine: '莱茵生命', karlan: '喀兰贸易',
  student: '乌萨斯学生自治团', lee: '鲤氏侦探事务所', siesta: '汐斯塔', sui: '岁', tara: '塔拉',
});

/**
 * 检查上传的盟约图标：原版只收 8 位 RGB / RGBA 的 PNG，边长不超过 2048。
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
  if (!w || !h || w > BOND_LIMITS.iconSide || h > BOND_LIMITS.iconSide) return `图片边长要在 1 到 ${BOND_LIMITS.iconSide} 像素之间。`;
  if (bytes[24] !== 8 || ![2, 6].includes(bytes[25])) return '只支持 8 位 RGB / RGBA 的 PNG。';
  return null;
}

const KEY_RE = /^[a-z0-9]{1,12}$/;

/** 插件里这个新盟约的记录 id。 */
export function bondRecordId(pluginId, key) {
  return `bond_x_${String(pluginId).replace(/-/g, '_')}_${key}`;
}

/**
 * 一个新的空盟约。
 * @param {NewBond[]} existing 工程里已有的新盟约（用来取一个不重复的 key）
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

/** 把界面传来的盟约整理成规整的形状（去重、排序、截断），不做业务校验。 */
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
    icon: b.icon && (typeof b.icon.ref === 'string' || typeof b.icon.png === 'string') ? (b.icon.ref ? { ref: b.icon.ref } : { png: b.icon.png }) : null,
    // 作者用自己的话写的效果（给 AI 翻译用，不进插件）
    intent: String(b.intent ?? '').slice(0, 4000),
  };
}

function normalizeEffect(e, i) {
  const out = { id: String(e.id || `e${i + 1}`), tier: Math.max(1, Math.trunc(Number(e.tier) || 1)), kind: e.kind };
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  if (e.kind === 'summon') {
    out.summon = String(e.summon ?? '');
    out.count = Math.trunc(num(e.count, 1));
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

/** 效果的白话，例如「攻击力 +20%」「每回合开始获得 2 资金」。 */
export function effectText(e, itemName = (id) => id, summonName = (key) => key) {
  if (e.kind === 'summon') return `战斗开始时出现${e.count > 1 ? `${e.count}个` : ''}「${summonName(e.summon)}」`;
  if (e.kind === 'coldWind') return `战斗中每${e.interval}秒刮一次寒风，所有敌人寒冷${e.duration}秒（再次寒冷会冻结）`;
  if (e.kind === 'stat') {
    const s = BOND_STATS[e.stat];
    const v = s.pct ? `${round(e.value * 100)}%` : `${round(e.value)}`;
    return `${s.label}${e.value >= 0 ? '+' : ''}${v}`;
  }
  if (e.kind === 'funds') return `每回合开始时获得${e.value}资金`;
  if (e.kind === 'income') return `每回合收入+${e.value}`;
  if (e.kind === 'layers') return `每回合开始时本盟约层数+${e.value}`;
  if (e.kind === 'item') return `第${e.round}回合开始时获得「${itemName(e.item)}」`;
  return '';
}

const round = (n) => Math.round(n * 1000) / 1000;

/**
 * 按效果生成盟约描述（官方的写法：「<在场3名不同【X】干员>…」）。
 * @param {NewBond} b
 */
export function describeBond(b, itemName, summonName) {
  const mode = COUNT_MODES.find((m) => m.id === b.countMode) ?? COUNT_MODES[0];
  const lines = [];
  b.thresholds.forEach((n, i) => {
    const list = b.effects.filter((e) => e.tier === i + 1);
    if (!list.length) return;
    const battle = list.filter((e) => e.kind === 'stat').map((e) => effectText(e, itemName));
    const prep = list.filter((e) => e.kind !== 'stat').map((e) => effectText(e, itemName, summonName));
    const parts = [];
    if (battle.length) parts.push(`【${b.name}】干员${battle.join('，')}`);
    parts.push(...prep);
    lines.push(`<${mode.phrase(n, b.name)}>${parts.join('；')}`);
  });
  return lines.join('\n');
}

/** 成员身上的特性文字（玩家在干员详情里看到）。 */
function traitLine(b, e) {
  return `【${b.name}】${b.thresholds[e.tier - 1]}人：${effectText(e)}`;
}

/**
 * 检查一个新盟约。problems 会导致不能导出；warnings 只是提醒。
 * @param {NewBond} b
 * @param {{ chess: Record<string, any>, diy: Record<string, any>, units: Record<string, any>, items: Record<string, any>, officialNames: Set<string>,
 *   summons?: { key: string, name: string }[] }} ctx summons：工程里的新召唤物
 */
export function checkBond(b, ctx) {
  const problems = [];
  const warnings = [];
  const at = (section, message) => ({ bond: b.key, section, message });
  if (!b.name.trim()) problems.push(at('basic', '盟约还没有名字。'));
  else if (ctx.officialNames.has(b.name.trim())) warnings.push(at('basic', `官方已经有一个叫「${b.name}」的盟约，玩家可能分不清。`));
  if (!b.thresholds.length) problems.push(at('basic', '至少要有一个人数档位。'));
  if (b.thresholds.length > BOND_LIMITS.thresholds) problems.push(at('basic', `人数档位最多 ${BOND_LIMITS.thresholds} 个。`));
  if (b.thresholds.some((n) => n < 1 || n > BOND_LIMITS.thresholdMax)) problems.push(at('basic', `人数档位要在 1 到 ${BOND_LIMITS.thresholdMax} 之间。`));
  const shop = b.members.filter((c) => Object.values(ctx.chess).some((r) => r.charId === c && !r.isDiy));
  const missing = b.members.filter((c) => !shop.includes(c));
  if (missing.length) problems.push(at('members', `这个游戏版本的商店里没有这些干员：${missing.join('、')}。请从成员里移除。`));
  const diyMissing = b.diyMembers.filter((c) => !ctx.diy[c]);
  if (diyMissing.length) problems.push(at('members', `这个游戏版本的自选里没有这些干员：${diyMissing.join('、')}。请从成员里移除。`));
  const total = b.members.length + b.diyMembers.length;
  if (!total) problems.push(at('members', '还没有成员。'));
  if (total > BOND_LIMITS.members) problems.push(at('members', `成员最多 ${BOND_LIMITS.members} 名。`));
  // 一名玩家最多能凑出的不同成员：商店成员 + 自选位（每人 DIY_SLOTS 个）
  const diyHave = b.diyMembers.filter((c) => ctx.diy[c]).length;
  const reach = shop.length + Math.min(DIY_SLOTS, diyHave);
  const unreachable = b.thresholds.filter((n) => n > reach);
  if (total && unreachable.length && b.countMode !== 'BOARD_ALL_CHESS') {
    const why = diyHave > DIY_SLOTS ? `商店 ${shop.length} 名 + 自选位最多 ${DIY_SLOTS} 名` : `商店 ${shop.length} 名 + 自选 ${diyHave} 名`;
    warnings.push(
      at(
        'members',
        `一名玩家最多凑出 ${reach} 名不同成员（${why}），${unreachable.join('、')} 人档在正常对局里凑不齐。可以：加商店成员；把档位降到 ${reach} 人以内；或者把计数方式改成「在场的所有棋子」（重复的、精英的也算）。`,
      ),
    );
  }
  if (!b.effects.length) warnings.push(at('effects', '还没有任何效果：盟约会显示出来，但激活后什么也不发生。'));
  for (const e of b.effects) {
    if (e.tier > b.thresholds.length) problems.push(at('effects', `「${effectText(e)}」挂在不存在的第 ${e.tier} 档上。`));
    if (e.kind === 'summon') {
      if (!(ctx.summons ?? []).some((x) => x.key === e.summon)) problems.push(at('effects', '「战斗开始时出现召唤物」还没有选召唤物，或者选的召唤物已经删掉了。'));
      if (!Number.isInteger(e.count) || e.count < 1 || e.count > 3) problems.push(at('effects', '每次出现的召唤物数量要是 1 到 3。'));
    } else if (e.kind === 'coldWind') {
      if (!(e.interval >= 1 && e.interval <= 60)) problems.push(at('effects', '寒风的间隔要在 1 到 60 秒之间。'));
      if (!(e.duration > 0 && e.duration <= 30)) problems.push(at('effects', '寒冷的时间要在 0 到 30 秒之间。'));
    } else if (e.kind === 'stat') {
      const s = BOND_STATS[e.stat];
      if (!(e.value > 0) || e.value > s.max) problems.push(at('effects', `${s.label}的提升要在 0 到 ${s.pct ? `${s.max * 100}%` : s.max} 之间。`));
    } else if (e.kind === 'item') {
      if (!ctx.items[e.item]) problems.push(at('effects', `找不到装备「${e.item}」。`));
    } else if (!Number.isInteger(e.value) || e.value < 1 || e.value > 99) {
      problems.push(at('effects', `「${EFFECT_KINDS[e.kind].label}」的数量要是 1 到 99 的整数。`));
    }
  }
  const battle = b.effects.some((e) => e.kind === 'stat');
  const noTrait = b.diyMembers.filter((c) => ctx.diy[c] && !ctx.units[c]);
  if (battle && noTrait.length) {
    warnings.push(at('members', `自选干员 ${noTrait.map((c) => ctx.diy[c].name ?? c).join('、')} 会计入人数，但拿不到战斗里的属性提升（原版只允许给有完整资料的干员加特性）。`));
  }
  if (b.icon?.png && b.icon.png.length > (BOND_LIMITS.iconBytes * 4) / 3 + 8) problems.push(at('basic', '图标图片太大了，请换一张 512 KB 以内的 PNG。'));
  return { problems, warnings };
}

/**
 * 工程里所有新盟约 → 插件的几部分。
 * @param {{ pluginId: string, bonds?: NewBond[], summons?: import('./summons.js').NewSummon[] }} project
 * @param {{ chess: Record<string, any>, backups: any, items: Record<string, any>, bonds: Record<string, any>, icons?: Record<string, string> }} tables
 *   这个游戏版本的官方数据；icons 是原版美术清单里的盟约图标
 */
export function buildBonds(project, tables) {
  const bonds = project.bonds ?? [];
  const diy = tables.backups?.diy?.operators ?? {};
  const units = tables.backups?.units ?? {};
  const summons = project.summons ?? [];
  const ctx = { chess: tables.chess, diy, units, items: tables.items, officialNames: new Set(Object.values(tables.bonds).map((r) => r.name)), summons };
  const itemName = (id) => tables.items[id]?.name ?? id;
  const summonName = (key) => summons.find((x) => x.key === key)?.name ?? key;
  /** @type {{ summons: import('./script.js').SummonRule[], winds: import('./script.js').WindRule[] }} */
  const script = { summons: [], winds: [] };
  const entries = [];
  const ops = [];
  /** @type {Map<string, { talents: object[], lines: string[] }>} charId → 特性 */
  const traits = new Map();
  const prep = [];
  const icons = {};
  /** @type {Record<string, string>} 插件里的 PNG 文件（相对路径 → base64） */
  const pngs = {};
  const problems = [];
  const warnings = [];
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
    const guard = (tier) => ({ bondActive: { id, tier } });
    const holders = [...b.members, ...b.diyMembers.filter((c) => units[c])];
    for (const e of b.effects) {
      if (e.kind === 'stat') {
        const talent = { when: 'deploy', if: guard(e.tier), do: [{ buff: { mods: { [e.stat]: e.value } } }] };
        for (const c of holders) {
          if (!traits.has(c)) traits.set(c, { talents: [], lines: [] });
          traits.get(c).talents.push(talent);
          traits.get(c).lines.push(traitLine(b, e));
        }
      } else if (e.kind === 'summon') {
        const s = summons.find((x) => x.key === e.summon);
        script.summons.push({ bond: id, tier: e.tier, token: summonRecordId(project.pluginId, e.summon), count: e.count, ranged: !!ATTACK_STYLES[s?.style]?.ranged });
      } else if (e.kind === 'coldWind') {
        script.winds.push({ bond: id, tier: e.tier, interval: e.interval, duration: e.duration });
      } else if (e.kind === 'funds') prep.push({ when: 'roundStart', if: guard(e.tier), do: [{ funds: { amount: e.value } }] });
      else if (e.kind === 'income') prep.push({ when: 'income', if: guard(e.tier), do: [{ funds: { amount: e.value } }] });
      else if (e.kind === 'layers') prep.push({ when: 'roundStart', if: guard(e.tier), do: [{ layers: { amount: e.value, bond: id } }] });
      else if (e.kind === 'item') prep.push({ when: 'roundStart', if: { ...guard(e.tier), round: e.round }, do: [{ gainItem: { item: e.item } }] });
    }
    if (b.icon?.ref) {
      if (tables.icons?.[b.icon.ref]) icons[id] = { ref: b.icon.ref };
      else warnings.push({ bond: b.key, section: 'basic', message: `这份原版里没有图标「${b.icon.ref}」，盟约会用默认图标。` });
    } else if (b.icon?.png) {
      const rel = `assets/bonds/${b.key}.png`;
      icons[id] = rel;
      pngs[rel] = b.icon.png;
    }
  }
  const operators = [...traits].map(([charId, t]) => ({ op: 1, charId, trait: { desc: t.lines.join('\n'), dsl: { dsl: 1, talents: t.talents } } }));
  const dsl = prep.length ? { dsl: 1, pluginId: project.pluginId, meta: { key: `effect:${project.pluginId}:bonds`, on: prep } } : null;
  const hasScript = script.summons.length > 0 || script.winds.length > 0;
  return { entries, ops, operators, dsl, icons, pngs, problems, warnings, script: hasScript ? script : null };
}

/** 在工程里新建 / 修改 / 删除新盟约（返回新的工程对象）。 */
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
