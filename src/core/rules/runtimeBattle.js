// 战斗中的通用解释器：无法通过原版 DSL 实现、也不属于编辑器已测试的几段固定逻辑（script.js）的积木，在此按规则执行。
//
// 结构：installRules 是内核，负责原版事件的注册和分发、规则的生效判断（档位、策略、条件、次数限制）、
// 数值表达式和常用的单位判断；每块积木的运行逻辑在处理器表 BATTLE_HANDLERS 中（battle/*.js），
// 处理器只通过内核传入的接口 k 工作，互不依赖。
//
// installRules 本身是生成的沙箱脚本的一部分：script.js 用 toString() 原样放入 sim/index.js，旁边放上
// battleHandlersSource() 生成的处理器表和 edgeTiles。因此内核只能使用参数、函数内部定义的内容和
// BATTLE_HANDLERS、edgeTiles 这两个名字；同时需要遵守原版沙箱的检查（不使用 Math.random、Date、globalThis、eval，
// 随机数使用 battle.rng）。测试中直接调用该函数，也会用生成的源代码调用一遍。
//
// RULES.generic：[{ id, owner, when, if, act, limit, tier, grant }]（lower.js 的 battle 部分）
//   owner：{ kind: 'bond', bond, tier, core } | { kind: 'trait', char } | { kind: 'band', band }
//   grant：授予特质（vocab.js 的 GRANT）。被授予的干员是这条规则的“本干员”：以原本的主人为准选出（ctx.base），随站位实时变化
// 原版每个插件每场战斗有 8000 次执行预算：只为用到的触发注册钩子，每个原版事件一个。

import { BATTLE_HANDLERS } from './battle/index.js';

/**
 * @param {any} battle 原版的 Battle
 * @param {{ generic: any[] }} RULES
 * @param {{ spawn?: (ps: any, act: any, rule: any) => ({ opts?: any } | null), onSummon?: (ps: any, act: any, unit: any, extra: any, rule: any) => void,
 *   refill?: (unit: any, n: number) => boolean }} [hooks]
 *   spawn：放置召唤物前交给引擎的内容（kit：技能、攻击倍率）；onSummon：放到场上后（接入技能的开启条件、随层数成长）；
 *   refill：为召唤物补充弹药时先交给 script.js（召唤物的弹药条），返回 true 时不再按干员的方式补充
 */
