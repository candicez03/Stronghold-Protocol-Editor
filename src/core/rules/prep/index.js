// 备战解释器的处理器表。内核（runtimePrep.js 的 prepHandler）只通过这张表找到每块积木的运行逻辑；
// 新增一块备战积木时，在对应的表中加一项，并在 vocab.js 中写明 run 含 script（test/runtime.test.mjs 检查两者一致）。

import { PREP_ACTIONS } from './actions.js';
import { PREP_CONDITIONS, PREP_FILTERS, PREP_WHO, PREP_PER, PREP_LAYER_BONDS } from './conditions.js';
import { PREP_TRIGGERS } from './triggers.js';
import { PREP_TRACK } from './track.js';
import { objectSource, pickKeys } from '../source.js';

export const PREP_HANDLERS = {
  act: PREP_ACTIONS, cond: PREP_CONDITIONS, filter: PREP_FILTERS, track: PREP_TRACK, trig: PREP_TRIGGERS, who: PREP_WHO, per: PREP_PER, layerBonds: PREP_LAYER_BONDS,
};

/**
 * 生成脚本中的处理器表：动作、条件、触发只放入这些规则用到的；其余较小，全部放入。
 * @param {any[]} rules lower.js 交给备战解释器的平铺规则
 * @returns {string} `const PREP_HANDLERS = …;`
 */
export function prepHandlersSource(rules) {
  const table = {
    ...PREP_HANDLERS,
    act: pickKeys(PREP_ACTIONS, rules.map((r) => r.act.t)),
    cond: pickKeys(PREP_CONDITIONS, rules.flatMap((r) => r.if.map((c) => c.t))),
    trig: pickKeys(PREP_TRIGGERS, rules.map((r) => r.when.t)),
  };
  return `const PREP_HANDLERS = ${objectSource(table)};`;
}
