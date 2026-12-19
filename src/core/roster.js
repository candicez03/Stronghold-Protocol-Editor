// 商店和自选：该版本的商店中有哪些干员、自选编队可以选择哪些干员（浏览器和服务器共用，不读取文件）。
//
// 原版的数据（docs/DATA.md §18、shared/plugins/validate.js）：
//   - 商店：chess.json 中非自选、非精英、未隐藏（isHidden）的棋子。撤下一名干员 = 给其普通棋子设置 isHidden。
//   - 自选：backups.json 的 diy.ownedPool（干员 id 列表），每名干员在 backups.units 中需要有完整资料（各练度的形态）。
//     修改自选池 = 整体替换该列表；只能放入该版本原本就有完整资料的干员（diy.operators 中的干员）。
//   - 加入商店：该版本商店中没有、但其他版本商店中有的干员（例如第三期中只能自选的能天使），参照该版本的棋子新建一对
//     （chess_x_<命名空间>_<干员>_a / _b，add 补丁），练度参照该版本同阶的商店干员；做成“特许”棋子（PRESET，
//     原版要求其补位为自身），因此不需要另找补位干员。数值、技能等照抄来源版本的官方记录（插件中会带上这些数据）。
//     其召唤物（例如新约能天使的标记）在该版本的 tokens.json 中不存在时也一并照抄，并改名到插件的命名空间
//     （token_x_<命名空间>_<原名>，原版只允许插件新建自身命名空间中的记录），棋子和召唤物中互相引用的 id 一并修改。
//
//   - 自选资料：该版本没有某名干员的完整资料（backups.units 中各练度的形态）时，参照其他版本补全（merge 补丁，
//     干员 id 不变）：其他版本有其自选资料时照抄（缺少自选格子所需的练度时使用最接近的练度），只有商店棋子时参照
//     普通 / 精锐棋子生成（自选格子均为精二，商店棋子的练度通常较低，数值会偏低）。带召唤物的干员无法处理：
//     自选的召唤物需要为每个练度单独提供资料（backups.tokens 的 variants）。
//   - 所有版本的商店中都没有、只有自选资料的干员（例如第三期的六星）加入商店：参照其自选形态生成一对棋子，
//     练度参照该版本同阶的商店干员（没有完全相同的练度时使用最接近的），没有特质（garrisonIds 为空），技能默认为最后一个。
//
//   - 商店阶级：普通和精锐棋子的 tier（两者必须一致）。修改阶级时，售价和出售价随之换成该版本同阶干员的价格；
//     官方干员的练度和属性不变，加入商店的干员按新阶级的练度生成。
//   - 一名干员不能同时在商店和自选中（官方数据中也没有这种干员）：加入一边时从另一边移除。
//
// 工程中只记录与官方不同的设置：roster.shop[charId] = true（加入商店）/ false（从商店撤下），diy 同理；
// roster.tier[charId] = 1…6（商店阶级）。

/** @typedef {{ shop: Record<string, boolean>, diy: Record<string, boolean>, tier: Record<string, number> }} Roster */

/** 商店和自选两边的名称，以及无法放入这一边的原因。 */
export const SIDE_LABEL = Object.freeze({ shop: '商店', diy: '自选' });
export const SIDE_BLOCK = Object.freeze({
  shop: '所有一期都没有这名干员的商店棋子和自选资料，无法放入商店',
  diy: '所有一期都没有这名干员的完整资料，无法放入自选',
});

export const MAX_TIER = 6;
const okKey = (k) => /^[A-Za-z0-9_-]{1,64}$/.test(k);
const okTier = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_TIER;

/** @returns {Roster} */
export function normalizeRoster(r) {
  const pick = (m, ok) => Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).filter(([k, v]) => okKey(k) && ok(v)));
  const bool = (v) => typeof v === 'boolean';
  return { shop: pick(r?.shop, bool), diy: pick(r?.diy, bool), tier: pick(r?.tier, okTier) };
}

export const rosterUsed = (r) => !!r && ['shop', 'diy', 'tier'].some((k) => Object.keys(r[k] ?? {}).length > 0);

