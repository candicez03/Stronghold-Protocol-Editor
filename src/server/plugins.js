// 插件管理：列出原版 plugins/ 中的插件，删除（移到 plugins/_removed/，与原版插件工作室的做法一致，不直接删除）、
// 恢复、彻底删除、在文件夹中显示。
//
// 游戏运行时，删除操作交给原版自己的插件工作室接口（POST /studio/api/plugins/remove，带上 plugins/.studio-key 中的密钥）：
// 该接口会拒绝正被房间使用的插件，删除后立即重新读取插件。游戏未运行时，由编辑器自行移动文件夹。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { MARKER } from './exporter.js';

export const REMOVED_DIR = '_removed';
/** 插件 id = 文件夹名：2–32 个小写字母、数字和 -（原版 shared/plugins/manifest.js isPluginId）。 */
const ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
/** 移走后的文件夹名：<id>-<UTC 时间>（同名时再加 -2、-3 …），与原版 movePluginAside 一致。 */
const REMOVED_RE = /^([a-z0-9][a-z0-9-]{1,31})-(\d{8})-(\d{6})-(\d{3})(?:-(\d+))?$/;
const KEY_FILE = '.studio-key';
const KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;
const CLASS_LABEL = { content: '内容', script: '脚本', ui: '界面', visual: '外观', pack: '资源包' };
const MAX_FILES = 5000;

