// 句子两端的写法：句尾的括号（NOTES）和句首的条件、“每有…”、战斗中的时机（OPENERS）。

import { re, int, namesIn, BONDS, STATUS, statusOf } from './text.js';
import { TRIGGERS, ENEMY_KINDS } from '../vocab.js';

/** 相对本干员的位置 → 对象（vocab.js 的 WHO）。 */
const NEAR = { 身前一格: 'front', 身后一格: 'behind', 周围4格: 'around4', 周围四格: 'around4', 周围8格: 'around8', 周围八格: 'around8' };

/** 击倒的对象：“敌人”或“单位”（“敌人或我方干员”同“单位”）。 */
const VICTIM = '(敌人或我方干员|敌人|单位)';
const victimOf = (s) => (s === '敌人' ? 'enemy' : 'unit');

/** 一种或两种状态（“沉睡或晕眩”）：m[i]、m[i + 1] → 状态，一种时存为字符串。 */
const STATUSES2 = `${STATUS}(?:或${STATUS})?`;
const statusesOf = (a, b) => (b ? [statusOf(a), statusOf(b)] : statusOf(a));

/** “【X】干员开启技能时”等句首的时机：动词 → 触发。 */
const SUBJECT_EVENTS = { 攻击: { t: 'attack' }, 开启技能: { t: 'skillStart' }, 技能结束: { t: 'skillEnd' }, 部署: { t: 'deploy' }, 被击倒: { t: 'death' }, 击倒敌人: { t: 'kill', victim: 'enemy' }, 击倒其他单位: { t: 'kill', victim: 'unit' }, 击倒单位: { t: 'kill', victim: 'unit' }, 造成伤害: { t: 'hitDealt' } };
const SUBJECT_EVENT = `(${Object.keys(SUBJECT_EVENTS).join('|')})`;
/** 地面、高台干员 → 对象。 */
const KIND_WHO = { 地面: 'ground', 高台: 'ranged' };

/** 敌人的种类名 → 键。 */
const KIND_BY_NAME = Object.fromEntries(Object.entries(ENEMY_KINDS).map(([k, name]) => [name, k]));
const KIND = `(${Object.keys(KIND_BY_NAME).join('|')})`;

/** 模式的名字 → 原版的难度（vocab.js 的条件 difficulty）。 */
const DIFFICULTY = { 标准模拟: 'FUNNY', 险境模拟: 'NORMAL', 绝境模拟: 'HARD', 终极模拟: 'ABYSS' };

/** 每回合只触发一次的备战时机：“每回合至多叠加N层”即数值的上限。 */
export const ONCE_PER_ROUND = new Set(['prepEnd', 'prepStart', 'roundStart', 'battleEnd', 'income']);

/**
 * 句尾的括号（从后往前逐个去掉）。apply(m, notes) 记入 notes：
 *   { noActive, max, roundCap, battleCap, bench, shopCap, notSelf, perBattle, perRound, grow, order, stack, most }
 *   bench 为 true，或盟约名字的列表（其中任意一个已激活时才在整备区也有效）；grow 为每触发几次数值再+1
 *   battleCap 为加层数的上限（层），perBattle、perRound 为这条效果每场战斗、每回合的触发次数上限（次）
 *   stack 为属性提升每次触发都叠加一层；most 为护盾的层数上限（“获得1层护盾（最多1层）”）；
 *   downward 为“在场2名及以上【独行】干员时失效”（原版盟约的激活规则：人数超过时不激活，只用于官方盟约本身）；
 *   proto 为“或对应的原型干员”（只用于“变为某干员”：获得的棋子由原版按干员数据决定）；
 *   unitCap 为每名干员的层数上限（“从整备区召唤”加的层数）；uncapped 为“不受叠层上限影响”（只用于“这次提升的层数”，多加的本来就不计入上限）
 * 没有匹配的括号时整句无法识别。
 */
