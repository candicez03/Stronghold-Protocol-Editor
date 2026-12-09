// 商店和自选：这一期的商店里有哪些干员、自选编队能选哪些干员（浏览器和服务器共用，不读文件）。
//
// 原版的数据（docs/DATA.md §18、shared/plugins/validate.js）：
//   - 商店：chess.json 里不是自选、不是精英、没隐藏（isHidden）的棋子。撤下一名干员 = 给它的普通棋子打上 isHidden。
//   - 自选：backups.json 的 diy.ownedPool（干员 id 的列表），每名干员在 backups.units 里要有完整资料（各练度的形态）。
//     改自选池 = 整个替换这个列表；只能放这一期本来就有完整资料的干员（diy.operators 里的）。
//   - 加进商店：这一期商店里没有、但别的期商店里有的干员（例如第三期里只能自选的能天使），照着那一期的棋子新建一对
//     （chess_x_<命名空间>_<干员>_a / _b，add 补丁），练度按这一期同阶的商店干员；做成「特许」棋子（PRESET，
//     原版要求它的补位是自己），这样不需要另找补位干员。数值、技能等照抄那一期的官方记录（插件里会带这些数据）。
//     它的召唤物（例如新约能天使的标记）这一期的 tokens.json 里没有时也照抄过来，改名到插件的命名空间
//     （token_x_<命名空间>_<原来的名字>，原版只许插件新建自己命名空间里的记录），棋子和召唤物里互相引用的 id 一起改。
//
//   - 商店阶级：普通和精锐棋子的 tier（两个必须一样）。改阶级时售价、出售价跟着换成这一期同阶干员的价格；
//     官方干员的练度和属性不变，加进商店的干员按新阶级的练度做。
//   - 一名干员不能同时在商店和自选里（官方数据里也没有这种干员）：加进一边就从另一边去掉。
//
// 工程里只记和官方不同的地方：roster.shop[charId] = true（加进商店）/ false（从商店撤下），diy 同理；
// roster.tier[charId] = 1…6（商店阶级）。

/** @typedef {{ shop: Record<string, boolean>, diy: Record<string, boolean>, tier: Record<string, number> }} Roster */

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
 * 改工程的商店和自选。patch：{ shop: { charId: true | false | null }, diy: …, tier: { charId: 1…6 | null } }，null 表示恢复官方。
 * 和官方一样的设置不记。加进商店的干员会从自选里去掉，反过来也一样。
 * @param {any} project @param {{ shop?: Record<string, boolean|null>, diy?: Record<string, boolean|null>, tier?: Record<string, number|null> }} patch
 * @param {{ inShop: (charId: string) => boolean, inPool: (charId: string) => boolean, tierOf?: (charId: string) => number | null }} official
 *   官方的商店、自选池和商店阶级（别的期才有的干员按那一期的阶级）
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
  // 不能两边都有：这次打开的那一边算数，另一边关掉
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

/** 普通棋子（商店里卖的那一个）：不是自选、不是精英、没隐藏、看得见。 */
export const isShopRecord = (r) => !!r && !r.isDiy && !r.isGolden && !r.isHidden && r.visible !== false && !!r.charId && Number.isInteger(r.tier);

/** 插件里新建的棋子 id。 */
export function rosterChessIds(pluginId, charId) {
  const ns = String(pluginId).replace(/-/g, '_');
  const slug = String(charId).replace(/^char_/, '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40);
  return { normal: `chess_x_${ns}_${slug}_a`, elite: `chess_x_${ns}_${slug}_b` };
}

/** 复制一份记录，把里面等于 remap 某个键的字符串（值和对象的键）换成新的 id。 */
function renameIds(value, remap) {
  if (typeof value === 'string') return Object.hasOwn(remap, value) ? remap[value] : value;
  if (Array.isArray(value)) return value.map((v) => renameIds(v, remap));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [Object.hasOwn(remap, k) ? remap[k] : k, renameIds(v, remap)]));
  return value;
}

/** 这一期某一阶商店棋子最常见的售价和出售价（普通或精英）。 */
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

const statusKey = (s) => (s ? `${s.phase}/${s.level}/${s.skillLevel}/${s.equipLevel}` : '');

/** 这一期某一阶商店棋子最常见的练度（普通或精英）。 */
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

/**
 * 把工程的商店和自选设置用到这一期的官方数据上。
 * @param {any} project
 * @param {{ chess: Record<string, any>, backups: any, bonds: Record<string, any>, garrisons?: Record<string, any>, tokens?: Record<string, any> }} official 这一期的官方数据
 * @param {(charId: string) => { version: string, label: string, normal: any, elite: any, tokens?: Record<string, any> } | null} sourceOf
 *   别的期商店里这名干员的一对棋子（加进商店时照着做）
 * @returns {{ chess: Record<string, any>, backups: any, tokens: Record<string, any> | undefined, bonds: Record<string, any> | undefined, ops: any[], problems: { charId: string, side: string, message: string }[],
 *   warnings: { charId: string, side: string, message: string }[], added: Record<string, { normal: string, elite: string, from: string }> }}
 */
