// 新召唤物：工程中的形式 → 原版插件中的一条 tokens 记录（浏览器和服务器共用，不读取文件）。
//
// 原版的召唤物行为按召唤物 id 手写（server/sim/content/tokens.js），新 id 无法获得官方的特殊行为。
// 新召唤物按记录中的属性、攻击范围和攻击方式战斗；普通攻击的倍率和技能（技力、开启条件、弹药、穿透）
// 由生成的沙箱脚本在召唤物出场时交给原版引擎（spawnToken 的 kit），见 script.js。
// 召唤物不会自行出场：需要由盟约的效果（战斗开始时出现）放到场上，见 bonds.js 和 script.js。

/**
 * @typedef {{ name: string, kind: 'ammo' | 'duration', spCost: number, initSp: number, spPerSec: number, trigger: 'self' | 'members',
 *   ammo: number, perAttack: number, duration: number, atkPct: number, bat: number, attack: 'normal' | 'pierce', scale: number }} SummonSkill
 * @typedef {{ key: string, name: string, desc: string, style: string,
 *   stats: { maxHp: number, atk: number, def: number, res: number, blockCnt: number, bat: number }, atkScale: number,
 *   skill: SummonSkill | null, look: { ref?: string, png?: string } | null, range: SummonRange | null }} NewSummon
 * @typedef {{ cells: [number, number][], far: number[] }} SummonRange
 *   自定义的攻击范围（朝右时的 [行, 列] 偏移，均在 RANGE_VIEW 内）；far：这些行向右延伸到地图尽头。null = 攻击方式的默认范围
 */

/** 攻击方式：决定站位、攻击范围、伤害类型。rangeGrid 为朝右时的 [行, 列] 偏移。 */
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
  line: {
    label: '远程：物理射击前方一整行，能打飞行敌人（机枪）',
    record: { position: 'RANGED', attackKind: 'ranged', projectile: 'arrow', canHitFly: true, dmgType: 'phys', rangeGrid: grid(0, 0, 0, 9) },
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

/** 攻击范围编辑器中可绘制的格子（朝右时的行、列偏移），以及“延伸到地图尽头”所延伸到的列。 */
export const RANGE_VIEW = Object.freeze({ r0: -3, r1: 3, c0: -2, c1: 9 });
export const RANGE_FAR = 20;

/** 常用的攻击范围（编辑器中的按钮）。 */
export const RANGE_PRESETS = Object.freeze([
  { id: 'front', label: '面前一格', range: { cells: [[0, 0], [0, 1]], far: [] } },
  { id: 'ranged', label: '前方 3×4', range: { cells: grid(-1, 1, 0, 3), far: [] } },
  { id: 'row', label: '前方整行（到地图尽头）', range: { cells: grid(0, 0, 0, RANGE_VIEW.c1), far: [0] } },
  { id: 'rows3', label: '前方三行（到地图尽头）', range: { cells: grid(-1, 1, 0, RANGE_VIEW.c1), far: [-1, 0, 1] } },
  { id: 'around', label: '周围一圈', range: { cells: grid(-1, 1, -1, 1), far: [] } },
  { id: 'cross', label: '十字', range: { cells: [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-2, 0], [2, 0], [0, -2], [0, 2]], far: [] } },
]);

/** 整理自定义的攻击范围：去重、排序、去掉编辑器范围以外的格子；不是对象时为 null（使用攻击方式的默认范围）。 */
export function normalizeRange(r) {
  if (!r || typeof r !== 'object') return null;
  const V = RANGE_VIEW;
  const seen = new Set();
  const cells = [];
  for (const x of Array.isArray(r.cells) ? r.cells : []) {
    if (!Array.isArray(x)) continue;
    const [dr, dc] = x.map(Number);
    if (!Number.isInteger(dr) || !Number.isInteger(dc) || dr < V.r0 || dr > V.r1 || dc < V.c0 || dc > V.c1 || seen.has(`${dr},${dc}`)) continue;
    seen.add(`${dr},${dc}`);
    cells.push([dr, dc]);
  }
  cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const far = [...new Set((Array.isArray(r.far) ? r.far : []).map(Number).filter((dr) => Number.isInteger(dr) && dr >= V.r0 && dr <= V.r1))].sort((a, b) => a - b);
  return { cells, far };
}

