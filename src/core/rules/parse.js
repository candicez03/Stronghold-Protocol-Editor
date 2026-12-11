// 官方说明 → 积木（规则解析）。浏览器和服务器共用，纯函数。
//
// 一行说明要么整行识别，要么整行交给 AI（parseText 的 rest）：只识别一半的积木会让人误以为效果就是如此，比无法识别更糟。
// 识别方式是一组句式：开头的 <时机> / <在场N名…干员> / <每叠加N层> 标签，句首的“若…，”“每有…，”“开启技能时，”，
// 句尾的（无需激活盟约）（至多N层）这类括号，中间是一个或多个动作（用“、”“，”分隔）。用“；”分隔的几句各成一条效果。
// 盟约名、装备名按名字查找 id（由 ctx 提供），查找不到也视为无法识别。
//
// 覆盖率见 scripts/rule-coverage.mjs（读取本机的原版，只在本机运行，不进入仓库）。

import { normalizeRule } from './ir.js';

/** <时机> 标签 → 触发。'battle' 为“战斗中”，需要结合后面的句子判断。 */
const TIMING = {
  获得时: { t: 'gain', who: 'self' },
  售出时: { t: 'sold', who: 'self' },
  休整期结束时: { t: 'prepEnd' },
  进入休整期时: { t: 'prepStart' },
  战斗开始时: { t: 'battleStart' },
  部署时: { t: 'deploy', who: 'self' },
  刷新时: { t: 'refresh' },
  战斗结束时: { t: 'battleEnd' },
  被击倒时: { t: 'death', who: 'self' },
  战斗中: 'battle',
};

/** 每回合只触发一次的备战时机：“每回合至多叠加N层”即数值的上限。 */
const ONCE_PER_ROUND = new Set(['prepEnd', 'prepStart', 'roundStart', 'battleEnd', 'income']);

const NUM_CN = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const int = (s) => (s in NUM_CN ? NUM_CN[s] : Number(s));
const N = '(\\d+(?:\\.\\d+)?|[一两二三四五六])';
const re = (src) => new RegExp(src.replace(/\{N\}/g, N));

/** 去掉原版的富文本标记（<@ba.vup>+5</>）、“(已获得{showtag_value_1}名)”这类实时计数和多余的空白。 */
export function cleanText(s) {
  return String(s ?? '')
    .replace(/<@[^>]*>|<\/>|<\$[^>]*>/g, '')
    .replace(/\([^()]*\{showtag_[^}]*\}[^()]*\)/g, '')
    .replace(/[ \u3000]+/g, '')
    .trim();
}

/** 【A】【B】、【A】和【B】 → ['A', 'B']。 */
const namesIn = (s) => [...s.matchAll(/【([^】]+)】/g)].map((m) => m[1]);
const BONDS = '((?:【[^】]+】(?:和|、)?)+)';

/**
 * @typedef {{ attach: 'bond'|'addon'|'trait'|'band', bondByName: (name: string) => string | null, itemByName?: (name: string) => string | null,
 *   tierOf?: (count: number) => number | null, thisBond?: string | null }} ParseCtx
 *   tierOf：盟约的“在场N名”→ 档位；thisBond：正在解析的盟约自身的名字（其层数写为本盟约）
 */

/**
 * 一行说明 → 规则（以“；”分隔的每句各一条）。
 * @param {string} raw
 * @param {ParseCtx} ctx
 * @returns {any[] | null} 无法识别时返回 null
 */
