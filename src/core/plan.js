// 新建向导：作者先用自己的话描述想做什么，编辑器拆分为一份计划（可以修改、可以取消勾选），
// 点击“开始”后建好盟约、召唤物等草稿，并生成待办清单，引导作者逐项细调。
//
//   计划项（draft）  { id, kind, on, ...字段 }    只存在于向导中，开始后转为草稿和待办
//   待办（todo）     { id, kind, ref, title, detail, target, done }   保存在工程的 plan.todos 中
//
// 识别只依靠规则（盟约名、势力名、干员名、“N人：”这类写法和几个关键词），识别不准的地方由作者在预览中修改。

import { FACTIONS } from './bonds.js';

export const PLAN_LIMITS = Object.freeze({ text: 4000, items: 24, todos: 64 });

/** 向导中可以直接勾选的常见目标（未填写描述时也可使用）。 */
export const PLAN_GOALS = Object.freeze([
  { id: 'newBond', label: '新建盟约' },
  { id: 'addon', label: '修改官方盟约的效果' },
  { id: 'join', label: '把干员加入官方盟约' },
  { id: 'traits', label: '编辑干员特质' },
  { id: 'summon', label: '新建召唤物' },
  { id: 'roster', label: '调整商店和自选' },
  { id: 'numbers', label: '修改官方数值' },
  { id: 'band', label: '给官方策略加效果' },
]);

const KINDS = new Set(['newBond', 'addon', 'join', 'traits', 'summon', 'roster', 'numbers', 'band']);
const TRAIT_WORDS = /特质|获得时|休整期|售出时|部署时|上场时/;
const SUMMON_VERBS = '(?:放|召唤|出现|部署|摆|生成|造)';
const SUMMON_TAIL = '(?:机|炮|塔|台|兽|偶|装置|无人机|机器人|傀儡|分身|哨兵|载具)';
const COUNT = '(?:一|两|二|三|四|五|几|\\d+)?(?:台|个|架|只|座|名|具|辆)?';

/**
 * 计划中可识别的名字：该版本的官方盟约、策略、商店和自选干员。
 * @typedef {{ bonds: { id: string, name: string, thresholds: number[] }[], bands: { id: string, name: string }[],
 *   shop: { charId: string, name: string, faction: string | null }[], diy: { charId: string, name: string, factions: string[] }[] }} PlanCtx
 */

const clean = (s) => String(s ?? '').replace(/「/g, '“').replace(/」/g, '”').replace(/\r/g, '');

/** “3人：…”“6 人时：…” → [{ n, text }]。 */
export function tierLines(text) {
  const out = [];
  for (const seg of clean(text).split(/[\n；;]+/)) {
    const m = /(\d{1,3})\s*(?:人|名)(?:档|时)?\s*[：:]\s*(.+)$/.exec(seg.trim());
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 100) out.push({ n: Number(m[1]), text: m[2].trim() });
  }
  return out;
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

let seq = 0;
const itemId = () => `i${Date.now().toString(36)}${(seq++).toString(36)}`;

/**
 * 一条空的计划项（供向导中的“添加一项”使用）。
 * @param {string} kind @param {PlanCtx} ctx
 */
export function blankItem(kind, ctx) {
  const id = itemId();
  if (kind === 'newBond') return { id, kind, on: true, name: '新盟约', thresholds: [3, 6], faction: null, members: [], diyMembers: [], intent: '' };
  if (kind === 'addon' || kind === 'join') return { id, kind, on: true, bond: ctx.bonds[0]?.id ?? '', intent: '', members: [], diyMembers: [] };
  if (kind === 'traits') return { id, kind, on: true, bondRef: null, operators: [] };
  if (kind === 'summon') return { id, kind, on: true, name: '新召唤物' };
  if (kind === 'band') return { id, kind, on: true, band: ctx.bands[0]?.id ?? '' };
  return { id, kind, on: true };
}

/**
 * 作者的描述（和勾选的常见目标）→ 计划。
 * @param {string} text @param {string[]} goals @param {PlanCtx} ctx
 * @returns {{ items: any[], notes: string[] }}
 */
