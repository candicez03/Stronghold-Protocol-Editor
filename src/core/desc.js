// 描述文字：渲染 {0:0%} 这类模板，找出描述中写死的数字。
import { getAt } from './fields.js';
import { formatPercent } from './labels.js';

/** 去掉原版富文本标签 <@ba.vup>…</>。 */
export function stripRich(text) {
  return String(text ?? '').replace(/<@[^>]*>/g, '').replace(/<\/>/g, '');
}

/**
 * 按原版的格式串格式化数字：0% / 0.0% / 0 / 0.0。
 * @param {number} v @param {string} fmt
 */
export function formatBy(v, fmt) {
  if (!Number.isFinite(v)) return String(v);
  const pct = fmt.endsWith('%');
  const body = pct ? fmt.slice(0, -1) : fmt;
  const dot = body.indexOf('.');
  const digits = dot < 0 ? 0 : body.length - dot - 1;
  if (pct) return formatPercent(v, digits);
  return String(Number(v.toFixed(digits)));
}

/**
 * 盟约描述模板中每个 {n} 的数值：基础值 + 每层增加量 × 层数。
 * @param {any} record 盟约记录（官方的或修改过的）
 * @param {number} layers
 * @returns {Map<number, number>}
 */
export function templateValues(record, layers = 0) {
  const out = new Map();
  for (const p of record?.effectDescParams ?? []) {
    const base = Number(record.bb?.[p.base] ?? 0);
    const per = p.perStack ? Number(record.bb?.[p.perStack] ?? 0) : 0;
    out.set(p.index, base + per * layers);
  }
  return out;
}

/**
 * 渲染带 {n:fmt} 的描述。返回片段列表，数值片段带有其来源字段，便于界面高亮和点击。
 * @param {string} template
 * @param {any} record
 * @param {number} layers
 * @returns {{ text: string, keys?: string[] }[]}
 */
export function renderTemplate(template, record, layers = 0) {
  const params = new Map((record?.effectDescParams ?? []).map((p) => [p.index, p]));
  const values = templateValues(record, layers);
  const parts = [];
  let last = 0;
  const re = /\{(\d+)(?::([^}]*))?\}/g;
  let m;
  const text = stripRich(template);
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    const index = Number(m[1]);
    const p = params.get(index);
    if (p && values.has(index)) {
      parts.push({ text: formatBy(values.get(index), m[2] ?? '0'), keys: [p.base, p.perStack].filter(Boolean) });
    } else {
      parts.push({ text: m[0] });
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/**
 * 一个数值在描述中可能的写法：0.2 → 20%、+20%；40 → 40。
 * @param {number} v
 * @returns {string[]}
 */
export function literalForms(v) {
  if (!Number.isFinite(v)) return [];
  const forms = new Set();
  if (!Number.isInteger(v) && Math.abs(v) < 10) forms.add(formatPercent(v));
  if (Number.isInteger(v) || Math.abs(v) >= 1) forms.add(String(Number(v.toPrecision(12))));
  if (Number.isInteger(v) && Math.abs(v) <= 10) forms.add(`${v * 100}%`);
  return [...forms];
}

/**
 * 描述中写死的、等于某个官方数值的数字。数字两侧不能紧邻其他数字或小数点，避免在 120 中匹配到 20。
 * @param {string} text
 * @param {number} value
 * @returns {string[]} 找到的写法
 */
export function literalMentions(text, value) {
  const plain = stripRich(text);
  return literalForms(value).filter((form) => {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^0-9.])${escaped}(?![0-9])`).test(plain);
  });
}

/**
 * 替换文字中的数字写法，不改动更长数字的一部分（把 20% 换成 25% 时，120% 保持不变）。
 * @param {string} text @param {string} from @param {string} to
 */
export function replaceLiteral(text, from, to) {
  if (!from) return text;
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const before = /^[0-9.]/.test(from) ? '(^|[^0-9.])' : '()';
  const after = /[0-9]$/.test(from) ? '(?![0-9])' : '';
  return String(text).replace(new RegExp(`${before}${escaped}${after}`, 'g'), (_, lead) => `${lead}${to}`);
}

/**
 * 记录中第一条可读的描述（供列表和详情页使用）。
 * @param {any} record
 */
export function mainDescription(record) {
  for (const key of ['effectDesc', 'desc']) {
    const v = getAt(record, [key]);
    if (typeof v === 'string' && v.trim()) return { key, text: v };
  }
  const skill = record?.skills?.[0]?.desc;
  if (typeof skill === 'string') return { key: 'skills.0.desc', text: skill };
  return null;
}
