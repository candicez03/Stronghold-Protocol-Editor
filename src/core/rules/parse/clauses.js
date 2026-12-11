// 句子两端的写法：句尾的括号（NOTES）和句首的条件、“每有…”、战斗中的时机（OPENERS）。

import { re, int, STATUS, statusOf } from './text.js';
import { TRIGGERS } from '../vocab.js';

/** 相对本干员的位置 → 对象（vocab.js 的 WHO）。 */
const NEAR = { 身前一格: 'front', 身后一格: 'behind', 周围4格: 'around4', 周围四格: 'around4', 周围8格: 'around8', 周围八格: 'around8' };

/** 每回合只触发一次的备战时机：“每回合至多叠加N层”即数值的上限。 */
export const ONCE_PER_ROUND = new Set(['prepEnd', 'prepStart', 'roundStart', 'battleEnd', 'income']);

/**
 * 句尾的括号（从后往前逐个去掉）。apply(m, notes) 记入 notes：
 *   { noActive, max, roundCap, battleCap, bench, shopCap, perBattle }
 *   battleCap 为加层数的上限（层），perBattle 为这条效果每场战斗的触发次数上限（次）
 * 没有匹配的括号时整句无法识别。
 */
export const NOTES = [
  { re: /^无需激活盟约$/, apply: (m, n) => (n.noActive = true) },
  { re: /^(?:自身售出价格)?至多(?:为)?(\d+)层?$/, apply: (m, n) => (n.max = Number(m[1])) },
  { re: /^每回合至多(?:叠加)?(\d+)层$/, apply: (m, n) => (n.roundCap = Number(m[1])) },
  { re: /^每场(?:战斗|作战)至多(?:叠加)?(\d+)层$/, apply: (m, n) => (n.battleCap = Number(m[1])) },
  { re: /^每场(?:战斗|作战)(?:分别)?至多触发(\d+)次$/, apply: (m, n) => (n.perBattle = Number(m[1])) },
  { re: /^不高于当前调度中心等级$/, apply: (m, n) => (n.shopCap = true) },
  { re: /^此干员在整备区(?:也生效|时也有效)$/, apply: (m, n) => (n.bench = true) },
];

/** 不带括号写在句尾的“，此干员在整备区也有效”。 */
export const BENCH_TAIL = /，此干员在整备区时?也(?:有效|生效)$/;

/**
 * 句首（可以连续出现几个，按顺序反复尝试）。apply(m, st) 修改 st = { conds, per, event, limit }：
 *   conds 条件；per 数值的“每有…”；event 战斗中或句中写出的时机；limit 次数限制
 */
