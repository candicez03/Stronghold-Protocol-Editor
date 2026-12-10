// 备战阶段的通用解释器：原版 DSL 和官方特质都无法实现的备战积木，在此按规则执行。
// 插件用 sp.meta.register('global:<插件>', prepHandler(RULES)) 注册一个对每名玩家、每个时机都会调用的处理器
// （原版 META §2.1），处理器自行判断盟约档位、策略、干员。
//
// 与 runtimeBattle.js 相同，prepHandler 会用 toString() 原样放入生成的 meta/index.js：只能使用参数和函数内部的内容。
// RULES.prep：[{ id, owner, when, if, act, limit }]（lower.js 的 prep 部分）

/** @param {{ prep: any[] }} RULES */
export function prepHandler(RULES) {
  const rules = (RULES && RULES.prep) || [];
  const HOOK = {
    roundStart: 'onRoundStart', income: 'onIncome', prepStart: 'onPrepStart', prepEnd: 'onPrepEnd', gain: 'onGain', sold: 'onSold',
    buy: 'onBuy', refresh: 'onRefresh', levelUp: 'onLevelUp', merge: 'onMerge', spend: 'onSpend', battleEnd: 'onBattleResult',
    layersEvery: 'onLayers', layersReach: 'onLayers',
  };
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
  function chessOnly(list) {
    return (list || []).filter((p) => p && p.kind !== 'item');
  }
  function bondInfo(ctx, id) {
    const b = id ? ctx.bond(id) : null;
    return b || { active: false, tier: 0, layers: 0, count: 0 };
  }
  function activeBonds(ctx) {
    const all = ctx.bonds();
    const list = Array.isArray(all) ? all : Object.keys(all || {}).map((k) => ({ bondId: k, ...all[k] }));
    return list.filter((b) => b && b.active).map((b) => b.bondId || b.id);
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
  /** 特质：本次触发的棋子（获得时、售出时为该枚棋子；其他时机为场上每一枚该干员的棋子）。 */
  function subjects(rule, ctx, ev) {
    const o = rule.owner;
    const inBench = rule.if.some((c) => c.t === 'inBench');
    const piece = ev && ev.piece && ev.kind !== 'item' ? ev.piece : null;
    if (rule.when.t === 'gain' || rule.when.t === 'sold' || rule.when.t === 'buy' || rule.when.t === 'merge') {
      if (!piece) return [];
      return matchesWho(rule.when.who || (o.kind === 'trait' ? 'self' : 'members'), piece, rule, ctx) ? [piece] : [];
    }
    if (o.kind !== 'trait') return [null];
    const pool = chessOnly(ctx.board()).concat(inBench ? chessOnly(ctx.hand()) : []);
    return pool.filter((p) => charOf(ctx, p) === o.char);
  }
  function matchesWho(who, piece, rule, ctx) {
    const o = rule.owner;
    switch (who) {
      case 'self': return o.kind === 'trait' ? charOf(ctx, piece) === o.char : o.kind === 'bond' ? bondsOfPiece(ctx, piece).indexOf(o.bond) >= 0 : true;
      case 'members': return o.kind === 'bond' ? bondsOfPiece(ctx, piece).indexOf(o.bond) >= 0 : true;
      case 'elite': return isElite(ctx, piece);
      case 'allies': return true;
      default: return true;
    }
  }
  function perCount(what, rule, ctx, ev) {
    const board = chessOnly(ctx.board());
    const rs = ctx.roundStats ? ctx.roundStats() : {};
    switch (what) {
      case 'elite': return board.filter((p) => isElite(ctx, p)).length;
      case 'members': return rule.owner.kind === 'bond' ? board.filter((p) => bondsOfPiece(ctx, p).indexOf(rule.owner.bond) >= 0).length : 0;
      case 'activeBonds': return activeBonds(ctx).length;
      case 'tiers': {
        const seen = {};
        for (const p of board) seen[rec(ctx, p).tier || 0] = 1;
        return Object.keys(seen).length;
      }
      case 'equipped': return board.filter((p) => Array.isArray(p.items) && p.items.length).length;
      case 'roundGain': return Number(rs.gainedChess) || 0;
      case 'roundRefresh': return Number(rs.refreshes) || 0;
      case 'roundSpend': return Number(rs.spent) || 0;
      case 'shopLevel': return Number(ctx.shopLevel()) || 0;
      case 'sellPrice': return ev && Number.isFinite(ev.gain) ? ev.gain : 0;
      case 'alive': return board.length;
      default: return 0;
    }
  }
  function value(v, rule, ctx, piece, ev) {
    if (typeof v === 'number') return v;
    if (!v) return 0;
    const elite = isElite(ctx, piece);
    let n = elite && v.elite != null ? v.elite : Number(v.n) || 0;
    if (v.layer) {
      const list = Array.isArray(v.layer.bond) ? v.layer.bond : [v.layer.bond];
      let sum = 0;
      for (const b0 of list) {
        const bond = b0 === 'this' ? (rule.owner.kind === 'bond' ? rule.owner.bond : null) : b0;
        if (!bond || (list.length > 1 && !bondInfo(ctx, bond).active)) continue;
        sum += Number(ctx.layers(bond)) || 0;
      }
      n += v.layer.add * Math.floor(sum / (v.layer.every || 1));
    }
    if (v.per) {
      const every = elite && v.per.eliteEvery ? v.per.eliteEvery : v.per.every || 1;
      const add = elite && v.per.eliteAdd != null ? v.per.eliteAdd : v.per.add;
      n += add * Math.floor(perCount(v.per.what, rule, ctx, ev) / every);
    }
    if (v.max) n = Math.min(n, v.max);
    return n;
  }
  function condOk(c, rule, ctx, piece, ev) {
    const bondOf = (b) => (b === 'this' ? (rule.owner.kind === 'bond' ? rule.owner.bond : null) : b);
    switch (c.t) {
      case 'tier': return rule.owner.kind === 'bond' && bondInfo(ctx, rule.owner.bond).active && (Number(bondInfo(ctx, rule.owner.bond).tier) || 1) >= c.n;
      case 'layers': return (Number(ctx.layers(bondOf(c.bond))) || 0) >= c.n;
      case 'active': return !!bondInfo(ctx, bondOf(c.bond)).active;
      case 'activeBonds': return activeBonds(ctx).length >= c.n;
      case 'round': return ctx.round === c.n;
      case 'roundFrom': return ctx.round >= c.n;
      case 'roundEvery': return ctx.round >= c.from && (ctx.round - c.from) % c.n === 0;
      case 'chance': return ctx.rng() < c.p;
      case 'isElite': return isElite(ctx, piece);
      case 'equipped': return !!(piece && Array.isArray(piece.items) && piece.items.length);
      case 'onBoard': return chessOnly(ctx.board()).filter((p) => matchesWho(c.who, p, rule, ctx)).length >= c.n;
      case 'first': {
        const k = PREFIX + 'first:' + rule.id + ':' + c.per + (c.per === 'round' ? ':' + ctx.round : '');
        if (ctx.counter(k)) return false;
        ctx.setCounter(k, 1);
        return true;
      }
      case 'sameRow': {
        if (!piece || piece.row == null) return false;
        return chessOnly(ctx.board()).filter((p) => p.row === piece.row).length >= c.n;
      }
      default: return true;
    }
  }
  function layerTargets(a, rule, ctx, piece) {
    const act = activeBonds(ctx);
    switch (a.which) {
      case 'this': return rule.owner.kind === 'bond' ? [rule.owner.bond] : [];
      case 'pick': return a.bond || [];
      case 'own': return bondsOfPiece(ctx, piece);
      case 'ownActive': return bondsOfPiece(ctx, piece).filter((b) => act.indexOf(b) >= 0);
      case 'top': {
        let best = null;
        for (const b of act) if (!best || (Number(ctx.layers(b)) || 0) > (Number(ctx.layers(best)) || 0)) best = b;
        return best ? [best] : [];
      }
      case 'random': return act.length ? [ctx.rng.pick(act)] : [];
      case 'allActive': return act;
      case 'neighbors': {
        if (!piece || piece.row == null) return [];
        const other = ctx.pieceAt(piece.row, piece.col + (a.dir === 'behind' ? -1 : 1));
        const own = bondsOfPiece(ctx, piece).filter((b) => act.indexOf(b) >= 0);
        const near = other && other.kind !== 'item' ? bondsOfPiece(ctx, other).filter((b) => act.indexOf(b) >= 0) : [];
        return own.concat(near);
      }
      default: return [];
    }
  }
  function act(a, rule, ctx, piece, ev) {
    const v = () => value(a.value, rule, ctx, piece, ev);
    switch (a.t) {
      case 'funds': return ctx.addFunds(Math.floor(v()), 'plugin');
      case 'nextFunds': return ctx.addPendingFunds(Math.floor(v()));
      case 'setIncome':
        if (ev && 'income' in ev) ev.income = Math.max(0, Math.floor(v()));
        return;
      case 'layers': {
        const n = Math.floor(v());
        if (n <= 0) return;
        for (const b of layerTargets(a, rule, ctx, piece)) ctx.addLayers(b, n, { requireActive: a.needActive === 'yes' });
        return;
      }
      case 'item': {
        const n = Math.floor(value(a.count, rule, ctx, piece, ev));
        for (let i = 0; i < n; i++) ctx.grantItem(a.item, { requirePool: false });
        return;
      }
      case 'randomItem': {
        const n = Math.floor(value(a.count, rule, ctx, piece, ev));
        for (let i = 0; i < n; i++) {
          const id = ctx.rollItem({ maxTier: ctx.shopLevel() });
          if (id) ctx.grantItem(id);
        }
        return;
      }
      case 'chess': return ctx.grantChess(a.chess, { requirePool: false });
      case 'randomChess': {
        const opts = { bond: a.bond || undefined };
        if (a.tier === 'shop') opts.maxTier = ctx.shopLevel();
        if (a.tier === 'same' && piece) opts.tier = rec(ctx, piece).tier;
        const id = ctx.rollChess(opts);
        if (id) ctx.grantChess(id);
        return;
      }
      case 'freeRefresh': return ctx.grantFreeRefresh(Math.floor(v()));
      case 'deployCap': return ctx.addDeployCap(Math.floor(v()));
      case 'extraCount': {
        const bond = a.bond === 'this' ? (rule.owner.kind === 'bond' ? rule.owner.bond : null) : a.bond;
        if (bond) ctx.setBondCountBonus(bond, Math.floor(v()));
        return;
      }
      case 'promote':
        if (piece && !isElite(ctx, piece) && piece.uid != null) ctx.promote(piece.uid);
        return;
      case 'triggerGain': {
        if (!piece || piece.row == null) return;
        const other = ctx.pieceAt(piece.row, piece.col + (a.who === 'behind' ? -1 : 1));
        if (other && other.kind !== 'item') ctx.triggerGarrisons(other.uid, 'SERVER_GAIN');
        return;
      }
      case 'sellPrice':
        if (ev && Number.isFinite(ev.gain)) ev.gain = Math.max(0, a.set === 'set' ? Math.floor(v()) : ev.gain + Math.floor(v()));
        return;
      default:
    }
  }
  function limited(rule, ctx) {
    const L = rule.limit;
    if (!L || !L.perRound) return false;
    const k = PREFIX + 'n:' + rule.id + ':' + ctx.round;
    if ((ctx.counter(k) || 0) >= L.perRound) return true;
    ctx.incCounter(k, 1);
    return false;
  }
  function dispatch(hook, ctx, ev) {
    for (const rule of rules) {
      if (rule.act.t === 'price' || (rule.act.t === 'sellPrice' && hook !== 'onSold')) continue;
      if (HOOK[rule.when.t] !== hook || !ownerOn(rule, ctx)) continue;
      if (hook === 'onGain' && ev && ev.kind === 'item') continue;
      if (rule.when.t === 'spend') {
        const k = PREFIX + 'spend:' + rule.id;
        const before = Number(ctx.counter(k)) || 0;
        const total = before + (Number(ev && ev.amount) || 0);
        ctx.setCounter(k, total);
        const times = Math.floor(total / rule.when.n) - Math.floor(before / rule.when.n);
        for (let i = 0; i < times; i++) runFor(rule, ctx, ev);
        continue;
      }
      if (rule.when.t === 'layersEvery' || rule.when.t === 'layersReach') {
        const bond = rule.when.bond === 'this' ? (rule.owner.kind === 'bond' ? rule.owner.bond : null) : rule.when.bond;
        if (!ev || ev.bondId !== bond) continue;
        if (rule.when.t === 'layersReach') {
          const k = PREFIX + 'reach:' + rule.id;
          if (ctx.counter(k) || ev.to < rule.when.n || ev.from >= rule.when.n) continue;
          ctx.setCounter(k, 1);
          runFor(rule, ctx, ev);
        } else {
          const times = Math.floor(ev.to / rule.when.n) - Math.floor(ev.from / rule.when.n);
          for (let i = 0; i < times; i++) runFor(rule, ctx, ev);
        }
        continue;
      }
      runFor(rule, ctx, ev);
    }
  }
  function runFor(rule, ctx, ev) {
    for (const piece of subjects(rule, ctx, ev)) {
      if (!rule.if.every((c) => condOk(c, rule, ctx, piece, ev))) continue;
      if (limited(rule, ctx)) continue;
      act(rule.act, rule, ctx, piece, ev);
    }
  }
  const handler = {};
  for (const r of rules) if (HOOK[r.when.t]) handler[HOOK[r.when.t]] = (ctx, ev) => dispatch(HOOK[r.when.t], ctx, ev);
  if (rules.some((r) => r.act.t === 'sellPrice')) handler.onSold = (ctx, ev) => dispatch('onSold', ctx, ev);
  // 购买价格：只读，不修改计数（onPrice 必须为纯函数）
  const priceRules = rules.filter((r) => r.act.t === 'price');
  if (priceRules.length) {
    handler.onPrice = (ctx, ev) => {
      if (!ev || ev.kind !== 'chess') return;
      const piece = { id: ev.id };
      for (const rule of priceRules) {
        if (!ownerOn(rule, ctx)) continue;
        if (!matchesWho(rule.act.who, piece, rule, ctx)) continue;
        if (!rule.if.every((c) => c.t === 'first' || c.t === 'chance' || condOk(c, rule, ctx, piece, ev))) continue;
        const n = Math.floor(value(rule.act.value, rule, ctx, piece, ev));
        if (rule.act.set === 'set') ctx.setPrice(Math.max(0, n));
        else ctx.modifyPrice(n);
      }
    };
  }
  return handler;
}
