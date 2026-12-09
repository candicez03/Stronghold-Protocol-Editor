// 原版的数据和 DSL 做不到的战斗效果，用一段很小的脚本（原版的「脚本（沙箱）」插件）实现：
//   - 战斗开始时，盟约达到某一档的玩家，在自己的半场放召唤物（每个玩家各放各的，不是每个成员放一个）；
//     可以放在离干员最近的空位，或者最左边一列的中间几排；属性可以随盟约层数提升
//   - 召唤物的普通攻击倍率和技能：出场时把 kit（SkillSpec）交给原版引擎（battle.spawnToken 的 kit 选项）
//   - 寒风：每隔几秒，场上所有敌人进入寒冷（再次寒冷会冻结，和官方谢拉格的寒风一样，用官方的寒风特效）
//   - 成员技能期间每消耗1发弹药（原版的 ammoUsed）：给召唤物填充弹药、回复技力；其他成员攻击力提升到这名成员的技能结束
//   - 成员开启弹药型技能时（原版的 skillStart）：弹药量 ×(1 + 基础 + 每层 × 层数)，和官方拉特兰 3 人档的算法一样
//
// 脚本的内容全部由编辑器按规则生成，规则写在开头的 RULES 里。原版在沙箱里运行它，不能读文件、联网或拿到随机数。
// 原版要求：插件类型是 script，权限 sim.code，入口 entry.sim；服务器用 --scripts sandbox 启动（编辑器启动游戏时就是这样）。
// 原版给每个插件每场战斗 8000 次执行预算（钩子、计时器、技能回调和引擎动作都算），所以：
//   - 每种事件只注册一个钩子；叠攻击力时已有的增益直接加层数（不算引擎动作）
//   - 技能的开启条件用引擎自己每帧检查的触发范围（addTriggerRange），不用计时器轮询

import { PIERCE_GRID } from './summons.js';
import { installRules } from './rules/runtimeBattle.js';
import { prepHandler } from './rules/runtimePrep.js';

/**
 * @typedef {{ bond: string, tier: number, core?: boolean, token: string, count: number, ranged: boolean,
 *   place?: 'near' | 'left', grow?: { atk: number, aspd: number } | null }} SummonRule
 * @typedef {{ bond: string, tier: number, interval: number, duration: number }} WindRule
 * @typedef {{ bond: string, tier: number, core?: boolean, refill?: { token: string, ammo: number, sp: number },
 *   atk?: { value: number, maxStacks: number }, gain?: { base: number, perLayer: number } }} AmmoRule
 * @typedef {{ summons: SummonRule[], winds: WindRule[], ammo?: AmmoRule[], generic?: any[], kits?: Record<string, ReturnType<typeof import('./summons.js').summonKit>> }} ScriptRules
 */

/**
 * @param {ScriptRules} rules
 * @returns {string} sim/index.js 的内容
 */