/**
 * 修改工程的商店和自选。patch：{ shop: { charId: true | false | null }, diy: …, tier: { charId: 1…6 | null } }，null 表示恢复官方。
 * 与官方相同的设置不记录。加入商店的干员会从自选中移除，反之亦然。
 * @param {any} project @param {{ shop?: Record<string, boolean|null>, diy?: Record<string, boolean|null>, tier?: Record<string, number|null> }} patch
 * @param {{ inShop: (charId: string) => boolean, inPool: (charId: string) => boolean, tierOf?: (charId: string) => number | null }} official
 *   官方的商店、自选池和商店阶级（只在其他版本出现的干员按该版本的阶级）
 */
export function setRoster(project, patch, official) {
  const r = normalizeRoster(project.roster);
  const sides = /** @type {const} */ ([['shop', official.inShop], ['diy', official.inPool]]);
  const set = (side, isOfficial, c, v) => {
    if (v === null || v === isOfficial(c)) delete r[side][c];
    else if (typeof v === 'boolean') r[side][c] = v;
  };
  for (const [side, isOfficial] of sides) {
    for (const [c, v] of Object.entries(patch?.[side] ?? {})) set(side, isOfficial, c, v);
  }
  // 不能两边都有：以本次开启的一边为准，关闭另一边
  const on = (side, isOfficial, c) => r[side][c] ?? isOfficial(c);
  for (const [side, isOfficial] of sides) {
    const [other, otherOfficial] = sides.find(([s]) => s !== side);
    for (const c of Object.keys(patch?.[side] ?? {})) {
      if (on(side, isOfficial, c) && on(other, otherOfficial, c)) set(other, otherOfficial, c, false);
    }
  }
  for (const [c, v] of Object.entries(patch?.tier ?? {})) {
    if (v === null || v === official.tierOf?.(c)) delete r.tier[c];
    else if (okTier(v)) r.tier[c] = v;
  }
  const next = { ...project, updatedAt: new Date().toISOString() };
  if (rosterUsed(r)) next.roster = r;
  else delete next.roster;
  return next;
}

/** 普通棋子（商店中出售的棋子）：非自选、非精英、未隐藏、可见。 */
export const isShopRecord = (r) => !!r && !r.isDiy && !r.isGolden && !r.isHidden && r.visible !== false && !!r.charId && Number.isInteger(r.tier);

/** 插件中新建的棋子 id。 */
export function rosterChessIds(pluginId, charId) {
  const ns = String(pluginId).replace(/-/g, '_');
  const slug = String(charId).replace(/^char_/, '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40);
  return { normal: `chess_x_${ns}_${slug}_a`, elite: `chess_x_${ns}_${slug}_b` };
}

/** 复制一份记录，把其中等于 remap 某个键的字符串（值和对象的键）替换为新的 id。 */
function renameIds(value, remap) {
  if (typeof value === 'string') return Object.hasOwn(remap, value) ? remap[value] : value;
  if (Array.isArray(value)) return value.map((v) => renameIds(v, remap));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [Object.hasOwn(remap, k) ? remap[k] : k, renameIds(v, remap)]));
  return value;
}