export function applyRoster(project, official, sourceOf) {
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
  const nameOf = (c) => Object.values(official.chess).find((x) => x.charId === c)?.name ?? diy.operators?.[c]?.name ?? sourceOf(c)?.normal?.name ?? c;

  for (const [c, on] of Object.entries(r.shop)) {
    if (!on) {
      const ids = Object.values(official.chess).filter((x) => isShopRecord(x) && x.charId === c).map((x) => x.chessId);
      if (!ids.length) {
        warnings.push({ charId: c, side: 'shop', message: `「${nameOf(c)}」本来就不在这一期的商店里，撤下的设置用不上。` });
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
    if (!src) {
      problems.push({ charId: c, side: 'shop', message: `「${nameOf(c)}」在哪一期的商店里都没有，编辑器不知道它的棋子数据，加不进商店。可以把它放进自选。` });
      continue;
    }
    const ids = rosterChessIds(project.pluginId, c);
    // 召唤物：这一期没有的，从那一期照抄并改名
    const need = [...new Set([...(src.normal.tokens ?? []), ...(src.elite.tokens ?? [])])].filter((t) => !tokens?.[t]);
    const lost = need.filter((t) => !src.tokens?.[t]);
    if (lost.length) {
      problems.push({ charId: c, side: 'shop', message: `「${nameOf(c)}」的召唤物（${lost.join('、')}）这一期和${src.label}都找不到，加不进商店。` });
      continue;
    }
    /** 照抄的记录里要换掉的 id：那一期的棋子 → 新棋子，召唤物 → 改名后的召唤物 */
    const remap = { [src.normal.chessId]: ids.normal, [src.elite.chessId]: ids.elite, ...Object.fromEntries(need.map((t) => [t, `token_x_${ns}_${t.replace(/^token_/, '')}`.slice(0, 64)])) };
    const tier = r.tier[c] ?? src.normal.tier;
    const make = (rec, id, golden) => {
      const status = tierStatus(official.chess, tier, golden);
      if (!status) return null;
      // 这一期有这名干员这个练度的资料（例如它是这一期的自选干员）：用这一期的属性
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
      problems.push({ charId: c, side: 'shop', message: `这一期的商店没有 ${tier} 阶干员，「${nameOf(c)}」加不进商店。` });
      continue;
    }
    chess[ids.normal] = normal;
    chess[ids.elite] = elite;
    ops.push({ op: 'add', file: 'chess', id: ids.normal, value: normal }, { op: 'add', file: 'chess', id: ids.elite, value: elite });
    // 盟约自己的成员名单（局内盟约弹窗按它画头像）也要有新棋子，不然能激活盟约、弹窗里却没有这名干员
    for (const b of normal.bonds) {
      const rec = bonds?.[b];
      if (!rec) continue;
      const next = { ...rec };
      for (const field of ['members', 'visibleMembers']) {
        if (!Array.isArray(rec[field]) || rec[field].includes(ids.normal)) continue;
        next[field] = [...rec[field], ids.normal];
        ops.push({ op: 'append', file: 'bonds', id: b, path: [field], value: [ids.normal] });
      }
      if (bonds === official.bonds) bonds = { ...official.bonds };
      bonds[b] = next;
    }
    for (const t of need) {
      if (tokens === official.tokens) tokens = { ...official.tokens };
      const id = remap[t];
      tokens[id] = renameIds(src.tokens[t], remap);
      ops.push({ op: 'add', file: 'tokens', id, value: tokens[id] });
    }
    added[c] = { ...ids, from: src.label };
  }

  // 官方商店干员改阶级：普通和精锐一起改，售价跟着换成这一期同阶的
  for (const [c, tier] of Object.entries(r.tier)) {
    if (added[c]) continue;
    const pieces = Object.values(chess).filter((x) => !x.isDiy && x.charId === c);
    if (!pieces.some((x) => isShopRecord(x))) {
      warnings.push({ charId: c, side: 'tier', message: `「${nameOf(c)}」不在这一期的商店里，商店阶级的设置用不上。` });
      continue;
    }
    if (pieces.every((x) => x.tier === tier)) continue;
    const prices = [false, true].map((golden) => tierPrices(official.chess, tier, golden));
    if (!prices[0] || !prices[1]) {
      problems.push({ charId: c, side: 'tier', message: `这一期的商店没有 ${tier} 阶干员，「${nameOf(c)}」改不成 ${tier} 阶。` });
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
  for (const [c, on] of Object.entries(r.diy)) {
    if (!on) {
      want.delete(c);
      continue;
    }
    if (!diy.operators?.[c] || !units[c]) {
      problems.push({ charId: c, side: 'diy', message: `这一期没有「${nameOf(c)}」的完整资料（各练度的技能、模组），原版不让它进自选。` });
      continue;
    }
    want.add(c);
  }
  // 一名干员不能同时在商店和自选里：在商店里的从自选里去掉（编辑器改设置时已经保证了，这里兜住旧工程）
  const inShop = new Set(Object.values(chess).filter(isShopRecord).map((x) => x.charId));
  for (const c of [...want]) {
    if (!inShop.has(c)) continue;
    want.delete(c);
    if (r.diy[c] === true) warnings.push({ charId: c, side: 'diy', message: `「${nameOf(c)}」在商店里，不能同时自选，已经从自选里去掉。` });
  }
  const nextPool = [...pool.filter((c) => want.has(c)), ...[...want].filter((c) => !pool.includes(c))];
  if (JSON.stringify(nextPool) !== JSON.stringify(pool)) {
    backups = { ...official.backups, diy: { ...diy, ownedPool: nextPool } };
    ops.push({ op: 'set', file: 'backups', path: ['diy', 'ownedPool'], value: nextPool });
  }
  return { chess, backups, tokens, bonds, ops, problems, warnings, added };
}

/**
 * 把一名干员在工程里所有盟约的成员名单里换到另一边（商店 ⇄ 自选）：新盟约的 members / diyMembers，
 * 官方盟约里插件加进去的成员同理。干员是商店还是自选是整个工程的事，所以每个盟约一起换。
 * @param {any} project @param {string} charId @param {'shop' | 'diy'} to
 * @returns {{ project: any, moved: { bond: string, isNew: boolean }[] }} moved：换了的盟约（新盟约的 key，官方盟约的 id）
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
  // 官方盟约里移出的官方成员也跟着换边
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
