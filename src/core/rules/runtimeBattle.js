// 战斗中的通用解释器：无法通过原版 DSL 实现、也不属于编辑器已测试的几段固定逻辑（script.js）的积木，在此按规则执行。
//
// installRules 本身是生成的沙箱脚本的一部分：script.js 用 installRules.toString() 原样放入 sim/index.js，
// 因此该函数只能使用参数和函数内部定义的内容，不能引用模块中的其他名字；同时需要遵守原版沙箱的检查
// （不使用 Math.random、Date、globalThis、eval，随机数使用 battle.rng）。测试中直接调用该函数。
//
// RULES.generic：[{ id, owner, when, if, act, limit, tier }]（lower.js 的 battle 部分）
//   owner：{ kind: 'bond', bond, tier, core } | { kind: 'trait', char } | { kind: 'band', band }
// 原版每个插件每场战斗有 8000 次执行预算：只为用到的触发注册钩子，每种钩子一个。

/**
 * @param {any} battle 原版的 Battle
 * @param {{ generic: any[] }} RULES
 * @param {{ spawn?: (ps: any, act: any, rule: any) => ({ opts?: any } | null), onSummon?: (ps: any, act: any, unit: any, extra: any, rule: any) => void,
 *   refill?: (unit: any, n: number) => boolean }} [hooks]
 *   spawn：放置召唤物前交给引擎的内容（kit：技能、攻击倍率）；onSummon：放到场上后（接入技能的开启条件、随层数成长）；
 *   refill：为召唤物补充弹药时先交给 script.js（召唤物的弹药条），返回 true 时不再按干员的方式补充
 */
