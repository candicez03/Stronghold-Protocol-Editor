// 官方说明 → 积木（规则解析）。浏览器和服务器共用，纯函数。
//
// 一行说明要么整行识别，要么整行交给 AI（parseText 的 rest）：只识别一半的积木会让人误以为效果就是如此，比无法识别更糟。
// 一行由几部分组成，每部分的写法是一张表（parse/ 下），新增一种写法只需在对应的表中加一行：
//   行首    作者的“N人：”、<时机> / <在场N名…干员> / <每叠加N层> 等标签（parse/heads.js：TIER_HEAD、TAGS）
//   句尾    （无需激活盟约）（至多N层）这类括号（parse/clauses.js：NOTES）
//   句首    “若…，”“每有…，”“开启技能时，”（parse/clauses.js：OPENERS）
//   主体    一个或多个动作，用“、”“，”分隔（parse/actions.js）
// 授予特质的一整行（parse/heads.js：GRANT_LINE）：引号里的特质按一行读，再交给授予的对象。
// 官方盟约说明中的 {i:格式}（受层数影响）见 parse/template.js，需要 ctx.templateParams。
// 用“；”分隔的几句各成一条效果。盟约名、装备名按名字查找 id（由 ctx 提供），查找不到也视为无法识别。
//
// 覆盖率见 scripts/rule-coverage.mjs（读取本机的原版，只在本机运行，不进入仓库）。

import { normalizeRule, sideOf } from './ir.js';
import { TRIGGERS, CONDITIONS, ACTIONS, WHO } from './vocab.js';
import { cleanText, whoOf } from './parse/text.js';
import { TIER_HEAD, TAGS, TIMING, GRANT_LINE } from './parse/heads.js';
import { NOTES, BENCH_TAIL, PER_ROUND_TAIL, OPENERS, REWRITES, ONCE_PER_ROUND, isBattleEvent } from './parse/clauses.js';
import { actions } from './parse/actions.js';
import { hasTemplate, readTemplate } from './parse/template.js';

export { cleanText };

/**
 * @typedef {{ attach: 'bond'|'addon'|'trait'|'band', bondByName: (name: string) => string | null, itemByName?: (name: string) => string | null,
 *   chessByName?: (name: string) => string | null, tokenByName?: (name: string) => string | null, itemsEndingWith?: (suffix: string) => string[],
 *   tierOf?: (count: number) => number | null, thisBond?: string | null, templateParams?: Map<number, { base: number, perStack: number }>,
 *   poolOdds?: (q: { kind: 'item'|'chess', common: (string|string[])[], rare: (string|string[])[], elite: boolean }) => { common: string[], rare: string[], chance: number } | null,
 *   elite?: boolean }} ParseCtx
 *   tokenByName：工程里的召唤物的名字 → key；tierOf：盟约的“在场N名”→ 档位；thisBond：正在解析的盟约自身的名字（其层数写为本盟约）；
 *   templateParams：官方盟约说明中 {i} 的数值（parse/template.js 的 templateParams）；
 *   poolOdds：“A或B，小概率获得C”在原版随机池中的概率和具体的 id（pools.js 的 poolOdds）；elite：正在解析精锐特质的说明；
 *   itemsEndingWith：名字以 suffix 结尾的其他普通装备（“特殊维式重锤”指名字以“维式重锤”结尾的几件）
 */

/** 官方盟约 name 说明中的激活规则（见 parseLine）。 */
function isActivationRule(s, name) {
  if (s === `整备区的【${name}】干员也可用于激活盟约`) return true;
  if (/^（所有干员的精锐状态均可激活本?盟约）$/.test(s)) return true;
  return name === '调和' && /^(?:【调和】)?激活时可以使场上核心盟约的激活人数\+1，【调和】干员享受(?:已激活的核心盟约|以上激活盟约)的效果$/.test(s);
}

/**
 * 一行说明 → 规则（以“；”分隔的每句各一条）。
 * @param {string} raw
 * @param {ParseCtx} ctx
 * @returns {any[] | null} 无法识别时返回 null
 */
