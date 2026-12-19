// 把工程导出为原版插件，写入原版的 plugins/<插件 id>/。
// 只覆盖编辑器自己写过的文件夹（README.md 中有标记），不改动其他插件。
//
//   data/records.json   新增的记录（新盟约、参照官方的特质）        权限 data.add
//   data/patch.json     数值和描述的修改、盟约成员、挂载特质        权限 data.patch
//   data/operators.json 成员身上的盟约效果、自定义特质效果（DSL）    权限 dsl、data.patch
//   dsl/bonds.json      新盟约的备战效果（资金、层数、装备）        权限 dsl
//   assets/bonds/*.png  上传的盟约图标；借用官方图标时只写引用      权限 assets.add
//   assets/summons/*.png 上传的召唤物图片                          权限 assets.add
//   sim/index.js        召唤物、寒风、弹药的效果和积木的战斗解释器（生成的沙箱脚本）  插件类型 script，权限 sim.code
//   meta/index.js       积木的备战解释器（原版 DSL 和官方特质无法实现的备战效果）  插件类型 script，权限 meta.code
//   plugin.lock.json    脚本插件必需：导出后检查时由原版的打包工具写入（validate-child.mjs）
import fs from 'node:fs';
import path from 'node:path';
import { toPatchOps, pluginMeta } from '../core/project.js';
import { buildBonds, bondRecordId, summonUsers } from '../core/bonds.js';
import { buildTraits } from '../core/traits.js';
import { buildBands } from '../core/bands.js';
import { buildSummons, summonRecordId, summonName } from '../core/summons.js';
import { simScript, metaScript } from '../core/script.js';
import { applyRoster, isShopRecord, rosterUsed, normalizeRoster } from '../core/roster.js';

export const MARKER = 'sp-editor:project=';
export const EDITOR_REPO = 'https://github.com/candicez03/Stronghold-Protocol-Editor';

export class ExportError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * 其他版本商店中有该干员时，返回那一对棋子（加入该版本商店时参照）。按原版列出的版本顺序取第一个。
 * @param {import('./install.js').GameInstall} install @param {string} current 当前版本
 */
export function shopSource(install, current) {
  return (charId) => {
    for (const v of install.versions) {
      if (v.id === current) continue;
      const chess = install.table(v.id, 'chess');
      const normal = Object.values(chess).find((r) => isShopRecord(r) && r.charId === charId);
      const elite = normal && chess[normal.goldenId ?? normal.upgradeChessId];
      if (normal && elite) return { version: v.id, label: v.label, normal, elite, tokens: install.table(v.id, 'tokens') };
    }
    return null;
  };
}

/**
 * 一名干员的自选资料（backups.units 和 diy.operators）：优先使用当前版本的，没有时按原版列出的版本顺序查找其他版本。
 * 用于补全自选资料、参照自选资料生成商店棋子（roster.js）。
 * @param {import('./install.js').GameInstall} install @param {string} current 当前版本
 */
export function unitSource(install, current) {
  return (charId) => {
    for (const v of [install.versions.find((x) => x.id === current), ...install.versions.filter((x) => x.id !== current)]) {
      if (!v) continue;
      const b = install.table(v.id, 'backups');
      const unit = b.units?.[charId];
      if (unit?.forms) return { version: v.id, label: v.label, unit, operator: b.diy?.operators?.[charId] ?? null };
    }
    return null;
  };
}

/**
 * 放入自选、但当前版本没有自选资料的干员：导出时补全的自选资料使用插件命名空间中的 id（原版不允许插件用官方 id 新建）。
 * 编辑器中始终使用官方 id，只在导出时替换（aliasProject）。
 * @returns {Record<string, string>} 官方 id → 插件中的 id
 */
export function diyAliases(project, install) {
  const r = normalizeRoster(project.roster);
  const b = install.table(project.gameVersion, 'backups');
  const ns = String(project.pluginId).replace(/-/g, '_');
  const out = {};
  for (const [c, on] of Object.entries(r.diy)) {
    if (on && !(b.diy?.operators?.[c] && b.units?.[c])) out[c] = `char_x_${ns}_${c.replace(/^char_/, '').replace(/[^A-Za-z0-9_]/g, '_')}`.slice(0, 64);
  }
  return out;
}