export function parseLine(raw, ctx) {
  let s = cleanText(raw);
  if (ctx.attach === 'band') {
    // 策略说明中只有名字的行、“部分干员缺席时体验可能不完整”这类提示不是效果
    s = s.replace(/^【[^】]+】/, '');
    if (!s || /体验可能不完整$/.test(s)) return [];
    // 策略中的名字写为 <炎>：替换为 【炎】，装备名保留 <> 供后续查找
    s = s.replace(/<([^<>]+)>干员/g, '【$1】干员');
  }
  // 特质说明开头的“【145】”“【23】”注明适用的期数，与效果无关
  if (ctx.attach === 'trait') s = s.replace(/^【\d+】/, '');
  if (!s) return null;

  // 作者的写法“3人：…”“6 人时：…”：与官方的“<在场N名…干员>”相同，表示该档的效果
  let tier = null;
  const tierHead = /^(\d{1,3})\s*(?:人|名)(?:档|时)?\s*[：:]\s*/.exec(s);
  if (tierHead) {
    tier = ctx.tierOf?.(Number(tierHead[1])) ?? null;
    if (!tier) return null;
    s = s.slice(tierHead[0].length);
  }

  // ---- 开头的标签：整行共用 ----
  const head = { when: null, tier, conds: [] };
  // “<进入休整期时><休整期结束时>…”：两个时机各触发一次，各成一条效果
  const whens = [];
  for (let m; (m = /^<([^<>]+)>/.exec(s)); s = s.slice(m[0].length)) {
    const tag = m[1];
    let t;
    if (tag in TIMING) {
      // 只有备战的时机可以并列；“战斗中”和按层数的时机只能单独出现
      if (whens.length && (TIMING[tag] === 'battle' || whens.some((w) => w === 'battle' || !Object.values(TIMING).includes(w)))) return null;
      whens.push(TIMING[tag]);
    } else if ((t = /^在场(\d+)名(?:不同的?)?【([^】]+)】干员$/.exec(tag))) {
      head.tier = ctx.tierOf?.(Number(t[1])) ?? null;
      if (!head.tier) return null;
    } else if ((t = /^每叠加(\d+)层$/.exec(tag)) && ctx.thisBond && !whens.length) {
      whens.push({ t: 'layersEvery', bond: 'this', n: Number(t[1]) });
    } else if ((t = /^首次到达(\d+)层$/.exec(tag)) && ctx.thisBond && !whens.length) {
      whens.push({ t: 'layersReach', bond: 'this', n: Number(t[1]) });
    } else if ((t = /^达到(\d+)层$/.exec(tag)) && ctx.thisBond) {
      head.conds.push({ t: 'layers', bond: 'this', n: Number(t[1]) });
    } else return null;
  }
  const out = [];
  for (const when of whens.length ? whens : [null]) {
    for (const part of s.split('；')) {
      const r = sentence(part, { ...head, when }, ctx);
      if (!r) return null;
      out.push(r);
    }
  }
  return out.length ? out : null;
}

