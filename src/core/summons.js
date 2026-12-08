// 新召唤物：工程里的样子 → 原版插件里的一条 tokens 记录（浏览器和服务器共用，不读文件）。
//
// 原版的召唤物行为是按召唤物 id 手写的（server/sim/content/tokens.js），新 id 拿不到特殊行为，
// 只按记录里的属性、攻击范围和攻击方式正常战斗。所以这里只让用户选「攻击方式」和属性，不假装能复制官方召唤物的技能。
// 召唤物自己不会出场：要由新盟约的效果（战斗开始时出现）放到场上，见 bonds.js 和 script.js。

/**
 * @typedef {{ key: string, name: string, desc: string, style: string,
 *   stats: { maxHp: number, atk: number, def: number, res: number, blockCnt: number, bat: number },
 *   look: { ref?: string, png?: string } | null }} NewSummon
 */

/** 攻击方式：决定站位、攻击范围、伤害类型。rangeGrid 是朝右时的 [行, 列] 偏移。 */
export const ATTACK_STYLES = Object.freeze({
  melee: {
    label: '近战：阻挡并攻击面前的敌人',
    record: { position: 'MELEE', attackKind: 'melee', projectile: 'none', canHitFly: false, dmgType: 'phys', rangeGrid: [[0, 0], [0, 1]] },
    ranged: false,
  },
  ranged: {
    label: '远程：物理射击，能打飞行敌人',
    record: { position: 'RANGED', attackKind: 'ranged', projectile: 'arrow', canHitFly: true, dmgType: 'phys', rangeGrid: grid(-1, 1, 0, 3) },
    ranged: true,
  },
  arts: {
    label: '远程：法术攻击，能打飞行敌人',
    record: { position: 'RANGED', attackKind: 'ranged', projectile: 'bolt', canHitFly: true, dmgType: 'arts', rangeGrid: grid(-1, 1, 0, 3) },
    ranged: true,
  },
  wall: {
    label: '不攻击：只用来阻挡敌人',
    record: { position: 'MELEE', attackKind: 'melee', projectile: 'none', canHitFly: false, dmgType: 'phys', rangeGrid: [[0, 0]] },
    ranged: false,
    noAttack: true,
  },
});

function grid(r0, r1, c0, c1) {
  const out = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push([r, c]);
  return out;
}

/** 属性：名字、范围、默认值。范围在原版的数值界限以内。 */
export const SUMMON_STATS = Object.freeze({
  maxHp: { label: '生命上限', min: 1, max: 50000, step: 100, value: 3000 },
  atk: { label: '攻击力', min: 0, max: 5000, step: 10, value: 300 },
  def: { label: '防御力', min: 0, max: 3000, step: 10, value: 200 },
  res: { label: '法术抗性', min: 0, max: 100, step: 5, value: 0 },
  blockCnt: { label: '阻挡数', min: 0, max: 4, step: 1, value: 1 },
  bat: { label: '攻击间隔（秒）', min: 0.2, max: 10, step: 0.1, value: 1.2 },
});

const KEY_RE = /^[a-z0-9]{1,12}$/;

/** 插件里这个召唤物的记录 id。 */
export function summonRecordId(pluginId, key) {
  return `token_x_${String(pluginId).replace(/-/g, '_')}_${key}`;
}

/** @param {NewSummon[]} existing @param {Partial<NewSummon>} [init] */
export function newSummon(existing, init = {}) {
  let n = existing.length + 1;
  const taken = new Set(existing.map((s) => s.key));
  while (taken.has(`s${n}`)) n++;
  return normalizeSummon({ key: `s${n}`, name: '新召唤物', desc: '', style: 'melee', stats: {}, look: null, ...init });
}

/** 整理成规整的形状：不认识的攻击方式退回近战，属性夹在范围里。 */
export function normalizeSummon(s) {
  const stats = {};
  for (const [k, def] of Object.entries(SUMMON_STATS)) {
    const v = Number(s.stats?.[k]);
    stats[k] = Number.isFinite(v) ? Math.min(def.max, Math.max(def.min, k === 'bat' ? Math.round(v * 100) / 100 : Math.round(v))) : def.value;
  }
  const style = ATTACK_STYLES[s.style] ? s.style : 'melee';
  if (ATTACK_STYLES[style].noAttack) stats.atk = 0;
  return {
    key: KEY_RE.test(String(s.key)) ? String(s.key) : 's1',
    name: String(s.name ?? '').slice(0, 24),
    desc: String(s.desc ?? '').slice(0, 500),
    style,
    stats,
    look: s.look && (typeof s.look.ref === 'string' || typeof s.look.png === 'string') ? (s.look.ref ? { ref: s.look.ref } : { png: s.look.png }) : null,
  };
}