/** 该版本某一阶商店棋子最常见的售价和出售价（普通或精英）。 */
function tierPrices(chess, tier, golden) {
  const count = new Map();
  for (const r of Object.values(chess)) {
    if (r.isDiy || !!r.isGolden !== golden || r.tier !== tier || !Number.isFinite(r.price)) continue;
    const k = `${r.price}/${r.sellPrice}`;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const best = [...count].sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const [price, sellPrice] = best[0].split('/').map(Number);
  return { price, ...(Number.isFinite(sellPrice) ? { sellPrice } : {}) };
}

/** 盟约自身的成员名单（局内盟约弹窗按其绘制头像）也需要包含新棋子，否则盟约可以激活，弹窗中却没有该干员。 */
function appendMembers(bonds, officialBonds, list, chessId, ops) {
  for (const b of list ?? []) {
    const rec = bonds?.[b];
    if (!rec) continue;
    const next = { ...rec };
    for (const field of ['members', 'visibleMembers']) {
      if (!Array.isArray(rec[field]) || rec[field].includes(chessId)) continue;
      next[field] = [...rec[field], chessId];
      ops.push({ op: 'append', file: 'bonds', id: b, path: [field], value: [chessId] });
    }
    if (bonds === officialBonds) bonds = { ...officialBonds };
    bonds[b] = next;
  }
  return bonds;
}

const statusKey = (s) => (s ? `${s.phase}/${s.level}/${s.skillLevel}/${s.equipLevel}` : '');

/** 该版本某一阶商店棋子最常见的练度（普通或精英）。 */
function tierStatus(chess, tier, golden) {
  const count = new Map();
  for (const r of Object.values(chess)) {
    if (r.isDiy || !!r.isGolden !== golden || r.tier !== tier || !r.status) continue;
    const k = JSON.stringify(r.status);
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const best = [...count].sort((a, b) => b[1] - a[1])[0];
  return best ? JSON.parse(best[0]) : null;
}

/** 自选格子所需的练度（普通、精锐），去除重复。 */
function diyStatuses(official) {
  const slots = official.backups?.diy?.slots ?? {};
  const out = new Map();
  for (const [id, s] of Object.entries(slots)) for (const c of [official.chess[id], official.chess[s.goldenId]]) if (c?.status) out.set(statusKey(c.status), c.status);
  return [...out.values()];
}

/** 与指定练度最接近的形态：依次比较模组、精英阶段、等级、技能等级。 */
function nearestForm(forms, st) {
  const score = (f) => ((f.status.equipLevel > 0) === (st.equipLevel > 0) ? 0 : 10000) + Math.abs(f.status.phase - st.phase) * 1000
    + Math.abs(f.status.level - st.level) + Math.abs(f.status.skillLevel - st.skillLevel) * 10;
  return Object.values(forms ?? {}).filter((f) => f?.status).sort((a, b) => score(a) - score(b))[0] ?? null;
}

/** 该形态是否召唤单位（自选的召唤物需要为每个练度单独提供资料，编辑器无法处理）。 */
const summonsIn = (f) => (f?.tokens?.length ?? 0) > 0 || (f?.skills ?? []).some((x) => x?.overrideTokenKey) || (f?.talents ?? []).some((t) => t?.tokenKey);

const stripDefault = (list) => (list ?? []).map(({ isDefault, ...x }) => structuredClone(x));

/** 参照一枚商店棋子生成一个自选形态（精锐棋子使用不含模组加成的底数）。 */
function formFromChess(rec, status) {
  return {
    status: structuredClone(status),
    stats: structuredClone(rec.statsBase ?? rec.stats),
    immunities: structuredClone(rec.immunities ?? {}),
    rangeId: rec.rangeId ?? null,
    rangeGrid: structuredClone(rec.rangeGrid ?? []),
    dmgType: rec.dmgType,
    attackKind: rec.attackKind,
    projectile: rec.projectile,
    canHitFly: rec.canHitFly,
    targetPriority: rec.targetPriority ?? null,
    trait: structuredClone(rec.traitBase ?? rec.trait),
    skills: stripDefault(rec.skills),
    talents: structuredClone(rec.talentsBase ?? rec.talents ?? []),
    displayTokens: [],
    tokens: [],
    modules: status.equipLevel > 0 ? stripDefault(rec.modules) : [],
    ...(rec.potDown ? { potDown: structuredClone(rec.potDown) } : {}),
  };
}

/**
 * 补全该版本的自选资料。unitSrc：其他版本该干员的自选资料；shopSrc：其他版本商店中的一对棋子。
 * @returns {{ unit: any, operator: any, from: string, exact: boolean } | { problem: string }}
 */
export function diyUnitFor(charId, statuses, { unitSrc, shopSrc, bondOk, fallbackBond = null }) {
  // 自选干员至少属于一个盟约（原版的自选干员没有阵营盟约时为“协防”）
  const keep = (list) => { const b = (list ?? []).filter(bondOk); return b.length || !fallbackBond ? b : [fallbackBond]; };
  if (unitSrc?.unit?.forms) {
    const forms = {};
    let exact = true;
    for (const st of statuses) {
      const k = statusKey(st);
      const f = unitSrc.unit.forms[k] ?? nearestForm(unitSrc.unit.forms, st);
      if (!f) return { problem: 'no-form' };
      if (!unitSrc.unit.forms[k]) exact = false;
      if (summonsIn(f)) return { problem: 'summons' };
      forms[k] = { ...structuredClone(f), status: structuredClone(st) };
    }
    const op = unitSrc.operator ?? {};
    return {
      unit: { ...structuredClone(unitSrc.unit), charId, forms },
      operator: { ...structuredClone(op), obtainable: true, bonds: keep(op.bonds) },
      from: unitSrc.label,
      exact,
    };
  }
  if (shopSrc?.normal && shopSrc?.elite) {
    const { normal: n, elite: e } = shopSrc;
    if ((n.tokens ?? []).length || (e.tokens ?? []).length || summonsIn(n) || summonsIn(e)) return { problem: 'summons' };
    const forms = {};
    for (const st of statuses) forms[statusKey(st)] = formFromChess(st.equipLevel > 0 ? e : n, st);
    const a = n.assets ?? {};
    const ea = e.assets ?? {};
    const unit = {
      charId, name: n.name, appellation: n.appellation ?? n.name, rarity: n.rarity, profession: n.profession,
      subProfessionId: n.subProfessionId, subProfessionName: n.subProfessionName ?? '', position: n.position, nationId: n.nationId ?? null,
      isNotObtainable: false,
      assets: { avatar: a.avatar, avatarGolden: ea.avatar ?? a.avatar, portrait: a.portrait, portraitGolden: ea.portrait ?? a.portrait, spine: a.spine,
        ...(ea.spine && ea.spine !== a.spine ? { spineGolden: ea.spine } : {}), subProfIcon: a.subProfIcon },
      moduleNames: Object.fromEntries((e.modules ?? []).map((m) => [m.uniEquipId, { name: m.name, typeName: m.typeName }])),
      standsIn: [],
      forms,
    };
    const operator = { name: n.name, rarity: n.rarity, profession: n.profession, subProfessionId: n.subProfessionId, obtainable: true,
      powers: n.nationId ? [n.nationId] : [], bonds: keep(n.bonds) };
    return { unit, operator, from: shopSrc.label, exact: false };
  }
  return { problem: 'none' };
}

/**
 * 参照自选资料生成一对商店棋子（所有版本的商店中都没有该干员时）。
 * @returns {{ normal: any, elite: any, exact: boolean } | { problem: string }}
 */
function chessFromUnit(charId, unitSrc, { ids, tier, official, bondOk }) {
  const unit = unitSrc.unit;
  let exact = true;
  const make = (golden) => {
    const status = tierStatus(official.chess, tier, golden);
    if (!status) return null;
    const f = unit.forms?.[statusKey(status)] ?? nearestForm(unit.forms, status);
    if (!f) return null;
    if (!unit.forms?.[statusKey(status)]) exact = false;
    if (summonsIn(f)) return 'summons';
    const skills = stripDefault(f.skills);
    const idx = skills.length ? skills[skills.length - 1].index : 0;
    const skill = skills.find((x) => x.index === idx) ?? null;
    const a = unit.assets ?? {};
    const peer = Object.values(official.chess).find((x) => !x.isDiy && !x.isGolden && x.tier === tier);
    const rec = {
      chessId: golden ? ids.elite : ids.normal, baseId: ids.normal, goldenId: ids.elite, isGolden: golden, tier,
      identifier: 10000, isHidden: false, isDiy: false, visible: true, chessType: 'PRESET',
      backup: { charId, tmplId: null, skillIndex: idx, uniEquipId: null, potRank: 0 }, shopSortId: 10000,
      charId, name: unit.name, appellation: unit.appellation ?? unit.name, rarity: unit.rarity, profession: unit.profession,
      subProfessionId: unit.subProfessionId, subProfessionName: unit.subProfessionName ?? '', position: unit.position, nationId: unit.nationId ?? null,
      bonds: (unitSrc.operator?.bonds ?? []).filter(bondOk), garrisonIds: [],
      ...tierPrices(official.chess, tier, golden),
      upgradeNum: golden ? 0 : peer?.upgradeNum ?? 3, upgradeChessId: golden ? null : ids.elite,
      status: structuredClone(status),
      stats: structuredClone(f.stats), immunities: structuredClone(f.immunities ?? {}), rangeId: f.rangeId ?? null, rangeGrid: structuredClone(f.rangeGrid ?? []),
      dmgType: f.dmgType, attackKind: f.attackKind, projectile: f.projectile, canHitFly: f.canHitFly, targetPriority: f.targetPriority ?? null,
      ...(f.placeOnRanged === true ? { placeOnRanged: true } : {}),
      trait: structuredClone(f.trait), skill: skill ? { ...skill } : null, talents: structuredClone(f.talents ?? []), tokens: [],
      module: status.equipLevel > 0 ? { id: null, name: null, type: null, level: status.equipLevel, active: false } : null,
      assets: { avatar: golden ? a.avatarGolden ?? a.avatar : a.avatar, portrait: golden ? a.portraitGolden ?? a.portrait : a.portrait,
        spine: golden ? a.spineGolden ?? a.spine : a.spine, skillIcon: skill?.iconId ?? null, subProfIcon: a.subProfIcon },
      skills: skills.map((x) => ({ ...x, isDefault: x.index === idx })),
      ...(f.potDown ? { potDown: structuredClone(f.potDown) } : {}),
    };
    if (golden && status.equipLevel > 0) {
      rec.statsBase = structuredClone(f.stats);
      rec.traitBase = structuredClone(f.trait);
      rec.talentsBase = structuredClone(f.talents ?? []);
      rec.modules = stripDefault(f.modules).map((m) => ({ ...m, isDefault: false }));
    }
    return rec;
  };
  const normal = make(false);
  const elite = make(true);
  if (normal === 'summons' || elite === 'summons') return { problem: 'summons' };
  if (!normal || !elite) return { problem: 'tier' };
  return { normal, elite, exact };
}

/**
 * 把工程的商店和自选设置应用到该版本的官方数据上。
 * @param {any} project
 * @param {{ chess: Record<string, any>, backups: any, bonds: Record<string, any>, garrisons?: Record<string, any>, tokens?: Record<string, any> }} official 该版本的官方数据
 * @param {(charId: string) => { version: string, label: string, normal: any, elite: any, tokens?: Record<string, any> } | null} sourceOf
 *   其他版本商店中该干员的一对棋子（加入商店时参照）
 * @param {(charId: string) => { label: string, unit: any, operator: any } | null} [unitOf]
 *   该干员的自选资料（优先使用该版本的，没有时查找其他版本）：补全自选资料、参照其生成商店棋子时使用
 * @param {{ aliasOf?: (charId: string) => string }} [opts] 补全的自选资料在插件中使用的干员 id（导出时为插件命名空间中的
 *   char_x_…，原版不允许插件用官方 id 新建；在编辑器中显示时为官方 id）
 * @returns {{ chess: Record<string, any>, backups: any, tokens: Record<string, any> | undefined, bonds: Record<string, any> | undefined, ops: any[], problems: { charId: string, side: string, message: string }[],
 *   warnings: { charId: string, side: string, message: string }[], added: Record<string, { normal: string, elite: string, from: string }> }}
 */
export function applyRoster(project, official, sourceOf, unitOf = () => null, { aliasOf = (c) => c } = {}) {
  const r = normalizeRoster(project.roster);
  const problems = [];
  const warnings = [];
  const ops = [];
  /** @type {Record<string, { normal: string, elite: string, from: string }>} */
  const added = {};
  if (!rosterUsed(r)) return { chess: official.chess, backups: official.backups, tokens: official.tokens, bonds: official.bonds, ops, problems, warnings, added };
  const chess = { ...official.chess };
  let tokens = official.tokens;
  let bonds = official.bonds;
  const ns = String(project.pluginId).replace(/-/g, '_');
  const diy = official.backups?.diy ?? {};
  const units = official.backups?.units ?? {};
  const shopNow = (c) => Object.values(official.chess).some((x) => isShopRecord(x) && x.charId === c);
  const nameOf = (c) => Object.values(official.chess).find((x) => x.charId === c)?.name ?? diy.operators?.[c]?.name ?? sourceOf(c)?.normal?.name ?? unitOf(c)?.unit?.name ?? c;

  for (const [c, on] of Object.entries(r.shop)) {
    if (!on) {
      const ids = Object.values(official.chess).filter((x) => isShopRecord(x) && x.charId === c).map((x) => x.chessId);
      if (!ids.length) {
        warnings.push({ charId: c, side: 'shop', message: `“${nameOf(c)}”本来就不在这一期的商店中，撤下设置无效。` });
        continue;
      }
      for (const id of ids) {
        chess[id] = { ...chess[id], isHidden: true };
        ops.push({ op: 'set', file: 'chess', id, path: ['isHidden'], value: true });
      }
      continue;
    }
    if (shopNow(c)) continue;
    const src = sourceOf(c);
    const ids = rosterChessIds(project.pluginId, c);
    if (!src) {
      // 所有版本的商店中都没有：参照自选资料生成
      const u = unitOf(c);
      const tier = r.tier[c] ?? Math.min(MAX_TIER, Math.max(1, Number(u?.unit?.rarity) || 1));
      const made = u ? chessFromUnit(c, u, { ids, tier, official, bondOk: (b) => !!official.bonds[b] }) : { problem: 'none' };
      if (made.problem) {
        problems.push({ charId: c, side: 'shop', message: made.problem === 'summons' ? `“${nameOf(c)}”带有召唤物，编辑器暂时无法制作它的商店棋子（只有自选资料）。`
          : made.problem === 'tier' ? `这一期的商店没有 ${tier} 阶干员，“${nameOf(c)}”无法加入商店。`
          : `“${nameOf(c)}”在所有一期中都没有资料，编辑器无法获取它的数据，因此无法加入商店。` });
        continue;
      }
      chess[ids.normal] = made.normal;
      chess[ids.elite] = made.elite;
      ops.push({ op: 'add', file: 'chess', id: ids.normal, value: made.normal }, { op: 'add', file: 'chess', id: ids.elite, value: made.elite });
      bonds = appendMembers(bonds, official.bonds, made.normal.bonds, ids.normal, ops);
      warnings.push({ charId: c, side: 'shop', message: `“${nameOf(c)}”不在任何一期的商店中，已按${u.label}的自选资料制作商店棋子：${tier} 阶，没有特质，使用最后一个技能${made.exact ? '' : '，数值取最接近的练度（可能偏高或偏低）'}。` });
      added[c] = { ...ids, from: `${u.label}的自选` };
      continue;
    }
    // 召唤物：该版本没有的，从来源版本照抄并改名
    const need = [...new Set([...(src.normal.tokens ?? []), ...(src.elite.tokens ?? [])])].filter((t) => !tokens?.[t]);
    const lost = need.filter((t) => !src.tokens?.[t]);
    if (lost.length) {
      problems.push({ charId: c, side: 'shop', message: `“${nameOf(c)}”的召唤物（${lost.join('、')}）这一期和${src.label}都找不到，加不进商店。` });
      continue;
    }
    /** 照抄的记录中需要替换的 id：来源版本的棋子 → 新棋子，召唤物 → 改名后的召唤物 */
    const remap = { [src.normal.chessId]: ids.normal, [src.elite.chessId]: ids.elite, ...Object.fromEntries(need.map((t) => [t, `token_x_${ns}_${t.replace(/^token_/, '')}`.slice(0, 64)])) };
    const tier = r.tier[c] ?? src.normal.tier;
    const make = (rec, id, golden) => {
      const status = tierStatus(official.chess, tier, golden);
      if (!status) return null;
      // 该版本有该干员这一练度的资料（例如它是该版本的自选干员）：使用该版本的属性
      const form = units[c]?.forms?.[statusKey(status)];
      const out = {
        ...renameIds(rec, remap),
        chessId: id,
        baseId: remap[rec.baseId] ?? ids.normal,
        goldenId: remap[rec.goldenId] ?? (golden ? null : ids.elite),
        upgradeChessId: rec.upgradeChessId ? remap[rec.upgradeChessId] ?? ids.elite : rec.upgradeChessId ?? null,
        isGolden: golden,
        isDiy: false,
        isHidden: false,
        visible: true,
        chessType: 'PRESET',
        backup: { ...(rec.backup ?? {}), charId: c, tmplId: null },
        tier,
        ...tierPrices(official.chess, tier, golden),
        status,
        bonds: (rec.bonds ?? []).filter((b) => official.bonds[b]),
        garrisonIds: (rec.garrisonIds ?? []).filter((g) => official.garrisons?.[g]),
      };
      if (form?.stats) out.stats = structuredClone(form.stats);
      return out;
    };
    const normal = make(src.normal, ids.normal, false);
    const elite = make(src.elite, ids.elite, true);
    if (!normal || !elite) {
      problems.push({ charId: c, side: 'shop', message: `这一期的商店没有 ${tier} 阶干员，“${nameOf(c)}”无法加入商店。` });
      continue;
    }
    chess[ids.normal] = normal;
    chess[ids.elite] = elite;
    ops.push({ op: 'add', file: 'chess', id: ids.normal, value: normal }, { op: 'add', file: 'chess', id: ids.elite, value: elite });
    bonds = appendMembers(bonds, official.bonds, normal.bonds, ids.normal, ops);
    for (const t of need) {
      if (tokens === official.tokens) tokens = { ...official.tokens };
      const id = remap[t];
      tokens[id] = renameIds(src.tokens[t], remap);
      ops.push({ op: 'add', file: 'tokens', id, value: tokens[id] });
    }
    added[c] = { ...ids, from: src.label };
  }

  // 官方商店干员修改阶级：普通和精锐一起修改，售价换成该版本同阶的价格
  for (const [c, tier] of Object.entries(r.tier)) {
    if (added[c]) continue;
    const pieces = Object.values(chess).filter((x) => !x.isDiy && x.charId === c);
    if (!pieces.some((x) => isShopRecord(x))) {
      warnings.push({ charId: c, side: 'tier', message: `“${nameOf(c)}”不在这一期的商店中，商店阶级设置无效。` });
      continue;
    }
    if (pieces.every((x) => x.tier === tier)) continue;
    const prices = [false, true].map((golden) => tierPrices(official.chess, tier, golden));
    if (!prices[0] || !prices[1]) {
      problems.push({ charId: c, side: 'tier', message: `这一期的商店没有 ${tier} 阶干员，“${nameOf(c)}”改不成 ${tier} 阶。` });
      continue;
    }
    for (const x of pieces) {
      const set = { tier, ...prices[x.isGolden ? 1 : 0] };
      chess[x.chessId] = { ...chess[x.chessId], ...set };
      for (const [k, v] of Object.entries(set)) ops.push({ op: 'set', file: 'chess', id: x.chessId, path: [k], value: v });
    }
  }

  let backups = official.backups;
  const pool = Array.isArray(diy.ownedPool) ? diy.ownedPool : [];
  const want = new Set(pool);
  const newUnits = {};
  const newOps = {};
  for (const [c, on] of Object.entries(r.diy)) {
    if (!on) {
      want.delete(c);
      continue;
    }
    if (!diy.operators?.[c] || !units[c]) {
      // 该版本没有其自选资料：参照其他版本补全
      const id = aliasOf(c);
      const made = diyUnitFor(id, diyStatuses(official), { unitSrc: unitOf(c), shopSrc: sourceOf(c), bondOk: (b) => !!official.bonds[b], fallbackBond: official.bonds.emptyShip ? 'emptyShip' : null });
      if (made.problem) {
        problems.push({ charId: c, side: 'diy', message: made.problem === 'summons' ? `“${nameOf(c)}”带有召唤物，编辑器暂时无法补全它的自选资料（自选的召唤物每个练度需要单独一份资料）。`
          : `“${nameOf(c)}”在所有一期中都没有完整资料，编辑器无法补全它的自选资料。` });
        continue;
      }
      newUnits[id] = made.unit;
      newOps[id] = made.operator;
      warnings.push({ charId: c, side: 'diy', message: made.exact ? `这一期没有“${nameOf(c)}”的自选资料，已按${made.from}补全。`
        : `这一期没有“${nameOf(c)}”的自选资料，已按${made.from}补全。那一期没有自选格子需要的练度，数值取最接近的练度（可能偏低）。` });
      want.add(id);
      continue;
    }
    want.add(c);
  }
  // 一名干员不能同时在商店和自选中：在商店中的从自选中移除（编辑器修改设置时已保证，此处处理旧工程）
  const inShop = new Set(Object.values(chess).filter(isShopRecord).map((x) => x.charId));
  for (const c of [...want]) {
    if (!inShop.has(c)) continue;
    want.delete(c);
    if (r.diy[c] === true) warnings.push({ charId: c, side: 'diy', message: `“${nameOf(c)}”在商店中，不能同时自选，已从自选中移除。` });
  }
  const nextPool = [...pool.filter((c) => want.has(c)), ...[...want].filter((c) => !pool.includes(c))];
  for (const c of Object.keys(newUnits)) if (!want.has(c)) { delete newUnits[c]; delete newOps[c]; }
  if (Object.keys(newUnits).length) {
    backups = { ...official.backups, units: { ...units, ...newUnits }, diy: { ...diy, operators: { ...(diy.operators ?? {}), ...newOps } } };
    ops.push({ op: 'merge', file: 'backups', path: ['units'], value: newUnits }, { op: 'merge', file: 'backups', path: ['diy', 'operators'], value: newOps });
  }
  if (JSON.stringify(nextPool) !== JSON.stringify(pool)) {
    backups = { ...backups, diy: { ...(backups.diy ?? diy), ownedPool: nextPool } };
    ops.push({ op: 'set', file: 'backups', path: ['diy', 'ownedPool'], value: nextPool });
  }
  return { chess, backups, tokens, bonds, ops, problems, warnings, added };
}

/**
 * 把一名干员在工程中所有盟约的成员名单里换到另一边（商店 ⇄ 自选）：新盟约的 members / diyMembers，
 * 以及官方盟约中由插件加入的成员。干员属于商店还是自选是整个工程的设置，因此所有盟约一起更换。
 * @param {any} project @param {string} charId @param {'shop' | 'diy'} to
 * @returns {{ project: any, moved: { bond: string, isNew: boolean }[] }} moved：已更换的盟约（新盟约的 key，官方盟约的 id）
 */
export function moveMemberSide(project, charId, to) {
  const [from, into] = to === 'diy' ? ['members', 'diyMembers'] : ['diyMembers', 'members'];
  const moved = [];
  const swap = (x) => {
    if (!(x[from] ?? []).includes(charId)) return x;
    return { ...x, [from]: x[from].filter((c) => c !== charId), [into]: [...new Set([...(x[into] ?? []), charId])] };
  };
  const bonds = (project.bonds ?? []).map((b) => {
    const next = swap(b);
    if (next !== b) moved.push({ bond: b.key, isNew: true });
    return next;
  });
  // 官方盟约中被移出的官方成员也一起换边
  const [lFrom, lInto] = to === 'diy' ? ['leave', 'diyLeave'] : ['diyLeave', 'leave'];
  const swapLeave = (x) => {
    if (!(x[lFrom] ?? []).includes(charId)) return x;
    return { ...x, [lFrom]: x[lFrom].filter((c) => c !== charId), [lInto]: [...new Set([...(x[lInto] ?? []), charId])] };
  };
  const joins = (project.joins ?? []).map((j) => {
    const next = swapLeave(swap(j));
    if (next !== j) moved.push({ bond: j.bond, isNew: false });
    return next;
  });
  if (!moved.length) return { project, moved };
  return { project: { ...project, ...(project.bonds ? { bonds } : {}), ...(project.joins ? { joins } : {}), updatedAt: new Date().toISOString() }, moved };
}