/** 召唤物实际的攻击范围（原版记录的 rangeGrid）：自定义的格子加上向右延伸的行；未绘制时为攻击方式的默认范围。 */
export function rangeGrid(s) {
  if (!s.range) return structuredClone(ATTACK_STYLES[s.style]?.record.rangeGrid ?? [[0, 0]]);
  const out = s.range.cells.map(([r, c]) => [r, c]);
  for (const dr of s.range.far) for (let c = RANGE_VIEW.c1 + 1; c <= RANGE_FAR; c++) out.push([dr, c]);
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

/** 普通攻击的倍率（“攻击造成攻击力200%的物理伤害”）。 */
export const ATK_SCALE = Object.freeze({ label: '普通攻击的倍率', min: 0.1, max: 20, step: 0.1, value: 1 });

/** 召唤物技能的可调项。pct：数值为比例，界面上按百分比显示。 */
export const SKILL_FIELDS = Object.freeze({
  spCost: { label: '技力上限', min: 1, max: 200, step: 1, value: 50 },
  initSp: { label: '初始技力', min: 0, max: 200, step: 1, value: 0 },
  spPerSec: { label: '每秒自动回复技力', min: 0, max: 10, step: 0.1, value: 1 },
  ammo: { label: '每次开启装填的弹药', min: 1, max: 99, step: 1, value: 5 },
  perAttack: { label: '每次攻击消耗的弹药', min: 1, max: 50, step: 1, value: 1 },
  duration: { label: '持续时间（秒）', min: 1, max: 60, step: 1, value: 10 },
  atkPct: { label: '技能期间攻击力增加', min: 0, max: 10, step: 0.05, value: 0, pct: true, plus: true, hint: '在原攻击力上增加的百分比：100% 为攻击力变为原来的 2 倍，0% 为不变' },
  bat: { label: '技能期间的攻击间隔（秒，0 = 不变）', min: 0, max: 10, step: 0.1, value: 0 },
  scale: { label: '技能攻击的倍率', min: 0.1, max: 20, step: 0.1, value: 1, hint: '每次技能攻击的伤害占攻击力的百分比：200% 为攻击力的 2 倍伤害' },
});
export const SKILL_TRIGGERS = Object.freeze({
  self: '自己的攻击范围内有敌人时开启',
  members: '盟约的任意成员攻击范围内有敌人时开启',
});
export const SKILL_ATTACKS = Object.freeze({
  normal: '和普通攻击一样，打范围内的一个敌人',
  pierce: '子弹穿透前方一整行，打到这一行的所有敌人',
});
/** 技能攻击穿透的格子：朝右时自身所在行向前的 [行, 列] 偏移（足以覆盖两名玩家共用的整个战场）。 */
export const PIERCE_GRID = Object.freeze(grid(0, 0, 0, 20));

const KEY_RE = /^[a-z0-9]{1,12}$/;

/** 插件中该召唤物的记录 id。 */
export function summonRecordId(pluginId, key) {
  return `token_x_${String(pluginId).replace(/-/g, '_')}_${key}`;
}

/** @param {NewSummon[]} existing @param {Partial<NewSummon>} [init] */
export function newSummon(existing, init = {}) {
  let n = existing.length + 1;
  const taken = new Set(existing.map((s) => s.key));
  while (taken.has(`s${n}`)) n++;
  return normalizeSummon({ key: `s${n}`, name: '新召唤物', desc: '', style: 'melee', stats: {}, atkScale: 1, skill: null, look: null, range: null, ...init });
}

/** 新技能的默认值（弹药型：装填 5 发，每次攻击 1 发，打完结束）。 */
export function newSummonSkill(init = {}) {
  return normalizeSummonSkill({ name: '新技能', kind: 'ammo', trigger: 'self', attack: 'normal', ...init });
}

const clampTo = (def, v, round = false) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def.value;
  const x = Math.min(def.max, Math.max(def.min, n));
  return round ? Math.round(x) : Math.round(x * 100) / 100;
};