/** 把工程中自选干员的引用替换为插件中的 id：盟约的自选成员、加入 / 移出官方盟约的自选干员、特质。商店和自选设置不替换。 */
export function aliasProject(project, alias) {
  if (!Object.keys(alias).length) return project;
  const to = (c) => alias[c] ?? c;
  const list = (l) => (Array.isArray(l) ? l.map(to) : l);
  return {
    ...project,
    ...(project.bonds ? { bonds: project.bonds.map((b) => ({ ...b, diyMembers: list(b.diyMembers) })) } : {}),
    ...(project.joins ? { joins: project.joins.map((j) => ({ ...j, diyMembers: list(j.diyMembers), ...(j.diyLeave ? { diyLeave: list(j.diyLeave) } : {}) })) } : {}),
    ...(project.traits ? { traits: project.traits.map((t) => ({ ...t, charId: to(t.charId) })) } : {}),
  };
}

/**
 * 补入的自选干员（插件中的 id，以 char_x_ 开头）需要挂载特质（盟约效果、自定义特质）时：原版把以 char_x_ 开头的特质记录视为
 * “插件新干员”，需要一整份新干员记录。因此为其写一条最简的新干员记录（records.json，排在新盟约之后，特质附在记录上），
 * 补全的资料不再用 merge 新建，而是在记录之后用 set 整份替换为照抄的资料（records.json 在 patch.json 之前读取）。
 * @param {any[]} ops @param {any[]} operators traits.operators @param {Record<string, string>} alias @param {string} pluginId
 */
function traitedAliases(ops, operators, alias, pluginId) {
  const ids = new Set(Object.values(alias));
  const moved = operators.filter((r) => ids.has(r.charId));
  if (!moved.length) return { ops, operators, records: [] };
  const at = (o, path) => o.op === 'merge' && o.file === 'backups' && o.path.join('.') === path;
  const unitsOp = ops.find((o) => at(o, 'units'));
  const opsOp = ops.find((o) => at(o, 'diy.operators'));
  const ns = pluginId.replace(/-/g, '_');
  const records = [];
  const sets = [];
  const units = { ...unitsOp.value };
  const diyOps = { ...opsOp.value };
  for (const r of moved) {
    const u = units[r.charId];
    const any = Object.values(u.forms)[0];
    const form = (which) => ({ stats: {}, rangeGrid: any.rangeGrid ?? [], ...(r.forms?.[which] ?? {}) });
    records.push({
      op: 1, charId: r.charId, name: u.name, profession: u.profession, subProfessionId: u.subProfessionId,
      position: u.position, rarity: u.rarity, as: 'diy',
      skills: [{ skillId: `skx_${ns}_${r.charId.slice(`char_x_${ns}_`.length)}`.slice(0, 64), default: true }],
      forms: { normal: form('normal'), elite: form('elite') },
      ...(r.trait ? { trait: r.trait } : {}),
    });
    sets.push({ op: 'set', file: 'backups', path: ['units', r.charId], value: u }, { op: 'set', file: 'backups', path: ['diy', 'operators', r.charId], value: diyOps[r.charId] });
    delete units[r.charId];
    delete diyOps[r.charId];
  }
  const out = [];
  for (const o of ops) {
    if (o === unitsOp) { if (Object.keys(units).length) out.push({ ...o, value: units }); }
    else if (o === opsOp) { if (Object.keys(diyOps).length) out.push({ ...o, value: diyOps }); out.push(...sets); }
    else out.push(o);
  }
  return { ops: out, operators: operators.filter((r) => !ids.has(r.charId)), records };
}

/**
 * 该工程使用的数据表：chess 和 backups 已应用工程的商店和自选设置（roster.js），其余为官方数据。
 * alias：导出时为补全的自选资料使用的 id（diyAliases），未提供时为官方 id。
 * @param {any} project @param {import('./install.js').GameInstall} install
 */
export function projectTables(project, install, { alias = {} } = {}) {
  const official = (file) => install.table(project.gameVersion, file);
  const roster = rosterUsed(project.roster)
    ? applyRoster(project, { chess: official('chess'), backups: official('backups'), bonds: official('bonds'), garrisons: official('garrisons'), tokens: official('tokens') }, shopSource(install, project.gameVersion), unitSource(install, project.gameVersion), { aliasOf: (c) => alias[c] ?? c })
    : { chess: null, backups: null, tokens: null, bonds: null, ops: [], problems: [], warnings: [], added: {} };
  const changed = { chess: roster.chess, backups: roster.backups, tokens: roster.tokens, bonds: roster.bonds };
  const tableOf = (file) => changed[file] ?? official(file);
  return { tableOf, roster };
}