export function draftPlan(text, goals, ctx) {
  const t = clean(text).slice(0, PLAN_LIMITS.text);
  const wanted = new Set((goals ?? []).filter((g) => KINDS.has(g)));
  const items = [];
  const notes = [];
  const tiers = tierLines(t);
  const intent = tiers.map((x) => `${x.n}人：${x.text}`).join('\n');
  const thresholds = [...new Set(tiers.map((x) => x.n))].sort((a, b) => a - b);
  // 官方盟约名本身可能以“盟约”结尾（描述中的“测试盟约”只截取到“测试”），两种写法都识别
  const officialByName = new Map(ctx.bonds.flatMap((b) => [[b.name, b], [b.name.replace(/盟约$/, ''), b]]).filter(([n]) => n.length >= 2));
  const factionByName = new Map(Object.entries(FACTIONS).map(([id, name]) => [name, id]));
  // “改一下测试盟约”这类写法会多带几个字：以官方盟约名或势力名结尾时，视为该名字
  const known = [...officialByName.keys(), ...factionByName.keys()].sort((x, y) => y.length - x.length);
  const canonical = (n) => {
    const k = known.find((x) => x.length >= 2 && n.endsWith(x)) ?? n;
    return officialByName.get(k)?.name ?? k;
  };
  const bondNames = [...new Set(bondNamesIn(t).map(canonical))];
  // 只写了“拉特兰”、没有写“盟约”时，检查是否为官方盟约或势力
  if (!bondNames.length) {
    for (const b of ctx.bonds) if (b.name.length >= 2 && t.includes(b.name)) bondNames.push(b.name);
    if (!bondNames.length && (wanted.has('newBond') || tiers.length)) for (const [name] of factionByName) if (t.includes(name)) bondNames.push(name);
  }
  // 干员名：两个字以上，且不与盟约名、势力名重复
  const opNames = new Set([...ctx.shop.map((o) => o.name), ...ctx.diy.map((o) => o.name)]);
  const mentioned = [...opNames].filter((n) => n && n.length >= 2 && t.includes(n) && !bondNames.includes(n) && !factionByName.has(n));
  const shopIds = (names) => ctx.shop.filter((o) => names.includes(o.name)).map((o) => o.charId);
  const diyIds = (names, skip) => ctx.diy.filter((o) => names.includes(o.name) && !skip.includes(o.charId)).map((o) => o.charId);
  const modify = /修改|改一下|改改|调整|重做|换成|加强|削弱|改/.test(t);

  const bondItems = [];
  // 各档效果只交给第一个盟约（同时提到多个盟约时，由作者在预览中调整）
  const takeIntent = () => (bondItems.length ? '' : intent);
  for (const name of bondNames.slice(0, 3)) {
    const official = officialByName.get(name);
    if (official && (modify || !/新建|新增|新的|另建|另做/.test(t))) {
      const item = { id: itemId(), kind: 'addon', on: true, bond: official.id, intent: thresholds.length ? takeIntent() : '', canNew: true };
      items.push(item);
      bondItems.push({ item, official });
      if (mentioned.length) {
        items.push({ id: itemId(), kind: 'join', on: true, bond: official.id, members: shopIds(mentioned), diyMembers: diyIds(mentioned, shopIds(mentioned)) });
      }
      continue;
    }
    const faction = factionByName.get(name) ?? null;
    const fromFaction = faction ? ctx.shop.filter((o) => o.faction === faction).map((o) => o.charId) : [];
    const members = [...new Set([...fromFaction, ...shopIds(mentioned)])];
    const diyFromFaction = faction ? ctx.diy.filter((o) => o.factions.includes(faction)).map((o) => o.charId) : [];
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
      intent: takeIntent(),
    };
    items.push(item);
    bondItems.push({ item });
    if (official) notes.push(`这一期已有官方盟约“${name}”。描述里写了“新建”，所以计划新建一个盟约；也可以在下面改为修改官方盟约。`);
  }
  if (!bondItems.length && wanted.has('newBond')) {
    const item = { ...blankItem('newBond', ctx), thresholds: thresholds.length ? thresholds : [3, 6], intent, members: shopIds(mentioned), diyMembers: diyIds(mentioned, shopIds(mentioned)) };
    items.push(item);
    bondItems.push({ item });
  }
  if (!bondItems.length && tiers.length) {
    notes.push('描述里有各档的效果，但没有看出是哪个盟约，已按新盟约计划。');
    const item = { ...blankItem('newBond', ctx), thresholds, intent };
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
  if (/商店|自选|卡池/.test(t) || wanted.has('roster')) items.push(blankItem('roster', ctx));
  const bandHits = ctx.bands.filter((b) => b.name.length >= 2 && t.includes(b.name));
  for (const b of bandHits) items.push({ id: itemId(), kind: 'band', on: true, band: b.id });
  if (!bandHits.length && (/策略/.test(t) || wanted.has('band'))) items.push(blankItem('band', ctx));
  const outside = clean(text).split('\n').filter((l) => !/\d{1,3}\s*(?:人|名)(?:档|时)?\s*[：:]/.test(l)).join('\n');
  if (/数值|削弱|加强|平衡/.test(outside) || wanted.has('numbers')) items.push(blankItem('numbers', ctx));

  if (!items.length && t.trim()) notes.push('没有从描述中看出具体要做什么，请在下方手动添加。');
  return { items: items.slice(0, PLAN_LIMITS.items), notes };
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
  } else if (x.kind === 'addon') {
    out.bond = str(x.bond, 80);
    out.intent = str(x.intent, PLAN_LIMITS.text);
  } else if (x.kind === 'join') {
    out.bond = str(x.bond, 80);
    out.members = ids(x.members);
    out.diyMembers = ids(x.diyMembers);
  } else if (x.kind === 'traits') {
    out.bondRef = x.bondRef ? str(x.bondRef, 80) : null;
    out.operators = ids(x.operators);
  } else if (x.kind === 'summon') {
    out.name = str(x.name, 24).trim() || '新召唤物';
  } else if (x.kind === 'band') {
    out.band = str(x.band, 80);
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
 * 其他一期才有的干员不再出现在任何计划项的名单中时，去掉它的加入记录（否则开始时仍会加入这一期的商店或自选）。
 * @param {{ items: any[], switches?: Record<string, 'shop'|'diy'> }} draft @param {Set<string>} otherIds
 * @returns {Record<string, 'shop'|'diy'>}
 */
export function pruneOthers(draft, otherIds) {
  const used = new Set(draft.items.flatMap((x) => [...(x.members ?? []), ...(x.diyMembers ?? []), ...(x.operators ?? [])]));
  return Object.fromEntries(Object.entries(draft.switches ?? {}).filter(([c]) => !otherIds.has(c) || used.has(c)));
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

/** 一条待办。 */
function todo(kind, ref, title, detail, target) {
  return { id: `t${(seq++).toString(36)}${Date.now().toString(36).slice(-4)}`, kind, ref, title, detail, target, done: false };
}

/**
 * 按勾选的计划项建立草稿，生成待办清单。只建立作者确认过的内容，建出的都是普通改动，可以随时修改或删除。
 * @param {any} project
 * @param {any[]} rawItems
 * @param {PlanCtx} ctx
 * @param {{ addBond: Function, addSummon: Function, setJoin: Function }} ops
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
  for (const x of items.filter((i) => i.kind === 'summon')) {
    const out = ops.addSummon(p, { name: x.name });
    p = out.project;
    summonKeys.push({ key: out.summon.key, name: x.name });
    todos.push(todo('summon', out.summon.key, `设置召唤物“${x.name}”的外观、属性和技能`, '外观可以借用官方召唤物，也可以上传图片。攻击方式、攻击范围和技能在同一页设置。', { kind: 'token', id: `new:${out.summon.key}`, focusKey: 'basic' }));
  }
  const spawnHint = summonKeys.length ? `添加“战斗开始时出现召唤物”并选择${summonKeys.map((s) => `“${s.name}”`).join('、')}。` : '';
  /** 计划项 id → 新盟约的 key */
  const planBond = new Map();
  for (const x of items.filter((i) => i.kind === 'newBond')) {
    const members = x.members.filter((c) => shopIds.has(c));
    const diyMembers = x.diyMembers.filter((c) => diyIds.has(c) && !members.includes(c));
    const out = ops.addBond(p, { name: x.name, thresholds: x.thresholds, members, diyMembers, intent: x.intent });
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
        `${factionName ? `已按势力“${factionName}”加入 ${who} 名干员。` : who ? `已加入 ${who} 名干员。` : '还没有成员，请搜索并添加干员。'}人数达不到最高档时，可以在“干员 → 商店和自选…”中加入其他期的干员。`,
        target('members'),
      ),
      todo(
        'bond.effects',
        key,
        `编辑“${x.name}”各档的效果`,
        `${x.intent.trim() ? '描述中的各档效果显示在积木画布上方。点击“读入规划时写的效果”按规则读成积木，读不出的行可以自己拼，也可以交给 AI 翻译。' : '用积木拼出每一档的效果，也可以在“用自己的话写效果”中描述后交给 AI 翻译。'}${spawnHint}`,
        target('effects'),
      ),
      todo('bond.icon', key, `给“${x.name}”设置图标`, '可以借用官方图标，也可以上传透明背景的 PNG。', target('basic')),
    );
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
    todos.push({
      ...todo('addon', x.bond, `编辑官方盟约“${bondName(x.bond)}”的新效果`, `${x.intent.trim() ? '描述中的效果显示在积木画布上方。点击“读入规划时写的效果”按规则读成积木，读不出的行可以自己拼，也可以交给 AI 翻译。' : '可以给每一档添加新效果，或者整档替换官方的高档位效果。'}${spawnHint}`, { kind: 'bond', id: x.bond, focusKey: 'addon' }),
      text: x.intent,
    });
  }
  for (const x of items.filter((i) => i.kind === 'traits')) {
    const ref = x.bondRef?.startsWith('plan:') ? planBond.get(x.bondRef.slice(5)) : x.bondRef;
    const isNew = !!(x.bondRef?.startsWith('plan:') && ref);
    const names = x.operators.map(opName);
    const label = ref ? (isNew ? `“${p.bonds.find((b) => b.key === ref)?.name ?? ref}”的成员` : `“${bondName(ref)}”的成员`) : names.length ? names.join('、') : '干员';
    const target = names.length === 1 && !ref ? { kind: 'operator', id: x.operators[0] } : ref ? { kind: 'bond', id: isNew ? `new:${ref}` : ref, focusKey: isNew ? 'members' : 'join' } : { kind: 'operator', id: 'roster' };
    todos.push({
      ...todo('traits', isNew ? `new:${ref}` : ref ?? '', `给${label}编辑特质`, `例如获得时、休整期结束时的效果。${ref ? '在成员列表中点击干员名字进入干员页。' : '在左侧“干员”列表中选择干员。'}${names.length && ref ? `描述中提到了${names.join('、')}。` : ''}`, target),
      operators: x.operators,
    });
  }
  if (items.some((i) => i.kind === 'roster')) todos.push(todo('roster', '', '调整商店和自选', '可以撤下商店中的干员、加入其他期的干员，以及选择自选编队可用的干员。', { kind: 'operator', id: 'roster' }));
  for (const x of items.filter((i) => i.kind === 'band')) {
    if (!ctx.bands.some((b) => b.id === x.band)) continue;
    todos.push(todo('band', x.band, `给策略“${bandName(x.band)}”加效果`, '用积木拼出选择这个策略时额外生效的效果。', { kind: 'band', id: x.band, focusKey: 'band-rules' }));
  }
  if (items.some((i) => i.kind === 'numbers')) todos.push(todo('numbers', '', '修改官方数值', '在左侧选择类别和项目，修改数值旁的输入框。每个数值旁都显示官方值。', null));
  if (todos.length) {
    todos.push(
      todo('export', '', '导出到游戏并通过原版检查', '点击顶栏的“导出到游戏”。有问题时按提示逐条修改。', { panel: 'export' }),
      todo('trial', '', '试玩', '点击“自动试一下”快速检查效果是否生效，再开测试房间试玩。', { panel: 'trial' }),
    );
  }
  return { project: p, todos: todos.slice(0, PLAN_LIMITS.todos) };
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
  return todos.map((t) => {
    let auto = false;
    let gone = false;
    const b = t.kind.startsWith('bond.') ? bond(t.ref) : null;
    if (t.kind.startsWith('bond.') && !b) gone = true;
    else if (t.kind === 'bond.members') auto = b.members.length + Math.min(4, b.diyMembers.length) >= Math.max(0, ...b.thresholds);
    else if (t.kind === 'bond.effects') auto = (b.rules?.length ?? 0) > 0 || (b.effects?.length ?? 0) > 0;
    else if (t.kind === 'bond.icon') auto = !!b.icon;
    else if (t.kind === 'summon') {
      const s = (project.summons ?? []).find((x) => x.key === t.ref);
      if (!s) gone = true;
      else auto = !!s.look;
    } else if (t.kind === 'addon') {
      const a = (project.bondAddons ?? []).find((x) => x.bond === t.ref);
      auto = !!a && helpers.addonUsed(a);
    } else if (t.kind === 'join') auto = (project.joins ?? []).some((j) => j.bond === t.ref && (j.members.length || j.diyMembers.length));
    else if (t.kind === 'traits') {
      const ops = new Set(t.operators ?? []);
      if (t.ref?.startsWith('new:')) for (const c of [...(bond(t.ref.slice(4))?.members ?? []), ...(bond(t.ref.slice(4))?.diyMembers ?? [])]) ops.add(c);
      else if (t.ref) for (const j of project.joins ?? []) if (j.bond === t.ref) for (const c of [...j.members, ...j.diyMembers]) ops.add(c);
      auto = (project.traits ?? []).some((x) => (ops.size === 0 || ops.has(x.charId)) && ((x.rules?.length ?? 0) > 0 || (x.effects?.length ?? 0) > 0));
    } else if (t.kind === 'roster') auto = helpers.rosterUsed(project.roster);
    else if (t.kind === 'band') auto = (project.bandAddons ?? []).some((x) => x.band === t.ref && (x.rules?.length ?? 0) > 0);
    else if (t.kind === 'numbers') auto = (project.changes?.length ?? 0) > 0;
    return { ...t, auto, gone, finished: !!t.done || auto };
  });
}
