// 原版的数据和 DSL 无法实现的战斗效果，用一段很小的脚本（原版的“脚本（沙箱）”插件）实现：
//   - 战斗开始时，盟约达到指定档位的玩家在自己的半场放置召唤物（每名玩家各放一份，而非每名成员各放一份）；
//     可以放在离干员最近的空位，或者地图最左侧（地图外、不占部署格，见 runtimeBattle.js edgeTiles）；属性可以随盟约层数提升
//   - 召唤物的普通攻击倍率和技能：出场时把 kit（SkillSpec）交给原版引擎（battle.spawnToken 的 kit 选项）
//   - 寒风：每隔几秒，场上所有敌人进入寒冷（再次寒冷会冻结，与官方谢拉格的寒风相同，使用官方的寒风特效）
//   - 成员技能期间每消耗1发弹药（原版的 ammoUsed）：为召唤物填充弹药、回复技力；其他成员攻击力提升，直到该成员的技能结束
//   - 成员开启弹药型技能时（原版的 skillStart）：弹药量 ×(1 + 基础 + 每层 × 层数)，与官方拉特兰 3 人档的算法相同
//
// 脚本内容全部由编辑器按规则生成，规则写在开头的 RULES 中。原版在沙箱中运行脚本，脚本不能读取文件、联网或获取随机数。
// 原版要求：插件类型为 script，权限 sim.code，入口 entry.sim；服务器用 --scripts sandbox 启动（编辑器启动游戏时即如此）。
// 原版给每个插件每场战斗 8000 次执行预算（钩子、计时器、技能回调和引擎动作都计入），因此：
//   - 每种事件只注册一个钩子；叠加攻击力时，已有的增益直接加层（不计引擎动作）
//   - 技能的开启条件使用引擎每帧检查的触发范围（addTriggerRange），不用计时器轮询