export function simScript(rules) {
  const ammo = rules.ammo ?? [];
  // 只带出场的召唤物要用的 kit
  const generic = rules.generic ?? [];
  // 积木（通用解释器）放的召唤物也带上自己的 kit：技能、攻击倍率
  const genericSummons = generic.filter((r) => r.act && r.act.t === 'summon');
  const used = new Set([...rules.summons.map((r) => r.token), ...genericSummons.map((r) => r.act.token)]);
  const kits = Object.fromEntries(
    Object.entries(rules.kits ?? {}).filter(([id, k]) => used.has(id) && (k.skill || Math.abs(k.atkScale - 1) > 1e-9)),
  );
  const pierce = Object.values(kits).some((k) => k.skill?.pierce);
  const genericGrow = genericSummons.some((r) => r.owner && r.owner.kind === 'bond' && (r.act.atkPerLayer > 0 || r.act.aspdPerLayer > 0));
  const data = JSON.stringify({ summons: rules.summons, winds: rules.winds, ammo, generic, kits, ...(genericGrow ? { genericGrow: true } : {}), ...(pierce ? { pierce: PIERCE_GRID } : {}) }, null, 2);
  return `// 由 Stronghold-Protocol-Editor 生成，请不要手动修改；要改请回到编辑器里修改工程。
// 战斗开始时：达到盟约档位的玩家放召唤物、刮寒风；成员技能期间每消耗1发弹药触发的效果。
const RULES = ${data};

export default function setup(sp) {
  sp.content.register({
    install(battle) {
      /** 放到场上的召唤物：{ unit, ps, token, skill, pool }（pool：弹药条里的弹药） */
      const placed = [];
      /** 随层数提升属性的召唤物：{ unit, ps, rule } */
      const growing = [];
      /** 叠过攻击力的成员：增益的 key */
      const boosted = new Set();

      // 积木写的、下面这几段以外的效果：通用解释器（src/core/rules/runtimeBattle.js）。
      // 它放的召唤物和盟约的「战斗开始时出现召唤物」一样：带技能和攻击倍率、随层数成长、有自己的弹药条
      if (RULES.generic.length) {
        installRules(battle, RULES, {
          spawn(ps, act) {
            const cfg = RULES.kits[act.token] || null;
            const st = { unit: null, ps, token: act.token, skill: cfg && cfg.skill, pool: 0 };
            return { st, opts: cfg ? { kit: kitFor(cfg, st) } : null };
          },
          onSummon(ps, act, u, extra, rule) {
            const st = extra.st;
            const owner = (rule && rule.owner) || {};
            // 「本盟约任意成员」的开启条件只对盟约的效果有意义；策略、特质放的召唤物看自己
            const ref = owner.kind === 'bond' ? { bond: owner.bond, core: !!owner.core } : null;
            st.unit = u;
            placed.push(st);
            if (st.skill && u.skill) watchTrigger(battle, st, ref);
            if (ref && (act.atkPerLayer > 0 || act.aspdPerLayer > 0)) {
              const g = { unit: u, ps, rule: { bond: ref.bond, grow: { atk: act.atkPerLayer || 0, aspd: act.aspdPerLayer || 0 } } };
              growing.push(g);
              grow(battle, g);
            }
          },
          refill(u, n) {
            for (const st of placed) {
              if (st.unit !== u || !st.skill || st.skill.kind !== 'ammo') continue;
              addPool(st, n);
              return true;
            }
            return false;
          },
        });
      }

      battle.on('battleStart', () => {
        for (const ps of battle.players) {
          for (const rule of RULES.summons) {
            if (tierOf(ps, rule.bond) < rule.tier) continue;
            let left = rule.count;
            const tiles = rule.place === 'left' ? leftTiles(battle, ps, rule.ranged) : tilesFor(battle, ps, rule.ranged);
            for (const tile of tiles) {
              if (left <= 0) break;
              const cfg = RULES.kits[rule.token] || null;
              const st = { unit: null, ps, token: rule.token, skill: cfg && cfg.skill, pool: 0 };
              const opts = { dir: ps.dir };
              if (cfg) opts.kit = kitFor(cfg, st);
              const u = battle.spawnToken(ps.playerId, rule.token, tile[0], tile[1], opts);
              if (!u) continue;
              left--;
              st.unit = u;
              placed.push(st);
              if (st.skill && u.skill) watchTrigger(battle, st, rule);
              if (rule.grow) {
                const g = { unit: u, ps, rule };
                growing.push(g);
                grow(battle, g);
              }
            }
          }
          for (const rule of RULES.winds) {
            if (tierOf(ps, rule.bond) < rule.tier) continue;
            const gust = () => {
              if (battle.finished) return;
              let n = 0;
              for (const e of battle.enemies) {
                if (!e.alive || e.hidden) continue;
                if (battle.applyStatus(e, 'cold', { duration: rule.duration, source: null })) n++;
              }
              const R = battle.rect;
              battle.fx('coldWind', { x: (R.c0 + R.c1) / 2, y: (R.r0 + R.r1) / 2, playerId: ps.playerId, n, duration: rule.duration });
            };
            battle.after(rule.interval, () => {
              gust();
              battle.every(rule.interval, gust);
            });
          }
        }
      }, { once: true });

      if (RULES.summons.some((r) => r.grow) || RULES.genericGrow) {
        battle.on('bondLayersChanged', ({ playerId, bondId }) => {
          for (const g of growing) if (g.ps.playerId === playerId && g.rule.bond === bondId && g.unit.alive) grow(battle, g);
        });
      }

      const pooled = Object.values(RULES.kits).some((k) => k.skill && k.skill.kind === 'ammo');
      if (RULES.ammo.length || pooled) {
        battle.on('ammoUsed', ({ unit }) => {
          if (!unit) return;
          if (unit.kind === 'token') {
            // 召唤物自己的技能打出一次攻击：从弹药条里扣掉这次攻击的弹药
            for (const st of placed) if (st.unit === unit && st.skill) st.pool = Math.max(0, st.pool - st.skill.perAttack);
            return;
          }
          if (unit.kind !== 'op') return;
          const ps = playerOf(battle, unit.ownerId);
          if (!ps) return;
          RULES.ammo.forEach((rule, i) => {
            if (tierOf(ps, rule.bond) < rule.tier || !hasBond(unit, rule, ps)) return;
            if (rule.refill) {
              for (const st of placed) {
                if (st.ps !== ps || st.token !== rule.refill.token || !st.unit.alive) continue;
                if (rule.refill.ammo > 0 && st.skill && st.skill.kind === 'ammo') addPool(st, rule.refill.ammo);
                if (rule.refill.sp > 0 && st.unit.skill) st.unit.skill.gainSp(rule.refill.sp, 'bond');
              }
            }
            if (rule.atk) {
              const key = 'sp-editor:ammoAtk:' + i + ':' + unit.id;
              for (const m of membersOf(battle, ps, rule)) {
                if (m === unit) continue;
                const b = m.findBuff(key);
                if (b) {
                  if (!rule.atk.maxStacks || b.stacks < rule.atk.maxStacks) {
                    b.stacks++;
                    m.markDirty();
                  }
                } else {
                  battle.addBuff(m, { key, source: unit, mods: { atkPct: rule.atk.value }, refresh: 'stack', maxStacks: rule.atk.maxStacks || 100000 });
                }
                boosted.add(key);
              }
            }
          });
        });
      }

      if (RULES.ammo.some((r) => r.gain)) {
        // 成员开启弹药型技能：弹药量按比例增加（向下取整，至少不变）。优先级排在别的开技能效果之后，和官方拉特兰一样
        battle.on('skillStart', ({ unit, skill }) => {
          if (!unit || unit.kind !== 'op' || !skill || skill.kind !== 'ammo' || !(skill.ammoLeft > 0)) return;
          const ps = playerOf(battle, unit.ownerId);
          if (!ps) return;
          let mul = 1;
          for (const rule of RULES.ammo) {
            if (!rule.gain || tierOf(ps, rule.bond) < rule.tier || !hasBond(unit, rule, ps)) continue;
            mul += rule.gain.base + rule.gain.perLayer * layersOf(battle, ps, rule.bond);
          }
          const n = Math.floor(skill.ammoLeft * mul + 1e-9);
          if (Number.isFinite(n) && n > skill.ammoLeft) skill.addAmmo(n - skill.ammoLeft);
        }, { priority: -10 });
      }

      if (RULES.ammo.some((r) => r.atk)) {
        // 这名成员的技能结束：其他成员身上因为它叠的攻击力一起去掉
        battle.on('skillEnd', ({ unit }) => {
          if (!unit || unit.kind !== 'op') return;
          RULES.ammo.forEach((rule, i) => {
            const key = 'sp-editor:ammoAtk:' + i + ':' + unit.id;
            if (!boosted.has(key)) return;
            boosted.delete(key);
            for (const m of battle.allyUnits) if (m.findBuff(key)) battle.removeBuff(m, key);
          });
        });
      }
    },
  });
}

/** 这个玩家的盟约达到第几档（没激活是 0）。 */
function tierOf(ps, bond) {
  const b = ps.bonds && ps.bonds[bond];
  return b && b.active ? Math.max(1, Math.floor(Number(b.tier) || 1)) : 0;
}

function playerOf(battle, playerId) {
  for (const ps of battle.players) if (ps.playerId === playerId) return ps;
  return null;
}

/** 干员是不是这个盟约的成员：自己的盟约，或者核心盟约在「调和」激活时（和原版一样）。 */
function hasBond(u, rule, ps) {
  const def = u.def || {};
  const list = Array.isArray(def.bonds) ? def.bonds : def.raw && Array.isArray(def.raw.bonds) ? def.raw.bonds : [];
  if (list.indexOf(rule.bond) >= 0) return true;
  return !!rule.core && list.indexOf('maniShip') >= 0 && tierOf(ps, 'maniShip') > 0;
}

/** 这名玩家场上活着的盟约成员。 */
function membersOf(battle, ps, rule) {
  return battle.allyUnits.filter((u) => u.kind === 'op' && u.ownerId === ps.playerId && u.alive && u.deployed && !u.hidden && hasBond(u, rule, ps));
}

/** 这名玩家这个盟约的层数（原版算好的有效层数）。 */
function layersOf(battle, ps, bond) {
  const b = ps.bonds && ps.bonds[bond];
  const raw = typeof battle.effectiveBondLayers === 'function' ? battle.effectiveBondLayers(ps.playerId, bond) : b && b.layers;
  return Math.max(0, Number(raw) || 0);
}

/** 随层数提升属性：每层攻击力 +atk、攻击速度 +aspd。 */
function grow(battle, g) {
  const layers = layersOf(battle, g.ps, g.rule.bond);
  battle.addBuff(g.unit, { key: 'sp-editor:grow', mods: { atkPct: g.rule.grow.atk * layers, aspd: g.rule.grow.aspd * layers }, persist: true, refresh: 'replace' });
}

/**
 * 召唤物出场时交给引擎的 kit：普通攻击倍率（profile 覆盖）和技能（SkillSpec）。
 * 开启条件不用引擎的「普通攻击前检查」：trigger.allies 加一个达不到的血量线让它永远不成立，
 * 真正的条件在 watchTrigger 里用触发范围（引擎每帧检查）。
 */
function kitFor(cfg, st) {
  const kit = { trait: { atkScale: cfg.atkScale } };
  const k = cfg.skill;
  if (!k) return kit;
  const spec = {
    kind: k.kind,
    spCost: k.spCost,
    initSp: k.initSp,
    spType: 'time',
    heal: false,
    trigger: { rule: 'DEFAULT', allies: true, hpAtMost: 1e-9 },
    mods: k.mods,
    attack: { atkScale: k.attack.atkScale, dmgType: k.attack.dmgType },
  };
  if (k.kind === 'duration') spec.duration = k.duration;
  else {
    spec.ammo = 1;
    // 每次开启装填 k.ammo 发；技能能打的次数 = 弹药条里的弹药 ÷ 每次攻击消耗的弹药
    spec.onStart = (ctx) => {
      st.pool += k.ammo;
      ctx.skill.ammoLeft = Math.max(1, Math.floor(st.pool / k.perAttack));
    };
  }
  if (k.pierce) spec.targeting = { rangeGrid: RULES.pierce, allInRange: true, canHitFly: true, noRangeExtend: true };
  kit.skill = spec;
  return kit;
}

/** 技能的开启条件：自己（或盟约任意成员）的攻击范围内有敌人；弹药型技能还要弹药够打一次。rule 为空时（策略、特质放的）只看自己。 */
function watchTrigger(battle, st, rule) {
  const k = st.skill;
  st.unit.skill.addTriggerRange(() => {
    if (k.kind === 'ammo' && st.pool + k.ammo < k.perAttack) return [];
    return k.trigger === 'members' && rule ? membersOf(battle, st.ps, rule) : [st.unit];
  });
}

/** 给召唤物的弹药条补 n 发：技能正在打时，多出来的弹药够几次攻击就加几次（弹药条跟着变长）。 */
function addPool(st, n) {
  st.pool += n;
  const sk = st.unit.skill;
  if (sk && sk.active) {
    const want = Math.floor(st.pool / st.skill.perAttack);
    if (want > sk.ammoLeft) sk.addAmmo(want - sk.ammoLeft);
  }
}

/** 这名玩家半场的列（多人时只用自己那一半）。 */
function halfCols(battle, ps) {
  const R = battle.rect;
  let c0 = R.c0;
  let c1 = R.c1;
  if (battle.players.length > 1) {
    if (ps.half === 'R') c0 = Math.max(c0, 11);
    else c1 = Math.min(c1, 10);
  }
  return [c0, c1];
}

/** 这名玩家半场里召唤物能站的格子，离自己的干员近的在前。 */
function tilesFor(battle, ps, ranged) {
  const R = battle.rect;
  const [c0, c1] = halfCols(battle, ps);
  const mine = battle.allyUnits.filter((u) => u.kind === 'op' && u.ownerId === ps.playerId && u.alive);
  const cr = mine.length ? mine.reduce((s, u) => s + u.tileR, 0) / mine.length : (R.r0 + R.r1) / 2;
  const cc = mine.length ? mine.reduce((s, u) => s + u.tileC, 0) / mine.length : (c0 + c1) / 2;
  const out = [];
  for (let r = R.r0; r <= R.r1; r++) {
    for (let c = c0; c <= c1; c++) {
      if (battle.grid.canStand(r, c, { ranged })) out.push([r, c, (r - cr) * (r - cr) + (c - cc) * (c - cc)]);
    }
  }
  out.sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1]);
  return out.slice(0, 64);
}

/**
 * 最左边一列的中间几排：玩家自己看到的左边（镜像的玩家是战场的右边），从中间的行往外；
 * 先用玩家自己能部署的格子，没有能站的再用半场里的其他格子。
 */
function leftTiles(battle, ps, ranged) {
  const R = battle.rect;
  const [c0, c1] = halfCols(battle, ps);
  const cols = [];
  for (let c = c0; c <= c1; c++) cols.push(c);
  if (ps.mirror) cols.reverse();
  const own = [];
  const rest = [];
  // 「中间几排」按玩家自己的棋盘算（Boss 场的战场还有手牌行）
  let lo = Infinity;
  let hi = -Infinity;
  for (let r = R.r0; r <= R.r1; r++) {
    for (const c of cols) {
      const mine = battle.onOwnBoard(ps, r, c);
      if (mine) {
        lo = Math.min(lo, r);
        hi = Math.max(hi, r);
      }
      if (battle.grid.canStand(r, c, { ranged })) (mine ? own : rest).push([r, c]);
    }
  }
  const mid = lo <= hi ? (lo + hi) / 2 : (R.r0 + R.r1) / 2;
  const order = (a, b) => cols.indexOf(a[1]) - cols.indexOf(b[1]) || Math.abs(a[0] - mid) - Math.abs(b[0] - mid) || a[0] - b[0];
  return own.sort(order).concat(rest.sort(order)).slice(0, 64);
}
${generic.length ? '\n' + installRules.toString() + '\n' : ''}`;
}

/**
 * 备战的通用解释器（meta/index.js）：注册一个 global 处理器。
 * @param {string} pluginId @param {any[]} prep lower.js 的 prep 规则
 */
export function metaScript(pluginId, prep) {
  const data = JSON.stringify({ prep }, null, 2);
  return `// 由 Stronghold-Protocol-Editor 生成，请不要手动修改；要改请回到编辑器里修改工程。
// 备战阶段的效果：积木写的、原版 DSL 和官方特质做不到的那些（每名玩家、每个时机都会调用，自己看盟约档位、策略、干员）。
const RULES = ${data};

export default function setup(sp) {
  sp.meta.register(${JSON.stringify(`global:${pluginId}`)}, prepHandler(RULES));
}

${prepHandler.toString()}
`;
}