export function installRules(battle, RULES, hooks) {
  const rules = (RULES && RULES.generic) || [];
  if (!rules.length) return;
  const H = BATTLE_HANDLERS;
  /**
   * 处理器共用的状态：次数、冷却、每 N 次的计数、第一次、加层数的上限、生命低于、随技能结束或被击倒移除的增益，
   * 正在造成伤害（dealing，这期间造成伤害、受到伤害不触发），开战时记下的对象（who，见 BATTLE_WHO 的 start）
   */
  const state = { used: {}, counts: {}, cooldown: {}, tally: {}, firsts: {}, hpFired: {}, timed: [], dealing: 0, who: {} };

  function tierOf(ps, bond) {
    const b = ps && ps.bonds && ps.bonds[bond];
    return b && b.active ? Math.max(1, Math.floor(Number(b.tier) || 1)) : 0;
  }
  function layersOf(ps, bond) {
    if (!ps || !bond) return 0;
    const b = ps.bonds && ps.bonds[bond];
    const raw = typeof battle.effectiveBondLayers === 'function' ? battle.effectiveBondLayers(ps.playerId, bond) : b && b.layers;
    return Math.max(0, Number(raw) || 0);
  }
  function activeBonds(ps) {
    return Object.keys((ps && ps.bonds) || {}).filter((b) => tierOf(ps, b) > 0);
  }
  /** 核心盟约（原版数据的 isCore）。 */
  function isCore(bond) {
    const r = battle.data && typeof battle.data.rawBond === 'function' ? battle.data.rawBond(bond) : null;
    return !!(r && r.isCore);
  }
  function playerOf(id) {
    for (const ps of battle.players) if (ps.playerId === id) return ps;
    return null;
  }
  function defOf(u) {
    return (u && u.def) || {};
  }
  function bondsOf(u) {
    const d = defOf(u);
    return Array.isArray(d.bonds) ? d.bonds : d.raw && Array.isArray(d.raw.bonds) ? d.raw.bonds : [];
  }
  function charOf(u) {
    const d = defOf(u);
    return d.charId || (d.raw && d.raw.charId) || null;
  }
  /** 'this' → 本盟约（只有盟约的效果有本盟约）。 */
  function bondOf(b, ctx) {
    return b === 'this' ? (ctx.owner.kind === 'bond' ? ctx.owner.bond : null) : b;
  }
  /** 干员 u 属于盟约 bond：盟约里有它，或 bond 是核心盟约而它是已激活的【调和】干员（core 不写时查原版数据）。 */
  function memberOf(u, bond, ps, core) {
    if (!u || u.kind !== 'op' || !bond) return false;
    const list = bondsOf(u);
    if (list.indexOf(bond) >= 0) return true;
    return list.indexOf('maniShip') >= 0 && (core != null ? !!core : isCore(bond)) && tierOf(ps, 'maniShip') > 0;
  }
  function isMember(u, owner, ps) {
    return owner.kind === 'bond' && memberOf(u, owner.bond, ps, owner.core);
  }
  function isElite(u) {
    const d = defOf(u);
    return !!(u && (u.golden || d.golden || d.isGolden || (d.raw && d.raw.isGolden)));
  }
  function isRanged(u) {
    const d = defOf(u);
    const pos = d.position || (d.raw && d.raw.position) || '';
    return pos === 'RANGED' || pos === 'ALL';
  }
  /**
   * 不算“造成伤害”的伤害（与原版 bonds/regulation.js 的 rider 相同）：没有伤害信息、生命流失、元素损伤、附加伤害、持续伤害。
   * 额外造成元素损伤、随机附加异常状态这类效果只在其他伤害之后触发。
   */
  function rider(dmg) {
    if (!dmg) return true;
    const tags = Array.isArray(dmg.tags) ? dmg.tags : [];
    if (tags.indexOf('hpLoss') >= 0 || dmg.type === 'element' || dmg.type === 'elemental') return true;
    return attackType(dmg) === 'ADDITION' || tags.indexOf('addition') >= 0 || tags.indexOf('dot') >= 0 || tags.indexOf('periodic') >= 0;
  }
  /** 伤害的攻击类型（与原版 attack/helpers.js 的 damageAttackType 相同）：NORMAL、SPLASH、BUFF、ADDITION 等。 */
  function attackType(dmg) {
    const tags = Array.isArray(dmg.tags) ? dmg.tags : [];
    const buffLike = tags.some((x) => x === 'dot' || x === 'necrosis' || x === 'apoptosis');
    return dmg.attackType || (dmg.isSplash ? 'SPLASH' : buffLike ? 'BUFF' : 'NORMAL');
  }
  function isEquipped(u) {
    return Array.isArray(u.items) && u.items.length > 0;
  }
  function alive(u) {
    return !!u && u.alive && !u.removed && !u.hidden && (u.kind === 'enemy' || u.deployed !== false);
  }
  /** 该单位属于 ctx 中的玩家。 */
  function mine(u, ctx) {
    return u.side === 'ally' && u.ownerId === ctx.ps.playerId;
  }
  function ownOps(ps) {
    return battle.allyUnits.filter((u) => u.kind === 'op' && u.ownerId === ps.playerId && alive(u));
  }
  function ownTokens(ps, token) {
    return battle.allyUnits.filter((u) => u.kind === 'token' && u.ownerId === ps.playerId && alive(u) && (!token || u.defId === token));
  }
  /** 单位面朝方向 dir 格（1 为身前，-1 为身后）的我方单位。 */
  function ahead(u, dir) {
    if (!u) return [];
    const f = u.fwd || { x: 1, y: 0 };
    const other = battle.unitAt ? battle.unitAt(u.tileR + Math.round(f.y) * dir, u.tileC + Math.round(f.x) * dir) : null;
    return other && other.side === 'ally' && alive(other) ? [other] : [];
  }
  /** 单位所在的格子：我方单位为 tileR/tileC，敌人取坐标最近的格子。 */
  function tileOf(u) {
    return u.side === 'ally' ? { r: u.tileR, c: u.tileC } : { r: Math.round(u.y), c: Math.round(u.x) };
  }
  /** 两个单位的格子距离：n 为 4 时按上下左右数格，为 8 时斜向也算一格。 */
  function tileDist(a, b, n) {
    const p = tileOf(a), q = tileOf(b);
    const dr = Math.abs(p.r - q.r), dc = Math.abs(p.c - q.c);
    return n === 4 ? dr + dc : Math.max(dr, dc);
  }
  /** 单位 u 在 o 的攻击范围内。 */
  function inRange(o, u) {
    if (!o || !o.rangeKeySet) return false;
    const t = tileOf(u);
    return o.rangeKeySet.has(t.r * 21 + t.c);
  }
  /** 规则的主人在场上的单位：特质为该干员，盟约为本盟约干员，策略为所有我方干员。 */
  function anchors(ctx) {
    return ownOps(ctx.ps).filter((u) => matches(u, 'self', ctx));
  }
  function hasStatus(u, st) {
    if (!u) return false;
    if (Array.isArray(u.buffs) && u.buffs.some((b) => b && b.key === st)) return true;
    return !!(u.s && u.s.flags && u.s.flags[st]);
  }
  /** 单位能否作为该对象的触发者。授予特质的规则中，“本干员”为被授予的干员。 */
  function matches(u, who, ctx) {
    if (who === 'self' && ctx.rule && ctx.rule.grant && !ctx.base) return granted(u, ctx);
    const w = H.who[who];
    return !!u && !!w && !!w.match && w.match(u, ctx, k);
  }
  /** 动作或条件的作用对象。 */
  function targets(who, ctx, token) {
    const w = H.who[who];
    return w ? w.pick(ctx, k, token) : [];
  }
  /** 单位属于这些盟约中的任意一个（积木的 whoBond，见 vocab.js 的 WHO.byBond；与原版相同，【调和】算核心盟约）；没有筛选时都算。 */
  function inBonds(u, list, ctx) {
    if (!list || !list.length) return true;
    return list.some((b) => memberOf(u, bondOf(b, ctx), ctx.ps));
  }
  /** 积木 x（触发、条件或动作）的对象：who、召唤物种类 token、按盟约筛选 whoBond。 */
  function targetsOf(x, ctx) {
    return targets(x.who, ctx, x.token).filter((u) => inBonds(u, x.whoBond, ctx));
  }
  /** 单位能否作为积木 x 的对象（常驻效果补给新上场的单位时用）。 */
  function matchesOf(u, x, ctx) {
    return matches(u, x.who, ctx) && inBonds(u, x.whoBond, ctx);
  }
  /** 单位 u 被授予了这条规则：按原本的主人（ctx.base）选出授予的对象。 */
  function granted(u, ctx) {
    if (!u || !mine(u, ctx) || u.kind !== 'op') return false;
    return targetsOf(ctx.rule.grant, { ps: ctx.ps, owner: ctx.owner, rule: ctx.rule, base: true }).indexOf(u) >= 0;
  }
  /** 动作作用的单位：常驻效果补给新上场的单位时（ctx.only）只作用于该单位。 */
  function actTargets(a, ctx) {
    return ctx.only || targetsOf(a, ctx);
  }
  /** 相对位置的对象：以触发者为准，没有触发者时以规则主人的各单位为准。f(base) → 单位列表，结果去重。 */
  function relative(ctx, f) {
    const bases = ctx.subject ? [ctx.subject] : anchors(ctx);
    const out = [];
    for (const b of bases) for (const u of f(b)) if (out.indexOf(u) < 0) out.push(u);
    return out;
  }
  function perCount(per, ctx, target) {
    const p = typeof per === 'string' ? { what: per } : per;
    const f = H.per[p.what];
    return f ? f(ctx, k, p, target) : 0;
  }
  /** 数值表达式的值。target：“每名对象分别数”的数量（VALUE_PER 中带 target 的项）按这名对象数。 */
  function value(v, ctx, unit, target) {
    if (typeof v === 'number') return v;
    if (!v) return 0;
    const elite = unit ? isElite(unit) : ctx.subject ? isElite(ctx.subject) : false;
    let n = elite && v.elite != null ? v.elite : Number(v.n) || 0;
    if (v.layer) {
      // 多个盟约时只计已激活的盟约，层数合计（与官方“【A】【B】每叠加3层”相同）
      // 'core'：已激活的核心盟约的层数合计
      const raw = Array.isArray(v.layer.bond) ? v.layer.bond : [v.layer.bond];
      const list = raw[0] === 'core' ? activeBonds(ctx.ps).filter(isCore) : raw;
      let sum = 0;
      for (const b0 of list) {
        const bond = bondOf(b0, ctx);
        if ((list.length > 1 || raw[0] === 'core') && tierOf(ctx.ps, bond) <= 0) continue;
        sum += layersOf(ctx.ps, bond);
      }
      n += v.layer.add * Math.floor(sum / (v.layer.every || 1));
    }
    if (v.per) {
      const every = elite && v.per.eliteEvery ? v.per.eliteEvery : v.per.every || 1;
      const add = elite && v.per.eliteAdd != null ? v.per.eliteAdd : v.per.add;
      n += add * Math.floor(perCount(v.per, ctx, target) / every);
    }
    if (v.max) n = Math.min(n, v.max);
    return n;
  }
  function condOk(c, ctx) {
    const f = H.cond[c.t];
    return f ? f(c, ctx, k) : true;
  }
  /** 加增益：opts.stack 时已有的增益直接加层（不计引擎动作）。 */
  function addMods(u, key, mods, opts) {
    const b = u.findBuff ? u.findBuff(key) : null;
    if (b && opts.stack) {
      if (!opts.maxStacks || b.stacks < opts.maxStacks) {
        b.stacks++;
        if (u.markDirty) u.markDirty();
      }
      return;
    }
    battle.addBuff(u, { key, mods, duration: opts.duration, persist: !!opts.persist, refresh: opts.stack ? 'stack' : 'replace', maxStacks: opts.maxStacks || 100000 });
  }
  /** 该增益在 owner 的技能结束时移除。 */
  function untilSkillEnd(owner, unit, key) {
    state.timed.push({ owner, unit, key, death: false });
  }
  /** 该增益在单位被击倒时移除。 */
  function untilDeath(unit, key) {
    state.timed.push({ owner: unit, unit, key, death: true });
  }
  function dropTimed(owner, death) {
    for (let i = state.timed.length - 1; i >= 0; i--) {
      const s = state.timed[i];
      if (s.death === death && s.owner === owner) {
        battle.removeBuff(s.unit, s.key);
        state.timed.splice(i, 1);
      }
    }
  }
  /** 判断一条规则是否对 ctx 中的玩家生效：盟约看档位，策略看是否选择，特质看该干员是否在场（或者就是触发者，例如“自身被击倒时”）。 */
  function ownerOn(rule, ctx) {
    const o = rule.owner;
    if (o.kind === 'bond') return tierOf(ctx.ps, o.bond) >= (o.tier || 1);
    if (o.kind === 'band') return ctx.ps.bandId === o.band;
    if (o.kind === 'trait') return matches(ctx.subject, 'self', ctx) || anchors(ctx).length > 0;
    return true;
  }
  function run(rule, ctx) {
    if (!ownerOn(rule, ctx)) return;
    const L = rule.limit;
    const key = rule.id + ':' + ctx.ps.playerId;
    if (L && L.every > 1) {
      // 每 N 次生效一次：每名触发者分别计数，先计数再判断条件（“自身每消耗7发子弹”）
      const tk = key + (ctx.subject ? ':' + ctx.subject.id : '');
      state.tally[tk] = (state.tally[tk] || 0) + 1;
      if (state.tally[tk] % L.every !== 0) return;
    }
    if (L) {
      if (L.perBattle && (state.counts[key] || 0) >= L.perBattle) return;
      if (L.cooldown && state.cooldown[key] != null && battle.time - state.cooldown[key] < L.cooldown) return;
    }
    for (const c of rule.if) if (!condOk(c, ctx)) return;
    if (L) {
      state.counts[key] = (state.counts[key] || 0) + 1;
      if (L.cooldown) state.cooldown[key] = battle.time;
    }
    const f = H.act[rule.act.t];
    if (f) f(rule.act, ctx, k);
  }
  /**
   * 有触发者的事件。我方触发者只对其主人检查，敌人触发者对每名玩家都检查一遍：
   *   对象有 anchor 时（“攻击范围内的敌人”“范围内的敌人和干员”），触发者改为相关的本方单位，引起事件的单位作为目标（ctx.target）；
   *   否则用 match 判断：我方触发者就是它本身；敌人触发者作为目标，触发者为引起事件的我方单位。
   */
  function fire(list, subject, extra) {
    if (!subject) return;
    const own = subject.side === 'ally' ? playerOf(subject.ownerId) : null;
    if (subject.side === 'ally' && !own) return;
    for (const rule of list) {
      const who = rule.when.who || (own ? 'members' : 'enemies');
      const w = H.who[who];
      if (!w) continue;
      for (const p of own ? [own] : battle.players) {
        const ctx = { ps: p, owner: rule.owner, rule, subject, ...extra };
        if (w.anchor) {
          ctx.target = subject;
          ctx.subject = w.anchor(subject, ctx, k);
          if (!ctx.subject) continue;
        } else if (!matches(subject, who, ctx) || (own && !inBonds(subject, rule.when.whoBond, ctx))) continue;
        else if (!own) {
          // 引起事件的我方单位属于这名玩家时才作为触发者
          const a = extra && extra.ally;
          ctx.target = subject;
          ctx.subject = a && mine(a, ctx) ? a : null;
        }
        run(rule, ctx);
      }
    }
  }

  /** 处理器使用的接口 */
  const k = {
    battle, hooks: hooks || {}, state, edgeTiles,
    H, tierOf, layersOf, activeBonds, isCore, playerOf, defOf, bondsOf, charOf, bondOf, isMember, isElite, isRanged, isEquipped, rider, attackType, alive, mine, ownOps, ownTokens, ahead, hasStatus,
    tileDist, inRange, anchors,
    matches, matchesOf, targets, targetsOf, actTargets, relative, perCount, value, condOk, addMods, untilSkillEnd, untilDeath, run, fire,
  };

  // ---- 注册原版事件 ----
  const by = {};
  for (const r of rules) (by[r.when.t] || (by[r.when.t] = [])).push(r);
  const used = Object.keys(H.trig).filter((t) => by[t]);
  // 规则用到的对象中，需要在开战时记下情况的（BATTLE_WHO 的 start）
  const whoUsed = {};
  for (const r of rules) {
    for (const x of [r.when, r.act, r.grant].concat(r.if)) if (x && x.who && H.who[x.who] && H.who[x.who].start) whoUsed[x.who] = true;
  }
  battle.on('battleStart', () => {
    for (const ps of battle.players) {
      for (const w of Object.keys(whoUsed)) H.who[w].start(ps, k);
      for (const t of used) if (H.trig[t].start) for (const rule of by[t]) H.trig[t].start(rule, ps, k);
    }
  }, { once: true });
  // 增益的移除：每场都需要，不论有没有对应的触发
  const life = { skillEnd: (d) => dropTimed(d.unit, false), death: (d) => dropTimed(d.unit, true) };
  const events = { skillEnd: [], death: [] };
  for (const t of used) for (const ev of [].concat(H.trig[t].event || [])) (events[ev] || (events[ev] = [])).push(t);
  function dispatch(t, d, ev) {
    const T = H.trig[t];
    if (T.handle) return T.handle(by[t], d, k);
    const p = T.pick(d, k, ev);
    if (!p) return;
    const list = T.accept ? by[t].filter((r) => T.accept(r, d, k, ev)) : by[t];
    if (list.length) fire(list, p.subject, p.extra);
  }
  for (const ev of Object.keys(events)) {
    const list = events[ev];
    const withOpts = list.find((t) => H.trig[t].opts);
    battle.on(ev, (d) => {
      const data = d || {};
      if (life[ev]) life[ev](data);
      for (const t of list) dispatch(t, data, ev);
    }, withOpts ? H.trig[withOpts].opts : undefined);
  }
}

