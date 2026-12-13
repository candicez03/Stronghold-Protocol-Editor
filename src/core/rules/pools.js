// 原版的随机池（数据表 choices.json 中的 pools）。浏览器和服务器共用，纯函数。
//
// 官方说明只写“获得1个A或B，小概率获得C”，不写概率。概率由原版给这个池设的权重决定，
// “从说明文字读”按这里算出的概率填入积木“从几名（几件）中随机，有一定概率改为…”。

/**
 * @typedef {{ kind: 'item'|'chess', weights: [string, number][], golden: [string, number][] | null }} Pool
 *   weights：[装备 id 或干员 id, 权重]；golden：精锐特质使用的权重（没有时为 null）
 */

/**
 * 原版数据 → 编辑器使用的随机池（只取带权重的）。干员池中的棋子 id 换成干员 id。
 * @param {Record<string, any> | undefined} pools choices.json 的 pools
 * @param {(chessId: string) => string | null | undefined} charIdOf
 * @returns {Pool[]}
 */
export function poolList(pools, charIdOf) {
  const out = [];
  for (const p of Object.values(pools ?? {})) {
    if (!p || !Array.isArray(p.weighted) || !p.weighted.length) continue;
    const kind = p.kind === 'equip' ? 'item' : p.kind === 'chess' ? 'chess' : null;
    if (!kind) continue;
    const ids = p.weighted.map((x) => (kind === 'chess' ? charIdOf(String(x?.[0])) : String(x?.[0] ?? '')));
    if (ids.some((id) => !id)) continue;
    const weight = (w) => Math.max(0, Number(w) || 0);
    // 与原版 SERVER_POOL_EQUIP 相同：精锐的装备池在 goldenWeights 与 weighted 一样长时改用 goldenWeights；干员池不区分
    const golden = kind === 'item' && Array.isArray(p.goldenWeights) && p.goldenWeights.length === p.weighted.length
      ? p.goldenWeights.map((w, i) => [ids[i], weight(w)]) : null;
    out.push({ kind, weights: p.weighted.map((x, i) => [ids[i], weight(x[1])]), golden });
  }
  return out;
}

/**
 * “从 common 中随机，有一定概率改为从 rare 中随机”在原版中的概率（0–1，保留 4 位小数）。
 * 原版要有恰好由这些装备（干员）组成的池，common 之间、rare 之间权重相同，否则积木表达不了，返回 null。
 * 几个池给出不同的概率时也返回 null。
 * @param {Pool[] | undefined} list
 * @param {{ kind: 'item'|'chess', common: string[], rare: string[], elite?: boolean }} q
 * @returns {number | null}
 */
export function rareChance(list, { kind, common, rare, elite = false }) {
  const want = new Set([...common, ...rare]);
  if (!common.length || !rare.length || want.size !== common.length + rare.length) return null;
  const found = new Set();
  for (const p of list ?? []) {
    if (p.kind !== kind) continue;
    const w = (elite && p.golden ? p.golden : p.weights).filter(([, x]) => x > 0);
    if (w.length !== want.size || !w.every(([id]) => want.has(id))) continue;
    const a = w.filter(([id]) => common.includes(id)).map(([, x]) => x);
    const b = w.filter(([id]) => rare.includes(id)).map(([, x]) => x);
    if (new Set(a).size !== 1 || new Set(b).size !== 1) continue;
    const sum = (xs) => xs.reduce((s, x) => s + x, 0);
    found.add(Math.round((sum(b) / (sum(a) + sum(b))) * 1e4) / 1e4);
  }
  return found.size === 1 ? [...found][0] : null;
}
