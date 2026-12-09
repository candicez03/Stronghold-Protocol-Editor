// 积木编辑器的改动（浏览器和测试共用，不改传进来的数组，返回新的）。
//
// 位置的写法：
//   动作在哪：{ rule: 效果 id, path: [i, j, …] }，path 依次是 do 里第几块、里面「如果」块的 do 里第几块……
//   往哪放：  { rule, parent: [i, …], index }，parent 是「如果」块的 path（[] 是这条效果最外层），index 是插在第几块前面
//   条件在哪：{ rule, path: null, i } 是效果开头的第 i 个条件；{ rule, path } 是那个「如果」块的条件
import { TRIGGERS, ACTIONS, WHO } from './vocab.js';
import { defaults, newRuleId, RULE_LIMITS } from './ir.js';

const clone = (x) => structuredClone(x);

/** 效果在列表里的位置。 */
const indexOf = (rules, id) => rules.findIndex((r) => r.id === id);

/** parent 那一层的动作列表（直接改 rule 里的数组）。 */
function stepsAt(rule, parent) {
  let list = rule.do;
  for (const i of parent) {
    const s = list[i];
    if (!s || s.t !== 'if') return null;
    list = s.do;
  }
  return list;
}

/** 一块积木往里套了几层「如果」。 */
export function depthOf(step) {
  if (step?.t !== 'if') return 0;
  return 1 + Math.max(0, ...step.do.map(depthOf));
}

function edit(rules, id, fn) {
  const k = indexOf(rules, id);
  if (k < 0) return rules;
  const next = rules.slice();
  const r = clone(rules[k]);
  if (fn(r) === false) return rules;
  next[k] = r;
  return next;
}

export function getStep(rules, { rule, path }) {
  const r = rules[indexOf(rules, rule)];
  if (!r) return null;
  const list = stepsAt(r, path.slice(0, -1));
  return list?.[path[path.length - 1]] ?? null;
}

/** 新的动作积木（'if' 是「如果」块）。side：用在哪边，「如果」块默认的条件跟着它选。 */
export function makeStep(key, side = 'battle') {
  if (key === 'if') return { t: 'if', cond: defaults('if', side === 'prep' ? 'roundFrom' : 'chance'), do: [] };
  return defaults('do', key);
}

/** 只放一块积木时自动配的触发：战斗里是「一直」，备战是「每回合开始时」。 */
export const defaultTrigger = (side) => (side === 'prep' ? 'roundStart' : 'always');

/** 新效果。 */
export function makeRule(rules, { when, tier, at, step, cond } = {}) {
  const w = typeof when === 'string' ? defaults('when', when) : clone(when ?? defaults('when', 'always'));
  const r = { id: newRuleId(rules), when: w, if: cond ? [clone(cond)] : [], do: step ? [clone(step)] : [] };
  if (tier != null) r.tier = tier;
  if (at) r.at = { x: Math.max(0, Math.round(at.x)), y: Math.max(0, Math.round(at.y)) };
  return r;
}

export function addRule(rules, rule) {
  if (rules.length >= RULE_LIMITS.rules) return rules;
  return [...rules, rule];
}

export const removeRule = (rules, id) => rules.filter((r) => r.id !== id);

export const patchRule = (rules, id, patch) => edit(rules, id, (r) => { Object.assign(r, clone(patch)); });

/** 换触发：能留的参数留下（对象还能当触发者时保留）。 */
export function setTrigger(rules, id, key) {
  return edit(rules, id, (r) => {
    const w = defaults('when', key);
    if (!w) return false;
    if (TRIGGERS[key].who && WHO[r.when.who]?.subject) w.who = r.when.who;
    r.when = w;
  });
}

export const patchTrigger = (rules, id, patch) => edit(rules, id, (r) => { Object.assign(r.when, clone(patch)); });

export function patchStep(rules, { rule, path }, patch) {
  return edit(rules, rule, (r) => {
    const list = stepsAt(r, path.slice(0, -1));
    const s = list?.[path[path.length - 1]];
    if (!s) return false;
    Object.assign(s, clone(patch));
  });
}

/** 拿掉一块动作（「如果」块连同里面的一起）。 */
export function removeStep(rules, { rule, path }) {
  return edit(rules, rule, (r) => {
    const list = stepsAt(r, path.slice(0, -1));
    if (!list || !list[path[path.length - 1]]) return false;
    list.splice(path[path.length - 1], 1);
  });
}