export function parseLine(raw, ctx) {
  let s = cleanText(raw);
  if (hasTemplate(s)) return readTemplate(s, ctx.templateParams, (x) => parseLine(x, ctx));
  if (ctx.attach === 'band') {
    // 策略说明中只有名字的行、“部分干员缺席时体验可能不完整”这类提示不是效果
    s = s.replace(/^【[^】]+】/, '').replace(/^被动效果：/, '');
    if (!s || /体验可能不完整$/.test(s)) return [];
    // 策略指令的解锁条件（“第4回合解锁”“消耗资金达到60时解锁”“【伊比利亚】盟约激活人数达到4时解锁”）不是效果
    if (/^(?:第\d+回合|消耗资金达到\d+时|调度中心等级达到\d+级|(?:【[^】]+】)?盟约激活人数达到\d+时)解锁$/.test(s)) return [];
    // “初始目标生命值为45点”由策略的“初始生命值”一栏（totalHp）实现，不是积木
    if (/^初始目标生命值为\d+点$/.test(s)) return [];
    // 特殊装备、特殊法术本身的说明（“<寻呼模块>：装备时销毁…”）由原版的装备代码实现，不是策略的效果；
    // 获得这件装备的一句后面附带的说明同样去掉（“初始获得1个<商业包装方案>：每出售8名…”）
    if (/^(?:进阶)?<[^<>]+>：/.test(s)) return [];
    s = s.replace(/(获得(?:\d+|一)[件个](?:特殊装备|特殊法术|进阶)?<[^<>]+>)：[^；]*/g, '$1');
    // 策略中的名字写为 <炎>：替换为 【炎】，装备名保留 <> 供后续查找
    s = s.replace(/<([^<>]+)>(干员|盟约)/g, '【$1】$2').replace(/“(当前调度中心等级)”/g, '$1');
  }
  // 说明性的文字：核心盟约有哪些、选了某策略时效果有变化
  if (/^（核心盟约包含(?:【[^】]+】)+）$|效果会有所改变$/.test(s)) return [];
  // 官方盟约自身的激活规则（原版盟约数据的 countMode：整备区也算、按精锐棋子计数；【调和】的计数规则）。
  // 修改官方盟约时这些规则不变，不是效果；新建的盟约不能这样写
  if (ctx.attach === 'addon' && ctx.thisBond && isActivationRule(s, ctx.thisBond)) return [];
  // 特质说明开头的“【145】”“【23】”注明适用的期数，与效果无关
  if (ctx.attach === 'trait') s = s.replace(/^【\d+】/, '');
  // 普通特质说明中的“本干员合成为精锐状态后，上述…”是精锐特质的效果，精锐特质另有一行
  if (ctx.attach === 'trait' && /^本干员合成为精锐状态后，上述/.test(s)) return [];
  // “烛煌同时为【炎】【维多利亚】盟约形态”：说明干员数据中的盟约，不是效果
  if (ctx.attach === 'trait' && /^[^，【】]+同时为(?:【[^】]+】)+盟约形态$/.test(s)) return [];
  if (!s) return null;
  // 一行里写了几个时机（“<获得时>…；<战斗中>…”）：各自按一行读
  const pieces = s.split(/；(?=<)/);
  if (pieces.length > 1) {
    const all = pieces.map((p) => parseLine(p, ctx));
    return all.every((x) => x && x.length) ? all.flat() : null;
  }

  const st = { head: { tier: null, conds: [] }, whens: [] };
  const tierHead = TIER_HEAD.exec(s);
  if (tierHead) {
    st.head.tier = ctx.tierOf?.(Number(tierHead[1])) ?? null;
    if (!st.head.tier) return null;
    s = s.slice(tierHead[0].length);
  }
  const grant = GRANT_LINE.exec(s);
  if (grant) return granted(grant, st.head.tier, ctx);
  for (let m; (m = /^<([^<>]+)>/.exec(s)); s = s.slice(m[0].length)) {
    const tag = TAGS.find((x) => x.re.test(m[1]));
    if (!tag || !tag.apply(tag.re.exec(m[1]), st, ctx)) return null;
  }
  // 并列的几个时机各成一条效果
  for (const w of REWRITES) {
    const m = w.re.exec(s);
    const to = m ? w.to(m) : null;
    if (to) s = to;
  }
  const out = [];
  for (const when of st.whens.length ? st.whens : [null]) {
    // 句尾多出的“；”不算一句
    for (const part of s.split(/；(?![^（]*）)/).filter(Boolean)) {
      const r = sentence(part, { ...st.head, when }, ctx);
      if (!r) return null;
      out.push(r);
    }
  }
  return out.length ? out : null;
}

