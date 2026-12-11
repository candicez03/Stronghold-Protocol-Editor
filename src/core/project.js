// 工程：一份“与官方的差异”。改动清单是唯一的数据来源，导出插件时再展开为原版的补丁操作。
//
//   数值改动  { file, id, path, value }            path 为 numericFields 给出的主路径；副本在导出时一并写入
//   描述替换  { file, id, replace: { from, to } }  把该记录所有描述字段中的 from 替换为 to
import { KIND_OF_TABLE } from './kinds.js';
import { numericFields, descriptionPaths, getAt, pathKey } from './fields.js';
import { replaceLiteral } from './desc.js';

// 2：1.0.0 起效果用积木编写（rules）。更早的工程不迁移，打开编辑器时移到 projects/_old/
export const PROJECT_FORMAT = 2;
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
/** 插件许可证的默认值，与原版插件模板一致。作者可以在工程设置中修改。 */
export const DEFAULT_LICENSE = 'CC-BY-4.0';
/** 原版插件清单里 homepage 的格式。 */
export const HOMEPAGE_RE = /^https?:\/\/\S+$/;

/**
 * @typedef {import('./fields.js').Path} Path
 * @typedef {{ file: string, id: string, path: Path, value: number }} NumberChange
 * @typedef {{ file: string, id: string, replace: { from: string, to: string } }} TextChange
 * @typedef {NumberChange | TextChange} Change
 * @typedef {{ format: number, id: string, name: string, pluginId: string, pluginVersion: string, gameVersion: string,
 *   description: string, authors?: string[], license?: string, homepage?: string,
 *   createdAt: string, updatedAt: string, changes: Change[] }} Project
 */

/** 改动清单上的条数：数值和文字的修改、新盟约、新召唤物、干员特质、加入官方盟约、官方盟约和策略的新效果。 */
export function changeCount(project) {
  return (
    (project.changes?.length ?? 0) +
    (project.bonds?.length ?? 0) +
    (project.summons?.length ?? 0) +
    (project.traits?.length ?? 0) +
    (project.joins?.length ?? 0) +
    (project.bondAddons?.length ?? 0) +
    (project.bandAddons?.length ?? 0) +
    Object.keys(project.roster?.shop ?? {}).length +
    Object.keys(project.roster?.diy ?? {}).length
  );
}

/**
 * 作者、许可证、反馈地址：写入导出插件的清单和 README，告知插件的使用者联系方式和使用条件。
 * 旧工程没有这几项，按默认值处理。
 * @param {Project} project
 */
export function pluginMeta(project) {
  return {
    authors: Array.isArray(project.authors) ? project.authors : [],
    license: project.license || DEFAULT_LICENSE,
    homepage: project.homepage || '',
  };
}

/**
 * 把输入框中的作者拆分为名单：以逗号、顿号、分号或换行分隔，去掉空项和重复项。
 * @param {string | string[]} input
 */
