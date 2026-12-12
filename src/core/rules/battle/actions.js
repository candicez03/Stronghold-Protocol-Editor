// 战斗解释器的动作（vocab.js 的 ACTIONS 中 side 为 battle、run 含 script 的）。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
// 每项为 (a, ctx, k)。a 为规整后的动作，k 为内核提供的接口（runtimeBattle.js）。
// 这张表的键就是通用解释器能运行的战斗动作：lower.js 据此决定能否交给解释器。

export const BATTLE_ACTIONS = {
  buff(a, ctx, k) {
    const BUFF_MODS = { atkPct: 'atkPct', hpPct: 'hpPct', defPct: 'defPct', atkFlat: 'atkFlat', hpFlat: 'hpFlat', resFlat: 'resFlat', aspd: 'aspd', spRegen: 'spRecoveryFlat', blockCnt: 'blockCnt' };
    const MUL_MODS = { spCostPct: 'spCostMul', respawnPct: 'redeployMul', dmgPct: 'dmgDealtMul', takenPct: 'dmgTakenMul', moveSpeedPct: 'moveMul' };
    // 由事件反复触发的增益逐层叠加，其他的替换
    const STACKING = ['attack', 'hitDealt', 'hitTaken', 'kill', 'ammoUsed', 'every', 'death', 'skillStart'];
    const { rule, subject } = ctx;
    const v = k.value(a.value, ctx);
    const mods = {};
    if (BUFF_MODS[a.stat]) mods[BUFF_MODS[a.stat]] = v;
    else if (MUL_MODS[a.stat]) mods[MUL_MODS[a.stat]] = 1 + v;
    else if (a.stat === 'ignoreDefPct') {
      mods.defIgnorePct = v;
      mods.resIgnorePct = v;
    } else if (a.stat === 'initSp') {
      for (const u of k.actTargets(a, ctx)) if (u.skill && u.skill.gainSp) u.skill.gainSp(v, 'init');
      return;
    } else return;
    const cap = k.value(a.max, ctx);
    // 写了叠加上限的（“每次有干员部署时攻击力+20%（至多+50%）”）也叠加
    const stack = STACKING.indexOf(rule.when.t) >= 0 || cap > 0;
    const maxStacks = cap > 0 && v > 0 ? Math.max(1, Math.floor(cap / v + 1e-9)) : 0;
    const key = 'sp-editor:r:' + rule.id + (a.dur === 'skill' && subject ? ':' + subject.id : '');
    const duration = a.dur === 'sec' ? k.value(a.sec, ctx) : Infinity;
    for (const u of k.actTargets(a, ctx)) {
      k.addMods(u, key, mods, { stack, maxStacks, duration, persist: a.dur === 'battle' });
      if (a.dur === 'skill' && subject) k.untilSkillEnd(subject, u, key);
      if (a.dur === 'death') k.untilDeath(u, key);
    }
  },
  // 只在“即将对敌人造成伤害时”有效：提升至（攻击力倍数，与官方“攻击海怪敌人时攻击力提升至150%”相同）或加算的伤害提升
  hitScale(a, ctx, k) {
    const dmg = ctx.dmg;
    if (!dmg) return;
    const v = k.value(a.value, ctx);
    if (a.mode === 'add') dmg.mul = (Number(dmg.mul) || 1) * (1 + v);
    else if (a.mode === 'atk') { if (v > 0) dmg.amount *= v; } else if (v > 0) dmg.mul = (Number(dmg.mul) || 1) * v;
  },
  status(a, ctx, k) {
    const sec = k.value(a.sec, ctx);
    const v = k.value(a.value, ctx);
    for (const u of k.actTargets(a, ctx)) k.battle.applyStatus(u, a.status, { duration: sec, source: ctx.subject || null, value: v || undefined });
  },
  damage(a, ctx, k) {
    const DMG_TYPE = { phys: 'phys', arts: 'arts', true: 'true' };
    const src = ctx.subject && ctx.subject.side === 'ally' ? ctx.subject : null;
    const v = k.value(a.value, ctx);
    for (const u of k.actTargets(a, ctx)) {
      const amount = a.flat === 'flat' ? v : (src ? src.atk : 0) * v;
      if (!(amount > 0)) continue;
      if (DMG_TYPE[a.dmg]) k.battle.dealDamage({ source: src, target: u, amount, type: DMG_TYPE[a.dmg], attackType: 'ADDITION' });
      else if (k.battle.dealElementDamage) k.battle.dealElementDamage({ source: src, target: u, amount, element: a.dmg });
    }
  },
  heal(a, ctx, k) {
    const v = k.value(a.value, ctx);
    for (const u of k.actTargets(a, ctx)) k.battle.heal({ source: ctx.subject || u, target: u, amount: u.maxHp * v });
  },
  sp(a, ctx, k) {
    const v = k.value(a.value, ctx);
    for (const u of k.actTargets(a, ctx)) if (u.skill && u.skill.gainSp) u.skill.gainSp(v, 'bond');
  },
  ammo(a, ctx, k) {
    // 只在开启技能时有效：本次的弹药量按比例增加（向下取整）
    const skill = ctx.skill;
    if (!skill || skill.kind !== 'ammo' || !(skill.ammoLeft > 0)) return;
    const n = Math.floor(skill.ammoLeft * (1 + k.value(a.value, ctx)) + 1e-9);
    if (n > skill.ammoLeft) skill.addAmmo(n - skill.ammoLeft);
  },
  refill(a, ctx, k) {
    const v = Math.floor(k.value(a.value, ctx));
    for (const u of k.actTargets(a, ctx)) {
      if (v <= 0 || (k.hooks.refill && k.hooks.refill(u, v))) continue;
      if (u.skill && u.skill.active && u.skill.addAmmo) u.skill.addAmmo(v);
    }
  },
  shield(a, ctx, k) {
    const v = Math.floor(k.value(a.value, ctx));
    for (const u of k.actTargets(a, ctx)) k.battle.addBuff(u, { key: 'sp-editor:shield:' + ctx.rule.id, shieldHits: v, refresh: 'replace' });
  },
  revive(a, ctx, k) {
    for (const u of k.actTargets(a, ctx)) if (!u.alive && k.battle.redeploy) k.battle.redeploy(u, { free: true });
  },
  redeploy(a, ctx, k) {
    const v = k.value(a.value, ctx);
    const now = k.battle.time;
    for (const u of k.actTargets(a, ctx)) if (u.respawnAt > now) u.respawnAt = Math.max(now, u.respawnAt - v);
  },
  summon(a, ctx, k) {
    const { ps, rule, subject } = ctx;
    const battle = k.battle;
    const at = subject && a.place === 'around' ? subject : null;
    let left = a.count;
    const R = battle.rect;
    // 最左侧：地图外侧（玩家棋盘最左格再向左、不阻挡敌人路线的格子），不占部署格；敌人无法攻击
    const edge = a.place === 'left';
    const tiles = edge ? k.edgeTiles(battle, ps) : [];
    if (!edge) {
      for (let r = R.r0; r <= R.r1; r++) {
        for (let c = R.c0; c <= R.c1; c++) {
          if (!battle.onOwnBoard(ps, r, c) && !at) continue;
          if (!battle.grid.canStand(r, c, {}) || (battle.isReservedTile && battle.isReservedTile(r, c))) continue;
          const ref = at || { tileR: (R.r0 + R.r1) / 2, tileC: (R.c0 + R.c1) / 2 };
          tiles.push([r, c, (r - ref.tileR) * (r - ref.tileR) + (c - ref.tileC) * (c - ref.tileC)]);
        }
      }
      tiles.sort((x, y) => x[2] - y[2] || x[0] - y[0] || x[1] - y[1]);
    }
    for (const t of tiles) {
      if (left <= 0) break;
      const extra = k.hooks.spawn ? k.hooks.spawn(ps, a, rule) : null;
      const u = battle.spawnToken(ps.playerId, a.token, t[0], t[1], Object.assign({ dir: ps.dir }, t[3] === true ? { untargetable: true } : null, extra && extra.opts));
      if (!u) continue;
      left--;
      if (k.hooks.onSummon) k.hooks.onSummon(ps, a, u, extra, rule);
    }
  },
  wind(a, ctx, k) {
    const battle = k.battle;
    const sec = k.value(a.sec, ctx);
    let n = 0;
    for (const e of battle.enemies) {
      if (!e.alive || e.hidden) continue;
      if (battle.applyStatus(e, 'cold', { duration: sec, source: null })) n++;
    }
    const R = battle.rect;
    battle.fx('coldWind', { x: (R.c0 + R.c1) / 2, y: (R.r0 + R.r1) / 2, playerId: ctx.ps.playerId, n, duration: sec });
  },
  layers(a, ctx, k) {
    // 加给哪些盟约见 BATTLE_LAYER_BONDS；同一个盟约可能出现几次（几名干员都属于它），每次都加。上限按每个盟约分别计算
    const { ps, rule, subject } = ctx;
    const pick = k.H.layerBonds[a.which];
    const used = k.state.used;
    for (const bond of pick ? pick(a, ctx, k) : []) {
      if (!bond || k.tierOf(ps, bond) <= 0) continue;
      let v = Math.floor(k.value(a.value, ctx));
      if (a.cap > 0) {
        const key = rule.id + ':' + ps.playerId + ':layers:' + bond;
        v = Math.min(v, a.cap - (used[key] || 0));
        if (v <= 0) continue;
        used[key] = (used[key] || 0) + v;
      }
      if (a.temp === 'yes') k.battle.addTempLayers(ps.playerId, bond, v);
      else k.battle.addLayers(ps.playerId, bond, v, 'plugin', { source: subject || null });
    }
  },
  dp(a, ctx, k) {
    k.battle.addDp(ctx.ps.playerId, Math.floor(k.value(a.value, ctx)));
  },
};

