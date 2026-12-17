// 备战解释器的条件、对象、数量和加层数的盟约。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
// x 为 { rule, ctx, piece, ev }（ctx 为原版 META 的上下文），k 为内核提供的接口（runtimePrep.js）。
//
// PREP_CONDITIONS：(c, x, k) → 是否满足
// PREP_FILTERS：其中决定“这次算不算触发”的条件（“每购买3名【维多利亚】干员”只数这个盟约的干员），在计“每 N 次”之前判断
// PREP_WHO：(piece, x, k) → 棋子是否符合对象（vocab.js 的 WHO 中能在备战中判断的）
// PREP_PER：(x, k, per) → 数值“每有…”的数量（vocab.js 的 VALUE_PER；per.bond 为只数的盟约）
// PREP_LAYER_BONDS：(a, x, k) → 动作“加层数”的盟约（vocab.js 的 LAYER_BONDS）

export const PREP_FILTERS = { memberOf: true };

export const PREP_CONDITIONS = {
  tier(c, x, k) {
    const o = x.rule.owner;
    if (o.kind !== 'bond') return false;
    const b = k.bondInfo(x.ctx, o.bond);
    return b.active && (Number(b.tier) || 1) >= c.n;
  },
  layers(c, x, k) {
    return (Number(x.ctx.layers(k.bondOf(c.bond, x.rule))) || 0) >= c.n;
  },
  active(c, x, k) {
    return !!k.bondInfo(x.ctx, k.bondOf(c.bond, x.rule)).active;
  },
  // 本次的棋子属于其中任意一个盟约（与原版相同，已激活的【调和】干员算核心盟约）
  memberOf(c, x, k) {
    const p = x.piece;
    if (!p) return false;
    const own = k.bondsOfPiece(x.ctx, p);
    return [].concat(c.bond).some((b0) => {
      const b = k.bondOf(b0, x.rule);
      return !!b && (own.indexOf(b) >= 0 || (own.indexOf('maniShip') >= 0 && k.isCore(x.ctx, b) && k.bondInfo(x.ctx, 'maniShip').active));
    });
  },
  activeBonds(c, x, k) {
    const n = k.activeBonds(x.ctx).length;
    return c.cmp === 'only' ? n === c.n : n >= c.n;
  },
  round(c, x) {
    const r = x.ctx.round;
    if (c.mode === 'from') return r >= c.n;
    if (c.mode === 'every') return r >= c.from && (r - c.from) % c.n === 0;
    if (c.mode === 'odd' || c.mode === 'even') return r % 2 === (c.mode === 'odd' ? 1 : 0);
    return r === c.n;
  },
  chance(c, x, k) {
    return x.ctx.rng() < k.value(c.p, x);
  },
  // 备战中只看本次的棋子（“阻挡敌人”只在战斗中成立）
  state(c, x, k) {
    const on = c.state === 'elite' ? k.isElite(x.ctx, x.piece) : c.state === 'equipped' ? !!(x.piece && Array.isArray(x.piece.items) && x.piece.items.length) : false;
    return c.neg === 'yes' ? !on : on;
  },
  shopLevel(c, x) {
    const n = Number(x.ctx.shopLevel()) || 0;
    return c.mode === 'even' ? n % 2 === 0 : c.mode === 'from' ? n >= c.n : n === c.n;
  },
  roundCount(c, x, k) {
    return (Number(k.roundStats(x.ctx)[c.what]) || 0) >= c.n;
  },
  // 本回合买过的盟约由 prep/track.js 的 firstBuy 记下
  firstBuy(c, x, k) {
    const bond = k.bondOf(c.bond, x.rule);
    return !!bond && x.ctx.counter(k.PREFIX + 'bought:' + bond) !== x.ctx.round;
  },
  onBoard(c, x, k) {
    const n = k.chessOnly(x.ctx.board()).filter((p) => k.matchesWho(c.who, p, x)).length;
    return c.cmp === 'only' ? n === c.n : n >= c.n;
  },
  first(c, x, k) {
    const key = k.PREFIX + 'first:' + x.rule.id + ':' + c.per + (c.per === 'round' ? ':' + x.ctx.round : '');
    if (x.ctx.counter(key)) return false;
    x.ctx.setCounter(key, 1);
    return true;
  },
  sameRow(c, x, k) {
    const p = x.piece;
    if (!p || p.row == null) return false;
    return k.chessOnly(x.ctx.board()).filter((q) => q.row === p.row).length >= c.n;
  },
  // 整备区也有效：在选择本次的棋子时处理（内核的 subjects），此处总是满足
  inBench() {
    return true;
  },
};

export const PREP_WHO = {
  self(p, x, k) {
    const o = x.rule.owner;
    if (o.kind === 'trait') return k.charOf(x.ctx, p) === o.char;
    if (o.kind === 'bond') return k.bondsOfPiece(x.ctx, p).indexOf(o.bond) >= 0;
    return true;
  },
  members(p, x, k) {
    const o = x.rule.owner;
    return o.kind === 'bond' ? k.bondsOfPiece(x.ctx, p).indexOf(o.bond) >= 0 : true;
  },
  elite(p, x, k) {
    return k.isElite(x.ctx, p);
  },
  allies() {
    return true;
  },
};

