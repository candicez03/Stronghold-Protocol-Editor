// 备战阶段的通用解释器：原版 DSL 和官方特质都无法实现的备战积木，在此按规则执行。
// 插件用 sp.meta.register('global:<插件>', prepHandler(RULES)) 注册一个对每名玩家、每个时机都会调用的处理器
// （原版 META §2.1），处理器自行判断盟约档位、策略、干员。
//
// 结构与战斗解释器相同：prepHandler 是内核，负责钩子的注册和分发、生效判断、本次的棋子、条件、次数限制和数值表达式；
// 每块积木的运行逻辑在处理器表 PREP_HANDLERS 中（prep/*.js），处理器只通过内核传入的接口 k 工作。
// prepHandler 会用 toString() 原样放入生成的 meta/index.js，旁边放上 prepHandlersSource() 生成的处理器表：
// 只能使用参数、函数内部的内容和 PREP_HANDLERS 这个名字。
//
// RULES.prep：[{ id, owner, when, if, act, limit }]（lower.js 的 prep 部分）

import { PREP_HANDLERS } from './prep/index.js';

/** @param {{ prep: any[] }} RULES */
export function prepHandler(RULES) {
  const rules = (RULES && RULES.prep) || [];
  const H = PREP_HANDLERS;
  const PREFIX = 'sp-editor:';

  function rec(ctx, piece) {
    return (piece && ctx.chessRecord(piece.id)) || {};
  }
  function charOf(ctx, piece) {
    return rec(ctx, piece).charId || null;
  }
  function bondsOfPiece(ctx, piece) {
    if (!piece) return [];
    const b = piece.uid != null && ctx.pieceBonds ? ctx.pieceBonds(piece.uid) : null;
    return Array.isArray(b) ? b : rec(ctx, piece).bonds || [];
  }
  function isElite(ctx, piece) {
    return !!(piece && (piece.golden || rec(ctx, piece).isGolden));
  }
  /** 调度中心中未售出的干员所在的格。 */
  function chessSlots(ctx) {
    return ctx.shopSlots().map((s, i) => (s && s.kind === 'chess' && !s.sold ? i : -1)).filter((i) => i >= 0);
  }
  /** 把调度中心里其他未售出的干员（随机顺序）换成 roll() 抽到的，直到至少有 count 名 ok(id) 的。 */
  function fillShop(ctx, ok, roll, count) {
    const slots = ctx.shopSlots();
    const idx = chessSlots(ctx);
    let have = idx.filter((i) => ok(slots[i].id)).length;
    for (const i of ctx.rng.shuffle(idx.filter((i) => !ok(slots[i].id)))) {
      if (have >= count) break;
      const id = roll();
      if (!id) break;
      ctx.setShopSlot(i, { kind: 'chess', id });
      have++;
    }
  }
  function chessOnly(list) {
    return (list || []).filter((p) => p && p.kind !== 'item');
  }
  function bondInfo(ctx, id) {
    const b = id ? ctx.bond(id) : null;
    return b || { active: false, tier: 0, layers: 0, count: 0 };
  }
  function activeBonds(ctx) {
    const all = ctx.bonds();
    const list = Array.isArray(all) ? all : Object.keys(all || {}).map((key) => ({ bondId: key, ...all[key] }));
    return list.filter((b) => b && b.active).map((b) => b.bondId || b.id);
  }
  /** 核心盟约（原版数据的 isCore）。 */
  function isCore(ctx, id) {
    const r = ctx.data && ctx.data.bonds ? ctx.data.bonds[id] : null;
    return !!(r && r.isCore);
  }
  /** 积木里的干员存的是 charId；原版的 grantChess 要棋子记录 id（普通版）。已是棋子记录 id 的原样返回。 */
  function chessIdOf(ctx, id) {
    const all = (ctx.data && ctx.data.chess) || {};
    if (all[id]) return id;
    for (const cid in all) if (all[cid].charId === id && !all[cid].isGolden) return cid;
    return id;
  }
  /**
   * 随机获得一名干员（“获得干员”积木的随机干员）。盟约为 'most' 时取当前人数最多的盟约，人数相同的随机排序，依次尝试；
   * notSelf 时不会是本干员（精锐和普通算同一名）。shopAny 与原版的 gain_bond_char_per_round 相同：先在不高于调度中心等级的
   * 干员中随机，没有时再在任意等阶中随机。min 与原版 shopEligible 随机池的 minTier 相同。elite 时获得这名干员的精锐。
   */
  function rollChess(a, x) {
    const ctx = x.ctx;
    const opts = {};
    const filters = [];
    if (a.tier === 'shop' || a.tier === 'shopAny') opts.maxTier = ctx.shopLevel();
    if (a.tier === 'same' && x.piece) opts.tier = rec(ctx, x.piece).tier;
    if (a.tier === 'min') {
      const min = Number(a.minTier) || 1;
      filters.push((id) => (Number(rec(ctx, { id }).tier) || 0) >= min);
    }
    if (a.notSelf === 'yes' && x.piece) {
      const self = String(x.piece.id).replace(/_[ab]$/, '');
      filters.push((id) => String(id).replace(/_[ab]$/, '') !== self);
    }
    if (filters.length) opts.filter = (id) => filters.every((f) => f(id));
    const roll = (o) => {
      const id = ctx.rollChess(o);
      return id && a.elite === 'yes' && ctx.gd && ctx.gd.goldenIdOf ? ctx.gd.goldenIdOf(id) || id : id;
    };
    let list = [a.bond ? bondOf(a.bond, x.rule) : null];
    if (a.bond === 'most') {
      let best = [];
      let top = 0;
      for (const b of ctx.bonds()) {
        const n = Number(ctx.bondCount(b.bondId)) || 0;
        if (n > top) (top = n), (best = [b.bondId]);
        else if (n === top && n > 0) best.push(b.bondId);
      }
      list = best.length > 1 ? ctx.rng.shuffle(best.slice()) : best;
    }
    for (const bond of list) {
      const o = bond ? Object.assign({ bond }, opts) : opts;
      const id = roll(o) || (a.tier === 'shopAny' ? roll(Object.assign({}, o, { maxTier: 6 })) : null);
      if (id && ctx.grantChess(id)) return;
    }
  }
  /**
   * 永久记下的数值（“从此以后”的购买价格、记在棋子上的售出价格），没有记过时为 null。
   * 原版的计数只能存数字，另用一个计数记“记过”。
   */
  function kept(ctx, key) {
    return ctx.counter(PREFIX + 'has:' + key) ? Number(ctx.counter(PREFIX + 'keep:' + key)) || 0 : null;
  }
  function keep(ctx, key, n) {
    ctx.setCounter(PREFIX + 'keep:' + key, n);
    ctx.setCounter(PREFIX + 'has:' + key, 1);
  }
  function keepSell(ctx, uid, n) {
    keep(ctx, 'sell:' + uid, n);
  }
  /** 棋子的售出价格：记在这枚棋子上的优先，其次为原版效果改过的，再次为数据表中的。 */
  function sellOf(ctx, piece) {
    if (!piece) return 0;
    const own = piece.uid != null ? kept(ctx, 'sell:' + piece.uid) : null;
    if (own != null) return own;
    if (ctx.sellPrice && piece.uid != null) return Number(ctx.sellPrice(piece.uid)) || 0;
    return Number(rec(ctx, piece).sellPrice) || 0;
  }
  function roundStats(ctx) {
    return ctx.roundStats ? ctx.roundStats() : {};
  }
  /**
   * 棋盘上的棋子 p 面朝方向 n 格处的棋子（n 为负数时为身后），没有时为 null。与原版的 frontPiece 相同：沿棋子的朝向 dir
   * 走（原版 sim/dir.js 的 DIR_VEC，默认朝右）。
   */
  function ahead(ctx, p, n) {
    if (!p || p.row == null || p.col == null) return null;
    const VEC = { UP: [1, 0], RIGHT: [0, 1], DOWN: [-1, 0], LEFT: [0, -1] };
    const v = VEC[p.dir] || VEC.RIGHT;
    const q = ctx.pieceAt(p.row + v[0] * n, p.col + v[1] * n);
    return q && q.kind !== 'item' ? q : null;
  }
  /** 'this' → 本盟约（只有盟约的效果有本盟约）。 */
  function bondOf(b, rule) {
    return b === 'this' ? (rule.owner.kind === 'bond' ? rule.owner.bond : null) : b;
  }
  /** 棋子是否符合对象；表中没有的对象不做限制。 */
  function matchesWho(who, piece, x) {
    const f = H.who[who];
    return f ? f(piece, x, k) : true;
  }
  function perCount(per, x) {
    const f = H.per[per.what];
    return f ? f(x, k, per) : 0;
  }
  function value(v, x) {
    if (typeof v === 'number') return v;
    if (!v) return 0;
    const { rule, ctx } = x;
    const elite = isElite(ctx, x.piece);
    let n = elite && v.elite != null ? v.elite : Number(v.n) || 0;
    if (v.layer) {
      // 'core'：已激活的核心盟约的层数合计
      const raw = Array.isArray(v.layer.bond) ? v.layer.bond : [v.layer.bond];
      const list = raw[0] === 'core' ? activeBonds(ctx).filter((b) => isCore(ctx, b)) : raw;
      let sum = 0;
      for (const b0 of list) {
        const bond = bondOf(b0, rule);
        if (!bond || ((list.length > 1 || raw[0] === 'core') && !bondInfo(ctx, bond).active)) continue;
        sum += Number(ctx.layers(bond)) || 0;
      }
      n += v.layer.add * Math.floor(sum / (v.layer.every || 1));
    }
    if (v.per) {
      const every = elite && v.per.eliteEvery ? v.per.eliteEvery : v.per.every || 1;
      const add = elite && v.per.eliteAdd != null ? v.per.eliteAdd : v.per.add;
      n += add * Math.floor(perCount(v.per, x) / every);
    }
    // 每次触发后升级：这条效果已触发的次数（内核在每次运行后计数）
    if (v.grow) n += v.grow.add * Math.floor((Number(ctx.counter(PREFIX + 'grow:' + rule.id)) || 0) / (v.grow.every || 1));
    if (v.max) n = Math.min(n, v.max);
    return n;
  }
  function condOk(c, x) {
    const f = H.cond[c.t];
    return f ? f(c, x, k) : true;
  }
  function ownerOn(rule, ctx) {
    const o = rule.owner;
    if (o.kind === 'bond') {
      const b = bondInfo(ctx, o.bond);
      return b.active && Math.max(1, Number(b.tier) || 1) >= (o.tier || 1);
    }
    if (o.kind === 'band') return ctx.bandId() === o.band;
    return true;
  }
  /** 本次触发的棋子：事件中的那枚（获得、售出……）；特质为场上（整备区也有效时加上整备区）每一枚该干员的棋子；其他为 null。 */
  function subjects(rule, ctx, ev) {
    const o = rule.owner;
    const T = H.trig[rule.when.t];
    if (T && T.piece) {
      const piece = ev && ev.piece && ev.kind !== 'item' ? ev.piece : null;
      if (!piece) return [];
      return matchesWho(rule.when.who || (o.kind === 'trait' ? 'self' : 'members'), piece, { rule, ctx, piece, ev }) ? [piece] : [];
    }
    if (o.kind !== 'trait') return [null];
    // 整备区也有效；“已激活某盟约时”：其中任意一个已激活时才算上整备区（与官方相同）
    const bench = rule.if.find((c) => c.t === 'inBench');
    const benchOk = !!bench && (bench.need !== 'active' || (bench.bond || []).some((b) => bondInfo(ctx, bondOf(b, rule)).active));
    const pool = chessOnly(ctx.board()).concat(benchOk ? chessOnly(ctx.hand()) : []);
    return pool.filter((p) => charOf(ctx, p) === o.char);
  }
  /** 每回合的次数限制：达到时返回 true，否则计一次。 */
  function limited(rule, ctx) {
    const L = rule.limit;
    if (!L || !L.perRound) return false;
    const key = PREFIX + 'n:' + rule.id + ':' + ctx.round;
    if ((ctx.counter(key) || 0) >= L.perRound) return true;
    ctx.incCounter(key, 1);
    return false;
  }
  /** 每 N 次生效一次：按规则计数（先计数再判断条件），未到第 N 次时返回 true。 */
  function skipped(rule, ctx) {
    const L = rule.limit;
    if (!L || !(L.every > 1)) return false;
    const key = PREFIX + 'every:' + rule.id;
    const n = (Number(ctx.counter(key)) || 0) + 1;
    ctx.setCounter(key, n);
    return n % L.every !== 0;
  }
  /**
   * 一次事件：先选出本次的棋子（对象、决定算不算触发的条件 H.filter），有棋子时计一次“每 N 次”，再判断其他条件。
   * 因此“每购买3名本盟约干员”只数本盟约的干员。
   */
  function runFor(rule, ctx, ev) {
    const isFilter = (c) => !!(H.filter && H.filter[c.t]);
    const list = subjects(rule, ctx, ev).filter((piece) => rule.if.every((c) => !isFilter(c) || condOk(c, { rule, ctx, piece, ev })));
    if (!list.length || skipped(rule, ctx)) return;
    for (const piece of list) {
      const x = { rule, ctx, piece, ev };
      if (!rule.if.every((c) => isFilter(c) || condOk(c, x))) continue;
      if (limited(rule, ctx)) continue;
      const f = H.act[rule.act.t];
      if (f) f(rule.act, x, k);
      if (grows(rule.act)) ctx.incCounter(PREFIX + 'grow:' + rule.id, 1);
    }
  }
  /** 动作中有“每次触发后升级”的数值。 */
  function grows(o) {
    if (!o || typeof o !== 'object') return false;
    if (o.grow) return true;
    for (const key in o) if (grows(o[key])) return true;
    return false;
  }
  function dispatch(hook, ctx, ev) {
    for (const rule of rules) {
      const T = H.trig[rule.when.t];
      if (!T || T.hook !== hook || !ownerOn(rule, ctx)) continue;
      if (T.skip && T.skip(ev)) continue;
      const times = T.times ? T.times(rule, { rule, ctx, piece: null, ev }, k) : 1;
      for (let i = 0; i < times; i++) runFor(rule, ctx, ev);
    }
  }

  /** 处理器使用的接口 */
  const k = {
    H, PREFIX, rec, charOf, kept, keep, keepSell, chessSlots, fillShop, bondsOfPiece, ahead, isElite, chessOnly, bondInfo, activeBonds, isCore, sellOf, rollChess, chessIdOf, roundStats, bondOf, matchesWho, perCount, value, condOk,
  };

  /**
   * 计算购买价格（原版 onPrice，只读：不改计数、不随机）。先“改为”再“加减”，与原版相同（先定价格，其他再加减）。
   * “调度中心计算购买价格时”的效果按当时的条件；其他时机的效果用之前永久记下的数值。
   */
  function pricing(ctx, ev, list) {
    if (!ev || ev.kind !== 'chess') return;
    const piece = { id: ev.id };
    for (const set of [true, false]) {
      for (const rule of list) {
        if ((rule.act.set === 'set') !== set) continue;
        const x = { rule, ctx, piece, ev, pricing: null };
        if (!matchesWho(rule.act.who, piece, x)) continue;
        if (H.trig[rule.when.t] && H.trig[rule.when.t].own) {
          // “第一次”和“概率”会改计数、用随机数，这里不判断（检查时会报问题）
          if (!ownerOn(rule, ctx) || !rule.if.every((c) => c.t === 'first' || c.t === 'chance' || condOk(c, x))) continue;
          x.pricing = { live: true };
        } else {
          const n = kept(ctx, 'price:' + rule.id);
          if (n == null) continue;
          x.pricing = { n };
        }
        H.act.price(rule.act, x, k);
      }
    }
  }

  // ---- 注册钩子：只注册用到的；同一个钩子有几件事时依次运行 ----
  const handler = {};
  function on(hook, fn) {
    const prev = handler[hook];
    handler[hook] = prev ? (ctx, ev) => { prev(ctx, ev); fn(ctx, ev); } : fn;
  }
  if (rules.some((r) => r.act.t === 'sellPrice' && r.when.t !== 'sold')) {
    // 售出时换上记在这枚棋子上的售出价格（在“售出时”的效果之前）
    on('onSold', (ctx, ev) => {
      const p = ev && ev.piece;
      const n = p && p.uid != null ? kept(ctx, 'sell:' + p.uid) : null;
      if (n != null) ev.gain = n;
    });
    // 合成精锐：保留被合成的棋子中最高的售出价格，高于精锐本身的价格时才换（与原版的 carrySellPrice 相同）
    on('onMerge', (ctx, ev) => {
      if (!ev || ev.kind !== 'chess' || !ev.piece || ev.piece.uid == null) return;
      let best = null;
      for (const uid of ev.consumed || []) {
        const n = kept(ctx, 'sell:' + uid);
        if (n != null && (best == null || n > best)) best = n;
      }
      if (best != null && best > sellOf(ctx, ev.piece)) keepSell(ctx, ev.piece.uid, best);
    });
  }
  const hooks = {};
  for (const r of rules) {
    const T = H.trig[r.when.t];
    if (T && !T.own) hooks[T.hook] = true;
  }
  for (const hook in hooks) on(hook, (ctx, ev) => dispatch(hook, ctx, ev));
  // 积木要用到的记录和之后才生效的效果（prep/track.js），在本次触发的效果之后运行
  const tracked = {};
  for (const r of rules) {
    for (const block of [...r.if, r.act]) {
      if (!H.track || !H.track[block.t]) continue;
      (tracked[block.t] = tracked[block.t] || []).push({ block, rule: r });
    }
  }
  for (const t in tracked) on(H.track[t].hook, (ctx, ev) => H.track[t].run(ctx, ev, k, tracked[t]));
  const priceRules = rules.filter((r) => r.act.t === 'price');
  if (priceRules.length) on('onPrice', (ctx, ev) => pricing(ctx, ev, priceRules));
  return handler;
}