/**
 * 授予特质的一行：引号里的特质按一行读（没有 <时机> 时视为战斗中；“<开启技能时>”这类不是官方时机标签的读作句首的“开启技能时，”），
 * 每条效果都交给授予的对象。
 * 引号里只能是战斗中的效果，授予的对象按盟约筛选时盟约名要能找到。
 */
function granted(m, tier, ctx) {
  const { who, bondNames } = whoOf(m, 1);
  const whoBond = bondNames.map((n) => (ctx.thisBond && n === ctx.thisBond ? 'this' : ctx.bondByName(n)));
  if (!whoBond.every(Boolean)) return null;
  const inner = (m[5] + m[6]).replace(/^<([^<>]+)>/, (all, t) => (TIMING[t] ? all : `<战斗中>${t}，`));
  const sub = { ...ctx, attach: 'trait' };
  const rules = parseLine(inner, sub) ?? (inner.startsWith('<') ? null : parseLine(`<战斗中>${inner}`, sub));
  if (!rules || !rules.length) return null;
  const out = rules.map((r) => normalizeRule({ ...r, ...(tier ? { tier } : {}), grant: { who, whoBond } }));
  return out.every((r) => r?.grant && r.grant.who === who && (r.grant.whoBond?.length ?? 0) === whoBond.length) ? out : null;
}

