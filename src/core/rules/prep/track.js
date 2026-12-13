// 积木要用到、原版没有记下的情况，或要在之后的某个时机才生效的效果。
// 规则用到这块积木（条件或动作）时，内核注册对应的钩子：{ hook, run(ctx, ev, k, blocks) }。
//   blocks：规则中用到的这块积木，每项为 { block, rule }
// 钩子在本次触发的效果之后运行：“本回合尚未购买过”不算这一次。
// 与其他处理器相同，只能用参数和 k（会写进生成的脚本）。

export const PREP_TRACK = {
  // 购买干员时记下它的盟约在本回合买过（条件“本回合尚未购买过…干员”）
  firstBuy: {
    hook: 'onBuy',
    run(ctx, ev, k) {
      if (!ev || ev.kind === 'item') return;
      const piece = ev.piece || (ev.slot ? { id: ev.slot.id } : null);
      for (const b of k.bondsOfPiece(ctx, piece)) ctx.setCounter(k.PREFIX + 'bought:' + b, ctx.round);
    },
  },
  // 特殊刷新留到下次主动刷新：每次用掉一次，把调度中心换成至少 count 名该盟约的干员（与原版佩佩的“博学多通”相同）
  specialRefresh: {
    hook: 'onRefresh',
    run(ctx, ev, k, blocks) {
      const done = {};
      for (const { block, rule } of blocks) {
        if (block.on !== 'manual') continue;
        const bond = k.bondOf(block.bond, rule);
        const key = k.PREFIX + 'armed:' + bond + ':' + block.count;
        if (!bond || done[key] || !(ctx.counter(key) > 0)) continue;
        done[key] = true;
        ctx.incCounter(key, -1);
        if (ctx.markSpecialRefresh) ctx.markSpecialRefresh();
        k.fillShop(ctx, (id) => (k.rec(ctx, { id }).bonds || []).indexOf(bond) >= 0, () => ctx.rollChess({ bond, maxTier: Math.max(1, ctx.shopLevel()) }), block.count);
      }
    },
  },
};