/**
 * 生成插件的文件内容（不写入磁盘）。
 * @param {import('../core/project.js').Project} project
 * @param {import('./install.js').GameInstall} install
 */
export function buildPlugin(project, install) {
  const alias = diyAliases(project, install);
  const { tableOf, roster } = projectTables(project, install, { alias });
  project = aliasProject(project, alias);
  const patch = toPatchOps(project, (file) => install.table(project.gameVersion, file));
  const needsBackups = ['bonds', 'traits', 'joins', 'bondAddons'].some((k) => (project[k] ?? []).length);
  const backups = needsBackups ? tableOf('backups') : {};
  const officialBonds = tableOf('bonds');
  const bonds = buildBonds(project, {
    chess: tableOf('chess'),
    backups,
    items: tableOf('items'),
    bonds: officialBonds,
    icons: install.bondIcons(),
  });
  const traits = buildTraits(project, traitContext(project, tableOf, backups, install), bonds.operators);
  const summons = buildSummons(project, { looks: install.summonLooks(), bondOf: summonBondName(project, officialBonds) });
  const newBondNames = new Map((project.bonds ?? []).map((b) => [bondRecordId(project.pluginId, b.key), b.name]));
  const bands = (project.bandAddons ?? []).length
    ? buildBands(project, {
        bands: tableOf('bands'), items: tableOf('items'), bonds: officialBonds, summons: project.summons ?? [],
        isBond: (id) => !!officialBonds[id] || newBondNames.has(id),
        names: { bond: (id) => officialBonds[id]?.name ?? newBondNames.get(id) ?? id, item: (id) => tableOf('items')[id]?.name ?? id, token: summonName(project.summons) },
      })
    : { battle: [], prep: [], ops: [], problems: [], warnings: [] };
  const bondKey = (p) => (p.official ? `addon|${p.bond}|${p.section}` : `newbond|${p.bond}|${p.section}`);
  // 先修改棋子的盟约（新盟约、加入官方盟约），再挂载特质。
  // 官方盟约的新效果会重写说明、修改人数：同一处的数值和描述修改以其为准（其说明已包含描述修改）
  const later = new Set([...bonds.ops, ...bands.ops].filter((o) => o.op === 'set').map((o) => `${o.file}|${o.id}|${JSON.stringify(o.path)}`));
  // 商店和自选放在最前：新增的棋子需要先存在，之后才能为其添加盟约
  const allOps = [...roster.ops, ...patch.ops.filter((o) => o.op !== 'set' || !later.has(`${o.file}|${o.id}|${JSON.stringify(o.path)}`)), ...bonds.ops, ...traits.ops, ...bands.ops];
  const { ops, operators, records: aliasRecords } = traitedAliases(allOps, traits.operators, alias, project.pluginId);
  const problems = [
    ...patch.problems,
    ...roster.problems.map((p) => ({ key: `roster|${p.side}|${p.charId}`, message: p.message })),
    ...bonds.problems.map((p) => ({ key: bondKey(p), message: p.message })),
    ...summons.problems.map((p) => ({ key: `newsummon|${p.summon}|${p.section}`, message: p.message })),
    ...traits.problems.map((p) => (p.charId ? { key: `trait|${p.charId}|${p.section}`, message: p.message } : { key: `join|${p.bond}|${p.section}`, message: p.message })),
    ...bands.problems.map((p) => ({ key: `band|${p.band}|${p.section}`, message: p.message })),
  ];
  const warnings = [
    ...roster.warnings.map((w) => ({ key: `roster|${w.side}|${w.charId}`, message: w.message })),
    ...bonds.warnings.map((w) => ({ key: bondKey(w), message: w.message })),
    ...summons.warnings.map((w) => ({ key: `newsummon|${w.summon}|${w.section}`, message: w.message })),
    ...traits.warnings.map((w) => (w.charId ? { key: `trait|${w.charId}|${w.section}`, message: w.message } : { key: `join|${w.bond}|${w.section}`, message: w.message })),
    ...bands.warnings.map((w) => ({ key: `band|${w.band}|${w.section}`, message: w.message })),
  ];
  const label = install.version(project.gameVersion).label;
  const meta = pluginMeta(project);
  if (!meta.authors.length) {
    warnings.push({ key: 'settings|authors', message: '尚未填写作者，拿到插件的人遇到问题时无法联系作者。请在“工程设置”中填写网名或 GitHub 账号。' });
  }
  const manifest = {
    manifest: 2,
    id: project.pluginId,
    name: { zh: project.name },
    description: { zh: project.description || `用 Stronghold-Protocol-Editor 制作，基于${label}。` },
    version: project.pluginVersion,
    app: install.appRange,
    api: 1,
    class: 'content',
    scope: ['room'],
    versions: [project.gameVersion],
    ...(meta.authors.length ? { authors: meta.authors } : {}),
    license: meta.license,
    ...(meta.homepage ? { homepage: meta.homepage } : {}),
  };
  /** @type {Record<string, string | Buffer>} */
  const files = {};
  const permissions = new Set();
  const data = [];
  const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
  const records = [...bonds.entries, ...summons.entries, ...traits.entries, ...aliasRecords];
  if (aliasRecords.length) permissions.add('dsl');
  if (records.length) {
    permissions.add('data.add');
    data.push('data/records.json');
    files['data/records.json'] = json({ records: 1, entries: records });
  }
  if (ops.length) {
    if (ops.some((o) => o.op !== 'add')) permissions.add('data.patch');
    if (ops.some((o) => o.op === 'add')) permissions.add('data.add');
    data.push('data/patch.json');
    files['data/patch.json'] = json({ patch: 1, ops });
  }
  if (data.length) manifest.data = data;
  if (operators.length) {
    permissions.add('dsl').add('data.patch');
    manifest.operators = ['data/operators.json'];
    files['data/operators.json'] = json(operators);
  }
  if (bonds.dsl) {
    permissions.add('dsl');
    manifest.dsl = ['dsl/bonds.json'];
    files['dsl/bonds.json'] = json(bonds.dsl);
  }
  if (Object.keys(bonds.icons).length || Object.keys(summons.looks).length) {
    permissions.add('assets.add');
    manifest.assets = {};
    if (Object.keys(bonds.icons).length) manifest.assets.bonds = bonds.icons;
    if (Object.keys(summons.looks).length) manifest.assets.tokens = summons.looks;
    for (const [rel, b64] of Object.entries({ ...bonds.pngs, ...summons.pngs })) files[rel] = Buffer.from(b64, 'base64');
  }
  // 特质中交给战斗解释器的规则与盟约的规则放在同一个脚本中
  const script = (bonds.script || traits.battle?.length || bands.battle.length) ? { summons: [], winds: [], ammo: [], generic: [], ...(bonds.script ?? {}) } : null;
  if (script) script.generic = resolveTokens([...(script.generic ?? []), ...(traits.battle ?? []), ...bands.battle], project);
  if (script) {
    manifest.class = 'script';
    manifest.entry = { ...manifest.entry, sim: 'sim/index.js' };
    permissions.add('sim.code');
    files['sim/index.js'] = simScript({ ...script, kits: summons.kits });
  }
  const prep = resolveTokens([...(bonds.prep ?? []), ...(traits.prep ?? []), ...bands.prep], project);
  if (prep.length) {
    manifest.class = 'script';
    manifest.entry = { ...manifest.entry, meta: 'meta/index.js' };
    permissions.add('meta.code');
    files['meta/index.js'] = metaScript(project.pluginId, prep);
  }
  if (permissions.size) manifest.permissions = ['sim.code', 'meta.code', 'data.add', 'data.patch', 'dsl', 'assets.add'].filter((p) => permissions.has(p));
  files['plugin.json'] = json(manifest);
  files['README.md'] = pluginReadme(project, meta, label, manifest.class === 'script');
  return { manifest, files, ops, problems, warnings, script: !!script || prep.length > 0 };
}

