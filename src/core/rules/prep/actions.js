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
      } else x.ctx.grantItem(a.item, { requirePool: false });
    }
  },
  chess(a, x, k) {
    const n = Math.min(10, Math.floor(k.value(a.count == null ? 1 : a.count, x)));
    for (let i = 0; i < n; i++) {
      if (a.source === 'list') {
        if (a.pool && a.pool.length) x.ctx.grantChess(k.chessIdOf(x.ctx, x.ctx.rng.pick(a.pool)));
      } else if (a.source === 'random') k.rollChess(a, x);
      else x.ctx.grantChess(k.chessIdOf(x.ctx, a.chess), { requirePool: false });
    }
  },
  freeRefresh(a, x, k) {
    x.ctx.grantFreeRefresh(Math.floor(k.value(a.value, x)));
  },
  price(a, x, k) {
    const n = Math.floor(k.value(a.value, x));
    if (a.set === 'set') x.ctx.setPrice(Math.max(0, n));
    else x.ctx.modifyPrice(n);
  },
  sellPrice(a, x, k) {
    const ev = x.ev;
    if (ev && Number.isFinite(ev.gain)) ev.gain = Math.max(0, a.set === 'set' ? Math.floor(k.value(a.value, x)) : ev.gain + Math.floor(k.value(a.value, x)));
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
  triggerTrait(a, x, k) {
    const EVENT = { gain: 'SERVER_GAIN', prepEnd: 'SERVER_PREP_FIN', prepStart: 'SERVER_PREP_START' };
    const STEPS = { front: [1], behind: [-1], front2: [1, 2] };
    for (const n of STEPS[a.dir] || []) {
      const other = k.ahead(x.ctx, x.piece, n);
      if (other) x.ctx.triggerGarrisons(other.uid, EVENT[a.kind]);
    }
  },
};

/**
 * 只在特定钩子中运行的动作，与规则的触发无关：
 *   price      购买价格只在 onPrice 中计算（onPrice 必须为纯函数：不改计数、不随机）
 *   sellPrice  售出价格只在 onSold 中修改
 */
export const PREP_ACTION_HOOK = { price: 'onPrice', sellPrice: 'onSold' };