/** 一句 → 一条规则。 */
function sentence(s0, head, ctx) {
  let s = s0;
  const bond = (name) => (ctx.thisBond && name === ctx.thisBond ? 'this' : ctx.bondByName(name));
  const bonds = (list) => {
    const ids = list.map(bond);
    return ids.length && ids.every(Boolean) ? ids : null;
  };
  let when = head.when;
  const conds = [...head.conds];

  // ---- 句尾的括号 ----
  const notes = { noActive: false, max: null, roundCap: null, battleCap: null, bench: false, shopCap: false };
  for (let m; (m = /（([^（）]*)）$/.exec(s)); s = s.slice(0, m.index)) {
    const n = m[1];
    let t;
    if (n === '无需激活盟约') notes.noActive = true;
    else if ((t = /^(?:自身售出价格)?至多(?:为)?(\d+)层?$/.exec(n))) notes.max = Number(t[1]);
    else if ((t = /^每回合至多(?:叠加)?(\d+)层$/.exec(n))) notes.roundCap = Number(t[1]);
    else if ((t = /^每场(?:战斗|作战)至多(?:叠加)?(\d+)层$/.exec(n))) notes.battleCap = Number(t[1]);
    else if (n === '不高于当前调度中心等级') notes.shopCap = true;
    else if (n === '此干员在整备区也生效' || n === '此干员在整备区时也有效') notes.bench = true;
    else return null;
  }
  s = s.replace(/，此干员在整备区时?也(?:有效|生效)$/, () => ((notes.bench = true), ''));

  // ---- 句首：条件、“每有…”、战斗中的时机 ----
  let per = null;
  let event = null;
  let limit = null;
  const take = (r, fn) => {
    const m = r.exec(s);
    if (!m) return false;
    fn(m);
    s = s.slice(m[0].length);
    return true;
  };
  for (let again = true; again; ) {
    again =
      take(/^若为本回合首次主动刷新，/, () => conds.push({ t: 'first', per: 'round' })) ||
      take(/^若同一行有(\d+)名干员，/, (m) => conds.push({ t: 'sameRow', n: Number(m[1]) })) ||
      take(/^若当前为奇数回合，/, () => conds.push({ t: 'roundEvery', n: 2, from: 1 })) ||
      take(/^场上每有一名携带装备的干员，/, () => (per = { what: 'equipped' })) ||
      take(re('^本回合每刷新过{N}次，'), (m) => (per = { what: 'roundRefresh', every: int(m[1]) })) ||
      take(re('^本回合每花费{N}资金，'), (m) => (per = { what: 'roundSpend', every: int(m[1]) })) ||
      take(re('^(?:本回合|当前休整期)每获得过{N}名干员，'), (m) => (per = { what: 'roundGain', every: int(m[1]) })) ||
      take(/^每有一名存活的我方干员，/, () => (per = { what: 'alive' })) ||
      take(/^首次开启技能时，?/, () => ((event = { t: 'skillStart', who: 'self' }), conds.push({ t: 'first', per: 'battle' }))) ||
      take(/^(?:每次)?开启技能时，?/, () => (event = { t: 'skillStart', who: 'self' })) ||
      take(/^部署时，?/, () => (event = { t: 'deploy', who: 'self' })) ||
      take(/^战斗开始时，?/, () => (event = { t: 'battleStart' })) ||
      take(/^休整期结束时，/, () => (event = { t: 'prepEnd' })) ||
      take(/^自身被击倒时，?/, () => (event = { t: 'death', who: 'self' })) ||
      take(/^首次击倒敌人时，?/, () => ((event = { t: 'kill', who: 'self' }), conds.push({ t: 'first', per: 'battle' }))) ||
      take(/^每击倒一名敌人，?/, () => (event = { t: 'kill', who: 'self' })) ||
      take(/^前(\d+)次击倒敌人时，?/, (m) => ((event = { t: 'kill', who: 'self' }), (limit = { perBattle: Number(m[1]) }))) ||
      take(/^(?:攻击范围内每有一名敌人进入冻结|每当范围内(?:1|一)名敌人进入冻结时)，?/, () => (event = { t: 'enemyStatus', who: 'enemiesInRange', status: 'freeze' })) ||
      take(/^有(\d+)%概率，?/, (m) => conds.push({ t: 'chance', p: Number(m[1]) / 100 })) ||
      take(/^第(\d+)回合(?:开始时)?，?/, (m) => ((event = { t: 'roundStart' }), conds.push({ t: 'round', n: Number(m[1]) }))) ||
      take(/^初始/, () => ((event = { t: 'roundStart' }), conds.push({ t: 'round', n: 1 }))) ||
      take(/^每(\d+)个?回合/, (m) => ((event = { t: 'roundStart' }), conds.push({ t: 'roundEvery', n: Number(m[1]), from: Number(m[1]) }))) ||
      take(/^战斗中前(\d+)个被击倒的干员/, (m) => ((event = { t: 'death', who: 'allies' }), (limit = { perBattle: Number(m[1]) })));
  }
  if (event) {
    if (when && when !== 'battle') return null;
    when = event;
  } else if (when === 'battle') when = null; // “战斗中”+ 属性：常驻

  // ---- 动作 ----
  const side = !when ? 'battle' : ['battleStart', 'deploy', 'skillStart', 'death', 'kill', 'enemyStatus'].includes(when.t) ? 'battle' : 'prep';
  if (/^立刻复活[！!]?$/.test(s) && side === 'battle') s = '立刻复活';
  // “每回合至多叠加N层”：战斗中为该效果每场战斗的上限（一回合一场战斗）；每回合一次的备战时机为数值上限
  if (notes.roundCap) {
    if (side === 'battle') notes.battleCap = notes.roundCap;
    else if (when && ONCE_PER_ROUND.has(when.t) && !notes.max) notes.max = notes.roundCap;
    else return null;
  }
  const value = (n) => {
    const v = per ? { n: 0, per: { add: n, what: per.what, ...(per.every > 1 ? { every: per.every } : {}) } } : { n };
    if (notes.max) v.max = notes.max;
    return v;
  };
  const steps = actions(s, { side, bond, bonds, value, notes, ctx, per });
  if (!steps) return null;
  // 回复技力需要一个时机，常驻的“获得N点技力”含义不明
  if (!when && steps.some((x) => x.t === 'sp')) return null;
  if (notes.bench) conds.push({ t: 'inBench' });
  // 没有时机的：战斗中常驻（属性）或价格（视为获得时即已修改）
  if (!when) when = steps.every((x) => x.t === 'price' || x.t === 'sellPrice') ? { t: 'gain', who: 'self' } : { t: 'always' };
  const rule = normalizeRule({ id: 'r1', when, if: conds, do: steps, ...(head.tier ? { tier: head.tier } : {}), ...(limit ? { limit } : {}) });
  return rule && rule.do.length === steps.length && rule.if.length === conds.length ? rule : null;
}

