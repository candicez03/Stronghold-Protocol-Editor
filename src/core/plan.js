// 新建向导：作者用自己的话描述想做什么，编辑器边写边拆分为一份计划（可以去掉不要的项目和干员、换边），
// 点击“开始”后建好盟约、召唤物等草稿，并生成待办清单，引导作者逐项细调。名字、档位、效果等在各自的页面中修改，向导不重复提供。
//
//   计划项（draft）  { id, kind, on, ...字段 }    只存在于向导中，开始后转为草稿和待办
//   更正（fixes）    { off, gone, side }          作者对计划的更正；描述每次改动都重新识别，更正按名字保留
//   待办（todo）     { id, kind, ref, title, detail, target, done }   保存在工程的 plan.todos 中
//
// 识别只依靠规则（盟约名、势力名、干员名、“N人：”这类写法和几个关键词），识别不准的地方由作者在预览中修改。

import { FACTIONS } from './bonds.js';

export const PLAN_LIMITS = Object.freeze({ text: 4000, items: 24, todos: 64 });

const KINDS = new Set(['newBond', 'addon', 'join', 'traits', 'summon', 'roster', 'numbers', 'band']);
/** 可以只改数值的类别（左侧列表） */
const LISTS = new Set(['bond', 'band', 'enemy', 'item', 'token']);
const TRAIT_WORDS = /特质|获得时|休整期|售出时|部署时|上场时/;
const SUMMON_VERBS = '(?:放|召唤|出现|部署|摆|生成|造)';
const SUMMON_TAIL = '(?:机|炮|塔|台|兽|偶|装置|无人机|机器人|傀儡|分身|哨兵|载具)';
const COUNT = '(?:一|两|二|三|四|五|几|\\d+)?(?:台|个|架|只|座|名|具|辆)?';

/**
 * 计划中可识别的名字：该版本的官方盟约、策略、商店和自选干员，以及其他一期才有的干员（others）。
 * @typedef {{ bonds: { id: string, name: string, thresholds: number[] }[], bands: { id: string, name: string }[],
 *   shop: { charId: string, name: string, faction: string | null }[], diy: { charId: string, name: string, factions: string[] }[],
 *   others?: { charId: string, name: string, faction: string | null, canShop: boolean, canDiy: boolean }[] }} PlanCtx
 */

const clean = (s) => String(s ?? '').replace(/「/g, '“').replace(/」/g, '”').replace(/\r/g, '');

/**
 * 按“N人：”拆开描述：每段的 head 为档位之前的文字（没有档位时为整段），tier 为该档的效果。
 * @returns {{ head: string, tier: { n: number, text: string } | null }[]}
 */
function segments(text) {
  return clean(text).split(/[\n；;]+/).map((raw) => {
    const seg = raw.trim();
    const m = /(\d{1,3})\s*(?:人|名)(?:档|时)?\s*[：:]\s*(.+)$/.exec(seg);
    const n = m ? Number(m[1]) : 0;
    return m && n >= 1 && n <= 100 ? { head: seg.slice(0, m.index), tier: { n, text: m[2].trim() } } : { head: seg, tier: null };
  });
}

/** “3人：…”“6 人时：…” → [{ n, text }]。 */
export function tierLines(text) {
  return segments(text).flatMap((x) => (x.tier ? [x.tier] : []));
}

/** 盟约名前面的动词、量词和“叫做”这类词：“改拉特兰盟约”“新建一个冰雪盟约”“名字叫冰雪盟约”。 */
const NAME_LEAD = /^(?:想要|想|要|我|新建|新增|加个|加|做|添加|写|弄|设计|修改|改一下|改改|改|调整|顺便|再|把|给|让|将|一个|一种|两个|几个|个|新的|名字叫做|名字叫|名字是|名叫|名为|叫做|叫|称为|是)+/;
/** 不是名字的词 */
const NOT_NAME = /^(?:官方|新|新的|这个|那个|一个|两个|几个|这|那|该|本)?$/;

