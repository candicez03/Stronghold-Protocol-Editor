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
    const n = k.perCount('activeBonds', ctx);
    return c.cmp === 'only' ? n === c.n : n >= c.n;
  },
  // 对局的模式（原版 config.modes 的 difficulty）
  difficulty(c, ctx, k) {
    const raw = k.battle.data && k.battle.data.raw;
    const modes = (raw && raw.config && raw.config.modes) || {};
    const mode = k.battle.opts && modes[k.battle.opts.modeId];
    return !!mode && mode.difficulty === c.level;
  },
  chance(c, ctx, k) {
    return k.battle.rng() < k.value(c.p, ctx);
  },
  hpBelow(c, ctx, k) {
    return k.targetsOf(c, ctx).some((u) => u.maxHp > 0 && u.hp / u.maxHp < c.p);
  },
  // 选了几种状态时，处于其中任意一种都算
  has(c, ctx, k) {
    const list = [].concat(c.status);
    const on = k.targetsOf(c, ctx).some((u) => list.some((st) => k.hasStatus(u, st)));
    return c.neg === 'yes' ? !on : on;
  },
  enemyKind(c, ctx, k) {
    return k.targetsOf(c, ctx).some((u) => u.side === 'enemy' && !!u.def && Array.isArray(u.def.tags) && u.def.tags.indexOf(c.kind) >= 0);
  },
  state(c, ctx, k) {
    const test = c.state === 'elite' ? k.isElite : c.state === 'equipped' ? k.isEquipped : (u) => Array.isArray(u.blocking) && u.blocking.length > 0;
    // “不是”：对象中没有一名符合（与“不处于某种状态”相同）
    const on = k.targetsOf(c, ctx).some((u) => !!test(u));
    return c.neg === 'yes' ? !on : on;
  },
  onBoard(c, ctx, k) {
    const n = k.targetsOf(c, ctx).length;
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
