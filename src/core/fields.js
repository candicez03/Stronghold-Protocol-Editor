// 一条记录中“可修改的数值”：找出这些数值、配上中文名，并把同一数值的多处副本归为一组。
//
// 原版的记录常把同一个数值存放多份，例如盟约的 bb（界面展示用）和 buffs[n].bb（战斗读取用），
// 策略的 buffs[].bb、params 和 skills[].buffs[].bb。只修改一处会导致展示和战斗不一致，
// 因此同一组中的副本总是一起修改。分组规则：同一类容器（属性 / 黑板）、同一个字段名、官方值相同。
import { KINDS } from './kinds.js';
import { fieldLabel } from './labels.js';

/**
 * @typedef {(string|number)[]} Path
 * @typedef {{ path: Path, key: string, label: string, value: number, family: 'stats'|'bb'|'top', mirrors: Path[] }} Field
 */

const BB_CONTAINERS = new Set(['bb', 'params', 'blackboard']);
/** 不进入的子树：英文机制说明、描述模板参数（其中的数字为序号）。 */
const SKIP = new Set(['spec', 'effectDescParams', 'immunities']);

export const pathKey = (path) => JSON.stringify(path);

/**
 * @param {any} record 官方记录
 * @param {string} kind
 * @returns {Field[]}
 */
export function numericFields(record, kind) {
  const def = KINDS[kind];
  if (!def || !record || typeof record !== 'object') return [];
  const allowed = new Set(def.numeric);
  /** @type {{ path: Path, key: string, value: number, family: 'stats'|'bb'|'top' }[]} */
  const leaves = [];
  for (const [key, value] of Object.entries(def.top ?? {}).map(([k]) => [k, record[k]])) {
    if (typeof value === 'number' && Number.isFinite(value)) leaves.push({ path: [key], key, value, family: 'top' });
  }
  const walk = (node, at, family) => {
    if (!node || typeof node !== 'object') return;
    const entries = Array.isArray(node) ? node.map((v, i) => [i, v]) : Object.entries(node);
    for (const [k, v] of entries) {
      if (typeof k === 'string' && SKIP.has(k)) continue;
      const p = [...at, k];
      let fam = family;
      if (!fam && typeof k === 'string' && allowed.has(k)) fam = k === 'stats' ? 'stats' : BB_CONTAINERS.has(k) ? 'bb' : null;
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (fam && typeof k === 'string') leaves.push({ path: p, key: k, value: v, family: fam });
      } else if (v && typeof v === 'object') {
        walk(v, p, fam);
      }
    }
  };
  walk(record, [], null);

  /** @type {Map<string, Field>} */
  const groups = new Map();
  /** @type {Field[]} */
  const out = [];
  for (const leaf of leaves) {
    const group = leaf.family === 'top' ? null : `${leaf.family}|${leaf.key}|${leaf.value}`;
    const existing = group ? groups.get(group) : null;
    if (existing) {
      existing.mirrors.push(leaf.path);
      continue;
    }
    const field = {
      path: leaf.path,
      key: leaf.key,
      label: fieldLabel(leaf.path, def.top),
      value: leaf.value,
      family: leaf.family,
      mirrors: [],
    };
    if (group) groups.set(group, field);
    out.push(field);
  }
  return out;
}

/**
 * 读取路径上的值；路径不存在时返回 undefined。
 * @param {any} obj @param {Path} path
 */
export function getAt(obj, path) {
  let node = obj;
  for (const k of path) {
    if (node == null || typeof node !== 'object') return undefined;
    node = node[k];
  }
  return node;
}

/**
 * 记录中所有字符串描述字段的路径（desc、descRaw、effectDesc 等，包括 skills[] 中的副本）。
 * @param {any} record
 * @returns {Path[]}
 */
export function descriptionPaths(record) {
  /** @type {Path[]} */
  const out = [];
  const walk = (node, at) => {
    if (!node || typeof node !== 'object') return;
    const entries = Array.isArray(node) ? node.map((v, i) => [i, v]) : Object.entries(node);
    for (const [k, v] of entries) {
      if (k === 'spec') continue;
      const p = [...at, k];
      if (typeof v === 'string' && typeof k === 'string' && /desc/i.test(k) && !/params/i.test(k)) out.push(p);
      else if (v && typeof v === 'object') walk(v, p);
    }
  };
  walk(record, []);
  return out;
}