/**
 * 召唤物“出现在最左侧”的格子：地图最左侧，相当于在地图外。
 * 每一行从玩家自身棋盘的最左格（镜像的玩家为最右格）向外查找第一个不属于敌人道路的格子（禁区、终点外侧），
 * 不占部署格、不阻挡敌人路线，攻击范围从此处向前覆盖整行；从中间的行向外排列。
 * 每项为 [行, 列, 距中间的行数, 是否在地图外]。外侧没有格子时（例如两名玩家共用的战场，外侧是对方的棋盘），
 * 后面接上自身棋盘中每行最靠边、可站立的格子。
 * 原版的 spawnToken 只要求格子在战场范围内且无人站立，不检查能否部署。
 * 与 installRules 相同，会原样放入生成的沙箱脚本，只能使用参数。
 */
export function edgeTiles(battle, ps) {
  const R = battle.rect;
  const rows = [];
  for (let r = R.r0; r <= R.r1; r++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let c = R.c0; c <= R.c1; c++) {
      if (!battle.onOwnBoard(ps, r, c)) continue;
      if (c < lo) lo = c;
      if (c > hi) hi = c;
    }
    if (lo <= hi) rows.push([r, lo, hi]);
  }
  if (!rows.length) return [];
  const mid = (rows[0][0] + rows[rows.length - 1][0]) / 2;
  const step = ps.mirror ? 1 : -1;
  const outside = [];
  const inside = [];
  for (const [r, lo, hi] of rows) {
    for (let c = ps.mirror ? hi + 1 : lo - 1; c >= R.c0 && c <= R.c1; c += step) {
      if (battle.onFieldBoard && battle.onFieldBoard(r, c)) break;
      if (battle.grid.walkable(r, c)) continue;
      outside.push([r, c, Math.abs(r - mid), true]);
      break;
    }
    for (let c = ps.mirror ? hi : lo; ps.mirror ? c >= lo : c <= hi; c -= step) {
      if (!battle.onOwnBoard(ps, r, c) || !battle.grid.canStand(r, c, {})) continue;
      inside.push([r, c, Math.abs(r - mid), false]);
      break;
    }
  }
  const order = (x, y) => x[2] - y[2] || x[0] - y[0];
  return outside.sort(order).concat(inside.sort(order));
}