const STAT = { 攻击力: 'atkPct', 生命值: 'hpPct', 生命上限: 'hpPct', 防御力: 'defPct' };

/** “攻击力+1%”“攻击力和生命值+2%”“攻击速度+0.5”“技力自然回复速度+0.15/秒”“再部署时间-1.5%” → 属性提升。 */
function statSteps(s, who, value) {
  let m;
  if ((m = /^(攻击力|生命值|生命上限|防御力)(?:和(攻击力|生命值|生命上限|防御力))?\+(\d+(?:\.\d+)?)%$/.exec(s))) {
    return [m[1], m[2]].filter(Boolean).map((k) => ({ t: 'buff', who, stat: STAT[k], value: value(Number(m[3]) / 100), dur: 'battle' }));
  }
  if ((m = /^(?:技力自然|自然技力)(?:恢复|回复)速度\+(\d+(?:\.\d+)?)\/秒$/.exec(s))) return [{ t: 'buff', who, stat: 'spRegen', value: value(Number(m[1])), dur: 'battle' }];
  if ((m = /^攻击速度\+(\d+(?:\.\d+)?)$/.exec(s))) return [{ t: 'buff', who, stat: 'aspd', value: value(Number(m[1])), dur: 'battle' }];
  if ((m = /^再部署时间-(\d+(?:\.\d+)?)%$/.exec(s))) return [{ t: 'buff', who, stat: 'respawnPct', value: value(-Number(m[1]) / 100), dur: 'battle' }];
  return null;
}