export const NOTES = [
  { re: /^无需激活盟约$/, apply: (m, n) => (n.noActive = true) },
  { re: /^(?:自身售出价格)?至多(?:为)?(\d+)层?$/, apply: (m, n) => (n.max = Number(m[1])) },
  { re: /^每名干员每回合至多叠加(\d+)层$/, apply: (m, n) => (n.unitCap = Number(m[1])) },
  { re: /^不受叠层上限影响$/, apply: (m, n) => (n.uncapped = true) },
  { re: /^或对应的原型干员$/, apply: (m, n) => (n.proto = true) },
  { re: /^在场(\d+)名及以上【([^】]+)】干员时失效$/, apply: (m, n) => (n.downward = { n: Number(m[1]), bond: m[2] }) },
  { re: /^最多(\d+)层$/, apply: (m, n) => (n.most = Number(m[1])) },
  { re: /^每次触发叠加一层$/, apply: (m, n) => (n.stack = true) },
  { re: /^每回合至多(?:叠加)?(\d+)层$/, apply: (m, n) => (n.roundCap = Number(m[1])) },
  { re: /^每场(?:战斗|作战)至多(?:叠加)?(\d+)层$/, apply: (m, n) => (n.battleCap = Number(m[1])) },
  { re: /^每场(?:战斗|作战)(?:分别)?至多触发(\d+)次$/, apply: (m, n) => (n.perBattle = Number(m[1])) },
  { re: /^每回合至多(?:触发(\d+)次|获得(\d+)[名件个])$/, apply: (m, n) => (n.perRound = Number(m[1] ?? m[2])) },
  { re: /^(?:等阶)?不高于当前调度中心(?:等级)?$/, apply: (m, n) => (n.shopCap = true) },
  { re: /^(?:不高于当前调度中心等级；)?(?:无法获得自身|自身除外)$/, apply: (m, n) => ((n.notSelf = true), (n.shopCap = n.shopCap || m[0].startsWith('不高于'))) },
  { re: /^此(?:干员|特质)在整备区(?:也生效|时?也有效)$/, apply: (m, n) => (n.bench = true) },
  // 触发“场上一名”干员的特质时的顺序（parse/actions.js 的 triggerTrait）
  { re: /^优先触发部署位置更靠上的和更靠右的$/, apply: (m, n) => (n.order = 'topRight') },
  { re: /^优先选择最靠右和最靠下$/, apply: (m, n) => (n.order = 'rightBottom') },
  // “若已激活【炎】/【投资人】此特质在整备区也有效”：其中任意一个已激活时才算上整备区
  { re: /^若已激活((?:【[^】]+】\/?)+)此(?:干员|特质)在整备区(?:也生效|时?也有效)$/, apply: (m, n) => (n.bench = [...m[1].matchAll(/【([^】]+)】/g)].map((x) => x[1])) },
  // “每次触发后升级，至多叠加12层”“触发2次后升级，至多获得3次免费刷新”：每触发几次数值再+1
  { re: /^(?:每次触发|触发(\d+)次)后升级，至多(?:叠加(\d+)层|获得(\d+)次免费刷新)$/, apply: (m, n) => ((n.grow = Number(m[1] ?? 1)), (n.max = Number(m[2] ?? m[3]))) },
];

/** 不带括号写在句尾的“，此干员在整备区也有效”。 */
export const BENCH_TAIL = /，此干员在整备区时?也(?:有效|生效)$/;

/** 不带括号写在句尾的“，每回合至多触发N次”（同括号里的写法）。 */
export const PER_ROUND_TAIL = /，每回合至多触发(\d+)次$/;

/**
 * 句首（可以连续出现几个，按顺序反复尝试）。apply(m, st) 修改 st = { conds, per, layer, event, limit }：
 *   conds 条件；per 数值的“每有…”；layer 数值的“受层数影响”{ every, bondNames }；event 战斗中或句中写出的时机；limit 次数限制
 *   event.bondNames：触发者只算这些盟约的干员，由 sentence 换成 whoBond；event.also(盟约 id 列表) → 随之加上的条件
 */