/** @returns {SummonSkill | null} */
export function normalizeSummonSkill(k) {
  if (!k || typeof k !== 'object') return null;
  const out = {
    name: String(k.name ?? '').slice(0, 24),
    kind: k.kind === 'duration' ? 'duration' : 'ammo',
    trigger: SKILL_TRIGGERS[k.trigger] ? k.trigger : 'self',
    attack: SKILL_ATTACKS[k.attack] ? k.attack : 'normal',
  };
  for (const [f, def] of Object.entries(SKILL_FIELDS)) out[f] = clampTo(def, k[f] ?? def.value, def.step === 1);
  return out;
}

/** 整理为规整的形式：无法识别的攻击方式退回近战，属性限制在范围内。 */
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
    atkScale: clampTo(ATK_SCALE, s.atkScale ?? 1),
    // 不攻击的召唤物没有技能
    skill: ATTACK_STYLES[style].noAttack ? null : normalizeSummonSkill(s.skill),
    look: s.look && (typeof s.look.ref === 'string' || typeof s.look.png === 'string') ? (s.look.ref ? { ref: s.look.ref } : { png: s.look.png }) : null,
    // 不攻击的召唤物没有攻击范围
    range: ATTACK_STYLES[style].noAttack ? null : normalizeRange(s.range),
  };
}

/**
 * 官方召唤物记录 → 新召唤物的属性、攻击方式和攻击范围（由作者在借用官方外观后选择读入，可以再改）。没有记录时为 null。
 * 攻击方式：攻击力为 0 时为“不攻击”；远程按伤害类型分为物理射击和法术攻击；其余为近战。
 * 攻击范围：照抄记录的 rangeGrid，超出编辑器范围（向右）的行记为“延伸到地图尽头”。
 * @param {any} rec 原版 tokens.json 中的一条记录
 * @returns {{ stats: NewSummon['stats'], style: string, range: SummonRange | null } | null}
 */
export function summonFromToken(rec) {
  if (!rec || typeof rec !== 'object' || !rec.stats || typeof rec.stats !== 'object') return null;
  const atk = Number(rec.stats.atk);
  const ranged = rec.attackKind === 'ranged' || rec.position === 'RANGED';
  const style = !(atk > 0) ? 'wall' : ranged ? (rec.dmgType === 'arts' ? 'arts' : 'ranged') : 'melee';
  const stats = normalizeSummon({ style, stats: rec.stats }).stats;
  if (style === 'wall') return { stats, style, range: null };
  const cells = (Array.isArray(rec.rangeGrid) ? rec.rangeGrid : []).filter((x) => Array.isArray(x));
  const far = [...new Set(cells.filter(([, c]) => Number(c) > RANGE_VIEW.c1).map(([r]) => Number(r)))];
  const range = normalizeRange({ cells, far });
  return { stats, style, range: range.cells.length ? range : null };
}

/**
 * @param {NewSummon} s
 * @param {{ looks: Record<string, unknown> }} ctx looks：原版美术清单中的召唤物外观
 */
