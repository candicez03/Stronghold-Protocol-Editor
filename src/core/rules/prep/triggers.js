// 备战解释器的触发（vocab.js 的 TRIGGERS 中 side 为 prep、run 含 script 的）。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
//
// 每项：
//   hook                 原版 META 处理器的钩子名（原版 META §2.1）
//   piece                true 时本次的棋子是事件中的那枚（获得、售出、购买、合成）；否则特质为场上该干员的每一枚棋子
//   skip(ev)             返回 true 时不触发（例如获得的是装备）
//   times(rule, x, k)    一次事件触发几次（按累计量、层数触发的）；不写时为 1 次
//   own                  内核单独处理，不走通用的分发（见 runtimePrep.js）
// 这张表的键就是通用解释器支持的备战触发：lower.js 据此决定能否交给解释器。

export const PREP_TRIGGERS = {
  roundStart: { hook: 'onRoundStart' },
  income: { hook: 'onIncome' },
  prepStart: { hook: 'onPrepStart' },
  prepEnd: { hook: 'onPrepEnd' },
  gain: {
    hook: 'onGain',
    piece: true,
    skip(ev) {
      return !!ev && ev.kind === 'item';
    },
  },
  sold: { hook: 'onSold', piece: true },
  buy: { hook: 'onBuy', piece: true },
  refresh: { hook: 'onRefresh' },
  levelUp: { hook: 'onLevelUp' },
  // 计算购买价格：只读，由内核的 onPrice 处理（见 runtimePrep.js）
  pricing: { hook: 'onPrice', own: true },
  merge: { hook: 'onMerge', piece: true },
  itemMerge: {
    hook: 'onMerge',
    skip(ev) {
      return !ev || ev.kind !== 'item';
    },
  },
  spend: {
    hook: 'onSpend',
    // 累计花费每跨过一个 N 触发一次
    times(rule, x, k) {
      const key = k.PREFIX + 'spend:' + rule.id;
      const before = Number(x.ctx.counter(key)) || 0;
      const total = before + (Number(x.ev && x.ev.amount) || 0);
      x.ctx.setCounter(key, total);
      return Math.floor(total / rule.when.n) - Math.floor(before / rule.when.n);
    },
  },
  battleEnd: { hook: 'onBattleResult' },
  layersEvery: {
    hook: 'onLayers',
    times(rule, x, k) {
      const ev = x.ev;
      if (!ev || ev.bondId !== k.bondOf(rule.when.bond, rule)) return 0;
      return Math.floor(ev.to / rule.when.n) - Math.floor(ev.from / rule.when.n);
    },
  },
  layersReach: {
    hook: 'onLayers',
    // 整局只触发一次
    times(rule, x, k) {
      const ev = x.ev;
      if (!ev || ev.bondId !== k.bondOf(rule.when.bond, rule)) return 0;
      const key = k.PREFIX + 'reach:' + rule.id;
      if (x.ctx.counter(key) || ev.to < rule.when.n || ev.from >= rule.when.n) return 0;
      x.ctx.setCounter(key, 1);
      return 1;
    },
  },
};