export const OPENERS = [
  { re: /^若为本回合首次主动刷新，/, apply: (m, st) => st.conds.push({ t: 'first', per: 'round' }) },
  { re: /^若同一行有(\d+)名干员，/, apply: (m, st) => st.conds.push({ t: 'sameRow', n: Number(m[1]) }) },
  { re: /^若当前为奇数回合，/, apply: (m, st) => st.conds.push({ t: 'round', mode: 'every', n: 2, from: 1 }) },
  { re: /^场上每有一名携带装备的干员，/, apply: (m, st) => (st.per = { what: 'equipped' }) },
  { re: re('^本回合每刷新过{N}次，'), apply: (m, st) => (st.per = { what: 'roundRefresh', every: int(m[1]) }) },
  { re: re('^本回合每花费{N}资金，'), apply: (m, st) => (st.per = { what: 'roundSpend', every: int(m[1]) }) },
  { re: re('^(?:本回合|当前休整期)每获得过{N}名干员，'), apply: (m, st) => (st.per = { what: 'roundGain', every: int(m[1]) }) },
  { re: /^每有一名存活的我方干员，/, apply: (m, st) => (st.per = { what: 'alive' }) },
  {
    re: /^首次开启技能时，?/,
    apply(m, st) {
      st.event = { t: 'skillStart', who: 'self' };
      st.conds.push({ t: 'first', per: 'battle' });
    },
  },
  { re: /^(?:每次)?开启技能时，?/, apply: (m, st) => (st.event = { t: 'skillStart', who: 'self' }) },
  { re: /^部署时，?/, apply: (m, st) => (st.event = { t: 'deploy', who: 'self' }) },
  { re: /^战斗开始时，?/, apply: (m, st) => (st.event = { t: 'battleStart' }) },
  { re: /^休整期结束时，/, apply: (m, st) => (st.event = { t: 'prepEnd' }) },
  { re: /^自身被击倒时，?/, apply: (m, st) => (st.event = { t: 'death', who: 'self' }) },
  {
    re: /^首次击倒敌人时，?/,
    apply(m, st) {
      st.event = { t: 'kill', who: 'self' };
      st.conds.push({ t: 'first', per: 'battle' });
    },
  },
  { re: /^每击倒一名敌人，?/, apply: (m, st) => (st.event = { t: 'kill', who: 'self' }) },
  {
    re: /^每击倒(\d+)名敌人(?:时)?，?/,
    apply(m, st) {
      st.event = { t: 'kill', who: 'self' };
      st.limit = { ...st.limit, every: Number(m[1]) };
    },
  },
  {
    re: /^自身每消耗(\d+)发(?:子弹|弹药)(?:时)?，?/,
    apply(m, st) {
      st.event = { t: 'ammoUsed', who: 'self' };
      st.limit = { ...st.limit, every: Number(m[1]) };
    },
  },
  {
    re: /^(?:自身)?(身前一格|身后一格|周围[48四八]格)的?干员每消耗(\d+)发(?:子弹|弹药)(?:时)?，?/,
    apply(m, st) {
      st.event = { t: 'ammoUsed', who: NEAR[m[1]] };
      st.limit = { ...st.limit, every: Number(m[2]) };
    },
  },
  {
    re: /^对每名敌人首次造成伤害时，?/,
    apply(m, st) {
      st.event = { t: 'hitDealt', who: 'self' };
      st.conds.push({ t: 'firstOnTarget' });
    },
  },
  { re: /^攻击范围内每有一名敌人被击倒(?:时)?，?/, apply: (m, st) => (st.event = { t: 'death', who: 'enemiesInRange' }) },
  { re: /^攻击范围内每有一名我方干员部署(?:时)?，?/, apply: (m, st) => (st.event = { t: 'deploy', who: 'alliesInRange' }) },
  {
    re: /^(周围八格|攻击范围内)每有一名敌人触发元素(?:损伤)?爆发(?:时)?，?/,
    apply: (m, st) => (st.event = { t: 'elementBurst', who: m[1] === '周围八格' ? 'enemiesAround' : 'enemiesInRange' }),
  },
  {
    re: /^前(\d+)次击倒敌人时，?/,
    apply(m, st) {
      st.event = { t: 'kill', who: 'self' };
      st.limit = { perBattle: Number(m[1]) };
    },
  },
  {
    re: new RegExp(`^(?:攻击范围内每有一名敌人|每当范围内(?:1|一)名敌人)(?:进入|陷入)${STATUS}(?:时)?，?`),
    apply: (m, st) => (st.event = { t: 'enemyStatus', who: 'enemiesInRange', status: statusOf(m[1]) }),
  },
  { re: /^有(\d+)%概率，?/, apply: (m, st) => st.conds.push({ t: 'chance', p: Number(m[1]) / 100 }) },
  {
    re: /^第(\d+)回合(?:开始时)?，?/,
    apply(m, st) {
      st.event = { t: 'roundStart' };
      st.conds.push({ t: 'round', mode: 'at', n: Number(m[1]) });
    },
  },
  {
    re: /^初始/,
    apply(m, st) {
      st.event = { t: 'roundStart' };
      st.conds.push({ t: 'round', mode: 'at', n: 1 });
    },
  },
  {
    re: /^每(\d+)个?回合/,
    apply(m, st) {
      st.event = { t: 'roundStart' };
      st.conds.push({ t: 'round', mode: 'every', n: Number(m[1]), from: Number(m[1]) });
    },
  },
  {
    re: /^战斗中前(\d+)个被击倒的干员/,
    apply(m, st) {
      st.event = { t: 'death', who: 'allies' };
      st.limit = { perBattle: Number(m[1]) };
    },
  },
];

/** 在战斗中执行的时机（其余为备战）。 */
export const isBattleEvent = (t) => TRIGGERS[t]?.side === 'battle';
