// 解释器单元测试用的假战斗和假备战上下文：只实现 runtimeBattle.js、runtimePrep.js 用到的原版接口，
// 每次调用原版接口都记入 log，测试按 log 判断解释器做了什么。真实的原版引擎测试见 integration.test.mjs。

import { normalizeRule, flatten } from '../src/core/rules/ir.js';
import { installRules, edgeTiles } from '../src/core/rules/runtimeBattle.js';
import { battleHandlersSource } from '../src/core/rules/battle/index.js';
import { prepHandler } from '../src/core/rules/runtimePrep.js';
import { prepHandlersSource } from '../src/core/rules/prep/index.js';

/**
 * 与 script.js 相同的方式拼出战斗解释器的源代码，再在没有模块作用域的函数中运行：
 * 处理器或内核引用了模块中的其他名字时会在运行到时报错。
 * @param {any[]} rules @returns {typeof installRules}
 */
export function compileBattle(rules) {
  const src = `${edgeTiles.toString()}\n${battleHandlersSource(rules)}\n${installRules.toString()}\nreturn installRules;`;
  return new Function(src)();
}

/** 与 metaScript 相同的方式拼出备战解释器的源代码再运行（见 compileBattle）。 @param {any[]} rules @returns {typeof prepHandler} */
export function compilePrep(rules) {
  return new Function(`${prepHandlersSource(rules)}\n${prepHandler.toString()}\nreturn prepHandler;`)();
}

/** 规则（积木）→ 解释器的平铺规则（与 lower.js 交给通用解释器的格式相同）。 */
export function flatRules(owner, ...rules) {
  return rules.flatMap((r, n) => {
    const rule = normalizeRule({ id: r.id ?? `r${n + 1}`, ...r });
    assertOk(rule, r);
    return flatten(rule).map((f, i) => ({ id: i ? `${f.id}.${i}` : f.id, owner, when: f.when, if: f.if, act: f.act, ...(f.limit ? { limit: f.limit } : {}), ...(f.grant ? { grant: f.grant } : {}) }));
  });
}

function assertOk(rule, src) {
  if (!rule) throw new Error(`规则无法规整：${JSON.stringify(src)}`);
}

let seq = 0;

/** 我方干员。bonds、charId、golden、position、tier 写在 def 中，与原版的单位相同。 */
export function op(o = {}) {
  const u = {
    id: o.id ?? `u${++seq}`, side: 'ally', kind: o.kind ?? 'op', ownerId: o.owner ?? 'p1', alive: o.alive ?? true, deployed: true, removed: false, hidden: false,
    tileR: o.r ?? 0, tileC: o.c ?? 0, x: o.c ?? 0, y: o.r ?? 0, fwd: { x: 1, y: 0 }, hp: o.hp ?? 100, maxHp: o.maxHp ?? 100, atk: o.atk ?? 100,
    items: o.items ?? [], blocking: o.blocking ?? [], buffs: [], deploySeq: 1, respawnAt: o.respawnAt ?? 0, defId: o.defId,
    def: { bonds: o.bonds ?? [], charId: o.charId ?? null, golden: !!o.golden, position: o.position ?? 'MELEE', tier: o.tier ?? 1 },
    rangeKeySet: o.range ? new Set(o.range) : null,
    skill: o.skill ?? null,
  };
  u.findBuff = (key) => u.buffs.find((b) => b.key === key) ?? null;
  u.markDirty = () => {};
  return u;
}

/** 敌人。tags：种类（原版敌人数据的 tags）；statuses：身上已有的状态。 */
export function enemy(o = {}) {
  return {
    id: o.id ?? `e${++seq}`, side: 'enemy', kind: 'enemy', alive: true, removed: false, hidden: false, x: o.x ?? 5, y: o.y ?? 0, hp: 100, maxHp: 100,
    buffs: (o.statuses ?? []).map((key) => ({ key })), s: { flags: {} }, def: { tags: o.tags ?? [] },
  };
}

/** 弹药型或普通技能：记录获得的技力和补充的弹药。 */
export function skill(o = {}) {
  const s = { kind: o.kind ?? 'normal', active: o.active ?? false, ammoLeft: o.ammoLeft ?? 0, sp: 0 };
  s.gainSp = (v) => (s.sp += v);
  s.addAmmo = (n) => (s.ammoLeft += n);
  return s;
}