export function installRules(battle, RULES, hooks) {
  const rules = (RULES && RULES.generic) || [];
  if (!rules.length) return;
  const h = hooks || {};
  const BUFF_MODS = {
    atkPct: 'atkPct', hpPct: 'hpPct', defPct: 'defPct', atkFlat: 'atkFlat', hpFlat: 'hpFlat', resFlat: 'resFlat', aspd: 'aspd',
    spRegen: 'spRecoveryFlat', blockCnt: 'blockCnt',
  };
  const MUL_MODS = { spCostPct: 'spCostMul', respawnPct: 'redeployMul', dmgPct: 'dmgDealtMul', takenPct: 'dmgTakenMul', moveSpeedPct: 'moveMul' };
  const DMG_TYPE = { phys: 'phys', arts: 'arts', true: 'true' };
  const used = {};
  const counts = {};
  const cooldown = {};
  const firsts = {};
  const hpFired = {};
  const tokenLinks = [];
  const skillBuffs = [];

  function tierOf(ps, bond) {
    const b = ps && ps.bonds && ps.bonds[bond];
    return b && b.active ? Math.max(1, Math.floor(Number(b.tier) || 1)) : 0;
  }
  function layersOf(ps, bond) {
    if (!ps || !bond) return 0;
    const b = ps.bonds && ps.bonds[bond];
    const raw = typeof battle.effectiveBondLayers === 'function' ? battle.effectiveBondLayers(ps.playerId, bond) : b && b.layers;
    return Math.max(0, Number(raw) || 0);
  }
  function playerOf(id) {
    for (const ps of battle.players) if (ps.playerId === id) return ps;
    return null;
  }
  function defOf(u) {
    return (u && u.def) || {};
  }
  function bondsOf(u) {
    const d = defOf(u);
    return Array.isArray(d.bonds) ? d.bonds : d.raw && Array.isArray(d.raw.bonds) ? d.raw.bonds : [];
  }
  function charOf(u) {
    const d = defOf(u);
    return d.charId || (d.raw && d.raw.charId) || null;
  }
  function isMember(u, owner, ps) {
    if (!u || u.kind !== 'op' || owner.kind !== 'bond') return false;
    const list = bondsOf(u);
    if (list.indexOf(owner.bond) >= 0) return true;
    return !!owner.core && list.indexOf('maniShip') >= 0 && tierOf(ps, 'maniShip') > 0;
  }
  function isElite(u) {
    const d = defOf(u);
    return !!(u && (u.golden || d.golden || d.isGolden || (d.raw && d.raw.isGolden)));
  }
  function isRanged(u) {
    const d = defOf(u);
    const pos = d.position || (d.raw && d.raw.position) || '';
    return pos === 'RANGED' || pos === 'ALL';
  }
  function alive(u) {
    return !!u && u.alive && !u.removed && !u.hidden && (u.kind === 'enemy' || u.deployed !== false);
  }
  function ownOps(ps) {
    return battle.allyUnits.filter((u) => u.kind === 'op' && u.ownerId === ps.playerId && alive(u));
  }
  function ownTokens(ps, token) {
    return battle.allyUnits.filter((u) => u.kind === 'token' && u.ownerId === ps.playerId && alive(u) && (!token || u.defId === token));
  }
  function hasStatus(u, st) {
    if (!u) return false;
    if (Array.isArray(u.buffs) && u.buffs.some((b) => b && b.key === st)) return true;
    return !!(u.s && u.s.flags && u.s.flags[st]);
  }
  /** 判断一个单位是否符合“对象”（触发者、条件中的对象）。 */
  function matches(u, who, ctx) {
    const { ps, owner, rule } = ctx;
    if (!u) return false;
    if (who === 'enemies' || who === 'enemiesInRange' || who === 'enemiesAround' || who === 'target') return u.side === 'enemy';
    if (u.side !== 'ally' || u.ownerId !== ps.playerId) return false;
    switch (who) {
      case 'self':
        if (owner.kind === 'trait') return u.kind === 'op' && charOf(u) === owner.char;
        if (owner.kind === 'bond') return isMember(u, owner, ps);
        return u.kind === 'op';
      case 'members': return isMember(u, owner, ps);
      case 'allies': return u.kind === 'op';
      case 'ground': return u.kind === 'op' && !isRanged(u);
      case 'ranged': return u.kind === 'op' && isRanged(u);
      case 'elite': return u.kind === 'op' && isElite(u);
      case 'equipped': return u.kind === 'op' && Array.isArray(u.items) && u.items.length > 0;
      case 'summons': return u.kind === 'token' && (!rule.when.token || u.defId === rule.when.token);
      default: return false;
    }
  }
  function cheb(a, b) {
    return Math.max(Math.abs(a.tileR - b.tileR), Math.abs(a.tileC - b.tileC));
  }
  /** 动作的作用对象。 */
  function targets(who, ctx, token) {
    const { ps, owner, subject } = ctx;
    const ops = () => ownOps(ps);
    switch (who) {
      case 'self':
        if (subject && subject.side === 'ally') return [subject];
        return ops().filter((u) => matches(u, 'self', ctx));
      case 'members': return ops().filter((u) => isMember(u, owner, ps));
      case 'otherMembers': return ops().filter((u) => u !== subject && isMember(u, owner, ps));
      case 'allies': return ops();
      case 'ground': return ops().filter((u) => !isRanged(u));
      case 'ranged': return ops().filter(isRanged);
      case 'elite': return ops().filter(isElite);
      case 'equipped': return ops().filter((u) => Array.isArray(u.items) && u.items.length > 0);
      case 'around4':
      case 'around8': {
        if (!subject) return [];
        return ops().filter((u) => u !== subject && (who === 'around8' ? cheb(u, subject) === 1 : Math.abs(u.tileR - subject.tileR) + Math.abs(u.tileC - subject.tileC) === 1));
      }
      case 'front':
      case 'behind': {
        if (!subject) return [];
        const f = subject.fwd || { x: 1, y: 0 };
        const k = who === 'front' ? 1 : -1;
        const r = subject.tileR + Math.round(f.y) * k;
        const c = subject.tileC + Math.round(f.x) * k;
        const u = battle.unitAt ? battle.unitAt(r, c) : null;
        return u && u.side === 'ally' && alive(u) ? [u] : [];
      }
      case 'target': return ctx.target && alive(ctx.target) ? [ctx.target] : [];
      case 'source': return ctx.source && alive(ctx.source) ? [ctx.source] : [];
      case 'enemies': return battle.aliveEnemies();
      case 'enemiesInRange': {
        if (!subject || !subject.rangeKeySet) return [];
        return battle.aliveEnemies().filter((e) => subject.rangeKeySet.has(Math.round(e.y) * 21 + Math.round(e.x)));
      }
      case 'enemiesAround': {
        const at = ctx.target || subject;
        if (!at) return [];
        return battle.enemiesInRadius ? battle.enemiesInRadius(at.x, at.y, 1.5) : [];
      }
      case 'summons': return ownTokens(ps, token);
      case 'bench': return battle.allyUnits.filter((u) => u.kind === 'op' && u.ownerId === ps.playerId && !u.alive && !u.removed);
      default: return [];
    }
  }
  function perCount(what, ctx) {
    const { ps, owner } = ctx;
    const ops = ownOps(ps);
    switch (what) {
      case 'elite': return ops.filter(isElite).length;
      case 'members': return ops.filter((u) => isMember(u, owner, ps)).length;
      case 'activeBonds': return Object.keys(ps.bonds || {}).filter((b) => tierOf(ps, b) > 0).length;
      case 'tiers': {
        const seen = {};
        for (const u of ops) seen[defOf(u).tier || 0] = 1;
        return Object.keys(seen).length;
      }
      case 'equipped': return ops.filter((u) => Array.isArray(u.items) && u.items.length > 0).length;
      case 'alive': return ops.length;
      default: return 0;
    }
  }
  /** 数值表达式的值。 */
  function value(v, ctx, unit) {
    if (typeof v === 'number') return v;
    if (!v) return 0;
    const elite = unit ? isElite(unit) : ctx.subject ? isElite(ctx.subject) : false;
    let n = elite && v.elite != null ? v.elite : Number(v.n) || 0;
    if (v.layer) {
      // 多个盟约时只计已激活的盟约，层数合计（与官方“【A】【B】每叠加3层”相同）
      const list = Array.isArray(v.layer.bond) ? v.layer.bond : [v.layer.bond];
      let sum = 0;
      for (const b0 of list) {
        const bond = b0 === 'this' ? (ctx.owner.kind === 'bond' ? ctx.owner.bond : null) : b0;
        if (list.length > 1 && tierOf(ctx.ps, bond) <= 0) continue;
        sum += layersOf(ctx.ps, bond);
      }
      n += v.layer.add * Math.floor(sum / (v.layer.every || 1));
    }
    if (v.per) {
      const every = elite && v.per.eliteEvery ? v.per.eliteEvery : v.per.every || 1;
      const add = elite && v.per.eliteAdd != null ? v.per.eliteAdd : v.per.add;
      n += add * Math.floor(perCount(v.per.what, ctx) / every);
    }
    if (v.max) n = Math.min(n, v.max);
    return n;
  }
  function condOk(c, ctx) {
    const { ps, owner } = ctx;
    const bondOf = (b) => (b === 'this' ? (owner.kind === 'bond' ? owner.bond : null) : b);
    switch (c.t) {
      case 'tier': return owner.kind === 'bond' && tierOf(ps, owner.bond) >= c.n;
      case 'layers': return layersOf(ps, bondOf(c.bond)) >= c.n;
      case 'active': return tierOf(ps, bondOf(c.bond)) > 0;
      case 'activeBonds': return perCount('activeBonds', ctx) >= c.n;
      case 'chance': return battle.rng() < c.p;
      case 'hpBelow': return targets(c.who, ctx).some((u) => u.maxHp > 0 && u.hp / u.maxHp < c.p);
      case 'has': return targets(c.who, ctx).some((u) => hasStatus(u, c.status));
      case 'isElite': return targets(c.who, ctx).some(isElite);
      case 'equipped': return targets(c.who, ctx).some((u) => Array.isArray(u.items) && u.items.length > 0);
      case 'blocking': return targets(c.who, ctx).some((u) => Array.isArray(u.blocking) && u.blocking.length > 0);
      case 'onBoard': return targets(c.who, ctx).length >= c.n;
      case 'onlyOne': return targets(c.who, ctx).length === 1;
      case 'first': {
        const k = ctx.rule.id + ':' + ps.playerId + (ctx.subject ? ':' + ctx.subject.id : '');
        if (firsts[k]) return false;
        firsts[k] = true;
        return true;
      }
      default: return true;
    }
  }
  function addMods(u, key, mods, opts) {
    const b = u.findBuff ? u.findBuff(key) : null;
    if (b && opts.stack) {
      if (!opts.maxStacks || b.stacks < opts.maxStacks) {
        b.stacks++;
        if (u.markDirty) u.markDirty();
      }
      return;
    }
    battle.addBuff(u, { key, mods, duration: opts.duration, persist: !!opts.persist, refresh: opts.stack ? 'stack' : 'replace', maxStacks: opts.maxStacks || 100000 });
  }
  function act(a, ctx) {
    const { ps, rule, subject } = ctx;
    const list = () => targets(a.who, ctx, a.token);
    switch (a.t) {
      case 'buff': {
        const v = value(a.value, ctx);
        const mods = {};
        if (BUFF_MODS[a.stat]) mods[BUFF_MODS[a.stat]] = v;
        else if (MUL_MODS[a.stat]) mods[MUL_MODS[a.stat]] = 1 + v;
        else if (a.stat === 'ignoreDefPct') {
          mods.defIgnorePct = v;
          mods.resIgnorePct = v;
        } else if (a.stat === 'initSp') {
          for (const u of list()) if (u.skill && u.skill.gainSp) u.skill.gainSp(v, 'init');
          return;
        } else return;
        const stack = ['attack', 'hitDealt', 'hitTaken', 'kill', 'ammoUsed', 'every', 'death', 'skillStart'].indexOf(rule.when.t) >= 0;
        const cap = typeof a.max === 'object' ? Number(a.max.n) || 0 : Number(a.max) || 0;
        const maxStacks = cap > 0 && v > 0 ? Math.max(1, Math.floor(cap / v + 1e-9)) : 0;
        const key = 'sp-editor:r:' + rule.id + (a.dur === 'skill' && subject ? ':' + subject.id : '');
        const duration = a.dur === 'sec' ? a.sec : Infinity;
        for (const u of list()) {
          addMods(u, key, mods, { stack, maxStacks, duration, persist: a.dur === 'battle' });
          if (a.dur === 'skill' && subject) skillBuffs.push({ owner: subject, unit: u, key });
          if (a.dur === 'death') skillBuffs.push({ owner: u, unit: u, key, death: true });
        }
        return;
      }
      case 'status': {
        const sec = value(a.sec, ctx);
        const v = value(a.value, ctx);
        for (const u of list()) battle.applyStatus(u, a.status, { duration: sec, source: subject || null, value: v || undefined });
        return;
      }
      case 'damage': {
        const src = subject && subject.side === 'ally' ? subject : null;
        const v = value(a.value, ctx);
        for (const u of list()) {
          const amount = a.flat === 'flat' ? v : (src ? src.atk : 0) * v;
          if (!(amount > 0)) continue;
          if (DMG_TYPE[a.dmg]) battle.dealDamage({ source: src, target: u, amount, type: DMG_TYPE[a.dmg], attackType: 'ADDITION' });
          else if (battle.dealElementDamage) battle.dealElementDamage({ source: src, target: u, amount, element: a.dmg });
        }
        return;
      }
      case 'heal': {
        const v = value(a.value, ctx);
        for (const u of list()) battle.heal({ source: subject || u, target: u, amount: u.maxHp * v });
        return;
      }
      case 'sp': {
        const v = value(a.value, ctx);
        for (const u of list()) if (u.skill && u.skill.gainSp) u.skill.gainSp(v, 'bond');
        return;
      }
      case 'ammo': {
        // 只在开启技能时有效：本次的弹药量按比例增加（向下取整）
        const skill = ctx.skill;
        if (!skill || skill.kind !== 'ammo' || !(skill.ammoLeft > 0)) return;
        const n = Math.floor(skill.ammoLeft * (1 + value(a.value, ctx)) + 1e-9);
        if (n > skill.ammoLeft) skill.addAmmo(n - skill.ammoLeft);
        return;
      }
      case 'refill': {
        const v = Math.floor(value(a.value, ctx));
        for (const u of list()) {
          if (v <= 0 || (h.refill && h.refill(u, v))) continue;
          if (u.skill && u.skill.active && u.skill.addAmmo) u.skill.addAmmo(v);
        }
        return;
      }
      case 'shield': {
        const v = Math.floor(value(a.value, ctx));
        for (const u of list()) battle.addBuff(u, { key: 'sp-editor:shield:' + rule.id, shieldHits: v, refresh: 'replace' });
        return;
      }
      case 'revive':
        for (const u of list()) if (!u.alive && battle.redeploy) battle.redeploy(u, { free: true });
        return;
      case 'redeploy': {
        const v = value(a.value, ctx);
        for (const u of list()) if (u.respawnAt > battle.time) u.respawnAt = Math.max(battle.time, u.respawnAt - v);
        return;
      }
      case 'summon': {
        const at = subject && a.place === 'around' ? subject : null;
        let left = a.count;
        const R = battle.rect;
        // 最左侧：地图外侧（玩家棋盘最左格再向左、不阻挡敌人路线的格子），不占部署格；敌人无法攻击
        const edge = a.place === 'left';
        const tiles = edge ? edgeTiles(battle, ps) : [];
        if (!edge) for (let r = R.r0; r <= R.r1; r++) {
          for (let c = R.c0; c <= R.c1; c++) {
            if (!battle.onOwnBoard(ps, r, c) && !at) continue;
            if (!battle.grid.canStand(r, c, {}) || (battle.isReservedTile && battle.isReservedTile(r, c))) continue;
            const ref = at || { tileR: (R.r0 + R.r1) / 2, tileC: (R.c0 + R.c1) / 2 };
            tiles.push([r, c, (r - ref.tileR) * (r - ref.tileR) + (c - ref.tileC) * (c - ref.tileC)]);
          }
        }
        if (!edge) tiles.sort((x, y) => x[2] - y[2] || x[0] - y[0] || x[1] - y[1]);
        for (const t of tiles) {
          if (left <= 0) break;
          const extra = h.spawn ? h.spawn(ps, a, rule) : null;
          const u = battle.spawnToken(ps.playerId, a.token, t[0], t[1], Object.assign({ dir: ps.dir }, t[3] === true ? { untargetable: true } : null, extra && extra.opts));
          if (!u) continue;
          left--;
          tokenLinks.push(u);
          if (h.onSummon) h.onSummon(ps, a, u, extra, rule);
        }
        return;
      }
      case 'wind': {
        let n = 0;
        for (const e of battle.enemies) {
          if (!e.alive || e.hidden) continue;
          if (battle.applyStatus(e, 'cold', { duration: a.sec, source: null })) n++;
        }
        const R = battle.rect;
        battle.fx('coldWind', { x: (R.c0 + R.c1) / 2, y: (R.r0 + R.r1) / 2, playerId: ps.playerId, n, duration: a.sec });
        return;
      }
      case 'battleLayers': {
        // 多个盟约各加一份；上限按每个盟约分别计算
        // 'ownActive'：触发者自身已激活的盟约
        const list = [];
        for (const b0 of Array.isArray(a.bond) ? a.bond : [a.bond]) {
          if (b0 === 'ownActive') { for (const x of bondsOf(subject)) if (list.indexOf(x) < 0) list.push(x); }
          else if (list.indexOf(b0) < 0) list.push(b0);
        }
        for (const b0 of list) {
          const bond = b0 === 'this' ? (ctx.owner.kind === 'bond' ? ctx.owner.bond : null) : b0;
          if (!bond || tierOf(ps, bond) <= 0) continue;
          let v = Math.floor(value(a.value, ctx));
          if (a.cap > 0) {
            const k = rule.id + ':' + ps.playerId + ':layers:' + bond;
            v = Math.min(v, a.cap - (used[k] || 0));
            if (v <= 0) continue;
            used[k] = (used[k] || 0) + v;
          }
          if (a.temp === 'yes') battle.addTempLayers(ps.playerId, bond, v);
          else battle.addLayers(ps.playerId, bond, v, 'plugin', { source: subject || null });
        }
        return;
      }
      case 'dp':
        battle.addDp(ps.playerId, Math.floor(value(a.value, ctx)));
        return;
      default:
    }
  }
  /** 判断一条规则是否对该玩家生效（盟约档位、策略）。 */
  function ownerOn(rule, ps) {
    const o = rule.owner;
    if (o.kind === 'bond') return tierOf(ps, o.bond) >= (o.tier || 1);
    if (o.kind === 'band') return ps.bandId === o.band;
    return true;
  }
  function run(rule, ctx) {
    if (!ownerOn(rule, ctx.ps)) return;
    const L = rule.limit;
    const key = rule.id + ':' + ctx.ps.playerId;
    if (L) {
      if (L.perBattle && (counts[key] || 0) >= L.perBattle) return;
      if (L.cooldown && cooldown[key] != null && battle.time - cooldown[key] < L.cooldown) return;
    }
    for (const c of rule.if) if (!condOk(c, ctx)) return;
    if (L) {
      counts[key] = (counts[key] || 0) + 1;
      if (L.cooldown) cooldown[key] = battle.time;
    }
    act(rule.act, ctx);
  }
  /** 有触发者的事件：对每名玩家、每条规则检查触发者是否符合。 */
  function fire(list, subject, extra) {
    if (!subject) return;
    const ps = playerOf(subject.side === 'ally' ? subject.ownerId : extra && extra.ownerId);
    for (const rule of list) {
      if (subject.side === 'ally') {
        if (!ps) return;
        const ctx = { ps, owner: rule.owner, rule, subject, ...extra };
        if (matches(subject, rule.when.who || 'members', ctx)) run(rule, ctx);
      } else {
        // 触发者为敌人（陷入状态、元素爆发）：对每名玩家都检查一遍
        for (const p of battle.players) {
          const ctx = { ps: p, owner: rule.owner, rule, subject: (extra && extra.ally) || null, target: subject, ...extra };
          run(rule, ctx);
        }
      }
    }
  }
  const by = {};
  for (const r of rules) (by[r.when.t] || (by[r.when.t] = [])).push(r);

  battle.on('battleStart', () => {
    for (const ps of battle.players) {
      for (const rule of [...(by.battleStart || []), ...(by.always || [])]) run(rule, { ps, owner: rule.owner, rule, subject: null });
      for (const rule of by.every || []) {
        const ctx = { ps, owner: rule.owner, rule, subject: null };
        battle.every(rule.when.sec, () => {
          if (!battle.finished) run(rule, ctx);
        });
      }
    }
  }, { once: true });
  if (by.always || by.deploy) {
    battle.on('deploy', ({ unit, initial }) => {
      if (!unit || unit.side !== 'ally') return;
      // 常驻：之后上场的单位（再部署、召唤物）也要获得
      if (!initial && by.always) {
        const ps = playerOf(unit.ownerId);
        if (ps) for (const rule of by.always) if (rule.act.who && matches(unit, rule.act.who, { ps, owner: rule.owner, rule })) run(rule, { ps, owner: rule.owner, rule, subject: unit });
      }
      if (by.deploy) fire(by.deploy, unit, {});
    });
  }
  if (by.attack) battle.on('attack', ({ attacker, targets: t }) => fire(by.attack, attacker, { target: t && t[0] }));
  if (by.hitDealt || by.hitTaken) {
    battle.on('damaged', ({ source, target, amount }) => {
      if (!(amount > 0)) return;
      if (by.hitDealt && source && source.side === 'ally') fire(by.hitDealt, source, { target });
      if (by.hitTaken && target && target.side === 'ally') fire(by.hitTaken, target, { source });
    });
  }
  if (by.kill) battle.on('kill', ({ killer, victim }) => fire(by.kill, killer && killer.side === 'ally' ? killer : null, { target: victim }));
  if (by.death || skillBuffs) {
    battle.on('death', ({ unit, killer }) => {
      for (let i = skillBuffs.length - 1; i >= 0; i--) {
        const s = skillBuffs[i];
        if (s.death && s.owner === unit) {
          battle.removeBuff(s.unit, s.key);
          skillBuffs.splice(i, 1);
        }
      }
      if (by.death && unit && unit.side === 'ally') fire(by.death, unit, { source: killer });
    });
  }
  if (by.skillStart) battle.on('skillStart', ({ unit, skill }) => fire(by.skillStart, unit, { skill }), { priority: -20 });
  battle.on('skillEnd', ({ unit, skill }) => {
    // “直到该干员的技能结束”的增益一并移除
    for (let i = skillBuffs.length - 1; i >= 0; i--) {
      const s = skillBuffs[i];
      if (!s.death && s.owner === unit) {
        battle.removeBuff(s.unit, s.key);
        skillBuffs.splice(i, 1);
      }
    }
    if (by.skillEnd) fire(by.skillEnd, unit, { skill });
  });
  if (by.ammoUsed) battle.on('ammoUsed', ({ unit, skill }) => fire(by.ammoUsed, unit, { skill }));
  if (by.hpBelow) {
    battle.on('hpChanged', ({ target }) => {
      if (!target || target.side !== 'ally' || !(target.maxHp > 0)) return;
      for (const rule of by.hpBelow) {
        const k = rule.id + ':' + target.id + ':' + target.deploySeq;
        if (hpFired[k] || target.hp / target.maxHp >= rule.when.p) continue;
        hpFired[k] = true;
        fire([rule], target, {});
      }
    });
  }
  if (by.enemyStatus) {
    battle.on('statusApplied', ({ source, target, status, entered }) => {
      if (!entered || !target || target.side !== 'enemy') return;
      const list = by.enemyStatus.filter((r) => r.when.status === status);
      if (list.length) fire(list, target, { ally: source && source.side === 'ally' ? source : null });
    });
  }
  if (by.elementBurst) battle.on('elementBurst', ({ source, target }) => fire(by.elementBurst, target, { ally: source && source.side === 'ally' ? source : null }));
}