/**
 * 战斗中加层数加给哪些盟约（vocab.js 的 LAYER_BONDS 中能用在战斗里的）：(a, ctx, k) → 盟约 id 列表（只加已激活的，由 layers 判断）。
 */
export const BATTLE_LAYER_BONDS = {
  this(a, ctx) {
    return ctx.owner.kind === 'bond' ? [ctx.owner.bond] : [];
  },
  pick(a, ctx, k) {
    return (a.bond || []).map((b) => k.bondOf(b, ctx));
  },
  ownActive(a, ctx, k) {
    return ctx.subject ? k.bondsOf(ctx.subject) : [];
  },
  top(a, ctx, k) {
    let best = null;
    for (const b of k.activeBonds(ctx.ps)) if (!best || k.layersOf(ctx.ps, b) > k.layersOf(ctx.ps, best)) best = b;
    return best ? [best] : [];
  },
  random(a, ctx, k) {
    const act = k.activeBonds(ctx.ps);
    return act.length ? [act[Math.floor(k.battle.rng() * act.length) % act.length]] : [];
  },
  allActive(a, ctx, k) {
    return k.activeBonds(ctx.ps);
  },
  neighbors(a, ctx, k) {
    const s = ctx.subject;
    if (!s) return [];
    const other = k.ahead(s, a.dir === 'behind' ? -1 : 1);
    let out = k.bondsOf(s);
    for (const u of other) out = out.concat(k.bondsOf(u));
    return out;
  },
  units(a, ctx, k) {
    let out = [];
    for (const u of k.targetsOf(a, ctx)) out = out.concat(k.bondsOf(u));
    return out;
  },
  core(a, ctx, k) {
    return k.activeBonds(ctx.ps).filter(k.isCore);
  },
  extra(a, ctx, k) {
    return k.activeBonds(ctx.ps).filter((b) => !k.isCore(b));
  },
};