/**
 * 积木中的召唤物使用工程中的 key（“召唤物”对象、“场上出现召唤物”）；交给原版的通用解释器前替换为导出的记录 id，
 * 否则原版找不到该召唤物，不会出现任何单位。
 * @param {any[]} rules @param {{ pluginId: string, summons?: { key: string }[] }} project
 */
export function resolveTokens(rules, project) {
  const keys = new Set((project.summons ?? []).map((s) => s.key));
  if (!keys.size) return rules;
  const fix = (o) => {
    if (Array.isArray(o)) return o.map(fix);
    if (!o || typeof o !== 'object') return o;
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === 'token' && typeof v === 'string' && keys.has(v) ? summonRecordId(project.pluginId, v) : fix(v)]));
  };
  return rules.map(fix);
}

/**
 * 召唤物说明中“任意【X】干员”使用的盟约名：只有一个盟约使其出场时使用该盟约的名字。
 * @returns {(key: string) => string | null}
 */
export function summonBondName(project, officialBonds) {
  return (key) => {
    const users = summonUsers(project, key, (id) => officialBonds[id]?.name ?? id);
    return users.length === 1 ? users[0].name : null;
  };
}

/**
 * 干员特质所需的官方数据（商店棋子、自选名单、装备、盟约、特质）和工程中的新盟约。
 * @param {import('../core/project.js').Project} project
 * @param {(file: string) => any} tableOf
 * @param {any} backups
 * @returns {import('../core/traits.js').TraitCtx}
 */