/** 句子主体 → 动作。无法识别时返回 null。 */
function actions(s, { side, bond, bonds, value, notes, ctx }) {
  let m;
  // “【A】【B】每叠加3层，本干员攻击力+1%，攻击速度+0.5”：属性随这些已激活盟约的层数增加
  if ((m = re(`^${BONDS}(?:盟约)?每叠加(\\d+)层，本干员(.+)$`).exec(s)) && side === 'battle') {
    const ids = bonds(namesIn(m[1]));
    if (!ids) return null;
    const every = Number(m[2]);
    const layered = (n) => ({ n: 0, layer: { add: n, every, bond: ids.length > 1 ? ids : ids[0] } });
    const out = [];
    for (const part of m[3].split(/[，、]/)) {
      const got = statSteps(part, 'self', layered);
      if (!got) return null;
      out.push(...got);
    }
    return out;
  }
  if ((m = /^所有干员(.+)$/.exec(s))) {
    const got = statSteps(m[1], 'allies', (n) => ({ n }));
    if (got) return got;
  }
  // 盟约中的写法：“所有成员”“本盟约干员”“【本盟约名】干员”指本盟约的干员
  if (ctx.attach === 'bond' || ctx.attach === 'addon') {
    const own = /^(?:所有|全体)?(?:成员|盟约成员|本盟约干员)(.+)$/.exec(s) ?? (ctx.thisBond ? /^【([^】]+)】干员(.+)$/.exec(s) : null);
    if (own && (own.length === 2 || own[1] === ctx.thisBond)) {
      const got = statSteps(own[own.length - 1], 'members', (n) => ({ n }));
      if (got) return got;
    }
  }
  {
    const got = statSteps(s, 'self', (n) => ({ n }));
    if (got) return got;
  }
  if ((m = /^购买价格为(\d+)$/.exec(s))) return [{ t: 'price', who: 'self', value: { n: Number(m[1]) }, set: 'set' }];
  if ((m = /^售出价格为(\d+)$/.exec(s))) return [{ t: 'sellPrice', value: { n: Number(m[1]) }, set: 'set' }];
  if ((m = /^自身售出价格\+(\d+)$/.exec(s))) return [{ t: 'sellPrice', value: value(Number(m[1])), set: 'add' }];
  if ((m = re('^(?:使|进入)?下个休整期额外获得{N}资金$').exec(s))) return [{ t: 'nextFunds', value: value(int(m[1])) }];
  if ((m = re('^获得{N}次免费刷新$').exec(s))) return [{ t: 'freeRefresh', value: value(int(m[1])) }];
  if ((m = re('^获得(?:一次)?{N}资金$').exec(s))) return [{ t: 'funds', value: value(int(m[1])) }];
  if (s === '立刻复活') return [{ t: 'revive', who: 'self' }];
  if ((m = re('^(?:使)?(自身|身前一格(?:的)?干员|身后一格(?:的)?干员)(?:回复|获得){N}点(?:技力|sp)$').exec(s)) && side === 'battle') {
    return [{ t: 'sp', who: m[1] === '自身' ? 'self' : m[1].startsWith('身前') ? 'front' : 'behind', value: value(int(m[2])) }];
  }
  if ((m = re('^获得{N}[件个](?:特殊装备|特殊法术)?<([^<>]+)>$').exec(s))) {
    const item = ctx.itemByName?.(m[2]);
    return item ? [{ t: 'item', item, count: value(int(m[1])) }] : null;
  }
  if ((m = re('^获得{N}[件个]“([^”]+)”$').exec(s)) || (m = re('^获得{N}件([^“”，、]+)$').exec(s))) {
    const item = ctx.itemByName?.(m[2]);
    if (item) return [{ t: 'item', item, count: value(int(m[1])) }];
    return null;
  }
  if ((m = re('^获得{N}件随机装备$').exec(s)) && notes.shopCap) return [{ t: 'randomItem', count: value(int(m[1])) }];
  if ((m = /^获得一次特殊刷新，下次刷新至少出现一名(.+?)干员$/.exec(s))) {
    const b = bond(m[1]);
    return b ? [{ t: 'specialRefresh', bond: b }] : null;
  }
  if ((m = /^使随机一个已激活的盟约层数\+(\d+)，重复(\d+)次$/.exec(s))) {
    return Array.from({ length: Number(m[2]) }, () => ({ t: 'layers', which: 'random', value: value(Number(m[1])), needActive: 'yes' }));
  }
  // 层数：一个或多个（“【炎】层数+6、【奇迹】层数+3”“…，【奇迹】层数+3”）
  const out = [];
  for (const part of s.split(/[、，]/)) {
    const step = layerStep(part.replace(/^使/, ''), { side, bonds, value, notes });
    if (!step) return null;
    out.push(step);
  }
  return out;
}

