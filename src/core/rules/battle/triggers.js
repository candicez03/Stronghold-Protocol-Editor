// 战斗解释器的触发（vocab.js 的 TRIGGERS 中 side 为 battle 的）。处理器会放入生成的沙箱脚本，只能使用参数（见 source.js）。
//
// 每项是下列写法之一：
//   start(rule, ps, k)                战斗开始时对每名玩家调用一次（开战、常驻、每隔几秒）
//   event + pick(data, k, ev)         原版事件 → { subject, extra }（触发者和附加信息），返回 null 表示不触发；
//                                     accept(rule, data, k, ev) 可以再按规则筛选（例如只要某种状态）；
//                                     event 可以是几个原版事件（数组），ev 为这次的事件名
//   event + handle(list, data, k)     需要自行处理整组规则时使用
//   opts                              注册原版钩子时的选项（同一事件只取第一项的）
// 内核对同一个原版事件只注册一个钩子（原版按钩子调用次数计入执行预算），按本表的顺序依次分发。

export const BATTLE_TRIGGERS = {
  battleStart: {
    start(rule, ps, k) {
      k.run(rule, { ps, owner: rule.owner, rule, subject: null });
    },
  },
  always: {
    start(rule, ps, k) {
      k.run(rule, { ps, owner: rule.owner, rule, subject: null });
    },
    // 常驻：之后上场的单位（再部署、召唤物）也要获得
    event: 'deploy',
    handle(list, d, k) {
      const unit = d.unit;
      if (!unit || unit.side !== 'ally' || d.initial) return;
      const ps = k.playerOf(unit.ownerId);
      if (!ps) return;
      for (const rule of list) {
        if (rule.act.who && k.matchesOf(unit, rule.act, { ps, owner: rule.owner, rule })) k.run(rule, { ps, owner: rule.owner, rule, subject: unit, only: [unit] });
      }
    },
  },
  every: {
    start(rule, ps, k) {
      const ctx = { ps, owner: rule.owner, rule, subject: null };
      k.battle.every(rule.when.sec, () => {
        if (!k.battle.finished) k.run(rule, ctx);
      });
    },
  },
  deploy: {
    event: 'deploy',
    pick(d) {
      return d.unit && d.unit.side === 'ally' ? { subject: d.unit, extra: {} } : null;
    },
  },
  attack: {
    event: 'attack',
    pick(d) {
      return { subject: d.attacker, extra: { target: d.targets && d.targets[0], targets: d.targets || [] } };
    },
  },
  // 解释器自己造成的伤害不算（k.state.dealing，见动作 damage）
  hitDealt: {
    event: 'damaged',
    pick(d, k) {
      return !k.state.dealing && d.amount > 0 && d.source && d.source.side === 'ally' ? { subject: d.source, extra: { target: d.target } } : null;
    },
  },
  hitTaken: {
    event: 'damaged',
    pick(d, k) {
      return !k.state.dealing && d.amount > 0 && d.target && d.target.side === 'ally' ? { subject: d.target, extra: { source: d.source } } : null;
    },
  },
  kill: {
    event: 'kill',
    pick(d) {
      return d.killer && d.killer.side === 'ally' && d.victim ? { subject: d.killer, extra: { target: d.victim } } : null;
    },
    // 击倒敌人（默认）或任意单位（敌人和我方干员）
    accept(rule, d) {
      return rule.when.victim === 'unit' || d.victim.side === 'enemy';
    },
  },
  death: {
    event: ['death', 'dollSwap'],
    // 我方单位：任何原因离场；敌人：只算被击倒（不算漏怪等）。与替身切换（dollSwap）只给选了“也算与替身切换”的规则
    pick(d, k, ev) {
      const u = d.unit;
      if (!u) return null;
      if (ev === 'dollSwap') return u.side === 'ally' ? { subject: u, extra: {} } : null;
      if (u.side === 'ally') return { subject: u, extra: { source: d.killer, reason: d.reason } };
      if (d.reason && d.reason !== 'killed') return null;
      return { subject: u, extra: { source: d.killer, ally: d.killer && d.killer.side === 'ally' ? d.killer : null } };
    },
    accept(rule, d, k, ev) {
      return ev !== 'dollSwap' || rule.when.swap === 'yes';
    },
  },
  // 伤害结算之前（原版的 hit 钩子）：动作“这次伤害提升”修改 ctx.dmg。持续伤害、元素损伤、没有来源的伤害不算
  beforeHit: {
    event: 'hit',
    pick(d, k) {
      const s = d.source, dmg = d.dmg;
      if (k.state.dealing || !s || s.side !== 'ally' || !d.target || d.target.side !== 'enemy' || !dmg || dmg.type === 'element') return null;
      if (Array.isArray(dmg.tags) && dmg.tags.indexOf('dot') >= 0) return null;
      return { subject: s, extra: { target: d.target, dmg } };
    },
  },
  skillStart: {
    event: 'skillStart',
    // 先于原版的技能效果：弹药量的提升要在开启时计入
    opts: { priority: -20 },
    pick(d) {
      return { subject: d.unit, extra: { skill: d.skill } };
    },
  },
  // 被击倒而结束的不算（与原版的“技能结束时”相同）
  skillEnd: {
    event: 'skillEnd',
    pick(d) {
      return d.reason === 'death' ? null : { subject: d.unit, extra: { skill: d.skill } };
    },
  },
  ammoUsed: {
    event: 'ammoUsed',
    pick(d) {
      return { subject: d.unit, extra: { skill: d.skill } };
    },
  },
  hpBelow: {
    event: 'hpChanged',
    pick(d) {
      return d.target && d.target.side === 'ally' && d.target.maxHp > 0 ? { subject: d.target, extra: {} } : null;
    },
    // 每次部署只触发一次
    accept(rule, d, k) {
      const t = d.target;
      const key = rule.id + ':' + t.id + ':' + t.deploySeq;
      if (k.state.hpFired[key] || t.hp / t.maxHp >= rule.when.p) return false;
      k.state.hpFired[key] = true;
      return true;
    },
  },
  // 敌人陷入状态；对象为“敌人和干员”时我方单位陷入也算（各对象的 anchor 判断哪一方）
  enemyStatus: {
    event: 'statusApplied',
    pick(d) {
      if (!d.entered || !d.target) return null;
      return { subject: d.target, extra: { ally: d.source && d.source.side === 'ally' ? d.source : null } };
    },
    // 选了几种状态时，陷入其中任意一种都算
    accept(rule, d) {
      return [].concat(rule.when.status).indexOf(d.status) >= 0;
    },
  },
  // 原版的 layerGain 钩子（加层数之前）：特质（reason 'garrison'）加的层数，选了“特质和装备”时装备（'item'）也算
  layerGain: {
    event: 'layerGain',
    pick(d) {
      return d.source && d.source.side === 'ally' ? { subject: d.source, extra: { gain: d } } : null;
    },
    accept(rule, d) {
      return d.reason === 'garrison' || (rule.when.from === 'traitItem' && d.reason === 'item');
    },
  },
  elementBurst: {
    event: 'elementBurst',
    pick(d) {
      return { subject: d.target, extra: { ally: d.source && d.source.side === 'ally' ? d.source : null } };
    },
  },
};
