// 把工程导出成原版插件，写进原版的 plugins/<插件 id>/。
// 只覆盖编辑器自己写过的文件夹（README.md 里有标记），绝不碰别人的插件。
//
//   data/records.json   新增的记录（新盟约）                      权限 data.add
//   data/patch.json     数值和描述的修改、新盟约的成员              权限 data.patch
//   data/operators.json 成员身上的盟约效果（特性，DSL 天赋）        权限 dsl、data.patch
//   dsl/bonds.json      新盟约的备战效果（资金、层数、装备）        权限 dsl
//   assets/bonds/*.png  上传的盟约图标；借用官方图标时只写引用      权限 assets.add
//   assets/summons/*.png 上传的召唤物图片                          权限 assets.add
//   sim/index.js        召唤物出场、寒风（生成的沙箱脚本）            插件类型 script，权限 sim.code
//   plugin.lock.json    脚本插件要有：导出后检查时由原版的打包工具写入（validate-child.mjs）
import fs from 'node:fs';
import path from 'node:path';
import { toPatchOps } from '../core/project.js';
import { buildBonds } from '../core/bonds.js';
import { buildSummons } from '../core/summons.js';
import { simScript } from '../core/script.js';

export const MARKER = 'sp-editor:project=';

export class ExportError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * 生成插件的文件内容（不写盘）。
 * @param {import('../core/project.js').Project} project
 * @param {import('./install.js').GameInstall} install
 */
export function buildPlugin(project, install) {
  const tableOf = (file) => install.table(project.gameVersion, file);
  const patch = toPatchOps(project, tableOf);
  const bonds = buildBonds(project, {
    chess: tableOf('chess'),
    backups: (project.bonds ?? []).length ? tableOf('backups') : {},
    items: tableOf('items'),
    bonds: tableOf('bonds'),
    icons: install.bondIcons(),
  });
  const summons = buildSummons(project, { looks: install.summonLooks() });
  const ops = [...patch.ops, ...bonds.ops];
  const problems = [
    ...patch.problems,
    ...bonds.problems.map((p) => ({ key: `newbond|${p.bond}|${p.section}`, message: p.message })),
    ...summons.problems.map((p) => ({ key: `newsummon|${p.summon}|${p.section}`, message: p.message })),
  ];
  const warnings = [
    ...bonds.warnings.map((w) => ({ key: `newbond|${w.bond}|${w.section}`, message: w.message })),
    ...summons.warnings.map((w) => ({ key: `newsummon|${w.summon}|${w.section}`, message: w.message })),
  ];
  const label = install.version(project.gameVersion).label;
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
    authors: ['Stronghold-Protocol-Editor'],
  };
  /** @type {Record<string, string | Buffer>} */
  const files = {};
  const permissions = new Set();
  const data = [];
  const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
  const records = [...bonds.entries, ...summons.entries];
  if (records.length) {
    permissions.add('data.add');
    data.push('data/records.json');
    files['data/records.json'] = json({ records: 1, entries: records });
  }
  if (ops.length) {
    permissions.add('data.patch');
    data.push('data/patch.json');
    files['data/patch.json'] = json({ patch: 1, ops });
  }
  if (data.length) manifest.data = data;
  if (bonds.operators.length) {
    permissions.add('dsl').add('data.patch');
    manifest.operators = ['data/operators.json'];
    files['data/operators.json'] = json(bonds.operators);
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
  if (bonds.script) {
    manifest.class = 'script';
    manifest.entry = { sim: 'sim/index.js' };
    permissions.add('sim.code');
    files['sim/index.js'] = simScript(bonds.script);
  }
  if (permissions.size) manifest.permissions = ['sim.code', 'data.add', 'data.patch', 'dsl', 'assets.add'].filter((p) => permissions.has(p));
  files['plugin.json'] = json(manifest);
  files['README.md'] = [
    `# ${project.name}`,
    '',
    `由 [Stronghold-Protocol-Editor](https://github.com/candicez03/Stronghold-Protocol-Editor) 生成，基于${label}（${project.gameVersion}）。`,
    '这是非官方插件。请不要手动修改这个文件夹，重新导出会覆盖它；要改请回到编辑器里修改工程。',
    '',
    `<!-- ${MARKER}${project.id} -->`,
    '',
  ].join('\n');
  return { manifest, files, ops, problems, warnings, script: !!bonds.script };
}

/** 文件夹是不是这个工程导出的。 */
export function ownedBy(dir, projectId) {
  try {
    return fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes(`${MARKER}${projectId}`);
  } catch {
    return false;
  }
}

/**
 * 写进原版的 plugins/。目标文件夹被别的插件占用时报错。
 * @param {import('../core/project.js').Project} project
 * @param {import('./install.js').GameInstall} install
 * @param {ReturnType<typeof buildPlugin>} built
 * @returns {string} 插件文件夹
 */
export function writePlugin(project, install, built) {
  const dir = path.join(install.pluginsDir, project.pluginId);
  if (fs.existsSync(dir)) {
    if (fs.lstatSync(dir).isSymbolicLink() || !ownedBy(dir, project.id)) {
      throw new ExportError('EXPORT_OCCUPIED', `原版的 plugins/${project.pluginId} 已经是另一个插件，请在工程设置里换一个插件 id。`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const [rel, text] of Object.entries(built.files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return dir;
}

/** 从原版里移除这个工程导出的插件。 */
export function removePlugin(project, install) {
  const dir = path.join(install.pluginsDir, project.pluginId);
  if (fs.existsSync(dir) && ownedBy(dir, project.id)) fs.rmSync(dir, { recursive: true, force: true });
}