/**
 * 假战斗。players：[{ playerId, bonds: { id: { active, tier, layers } }, bandId }]。core：核心盟约的 id。
 * emit(事件, 数据) 依次调用原版钩子；tick(秒) 推进时间并执行到期的“每隔几秒”。
 */
export function fakeBattle({ players, units = [], enemies = [], rng = () => 0, core = [] } = {}) {
  const on = {};
  const timers = [];
  const log = [];
  const b = {
    time: 0, finished: false, players, allyUnits: units, enemies, log,
    data: { rawBond: (id) => ({ isCore: core.includes(id) }) },
    rect: { r0: 0, r1: 3, c0: 0, c1: 8 },
    grid: { canStand: (r, c) => !units.some((u) => u.alive && u.tileR === r && u.tileC === c), walkable: () => false },
    on(evt, fn) {
      (on[evt] ??= []).push(fn);
    },
    hooked: (evt) => !!on[evt],
    emit(evt, data = {}) {
      for (const fn of on[evt] ?? []) fn(data);
    },
    tick(sec) {
      const end = b.time + sec;
      for (;;) {
        const t = timers.filter((x) => x.next <= end).sort((x, y) => x.next - y.next)[0];
        if (!t) break;
        b.time = t.next;
        t.next += t.sec;
        t.fn();
      }
      b.time = end;
    },
    every(sec, fn) {
      timers.push({ sec, next: b.time + sec, fn });
    },
    after(sec, fn) {
      timers.push({ sec: Infinity, next: b.time + sec, fn });
    },
    rng,
    aliveEnemies: () => enemies.filter((e) => e.alive && !e.hidden),
    enemiesInRadius: () => enemies.filter((e) => e.alive),
    effectiveBondLayers: (pid, bond) => players.find((p) => p.playerId === pid)?.bonds?.[bond]?.layers ?? 0,
    onOwnBoard: (ps, r, c) => c >= 0 && c <= 2,
    onFieldBoard: () => false,
    isReservedTile: () => false,
    unitAt: (r, c) => units.find((u) => u.alive && u.tileR === r && u.tileC === c) ?? null,
    addBuff(u, spec) {
      // 与原版相同：refresh 为 replace 时替换同 key 的增益
      if (spec.refresh === 'replace') u.buffs = u.buffs.filter((x) => x.key !== spec.key);
      u.buffs.push({ ...spec, stacks: 1 });
      log.push(['buff', u.id, spec.key, spec.mods ?? null, spec.duration ?? null]);
    },
    removeBuff(u, key) {
      u.buffs = u.buffs.filter((x) => x.key !== key);
      log.push(['unbuff', u.id, key]);
    },
    applyStatus(u, status, o) {
      log.push(['status', u.id, status, o.duration, o.value ?? null]);
      return true;
    },
    dealDamage: (o) => log.push(['damage', o.target.id, o.type, o.amount]),
    dealElementDamage: (o) => log.push(['element', o.target.id, o.element, o.amount]),
    heal: (o) => log.push(['heal', o.target.id, o.amount]),
    addLayers: (pid, bond, n) => log.push(['layers', pid, bond, n]),
    addTempLayers: (pid, bond, n) => log.push(['tempLayers', pid, bond, n]),
    addDp: (pid, n) => log.push(['dp', pid, n]),
    redeploy(u) {
      u.alive = true;
      log.push(['revive', u.id]);
    },
    spawnToken(pid, token, r, c, opts) {
      const u = op({ owner: pid, kind: 'token', defId: token, r, c });
      units.push(u);
      log.push(['spawn', pid, token, r, c, !!opts?.untargetable]);
      return u;
    },
    fx: (name, o) => log.push(['fx', name, o.n]),
  };
  return b;
}

/** 只取某种调用。 */
export const calls = (log, kind) => log.filter((x) => x[0] === kind).map((x) => x.slice(1));

