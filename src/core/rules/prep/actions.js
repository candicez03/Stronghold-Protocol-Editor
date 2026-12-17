// 备战解释器的动作（vocab.js 的 ACTIONS 中 side 为 prep、run 含 script 的）。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
// 每项为 (a, x, k)：a 为规整后的动作；x 为 { rule, ctx, piece, ev }（ctx 为原版 META 的上下文，piece 为本次的棋子，ev 为事件）；
// k 为内核提供的接口（runtimePrep.js）。这张表的键就是通用解释器能运行的备战动作：lower.js 据此决定能否交给解释器。

export const PREP_ACTIONS = {
  funds(a, x, k) {
    x.ctx.addFunds(Math.floor(k.value(a.value, x)), 'plugin');
  },
  nextFunds(a, x, k) {
    x.ctx.addPendingFunds(Math.floor(k.value(a.value, x)));
  },
  setIncome(a, x, k) {
    if (x.ev && 'income' in x.ev) x.ev.income = Math.max(0, Math.floor(k.value(a.value, x)));
  },
  layers(a, x, k) {
    const n = Math.floor(k.value(a.value, x));
    if (n <= 0) return;
    const pick = k.H.layerBonds[a.which];
    for (const b of pick ? pick(a, x, k) : []) x.ctx.addLayers(b, n, { requireActive: a.needActive === 'yes' });
  },
  item(a, x, k) {
    const n = Math.floor(k.value(a.count, x));
    for (let i = 0; i < n; i++) {
      if (a.source === 'random') {
        // 原版的随机装备池：不高于（maxTier）或等于（tier）调度中心等级
        const id = x.ctx.rollItem(a.tier === 'exact' ? { tier: x.ctx.shopLevel() } : { maxTier: x.ctx.shopLevel() });
        if (id) x.ctx.grantItem(id);
      } else if (a.source === 'list' || a.source === 'odds') {
        // 与原版的 SERVER_POOL_EQUIP 相同：每件分别随机，从补给池中取
        const from = a.source === 'odds' && a.rare && a.rare.length && x.ctx.rng() < k.value(a.chance, x) ? a.rare : a.pool;
        if (from && from.length) x.ctx.grantItem(x.ctx.rng.pick(from));
      } else x.ctx.grantItem(a.item, { requirePool: false });
    }
  },
  chess(a, x, k) {
    const n = Math.min(10, Math.floor(k.value(a.count == null ? 1 : a.count, x)));
    for (let i = 0; i < n; i++) {
      if (a.source === 'list' || a.source === 'odds') {
        // 与原版的 SERVER_POOL_CHAR 相同：每名分别随机
        const from = a.source === 'odds' && a.rare && a.rare.length && x.ctx.rng() < k.value(a.chance, x) ? a.rare : a.pool;
        if (from && from.length) x.ctx.grantChess(k.chessIdOf(x.ctx, x.ctx.rng.pick(from)));
      } else if (a.source === 'random') k.rollChess(a, x);
      else x.ctx.grantChess(k.chessIdOf(x.ctx, a.chess), { requirePool: a.fromPool === 'yes' });
    }
  },
  // 与原版的 SERVER_ADD_BOND_POSITION_COUNT_SELL_PRICE 相同：本干员和这一格的干员各按自己的售出价格 × 倍数，加给自己已激活的盟约
  sellLayers(a, x, k) {
    const me = x.piece;
    if (!me || me.row == null) return;
    const other = k.ahead(x.ctx, me, a.dir === 'behind' ? -1 : 1);
    const act = k.activeBonds(x.ctx);
    for (const p of other && other.uid !== me.uid ? [me, other] : [me]) {
      const n = Math.floor(k.sellOf(x.ctx, p) * (a.multi || 1));
      if (n <= 0) continue;
      for (const b of k.bondsOfPiece(x.ctx, p)) if (act.indexOf(b) >= 0) x.ctx.addLayers(b, n, { requireActive: true });
    }
  },
  // 原版的 convertTempLayers：从临时层数中取出至多 n 层，再加为固定层数（不要求盟约已激活，与官方相同）
  convertTemp(a, x, k) {
    const bond = k.bondOf(a.bond, x.rule);
    const n = Math.floor(k.value(a.value, x));
    if (!bond || n <= 0 || !x.ctx.convertTempLayers) return;
    const take = x.ctx.convertTempLayers(bond, n);
    if (take > 0) x.ctx.addLayers(bond, take, { requireActive: false });
  },
  freeRefresh(a, x, k) {
    x.ctx.grantFreeRefresh(Math.floor(k.value(a.value, x)));
  },
  // 下次刷新：原版的 grantBondRefresh，下一次刷新（包括新回合开始时的刷新）至少出现 count 名该盟约的干员。
  // 下次主动刷新：记下一次，由 prep/track.js 在主动刷新时用掉（刷新按钮随即显示特殊刷新）。
  specialRefresh(a, x, k) {
    const bond = k.bondOf(a.bond, x.rule);
    if (!bond) return;
    if (a.on !== 'manual') return void x.ctx.grantBondRefresh(bond, a.count);
    x.ctx.incCounter(k.PREFIX + 'armed:' + bond + ':' + a.count, 1);
    if (x.ctx.armSpecialRefresh) x.ctx.armSpecialRefresh();
  },
  // 把调度中心里其他未售出的干员换掉，直到至少有 count 名符合的（换上的不高于调度中心等级）
  shopChess(a, x, k) {
    const ctx = x.ctx;
    const level = Math.max(1, ctx.shopLevel());
    const bond = a.kind === 'bond' ? k.bondOf(a.bond, x.rule) : null;
    if (a.kind === 'bond' && !bond) return;
    const ok = (id) => (bond ? (k.rec(ctx, { id }).bonds || []).indexOf(bond) >= 0 : Number(k.rec(ctx, { id }).tier) === level);
    k.fillShop(ctx, ok, () => ctx.rollChess(bond ? { bond, maxTier: level } : { tier: level }), a.count);
  },
  // 复制一名等阶最高的干员到另一格并冻结（等阶相同的随机选）
  shopCopy(a, x, k) {
    const ctx = x.ctx;
    const slots = ctx.shopSlots();
    const idx = k.chessSlots(ctx);
    if (idx.length < 2) return;
    const tierOf = (i) => Number(k.rec(ctx, { id: slots[i].id }).tier) || 0;
    let best = -1;
    for (const i of idx) best = Math.max(best, tierOf(i));
    const src = ctx.rng.pick(idx.filter((i) => tierOf(i) === best));
    const dst = ctx.rng.pick(idx.filter((i) => i !== src));
    ctx.setShopSlot(dst, { kind: 'chess', id: slots[src].id, frozen: true });
  },
  takeShop(a, x, k) {
    for (let n = 0; n < a.count; n++) {
      const idx = k.chessSlots(x.ctx);
      if (!idx.length) return;
      const i = x.ctx.rng.pick(idx);
      if (x.ctx.grantChess(x.ctx.shopSlots()[i].id)) x.ctx.setShopSlot(i, null);
    }
  },
  // 售出时：售出的干员放进调度中心随机一格，换回那一格的干员，这次不获得资金
  swapShop(a, x, k) {
    const ev = x.ev;
    const p = ev && ev.piece;
    if (!p || p.kind === 'item' || !Number.isFinite(ev.gain)) return;
    const idx = k.chessSlots(x.ctx);
    if (!idx.length) return;
    const i = x.ctx.rng.pick(idx);
    if (!x.ctx.grantChess(x.ctx.shopSlots()[i].id)) return;
    x.ctx.setShopSlot(i, { kind: 'chess', id: p.id });
    ev.gain = 0;
  },
  // 免费特殊招募：与官方特质相同，从原版的招募池 pool_chess_shop_N_reward 抽几名不同的干员，选 1 名；晋升奖励按原版的默认等阶
  recruit(a, x, k) {
    const ctx = x.ctx;
    if (a.tier === 'reward') return void ctx.offerChess(null, {});
    const tier = Number(a.tier);
    const pool = 'pool_chess_shop_' + tier + '_reward';
    const has = !!(ctx.data && ctx.data.choices && ctx.data.choices.pools && ctx.data.choices.pools[pool]);
    const count = ctx.gd && ctx.gd.rewardOffer ? Number(ctx.gd.rewardOffer().count) || 3 : 3;
    const list = [];
    for (let i = 0; i < count * 4 && list.length < count; i++) {
      const id = has ? (ctx.rollPool(pool) || {}).id : ctx.rollChess({ tier });
      if (id && list.indexOf(id) < 0) list.push(id);
    }
    ctx.offerChess(list.length ? list : null, { tier });
  },
  offerItems(a, x, k) {
    const ctx = x.ctx;
    const level = ctx.shopLevel();
    const ids = [];
    for (let i = 0; i < a.count * 6 && ids.length < a.count; i++) {
      const opts = { exclude: ids.slice() };
      if (a.tier !== 'any') opts.maxTier = a.tier === 'up' ? Math.min(6, level + 1) : level;
      const id = ctx.rollItem(opts);
      if (!id) break;
      if (ids.indexOf(id) < 0) ids.push(id);
    }
    if (ids.length) ctx.offerItems(ids);
  },
  // 调度中心中前 count 件未售出的装备改价（原版 setShopSlot 的 price）
  slotPrice(a, x, k) {
    const n = Math.max(0, Math.floor(k.value(a.value, x)));
    const slots = x.ctx.shopSlots();
    let left = a.count;
    for (let i = 0; i < slots.length && left > 0; i++) {
      const s = slots[i];
      if (s && s.kind === 'item' && !s.sold) {
        x.ctx.setShopSlot(i, { kind: 'item', id: s.id, frozen: s.frozen, price: n });
        left--;
      }
    }
  },
  // 购买价格。内核的 onPrice 传入 x.pricing：{ live: true } 时按当时的数值，否则为之前记下的 { n }。
  // 其他时机：从此永久生效，记下数值（加减累计，改为取最后一次），由内核在 onPrice 中读出。
  price(a, x, k) {
    if (x.pricing) {
      const n = x.pricing.live ? Math.floor(k.value(a.value, x)) : x.pricing.n;
      if (a.set === 'set') x.ctx.setPrice(Math.max(0, n));
      else x.ctx.modifyPrice(n);
      return;
    }
    const key = 'price:' + x.rule.id;
    const n = Math.floor(k.value(a.value, x));
    k.keep(x.ctx, key, a.set === 'set' ? n : (k.kept(x.ctx, key) || 0) + n);
  },
  // 售出价格。售出时：只改这一次。其他时机：记在这枚棋子上（与原版的 meta.sellPrice 相同，“至多”为售出价格的上限，
  // 不会因此降低），售出时由内核换上。
  sellPrice(a, x, k) {
    const n = Math.floor(k.value(a.value, x));
    const ev = x.ev;
    if (x.rule.when.t === 'sold') {
      if (ev && Number.isFinite(ev.gain)) ev.gain = Math.max(0, a.set === 'set' ? n : ev.gain + n);
      return;
    }
    const p = x.piece;
    if (!p || p.uid == null) return;
    if (a.set === 'set') return k.keepSell(x.ctx, p.uid, Math.max(0, n));
    const cur = k.sellOf(x.ctx, p);
    let next = cur + n;
    if (a.value && a.value.max) next = Math.min(next, a.value.max);
    k.keepSell(x.ctx, p.uid, Math.max(cur, next));
  },
  deployCap(a, x, k) {
    x.ctx.addDeployCap(Math.floor(k.value(a.value, x)));
  },
  extraCount(a, x, k) {
    const bond = k.bondOf(a.bond, x.rule);
    if (bond) x.ctx.setBondCountBonus(bond, Math.floor(k.value(a.value, x)));
  },
  promote(a, x, k) {
    const p = x.piece;
    if (p && !k.isElite(x.ctx, p) && p.uid != null) x.ctx.promote(p.uid);
  },
  // 原版的 ctx.triggerGarrisons：按这种时机再运行一次那名干员的特质
  // 场上一名：有这种特质的其他干员，按官方的顺序选第一名（瑰盐：靠上再靠右；策略“御守之力”：靠右再靠下）。
  // 当作本干员的特质：身前一格干员的这种特质以本干员运行（triggerGarrisons 的 asUid）；身前那名也是
  // “与其相同”的写法时接着看它身前的，至多 8 格（与官方 garrisons/meta.js 的 copyFront 相同）
  triggerTrait(a, x, k) {
    const ctx = x.ctx;
    const event = { gain: 'SERVER_GAIN', prepEnd: 'SERVER_PREP_FIN', prepStart: 'SERVER_PREP_START' }[a.kind];
    const self = x.piece;
    const own = (p) => (ctx.garrisonsOf(p.uid) || []).filter((g) => g.eventType === event);
    if (a.dir === 'topRight' || a.dir === 'rightBottom') {
      const list = k.chessOnly(ctx.board()).filter((p) => (!self || p.uid !== self.uid) && own(p).length);
      list.sort(a.dir === 'topRight' ? (p, q) => q.row - p.row || q.col - p.col : (p, q) => q.col - p.col || p.row - q.row);
      if (list.length) ctx.triggerGarrisons(list[0].uid, event);
      return;
    }
    if (a.as === 'self') {
      const copier = { SERVER_PREP_FIN: 'SERVER_FRONT_SAME_EFFECT_PREP_FIN', SERVER_PREP_START: 'SERVER_FRONT_SAME_EFFECT_PREP_START' }[event];
      let t = k.ahead(ctx, self, 1);
      for (let i = 0; i < 8 && t; i++) {
        const gs = own(t);
        if (!gs.length) return;
        if (!gs.every((g) => g.effectKey === copier)) break;
        t = k.ahead(ctx, t, 1);
      }
      if (t && self && t.uid !== self.uid) ctx.triggerGarrisons(t.uid, event, { asUid: self.uid });
      return;
    }
    for (const n of { front: [1], behind: [-1], front2: [1, 2] }[a.dir] || []) {
      const other = k.ahead(ctx, self, n);
      if (other) ctx.triggerGarrisons(other.uid, event);
    }
  },
};
