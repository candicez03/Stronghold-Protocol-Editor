// 计划：由新建向导的清单（checklist.js）得到计划项，建好盟约、召唤物等草稿，并生成待办，引导作者逐项细调。
//
//   计划项（item）   { id, kind, on, ...字段 }    只在开始时使用，转为草稿和待办
//   待办（todo）     { id, kind, ref, title, detail, target, done }   保存在工程的 plan.todos 中

export const PLAN_LIMITS = Object.freeze({ items: 24, todos: 64 });

const KINDS = new Set(['newBond', 'addon', 'join', 'traits', 'summon', 'roster', 'numbers', 'band']);
/** 可以只改数值的类别（左侧列表） */
const LISTS = new Set(['bond', 'band', 'enemy', 'item', 'token']);

/**
 * 计划用到的名字：该版本的官方盟约、策略、商店和自选干员，以及其他一期才有的干员（others）。
 * @typedef {{ bonds: { id: string, name: string, thresholds: number[] }[], bands: { id: string, name: string }[],
 *   shop: { charId: string, name: string, faction: string | null }[], diy: { charId: string, name: string, factions: string[] }[],
 *   others?: { charId: string, name: string, faction: string | null, canShop: boolean, canDiy: boolean }[] }} PlanCtx
 */

let seq = 0;
const itemId = () => `i${Date.now().toString(36)}${(seq++).toString(36)}`;

/** 把计划项整理为规整的形式。 */
export function normalizeItem(x) {
  if (!x || !KINDS.has(x.kind)) return null;
  const str = (v, max) => String(v ?? '').slice(0, max);
  const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(String))].slice(0, 64);
  const out = { id: str(x.id, 40) || itemId(), kind: x.kind, on: x.on !== false };
  if (x.kind === 'newBond') {
    out.name = str(x.name, 24).trim() || '新盟约';
    const th = [...new Set((Array.isArray(x.thresholds) ? x.thresholds : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 100))].sort((a, b) => a - b);
    out.thresholds = th.length ? th.slice(0, 16) : [3, 6];
    out.members = ids(x.members);
    out.diyMembers = ids(x.diyMembers).filter((c) => !out.members.includes(c));
    out.isCore = !!x.isCore;
    out.icon = x.icon !== false;
  } else if (x.kind === 'addon') {
    out.bond = str(x.bond, 80);
  } else if (x.kind === 'join') {
    out.bond = str(x.bond, 80);
    out.members = ids(x.members);
    out.diyMembers = ids(x.diyMembers);
  } else if (x.kind === 'traits') {
    out.bondRef = x.bondRef ? str(x.bondRef, 80) : null;
    out.operators = ids(x.operators);
  } else if (x.kind === 'summon') {
    out.name = str(x.name, 24).trim() || '新召唤物';
    // 为哪个盟约准备：官方盟约的 id，或 plan:<新盟约的计划项 id>
    out.bondRef = str(x.bondRef, 80);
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

/** 一条待办。 */
function todo(kind, ref, title, detail, target) {
  return { id: `t${(seq++).toString(36)}${Date.now().toString(36).slice(-4)}`, kind, ref, title, detail, target, done: false };
}

/**
 * 按勾选的计划项建立草稿，生成待办清单。只建立作者确认过的内容，建出的都是普通改动，可以随时修改或删除。
 * @param {any} project
 * @param {any[]} rawItems
 * @param {PlanCtx} ctx
 * @param {{ addBond: Function, addSummon: Function, setJoin: Function, placeSummon: Function }} ops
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
    const out = ops.addBond(p, { name: x.name, thresholds: x.thresholds, members, diyMembers, isCore: x.isCore });
    p = out.project;
    const key = out.bond.key;
    planBond.set(x.id, key);
    const target = (focusKey) => ({ kind: 'bond', id: `new:${key}`, focusKey });
    const who = members.length + diyMembers.length;
    todos.push(
      todo(
        'bond.members',
        key,
        `检查“${x.name}”的成员`,
        `${who ? `已加入 ${who} 名干员。` : '还没有成员，请搜索并添加干员。'}人数达不到最高档时，可以在成员中搜索并添加其他一期的干员。`,
        target('members'),
      ),
    );
    const placed = addOwnSummons(`plan:${x.id}`, target('effects'));
    todos.push({
      ...todo(
        'bond.effects',
        key,
        `编辑“${x.name}”各档的效果`,
        `用积木拼出每一档的效果，也可以点击积木上方的“从说明文字读”，用文字描述后读成积木或交给 AI 翻译。${placedHint(placed)}`,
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
      ...todo('addon', x.bond, `编辑官方盟约“${bondName(x.bond)}”的效果和数值`, `每一档的官方数值可以直接改，也可以添加新效果，或者整档替换官方的高档位效果。${placedHint(placed)}`, target),
      placed,
    });
  }
  for (const x of items.filter((i) => i.kind === 'traits')) {
    const ref = x.bondRef?.startsWith('plan:') ? planBond.get(x.bondRef.slice(5)) : x.bondRef;
    const isNew = !!(x.bondRef?.startsWith('plan:') && ref);
    // 没有指定盟约：每名干员一项，直接打开干员页
    if (!ref && x.operators.length) {
      for (const c of x.operators) todos.push({ ...todo('traits', '', `给${opName(c)}编辑特质`, '例如获得时、休整期结束时的效果。可以保留官方特质再添加，也可以照着官方特质改。', { kind: 'operator', id: c, focusKey: 'effects' }), operators: [c] });
      continue;
    }
    const label = ref ? (isNew ? `“${p.bonds.find((b) => b.key === ref)?.name ?? ref}”的成员` : `“${bondName(ref)}”的成员`) : '干员';
    const target = ref ? { kind: 'bond', id: isNew ? `new:${ref}` : ref, focusKey: isNew ? 'members' : 'join' } : { kind: 'operator', id: 'roster' };
    todos.push({
      ...todo('traits', isNew ? `new:${ref}` : ref ?? '', `给${label}编辑特质`, `例如获得时、休整期结束时的效果。${ref ? '在成员列表中点击干员名字进入干员页。' : '在左侧“干员”列表中选择干员。'}`, target),
      operators: x.operators,
    });
  }
  const roster = items.find((i) => i.kind === 'roster');
  if (roster) todos.push(todo('roster', '', '调整商店和自选', `可以撤下商店中的干员、加入其他期的干员，以及选择自选编队可用的干员。`, { kind: 'operator', id: 'roster' }));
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