export function parseAuthors(input) {
  const parts = Array.isArray(input) ? input : String(input ?? '').split(/[,，、;；\n]/);
  const out = [];
  for (const raw of parts) {
    const name = String(raw).trim().slice(0, 80);
    if (name && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 16);
}

/**
 * 拷贝工程时的插件 id：两份插件导出到原版 plugins/ 中是两个文件夹，不能同名。
 * 编辑器生成的 edit-xxxxxxxx 换成新工程 id 对应的值；自定义的名字后面加 -2、-3……
 * @param {string} base 原插件 id @param {string} newId 新工程的 id @param {Iterable<string>} taken 其他工程已使用的 id
 */
export function freePluginId(base, newId, taken) {
  const used = new Set(taken);
  if (/^edit-[0-9a-f]{8}$/.test(base) && !used.has(`edit-${newId}`)) return `edit-${newId}`;
  for (let i = 2; ; i++) {
    const tail = `-${i}`;
    const id = `${base.slice(0, 32 - tail.length).replace(/-+$/, '')}${tail}`;
    if (PLUGIN_ID_RE.test(id) && !used.has(id)) return id;
  }
}

/** 改动的唯一键：同一个位置只保留最后一次改动。 */
export function changeKey(c) {
  if ('replace' in c) return `${c.file}|${c.id}|text|${c.replace.from}`;
  return `${c.file}|${c.id}|${pathKey(c.path)}`;
}

/**
 * 新工程。
 * @param {{ id: string, name: string, pluginId: string, gameVersion: string, now?: string }} o
 * @returns {Project}
 */
export function newProject({ id, name, pluginId, gameVersion, now = new Date().toISOString() }) {
  if (!PLUGIN_ID_RE.test(pluginId)) throw new Error(`插件 id 只能用小写字母、数字和 -，2–32 个字符：${pluginId}`);
  return {
    format: PROJECT_FORMAT,
    id,
    name: String(name || '未命名插件'),
    pluginId,
    pluginVersion: '0.1.0',
    gameVersion,
    description: '',
    authors: [],
    license: DEFAULT_LICENSE,
    homepage: '',
    createdAt: now,
    updatedAt: now,
    changes: [],
  };
}

/**
 * 设置一个数值。等于官方值时删除这条改动。
 * @param {Project} project @param {NumberChange} change @param {number} official
 * @returns {Project}
 */
export function setNumber(project, change, official) {
  if (typeof change.value !== 'number' || !Number.isFinite(change.value)) throw new Error('数值必须是有限的数字');
  const key = changeKey(change);
  const rest = project.changes.filter((c) => changeKey(c) !== key);
  const changes = change.value === official ? rest : [...rest, { file: change.file, id: change.id, path: [...change.path], value: change.value }];
  return touch({ ...project, changes });
}

/**
 * 添加或更新一条描述替换；to 等于 from 时删除。
 * @param {Project} project @param {TextChange} change
 */
export function setText(project, change) {
  const { from, to } = change.replace;
  if (!from) throw new Error('要替换的文字不能为空');
  const key = changeKey(change);
  const rest = project.changes.filter((c) => changeKey(c) !== key);
  const changes = from === to ? rest : [...rest, { file: change.file, id: change.id, replace: { from, to: String(to) } }];
  return touch({ ...project, changes });
}

/** 按键删除改动。 */
export function removeChange(project, key) {
  return touch({ ...project, changes: project.changes.filter((c) => changeKey(c) !== key) });
}

/** 某条记录上的改动。 */
export function changesOf(project, file, id) {
  return project.changes.filter((c) => c.file === file && c.id === id);
}

function touch(p) {
  return { ...p, updatedAt: new Date().toISOString() };
}

/**
 * 改动 → 原版补丁操作。数值改动展开到所有副本；描述替换作用在所有包含原文的描述字段上。
 * 找不到的记录或字段作为问题返回，不生成操作。
 * @param {Project} project
 * @param {(file: string) => Record<string, any>} tableOf 官方数据表
 * @returns {{ ops: object[], problems: { key: string, message: string }[] }}
 */
export function toPatchOps(project, tableOf) {
  const ops = [];
  const problems = [];
  /** @type {Map<string, Map<string, string>>} 记录 → 描述路径 → 当前文字 */
  const texts = new Map();
  for (const c of project.changes) {
    const key = changeKey(c);
    const record = tableOf(c.file)?.[c.id];
    if (!record) {
      problems.push({ key, message: `找不到记录 ${c.file}/${c.id}，这个游戏版本中可能没有它。` });
      continue;
    }
    if ('replace' in c) {
      const rk = `${c.file}|${c.id}`;
      if (!texts.has(rk)) texts.set(rk, new Map(descriptionPaths(record).map((p) => [pathKey(p), getAt(record, p)])));
      const current = texts.get(rk);
      let hit = false;
      for (const [pk, text] of current) {
        const next = replaceLiteral(text, c.replace.from, c.replace.to);
        if (next !== text) {
          current.set(pk, next);
          hit = true;
        }
      }
      if (!hit) problems.push({ key, message: `描述里找不到“${c.replace.from}”。` });
      continue;
    }
    const kind = KIND_OF_TABLE[c.file];
    const field = numericFields(record, kind).find((f) => pathKey(f.path) === pathKey(c.path));
    if (!field) {
      problems.push({ key, message: `找不到数值 ${c.file}/${c.id} ${c.path.join('.')}。` });
      continue;
    }
    for (const path of [field.path, ...field.mirrors]) ops.push({ op: 'set', file: c.file, id: c.id, path, value: c.value });
  }
  for (const [rk, current] of texts) {
    const [file, id] = rk.split('|');
    const record = tableOf(file)[id];
    for (const [pk, text] of current) {
      const path = JSON.parse(pk);
      if (getAt(record, path) !== text) ops.push({ op: 'set', file, id, path, value: text });
    }
  }
  return { ops, problems };
}

/** 插件版本号的下一个修订号：0.1.0 → 0.1.1。 */
export function bumpPatch(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : '0.1.0';
}