export class PluginError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** 与原版 install.js 的 stamp() 相同：UTC 的 年月日-时分秒-毫秒。 */
export function stamp(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${p(d.getUTCMilliseconds(), 3)}`;
}

/** 移走的文件夹名 → { id, removedAt }；不符合该格式时返回 null。 */
export function parseRemovedName(name) {
  const m = REMOVED_RE.exec(String(name));
  if (!m) return null;
  const [, id, ymd, hms, ms] = m;
  const iso = `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}T${hms.slice(0, 2)}:${hms.slice(2, 4)}:${hms.slice(4, 6)}.${ms}Z`;
  return { id, removedAt: Number.isNaN(Date.parse(iso)) ? null : iso };
}

/** 一个真实的文件夹（不是符号链接）。 */
function realDir(p) {
  const st = fs.lstatSync(p, { throwIfNoEntry: false });
  return !!st && st.isDirectory() && !st.isSymbolicLink();
}

/** 文件夹中文件的总大小（不跟随符号链接；文件过多时只统计前 MAX_FILES 个）。 */
function folderSize(dir) {
  let bytes = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length && files < MAX_FILES) {
    const d = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        files++;
        try {
          bytes += fs.statSync(p).size;
        } catch {
          // 无法读取时不计入
        }
      }
    }
  }
  return bytes;
}

function readManifest(dir) {
  try {
    const file = path.join(dir, 'plugin.json');
    if (fs.statSync(file).size > 1024 * 1024) return { error: 'plugin.json 太大了' };
    return { manifest: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { error: err?.code === 'ENOENT' ? '没有 plugin.json' : 'plugin.json 读不出来' };
  }
}

function text(v, max = 200) {
  if (typeof v === 'string') return v.slice(0, max);
  if (v && typeof v === 'object') {
    const s = v.zh ?? v['zh-CN'] ?? v.en ?? Object.values(v).find((x) => typeof x === 'string');
    return typeof s === 'string' ? s.slice(0, max) : '';
  }
  return '';
}

/** 判断该文件夹是否由本编辑器导出；是则返回工程 id。 */
function editorProject(dir) {
  try {
    const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8').slice(0, 20000);
    const i = readme.indexOf(MARKER);
    if (i < 0) return null;
    return /^[A-Za-z0-9_-]{1,64}/.exec(readme.slice(i + MARKER.length))?.[0] ?? null;
  } catch {
    return null;
  }
}

/** 默认的“在文件夹中显示”：macOS 使用 open -R，Windows 使用资源管理器，其他系统打开所在文件夹。 */
export function defaultReveal(target) {
  return new Promise((resolve, reject) => {
    const done = (err) => (err ? reject(err) : resolve());
    if (process.platform === 'darwin') execFile('open', ['-R', target], done);
    else if (process.platform === 'win32') execFile('explorer.exe', [`/select,${target}`], () => resolve()); // explorer 成功时也返回 1
    else execFile('xdg-open', [path.dirname(target)], done);
  });
}

export class PluginShelf {
  /**
   * @param {{
   *   pluginsDir: () => string | null,
   *   gameInfo: () => Promise<{ status: string, url?: string }>,
   *   versionLabel?: (id: string) => string | null,
   *   projectName?: (id: string) => string | null,
   *   reveal?: (target: string) => Promise<void> | void,
   *   fetchImpl?: typeof fetch,
   *   log?: (line: string) => void,
   * }} o
   *   pluginsDir：当前原版的 plugins/（未选择原版时为 null）；gameInfo：游戏服务器的状态和地址；
   *   projectName：本编辑器中有该工程时返回名字；reveal：桌面版调用系统的“在访达 / 资源管理器中显示”
   */
  constructor({ pluginsDir, gameInfo, versionLabel = () => null, projectName = () => null, reveal = defaultReveal, fetchImpl = fetch, log = () => {} }) {
    Object.assign(this, { pluginsDir, gameInfo, versionLabel, projectName, reveal, fetchImpl, log });
  }

  dir() {
    const dir = this.pluginsDir();
    if (!dir) throw new PluginError(409, '还没有选择原版的安装目录。');
    return dir;
  }

  /** plugins/<id>：id 合法，且确实是 plugins/ 中该名字的真实文件夹（大小写也须一致）。 */
  pluginPath(id) {
    const dir = this.dir();
    if (!ID_RE.test(String(id))) throw new PluginError(400, '插件 id 不对。');
    const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const p = path.join(dir, id);
    if (!names.includes(id) || !realDir(p)) throw new PluginError(404, `找不到插件 ${id}，可能已被删除。`);
    return p;
  }

  /** plugins/_removed/<name>。 */
  removedPath(name) {
    const dir = this.dir();
    if (!parseRemovedName(name)) throw new PluginError(400, '名字不对。');
    const root = path.join(dir, REMOVED_DIR);
    const p = path.join(root, name);
    if (!realDir(root) || !fs.readdirSync(root).includes(name) || !realDir(p)) throw new PluginError(404, '找不到这个已删除的插件。');
    return p;
  }

  describe(id, p) {
    const { manifest: m, error } = readManifest(p);
    const project = editorProject(p);
    let modified = null;
    try {
      modified = fs.statSync(path.join(p, 'plugin.json')).mtime.toISOString();
    } catch {
      try {
        modified = fs.statSync(p).mtime.toISOString();
      } catch {
        modified = null;
      }
    }
    return {
      id,
      name: (m && text(m.name)) || id,
      description: m ? text(m.description, 400) : '',
      version: m && typeof m.version === 'string' ? m.version.slice(0, 40) : '',
      kind: m && typeof m.class === 'string' ? CLASS_LABEL[m.class] ?? m.class.slice(0, 20) : '',
      authors: m && Array.isArray(m.authors) ? m.authors.filter((a) => typeof a === 'string').map((a) => a.slice(0, 60)).slice(0, 8) : [],
      license: m && typeof m.license === 'string' ? m.license.slice(0, 60) : '',
      versions: m && Array.isArray(m.versions) ? m.versions.filter((v) => typeof v === 'string').slice(0, 12).map((v) => ({ id: v, label: this.versionLabel(v) ?? v })) : [],
      app: m && typeof m.app === 'string' ? m.app.slice(0, 40) : '',
      problem: error ?? null,
      editor: project ? { projectId: project, projectName: this.projectName(project) } : null,
      size: folderSize(p),
      modified,
    };
  }

  async list() {
    const dir = this.dir();
    const plugins = [];
    const removed = [];
    if (realDir(dir)) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory() || !ID_RE.test(e.name)) continue; // _template、_removed、.studio-key、README.md 等
        plugins.push(this.describe(e.name, path.join(dir, e.name)));
      }
      const root = path.join(dir, REMOVED_DIR);
      if (realDir(root)) {
        for (const e of fs.readdirSync(root, { withFileTypes: true })) {
          const parsed = e.isDirectory() ? parseRemovedName(e.name) : null;
          if (!parsed) continue;
          const d = this.describe(parsed.id, path.join(root, e.name));
          removed.push({ entry: e.name, id: parsed.id, name: d.name, version: d.version, removedAt: parsed.removedAt, size: d.size, editor: d.editor });
        }
      }
    }
    plugins.sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id));
    removed.sort((a, b) => String(b.removedAt).localeCompare(String(a.removedAt)));
    const game = await this.gameInfo().catch(() => ({ status: 'stopped' }));
    return { dir, plugins, removed, gameRunning: game.status === 'running' || game.status === 'external' };
  }

  /** 删除：移到 plugins/_removed/<id>-<时间>/。游戏运行时交给原版的插件工作室。 */
  async remove(id) {
    const p = this.pluginPath(id);
    const game = await this.gameInfo().catch(() => ({ status: 'stopped' }));
    if ((game.status === 'running' || game.status === 'external') && game.url) {
      const to = await this.removeThroughStudio(id, game.url);
      this.log(`[plugins] ${id}：通过原版的插件工作室删除，移到 plugins/${to}`);
      return { id, to, via: 'studio' };
    }
    const to = moveAside(path.dirname(p), id);
    this.log(`[plugins] ${id}：移到 plugins/${REMOVED_DIR}/${path.basename(to)}`);
    return { id, to: `${REMOVED_DIR}/${path.basename(to)}`, via: 'disk' };
  }

  async removeThroughStudio(id, gameUrl) {
    const busy = '游戏正在运行，且无法通过原版的插件工作室删除。请先停止游戏再删除。';
    let key = null;
    try {
      const file = path.join(this.dir(), KEY_FILE);
      const st = fs.lstatSync(file);
      if (st.isFile() && st.size < 256) key = fs.readFileSync(file, 'utf8').trim();
    } catch {
      key = null;
    }
    if (!key || !KEY_RE.test(key)) throw new PluginError(409, busy);
    let res;
    let data;
    try {
      res = await this.fetchImpl(new URL('studio/api/plugins/remove', gameUrl).href, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sp-studio': key },
        body: JSON.stringify({ ids: [id] }),
        signal: AbortSignal.timeout(15000),
      });
      data = await res.json().catch(() => null);
    } catch {
      throw new PluginError(409, busy);
    }
    if (!res.ok || !data) throw new PluginError(409, busy);
    const done = (data.removed ?? []).find((r) => r.id === id);
    if (done) return String(done.to);
    const refused = (data.refused ?? []).find((r) => r.id === id);
    if (refused?.error === 'PLUGIN_STUDIO_IN_USE') {
      const rooms = refused.params?.rooms ? `（房间 ${String(refused.params.rooms).slice(0, 80)}）` : '';
      throw new PluginError(409, `有房间正在用这个插件${rooms}。请在房间的“插件”面板中停用它，或者等所有人退出房间后再删除。`);
    }
    if (refused?.error === 'PLUGIN_UNKNOWN') throw new PluginError(404, `游戏那边找不到插件 ${id}，可能已被删除。`);
    throw new PluginError(409, busy);
  }

  /** 从 plugins/_removed/ 放回 plugins/<id>。 */
  async restore(entry) {
    const src = this.removedPath(entry);
    const { id } = parseRemovedName(entry);
    const dest = path.join(this.dir(), id);
    if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw new PluginError(409, `已存在名为 ${id} 的插件。请先删除它，再恢复这个插件。`);
    fs.renameSync(src, dest);
    this.log(`[plugins] ${id}：从 plugins/${REMOVED_DIR}/${entry} 恢复`);
    const game = await this.gameInfo().catch(() => ({ status: 'stopped' }));
    return { restored: id, gameRunning: game.status === 'running' || game.status === 'external' };
  }

  /** 彻底删除 plugins/_removed/ 中的一项。 */
  purge(entry) {
    const p = this.removedPath(entry);
    fs.rmSync(p, { recursive: true, force: false });
    this.log(`[plugins] 彻底删除 plugins/${REMOVED_DIR}/${entry}`);
    return { purged: entry };
  }

  /** 在系统的文件管理器中显示插件文件夹（或已删除的副本，或整个 plugins/）。 */
  async show({ id, entry } = {}) {
    let target;
    if (id) target = this.pluginPath(id);
    else if (entry) target = this.removedPath(entry);
    else {
      target = this.dir();
      if (!realDir(target)) throw new PluginError(404, '这份原版还没有 plugins 文件夹。');
    }
    try {
      await this.reveal(target);
    } catch {
      throw new PluginError(500, `无法打开文件夹。插件位于：${target}`);
    }
    return { shown: true };
  }
}

/** 把 plugins/<id> 移到 plugins/_removed/<id>-<时间>/（与原版 movePluginAside 一致：只移动，不删除）。 */
export function moveAside(pluginsDir, id) {
  const root = path.join(pluginsDir, REMOVED_DIR);
  fs.mkdirSync(root, { recursive: true });
  if (!realDir(root)) throw new PluginError(500, `plugins/${REMOVED_DIR} 不是普通文件夹，无法把插件移入。`);
  const base = `${id}-${stamp()}`;
  let dest = path.join(root, base);
  for (let n = 2; fs.lstatSync(dest, { throwIfNoEntry: false }); n++) {
    if (n > 50) throw new PluginError(500, `${id} 移不走。`);
    dest = path.join(root, `${base}-${n}`);
  }
  fs.renameSync(path.join(pluginsDir, id), dest);
  return dest;
}