/** 放进一块动作。套得太深、动作太多时不放，返回原来的。 */
export function putStep(rules, { rule, parent, index }, step) {
  return edit(rules, rule, (r) => {
    if (parent.length + depthOf(step) > RULE_LIMITS.depth) return false;
    if (countSteps(r.do) + countSteps([step]) > RULE_LIMITS.steps) return false;
    const list = stepsAt(r, parent);
    if (!list) return false;
    list.splice(Math.max(0, Math.min(index, list.length)), 0, clone(step));
  });
}

const countSteps = (list) => list.reduce((n, s) => n + 1 + (s.t === 'if' ? countSteps(s.do) : 0), 0);

/**
 * 把一块动作挪到别处（同一条效果里或者另一条效果）。不能把「如果」块放进它自己里面。
 * @returns {any[]} 新的效果列表；放不下时返回原来的
 */
export function moveStep(rules, from, to) {
  if (from.rule === to.rule) {
    const inside = to.parent.length >= from.path.length && from.path.every((v, i) => to.parent[i] === v);
    if (inside) return rules;
  }
  const step = getStep(rules, from);
  if (!step) return rules;
  let next = removeStep(rules, from);
  // 同一层里从前面挪到后面：拿掉以后后面的位置往前挪了一格
  let { parent, index } = to;
  if (from.rule === to.rule) {
    const fp = from.path.slice(0, -1);
    const fi = from.path[from.path.length - 1];
    if (fp.length <= parent.length && fp.every((v, i) => parent[i] === v)) {
      if (fp.length === parent.length) {
        if (fi < index) index -= 1;
      } else if (parent[fp.length] > fi) {
        parent = [...parent];
        parent[fp.length] -= 1;
      }
    }
  }
  const out = putStep(next, { rule: to.rule, parent, index }, step);
  return out === next ? rules : out;
}

// ---- 条件 ----

export function getCond(rules, { rule, path, i }) {
  const r = rules[indexOf(rules, rule)];
  if (!r) return null;
  if (!path) return r.if[i] ?? null;
  const s = getStep(rules, { rule, path });
  return s?.t === 'if' ? s.cond : null;
}

/** 放一个条件：效果开头（加在后面）或者「如果」块（换掉原来的）。 */
export function putCond(rules, { rule, path }, cond) {
  return edit(rules, rule, (r) => {
    if (!path) {
      if (r.if.length >= RULE_LIMITS.conds) return false;
      r.if.push(clone(cond));
      return;
    }
    const list = stepsAt(r, path.slice(0, -1));
    const s = list?.[path[path.length - 1]];
    if (s?.t !== 'if') return false;
    s.cond = clone(cond);
  });
}

export function patchCond(rules, { rule, path, i }, patch) {
  return edit(rules, rule, (r) => {
    if (!path) {
      if (!r.if[i]) return false;
      Object.assign(r.if[i], clone(patch));
      return;
    }
    const list = stepsAt(r, path.slice(0, -1));
    const s = list?.[path[path.length - 1]];
    if (s?.t !== 'if') return false;
    Object.assign(s.cond, clone(patch));
  });
}

/** 拿掉条件。「如果」块没有条件就不成立了：拆掉这个块，里面的动作留在原地。 */
export function removeCond(rules, { rule, path, i }) {
  return edit(rules, rule, (r) => {
    if (!path) {
      if (!r.if[i]) return false;
      r.if.splice(i, 1);
      return;
    }
    const list = stepsAt(r, path.slice(0, -1));
    const k = path[path.length - 1];
    if (list?.[k]?.t !== 'if') return false;
    list.splice(k, 1, ...list[k].do);
  });
}

export function moveCond(rules, from, to) {
  const c = getCond(rules, from);
  if (!c) return rules;
  if (from.rule === to.rule && !from.path && !to.path) return rules;
  const next = putCond(rules, to, c);
  if (next === rules) return rules;
  // 先放后拿：放条件不改结构，拿走「如果」块的条件会拆块，位置在放的时候还没变
  return removeCond(next, from);
}

/** 一块动作能不能接在这一边的触发后面（看词表里的 side）。 */
export const fitsSide = (key, side) => key === 'if' || ACTIONS[key]?.side === 'both' || ACTIONS[key]?.side === side;