/**
 * 召唤物“出现在最左侧”的格子：地图最左侧，相当于在地图外。
 * 每一行从玩家自身棋盘的最左格（镜像的玩家为最右格）向外查找第一个不属于敌人道路的格子（禁区、终点外侧），
 * 不占部署格、不阻挡敌人路线，攻击范围从此处向前覆盖整行；从中间的行向外排列。
 * 每项为 [行, 列, 距中间的行数, 是否在地图外]。外侧没有格子时（例如两名玩家共用的战场，外侧是对方的棋盘），
 * 后面接上自身棋盘中每行最靠边、可站立的格子。
 * 原版的 spawnToken 只要求格子在战场范围内且无人站立，不检查能否部署。
 * 与 installRules 相同，会原样放入生成的沙箱脚本，只能使用参数。
 */
export function edgeTiles(battle, ps) {
  const R = battle.rect;
  const rows = [];
  for (let r = R.r0; r <= R.r1; r++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let c = R.c0; c <= R.c1; c++) {
      if (!battle.onOwnBoard(ps, r, c)) continue;
      if (c < lo) lo = c;
      if (c > hi) hi = c;
    }
    if (lo <= hi) rows.push([r, lo, hi]);
  }
  if (!rows.length) return [];
  const mid = (rows[0][0] + rows[rows.length - 1][0]) / 2;
  const step = ps.mirror ? 1 : -1;
  const outside = [];
  const inside = [];
  for (const [r, lo, hi] of rows) {
    for (let c = ps.mirror ? hi + 1 : lo - 1; c >= R.c0 && c <= R.c1; c += step) {
      if (battle.onFieldBoard && battle.onFieldBoard(r, c)) break;
      if (battle.grid.walkable(r, c)) continue;
      outside.push([r, c, Math.abs(r - mid), true]);
      break;
    }
    for (let c = ps.mirror ? hi : lo; ps.mirror ? c >= lo : c <= hi; c -= step) {
      if (!battle.onOwnBoard(ps, r, c) || !battle.grid.canStand(r, c, {})) continue;
      inside.push([r, c, Math.abs(r - mid), false]);
      break;
    }
  }
  const order = (x, y) => x[2] - y[2] || x[0] - y[0];
  return outside.sort(order).concat(inside.sort(order));
}