/** 一句 → 一条规则。 */
function sentence(s0, head, ctx) {
  let s = s0;
  const bond = (name) => (ctx.thisBond && name === ctx.thisBond ? 'this' : ctx.bondByName(name));
  const bonds = (list) => {
    const ids = list.map(bond);
    return ids.length && ids.every(Boolean) ? ids : null;
  };

  // ---- 句尾的括号 ----
  const notes = { noActive: false, max: null, roundCap: null, battleCap: null, bench: false, shopCap: false, perBattle: null, perRound: null, grow: null, order: null, stack: false, most: null, uncapped: false, unitCap: null, proto: false, downward: null };
  s = s.replace(PER_ROUND_TAIL, (all, n) => ((notes.perRound = Number(n)), ''));
  for (let m; (m = /（([^（）]*)）$/.exec(s)); s = s.slice(0, m.index)) {
    const note = NOTES.find((x) => x.re.test(m[1]));
    // “攻击力+20%（至多+50%）”：叠加的上限属于属性提升本身（parse/actions.js 的 statBody）
    if (!note && /^至多\+/.test(m[1])) break;
    if (!note) return null;
    note.apply(note.re.exec(m[1]), notes);
  }
  s = s.replace(BENCH_TAIL, () => ((notes.bench = true), ''));

  // ---- 句首：条件、“每有…”、战斗中的时机（可以连续几个） ----
  const st = { conds: [...head.conds], per: null, layer: null, event: null, limit: null };
  for (let again = true; again; ) {
    again = false;
    for (const o of OPENERS) {
      const m = o.re.exec(s);
      if (!m) continue;
      o.apply(m, st);
      s = s.slice(m[0].length);
      again = true;
      break;
    }
  }
  const { conds, per } = st;
  if (st.event?.bondNames) {
    const { bondNames, also, ...event } = st.event;
    // 没写盟约时不筛选；只写了本盟约时就是“本盟约干员”；备战中的时机改为条件“这名干员属于…”
    const whoBond = bondNames.length ? bonds(bondNames) : [];
    if (!whoBond) return null;
    st.event = event;
    if (event.who === 'allies' && whoBond.length === 1 && whoBond[0] === 'this') st.event = { ...event, who: 'members' };
    else if (whoBond.length && TRIGGERS[event.t]?.side === 'prep') conds.push({ t: 'memberOf', bond: whoBond });
    else if (whoBond.length) st.event = { ...event, whoBond };
    if (also) conds.push(...also(whoBond));
  }
  const limit = notes.perBattle || notes.perRound ? { ...st.limit, ...(notes.perBattle ? { perBattle: notes.perBattle } : {}), ...(notes.perRound ? { perRound: notes.perRound } : {}) } : st.limit;
  let when = head.when;
  if (st.event) {
    // “<首次到达100层>调度中心刷新时…”：到达之后每次都生效，即层数至少为 N（层数不会减少）
    if (when?.t === 'layersReach') {
      conds.unshift({ t: 'layers', bond: when.bond, n: when.n });
      when = null;
    }
    if (when && when !== 'battle') return null;
    when = st.event;
  } else if (when === 'battle') when = null; // “战斗中”+ 属性：常驻

  // ---- 动作 ----
  const side = !when || isBattleEvent(when.t) ? 'battle' : 'prep';
  if (/^立刻复活[！!]?$/.test(s) && side === 'battle') s = '立刻复活';
  // “每回合至多叠加N层”：战斗中为该效果每场战斗的上限（一回合一场战斗）；每回合一次的备战时机为数值上限
  if (notes.roundCap) {
    if (side === 'battle') notes.battleCap = notes.roundCap;
    else if (when && ONCE_PER_ROUND.has(when.t) && !notes.max) notes.max = notes.roundCap;
    else return null;
  }
  const perBond = per?.bondName ? bond(per.bondName) : null;
  if (per?.bondName && !perBond) return null;
  const layerIds = st.layer ? bonds(st.layer.bondNames) : null;
  if (st.layer && !layerIds) return null;
  const value = (n) => {
    const v = per ? { n: 0, per: { add: n, what: per.what, ...(per.every > 1 ? { every: per.every } : {}), ...(perBond ? { bond: perBond } : {}) } }
      : layerIds ? { n: 0, layer: { add: n, every: st.layer.every, bond: layerIds.length > 1 ? layerIds : layerIds[0] } } : { n };
    if (notes.grow) v.grow = { add: 1, every: notes.grow };
    if (notes.max) v.max = notes.max;
    return v;
  };
  const steps = actions(s, { side, when, bond, bonds, value, notes, ctx });
  if (!steps) return null;
  // “（每次触发叠加一层）”只用于属性提升，“（最多N层）”只用于护盾（parse/actions.js 已核对层数）
  if (notes.stack && !steps.every((x) => x.t === 'buff')) return null;
  if (notes.stack) for (const x of steps) x.stack = 'yes';
  if (notes.most != null && !steps.every((x) => x.t === 'shield')) return null;
  if (notes.uncapped && !steps.every((x) => x.t === 'layerBonus')) return null;
  if (notes.unitCap && !steps.every((x) => x.t === 'benchSummon')) return null;
  if (notes.proto && !steps.every((x) => x.t === 'chess' && x.fromPool === 'yes')) return null;
  // 激活规则由原版的盟约数据决定，只有官方盟约本身的说明可以这样写
  if (notes.downward && (ctx.attach !== 'addon' || notes.downward.bond !== ctx.thisBond)) return null;
  // 回复技力需要一个时机，常驻的“获得N点技力”含义不明
  if (!when && steps.some((x) => x.t === 'sp')) return null;
  if (notes.bench === true) conds.push({ t: 'inBench' });
  else if (notes.bench) {
    const ids = bonds(notes.bench);
    if (!ids) return null;
    conds.push({ t: 'inBench', need: 'active', bond: ids });
  }
  // 没有时机的：购买价格在“调度中心计算购买价格时”，售出价格在“售出本干员时”，其他为战斗中常驻（属性）
  if (!when) when = steps.every((x) => x.t === 'price') ? { t: 'pricing' } : steps.every((x) => x.t === 'sellPrice') ? { t: 'sold', who: 'self' } : { t: 'always' };
  const rule = normalizeRule({ id: 'r1', when, if: conds, do: steps, ...(head.tier ? { tier: head.tier } : {}), ...(limit ? { limit } : {}) });
  return rule && rule.do.length === steps.length && rule.if.length === conds.length && sidesOk(rule) ? rule : null;
}

/** 条件、动作和对象都能用在触发的这一边（战斗 / 备战）。不能时整句无法识别，而不是读出一条会被检查标出的效果。 */
function sidesOk(rule) {
  const side = sideOf(rule);
  const fits = (def) => !def || def.side === 'both' || def.side === side;
  return rule.if.every((c) => fits(CONDITIONS[c.t]) && fits(WHO[c.who])) && rule.do.every((a) => fits(ACTIONS[a.t]) && fits(WHO[a.who]));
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