import { PIERCE_GRID } from './summons.js';
import { installRules, edgeTiles } from './rules/runtimeBattle.js';
import { battleHandlersSource } from './rules/battle/index.js';
import { prepHandler } from './rules/runtimePrep.js';
import { prepHandlersSource } from './rules/prep/index.js';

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
  // 只带上出场的召唤物所需的 kit
  const generic = rules.generic ?? [];
  // 积木（通用解释器）放置的召唤物也带上自身的 kit：技能、攻击倍率
  const genericSummons = generic.filter((r) => r.act && r.act.t === 'summon');
  const used = new Set([...rules.summons.map((r) => r.token), ...genericSummons.map((r) => r.act.token)]);
  const kits = Object.fromEntries(
    Object.entries(rules.kits ?? {}).filter(([id, k]) => used.has(id) && (k.skill || Math.abs(k.atkScale - 1) > 1e-9)),
  );
  const pierce = Object.values(kits).some((k) => k.skill?.pierce);
  const genericGrow = genericSummons.some((r) => r.owner && r.owner.kind === 'bond' && (r.act.atkPerLayer > 0 || r.act.aspdPerLayer > 0));
  const data = JSON.stringify({ summons: rules.summons, winds: rules.winds, ammo, generic, kits, ...(genericGrow ? { genericGrow: true } : {}), ...(pierce ? { pierce: PIERCE_GRID } : {}) }, null, 2);
  return `// 由 Stronghold-Protocol-Editor 生成，请不要手动修改；要改请回到编辑器里修改工程。
// 战斗开始时：达到盟约档位的玩家放置召唤物、触发寒风；成员技能期间每消耗1发弹药时触发的效果。
const RULES = ${data};

export default function setup(sp) {
  sp.content.register({
    install(battle) {
      /** 场上的召唤物：{ unit, ps, token, skill, pool }（pool：弹药条中的弹药） */
      const placed = [];
      /** 随层数提升属性的召唤物：{ unit, ps, rule } */
      const growing = [];
      /** 叠加过攻击力的成员：增益的 key */
      const boosted = new Set();

      // 积木写的、下列各段以外的效果：通用解释器（src/core/rules/runtimeBattle.js）。
      // 其放置的召唤物与盟约的“战斗开始时出现召唤物”相同：带技能和攻击倍率、随层数成长、有自身的弹药条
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
            // “本盟约任意成员”的开启条件只对盟约的效果有意义；策略、特质放置的召唤物只看自身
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
            const tiles = rule.place === 'left' ? edgeTiles(battle, ps) : tilesFor(battle, ps, rule.ranged);
            for (const tile of tiles) {
              if (left <= 0) break;
              const cfg = RULES.kits[rule.token] || null;
              const st = { unit: null, ps, token: rule.token, skill: cfg && cfg.skill, pool: 0 };
              const opts = { dir: ps.dir };
              // 敌人无法攻击地图外侧的召唤物
              if (tile[3] === true) opts.untargetable = true;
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
            // 召唤物自身的技能发动一次攻击：从弹药条中扣除本次攻击的弹药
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
        // 成员开启弹药型技能：弹药量按比例增加（向下取整，至少保持不变）。优先级排在其他开启技能效果之后，与官方拉特兰相同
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
        // 该成员的技能结束：其他成员身上由其叠加的攻击力一并移除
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

/** 该玩家的盟约达到的档位（未激活为 0）。 */
function tierOf(ps, bond) {
  const b = ps.bonds && ps.bonds[bond];
  return b && b.active ? Math.max(1, Math.floor(Number(b.tier) || 1)) : 0;
}

function playerOf(battle, playerId) {
  for (const ps of battle.players) if (ps.playerId === playerId) return ps;
  return null;
}

/** 干员是否为该盟约的成员：自身的盟约，或核心盟约在“调和”激活时（与原版相同）。 */
function hasBond(u, rule, ps) {
  const def = u.def || {};
  const list = Array.isArray(def.bonds) ? def.bonds : def.raw && Array.isArray(def.raw.bonds) ? def.raw.bonds : [];
  if (list.indexOf(rule.bond) >= 0) return true;
  return !!rule.core && list.indexOf('maniShip') >= 0 && tierOf(ps, 'maniShip') > 0;
}

/** 该玩家场上存活的盟约成员。 */
function membersOf(battle, ps, rule) {
  return battle.allyUnits.filter((u) => u.kind === 'op' && u.ownerId === ps.playerId && u.alive && u.deployed && !u.hidden && hasBond(u, rule, ps));
}

/** 该玩家该盟约的层数（原版计算好的有效层数）。 */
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
 * 开启条件不使用引擎的“普通攻击前检查”：trigger.allies 加一个无法达到的血量线，使其永远不成立，
 * 实际条件在 watchTrigger 中用触发范围（引擎每帧检查）判断。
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
    // 每次开启装填 k.ammo 发；技能可攻击的次数 = 弹药条中的弹药 ÷ 每次攻击消耗的弹药
    spec.onStart = (ctx) => {
      st.pool += k.ammo;
      ctx.skill.ammoLeft = Math.max(1, Math.floor(st.pool / k.perAttack));
    };
  }
  if (k.pierce) spec.targeting = { rangeGrid: RULES.pierce, allInRange: true, canHitFly: true, noRangeExtend: true };
  kit.skill = spec;
  return kit;
}

/** 技能的开启条件：自身（或盟约任意成员）的攻击范围内有敌人；弹药型技能还需要弹药足够攻击一次。rule 为空时（策略、特质放置的）只看自身。 */
function watchTrigger(battle, st, rule) {
  const k = st.skill;
  st.unit.skill.addTriggerRange(() => {
    if (k.kind === 'ammo' && st.pool + k.ammo < k.perAttack) return [];
    return k.trigger === 'members' && rule ? membersOf(battle, st.ps, rule) : [st.unit];
  });
}

/** 为召唤物的弹药条补充 n 发：技能正在发动时，多出的弹药够几次攻击就增加几次（弹药条随之变长）。 */
function addPool(st, n) {
  st.pool += n;
  const sk = st.unit.skill;
  if (sk && sk.active) {
    const want = Math.floor(st.pool / st.skill.perAttack);
    if (want > sk.ammoLeft) sk.addAmmo(want - sk.ammoLeft);
  }
}

/** 该玩家半场的列（多人时只使用自己的半场）。 */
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

/** 该玩家半场中召唤物可站立的格子，离自己干员近的排在前面。 */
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


${edgeTiles.toString()}
${generic.length ? '\n' + battleHandlersSource(generic) + '\n\n' + installRules.toString() + '\n' : ''}`;
}

/**
 * 备战的通用解释器（meta/index.js）：注册一个 global 处理器。
 * @param {string} pluginId @param {any[]} prep lower.js 的 prep 规则
 */
export function metaScript(pluginId, prep) {
  const data = JSON.stringify({ prep }, null, 2);
  return `// 由 Stronghold-Protocol-Editor 生成，请不要手动修改；要改请回到编辑器里修改工程。
// 备战阶段的效果：积木写的、原版 DSL 和官方特质无法实现的效果（每名玩家、每个时机都会调用，自行判断盟约档位、策略、干员）。
const RULES = ${data};

export default function setup(sp) {
  sp.meta.register(${JSON.stringify(`global:${pluginId}`)}, prepHandler(RULES));
}

${prepHandlersSource(prep)}

${prepHandler.toString()}
`;
}