export function checkSummon(s, ctx) {
  const problems = [];
  const warnings = [];
  const at = (section, message) => ({ summon: s.key, section, message });
  if (!s.name.trim()) problems.push(at('basic', '召唤物尚未命名。'));
  if (!s.look) warnings.push(at('look', '尚未选择外观，游戏中会显示为没有图片的占位方块。'));
  else if (s.look.ref && !ctx.looks[s.look.ref]) warnings.push(at('look', `这份原版中没有召唤物外观“${s.look.ref}”，游戏中会显示为占位方块。`));
  if (s.look?.png && s.look.png.length > (512 * 1024 * 4) / 3 + 8) problems.push(at('look', '图片过大，请换一张 512 KB 以内的 PNG。'));
  if (s.range && !s.range.cells.length && !s.range.far.length) warnings.push(at('range', '攻击范围为空，召唤物不会攻击，技能也不会自动开启。'));
  const k = s.skill;
  if (k) {
    if (!k.name.trim()) problems.push(at('skill', '技能尚未命名。'));
    if (k.initSp > k.spCost) warnings.push(at('skill', `初始技力（${k.initSp}）比技力上限（${k.spCost}）还高，出场即可开启技能。`));
    if (k.spPerSec === 0) warnings.push(at('skill', '技力不会自动回复，只能通过盟约效果回复（例如“成员每消耗1发弹药…回复技力”）。'));
    if (k.kind === 'ammo' && k.ammo < k.perAttack) {
      warnings.push(at('skill', `每次开启只装填 ${k.ammo} 发，不足一次攻击（${k.perAttack} 发），需要等盟约效果填充足够弹药后才会开启技能。`));
    }
    if (k.bat > 0 && k.bat < 0.1 * s.stats.bat) problems.push(at('skill', `技能期间的攻击间隔最短是平时的十分之一（${Math.round(s.stats.bat * 10) / 100} 秒）。`));
  }
  return { problems, warnings };
}

const pct = (v) => `${Math.round(v * 1000) / 10}%`;
const dmgName = (style) => (ATTACK_STYLES[style]?.record.dmgType === 'arts' ? '法术' : '物理');

/**
 * 技能的说明（官方写法）。
 * @param {NewSummon} s
 * @param {string | null} [bondName] 召唤它的盟约（“盟约的任意成员”写为【盟约名】干员）
 */
export function summonSkillText(s, bondName = null) {
  const k = s.skill;
  if (!k) return '';
  const parts = [];
  if (k.atkPct > 0) parts.push(`攻击力+${pct(k.atkPct)}`);
  if (k.bat > 0 && Math.abs(k.bat - s.stats.bat) > 1e-9) parts.push(`攻击间隔${k.bat > s.stats.bat ? '增大' : '缩短'}至${k.bat}秒`);
  if (k.attack === 'pierce') parts.push(`攻击穿透前方一整行的所有敌人，造成攻击力${pct(k.scale)}的${dmgName(s.style)}伤害`);
  else if (Math.abs(k.scale - 1) > 1e-9) parts.push(`攻击造成攻击力${pct(k.scale)}的${dmgName(s.style)}伤害`);
  const who = k.trigger === 'members' ? `${bondName ? `任意【${bondName}】干员` : '盟约的任意成员'}攻击范围内存在敌人时开启` : '攻击范围内存在敌人时开启';
  const sp = `技力0/${k.spCost}${k.initSp ? `（初始${k.initSp}）` : ''}，${k.spPerSec > 0 ? `每秒自动回复${k.spPerSec}点` : '不会自动回复'}，${who}`;
  const tail =
    k.kind === 'duration'
      ? `持续${k.duration}秒`
      : k.perAttack > 1
        ? `每次开启装填${k.ammo}发弹药，每次攻击消耗${k.perAttack}发，弹药不够一次攻击时结束（没用完和技能外填充的弹药会留到下次）`
        : `攻击装有${k.ammo}发弹药，打完后结束（技能外填充的弹药会留到下次）`;
  return `【${k.name}】${sp}。${parts.length ? `${parts.join('，')}。` : ''}${tail}`;
}

/** 召唤物的说明文字：用户未填写时按攻击方式、普通攻击倍率和技能生成。 */
export function summonDesc(s, bondName = null) {
  if (s.desc.trim()) return s.desc.trim();
  const style = ATTACK_STYLES[s.style];
  if (style.noAttack) return `不攻击，阻挡${s.stats.blockCnt}名敌人`;
  const base = style.label.split('：')[1];
  const lines = [Math.abs(s.atkScale - 1) > 1e-9 ? `${base}；攻击造成攻击力${pct(s.atkScale)}的${dmgName(s.style)}伤害` : base];
  if (s.skill) lines.push(summonSkillText(s, bondName));
  return lines.join('\n');
}