/**
 * @param {NewSummon} s
 * @param {{ looks: Record<string, unknown> }} ctx looks：原版美术清单里的召唤物外观
 */
export function checkSummon(s, ctx) {
  const problems = [];
  const warnings = [];
  const at = (section, message) => ({ summon: s.key, section, message });
  if (!s.name.trim()) problems.push(at('basic', '召唤物还没有名字。'));
  if (!s.look) warnings.push(at('look', '还没有选外观：游戏里会显示成没有图片的占位方块。'));
  else if (s.look.ref && !ctx.looks[s.look.ref]) warnings.push(at('look', `这份原版里没有召唤物外观「${s.look.ref}」，游戏里会显示成占位方块。`));
  if (s.look?.png && s.look.png.length > (512 * 1024 * 4) / 3 + 8) problems.push(at('look', '图片太大了，请换一张 512 KB 以内的 PNG。'));
  return { problems, warnings };
}

/** 召唤物的说明文字：用户没写时按属性生成。 */
export function summonDesc(s) {
  if (s.desc.trim()) return s.desc.trim();
  const style = ATTACK_STYLES[s.style];
  return style.noAttack ? `不攻击，阻挡${s.stats.blockCnt}名敌人` : `${style.label.split('：')[1]}`;
}

/**
 * 工程里所有新召唤物 → 记录、外观。
 * @param {{ pluginId: string, summons?: NewSummon[] }} project
 * @param {{ looks: Record<string, unknown> }} tables
 */
export function buildSummons(project, tables) {
  const entries = [];
  const looks = {};
  const pngs = {};
  const problems = [];
  const warnings = [];
  for (const s of project.summons ?? []) {
    const check = checkSummon(s, tables);
    problems.push(...check.problems);
    warnings.push(...check.warnings);
    if (check.problems.length) continue;
    const id = summonRecordId(project.pluginId, s.key);
    const style = ATTACK_STYLES[s.style];
    // 官方外观：记录直接指向官方的模型和头像；上传的图片：记录指向自己，插件的 assets.tokens 给图片
    const art = s.look?.ref && tables.looks[s.look.ref] ? s.look.ref : id;
    const desc = summonDesc(s);
    entries.push({
      file: 'tokens',
      id,
      value: {
        tokenId: id,
        kind: 'summon',
        name: s.name,
        appellation: '',
        desc,
        descRaw: desc,
        profession: 'TOKEN',
        subProfessionId: 'notchar1',
        displayType: 'DEFAULT',
        placeable: false,
        ownerRange: false,
        owners: [],
        ...structuredClone(style.record),
        stats: {
          maxHp: s.stats.maxHp,
          atk: style.noAttack ? 0 : s.stats.atk,
          def: s.stats.def,
          res: s.stats.res,
          cost: 0,
          blockCnt: s.stats.blockCnt,
          bat: s.stats.bat,
          aspd: 100,
          respawnTime: 0,
          spRecovery: 1,
          hpRecoveryPerSec: 0,
          moveSpeed: 1,
          tauntLevel: 0,
          massLevel: 0,
          deployLimit: 3,
          deckStack: 0,
        },
        skill: null,
        deployLimit: 3,
        count: null,
        abnormal: [],
        assets: { avatar: art, spine: art },
      },
    });
    if (s.look?.png) {
      const rel = `assets/summons/${s.key}.png`;
      looks[id] = { avatar: rel };
      pngs[rel] = s.look.png;
    }
  }
  return { entries, looks, pngs, problems, warnings };
}

/** 在工程里新建 / 修改 / 删除新召唤物。 */
export function addSummon(project, init) {
  const list = project.summons ?? [];
  const s = newSummon(list, init);
  return { project: { ...project, summons: [...list, s], updatedAt: new Date().toISOString() }, summon: s };
}
export function updateSummon(project, key, patch) {
  const list = project.summons ?? [];
  const i = list.findIndex((s) => s.key === key);
  if (i < 0) throw new Error('找不到这个新召唤物。');
  const next = normalizeSummon({ ...list[i], ...patch, stats: { ...list[i].stats, ...(patch.stats ?? {}) }, key });
  return { ...project, summons: list.map((s, j) => (j === i ? next : s)), updatedAt: new Date().toISOString() };
}
export function removeSummon(project, key) {
  return { ...project, summons: (project.summons ?? []).filter((s) => s.key !== key), updatedAt: new Date().toISOString() };
}
