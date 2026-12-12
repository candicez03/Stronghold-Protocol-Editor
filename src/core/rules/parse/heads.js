// 行首的写法：作者的“N人：”档位，以及官方的 <…> 标签（时机、档位、按层数）。整行共用。

import { WHO_PHRASE } from './text.js';

/** <时机> 标签 → 触发。'battle' 为“战斗中”，需要结合后面的句子判断。 */
export const TIMING = {
  获得时: { t: 'gain', who: 'self' },
  售出时: { t: 'sold', who: 'self' },
  休整期结束时: { t: 'prepEnd' },
  进入休整期时: { t: 'prepStart' },
  休整期开始时: { t: 'prepStart' },
  战斗开始时: { t: 'battleStart' },
  部署时: { t: 'deploy', who: 'self' },
  刷新时: { t: 'refresh' },
  战斗结束时: { t: 'battleEnd' },
  被击倒时: { t: 'death', who: 'self' },
  战斗中: 'battle',
};

/** 作者的写法“3人：…”“6 人时：…”：与官方的“<在场N名…干员>”相同，表示该档的效果。 */
export const TIER_HEAD = /^(\d{1,3})\s*(?:人|名)(?:档|时)?\s*[：:]\s*/;

const timings = Object.values(TIMING);

/**
 * <…> 标签：按顺序尝试，第一个匹配的生效。apply(m, st, ctx) 修改 st = { head: { tier, conds }, whens }，
 * 返回 false 时整行无法识别。没有匹配的标签时整行无法识别。
 */
export const TAGS = [
  {
    // 时机：只有备战的时机可以并列（“<进入休整期时><休整期结束时>”各成一条效果）；“战斗中”和按层数的时机只能单独出现
    re: new RegExp(`^(${Object.keys(TIMING).join('|')})$`),
    apply(m, st) {
      const w = TIMING[m[1]];
      if (st.whens.length && (w === 'battle' || st.whens.some((x) => x === 'battle' || !timings.includes(x)))) return false;
      st.whens.push(w);
      return true;
    },
  },
  {
    // “在场3名不同【炎】干员”“在场2名精锐状态的干员”（按精锐干员人数激活的盟约）
    re: /^在场(\d+)名(?:不同的?)?(?:【[^】]+】|精锐状态的)干员$/,
    apply(m, st, ctx) {
      st.head.tier = ctx.tierOf?.(Number(m[1])) ?? null;
      return !!st.head.tier;
    },
  },
  {
    re: /^每叠加(\d+)层$/,
    apply(m, st, ctx) {
      if (!ctx.thisBond || st.whens.length) return false;
      st.whens.push({ t: 'layersEvery', bond: 'this', n: Number(m[1]) });
      return true;
    },
  },
  {
    re: /^首次到达(\d+)层$/,
    apply(m, st, ctx) {
      if (!ctx.thisBond || st.whens.length) return false;
      st.whens.push({ t: 'layersReach', bond: 'this', n: Number(m[1]) });
      return true;
    },
  },
  {
    re: /^达到(\d+)层$/,
    apply(m, st, ctx) {
      if (!ctx.thisBond) return false;
      st.head.conds.push({ t: 'layers', bond: 'this', n: Number(m[1]) });
      return true;
    },
  },
];

/**
 * 授予特质的一整行：“<战斗开始时>使身前一格干员获得特质“…”（每场战斗至多7层）”“<战斗中>身前一格干员获得特质“…””。
 * 分组：1–4 为 WHO_PHRASE（用 whoOf 读出），5 为引号里的特质，6 为句尾的括号（属于引号里的效果）。
 */
export const GRANT_LINE = new RegExp(`^<(?:战斗开始时|战斗中)>(?:使)?${WHO_PHRASE}获得特质“([^“”]+)”((?:（[^（）]*）)*)$`);
