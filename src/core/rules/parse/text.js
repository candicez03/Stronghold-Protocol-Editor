// 解析用的文字工具：清理富文本、中文数字、盟约名列表。

/** 去掉原版的富文本标记（<@ba.vup>+5</>）、“(已获得{showtag_value_1}名)”这类实时计数和多余的空白。 */
export function cleanText(s) {
  return String(s ?? '')
    .replace(/<@[^>]*>|<\/>|<\$[^>]*>/g, '')
    .replace(/\([^()]*\{showtag_[^}]*\}[^()]*\)/g, '')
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
