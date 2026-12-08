// 原版的数据和 DSL 做不到的战斗效果，用一段很小的脚本（原版的「脚本（沙箱）」插件）实现：
//   - 战斗开始时，新盟约达到某一档的玩家，在自己的半场放召唤物（每个玩家各放各的，不是每个成员放一个）
//   - 寒风：每隔几秒，场上所有敌人进入寒冷（再次寒冷会冻结，和官方谢拉格的寒风一样，用官方的寒风特效）
//
// 脚本的内容全部由编辑器按规则生成，规则写在开头的 RULES 里。原版在沙箱里运行它，不能读文件、联网或拿到随机数。
// 原版要求：插件类型是 script，权限 sim.code，入口 entry.sim；服务器用 --scripts sandbox 启动（编辑器启动游戏时就是这样）。

/**
 * @typedef {{ bond: string, tier: number, token: string, count: number, ranged: boolean }} SummonRule
 * @typedef {{ bond: string, tier: number, interval: number, duration: number }} WindRule
 */

/**
 * @param {{ summons: SummonRule[], winds: WindRule[] }} rules
 * @returns {string} sim/index.js 的内容
 */
export function simScript(rules) {
  const data = JSON.stringify({ summons: rules.summons, winds: rules.winds }, null, 2);
  return `// 由 Stronghold-Protocol-Editor 生成，请不要手动修改；要改请回到编辑器里修改工程。
// 战斗开始时：达到新盟约档位的玩家放召唤物、刮寒风。
const RULES = ${data};

export default function setup(sp) {
  sp.content.register({
    install(battle) {
      battle.on('battleStart', () => {
        for (const ps of battle.players) {
          for (const rule of RULES.summons) {
            if (tierOf(ps, rule.bond) < rule.tier) continue;
            let left = rule.count;
            for (const tile of tilesFor(battle, ps, rule.ranged)) {
              if (left <= 0) break;
              if (battle.spawnToken(ps.playerId, rule.token, tile[0], tile[1], { dir: ps.dir })) left--;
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
    },
  });
}

/** 这个玩家的盟约达到第几档（没激活是 0）。 */
function tierOf(ps, bond) {
  const b = ps.bonds && ps.bonds[bond];
  return b && b.active ? Math.max(1, Math.floor(Number(b.tier) || 1)) : 0;
}

/** 这个玩家半场里召唤物能站的格子，离自己的干员近的在前。 */
function tilesFor(battle, ps, ranged) {
  const R = battle.rect;
  let c0 = R.c0;
  let c1 = R.c1;
  if (battle.players.length > 1) {
    if (ps.half === 'R') c0 = Math.max(c0, 11);
    else c1 = Math.min(c1, 10);
  }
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
`;
}