/**
 * 出场时交给原版引擎的 kit 配置（脚本据此拼出 SkillSpec）。
 * @param {NewSummon} s
 */
export function summonKit(s) {
  const k = s.skill;
  const skill = k
    ? {
        name: k.name,
        kind: k.kind,
        spCost: k.spCost,
        initSp: k.initSp,
        trigger: k.trigger,
        ammo: k.ammo,
        perAttack: k.perAttack,
        duration: k.duration,
        mods: {
          ...(k.atkPct > 0 ? { atkPct: k.atkPct } : {}),
          // 原版：攻击间隔 = 基础间隔 × (1 + ΣbatPct)
          ...(k.bat > 0 && Math.abs(k.bat - s.stats.bat) > 1e-9 ? { batPct: Math.round((k.bat / s.stats.bat - 1) * 10000) / 10000 } : {}),
        },
        attack: { atkScale: k.scale, dmgType: ATTACK_STYLES[s.style].record.dmgType },
        pierce: k.attack === 'pierce',
      }
    : null;
  return { atkScale: s.atkScale, skill };
}

/**
 * 工程中所有新召唤物 → 记录、外观、出场时的 kit 配置。
 * @param {{ pluginId: string, summons?: NewSummon[] }} project
 * @param {{ looks: Record<string, unknown>, bondOf?: (key: string) => string | null }} tables bondOf：召唤它的盟约名（只有一个时）
 */
export function buildSummons(project, tables) {
  const entries = [];
  const looks = {};
  const pngs = {};
  const kits = {};
  const problems = [];
  const warnings = [];
  // 旧工程中的召唤物没有普通攻击倍率和技能：先整理为当前的形式
  for (const s of (project.summons ?? []).map(normalizeSummon)) {
    const check = checkSummon(s, tables);
    problems.push(...check.problems);
    warnings.push(...check.warnings);
    if (check.problems.length) continue;
    const id = summonRecordId(project.pluginId, s.key);
    const style = ATTACK_STYLES[s.style];
    // 官方外观：记录直接指向官方的模型和头像；上传的图片：记录指向自身，由插件的 assets.tokens 提供图片
    const art = s.look?.ref && tables.looks[s.look.ref] ? s.look.ref : id;
    const desc = summonDesc(s, tables.bondOf?.(s.key) ?? null);
    kits[id] = summonKit(s);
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
        rangeGrid: rangeGrid(s),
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
          spRecovery: s.skill ? s.skill.spPerSec : 1,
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
  return { entries, looks, pngs, kits, problems, warnings };
}

/** 在工程中新建 / 修改 / 删除新召唤物。 */
export function addSummon(project, init) {
  const list = project.summons ?? [];
  const s = newSummon(list, init);
  return { project: { ...project, summons: [...list, s], updatedAt: new Date().toISOString() }, summon: s };
}
export function updateSummon(project, key, patch) {
  const list = project.summons ?? [];
  const i = list.findIndex((s) => s.key === key);
  if (i < 0) throw new Error('找不到这个新召唤物。');
  const skill = 'skill' in patch ? (patch.skill ? { ...(list[i].skill ?? newSummonSkill()), ...patch.skill } : null) : list[i].skill;
  const next = normalizeSummon({ ...list[i], ...patch, stats: { ...list[i].stats, ...(patch.stats ?? {}) }, skill, key });
  return { ...project, summons: list.map((s, j) => (j === i ? next : s)), updatedAt: new Date().toISOString() };
}
export function removeSummon(project, key) {
  return { ...project, summons: (project.summons ?? []).filter((s) => s.key !== key), updatedAt: new Date().toISOString() };
}

/** 工程中的召唤物：积木检查用的 key 集合（没有提供名单时为 undefined，不检查是否存在），和显示用的名字。 */
export const summonKeys = (list) => (list ? new Set(list.map((s) => s.key)) : undefined);
export const summonName = (list) => (key) => (list ?? []).find((s) => s.key === key)?.name || key;