export function traitContext(project, tableOf, backups = tableOf('backups'), install = null) {
  return {
    otherGarrisons: install ? otherGarrisons(install, project.gameVersion) : [],
    versionLabel: install?.versions.find((v) => v.id === project.gameVersion)?.label ?? null,
    chess: tableOf('chess'),
    diy: backups.diy?.operators ?? {},
    units: backups.units ?? {},
    items: tableOf('items'),
    bonds: tableOf('bonds'),
    garrisons: tableOf('garrisons'),
    summons: project.summons ?? [],
    newBonds: new Map((project.bonds ?? []).map((b) => [bondRecordId(project.pluginId, b.key), b.name || b.key])),
  };
}

/**
 * 其他版本的特质表（当前版本没有某种官方特质时从中借用）。先查找同一系列（盟约 / 条例），再查找其他系列。
 * @param {import('./install.js').GameInstall} install
 */
export function otherGarrisons(install, current) {
  const family = install.versions.find((v) => v.id === current)?.family;
  return install.versions
    .filter((v) => v.id !== current)
    .sort((a, b) => (a.family === family ? 0 : 1) - (b.family === family ? 0 : 1))
    .map((v) => ({ label: v.label, garrisons: install.table(v.id, 'garrisons') }));
}

/**
 * 插件的 README：内容、维护者、许可证、反馈渠道。
 * @param {import('../core/project.js').Project} project
 * @param {ReturnType<typeof pluginMeta>} meta
 * @param {string} label 游戏版本的名字
 * @param {boolean} scripted 插件带脚本：原版默认不运行脚本，需要说明如何开启
 */
function pluginReadme(project, meta, label, scripted) {
  const cell = (s) => String(s).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
  const who = meta.authors.length ? meta.authors.join('、') : '（未填写）';
  const contact = meta.homepage ? `请到 ${meta.homepage} 联系作者` : meta.authors.length ? '请联系上述作者' : '请联系插件的分享者';
  return [
    `# ${project.name}`,
    '',
    ...(project.description ? [project.description, ''] : []),
    '| 项目 | 内容 |',
    '|---|---|',
    `| 作者和维护者 | ${cell(who)} |`,
    `| 插件版本 | ${cell(project.pluginVersion)} |`,
    `| 适用版本 | 卫戍协议：盟约 网页复刻（原版）的“${cell(label)}”（${cell(project.gameVersion)}） |`,
    `| 许可证 | ${cell(meta.license)} |`,
    ...(meta.homepage ? [`| 主页 | ${cell(meta.homepage)} |`] : []),
    '',
    '## 安装',
    '',
    '1. 把整个文件夹放入原版的 `plugins/` 目录。',
    '2. 开房后，在房间的 **原版 / 插件** 面板中启用这个插件。',
    '',
    '插件更新后，直接替换文件夹即可，无需重启游戏。',
    '',
    ...(scripted
      ? [
          '> [!IMPORTANT]',
          '> 这个插件带有脚本（召唤物、寒风、弹药，或官方不支持的效果组合）。原版默认不运行脚本插件，房间中无法启用。请用以下任一方式启动原版：',
          '>',
          `> - 安装 [Stronghold-Protocol-Editor](${EDITOR_REPO})，点击 **启动游戏** 打开原版。`,
          '> - Windows：双击原版的 `scripts\\start-windows-sandbox.bat`。',
          '> - macOS、Linux：在原版文件夹中运行 `scripts/start.sh --scripts sandbox`。',
          '>',
          '> 脚本在原版的沙箱中运行，无法读取电脑上的文件。',
          '',
        ]
      : []),
    '## 反馈',
    '',
    `这是非官方插件，由上述作者自行维护。插件的内容、数值和平衡问题，${contact}。`,
    '',
    '> [!WARNING]',
    '> 请勿反馈到原版仓库，原版作者不负责第三方插件。',
    '',
    `如果怀疑是编辑器生成的文件有误，例如原版的检查器报错或导出的文件无法打开，请到 [Stronghold-Protocol-Editor](${EDITOR_REPO}/issues) 反馈。`,
    '',
    '## 许可',
    '',
    `本插件由 [Stronghold-Protocol-Editor](${EDITOR_REPO}) 生成。编辑器写入这个文件夹的文件不受编辑器的 GPL 许可证约束，按上述许可证发布，详见编辑器的 NOTICE.md。游戏的名称、美术、模型和数据不属于插件作者，仅限非商业用途。`,
    '',
    '> [!NOTE]',
    '> 请勿手动修改这个文件夹，重新导出时会被覆盖。如需修改，请在编辑器中修改工程后重新导出。',
    '',
    `<!-- ${MARKER}${project.id} -->`,
    '',
  ].join('\n');
}

