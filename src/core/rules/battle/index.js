// 战斗解释器的处理器表。内核（runtimeBattle.js 的 installRules）只通过这张表找到每块积木的运行逻辑；
// 新增一块战斗积木时，在对应的表中加一项，并在 vocab.js 中写明 run 含 script（test/runtime.test.mjs 检查两者一致）。

import { BATTLE_ACTIONS, BATTLE_LAYER_BONDS } from './actions.js';
import { BATTLE_CONDITIONS } from './conditions.js';
import { BATTLE_TRIGGERS } from './triggers.js';
import { BATTLE_WHO, BATTLE_PER } from './targets.js';
import { objectSource, pickKeys } from '../source.js';

export const BATTLE_HANDLERS = { act: BATTLE_ACTIONS, cond: BATTLE_CONDITIONS, trig: BATTLE_TRIGGERS, who: BATTLE_WHO, per: BATTLE_PER, layerBonds: BATTLE_LAYER_BONDS };

/**
 * 生成脚本中的处理器表：动作、条件、触发只放入这些规则用到的；对象和数量较小，全部放入。
 * @param {any[]} rules lower.js 交给战斗解释器的平铺规则
 * @returns {string} `const BATTLE_HANDLERS = …;`
 */
export function battleHandlersSource(rules) {
  const table = {
    act: pickKeys(BATTLE_ACTIONS, rules.map((r) => r.act.t)),
    cond: pickKeys(BATTLE_CONDITIONS, rules.flatMap((r) => r.if.map((c) => c.t))),
    trig: pickKeys(BATTLE_TRIGGERS, rules.map((r) => r.when.t)),
    who: BATTLE_WHO,
    per: BATTLE_PER,
    layerBonds: BATTLE_LAYER_BONDS,
  };
  return `const BATTLE_HANDLERS = ${objectSource(table)};`;
}
