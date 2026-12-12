// 解析用的文字工具：清理富文本、中文数字、盟约名列表、状态名。

import { STATUSES } from '../vocab.js';

/** 去掉原版的富文本标记（<@ba.vup>+5</>）、“(已获得{showtag_value_1}名)”这类实时计数和多余的空白。 */
export function cleanText(s) {
  return String(s ?? '')
    .replace(/<@[^>]*>|<\/>|<\$[^>]*>/g, '')
    .replace(/\([^()]*\{showtag_[^}]*\}[^()]*\)/g, '')
    // 术语后面的解释（“弱点伤害（根据敌人的防御力与法术抗性变换伤害类型）”）
    .replace(/弱点伤害（[^）]*）/g, '弱点伤害')
    .replace(/[ \u3000]+/g, '')
    .trim();
}

const NUM_CN = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };

/** “3”“三”→ 3。 */
export const int = (s) => (s in NUM_CN ? NUM_CN[s] : Number(s));

/** 正则中的 {N}：阿拉伯数字或一到六的中文数字（用 int 读出）。 */
export const re = (src) => new RegExp(src.replace(/\{N\}/g, '(\\d+(?:\\.\\d+)?|[一两二三四五六])'));

/** 【A】【B】、【A】和【B】 → ['A', 'B']。 */
export const namesIn = (s) => [...s.matchAll(/【([^】]+)】/g)].map((m) => m[1]);

/** 正则片段：一个或多个【盟约名】（用 namesIn 读出）。 */
export const BONDS = '((?:【[^】]+】(?:和|、)?)+)';

/** 状态名 → 键（vocab.js 的 STATUSES），以及官方说明中的其他叫法。 */
const STATUS_BY_NAME = { ...Object.fromEntries(Object.entries(STATUSES).map(([k, name]) => [name, k])), 眩晕: 'stun', 睡眠: 'sleep' };

/** “冻结”→ 'freeze'；不是状态名时为 null。 */
export const statusOf = (name) => STATUS_BY_NAME[name] ?? null;

/** 正则片段：一个状态名（用 statusOf 读出）。长的在前，“法术脆弱”不会只读到“脆弱”。 */
export const STATUS = `(${Object.keys(STATUS_BY_NAME).sort((a, b) => b.length - a.length).join('|')})`;

const NEAR_WHO = {
  身前一格: 'front', 身后一格: 'behind', 周围4格: 'around4', 周围四格: 'around4', 周围8格: 'around8', 周围八格: 'around8', 攻击范围内: 'alliesInRange',
  自身和身前一格: 'selfFront', 自身和身后一格: 'selfBehind', 同一行最右边一名: 'rowEnd',
};

/**
 * 正则片段：我方的对象，可以只算某几个盟约的干员（“周围八格的【阿戈尔】干员”“所有【叙拉古】干员”）。占 4 个分组，用 whoOf 读出。
 */
export const WHO_PHRASE = `((自身[和及]身[前后]一格|身前一格|身后一格|周围[48四八]格|攻击范围内|同一行最右边一名)的?((?:【[^】]+】)*)干员|自身|所有((?:【[^】]+】)+)干员)`;

/** WHO_PHRASE 的 4 个分组（从 m[i] 起）→ { who, bondNames }。 */
export function whoOf(m, i) {
  if (m[i] === '自身') return { who: 'self', bondNames: [] };
  if (m[i + 1]) return { who: NEAR_WHO[m[i + 1].replace('及', '和')], bondNames: namesIn(m[i + 2] ?? '') };
  return { who: 'allies', bondNames: namesIn(m[i + 3] ?? '') };
}