/** 判断文件夹是否由该工程导出。 */
export function ownedBy(dir, projectId) {
  try {
    return fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes(`${MARKER}${projectId}`);
  } catch {
    return false;
  }
}

/**
 * 写入原版的 plugins/。目标文件夹被其他插件占用时报错。
 * @param {import('../core/project.js').Project} project
 * @param {import('./install.js').GameInstall} install
 * @param {ReturnType<typeof buildPlugin>} built
 * @returns {string} 插件文件夹
 */
export function writePlugin(project, install, built) {
  // 原版文件夹被移动或删除时，不在原位置新建 plugins/
  if (!fs.existsSync(install.pluginsDir)) {
    throw new ExportError('EXPORT_NO_ORIGINAL', `找不到原版的 plugins 文件夹（${install.pluginsDir}）。原版是不是被挪走或删掉了？请到“切换工程”页点“换一个原版…”重新选择。`);
  }
  const dir = path.join(install.pluginsDir, project.pluginId);
  if (fs.existsSync(dir) && (fs.lstatSync(dir).isSymbolicLink() || !ownedBy(dir, project.id))) {
    throw new ExportError('EXPORT_OCCUPIED', `原版的 plugins/${project.pluginId} 已经是另一个插件，请在工程设置里换一个插件 id。`);
  }
  // 先写入旁边的临时文件夹（以 _ 开头，原版不会视为插件），写完后替换：中途出错时旧插件仍保留
  const tag = `${process.pid}-${Date.now().toString(36)}`;
  const tmp = path.join(install.pluginsDir, `_sp-editor-new-${project.pluginId}-${tag}`);
  const old = path.join(install.pluginsDir, `_sp-editor-old-${project.pluginId}-${tag}`);
  try {
    for (const [rel, text] of Object.entries(built.files)) {
      const abs = path.join(tmp, ...rel.split('/'));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
    }
    const had = fs.existsSync(dir);
    if (had) fs.renameSync(dir, old);
    try {
      fs.renameSync(tmp, dir);
    } catch (err) {
      if (had) fs.renameSync(old, dir);
      throw err;
    }
    if (had) fs.rmSync(old, { recursive: true, force: true });
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw new ExportError('EXPORT_WRITE', `写不进原版的 plugins 文件夹：${fsReason(err)}。原来导出的插件没有动。`);
  }
  return dir;
}

/** 文件系统错误的白话原因。 */
export function fsReason(err) {
  const code = /** @type {any} */ (err)?.code;
  if (code === 'EACCES' || code === 'EPERM') return '没有写入权限（文件夹为只读，或被其他程序占用）';
  if (code === 'ENOSPC') return '磁盘满了';
  if (code === 'ENOENT') return '文件夹不见了';
  if (code === 'EROFS') return '这个磁盘是只读的';
  if (code === 'EBUSY') return '文件被其他程序占用，请关闭该程序后重试';
  return err instanceof Error ? err.message : String(err);
}

/** 从原版中移除该工程导出的插件。 */
export function removePlugin(project, install) {
  const dir = path.join(install.pluginsDir, project.pluginId);
  if (fs.existsSync(dir) && ownedBy(dir, project.id)) fs.rmSync(dir, { recursive: true, force: true });
}