export const PREP_PER = {
  elite(x, k) {
    return k.chessOnly(x.ctx.board()).filter((p) => k.isElite(x.ctx, p)).length;
  },
  // 不选盟约时为本盟约（只有盟约的效果有本盟约）
  members(x, k, per) {
    const o = x.rule.owner;
    const bond = per && per.bond ? (per.bond === 'top' ? k.H.layerBonds.top(null, x, k)[0] : k.bondOf(per.bond, x.rule)) : o.kind === 'bond' ? o.bond : null;
    return bond ? k.chessOnly(x.ctx.board()).filter((p) => k.bondsOfPiece(x.ctx, p).indexOf(bond) >= 0).length : 0;
  },
  activeBonds(x, k) {
    return k.activeBonds(x.ctx).length;
  },
  tiers(x, k, per) {
    const bond = !per || !per.bond ? null : per.bond === 'top' ? k.H.layerBonds.top(null, x, k)[0] : k.bondOf(per.bond, x.rule);
    if (per && per.bond && !bond) return 0;
    const seen = {};
    for (const p of k.chessOnly(x.ctx.board())) if (!bond || k.bondsOfPiece(x.ctx, p).indexOf(bond) >= 0) seen[k.rec(x.ctx, p).tier || 0] = 1;
    return Object.keys(seen).length;
  },
  equipped(x, k) {
    return k.chessOnly(x.ctx.board()).filter((p) => Array.isArray(p.items) && p.items.length).length;
  },
  roundGain(x, k) {
    return Number(k.roundStats(x.ctx).gainedChess) || 0;
  },
  roundRefresh(x, k) {
    return Number(k.roundStats(x.ctx).refreshes) || 0;
  },
  roundSpend(x, k) {
    return Number(k.roundStats(x.ctx).spent) || 0;
  },
  shopLevel(x) {
    return Number(x.ctx.shopLevel()) || 0;
  },
  sellPrice(x) {
    return x.ev && Number.isFinite(x.ev.gain) ? x.ev.gain : 0;
  },
  alive(x, k) {
    return k.chessOnly(x.ctx.board()).length;
  },
  bench(x, k) {
    return k.chessOnly(x.ctx.hand()).length;
  },
  row(x, k) {
    const p = x.piece;
    if (!p || p.row == null) return 0;
    return k.chessOnly(x.ctx.board()).filter((q) => q.row === p.row).length;
  },
  // 本次的棋子（购买、获得、售出的干员）的等阶
  subjectTier(x, k) {
    return x.piece ? Number(k.rec(x.ctx, x.piece).tier) || 0 : 0;
  },
  boardSell(x, k) {
    let sum = 0;
    for (const p of k.chessOnly(x.ctx.board())) sum += k.sellOf(x.ctx, p);
    return sum;
  },
};

export const PREP_LAYER_BONDS = {
  this(a, x) {
    return x.rule.owner.kind === 'bond' ? [x.rule.owner.bond] : [];
  },
  pick(a, x, k) {
    return (a.bond || []).map((b) => k.bondOf(b, x.rule)).filter(Boolean);
  },
  own(a, x, k) {
    return k.bondsOfPiece(x.ctx, x.piece);
  },
  ownActive(a, x, k) {
    const act = k.activeBonds(x.ctx);
    return k.bondsOfPiece(x.ctx, x.piece).filter((b) => act.indexOf(b) >= 0);
  },
  top(a, x, k) {
    let best = null;
    for (const b of k.activeBonds(x.ctx)) if (!best || (Number(x.ctx.layers(b)) || 0) > (Number(x.ctx.layers(best)) || 0)) best = b;
    return best ? [best] : [];
  },
  random(a, x, k) {
    const act = k.activeBonds(x.ctx);
    return act.length ? [x.ctx.rng.pick(act)] : [];
  },
  allActive(a, x, k) {
    return k.activeBonds(x.ctx);
  },
  neighbors(a, x, k) {
    const p = x.piece;
    if (!p || p.row == null) return [];
    const act = k.activeBonds(x.ctx);
    const other = k.ahead(x.ctx, p, a.dir === 'behind' ? -1 : 1);
    const own = k.bondsOfPiece(x.ctx, p).filter((b) => act.indexOf(b) >= 0);
    const near = other ? k.bondsOfPiece(x.ctx, other).filter((b) => act.indexOf(b) >= 0) : [];
    return own.concat(near);
  },
  // 以下几项：同一个盟约可能出现几次（几名干员都属于它），每次都加
  frontAll(a, x, k) {
    const p = x.piece;
    if (!p || p.row == null) return [];
    const act = k.activeBonds(x.ctx);
    let out = [];
    // 沿朝向直到棋盘边（中间的空格跳过）
    for (let n = 1; n <= 12; n++) {
      const q = k.ahead(x.ctx, p, n);
      if (q) out = out.concat(k.bondsOfPiece(x.ctx, q).filter((b) => act.indexOf(b) >= 0));
    }
    return out;
  },
  // 场上的干员按等阶分组，每组随机1名（从低阶到高阶），加给它所属的盟约
  tierPick(a, x, k) {
    const by = {};
    for (const p of k.chessOnly(x.ctx.board())) {
      const t = Number(p.tier != null ? p.tier : k.rec(x.ctx, p).tier) || 0;
      (by[t] || (by[t] = [])).push(p);
    }
    let out = [];
    for (const t of Object.keys(by).map(Number).sort((m, n) => m - n)) out = out.concat(k.bondsOfPiece(x.ctx, x.ctx.rng.pick(by[t])));
    return out;
  },
  benchEach(a, x, k) {
    const act = k.activeBonds(x.ctx);
    let out = [];
    for (const q of k.chessOnly(x.ctx.hand())) out = out.concat(k.bondsOfPiece(x.ctx, q).filter((b) => act.indexOf(b) >= 0));
    return out;
  },
  core(a, x, k) {
    return k.activeBonds(x.ctx).filter((b) => k.isCore(x.ctx, b));
  },
  extra(a, x, k) {
    return k.activeBonds(x.ctx).filter((b) => !k.isCore(x.ctx, b));
  },
};
