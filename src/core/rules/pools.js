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
 * 几个池给出不同的结果时也返回 null。
 * common、rare 的每项为一个 id，或几个 id 组成的类别（“特殊维式重锤”）：类别取池中有的那几个，至少一个。
 * @param {Pool[] | undefined} list
 * @param {{ kind: 'item'|'chess', common: (string|string[])[], rare: (string|string[])[], elite?: boolean }} q
 * @returns {{ common: string[], rare: string[], chance: number } | null} 类别换成池中具体的 id
 */
export function poolOdds(list, { kind, common, rare, elite = false }) {
  if (!common.length || !rare.length) return null;
  const sum = (xs) => xs.reduce((s, x) => s + x, 0);
  const found = new Map();
  for (const p of list ?? []) {
    if (p.kind !== kind) continue;
    const w = (elite && p.golden ? p.golden : p.weights).filter(([, x]) => x > 0);
    const has = new Set(w.map(([id]) => id));
    const pick = (entries) => {
      const out = [];
      for (const e of entries) {
        const got = Array.isArray(e) ? e.filter((id) => has.has(id)) : has.has(e) ? [e] : [];
        if (!got.length) return null;
        out.push(...got);
      }
      return out;
    };
    const a = pick(common);
    const b = pick(rare);
    if (!a || !b) continue;
    const all = new Set([...a, ...b]);
    if (all.size !== a.length + b.length || all.size !== has.size) continue;
    const wa = w.filter(([id]) => a.includes(id)).map(([, x]) => x);
    const wb = w.filter(([id]) => b.includes(id)).map(([, x]) => x);
    if (new Set(wa).size !== 1 || new Set(wb).size !== 1) continue;
    const chance = Math.round((sum(wb) / (sum(wa) + sum(wb))) * 1e4) / 1e4;
    found.set(JSON.stringify([a, b, chance]), { common: a, rare: b, chance });
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

/** 只要概率（common、rare 都是 id）。见 poolOdds。 */
export function rareChance(list, q) {
  return poolOdds(list, q)?.chance ?? null;
}
