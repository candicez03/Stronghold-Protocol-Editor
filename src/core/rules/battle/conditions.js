// 战斗解释器的条件（vocab.js 的 CONDITIONS 中能在战斗中判断的）。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
// 每项为 (c, ctx, k) → 是否满足。c 为规整后的条件，k 为内核提供的接口（runtimeBattle.js）。

export const BATTLE_CONDITIONS = {
  tier(c, ctx, k) {
    return ctx.owner.kind === 'bond' && k.tierOf(ctx.ps, ctx.owner.bond) >= c.n;
  },
  layers(c, ctx, k) {
    return k.layersOf(ctx.ps, k.bondOf(c.bond, ctx)) >= c.n;
  },
  active(c, ctx, k) {
    return k.tierOf(ctx.ps, k.bondOf(c.bond, ctx)) > 0;
  },
  activeBonds(c, ctx, k) {
    return k.perCount('activeBonds', ctx) >= c.n;
  },
  chance(c, ctx, k) {
    return k.battle.rng() < c.p;
  },
  hpBelow(c, ctx, k) {
    return k.targets(c.who, ctx).some((u) => u.maxHp > 0 && u.hp / u.maxHp < c.p);
  },
  has(c, ctx, k) {
    return k.targets(c.who, ctx).some((u) => k.hasStatus(u, c.status));
  },
  state(c, ctx, k) {
    const test = c.state === 'elite' ? k.isElite : c.state === 'equipped' ? k.isEquipped : (u) => Array.isArray(u.blocking) && u.blocking.length > 0;
    return k.targets(c.who, ctx).some(test);
  },
  onBoard(c, ctx, k) {
    const n = k.targets(c.who, ctx).length;
    return c.cmp === 'only' ? n === c.n : n >= c.n;
  },
  sameRow(c, ctx, k) {
    const s = ctx.subject;
    if (!s || s.side !== 'ally') return false;
    return k.ownOps(ctx.ps).filter((u) => u.tileR === s.tileR).length >= c.n;
  },
  first(c, ctx, k) {
    const key = ctx.rule.id + ':' + ctx.ps.playerId + (ctx.subject ? ':' + ctx.subject.id : '');
    const seen = k.state.firsts;
    if (seen[key]) return false;
    seen[key] = true;
    return true;
  },
  firstOnTarget(c, ctx, k) {
    if (!ctx.target) return false;
    const key = ctx.rule.id + ':' + ctx.ps.playerId + ':' + (ctx.subject ? ctx.subject.id : '') + '>' + ctx.target.id;
    const seen = k.state.firsts;
    if (seen[key]) return false;
    seen[key] = true;
    return true;
  },
};
