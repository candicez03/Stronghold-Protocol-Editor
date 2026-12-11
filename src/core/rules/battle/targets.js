// 战斗解释器的对象和数量。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
//
// BATTLE_WHO：对象（vocab.js 的 WHO）。
//   pick(ctx, k, token) → 动作作用的单位
//   match(u, ctx, k) → 该单位能否作为触发者（“本盟约干员开启技能时”），没有 match 的对象不能作为触发者
// BATTLE_PER：数值“每有…”的数量（vocab.js 的 VALUE_PER），count(ctx, k) → 数量
//
// k 为内核提供的接口（runtimeBattle.js），ctx 为 { ps, owner, rule, subject, target?, source?, skill? }。

export const BATTLE_WHO = {
  self: {
    pick(ctx, k) {
      if (ctx.subject && ctx.subject.side === 'ally') return [ctx.subject];
      return k.ownOps(ctx.ps).filter((u) => k.matches(u, 'self', ctx));
    },
    match(u, ctx, k) {
      if (!k.mine(u, ctx)) return false;
      if (ctx.owner.kind === 'trait') return u.kind === 'op' && k.charOf(u) === ctx.owner.char;
      if (ctx.owner.kind === 'bond') return k.isMember(u, ctx.owner, ctx.ps);
      return u.kind === 'op';
    },
  },
  members: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps).filter((u) => k.isMember(u, ctx.owner, ctx.ps));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && k.isMember(u, ctx.owner, ctx.ps);
    },
  },
  otherMembers: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps).filter((u) => u !== ctx.subject && k.isMember(u, ctx.owner, ctx.ps));
    },
  },
  allies: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps);
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op';
    },
  },
  ground: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps).filter((u) => !k.isRanged(u));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && !k.isRanged(u);
    },
  },
  ranged: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps).filter(k.isRanged);
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && k.isRanged(u);
    },
  },
  elite: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps).filter(k.isElite);
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && k.isElite(u);
    },
  },
  equipped: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps).filter(k.isEquipped);
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && k.isEquipped(u);
    },
  },
  around4: {
    pick(ctx, k) {
      const s = ctx.subject;
      if (!s) return [];
      return k.ownOps(ctx.ps).filter((u) => u !== s && Math.abs(u.tileR - s.tileR) + Math.abs(u.tileC - s.tileC) === 1);
    },
  },
  around8: {
    pick(ctx, k) {
      const s = ctx.subject;
      if (!s) return [];
      return k.ownOps(ctx.ps).filter((u) => u !== s && Math.max(Math.abs(u.tileR - s.tileR), Math.abs(u.tileC - s.tileC)) === 1);
    },
  },
  front: {
    pick(ctx, k) {
      return k.ahead(ctx.subject, 1);
    },
  },
  behind: {
    pick(ctx, k) {
      return k.ahead(ctx.subject, -1);
    },
  },
  target: {
    pick(ctx, k) {
      return ctx.target && k.alive(ctx.target) ? [ctx.target] : [];
    },
    match(u) {
      return u.side === 'enemy';
    },
  },
  source: {
    pick(ctx, k) {
      return ctx.source && k.alive(ctx.source) ? [ctx.source] : [];
    },
  },
  enemies: {
    pick(ctx, k) {
      return k.battle.aliveEnemies();
    },
    match(u) {
      return u.side === 'enemy';
    },
  },
  enemiesInRange: {
    pick(ctx, k) {
      const s = ctx.subject;
      if (!s || !s.rangeKeySet) return [];
      return k.battle.aliveEnemies().filter((e) => s.rangeKeySet.has(Math.round(e.y) * 21 + Math.round(e.x)));
    },
    match(u) {
      return u.side === 'enemy';
    },
  },
  enemiesAround: {
    pick(ctx, k) {
      const at = ctx.target || ctx.subject;
      if (!at) return [];
      return k.battle.enemiesInRadius ? k.battle.enemiesInRadius(at.x, at.y, 1.5) : [];
    },
    match(u) {
      return u.side === 'enemy';
    },
  },
  summons: {
    pick(ctx, k, token) {
      return k.ownTokens(ctx.ps, token);
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'token' && (!ctx.rule.when.token || u.defId === ctx.rule.when.token);
    },
  },
  bench: {
    pick(ctx, k) {
      return k.battle.allyUnits.filter((u) => u.kind === 'op' && u.ownerId === ctx.ps.playerId && !u.alive && !u.removed);
    },
  },
};

export const BATTLE_PER = {
  elite(ctx, k) {
    return k.ownOps(ctx.ps).filter(k.isElite).length;
  },
  members(ctx, k) {
    return k.ownOps(ctx.ps).filter((u) => k.isMember(u, ctx.owner, ctx.ps)).length;
  },
  activeBonds(ctx, k) {
    return Object.keys(ctx.ps.bonds || {}).filter((b) => k.tierOf(ctx.ps, b) > 0).length;
  },
  tiers(ctx, k) {
    const seen = {};
    for (const u of k.ownOps(ctx.ps)) seen[k.defOf(u).tier || 0] = 1;
    return Object.keys(seen).length;
  },
  equipped(ctx, k) {
    return k.ownOps(ctx.ps).filter(k.isEquipped).length;
  },
  alive(ctx, k) {
    return k.ownOps(ctx.ps).length;
  },
};
