// 官方盟约说明中的 {i:格式}（受层数影响）：数值为“基础值 + 每层增加量 × 本盟约层数”（原版数据的 effectDescParams）。
//
// 做法：把每个 {i:格式} 换成这一行里没有出现过的“探针”数（格式带 % 时写成百分数），照常读一遍；
// 再在读出的积木里找到等于探针的数值，换成随本盟约层数增长的数值 { n: 基础值, layer: { add: 每层增加量, every: 1, bond: 'this' } }。
// 探针落在不能随层数变化的参数上（例如概率、秒数写成普通数字的积木），或者一个都没找到时，整行无法识别。

const PLACEHOLDER = /\{(\d+)(?::([^}]*))?\}/g;
/** 探针：不太会出现在说明里的数；按顺序选这一行没出现过的。 */
const PROBES = [37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97];
const near = (a, b) => Math.abs(a - b) < 1e-9;

/** 这一行有没有 {i:格式}。 */
export const hasTemplate = (s) => /\{\d+(?::[^}]*)?\}/.test(s);

/**
 * @param {string} s 已清理的一行
 * @param {Map<number, { base: number, perStack: number }> | undefined} params 序号 → 数值
 * @param {(s: string) => any[] | null} read 读一行（parseLine）
 * @returns {any[] | null}
 */
export function readTemplate(s, params, read) {
  if (!params) return null;
  const used = new Set((s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
  const free = PROBES.filter((p) => !used.has(p));
  const probes = [];
  let bad = false;
  const text = s.replace(PLACEHOLDER, (all, i, fmt = '0') => {
    const p = params.get(Number(i));
    const probe = free[probes.length];
    if (!p || probe == null) {
      bad = true;
      return all;
    }
    probes.push({ probe, pct: fmt.includes('%'), ...p, hits: 0 });
    return fmt.includes('%') ? `${probe}%` : `${probe}`;
  }).replace(/（受层数影响(?:，([^（）]*))?）/g, (all, rest) => (rest ? `（${rest}）` : ''));
  if (bad) return null;
  const rules = read(text);
  if (!rules) return null;
  let stray = false;
  const swap = (v) => {
    if (Array.isArray(v)) return v.map(swap);
    if (!v || typeof v !== 'object') {
      if (typeof v === 'number' && probes.some((p) => near(v, p.probe) || near(v, p.probe / 100))) stray = true;
      return v;
    }
    // 数值表达式只有 n、elite、max 这几个键（条件、动作也可能有名为 n 的参数，不算）
    if (typeof v.n === 'number' && Object.keys(v).every((k) => k === 'n' || k === 'elite' || k === 'max')) {
      const p = probes.find((x) => near(v.n, x.probe) || near(v.n, x.probe / 100));
      if (p) {
        // 积木里存的是百分数本身（没有换成小数）时，数值同样乘 100
        const k = p.pct && near(v.n, p.probe) ? 100 : 1;
        p.hits++;
        return { ...v, n: p.base * k, ...(p.perStack ? { layer: { add: p.perStack * k, every: 1, bond: 'this' } } : {}) };
      }
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
  };
  const out = rules.map((r) => swap(r));
  return stray || probes.some((p) => !p.hits) ? null : out;
}

/**
 * 原版盟约记录 → 说明中每个 {i} 的数值（基础值、每层增加量）。
 * @param {{ effectDescParams?: { index: number, base?: string, perStack?: string }[], bb?: Record<string, number> }} record
 */
export function templateParams(record) {
  return new Map((record?.effectDescParams ?? []).map((p) => [p.index, {
    base: Number(record.bb?.[p.base] ?? 0),
    perStack: p.perStack ? Number(record.bb?.[p.perStack] ?? 0) : 0,
  }]));
}
