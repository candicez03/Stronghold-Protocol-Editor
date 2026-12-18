// 战斗解释器的动作（vocab.js 的 ACTIONS 中 side 为 battle、run 含 script 的）。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
// 每项为 (a, ctx, k)。a 为规整后的动作，k 为内核提供的接口（runtimeBattle.js）。
// 这张表的键就是通用解释器能运行的战斗动作：lower.js 据此决定能否交给解释器。

export const BATTLE_ACTIONS = {
  buff(a, ctx, k) {
    const BUFF_MODS = { atkPct: 'atkPct', hpPct: 'hpPct', defPct: 'defPct', atkFlat: 'atkFlat', hpFlat: 'hpFlat', resFlat: 'resFlat', aspd: 'aspd', spRegen: 'spRecoveryFlat', hpRegen: 'hpRegen', blockCnt: 'blockCnt' };
    const MUL_MODS = { spCostPct: 'spCostMul', respawnPct: 'redeployMul', costPct: 'costMul', dmgPct: 'dmgDealtMul', takenPct: 'dmgTakenMul', moveSpeedPct: 'moveMul' };
    // 由事件反复触发的增益逐层叠加，其他的替换
    const STACKING = ['attack', 'hitDealt', 'hitTaken', 'kill', 'ammoUsed', 'every', 'death', 'skillStart'];
    const { rule, subject } = ctx;
    // 属性对应的增益；不是增益的属性（初始技力、叠层上限）为 null
    const modsOf = (v) => {
      if (BUFF_MODS[a.stat]) return { [BUFF_MODS[a.stat]]: v };
      if (MUL_MODS[a.stat]) return { [MUL_MODS[a.stat]]: 1 + v };
      // 只算物理和法术伤害（真实伤害不变），与原版【协防干员】相同
      if (a.stat === 'physArtsTakenPct') return { physTakenMul: 1 + v, artsTakenMul: 1 + v };
      if (a.stat === 'ignoreDefPct') return { defIgnorePct: v, resIgnorePct: v };
      return null;
    };
    if (!modsOf(0) && a.stat !== 'initSp' && a.stat !== 'layerCap' && a.stat !== 'layerCapPct') return;
    const cap = k.value(a.max, ctx);
    // 写了叠加上限的（“每次有干员部署时攻击力+20%（至多+50%）”）、选了“每次触发叠加一层”的也叠加
    const stack = a.stack === 'yes' || (a.stack !== 'no' && (STACKING.indexOf(rule.when.t) >= 0 || cap > 0));
    const key = 'sp-editor:r:' + rule.id + (a.dur === 'skill' && subject ? ':' + subject.id : '');
    const duration = a.dur === 'sec' ? k.value(a.sec, ctx) : Infinity;
    for (const u of k.actTargets(a, ctx)) {
      // 数值按对象分别算：“每携带1件装备攻击力+50%”数的是这名对象自己的装备
      const v = k.value(a.value, ctx, undefined, u);
      if (a.stat === 'initSp') {
        if (u.skill && u.skill.gainSp) u.skill.gainSp(v, 'init');
        continue;
      }
      if (a.stat === 'layerCap' || a.stat === 'layerCapPct') {
        // 官方特质每场战斗的叠层上限：与原版 bondstackmax 相同，改对象身上有上限的官方特质（+N 层，或 ×(1+比例) 向下取整）。
        // 常驻效果补给再次上场的单位时不再重复加
        const done = 'cap:' + rule.id + ':' + u.id;
        if (ctx.only && k.state.used[done]) continue;
        k.state.used[done] = 1;
        for (const inst of k.battle._garInstances || []) {
          if (inst.unit !== u || !Number.isFinite(inst.cap)) continue;
          inst.cap = a.stat === 'layerCap' ? inst.cap + v : Math.floor(inst.cap * (1 + v));
        }
        continue;
      }
      const maxStacks = cap > 0 && v > 0 ? Math.max(1, Math.floor(cap / v + 1e-9)) : 0;
      k.addMods(u, key, modsOf(v), { stack, maxStacks, duration, persist: a.dur === 'battle' });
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
  // 弱点伤害（与原版特质“混乱”相同）：带标记的我方单位对敌人造成物理或法术伤害时，按敌人的防御力和法术抗性改为伤害更高的一种，相同时不变。
  // 标记是一个没有属性的增益（持续时间、常驻效果补给新上场的单位、移除都与增益相同）。
  // 第一次用到时注册原版的 damageCalculate 钩子，优先级 -10：在攻击力倍数之后判断（与原版相同）。
  weakness(a, ctx, k) {
    const PREFIX = 'sp-editor:weak:';
    const { rule, subject } = ctx;
    const key = PREFIX + rule.id + (a.dur === 'skill' && subject ? ':' + subject.id : '');
    const duration = a.dur === 'sec' ? k.value(a.sec, ctx) : Infinity;
    for (const u of k.actTargets(a, ctx)) {
      k.addMods(u, key, {}, { stack: false, duration, persist: a.dur === 'battle' });
      if (a.dur === 'skill' && subject) k.untilSkillEnd(subject, u, key);
      if (a.dur === 'death') k.untilDeath(u, key);
    }
    if (k.state.weakness) return;
    k.state.weakness = true;
    const num = (x) => Number(x) || 0;
    const clamp01 = (x) => Math.max(0, Math.min(1, x));
    const marked = (u) => Array.isArray(u.buffs) && u.buffs.some((b) => b && typeof b.key === 'string' && b.key.indexOf(PREFIX) === 0);
    // 原版的减免公式：物理减去防御力，法术先加上目标的法术受击加成再按法术抗性减免，都至少保留 5%；无视防御、法抗计入来源和这次伤害的
    function mitigated(type, amount, ts, ss, dmg) {
      const ign = (f) => num(dmg[f]) + (ss ? num(ss[f]) : 0);
      if (type === 'phys') {
        const eff = Math.max(0, num(ts.def) - ign('defIgnoreFlat')) * (1 - clamp01(ign('defIgnorePct')));
        return Math.max(amount - eff, 0.05 * amount);
      }
      const input = amount + num(ts.artsAttackAddition);
      const eff = Math.max(0, num(ts.res) - ign('resIgnoreFlat')) * (1 - clamp01(ign('resIgnorePct')));
      return Math.max(input * (1 - Math.min(100, eff) / 100), 0.05 * input);
    }
    k.battle.on('damageCalculate', (d) => {
      const src = d && d.source, t = d && d.target, dmg = d && d.dmg;
      if (!src || src.side !== 'ally' || !t || t.side !== 'enemy' || !t.s || !dmg || (dmg.type !== 'phys' && dmg.type !== 'arts') || !marked(src)) return;
      const ph = mitigated('phys', num(dmg.amount), t.s, src.s, dmg);
      const ar = mitigated('arts', num(dmg.amount), t.s, src.s, dmg);
      if (ar > ph + 1e-9) dmg.type = 'arts';
      else if (ph > ar + 1e-9) dmg.type = 'phys';
    }, { priority: -10 });
  },
  status(a, ctx, k) {
    const sec = k.value(a.sec, ctx);
    const v = k.value(a.value, ctx);
    for (const u of k.actTargets(a, ctx)) k.battle.applyStatus(u, a.status, { duration: sec, source: ctx.subject || null, value: v || undefined });
  },
  // 造成的伤害不再触发“造成伤害时”“受到伤害时”（k.state.dealing，原版 SIM §4 的重入规则），否则“造成伤害时额外附加一次伤害”会自己触发自己
  damage(a, ctx, k) {
    const DMG_TYPE = { phys: 'phys', arts: 'arts', true: 'true' };
    const src = ctx.subject && ctx.subject.side === 'ally' ? ctx.subject : null;
    const v = k.value(a.value, ctx);
    k.state.dealing++;
    try {
      for (const u of k.actTargets(a, ctx)) {
        const amount = a.flat === 'flat' ? v : (src ? src.atk : 0) * v;
        if (!(amount > 0)) continue;
        if (DMG_TYPE[a.dmg]) k.battle.dealDamage({ source: src, target: u, amount, type: DMG_TYPE[a.dmg], attackType: 'ADDITION' });
        else if (k.battle.dealElementDamage) k.battle.dealElementDamage({ source: src, target: u, amount, element: a.dmg });
      }
    } finally {
      k.state.dealing--;
    }
  },
  heal(a, ctx, k) {
    const v = k.value(a.value, ctx);
    const times = Math.max(1, a.times | 0);
    for (const u of k.actTargets(a, ctx)) {
      const source = ctx.subject || u;
      const once = () => k.battle.heal({ source, target: u, amount: u.maxHp * v });
      once();
      // 之后每秒一次（与官方的“回复数次”相同），对象离场后不再回复
      for (let i = 1; i < times && k.battle.after; i++) k.battle.after(i, () => { if (k.alive(u)) once(); });
    }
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
      // 特质加的层数与官方特质相同（reason 'garrison'，来源为特质的主人），官方的“额外层数”等效果对它同样有效
      const trait = ctx.owner.kind === 'trait';
      if (a.temp === 'yes') k.battle.addTempLayers(ps.playerId, bond, v);
      else k.battle.addLayers(ps.playerId, bond, v, trait ? 'garrison' : 'plugin', { source: subject || (trait ? k.anchors(ctx)[0] : null) || null });
    }
  },
  // 只在“本干员被击倒时”有效：与原版的 switchcharinhand / switchhand_triggergar 相同，整备区中同时属于这些盟约的干员从最右侧（idx 最大）
  // 开始，第一名能站在倒下的格子上的，免费在这一格上场；倒下的干员随之离场。选了同时加层数时，本干员和被召唤的干员各自已激活的盟约
  // 加层数（没有可召唤的干员时本干员照样加），上限按干员和盟约分别计算
  // 与原版的 eprecoverspeed 相同：每帧把敌人身上元素爆发后的冷却（erosionBurst 等）多减去 dt × 比例
  burstRecover(a, ctx, k) {
    const LOCK = { erosion: 'erosionBurst', burn: 'burnBurst', neural: 'neuralBurst', apoptosis: 'apoptosisBurst' };
    const done = 'burst:' + ctx.rule.id;
    if (a.element === 'all') {
      // 与原版【炎】的 EP_BREAK_RECOVER_SPEED 相同：每 0.5 秒，所有元素爆发后的冷却按当时的比例缩短
      if (k.state.used[done] || !k.battle.every) return;
      k.state.used[done] = 1;
      k.battle.every(0.5, () => {
        const rate = Number(k.value(a.value, ctx)) || 0;
        if (!(rate > 0)) return;
        for (const e of k.battle.enemies) {
          if (!e || !e.alive || !e.buffs) continue;
          for (const b of e.buffs) if (b.flags && b.flags.burstLock && Number.isFinite(b.timeLeft)) b.timeLeft -= 0.5 * rate;
        }
      });
      return;
    }
    const lock = LOCK[a.element];
    if (!lock || k.state.used[done] || !k.battle.on) return;
    k.state.used[done] = 1;
    k.battle.on('tick', (d) => {
      const dt = d && d.dt;
      if (!(dt > 0)) return;
      const rate = Number(k.value(a.value, ctx)) || 0;
      if (rate <= 0) return;
      for (const e of k.battle.enemies) {
        const b = e && e.alive && e.findBuff ? e.findBuff(lock) : null;
        if (b && Number.isFinite(b.timeLeft)) b.timeLeft -= dt * rate;
      }
    });
  },
  // 与原版【炎】的随机元素损伤相同：这些干员每次对活着的敌人造成伤害后（元素损伤、生命流失、附加伤害、持续伤害除外），
  // 按当时的攻击力额外造成元素损伤。随机时在神经、侵蚀、灼燃、凋亡、狂躁中等概率选一种（原版没有狂躁，用坏死代替，与原版相同）
  elementRider(a, ctx, k) {
    const battle = k.battle;
    const done = 'rider:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.on || !battle.dealElementDamage) return;
    k.state.used[done] = 1;
    const RANDOM = ['neural', 'erosion', 'burn', 'apoptosis', 'necrosis'];
    const tag = 'sp-editor:rider:' + ctx.rule.id;
    const all = Object.assign({}, ctx, { only: null });
    battle.on('damaged', (c) => {
      const u = c.source;
      const t = c.target;
      const dmg = c.dmg;
      if (!u || !t || t.side !== 'enemy' || !t.alive || k.rider(dmg) || (dmg.tags && dmg.tags.indexOf(tag) >= 0)) return;
      if (k.targetsOf(a, all).indexOf(u) < 0) return;
      const scale = Number(k.value(a.value, ctx)) || 0;
      if (!(scale > 0)) return;
      const element = a.element && a.element !== 'random' ? a.element : RANDOM[Math.floor(battle.rng() * RANDOM.length)] || 'burn';
      const atk = Number(u.s && u.s.atk != null ? u.s.atk : u.atk) || 0;
      battle.dealElementDamage({ source: u, target: t, amount: scale * atk, element, tags: [tag] });
    });
  },
  // 与原版【聚合】相同：每 0.25 秒给这些干员攻击范围内的我方干员和召唤物加生命回复速度（按这名干员当时的攻击力，每名干员一个增益，
  // 0.5 秒后消失，几名干员相加）；每 1 秒回复元素损伤
  rangeRegen(a, ctx, k) {
    const battle = k.battle;
    const done = 'regen:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.every) return;
    k.state.used[done] = 1;
    const all = Object.assign({}, ctx, { only: null });
    const pid = ctx.ps.playerId;
    const own = (u) => !!u && u.alive && !u.removed && u.deployed !== false && u.ownerId === pid && u.side === 'ally' && (u.kind === 'op' || u.kind === 'token');
    const sources = () => k.targetsOf(a, all).filter((m) => m && m.alive && m.deployed !== false);
    const atkOf = (m) => Number(m.s && m.s.atk != null ? m.s.atk : m.atk) || 0;
    battle.every(0.25, () => {
      const r = Number(k.value(a.value, ctx)) || 0;
      if (!(r > 0)) return;
      for (const m of sources()) {
        const v = r * atkOf(m);
        if (!(v > 0)) continue;
        for (const u of battle.allyUnits) if (own(u) && k.inRange(m, u)) battle.addBuff(u, { key: 'sp-editor:regen:' + ctx.rule.id + ':' + m.id, duration: 0.5, source: m, mods: { hpRegen: v } });
      }
    });
    battle.every(1, () => {
      const r = Number(k.value(a.ep, ctx)) || 0;
      if (!(r > 0) || !battle.healElement) return;
      for (const m of sources()) for (const u of battle.allyUnits) if (own(u) && k.inRange(m, u)) battle.healElement({ target: u, amount: r * atkOf(m) });
    });
  },
  // 与原版【聚合】的庇护相同：每 1 秒，这些干员攻击范围内的我方干员受到的伤害减少（几名干员覆盖时取最高），不再被覆盖的失去
  rangeShelter(a, ctx, k) {
    const battle = k.battle;
    const done = 'shelter:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.every) return;
    k.state.used[done] = 1;
    const all = Object.assign({}, ctx, { only: null });
    const key = 'sp-editor:shelter:' + ctx.rule.id;
    const held = [];
    battle.every(1, () => {
      const v = Number(k.value(a.value, ctx)) || 0;
      const covered = [];
      const best = [];
      if (v > 0) {
        for (const m of k.targetsOf(a, all)) {
          if (!m || !m.alive || m.deployed === false) continue;
          for (const u of battle.allyUnits) {
            if (!u.alive || u.ownerId !== ctx.ps.playerId || u.kind !== 'op' || !k.inRange(m, u)) continue;
            const i = covered.indexOf(u);
            if (i < 0) covered.push(u), best.push(v);
            else if (v > best[i]) best[i] = v;
          }
        }
      }
      covered.forEach((u, i) => {
        battle.addBuff(u, { key, mods: { dmgTakenMul: Math.max(0, 1 - best[i]) }, persist: true, allowDead: true, refresh: 'replace' });
        if (held.indexOf(u) < 0) held.push(u);
      });
      for (let i = held.length - 1; i >= 0; i--) {
        if (covered.indexOf(held[i]) >= 0) continue;
        battle.removeBuff(held[i], key);
        held.splice(i, 1);
      }
    });
  },
  // 与原版【叙拉古】第三期相同：这些干员每次对活着的敌人造成伤害后（不算元素损伤、生命流失、附加伤害和持续伤害），
  // 先掷概率，成功时这名干员 0.2 秒内不再触发，目标在 6 种异常状态中随机获得一种
  randomStatus(a, ctx, k) {
    const battle = k.battle;
    const done = 'abn:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.on) return;
    k.state.used[done] = 1;
    const STATUS = ['stun', 'fear', 'attract', 'cold', 'palsy', 'groundbind'];
    const all = Object.assign({}, ctx, { only: null });
    const next = {};
    battle.on('damaged', (c) => {
      const u = c.source;
      const t = c.target;
      if (!u || !t || t.side !== 'enemy' || !t.alive || k.rider(c.dmg)) return;
      if (k.targetsOf(a, all).indexOf(u) < 0) return;
      if (battle.time + 1e-9 < (next[u.id] || 0)) return;
      if (!(battle.rng() < (Number(k.value(a.p, ctx)) || 0))) return;
      next[u.id] = battle.time + 0.2;
      const sec = Number(k.value(a.sec, ctx)) || 0;
      const status = STATUS[Math.floor(battle.rng() * STATUS.length)];
      if (sec > 0 && status) battle.applyStatus(t, status, { duration: sec, source: u });
    });
  },
  // 与原版第二期【奥术】相同：干员本人造成法术伤害时，目标受到的法术伤害乘 (1 + value)；
  // 同一名敌人只保留最高的一份（battle.applyStrongest，同名效果取最高），键按规则区分，几名玩家同场时共用
  artsVuln(a, ctx, k) {
    const battle = k.battle;
    const done = 'artsVuln:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.on || !battle.applyStrongest) return;
    k.state.used[done] = 1;
    const key = 'sp-editor:artsVuln:' + ctx.rule.id;
    const all = Object.assign({}, ctx, { only: null });
    const mods = (v) => ({ artsTakenMul: v });
    battle.on('damaged', (c) => {
      const u = c.source;
      const t = c.target;
      if (!u || !t || c.type !== 'arts' || t.side !== 'enemy' || !t.alive || u.kind !== 'op') return;
      if (k.targetsOf(a, all).indexOf(u) < 0) return;
      const v = Number(k.value(a.value, ctx)) || 0;
      const sec = Number(k.value(a.sec, ctx)) || 0;
      if (v > 0 && sec > 0) battle.applyStrongest(t, key, { duration: sec, value: 1 + v, mods, source: u });
    });
  },
  // 与原版第三期【奥术】第 2 档相同：敌人每次受到伤害（元素损伤和生命流失除外）后法术抗性降低 step，累计不低于下限；
  // 几名玩家同场时共用一份，下限按其中最低的（层数最高的玩家），不低于 -100。法术抗性低于 0 的部分按原版换成受到的法术伤害倍率
  resShred(a, ctx, k) {
    const battle = k.battle;
    const reg = 'resShred:' + ctx.rule.id;
    const list = k.state.used[reg];
    if (list) {
      if (list.indexOf(ctx) < 0 && !list.some((c) => c.ps === ctx.ps)) list.push(ctx);
      return;
    }
    if (!battle.on) return;
    const ctxs = [ctx];
    k.state.used[reg] = ctxs;
    const key = 'sp-editor:resShred:' + ctx.rule.id;
    const acc = new Map();
    battle.on('damaged', (c) => {
      const t = c.target;
      const dmg = c.dmg;
      if (!t || t.side !== 'enemy' || !t.alive || !dmg || dmg.type === 'element' || dmg.type === 'elemental') return;
      if (Array.isArray(dmg.tags) && dmg.tags.indexOf('hpLoss') >= 0) return;
      let floor = Infinity;
      for (const x of ctxs) floor = Math.min(floor, Number(k.value(a.floor, x)) || 0);
      floor = Math.max(-100, floor);
      const prev = acc.get(t) || 0;
      if (!(prev > floor)) return;
      const now = Math.max(floor, prev - (Number(a.step) || 1));
      acc.set(t, now);
      const effective = ((t.base && Number(t.base.res)) || 0) + now;
      const shown = Math.min(100, Math.max(0, effective));
      const official = (100 - effective) / 100;
      const engine = (100 - shown) / 100;
      const mods = { resFlat: now };
      if (engine > 0 && Math.abs(official - engine) > 1e-9) mods.artsTakenMul = official / engine;
      battle.addBuff(t, { key, mods, persist: true, allowDead: true, refresh: 'replace' });
    });
  },
  // 与原版第三期【奥术】第 2 档相同：隐匿的敌人在任一名（几名玩家同场时包括其他玩家的）这些干员的攻击范围内时隐匿失效，离开后恢复
  revealStealth(a, ctx, k) {
    const battle = k.battle;
    const reg = 'reveal:' + ctx.rule.id;
    const list = k.state.used[reg];
    if (list) {
      if (!list.some((c) => c.ps === ctx.ps)) list.push(ctx);
      return;
    }
    if (!battle.every) return;
    const ctxs = [ctx];
    k.state.used[reg] = ctxs;
    const key = 'sp-editor:reveal:' + ctx.rule.id;
    const sync = () => {
      const members = [];
      for (const x of ctxs) for (const m of k.targetsOf(a, Object.assign({}, x, { only: null }))) if (m.alive) members.push(m);
      for (const e of battle.enemies) {
        if (!e) continue;
        const held = (e.buffs || []).some((b) => b && b.key === key);
        const inside = e.alive && e.s && e.s.flags && e.s.flags.stealth && members.some((m) => k.inRange(m, e));
        if (inside) {
          if (!held) battle.addBuff(e, { key, flags: { reveal: true }, duration: Infinity, refresh: 'replace' });
        } else if (held) battle.removeBuff(e, key);
      }
    };
    battle.every(0.2, sync);
    if (battle.on) battle.on('statusApplied', (c) => { if (c && c.status === 'stealth' && c.target && c.target.side === 'enemy') sync(); });
  },
  // 与原版第二期【卡西米尔】相同：每 every 秒，正在阻挡敌人的这些干员对半径 radius 内的敌人（不含隐匿和不可选中的）造成真实伤害并晕眩
  blockPulse(a, ctx, k) {
    const battle = k.battle;
    const done = 'blockPulse:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.every || !battle.foesInRadius) return;
    k.state.used[done] = 1;
    const all = Object.assign({}, ctx, { only: null });
    const iv = Number(a.every) || 0;
    if (!(iv > 0)) return;
    battle.every(iv, () => {
      const scale = Number(k.value(a.value, ctx)) || 0;
      const stun = Number(k.value(a.stun, ctx)) || 0;
      if (!(scale > 0)) return;
      for (const m of k.targetsOf(a, all)) {
        if (!m.alive || !m.blocking || !m.blocking.length) continue;
        const hits = battle.foesInRadius(m.x, m.y, Number(a.radius) || 0.8);
        const amount = scale * ((m.s && m.s.atk) || m.atk || 0);
        for (const e of hits) {
          if (!e.alive) continue;
          battle.dealDamage({ source: m, target: e, amount, type: 'true', attackType: 'NORMAL', applyWay: 'NONE', dodgeMode: 'ignore', isSplash: true, tags: ['sp-editor:kaz'] });
          if (e.alive && stun > 0) battle.applyStatus(e, 'stun', { duration: stun, source: m });
        }
      }
    });
  },
  // 与原版第二期【卡西米尔】相同：这些干员未阻挡敌人时，每次普通伤害后追加一次无来源的真实伤害（记在干员名下）
  unblockedRider(a, ctx, k) {
    const battle = k.battle;
    const done = 'unblocked:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.on) return;
    k.state.used[done] = 1;
    const all = Object.assign({}, ctx, { only: null });
    battle.on('damaged', (c) => {
      const u = c.source;
      const t = c.target;
      const dmg = c.dmg;
      if (!u || !t || !dmg || t.side !== 'enemy' || !t.alive || dmg.type === 'element') return;
      const tags = Array.isArray(dmg.tags) ? dmg.tags : [];
      if (tags.indexOf('hpLoss') >= 0 || tags.indexOf('sp-editor:kaz') >= 0 || k.attackType(dmg) !== 'NORMAL') return;
      if (u.blocking && u.blocking.length) return;
      if (k.targetsOf(a, all).indexOf(u) < 0) return;
      const scale = Number(k.value(a.value, ctx)) || 0;
      if (!(scale > 0)) return;
      battle.dealDamage({ source: null, credit: u, target: t, amount: scale * ((u.s && u.s.atk) || u.atk || 0), type: 'true', attackType: 'ADDITION', applyWay: 'NONE', calculation: 'precomputed', dodgeMode: 'ignore', origin: dmg, tags: ['sp-editor:kaz'] });
    });
  },
  // 与原版第二期【叙拉古】第 2 档相同：这些干员每次部署后隐匿 sec 秒；隐匿中（任何来源）或这份隐匿结束 end 秒内造成普通伤害时，
  // 按伪随机概率（原版 prdConstant：第 n 次尝试的概率为 n × c，触发后 n 归零；每名玩家共用一个 n）追加真实伤害并恐惧
  stealthAmbush(a, ctx, k) {
    const battle = k.battle;
    const done = 'ambush:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.on) return;
    k.state.used[done] = 1;
    const all = Object.assign({}, ctx, { only: null });
    const key = 'sp-editor:ambush:' + ctx.rule.id;
    const endAt = new Map();
    const hide = (u) => {
      const dur = Number(k.value(a.sec, ctx)) || 0;
      if (!(dur > 0)) return;
      endAt.set(u, Infinity);
      const off = () => { endAt.set(u, battle.time); };
      battle.addBuff(u, { key, duration: dur, flags: { stealth: true }, status: 'stealth', onExpire: off, onRemove: off });
    };
    // 开场的部署在“战斗开始时”之前（原版 lifecycle.js），在场的干员同一时刻补上
    for (const u of k.targetsOf(a, all)) if (u.alive) hide(u);
    battle.on('deploy', (c) => {
      const u = c && c.unit;
      if (u && k.targetsOf(a, all).indexOf(u) >= 0) hide(u);
    });
    const prd = (p) => {
      if (!(p > 0)) return 0;
      if (p >= 1) return 1;
      const rate = (c) => {
        let exp = 0, notYet = 1;
        const nMax = Math.ceil(1 / c) + 1;
        for (let n = 1; n <= nMax && notYet > 0; n++) {
          const pn = Math.min(1, n * c);
          exp += n * notYet * pn;
          notYet *= 1 - pn;
        }
        return exp > 0 ? 1 / exp : 1;
      };
      let lo = 0, hi = p;
      for (let i = 0; i < 50; i++) {
        const mid = (lo + hi) / 2;
        if (rate(mid) < p) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    };
    const c0 = prd(Number(k.value(a.p, ctx)) || 0);
    if (!(c0 > 0)) return;
    const rolls = (dmg) => {
      if (!dmg || dmg.isSplash || dmg.sourceless || dmg.type === 'element' || dmg.type === 'elemental') return false;
      for (const t of Array.isArray(dmg.tags) ? dmg.tags : []) {
        if (t === 'dot' || t === 'periodic' || t === 'addition' || t === 'item' || t === 'hpLoss') return false;
        if (typeof t === 'string' && (t.indexOf('bond:') === 0 || t.indexOf('sp-editor:') === 0)) return false;
      }
      return true;
    };
    let n = 0;
    battle.on('damaged', (c) => {
      const u = c.source;
      const t = c.target;
      if (!u || !t || t.side !== 'enemy' || !t.alive || !rolls(c.dmg)) return;
      if (k.targetsOf(a, all).indexOf(u) < 0) return;
      const end = Number(k.value(a.end, ctx)) || 0;
      const hidden = (u.s && u.s.flags && u.s.flags.stealth) || battle.time <= (endAt.has(u) ? endAt.get(u) : -Infinity) + end + 1e-9;
      if (!hidden) return;
      n++;
      if (!(battle.rng() < Math.min(1, c0 * n))) return;
      n = 0;
      const amount = Number(k.value(a.value, ctx)) || 0;
      if (amount > 0) battle.dealDamage({ source: u, target: t, amount, type: 'true', canDodge: false, tags: ['sp-editor:ambush'] });
      const fear = Number(k.value(a.fear, ctx)) || 0;
      if (t.alive && fear > 0) battle.applyStatus(t, 'fear', { duration: fear, source: u });
    });
  },
  // 与原版【叙拉古】第三期相同：每 1 秒，身上有 n 种及以上异常状态的敌人对半径 1.1 格内的敌人（包括自己）造成无来源的真实伤害
  abnormalBurst(a, ctx, k) {
    const battle = k.battle;
    const done = 'abnBurst:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.every) return;
    k.state.used[done] = 1;
    const all = Object.assign({}, ctx, { only: null });
    const count = (u) => {
      const f = (u.s && u.s.flags) || {};
      let n = ['stun', 'cold', 'fear', 'attract', 'groundbind'].filter((x) => f[x]).length;
      if (u.buffs && u.buffs.some((b) => b.status === 'palsy' || b.palsy)) n++;
      return n;
    };
    battle.every(1, () => {
      const amount = Number(k.value(a.value, ctx)) || 0;
      if (!(amount > 0)) return;
      const credit = k.targetsOf(a, all)[0] || null;
      for (const e of battle.enemies) {
        if (!e.alive || count(e) < (a.n || 2)) continue;
        for (const o of battle.enemies) {
          const dx = o.x - e.x;
          const dy = o.y - e.y;
          if (!o.alive || dx * dx + dy * dy > 1.1 * 1.1 + 1e-9) continue;
          battle.dealDamage({ source: null, credit, target: o, amount, type: 'true', attackType: 'BUFF', tags: ['sp-editor:abn', 'periodic'] });
        }
      }
    });
  },
  // 与原版【坚守】的伤害分摊相同：本方其他干员受到的伤害（结算后）中按比例转给场上的这些干员，平均分，作为无来源的真实伤害。
  // 转移的写法与原版 attack/transfer.js 的 reserveTransfer 相同（同一次伤害中同一个标记只转一次，由原版在之后结算）。
  shareDamage(a, ctx, k) {
    const battle = k.battle;
    const done = 'share:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.on) return;
    k.state.used[done] = 1;
    const tag = 'sp-editor:share:' + ctx.rule.id;
    // 之后每次受伤时重新找对象（不只是这次补给的单位）
    const all = Object.assign({}, ctx, { only: null });
    battle.on('hpDamage', (c) => {
      const t = c.target;
      const dmg = c.dmg;
      if (!t || t.side !== 'ally' || t.kind !== 'op' || !k.mine(t, ctx) || (dmg && dmg.tags && dmg.tags.indexOf(tag) >= 0)) return;
      const bearers = k.targetsOf(a, all).filter((u) => u.kind === 'op' && k.alive(u));
      if (!bearers.length || bearers.indexOf(t) >= 0) return;
      const ratio = Math.max(0, Math.min(1, Number(k.value(a.p, ctx)) || 0));
      if (!(c.amount > 0) || !(ratio > 0)) return;
      const group = c.transfers || (c.transfers = { base: c.amount, entries: [] });
      if (group.entries.some((e) => e.tag === tag)) return;
      const amount = Math.min(c.amount, group.base * ratio);
      c.amount -= amount;
      group.entries.push({
        amount, tag,
        apply(n, tags) {
          for (const m of bearers) battle.dealDamage({ source: null, target: m, amount: n / bearers.length, type: 'true', dodgeMode: 'ignore', calculation: 'resolved', tags });
        },
      });
    }, { priority: -2000 });
  },
  // 与原版【坚守】的反伤相同：这些干员受到伤害后（元素损伤、生命流失、分摊来的伤害除外），每名干员每 cd 秒至多一次，
  // 先记冷却，伤害来源是活着的敌人时受到无来源的伤害（记在受伤的干员名下），再附加脆弱
  thorns(a, ctx, k) {
    const battle = k.battle;
    const done = 'thorns:' + ctx.rule.id + ':' + ctx.ps.playerId;
    if (k.state.used[done] || !battle.on) return;
    k.state.used[done] = 1;
    const DMG = { phys: 'phys', arts: 'arts', true: 'true' };
    const mark = 'sp-editor:thorns:' + ctx.rule.id;
    const shared = (tags) => (tags || []).some((x) => x === 'bond:stead:share' || String(x).indexOf('sp-editor:share:') === 0);
    const all = Object.assign({}, ctx, { only: null });
    battle.on('damaged', (c) => {
      const t = c.target;
      const dmg = c.dmg;
      if (!t || !dmg || t.side !== 'ally' || t.kind !== 'op' || !k.mine(t, ctx)) return;
      if (dmg[mark] || c.type === 'element' || (dmg.tags && dmg.tags.indexOf('hpLoss') >= 0) || shared(dmg.tags)) return;
      if (k.targetsOf(a, all).indexOf(t) < 0) return;
      const cdKey = mark + ':' + t.id;
      const last = k.state.cooldown[cdKey];
      if (last != null && battle.time - last < (Number(k.value(a.cd, ctx)) || 0) - 1e-9) return;
      k.state.cooldown[cdKey] = battle.time;
      const src = c.source;
      if (!src || src.side !== 'enemy' || !src.alive) return;
      const d = battle.makeDamage({ amount: Number(k.value(a.value, ctx)) || 0, type: DMG[a.dmg] || 'arts', canDodge: false, sourceless: true });
      d[mark] = true;
      battle.dealDamage(t, src, d);
      const fragile = Number(k.value(a.fragile, ctx)) || 0;
      if (src.alive && fragile > 0) battle.applyStatus(src, 'fragile', { duration: Number(k.value(a.fragileSec, ctx)) || 0, value: fragile, source: t });
    });
  },
  // 与原版的 minus_respawn 相同：倒下的干员（有 respawnAt）立即缩短；在场上的记在 mem.respawnCut，整备区中还没上场的记在
  // battle._benchCuts，下次被击倒时缩短。被击倒时的处理与原版共用一个开关 _garRespawnHook，只装一次。
  respawnCut(a, ctx, k) {
    const battle = k.battle;
    const v = Number(k.value(a.value, ctx)) || 0;
    const hosts = k.anchors(ctx);
    const host = hosts.find((o) => ctx.subject && k.inRange(o, ctx.subject)) || hosts[0];
    if (v <= 0 || !host) return;
    const cut = { ratio: false, value: v };
    const apply = (u, c) => {
      if (!u || !Number.isFinite(u.respawnAt)) return;
      u.respawnAt = c.ratio ? battle.time + Math.max(0, u.respawnAt - battle.time) * c.value : Math.max(battle.time, u.respawnAt - c.value);
    };
    const pend = (u) => {
      const mem = u.mem || (u.mem = {});
      (mem.respawnCut || (mem.respawnCut = [])).push(cut);
    };
    const onField = (u) => !!u && u.alive && u.deployed;
    if (!battle._garRespawnHook && battle.on) {
      battle._garRespawnHook = true;
      battle.on('death', (d) => {
        const u = d && d.unit;
        if (!u || u.side !== 'ally' || u.kind !== 'op') return;
        const cuts = u.mem && u.mem.respawnCut;
        if (Array.isArray(cuts)) {
          for (const c of cuts) apply(u, c);
          u.mem.respawnCut = [];
        }
        const queued = battle._benchCuts && battle._benchCuts[u.uid];
        if (Array.isArray(queued)) {
          for (const c of queued) apply(u, c);
          delete battle._benchCuts[u.uid];
        }
      });
    }
    if (a.scope !== 'bench') {
      for (const t of battle.allyUnits) {
        if (t.kind !== 'op' || t.ownerId !== host.ownerId || t === host || !k.inRange(host, t)) continue;
        if (onField(t)) pend(t);
        else apply(t, cut);
      }
    }
    if (a.scope !== 'range') {
      const ps = battle.getPlayer && battle.getPlayer(host.ownerId);
      const bench = (ps && ps.input && Array.isArray(ps.input.bench) && ps.input.bench) || [];
      for (const e of bench) {
        if (!e || e.uid == null) continue;
        const u = battle.allyUnits.find((x) => x.uid === e.uid);
        if (u && !onField(u)) apply(u, cut);
        else if (u) pend(u);
        else {
          const q = battle._benchCuts || (battle._benchCuts = {});
          (q[e.uid] || (q[e.uid] = [])).push(cut);
        }
      }
    }
  },
  benchSummon(a, ctx, k) {
    const battle = k.battle;
    const fell = ctx.subject;
    if (!fell || fell.side !== 'ally' || fell.alive) return;
    // 与原版相同，只在被击倒时召唤（其他原因离场不算）
    if (ctx.reason && ctx.reason !== 'killed') return;
    const ps = (battle.getPlayer && battle.getPlayer(fell.ownerId)) || ctx.ps;
    const need = (a.bond || []).map((b) => k.bondOf(b, ctx)).filter(Boolean);
    const bench = (ps.input && Array.isArray(ps.input.bench) && ps.input.bench) || [];
    const picks = bench.filter((e) => e && e.kind === 'chess'
      && need.every((b) => (Array.isArray(e.bonds) ? e.bonds : []).indexOf(b) >= 0)
      && !battle.allyUnits.some((u) => u.uid === e.uid))
      .sort((x, y) => (y.idx | 0) - (x.idx | 0));
    const r = fell.tileR, c = fell.tileC;
    const ranged = (id) => {
      const rec = battle.data && battle.data.getChess ? battle.data.getChess(id) : null;
      return !!rec && rec.position === 'RANGED';
    };
    const free = (id) => Number.isInteger(r) && Number.isInteger(c) && battle.onOwnBoard(ps, r, c) && (!battle.grid.inRect || battle.grid.inRect(r, c))
      && battle.grid.canStand(r, c, { ranged: ranged(id) }) && !battle.unitAt(r, c) && !(battle.downOn && battle.downOn(r, c)) && !(battle.isReservedTile && battle.isReservedTile(r, c));
    let summoned = null;
    for (const e of picks) {
      fell.removed = true;
      if (!free(e.chessId)) { fell.removed = false; continue; }
      const u = battle._createAllyFromInput(ps, Object.assign({}, e, { row: r, col: c, abs: true }));
      if (!u) { fell.removed = false; continue; }
      // 官方特质给整备区干员排队的再部署时间缩短，随之带上（与原版相同）
      const cuts = battle._benchCuts && battle._benchCuts[u.uid];
      if (Array.isArray(cuts)) {
        u.mem = u.mem || {};
        u.mem.respawnCut = cuts.slice();
        delete battle._benchCuts[u.uid];
      }
      if (battle._setupUnit) battle._setupUnit(u);
      if (typeof battle._installGarrisonLate === 'function') battle._installGarrisonLate(u);
      if (!battle.redeploy(u, { free: true, tile: [r, c] })) { u.removed = true; fell.removed = false; continue; }
      summoned = u;
      break;
    }
    if (a.withLayers !== 'yes') return;
    const n = Math.floor(Number(a.layers) || 0);
    for (const u of [fell, summoned]) {
      if (!u || n <= 0) continue;
      for (const b of k.bondsOf(u)) {
        if (k.tierOf(ctx.ps, b) <= 0) continue;
        let v = n;
        if (a.cap > 0) {
          // 每名干员、每个盟约分别计算
          const key = ctx.rule.id + ':' + u.id + ':bench:' + b;
          v = Math.min(v, a.cap - (k.state.used[key] || 0));
          if (v <= 0) continue;
          k.state.used[key] = (k.state.used[key] || 0) + v;
        }
        battle.addLayers(ctx.ps.playerId, b, v, 'garrison', { source: fell });
      }
    }
  },
  // 只在“因特质提升盟约层数时”有效：改原版 layerGain 的层数
  layerBonus(a, ctx, k) {
    if (ctx.gain) ctx.gain.n += Math.floor(k.value(a.value, ctx));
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
