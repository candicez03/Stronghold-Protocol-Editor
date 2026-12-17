// 战斗解释器的对象和数量。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
//
// BATTLE_WHO：对象（vocab.js 的 WHO）。
//   pick(ctx, k, token) → 动作作用的单位；相对位置的对象以触发者为准，没有触发者时以规则主人的各单位为准（k.relative）
//   match(u, ctx, k) → 我方单位 u 能否作为触发者（“本盟约干员开启技能时”）
//   anchor(e, ctx, k) → 单位 e 作为触发者时，与之相关的本方单位（“本干员攻击范围内的敌人”中的本干员），
//                       作为动作中的“触发者”，e 作为目标；返回 null 表示不触发（e 不是这个对象能选的一方时也返回 null）。
//                       没有 anchor 时用 match 判断：敌人 e 的触发者为引起事件的我方单位
//   没有 match 和 anchor 的对象不能作为触发者（vocab.js 的 WHO.subject 与此一致，由测试检查）
//   start(ps, k) → 战斗开始时对每名玩家调用一次（规则用到这个对象时），记下开战时的情况（k.state.who）
// BATTLE_PER：数值“每有…”的数量（vocab.js 的 VALUE_PER），count(ctx, k) → 数量
//
// k 为内核提供的接口（runtimeBattle.js），ctx 为 { ps, owner, rule, subject, target?, source?, skill? }。