/**
 * 假备战上下文（原版 META §2.1 的 ctx）。state：{ round, funds, bonds: { id: { active, tier, layers } }, board, hand, bandId, shopLevel, roundStats, shop, temp, rng }。
 * temp：各盟约的临时层数 { id: n }；garrisons：各棋子的官方特质 { uid: [{ eventType, effectKey }] }。
 * shop：调度中心的格 [{ kind, id, price, sold, frozen }]。
 * 棋子：{ uid, id, row, col, golden, items }；chess：{ 棋子记录 id: { charId, bonds, tier, isGolden } }。
 */
export function fakePrep(state = {}, chess = {}) {
  const log = [];
  const counters = {};
  const s = { round: 1, bonds: {}, board: [], hand: [], bandId: null, shopLevel: 3, roundStats: {}, core: [], sell: {}, shop: [], temp: {}, garrisons: {}, ...state };
  // rng：可以在 state 中给出（例如按顺序返回几个数），默认总是 0
  const rng = typeof s.rng === 'function' ? s.rng : () => 0;
  rng.pick = (list) => list[0];
  rng.shuffle = (list) => list;
  const ctx = {
    log, round: s.round, rng,
    data: { bonds: Object.fromEntries(Object.keys(s.bonds).map((id) => [id, { isCore: s.core.includes(id) }])), chess },
    sellPrice: (uid) => s.sell[uid] ?? 1,
    chessRecord: (id) => chess[id] ?? null,
    pieceBonds: () => null,
    bond: (id) => s.bonds[id] ?? null,
    bonds: () => Object.entries(s.bonds).map(([bondId, b]) => ({ bondId, ...b })),
    layers: (id) => s.bonds[id]?.layers ?? 0,
    bondCount: (id) => s.bonds[id]?.count ?? 0,
    bandId: () => s.bandId,
    board: () => s.board,
    hand: () => s.hand,
    shopLevel: () => s.shopLevel,
    roundStats: () => s.roundStats,
    pieceAt: (row, col) => s.board.find((p) => p.row === row && p.col === col) ?? null,
    counter: (k) => counters[k] ?? 0,
    setCounter: (k, v) => (counters[k] = v),
    incCounter: (k, v) => (counters[k] = (counters[k] ?? 0) + v),
    addFunds: (n) => log.push(['funds', n]),
    addPendingFunds: (n) => log.push(['nextFunds', n]),
    addLayers: (b, n, o) => log.push(['layers', b, n, o.requireActive]),
    convertTempLayers: (b, n) => {
      const take = Math.min(s.temp[b] ?? 0, n);
      s.temp[b] = (s.temp[b] ?? 0) - take;
      log.push(['convert', b, n, take]);
      return take;
    },
    grantItem: (id) => log.push(['item', id]),
    rollItem: (o) => (o.tier != null ? `item=${o.tier}` : `item@${o.maxTier}`),
    grantChess: (id, o) => log.push(o && o.requirePool ? ['chess', id, 'pool'] : ['chess', id]),
    rollChess: (o) => (o.filter && !o.filter(`${o.bond ?? ''}_a`) ? null : `chess:${o.bond ?? ''}:${o.maxTier ?? ''}:${o.tier ?? ''}`),
    grantFreeRefresh: (n) => log.push(['freeRefresh', n]),
    addDeployCap: (n) => log.push(['deployCap', n]),
    setBondCountBonus: (b, n) => log.push(['extraCount', b, n]),
    promote: (uid) => log.push(['promote', uid]),
    garrisonsOf: (uid) => s.garrisons[uid] ?? [],
    triggerGarrisons: (uid, ev, o) => log.push(o ? ['trigger', uid, ev, o] : ['trigger', uid, ev]),
    setPrice: (n) => log.push(['setPrice', n]),
    modifyPrice: (n) => log.push(['price', n]),
    shopSlots: () => s.shop,
    setShopSlot: (i, slot) => ((s.shop[i] = slot), log.push(['slot', i, slot])),
    grantBondRefresh: (b, n) => log.push(['bondRefresh', b, n]),
    armSpecialRefresh: () => log.push(['arm']),
    markSpecialRefresh: () => log.push(['mark']),
    offerChess: (ids, o) => log.push(['offerChess', ids, o]),
    offerItems: (ids) => log.push(['offerItems', ids]),
  };
  return ctx;
}