/** 描述中提到的盟约名：“加个拉特兰盟约”“新建“冰雪”盟约”“新盟约叫冰雪”“冰雪盟约和火焰盟约”。 */
function bondNamesIn(text) {
  const names = [];
  const one = (raw) => {
    let name = raw.trim().replace(NAME_LEAD, '').replace(/盟约$/, '').replace(/的$/, '').trim();
    // “和火焰”：连接词后面还有两个字以上时去掉（“和平”不变）
    if (/^[和与及]/.test(name) && name.length >= 3) name = name.slice(1);
    if (!NOT_NAME.test(name) && name.length <= 12 && !names.includes(name)) names.push(name);
  };
  // “冰雪和火焰”：两边都有两个字以上时分开
  const add = (raw) => {
    const parts = raw.split(/[、，,]|(?<=[一-鿿]{2})[和与及](?=[一-鿿]{2})/);
    for (const p of parts) one(p);
  };
  for (const m of text.matchAll(/[“"]([^”"\n]{1,12})[”"]\s*盟约/g)) add(m[1]);
  // “新建盟约“冰雪””“新盟约：“冰雪””
  for (const m of text.matchAll(/盟约[：:]?\s*[“"]([^”"\n]{1,12})[”"]/g)) add(m[1]);
  // “新盟约叫“冰雪””“盟约名为冰雪”
  for (const m of text.matchAll(/盟约[，,]?(?:名字叫做|名字叫|名字是|名叫|名为|叫做|叫|称为)\s*[“"]?([一-鿿A-Za-z0-9·]{1,12})[”"]?/g)) add(m[1]);
  for (const m of text.matchAll(/(?:新建|新增|加|做|添加|写|弄|设计)(?:一个|个)?(?:新的)?([一-鿿A-Za-z0-9·]{1,12}?)盟约/g)) add(m[1]);
  for (const m of text.matchAll(/([一-鿿]{2,8})盟约/g)) add(m[1]);
  return names;
}

/** 描述中提到的召唤物名字。 */
function summonNamesIn(text) {
  const names = [];
  const re = new RegExp(`${SUMMON_VERBS}(?:出)?${COUNT}[“"]?([\\u4e00-\\u9fffA-Za-z0-9]{1,10}?${SUMMON_TAIL})[”"]?`, 'g');
  for (const m of text.matchAll(re)) if (!names.includes(m[1])) names.push(m[1]);
  const quoted = new RegExp(`${SUMMON_VERBS}(?:出)?${COUNT}[“"]([^”"\\n]{1,12})[”"]`, 'g');
  for (const m of text.matchAll(quoted)) if (!names.includes(m[1])) names.push(m[1]);
  return names;
}

/** 描述中提到的名字，长的优先：写了“新约能天使”时不再算提到“能天使”。 */
function namesIn(text, names) {
  const out = [];
  let rest = text;
  for (const n of [...new Set(names)].filter((x) => x && x.length >= 2).sort((a, b) => b.length - a.length)) {
    if (!rest.includes(n)) continue;
    out.push(n);
    rest = rest.split(n).join('\n');
  }
  return out;
}

/** 是否写明把这名干员放进自选：“隐现放进自选”“自选加上隐现”。 */
function nearDiy(text, name) {
  return text.split(/[\n。；;，,]/).some((s) => s.includes(name) && s.includes('自选'));
}

let seq = 0;
const itemId = () => `i${Date.now().toString(36)}${(seq++).toString(36)}`;

/**
 * 一条空的计划项。
 * @param {string} kind @param {PlanCtx} ctx
 */
export function blankItem(kind, ctx) {
  const id = itemId();
  if (kind === 'newBond') return { id, kind, on: true, name: '新盟约', thresholds: [3, 6], faction: null, members: [], diyMembers: [], intent: '' };
  if (kind === 'addon' || kind === 'join') return { id, kind, on: true, bond: ctx.bonds[0]?.id ?? '', intent: '', members: [], diyMembers: [] };
  if (kind === 'traits') return { id, kind, on: true, bondRef: null, operators: [] };
  if (kind === 'summon') return { id, kind, on: true, name: '新召唤物' };
  if (kind === 'band') return { id, kind, on: true, band: ctx.bands[0]?.id ?? '' };
  if (kind === 'roster') return { id, kind, on: true, operators: [] };
  return { id, kind, on: true };
}

/**
 * 作者的描述（和指定的常见目标）→ 计划。
 * switches：提到的其他一期的干员，开始时加入这一期的商店或自选。
 * @param {string} text @param {string[]} goals @param {PlanCtx} ctx
 * @returns {{ items: any[], notes: string[], switches: Record<string, 'shop'|'diy'> }}
 */
export function draftPlan(text, goals, ctx) {
  const t = clean(text).slice(0, PLAN_LIMITS.text);
  const wanted = new Set((goals ?? []).filter((g) => KINDS.has(g)));
  const items = [];
  const notes = [];
  const parts = segments(t);
  /** 各档效果以外的文字：效果中提到的盟约（“使炎盟约层数+4”）不是要做的盟约 */
  const outside = parts.map((x) => x.head).join('\n');
  // 官方盟约名本身可能以“盟约”结尾（描述中的“测试盟约”只截取到“测试”），两种写法都识别
  const officialByName = new Map(ctx.bonds.flatMap((b) => [[b.name, b], [b.name.replace(/盟约$/, ''), b]]).filter(([n]) => n.length >= 2));
  const factionByName = new Map(Object.entries(FACTIONS).map(([id, name]) => [name, id]));
  // “改一下测试盟约”这类写法会多带几个字：以官方盟约名或势力名结尾时，视为该名字
  const known = [...officialByName.keys(), ...factionByName.keys()].sort((x, y) => y.length - x.length);
  const canonical = (n) => {
    const k = known.find((x) => x.length >= 2 && n.endsWith(x)) ?? n;
    return officialByName.get(k)?.name ?? k;
  };
  const bondNames = [...new Set(bondNamesIn(outside).map(canonical))];
  // 各档效果归前面最近提到的盟约；前面没有提到盟约时归第一个
  /** @type {Map<string | null, { n: number, text: string }[]>} */
  const tiersOf = new Map();
  let current = null;
  for (const { head, tier } of parts) {
    const named = bondNamesIn(head).map(canonical);
    if (named.length) current = named[0];
    if (tier) tiersOf.set(current, [...(tiersOf.get(current) ?? []), tier]);
  }
  const hasTiers = tiersOf.size > 0;
  /** 取出一个盟约的各档效果：{ thresholds, intent } */
  const takeTiers = (name, first) => {
    const list = [...(first ? tiersOf.get(null) ?? [] : []), ...(tiersOf.get(name) ?? [])];
    return { thresholds: [...new Set(list.map((x) => x.n))].sort((a, b) => a - b), intent: list.map((x) => `${x.n}人：${x.text}`).join('\n') };
  };
  // 只写了“拉特兰”、没有写“盟约”时，检查是否为官方盟约或势力
  if (!bondNames.length) {
    for (const b of ctx.bonds) if (b.name.length >= 2 && outside.includes(b.name)) bondNames.push(b.name);
    if (!bondNames.length && (wanted.has('newBond') || hasTiers)) for (const [name] of factionByName) if (outside.includes(name)) bondNames.push(name);
  }
  // 干员名：两个字以上，且不与盟约名、势力名重复
  const others = ctx.others ?? [];
  const mentioned = namesIn(t, [...ctx.shop, ...ctx.diy, ...others].map((o) => o.name)).filter((n) => !bondNames.includes(n) && !factionByName.has(n));
  // 其他一期才有的干员：加入这一期的商店；写明“放进自选”或只能自选时加入自选
  const switches = {};
  for (const o of others.filter((x) => mentioned.includes(x.name))) {
    const toDiy = o.canDiy && (!o.canShop || nearDiy(t, o.name));
    if (toDiy || o.canShop) switches[o.charId] = toDiy ? 'diy' : 'shop';
  }
  const { shop, diy } = planPools(ctx.shop, ctx.diy, switches, others);
  const shopIds = (names) => shop.filter((o) => names.includes(o.name)).map((o) => o.charId);
  const diyIds = (names, skip) => diy.filter((o) => names.includes(o.name) && !skip.includes(o.charId)).map((o) => o.charId);
  const modify = /修改|改一下|改改|调整|重做|换成|加强|削弱|改/.test(t);

  const bondItems = [];
  for (const name of bondNames.slice(0, 3)) {
    const { thresholds, intent } = takeTiers(name, !bondItems.length);
    const official = officialByName.get(name);
    if (official && (modify || !/新建|新增|新的|另建|另做/.test(t))) {
      const item = { id: itemId(), kind: 'addon', on: true, bond: official.id, intent };
      items.push(item);
      bondItems.push({ item, official });
      notes.push(`“${official.name}”是这一期的官方盟约，将修改它的效果。需要另建一个时，写“新建${name.replace(/盟约$/, '')}盟约”。`);
      if (mentioned.length) {
        items.push({ id: itemId(), kind: 'join', on: true, bond: official.id, members: shopIds(mentioned), diyMembers: diyIds(mentioned, shopIds(mentioned)) });
      }
      continue;
    }
    const faction = factionByName.get(name) ?? null;
    const fromFaction = faction ? shop.filter((o) => o.faction === faction).map((o) => o.charId) : [];
    const members = [...new Set([...fromFaction, ...shopIds(mentioned)])];
    const diyFromFaction = faction ? diy.filter((o) => o.factions.includes(faction)).map((o) => o.charId) : [];
    const diyMembers = [...new Set([...diyFromFaction, ...diyIds(mentioned, [])])].filter((c) => !members.includes(c));
    const item = {
      id: itemId(),
      kind: 'newBond',
      on: true,
      name: official ? `${name}（新）` : name,
      thresholds: thresholds.length ? thresholds : official?.thresholds?.length ? official.thresholds : [3, 6],
      faction,
      members,
      diyMembers,
      intent,
    };
    items.push(item);
    bondItems.push({ item });
    if (official) notes.push(`这一期已有官方盟约“${name}”。描述里写了“新建”，所以新建一个盟约。需要修改官方盟约时，写“修改${name}”。`);
  }
  const loose = takeTiers(null, false);
  if (!bondItems.length && wanted.has('newBond')) {
    const item = { ...blankItem('newBond', ctx), thresholds: loose.thresholds.length ? loose.thresholds : [3, 6], intent: loose.intent, members: shopIds(mentioned), diyMembers: diyIds(mentioned, shopIds(mentioned)) };
    items.push(item);
    bondItems.push({ item });
  }
  if (!bondItems.length && hasTiers) {
    notes.push('描述里有各档的效果，但没有看出是哪个盟约，已按新盟约计划。');
    const item = { ...blankItem('newBond', ctx), ...loose, members: shopIds(mentioned), diyMembers: diyIds(mentioned, shopIds(mentioned)) };
    items.push(item);
    bondItems.push({ item });
  }
  for (const g of ['addon', 'join']) if (wanted.has(g) && !items.some((x) => x.kind === g)) items.push(blankItem(g, ctx));

  for (const name of summonNamesIn(t).slice(0, 4)) items.push({ id: itemId(), kind: 'summon', on: true, name: name.slice(0, 24) });
  if (!items.some((x) => x.kind === 'summon') && (/召唤物/.test(t) || wanted.has('summon'))) items.push(blankItem('summon', ctx));

  if (TRAIT_WORDS.test(t) || wanted.has('traits')) {
    const first = bondItems[0];
    items.push({
      id: itemId(),
      kind: 'traits',
      on: true,
      bondRef: first ? (first.item.kind === 'newBond' ? `plan:${first.item.id}` : first.official.id) : null,
      operators: [...shopIds(mentioned), ...diyIds(mentioned, shopIds(mentioned))],
    });
  }
  // 没有用在盟约或特质中的其他一期干员：只加入商店或自选
  const used = planOperators(items);
  const spare = Object.keys(switches).filter((c) => !used.has(c));
  if (/商店|自选|卡池/.test(t) || wanted.has('roster') || spare.length) items.push({ ...blankItem('roster', ctx), operators: spare });
  const bandHits = ctx.bands.filter((b) => b.name.length >= 2 && t.includes(b.name));
  for (const b of bandHits) items.push({ id: itemId(), kind: 'band', on: true, band: b.id });
  if (!bandHits.length && (/策略/.test(t) || wanted.has('band'))) items.push(blankItem('band', ctx));
  if (/数值|削弱|加强|平衡/.test(outside) || wanted.has('numbers')) items.push(blankItem('numbers', ctx));

  if (!items.length && t.trim()) notes.push('没有从描述中看出具体要做什么，可以写得更具体，或者跳过向导直接开始编辑。');
  return { items: items.slice(0, PLAN_LIMITS.items), notes, switches };
}

/** 把计划项整理为规整的形式（向导中修改过的字段都经过此处）。 */
export function normalizeItem(x) {
  if (!x || !KINDS.has(x.kind)) return null;
  const str = (v, max) => String(v ?? '').slice(0, max);
  const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(String))].slice(0, 64);
  const out = { id: str(x.id, 40) || itemId(), kind: x.kind, on: x.on !== false };
  if (x.kind === 'newBond') {
    out.name = str(x.name, 24).trim() || '新盟约';
    const th = [...new Set((Array.isArray(x.thresholds) ? x.thresholds : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 100))].sort((a, b) => a - b);
    out.thresholds = th.length ? th.slice(0, 16) : [3, 6];
    out.faction = x.faction ? str(x.faction, 40) : null;
    out.members = ids(x.members);
    out.diyMembers = ids(x.diyMembers).filter((c) => !out.members.includes(c));
    out.intent = str(x.intent, PLAN_LIMITS.text);
    out.isCore = !!x.isCore;
    out.icon = x.icon !== false;
  } else if (x.kind === 'addon') {
    out.bond = str(x.bond, 80);
    out.intent = str(x.intent, PLAN_LIMITS.text);
  } else if (x.kind === 'join') {
    out.bond = str(x.bond, 80);
    out.members = ids(x.members);
    out.diyMembers = ids(x.diyMembers);
  } else if (x.kind === 'roster') {
    out.operators = ids(x.operators);
  } else if (x.kind === 'traits') {
    out.bondRef = x.bondRef ? str(x.bondRef, 80) : null;
    out.operators = ids(x.operators);
  } else if (x.kind === 'summon') {
    out.name = str(x.name, 24).trim() || '新召唤物';
    // 为哪个盟约准备：官方盟约的 id，或 plan:<新盟约的计划项 id>
    out.bondRef = x.bondRef ? str(x.bondRef, 80) : null;
  } else if (x.kind === 'band') {
    out.band = str(x.band, 80);
  } else if (x.kind === 'numbers') {
    out.list = LISTS.has(x.list) ? x.list : null;
  }
  return out;
}

// ---- 商店 ⇄ 自选 ----
// 计划中的换边 switches = { charId: 'shop' | 'diy' }，只记与工程当前不同的干员。点击“开始”后才对整个工程生效
// （与新盟约成员页的“↓ 自选”“↑ 商店”相同），向导中只改变预览。

const CHAR_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** 规整换边记录：干员 id 合法、方向为 shop 或 diy，至多 64 名。 */
export function normalizeSwitches(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [c, to] of Object.entries(raw).slice(0, 64)) if (CHAR_ID.test(c) && (to === 'shop' || to === 'diy')) out[c] = to;
  return out;
}

/**
 * 换边后的商店和自选名单（向导中挑选成员用）。其他一期才有的干员在 switches 中记为 shop / diy 时加入对应的名单。
 * @param {{ charId: string, name: string, faction?: string|null }[]} shop 工程当前的商店干员
 * @param {{ charId: string, name: string, factions?: string[] }[]} diy 工程当前的自选干员
 * @param {Record<string, 'shop'|'diy'>} switches
 * @param {{ charId: string, name: string, faction?: string|null }[]} [others] 其他一期才有的干员
 */
export function planPools(shop, diy, switches, others = []) {
  return {
    shop: [
      ...shop.filter((o) => switches[o.charId] !== 'diy'),
      ...diy.filter((o) => switches[o.charId] === 'shop').map((o) => ({ ...o, faction: o.factions?.[0] ?? null })),
      ...others.filter((o) => switches[o.charId] === 'shop'),
    ],
    diy: [
      ...diy.filter((o) => switches[o.charId] !== 'shop'),
      ...shop.filter((o) => switches[o.charId] === 'diy').map((o) => ({ ...o, factions: o.faction ? [o.faction] : [] })),
      ...others.filter((o) => switches[o.charId] === 'diy').map((o) => ({ ...o, factions: o.faction ? [o.faction] : [] })),
    ],
  };
}

/**
 * 一名干员换到另一边：记入 switches（换回原来的一边时删除记录），各计划项名单中的这名干员同步移到另一行。
 * @param {{ items: any[], switches?: Record<string, 'shop'|'diy'> }} draft
 * @param {string} charId @param {'shop'|'diy'} to @param {'shop'|'diy'} home 这名干员在工程中当前的一边
 * @returns {{ items: any[], switches: Record<string, 'shop'|'diy'> }}
 */
export function switchInPlan(draft, charId, to, home) {
  const switches = { ...(draft.switches ?? {}) };
  if (to === home) delete switches[charId];
  else switches[charId] = to;
  return { items: moveInItems(draft.items, charId, to), switches };
}

/** 各计划项名单中的这名干员移到 to 这一行（商店 members / 自选 diyMembers）；没有名单的项不变。 */
export function moveInItems(items, charId, to) {
  const [from, into] = to === 'diy' ? ['members', 'diyMembers'] : ['diyMembers', 'members'];
  return items.map((x) => {
    if (!x || !Array.isArray(x[from]) || !x[from].includes(charId)) return x;
    return { ...x, [from]: x[from].filter((c) => c !== charId), [into]: [...new Set([...(Array.isArray(x[into]) ? x[into] : []), charId])] };
  });
}

/** 各计划项名单中的干员；取消的项不计。 */
export const planOperators = (items) => new Set(items.filter((x) => x.on !== false).flatMap((x) => [...(x.members ?? []), ...(x.diyMembers ?? []), ...(x.operators ?? [])]));

/** 计划项的标识：描述改动后重新识别时，同一项的标识不变。 */
export const itemKey = (x) => `${x.kind}:${x.name ?? x.bond ?? x.band ?? ''}`;

/** 没有更正。 */
export const NO_FIXES = Object.freeze({ off: {}, gone: {}, side: {} });

/**
 * 把作者的更正用在识别出的计划上。
 * @param {{ items: any[], notes: string[], switches: Record<string, 'shop'|'diy'> }} draft
 * @param {{ off: Record<string, boolean>, gone: Record<string, boolean>, side: Record<string, 'shop'|'diy'> }} fixes
 *   off：不做的项（itemKey）；gone：从一项的名单中去掉的干员（`${itemKey} ${charId}`）；side：换到的一边
 * @param {(charId: string) => 'shop' | 'diy' | null} home 干员在工程中当前的一边；其他一期才有的干员为 null
 */
export function adjustPlan(draft, fixes, home) {
  const items = draft.items.map((x) => {
    const key = itemKey(x);
    const keep = (list) => list.filter((c) => !fixes.gone[`${key} ${c}`]);
    const out = { ...x, on: !fixes.off[key] };
    for (const f of ['members', 'diyMembers', 'operators']) if (Array.isArray(x[f])) out[f] = keep(x[f]);
    return out;
  });
  let next = { items, switches: draft.switches ?? {} };
  for (const [c, to] of Object.entries(fixes.side)) next = switchInPlan(next, c, to, home(c));
  // 不再用到的干员不换边，也不加入商店或自选
  const used = planOperators(next.items);
  return { ...draft, items: next.items, switches: Object.fromEntries(Object.entries(next.switches).filter(([c]) => used.has(c))) };
}

/** 一条待办。 */
function todo(kind, ref, title, detail, target) {
  return { id: `t${(seq++).toString(36)}${Date.now().toString(36).slice(-4)}`, kind, ref, title, detail, target, done: false };
}

/**
 * 按勾选的计划项建立草稿，生成待办清单。只建立作者确认过的内容，建出的都是普通改动，可以随时修改或删除。
 * @param {any} project
 * @param {any[]} rawItems
 * @param {PlanCtx} ctx
 * @param {{ addBond: Function, addSummon: Function, setJoin: Function, placeSummon?: Function }} ops
 * @returns {{ project: any, todos: any[] }}
 */
export function applyPlan(project, rawItems, ctx, ops) {
  const items = rawItems.map(normalizeItem).filter((x) => x && x.on).slice(0, PLAN_LIMITS.items);
  const bondName = (id) => ctx.bonds.find((b) => b.id === id)?.name ?? id;
  const bandName = (id) => ctx.bands.find((b) => b.id === id)?.name ?? id;
  const shopIds = new Set(ctx.shop.map((o) => o.charId));
  const diyIds = new Set(ctx.diy.map((o) => o.charId));
  const opName = (c) => ctx.shop.find((o) => o.charId === c)?.name ?? ctx.diy.find((o) => o.charId === c)?.name ?? c;
  let p = project;
  const todos = [];
  const summonKeys = [];
  for (const x of items.filter((i) => i.kind === 'summon' && !i.bondRef)) {
    const out = ops.addSummon(p, { name: x.name });
    p = out.project;
    summonKeys.push({ key: out.summon.key, name: x.name });
    todos.push(todo('summon', out.summon.key, `设置召唤物“${x.name}”的外观、属性和技能`, '外观可以借用官方召唤物，也可以上传图片。攻击方式、攻击范围和技能在同一页设置。', { kind: 'token', id: `new:${out.summon.key}`, focusKey: 'basic' }));
  }
  // 描述中没有写到的召唤物：提醒添加（写到的会随“读成积木”读出）
  const spawnHint = (intent) => {
    const names = summonKeys.filter((x) => !intent.includes(x.name)).map((x) => `“${x.name}”`);
    return names.length ? `添加“战斗开始时出现召唤物”并选择${names.join('、')}。` : '';
  };
  /**
   * 为一个盟约准备的召唤物：建好后直接放入盟约的第一档，在盟约页上打开编辑面板。返回放入的数量。
   * @param {string} ref 计划项中的写法 @param {{ kind: string, id: string, focusKey: string }} target 盟约的效果部分
   */
  const addOwnSummons = (ref, target) => {
    const own = items.filter((i) => i.kind === 'summon' && i.bondRef === ref);
    for (const x of own) {
      const out = ops.addSummon(p, { name: x.name });
      p = ops.placeSummon(out.project, out.summon.key, target.id);
      todos.push(todo('summon', out.summon.key, `设置召唤物“${x.name}”的外观、属性和技能`, '在盟约页上打开编辑面板，完成后点击“完成，返回效果”。之后点击积木上的“编辑”可以再次打开。', { ...target, summon: out.summon.key }));
    }
    return own.length;
  };
  const placedHint = (n) => (n ? '召唤物已放入第 1 档，在战斗开始时出现。出现的时机、数量和位置在积木中修改。' : '');
  /** 计划项 id → 新盟约的 key */
  const planBond = new Map();
  for (const x of items.filter((i) => i.kind === 'newBond')) {
    const members = x.members.filter((c) => shopIds.has(c));
    const diyMembers = x.diyMembers.filter((c) => diyIds.has(c) && !members.includes(c));
    const out = ops.addBond(p, { name: x.name, thresholds: x.thresholds, members, diyMembers, intent: x.intent, isCore: x.isCore });
    p = out.project;
    const key = out.bond.key;
    planBond.set(x.id, key);
    const target = (focusKey) => ({ kind: 'bond', id: `new:${key}`, focusKey });
    const who = members.length + diyMembers.length;
    const factionName = x.faction ? FACTIONS[x.faction] ?? x.faction : null;
    todos.push(
      todo(
        'bond.members',
        key,
        `检查“${x.name}”的成员`,
        `${factionName ? `已按势力“${factionName}”加入 ${who} 名干员。` : who ? `已加入 ${who} 名干员。` : '还没有成员，请搜索并添加干员。'}人数达不到最高档时，可以在成员中搜索并添加其他一期的干员。`,
        target('members'),
      ),
    );
    const placed = addOwnSummons(`plan:${x.id}`, target('effects'));
    todos.push({
      ...todo(
        'bond.effects',
        key,
        `编辑“${x.name}”各档的效果`,
        `${x.intent.trim() ? '描述中的各档效果已填入积木画布上方的文字框。点击“读成积木”按规则读出，读不出的行可以自己拼，也可以交给 AI 翻译。' : '用积木拼出每一档的效果，也可以点击积木上方的“从说明文字读”，用文字描述后读成积木或交给 AI 翻译。'}${placedHint(placed)}${spawnHint(x.intent)}`,
        target('effects'),
      ),
      placed,
    });
    if (x.icon) todos.push(todo('bond.icon', key, `给“${x.name}”设置图标`, '可以借用官方图标，也可以上传透明背景的 PNG。', target('basic')));
  }
  for (const x of items.filter((i) => i.kind === 'join')) {
    if (!ctx.bonds.some((b) => b.id === x.bond)) continue;
    const existing = (p.joins ?? []).find((j) => j.bond === x.bond);
    const members = x.members.filter((c) => shopIds.has(c));
    const diyMembers = x.diyMembers.filter((c) => diyIds.has(c));
    if (members.length || diyMembers.length) {
      p = ops.setJoin(p, x.bond, { members: [...new Set([...(existing?.members ?? []), ...members])], diyMembers: [...new Set([...(existing?.diyMembers ?? []), ...diyMembers])] });
    }
    const names = [...members, ...diyMembers].map(opName);
    todos.push(todo('join', x.bond, `把干员加入官方盟约“${bondName(x.bond)}”`, names.length ? `已加入${names.join('、')}。可以在成员列表中继续添加或移出。` : '在成员列表中搜索并添加干员。', { kind: 'bond', id: x.bond, focusKey: 'join' }));
  }
  for (const x of items.filter((i) => i.kind === 'addon')) {
    if (!ctx.bonds.some((b) => b.id === x.bond)) continue;
    const target = { kind: 'bond', id: x.bond, focusKey: 'addon' };
    const placed = addOwnSummons(x.bond, target);
    todos.push({
      ...todo('addon', x.bond, `编辑官方盟约“${bondName(x.bond)}”的效果和数值`, `${x.intent.trim() ? '描述中的效果已填入积木画布上方的文字框。点击“读成积木”按规则读出，读不出的行可以自己拼，也可以交给 AI 翻译。' : '每一档的官方数值可以直接改，也可以添加新效果，或者整档替换官方的高档位效果。'}${placedHint(placed)}${spawnHint(x.intent)}`, target),
      text: x.intent,
      placed,
    });
  }
  for (const x of items.filter((i) => i.kind === 'traits')) {
    const ref = x.bondRef?.startsWith('plan:') ? planBond.get(x.bondRef.slice(5)) : x.bondRef;
    const isNew = !!(x.bondRef?.startsWith('plan:') && ref);
    const names = x.operators.map(opName);
    // 没有指定盟约：每名干员一项，直接打开干员页
    if (!ref && x.operators.length) {
      for (const c of x.operators) todos.push({ ...todo('traits', '', `给${opName(c)}编辑特质`, '例如获得时、休整期结束时的效果。可以保留官方特质再添加，也可以照着官方特质改。', { kind: 'operator', id: c, focusKey: 'effects' }), operators: [c] });
      continue;
    }
    const label = ref ? (isNew ? `“${p.bonds.find((b) => b.key === ref)?.name ?? ref}”的成员` : `“${bondName(ref)}”的成员`) : '干员';
    const target = ref ? { kind: 'bond', id: isNew ? `new:${ref}` : ref, focusKey: isNew ? 'members' : 'join' } : { kind: 'operator', id: 'roster' };
    todos.push({
      ...todo('traits', isNew ? `new:${ref}` : ref ?? '', `给${label}编辑特质`, `例如获得时、休整期结束时的效果。${ref ? '在成员列表中点击干员名字进入干员页。' : '在左侧“干员”列表中选择干员。'}${names.length && ref ? `描述中提到了${names.join('、')}。` : ''}`, target),
      operators: x.operators,
    });
  }
  const roster = items.find((i) => i.kind === 'roster');
  if (roster) todos.push(todo('roster', '', '调整商店和自选', `${roster.operators.length ? `已加入${roster.operators.map(opName).join('、')}。` : ''}可以撤下商店中的干员、加入其他期的干员，以及选择自选编队可用的干员。`, { kind: 'operator', id: 'roster' }));
  for (const x of items.filter((i) => i.kind === 'band')) {
    if (!ctx.bands.some((b) => b.id === x.band)) continue;
    todos.push(todo('band', x.band, `修改策略“${bandName(x.band)}”`, '用积木添加选择这个策略时额外生效的效果，官方数值在下方直接修改。', { kind: 'band', id: x.band, focusKey: 'band-rules' }));
  }
  for (const x of items.filter((i) => i.kind === 'numbers')) todos.push(todo('numbers', x.list ?? '', '修改官方数值', '在左侧列表中选择一项，修改数值旁的输入框。每个数值旁都显示官方值。', x.list ? { kind: x.list, id: null } : null));
  if (todos.length) {
    todos.push(
      todo('export', '', '导出和试玩', '导出并通过原版检查，有问题时按提示逐条修改；然后自动试几场，或者启动游戏在测试房间中试玩。', { panel: 'export' }),
    );
  }
  return { project: p, todos: todos.slice(0, PLAN_LIMITS.todos) };
}

/**
 * 再次规划时合并待办：同一件事不重复列出，“导出和试玩”只留最后一项。
 * @param {any[]} old @param {any[]} added
 */
export function mergeTodos(old, added) {
  const same = (t) => [t.kind, t.ref, ...(t.operators ?? [])].join(' ');
  const fresh = new Set(added.map(same));
  return [...old.filter((t) => !fresh.has(same(t))), ...added].slice(-PLAN_LIMITS.todos);
}

/**
 * 待办的完成情况：作者手动勾选的，或编辑器能判断已完成的。
 * @param {any} project
 * @param {{ rosterUsed: (r: any) => boolean, addonUsed: (a: any) => boolean }} helpers
 */
export function todoStatus(project, helpers) {
  const todos = project.plan?.todos ?? [];
  const bonds = project.bonds ?? [];
  const bond = (key) => bonds.find((b) => b.key === key);
  const changed = (file, id) => (project.changes ?? []).some((c) => c.file === file && c.id === id);
  return todos.map((t) => {
    let auto = false;
    let gone = false;
    const b = t.kind.startsWith('bond.') ? bond(t.ref) : null;
    if (t.kind.startsWith('bond.') && !b) gone = true;
    else if (t.kind === 'bond.members') auto = b.members.length + Math.min(4, b.diyMembers.length) >= Math.max(0, ...b.thresholds);
    else if (t.kind === 'bond.effects') auto = (b.rules?.length ?? 0) > (t.placed ?? 0) || (b.effects?.length ?? 0) > 0;
    else if (t.kind === 'bond.icon') auto = !!b.icon;
    else if (t.kind === 'summon') {
      const s = (project.summons ?? []).find((x) => x.key === t.ref);
      if (!s) gone = true;
      else auto = !!s.look;
    } else if (t.kind === 'addon') {
      const a = (project.bondAddons ?? []).find((x) => x.bond === t.ref);
      // 向导放入的召唤物不算已编辑；只改了数值也算
      auto = (!!a && helpers.addonUsed({ ...a, rules: (a.rules ?? []).slice(t.placed ?? 0) })) || changed('bonds', t.ref);
    } else if (t.kind === 'join') auto = (project.joins ?? []).some((j) => j.bond === t.ref && (j.members.length || j.diyMembers.length));
    else if (t.kind === 'traits') {
      const ops = new Set(t.operators ?? []);
      if (t.ref?.startsWith('new:')) for (const c of [...(bond(t.ref.slice(4))?.members ?? []), ...(bond(t.ref.slice(4))?.diyMembers ?? [])]) ops.add(c);
      else if (t.ref) for (const j of project.joins ?? []) if (j.bond === t.ref) for (const c of [...j.members, ...j.diyMembers]) ops.add(c);
      auto = (project.traits ?? []).some((x) => (ops.size === 0 || ops.has(x.charId)) && ((x.rules?.length ?? 0) > 0 || (x.effects?.length ?? 0) > 0));
    } else if (t.kind === 'roster') auto = helpers.rosterUsed(project.roster);
    else if (t.kind === 'band') auto = (project.bandAddons ?? []).some((x) => x.band === t.ref && (x.rules?.length ?? 0) > 0) || changed('bands', t.ref);
    else if (t.kind === 'numbers') auto = (project.changes?.length ?? 0) > 0;
    return { ...t, auto, gone, finished: !!t.done || auto };
  });
}