export const BATTLE_WHO = {
  self: {
    pick(ctx, k) {
      // 触发者就是主人时只作用于它（盟约里是触发效果的那名干员）；否则为主人在场的各单位
      if (ctx.subject && k.matches(ctx.subject, 'self', ctx)) return [ctx.subject];
      return k.anchors(ctx);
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
  nonElite: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps).filter((u) => !k.isElite(u));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && !k.isElite(u);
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
  selfFront: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => [s].concat(k.ahead(s, 1)));
    },
  },
  selfBehind: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => [s].concat(k.ahead(s, -1)));
    },
  },
  selfAround4: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => [s].concat(k.ownOps(ctx.ps).filter((u) => u !== s && k.tileDist(u, s, 4) === 1)));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && k.anchors(ctx).some((o) => o === u || k.tileDist(o, u, 4) === 1);
    },
  },
  selfAround8: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => [s].concat(k.ownOps(ctx.ps).filter((u) => u !== s && k.tileDist(u, s, 8) === 1)));
    },
  },
  around4: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.ownOps(ctx.ps).filter((u) => u !== s && k.tileDist(u, s, 4) === 1));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && k.anchors(ctx).some((o) => o !== u && k.tileDist(o, u, 4) === 1);
    },
  },
  around8: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.ownOps(ctx.ps).filter((u) => u !== s && k.tileDist(u, s, 8) === 1));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && k.anchors(ctx).some((o) => o !== u && k.tileDist(o, u, 8) === 1);
    },
  },
  front: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.ahead(s, 1));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && k.anchors(ctx).some((o) => k.ahead(o, 1)[0] === u);
    },
  },
  behind: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.ahead(s, -1));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && k.anchors(ctx).some((o) => k.ahead(o, -1)[0] === u);
    },
  },
  // 攻击范围包括自身所在的格子，这里不算自身
  alliesInRange: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.ownOps(ctx.ps).filter((u) => u !== s && k.inRange(s, u)));
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && u.kind === 'op' && k.anchors(ctx).some((o) => o !== u && k.inRange(o, u));
    },
  },
  // 开战时本方棋盘最靠右的一列（镜像的一方 ps.mirror 为最靠左），按所有单位（包括召唤物）的位置找，只记其中的干员
  rightCol: {
    start(ps, k) {
      const units = k.battle.allyUnits.filter((u) => u.ownerId === ps.playerId && k.alive(u));
      const col = (u) => (ps.mirror ? -u.tileC : u.tileC);
      let front = -Infinity;
      for (const u of units) front = Math.max(front, col(u));
      k.state.who['rightCol:' + ps.playerId] = units.filter((u) => u.kind === 'op' && col(u) === front);
    },
    pick(ctx, k) {
      return (k.state.who['rightCol:' + ctx.ps.playerId] || []).filter(k.alive);
    },
    match(u, ctx, k) {
      return k.mine(u, ctx) && (k.state.who['rightCol:' + ctx.ps.playerId] || []).indexOf(u) >= 0;
    },
  },
  // 场上有同名干员的干员：同一名干员的普通和精锐状态算同名
  sameName: {
    pick(ctx, k) {
      const ops = k.ownOps(ctx.ps);
      const n = {};
      for (const u of ops) n[k.charOf(u)] = (n[k.charOf(u)] || 0) + 1;
      return ops.filter((u) => k.charOf(u) && n[k.charOf(u)] >= 2);
    },
  },
  // 触发者周围4格中随机1名技能不是被动的干员
  around4One: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => {
        const list = k.ownOps(ctx.ps).filter((u) => u !== s && k.tileDist(u, s, 4) === 1 && u.skill && !u.skill.noSkill && u.skill.kind !== 'passive');
        if (!list.length) return [];
        return [k.battle.rng.pick ? k.battle.rng.pick(list) : list[Math.floor(k.battle.rng() * list.length)]];
      });
    },
  },
  sameBond: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.ownOps(ctx.ps).filter((u) => u !== s && k.bondsOf(u).some((b) => k.bondsOf(s).indexOf(b) >= 0)));
    },
  },
  units: {
    pick(ctx, k) {
      return k.ownOps(ctx.ps).concat(k.ownTokens(ctx.ps));
    },
  },
  rowEnd: {
    // 同一行最靠右的一名干员：镜像的一方（ps.mirror）棋盘左右相反，取最左边
    pick(ctx, k) {
      const dir = ctx.ps.mirror ? -1 : 1;
      return k.relative(ctx, (s) => {
        let best = null;
        for (const u of k.ownOps(ctx.ps)) if (u.tileR === s.tileR && (!best || (u.tileC - best.tileC) * dir > 0)) best = u;
        return best ? [best] : [];
      });
    },
  },
  target: {
    pick(ctx, k) {
      return ctx.target && k.alive(ctx.target) ? [ctx.target] : [];
    },
  },
  targets: {
    pick(ctx, k) {
      return (ctx.targets || []).filter((e) => e && e.side === 'enemy' && k.alive(e));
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
      return k.relative(ctx, (s) => k.battle.aliveEnemies().filter((e) => k.inRange(s, e)));
    },
    anchor(e, ctx, k) {
      return e.side === 'enemy' ? k.anchors(ctx).find((o) => k.inRange(o, e)) || null : null;
    },
  },
  enemiesAround: {
    pick(ctx, k) {
      const at = ctx.target || ctx.subject;
      if (!at) return [];
      return k.battle.enemiesInRadius ? k.battle.enemiesInRadius(at.x, at.y, 1.5) : [];
    },
    anchor(e, ctx, k) {
      return e.side === 'enemy' ? k.anchors(ctx).find((o) => k.tileDist(o, e, 8) <= 1) || null : null;
    },
  },
  // 上下左右两格以内（共12格）
  enemiesAround12: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.battle.aliveEnemies().filter((e) => k.tileDist(s, e, 4) <= 2));
    },
    anchor(e, ctx, k) {
      return e.side === 'enemy' ? k.anchors(ctx).find((o) => k.tileDist(o, e, 4) <= 2) || null : null;
    },
  },
  // 敌人和我方干员（“范围内有敌人或干员进入沉睡时”）：我方的只算干员，不算召唤物
  unitsInRange: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.battle.aliveEnemies().filter((e) => k.inRange(s, e)).concat(k.ownOps(ctx.ps).filter((u) => k.inRange(s, u))));
    },
    anchor(u, ctx, k) {
      if (u.side !== 'enemy' && u.kind !== 'op') return null;
      return k.anchors(ctx).find((o) => k.inRange(o, u)) || null;
    },
  },
  unitsAround8: {
    pick(ctx, k) {
      return k.relative(ctx, (s) => k.battle.aliveEnemies().filter((e) => k.tileDist(s, e, 8) <= 1).concat(k.ownOps(ctx.ps).filter((u) => u !== s && k.tileDist(s, u, 8) === 1)));
    },
    anchor(u, ctx, k) {
      if (u.side !== 'enemy' && u.kind !== 'op') return null;
      return k.anchors(ctx).find((o) => o !== u && k.tileDist(o, u, 8) <= 1) || null;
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
  // 选了盟约时只数这个盟约的干员，不选时为本盟约
  members(ctx, k, per) {
    if (!per || !per.bond) return k.ownOps(ctx.ps).filter((u) => k.isMember(u, ctx.owner, ctx.ps)).length;
    const bond = per.bond === 'top' ? k.H.layerBonds.top(null, ctx, k)[0] : k.bondOf(per.bond, ctx);
    return bond ? k.ownOps(ctx.ps).filter((u) => k.bondsOf(u).indexOf(bond) >= 0).length : 0;
  },
  activeBonds(ctx, k) {
    return Object.keys(ctx.ps.bonds || {}).filter((b) => k.tierOf(ctx.ps, b) > 0).length;
  },
  tiers(ctx, k, per) {
    const bond = per && per.bond ? (per.bond === 'top' ? k.H.layerBonds.top(null, ctx, k)[0] : k.bondOf(per.bond, ctx)) : null;
    if (per && per.bond && !bond) return 0;
    const seen = {};
    for (const u of k.ownOps(ctx.ps)) if (!bond || k.bondsOf(u).indexOf(bond) >= 0) seen[k.defOf(u).tier || 0] = 1;
    return Object.keys(seen).length;
  },
  equipped(ctx, k) {
    return k.ownOps(ctx.ps).filter(k.isEquipped).length;
  },
  // 对象自己携带的装备；进阶装备与原版相同，按编号的 _b 结尾判断
  items(ctx, k, per, u) {
    return u && Array.isArray(u.items) ? u.items.length : 0;
  },
  advItems(ctx, k, per, u) {
    return u && Array.isArray(u.items) ? u.items.filter((id) => /_b$/.test(String(id))).length : 0;
  },
  alive(ctx, k) {
    return k.ownOps(ctx.ps).length;
  },
  bench(ctx, k) {
    return k.targets('bench', ctx).length;
  },
  // 触发者的等阶（“被击倒时提供等同于该干员等阶的层数”）
  subjectTier(ctx, k) {
    const s = ctx.subject;
    return s && s.kind === 'op' ? Number(k.defOf(s).tier) || 0 : 0;
  },
  // 触发者所在的这一行（包括自己）
  row(ctx, k) {
    const s = ctx.subject;
    if (!s || s.side !== 'ally') return 0;
    return k.ownOps(ctx.ps).filter((u) => u.tileR === s.tileR).length;
  },
};