function layerStep(s, { side, bonds, value, notes }) {
  let m;
  const n = (x) => value(Number(x));
  const active = notes.noActive ? 'no' : 'yes';
  if ((m = re(`^(?:已激活的)?${BONDS}(?:盟约)?(临时)?层数\\+(\\d+)$`).exec(s)) && (side === 'battle' || /^已激活的/.test(s) || !m[2])) {
    const ids = bonds(namesIn(m[1]));
    if (!ids) return null;
    if (side === 'battle') {
      if (!/^已激活的/.test(s) || value(1).per) return null;
      return { t: 'battleLayers', bond: ids, value: n(m[3]), temp: m[2] ? 'yes' : 'no', cap: notes.battleCap ?? 0 };
    }
    if (m[2]) return null;
    return { t: 'layers', which: 'pick', bond: ids, value: n(m[3]), needActive: /^已激活的/.test(s) ? 'yes' : active };
  }
  if ((m = /^自身已激活的盟约层数\+(\d+)$/.exec(s))) {
    if (side === 'battle') return value(1).per ? null : { t: 'battleLayers', bond: ['ownActive'], value: n(m[1]), temp: 'no', cap: notes.battleCap ?? 0 };
    return { t: 'layers', which: 'ownActive', value: n(m[1]), needActive: 'yes' };
  }
  if (side !== 'prep') return null;
  if ((m = /^(?:当前)?所有已激活的盟约层数\+(\d+)$/.exec(s))) return { t: 'layers', which: 'allActive', value: n(m[1]), needActive: 'yes' };
  if ((m = /^自身所属的?盟约层数\+(\d+)$/.exec(s))) return { t: 'layers', which: 'own', value: n(m[1]), needActive: active };
  if ((m = /^(?:当前)?(?:已)?激活且层数最多的盟约层数\+(\d+)$/.exec(s))) return { t: 'layers', which: 'top', value: n(m[1]), needActive: 'yes' };
  if ((m = /^自身及身(前|后)一格干员的?已激活的?盟约(?:分别各?)?层数\+(\d+)$/.exec(s))) {
    return { t: 'layers', which: 'neighbors', dir: m[1] === '前' ? 'front' : 'behind', value: n(m[2]), needActive: 'yes' };
  }
  return null;
}

/**
 * 多行说明 → 规则（id 依次编号）和无法识别的行。
 * @param {string} text
 * @param {ParseCtx} ctx
 * @returns {{ rules: any[], rest: string[] }}
 */
export function parseText(text, ctx) {
  const rules = [];
  const rest = [];
  for (const line of String(text ?? '').split(/\n+/).map((x) => x.trim()).filter(Boolean)) {
    const got = parseLine(line, ctx);
    if (!got) rest.push(cleanText(line));
    // [] 表示“不是效果”的行（策略名、提示），跳过
    else for (const r of got) rules.push({ ...r, id: `r${rules.length + 1}` });
  }
  return { rules, rest };
}

/**
 * 普通和精锐的同一条特质（数字不同）合并为一条规则：精锐的数写入 value 的 elite / per.eliteAdd / per.eliteEvery。
 * 两者除了这些数还有其他差异时返回 null。
 * @param {any} normal @param {any} elite 已规整的规则
 */
export function mergeElite(normal, elite) {
  if (!normal || !elite) return null;
  const out = structuredClone(normal);
  let ok = true;
  const isValue = (x) => x && typeof x === 'object' && typeof x.n === 'number' && !Array.isArray(x);
  const walk = (a, b) => {
    if (!ok) return;
    if (isValue(a) && isValue(b)) {
      if (b.n !== a.n) a.elite = b.n;
      if (a.per && b.per) {
        if (b.per.add !== a.per.add) a.per.eliteAdd = b.per.add;
        if ((b.per.every ?? 1) !== (a.per.every ?? 1)) a.per.eliteEvery = b.per.every ?? 1;
      }
      const strip = (v) => JSON.stringify({ ...v, n: 0, elite: undefined, per: v.per ? { ...v.per, add: 0, every: undefined, eliteAdd: undefined, eliteEvery: undefined } : undefined });
      if (strip(a) !== strip(b)) ok = false;
      return;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) ok = false;
      else a.forEach((x, i) => (x && typeof x === 'object' ? walk(x, b[i]) : x !== b[i] && (ok = false)));
      return;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) {
        if (k === 'id') continue;
        if (a[k] && typeof a[k] === 'object') walk(a[k], b[k]);
        else if (a[k] !== b[k]) ok = false;
      }
      return;
    }
    if (a !== b) ok = false;
  };
  walk(out, elite);
  return ok ? normalizeRule(out) : null;
}