export const OPENERS = [
  // 排在“战斗开始时，”之前。策略“药枚实验”：开战时最右边一列的单位获得效果（BATTLE_WHO.rightCol 在开战时记下这一列）
  { re: /^战斗开始时，使最右边的所有我方单位获得效果：每次攻击时，?/, apply: (m, st) => (st.event = { t: 'attack', who: 'rightCol' }) },
  // “身前一格干员若为“进入休整期时”特质，本干员的特质与其相同”：时机即这种特质的时机（parse/actions.js 读后半句）
  { re: /^身前一格干员若为“(进入休整期时|休整期结束时)”特质，(?=本干员的特质与其相同$)/, apply: (m, st) => (st.event = { t: m[1] === '进入休整期时' ? 'prepStart' : 'prepEnd' }) },
  { re: /^若为本回合首次主动刷新，/, apply: (m, st) => st.conds.push({ t: 'first', per: 'round' }) },
  { re: re('^若同一行(?:有至少|至少有|有){N}名干员，'), apply: (m, st) => st.conds.push({ t: 'sameRow', n: int(m[1]) }) },
  { re: re('^若已激活的盟约(只有|至少){N}种，'), apply: (m, st) => st.conds.push({ t: 'activeBonds', cmp: m[1] === '只有' ? 'only' : 'least', n: int(m[2]) }) },
  { re: /^若当前为(奇|偶)数回合，/, apply: (m, st) => st.conds.push({ t: 'round', mode: m[1] === '奇' ? 'odd' : 'even' }) },
  { re: /^场上每有一名携带装备的干员，/, apply: (m, st) => (st.per = { what: 'equipped' }) },
  { re: re('^本回合每(?:刷新过|进行过){N}次(?:刷新)?，'), apply: (m, st) => (st.per = { what: 'roundRefresh', every: int(m[1]) }) },
  { re: re('^本回合每(?:花费|消耗){N}资金，'), apply: (m, st) => (st.per = { what: 'roundSpend', every: int(m[1]) }) },
  { re: re('^整备区中?每有{N}[名个]干员，?'), apply: (m, st) => (st.per = { what: 'bench', every: int(m[1]) }) },
  { re: re('^同一行每有{N}名干员，?'), apply: (m, st) => (st.per = { what: 'row', every: int(m[1]) }) },
  // bondName 由 sentence 换成盟约 id（找不到时整句无法识别）
  { re: re('^场上每有{N}名不同阶的【([^】]+)】干员，?'), apply: (m, st) => (st.per = { what: 'tiers', every: int(m[1]), bondName: m[2] }) },
  { re: re('^场上每有{N}名【([^】]+)】干员，'), apply: (m, st) => (st.per = { what: 'members', every: int(m[1]), bondName: m[2] }) },
  { re: re('^(?:本回合|当前休整期)每获得过{N}名干员，'), apply: (m, st) => (st.per = { what: 'roundGain', every: int(m[1]) }) },
  { re: re('^场上每有{N}[名个]精锐干员，'), apply: (m, st) => (st.per = { what: 'elite', every: int(m[1]) }) },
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
  // 策略“重点监护”的“开始作战时”“战斗开始时”：原版在休整期结束时（prep_finish）加层数
  { re: /^(?:开始作战时|战斗开始时)，(?=使场上每个不同等阶的)/, apply: (m, st) => (st.event = { t: 'prepEnd' }) },
  { re: /^战斗开始时，?/, apply: (m, st) => (st.event = { t: 'battleStart' }) },
  {
    re: /^(?:战斗中)?当本干员身前一格的干员因特质使层数提升时，/,
    apply: (m, st) => (st.event = { t: 'layerGain', who: 'front', from: 'trait' }),
  },
  { re: /^身前一格干员提升盟约层数时，/, apply: (m, st) => (st.event = { t: 'layerGain', who: 'front', from: 'traitItem' }) },
  { re: /^休整期结束时，/, apply: (m, st) => (st.event = { t: 'prepEnd' }) },
  { re: /^被击倒时(?=召唤整备区)/, apply: (m, st) => (st.event = { t: 'death', who: 'self' }) },
  { re: /^自身被击倒时，?/, apply: (m, st) => (st.event = { t: 'death', who: 'self' }) },
  {
    re: /^自身被击倒或(?:替身与本体进行切换|与(?:替身|傀儡)发生替换)时，?/,
    apply: (m, st) => (st.event = { t: 'death', who: 'self', swap: 'yes' }),
  },
  {
    re: new RegExp(`^首次击倒${VICTIM}时，?`),
    apply(m, st) {
      st.event = { t: 'kill', who: 'self', victim: victimOf(m[1]) };
      st.conds.push({ t: 'first', per: 'battle' });
    },
  },
  { re: new RegExp(`^每?击倒(?:一名)?${VICTIM}(?:时)?，?`), apply: (m, st) => (st.event = { t: 'kill', who: 'self', victim: victimOf(m[1]) }) },
  {
    re: new RegExp(`^所有((?:【[^】]+】)+)干员每击倒(?:一名)?${VICTIM}(?:时)?，?`),
    apply: (m, st) => (st.event = { t: 'kill', who: 'allies', victim: victimOf(m[2]), bondNames: namesIn(m[1]) }),
  },
  {
    re: new RegExp(`^每击倒(\\d+)名${VICTIM}(?:时)?，?`),
    apply(m, st) {
      st.event = { t: 'kill', who: 'self', victim: victimOf(m[2]) };
      st.limit = { ...st.limit, every: Number(m[1]) };
    },
  },
  {
    // “攻击海怪敌人时，攻击力提升至150%”：伤害结算之前，目标是这种敌人
    re: new RegExp(`^攻击${KIND}敌人时，?`),
    apply(m, st) {
      st.event = { t: 'beforeHit', who: 'self' };
      st.conds.push({ t: 'enemyKind', who: 'target', kind: KIND_BY_NAME[m[1]] });
    },
  },
  // “【阿戈尔】盟约每叠加20层，使场上所有敌人侵蚀损伤冷却恢复速度+1%”：数值随盟约层数
  { re: new RegExp(`^${BONDS}盟约每叠加(\\d+)层，(?=使场上所有敌人)`), apply: (m, st) => (st.layer = { every: Number(m[2]), bondNames: namesIn(m[1]) }) },
  {
    // “【阿戈尔】盟约每叠加20层，自身及周围四格干员每次造成伤害时使目标移动速度-1%”：数值随盟约层数
    re: new RegExp(`^${BONDS}盟约每叠加(\\d+)层，自身及周围四格干员每次造成伤害时，?`),
    apply(m, st) {
      st.event = { t: 'hitDealt', who: 'selfAround4' };
      st.layer = { every: Number(m[2]), bondNames: namesIn(m[1]) };
    },
  },
  {
    // “【炎】【突袭】每叠加3层，本干员攻击束缚和停顿状态的敌人造成的伤害提升1%”：“和”指处于其中任意一种
    re: new RegExp(`^${BONDS}每叠加(\\d+)层，本干员攻击${STATUS}(?:和${STATUS})?状态的敌人(?:时)?，?`),
    apply(m, st) {
      st.event = { t: 'beforeHit', who: 'self' };
      st.conds.push({ t: 'has', who: 'target', status: statusesOf(m[3], m[4]) });
      st.layer = { every: Number(m[2]), bondNames: namesIn(m[1]) };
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
  { re: /^(攻击范围内|周围12格)每有一名敌人被击倒(?:时)?，?/, apply: (m, st) => (st.event = { t: 'death', who: m[1] === '周围12格' ? 'enemiesAround12' : 'enemiesInRange' }) },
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
    re: new RegExp(`^(?:攻击范围内每有一名敌人|(?:每当)?范围内(?:1|一)名敌人)(?:进入|陷入)?${STATUSES2}(?:时)?，?`),
    apply: (m, st) => (st.event = { t: 'enemyStatus', who: 'enemiesInRange', status: statusesOf(m[1], m[2]) }),
  },
  {
    // 敌人和我方干员都算
    re: new RegExp(`^(?:每当(?:攻击)?范围内有|(周围八格)每有一名)敌人或干员(?:进入|陷入)${STATUSES2}(?:时)?，?`),
    apply: (m, st) => (st.event = { t: 'enemyStatus', who: m[1] ? 'unitsAround8' : 'unitsInRange', status: statusesOf(m[2], m[3]) }),
  },
  { re: /^在<(标准模拟|险境模拟|绝境模拟|终极模拟)>中，?/, apply: (m, st) => st.conds.push({ t: 'difficulty', level: DIFFICULTY[m[1]] }) },
  { re: /^有(\d+)%的?概率，?/, apply: (m, st) => st.conds.push({ t: 'chance', p: Number(m[1]) / 100 }) },
  // 盟约的写法：“【叙拉古】干员部署后”“【萨尔贡】干员开启技能时”“地面干员被击倒时”（本盟约的由 sentence 换成本盟约干员）
  {
    re: new RegExp(`^(?:所有)?((?:【[^】]+】)+)干员${SUBJECT_EVENT}(?:时|后)，?`),
    apply: (m, st) => (st.event = { ...SUBJECT_EVENTS[m[2]], who: 'allies', bondNames: namesIn(m[1]) }),
  },
  { re: new RegExp(`^(地面|高台)干员${SUBJECT_EVENT}(?:时|后)，?`), apply: (m, st) => (st.event = { ...SUBJECT_EVENTS[m[2]], who: KIND_WHO[m[1]] }) },
  { re: /^(?:每次)?有干员部署时，?/, apply: (m, st) => (st.event = { t: 'deploy', who: 'allies' }) },
  { re: /^我方干员被击倒时，?/, apply: (m, st) => (st.event = { t: 'death', who: 'allies' }) },
  // “开启技能还会使所有【萨尔贡】干员攻击力+12%”：接着上一档的“【萨尔贡】干员开启技能时”
  { re: /^开启技能还会(?=使)/, apply: (m, st) => (st.event = { t: 'skillStart', who: 'members' }) },
  {
    re: /^任意((?:【[^】]+】)+)干员每消耗(\d+)发(?:子弹|弹药)(?:时)?，?/,
    apply(m, st) {
      st.event = { t: 'ammoUsed', who: 'allies', bondNames: namesIn(m[1]) };
      if (Number(m[2]) > 1) st.limit = { ...st.limit, every: Number(m[2]) };
    },
  },
  {
    re: /^(?:每回合)?首次主动刷新(?:调度中心)?后，?/,
    apply(m, st) {
      st.event = { t: 'refresh' };
      st.conds.push({ t: 'first', per: 'round' });
    },
  },
  {
    re: re('^每购买{N}名((?:【[^】]+】)*)干员，?'),
    apply(m, st) {
      st.event = { t: 'buy', who: 'allies', bondNames: namesIn(m[2]) };
      if (int(m[1]) > 1) st.limit = { ...st.limit, every: int(m[1]) };
    },
  },
  { re: /^(?:调度中心)?刷新(?:调度中心|商店)?时，?/, apply: (m, st) => (st.event = { t: 'refresh' }) },
  // ---- 调度中心（策略的写法） ----
  {
    // “每回合前2次主动刷新为特殊刷新：…”“每回合首次主动刷新为特殊刷新：…”
    re: /^每回合(?:前(\d+)次|首次)主动刷新为特殊刷新：/,
    apply(m, st) {
      st.event = { t: 'refresh' };
      if (m[1]) st.limit = { ...st.limit, perRound: Number(m[1]) };
      else st.conds.push({ t: 'first', per: 'round' });
    },
  },
  { re: /^每次主动刷新均变为特殊刷新：/, apply: (m, st) => (st.event = { t: 'refresh' }) },
  {
    // “休整期首次主动刷新后的装备购买价格降低为1”：只看本回合的第一次刷新（原版 roundStats().refreshes === 1），
    // 因此“第一次”排在行首的“达到N层”之前，第一次刷新时层数不够也算用掉
    re: /^休整期首次主动刷新后(?=的?装备购买价格)/,
    apply(m, st) {
      st.event = { t: 'refresh' };
      st.conds.unshift({ t: 'first', per: 'round' });
    },
  },
  {
    // “每回合内主动刷新4次调度中心后”：本回合第 4 次刷新时（之后由“每回合至多触发1次”限制）
    re: /^每回合内主动刷新(\d+)次(?:调度中心)?后，?/,
    apply(m, st) {
      st.event = { t: 'refresh' };
      st.conds.push({ t: 'roundCount', what: 'refreshes', n: Number(m[1]) });
    },
  },
  {
    // “升级调度中心至2、4和6级后”
    re: /^升级调度中心至(?:(2、4和6)|(\d))级后，?/,
    apply(m, st) {
      st.event = { t: 'levelUp' };
      st.conds.push(m[1] ? { t: 'shopLevel', mode: 'even' } : { t: 'shopLevel', mode: 'at', n: Number(m[2]) });
    },
  },
  { re: /^(?:每次)?升级调度中心时，?/, apply: (m, st) => (st.event = { t: 'levelUp' }) },
  {
    re: /^每回合首次(装备合并进阶|晋升精锐干员)时，?/,
    apply(m, st) {
      st.event = { t: m[1] === '装备合并进阶' ? 'itemMerge' : 'merge' };
      st.conds.push({ t: 'first', per: 'round' });
    },
  },
  {
    // “每回合首次出售初始干员时”：售出的是普通干员，且是本回合第一次（先判断是不是精锐，精锐不计次数）
    re: /^每回合首次(?:出售|售出)初始干员时，?/,
    apply(m, st) {
      st.event = { t: 'sold', who: 'allies' };
      st.conds.push({ t: 'state', who: 'self', state: 'elite', neg: 'yes' }, { t: 'first', per: 'round' });
    },
  },
  {
    re: /^偶数回合的休整期开始时，?/,
    apply(m, st) {
      st.event = { t: 'prepStart' };
      st.conds.push({ t: 'round', mode: 'even' });
    },
  },
  {
    // “每回合购买的首名【谢拉格】干员消耗资金为1”：计算价格时，这名干员属于该盟约，且本回合还没买过该盟约的干员
    re: /^每回合(?:购买的首名|首次购买的)(【[^】]+】)干员(?=消耗资金为)/,
    apply: (m, st) => (st.event = { t: 'pricing', bondNames: namesIn(m[1]), also: (ids) => [{ t: 'firstBuy', bond: ids[0] }] }),
  },
  { re: /^(?:战场上|战斗中)?每(\d+(?:\.\d+)?)秒，?/, apply: (m, st) => (st.event = { t: 'every', sec: Number(m[1]) }) },
  {
    // “【谢拉格】干员攻击不处于寒冷或冻结状态的敌人时”（由 REWRITES 的“对…敌人额外提升至”改写而来）
    re: new RegExp(`^((?:【[^】]+】)*)干员攻击(不处于)?${STATUSES2}状态的敌人时，?`),
    apply(m, st) {
      st.event = { t: 'beforeHit', who: 'allies', bondNames: namesIn(m[1]) };
      st.conds.push({ t: 'has', who: 'target', status: statusesOf(m[3], m[4]), ...(m[2] ? { neg: 'yes' } : {}) });
    },
  },
  {
    // “携带装备的【维多利亚】干员伤害提升至125%”：伤害结算之前
    re: /^(携带装备的)?((?:【[^】]+】)*)干员(?=(?:造成的)?伤害提升至)/,
    apply: (m, st) => (st.event = { t: 'beforeHit', who: m[1] ? 'equipped' : 'allies', bondNames: namesIn(m[2]) }),
  },
  {
    // “在第4回合进入休整期时”
    re: /^在?第(\d+)回合(?:进入休整期|休整期开始)时，?/,
    apply(m, st) {
      st.event = { t: 'prepStart' };
      st.conds.push({ t: 'round', mode: 'at', n: Number(m[1]) });
    },
  },
  {
    // “从第4回合开始每2回合”
    re: /^从第(\d+)回合(?:开始|起)，?每(\d+)个?回合，?/,
    apply(m, st) {
      st.event = { t: 'roundStart' };
      st.conds.push({ t: 'round', mode: 'every', n: Number(m[2]), from: Number(m[1]) });
    },
  },
  { re: /^每(?:使用|花费|消耗)(\d+)资金，?/, apply: (m, st) => (st.event = { t: 'spend', n: Number(m[1]) }) },
  {
    // “累计花费55资金后”：整局一次（原版的 band_cost_coin_reach_cnt_gain_chess_from_pool）
    re: /^累计花费(\d+)资金后，?/,
    apply(m, st) {
      st.event = { t: 'spend', n: Number(m[1]) };
      st.conds.push({ t: 'first', per: 'match' });
    },
  },
  {
    // “主动刷新6次调度中心后”：每刷新 6 次
    re: /^(?:每)?主动刷新(\d+)次(?:调度中心)?后，?/,
    apply(m, st) {
      st.event = { t: 'refresh' };
      st.limit = { ...st.limit, every: Number(m[1]) };
    },
  },
  { re: /^每个?回合开始时，/, apply: (m, st) => (st.event = { t: 'roundStart' }) },
  {
    re: /^第(\d+)回合开始时，?/,
    apply(m, st) {
      st.event = { t: 'roundStart' };
      st.conds.push({ t: 'round', mode: 'at', n: Number(m[1]) });
    },
  },
  // 没写时间的“第3回合获得”“初始获得”“每5回合获得”和“在第1回合开始时获得”：与原版的 preparation_start_* 相同，在进入休整期时
  {
    re: /^在第(\d+)回合开始时(?=获得)/,
    apply(m, st) {
      st.event = { t: 'prepStart' };
      st.conds.push({ t: 'round', mode: 'at', n: Number(m[1]) });
    },
  },
  {
    re: /^第(\d+)回合时?，?/,
    apply(m, st) {
      st.event = { t: 'prepStart' };
      st.conds.push({ t: 'round', mode: 'at', n: Number(m[1]) });
    },
  },
  {
    re: /^初始/,
    apply(m, st) {
      st.event = { t: 'prepStart' };
      st.conds.push({ t: 'round', mode: 'at', n: 1 });
    },
  },
  {
    re: /^每(\d+)个?回合/,
    apply(m, st) {
      st.event = { t: 'prepStart' };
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

/**
 * 整行改写（去掉行首的标签之后、按“；”分句之前）：把一句里的几项拆成几句，每句再按通常的写法读。
 * to(m) 返回改写后的文字；返回 null 时不改写。
 */
export const REWRITES = [
  {
    // 第二期【叙拉古】第 2 档：“【叙拉古】干员部署后还会进入等时长的隐匿状态，【叙拉古】干员在隐匿状态和脱离隐匿10秒内对敌人攻击时有3%概率造成5000点真实伤害并恐惧目标3秒”
    re: /^(【[^】]+】)干员部署后还会进入等时长的隐匿状态，\1干员在隐匿状态和脱离隐匿(\d+(?:\.\d+)?)秒内对敌人攻击时有(\d+(?:\.\d+)?)%概率造成(\d+(?:\.\d+)?)点真实伤害并恐惧目标(\d+(?:\.\d+)?)秒$/,
    to: (m) => `战斗开始时，${m[1]}干员每次上场都进入与第1档等时长的隐匿状态，脱离隐匿${m[2]}秒内仍算，期间造成伤害有${m[3]}%概率追加${m[4]}点真实伤害并恐惧${m[5]}秒`,
  },
  {
    // 第二期【卡西米尔】第 2 档：“【卡西米尔】干员阻挡敌人时每2秒对周围敌人造成120%攻击力真实伤害和0.1秒晕眩，未阻挡敌人时攻击附带30%攻击力的真实伤害”
    re: /^(【[^】]+】)干员阻挡敌人时每(\d+(?:\.\d+)?)秒对周围敌人造成(\d+(?:\.\d+)?)%攻击力真实伤害和(\d+(?:\.\d+)?)秒晕眩，未阻挡敌人时攻击附带(\d+(?:\.\d+)?)%攻击力的真实伤害$/,
    to: (m) => `${m[1]}干员阻挡敌人期间每${m[2]}秒对周围敌人造成攻击力${m[3]}%的真实伤害和${m[4]}秒晕眩；${m[1]}干员未阻挡敌人期间攻击附带攻击力${m[5]}%的真实伤害`,
  },
  {
    // 第三期【奥术】第 2 档：“场上所有敌人每次受到伤害时法术抗性-1（至多-30）”（句尾的“（至多…）”不是叠加上限）
    re: /场上所有敌人每次受到伤害时法术抗性-(\d+)（至多(-?\d+(?:\.\d+)?)）/,
    to: (m) => `${m.input.slice(0, m.index)}战斗开始时，场上所有敌人受到伤害后法术抗性降低${m[1]}点，累计下限为${m[2]}${m.input.slice(m.index + m[0].length)}`,
  },
  {
    // 【叙拉古】第三期：“每次攻击时有30%概率为敌人随机附加一个异常状态，持续2秒；敌人存在2种或以上异常状态时，每秒对自身及周围一定范围内的敌人造成100点真实伤害”
    re: /^每次攻击时有(\d+)%概率为敌人随机附加一个异常状态，持续(\d+(?:\.\d+)?)秒；敌人存在(\d+)种或以上异常状态时，每秒对自身及周围一定范围内的敌人造成(\d+(?:\.\d+)?)点真实伤害$/,
    to: (m) => `战斗开始时，本盟约干员每次对敌人造成伤害时有${m[1]}%概率使其随机获得一种异常状态，持续${m[2]}秒；战斗开始时，敌人存在${m[3]}种或以上异常状态时每秒对自身及周围的敌人造成${m[4]}点真实伤害`,
  },
  {
    // 【坚守】：“场上非【坚守】干员受到伤害时，所受伤害的40%由（所有）【坚守】干员平均承担”：战斗开始时生效的伤害分摊
    re: /(^|；)场上非(【[^】]+】)干员受到伤害时，所受伤害的(\d+)%由(?:所有)?\2干员平均承担(?=；|$)/,
    to: (m) => `${m.input.slice(0, m.index)}${m[1]}战斗开始时，${m[2]}干员平均承担其他干员所受伤害的${m[3]}%${m.input.slice(m.index + m[0].length)}`,
  },
  {
    // 【坚守】：“【坚守】干员受到伤害时，伤害来源受到850点法术伤害（每0.2秒至多触发1次）和持续5秒的40%的脆弱效果”：战斗开始时生效的反伤
    re: /(^|；)(【[^】]+】)干员受到伤害时，伤害来源受到(\d+(?:\.\d+)?)点(物理|法术|真实)伤害（每(\d+(?:\.\d+)?)秒至多触发1次）(?:和持续(\d+(?:\.\d+)?)秒的(\d+)%的脆弱效果)?$/,
    to: (m) => `${m.input.slice(0, m.index)}${m[1]}战斗开始时，${m[2]}干员受到伤害时使伤害来源受到${m[3]}点${m[4]}伤害，每名干员每${m[5]}秒至多1次${m[6] ? `，并附加持续${m[6]}秒的${m[7]}%脆弱` : ''}`,
  },
  {
    // 【维多利亚】：“…干员每携带1件装备攻击力+50%，携带进阶装备改为+80%”：与原版相同，进阶装备是在普通的基础上再加
    re: /^(.+?干员)每携带1件装备(攻击力|生命值|防御力)\+(\d+)%，携带进阶装备改为\+(\d+)%$/,
    to: (m) => `${m[1]}${m[2]}每携带1件装备+${m[3]}%，${m[2]}每携带1件进阶装备+${Number(m[4]) - Number(m[3])}%`,
  },
  {
    // 第一期【精准】：“高台干员攻击无视30%防御力和法术抗性，且攻击使目标失去特殊能力2秒”：攻击时另成一句
    re: /^(.+?干员)攻击无视(\d+%)防御力和法术抗性，且攻击使目标失去特殊能力(\d+)秒$/,
    to: (m) => `${m[1]}攻击无视${m[2]}防御力和法术抗性；${m[1]}攻击时，使目标失去特殊能力${m[3]}秒`,
  },
  {
    // 盟约【协防干员】：“…；【协防干员】伤害提升至120%，精锐【协防干员】造成伤害提升至140%”：精锐的改为 140%，不是再乘
    re: /^(.*；)?(【[^】]+】)伤害提升至(\d+)%，精锐\2造成伤害提升至(\d+)%$/,
    to: (m) => `${m[1] ?? ''}非精锐${m[2]}干员造成的伤害提升至${m[3]}%；精锐${m[2]}干员造成的伤害提升至${m[4]}%`,
  },
  {
    // “身前一格【谢拉格】【灵巧】干员每场战斗的叠层上限+75%”：原版在战斗开始时改一次
    re: /^(?!战斗开始时)(.+?)(?:每场战斗|在本回合战斗期)的叠层上限\+(\d+%?)$/,
    to: (m) => `战斗开始时，${m[1]}叠层上限+${m[2]}`,
  },
  {
    // 策略“众志合一”：“场上存在3、4或5种以上激活盟约时，所有干员攻击力、生命值分别+20/30/40%”：按已激活的盟约数分成三句
    re: /^场上存在(\d+)、(\d+)或(\d+)种以上激活盟约时，(.+?)分别\+(\d+)%?\/(\d+)%?\/(\d+)%$/,
    to: (m) => `若已激活的盟约只有${m[1]}种，${m[4]}+${m[5]}%；若已激活的盟约只有${m[2]}种，${m[4]}+${m[6]}%；若已激活的盟约至少${m[3]}种，${m[4]}+${m[7]}%`,
  },
  {
    // 策略“加急调派”：“我方干员每次部署后再部署时间减少50%”：每次部署叠加一层
    re: /^我方干员每次部署后(?:都会使自身在本场战斗内的)?(再部署时间(?:-|减少)\d+%)$/,
    to: (m) => `有干员部署时，自身${m[1]}（每次触发叠加一层）`,
  },
  {
    // 策略“食腐之蝶”：“攻击力+20%（最大200%，持续至该干员被击倒或战斗结束）”：上限是叠加的上限
    re: /^(.+?\+\d+%)（最大\+?(\d+%)，持续至(?:该干员)?被击倒或战斗结束）$/,
    to: (m) => `${m[1]}（至多+${m[2]}），持续至被击倒或战斗结束`,
  },
  {
    // 策略“墨色真颜”：开战时场上的同名干员
    re: /^若你的场上存在同名干员，这些干员(.+)$/,
    to: (m) => `战斗开始时，场上有同名干员的干员${m[1]}`,
  },
  {
    // “第8回合开始时，若仅激活了1个盟约，使其增加36层；否则使所有已激活盟约增加12层”：按已激活的盟约数分成两句
    re: /^(.*?)若仅激活了1个盟约，使其增加(\d+)层；否则使所有已激活盟约增加(\d+)层$/,
    to: (m) => `${m[1]}若已激活的盟约只有1种，所有已激活的盟约层数+${m[2]}；${m[1]}若已激活的盟约至少2种，所有已激活的盟约层数+${m[3]}`,
  },
  {
    // “<阿戈尔>干员被击倒时，提供等同于该干员等阶的<阿戈尔>盟约层数”
    re: /^(.+?)，提供等同于该干员等阶的((?:【[^】]+】)+)盟约层数$/,
    to: (m) => `${m[1]}，使已激活的${m[2]}盟约叠加等同于该干员等阶的层数`,
  },
  {
    // “在第4、7、10回合进入休整期时…”：每个回合各一句
    re: /^(.*?第)(\d+(?:、\d+)+)(回合.+)$/,
    to: (m) => m[2].split('、').map((n) => `${m[1]}${n}${m[3]}`).join('；'),
  },
  {
    // “全体【拉特兰】干员攻击力+4%，至多+200%”：上限写在括号里
    re: /^(.+?[+-]\d+(?:\.\d+)?%?)，至多(\+?\d+(?:\.\d+)?%?)$/,
    to: (m) => `${m[1]}（至多${m[2]}）`,
  },
  {
    // “下回合开始时资金+1，每回合至多3资金”：每回合的触发次数
    re: /^(.+?资金\+(\d+))(?:，每回合至多(\d+)资金|（每回合至多(\d+)资金）)$/,
    to: (m) => {
      const cap = Number(m[3] ?? m[4]);
      return cap % Number(m[2]) === 0 ? `${m[1]}（每回合至多触发${cap / Number(m[2])}次）` : null;
    },
  },
  {
    // “【谢拉格】干员伤害提升至125%，对寒冷和冻结敌人额外提升至130%”：处于这两种状态的敌人按后一个数，其他按前一个数
    re: new RegExp(`^(.+?干员)伤害提升至(\\d+%)，对${STATUS}和${STATUS}敌人额外提升至(.+)$`),
    to: (m) => `${m[1]}攻击不处于${m[3]}或${m[4]}状态的敌人时，伤害提升至${m[2]}；${m[1]}攻击${m[3]}或${m[4]}状态的敌人时，伤害提升至${m[5]}`,
  },
  {
    // “【乌萨斯】干员攻击力+5%，生命值+5%，【乌萨斯】干员击倒其他单位时为…”：属性和后面的时机各成一句
    // “造成的伤害变为弱点伤害，前3次击倒敌人时…”同样拆开
    re: /^([^时；]+?)，((?:(?:【[^】]+】)+干员|前\d+次)[^，；]*时.+)$/,
    to: (m) => (/[+-]\d|弱点伤害$/.test(m[1]) ? `${m[1]}；${m[2]}` : null),
  },
  {
    // “所有干员造成的伤害变为弱点伤害，精锐干员额外获得攻击力+16%”：后面的干员另起一句
    re: /^(.+?)，((?:所有|全体)?(?:精锐|地面|高台)?(?:【[^】]+】)*干员)额外(?:获得)?(.+)$/,
    to: (m) => `${m[1]}；${m[2]}${m[3]}`,
  },
  {
    // “使已激活的【拉特兰】层数+7、【远见】层数+3（【远见】每场战斗至多21层）”：上限只属于后一项，拆成两句
    re: /^(.*?使已激活的)((?:【[^】]+】)+层数\+\d+)、(【([^】]+)】层数\+\d+)（【([^】]+)】每场战斗至多(\d+)层）$/,
    to: (m) => (m[4] === m[5] ? `${m[1]}${m[2]}；${m[1]}${m[3]}（每场战斗至多${m[6]}层）` : null),
  },
  {
    // “使已激活的【A】层数+2（每场战斗至多32层），【B】层数+2（每场战斗至多16层）”：两项各有上限，拆成两句
    re: /^(.*?使已激活的)((?:【[^】]+】)+(?:临时)?层数\+\d+（[^（）]+）)，((?:【[^】]+】)+(?:临时)?层数\+\d+（[^（）]+）)$/,
    to: (m) => `${m[1]}${m[2]}；${m[1]}${m[3]}`,
  },
  {
    // “场上每有1名不同阶的【A】/【B】干员使已激活的【A】层数+6/【B】层数+4”（或“【A】/【B】层数+4”）：各数各的，拆成两句
    re: /^(.*?每有\d+名不同阶的)((?:【[^】]+】\/)+【[^】]+】)干员，?使已激活的(.+)$/,
    to(m) {
      const who = namesIn(m[2]);
      const pairs = m[3].split('/');
      let tail;
      if (pairs.length === who.length && pairs.every((p) => /^【[^】]+】层数\+\d+$/.test(p))) tail = pairs;
      else {
        const one = /^((?:【[^】]+】\/)+【[^】]+】)层数\+(\d+)$/.exec(m[3]);
        if (!one || namesIn(one[1]).length !== who.length) return null;
        tail = namesIn(one[1]).map((b) => `【${b}】层数+${one[2]}`);
      }
      return who.map((b, i) => `${m[1]}【${b}】干员，使已激活的${tail[i]}`).join('；');
    },
  },
];

/** 在战斗中执行的时机（其余为备战）。 */
export const isBattleEvent = (t) => TRIGGERS[t]?.side === 'battle';
