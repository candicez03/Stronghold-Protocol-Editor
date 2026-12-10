// 原版安装目录：检查是否可用、列出游戏版本、按需读取某个版本的数据表。
// 只读，不修改原版的任何文件（导出插件写入 plugins/<id>/，见 exporter.js）。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** 原版 package.json 的 name。 */
export const ORIGINAL_PACKAGE = 'stronghold-protocol-alliance';
/** 编辑器支持的原版版本线：0.4.x（插件 API 1–2）。 */
export const SUPPORTED_APP = { major: 0, minor: 4 };

/** 编辑器读取的数据表。backups 很大，只在用到自选干员时读取。 */
export const TABLES = ['bonds', 'bands', 'enemies', 'items', 'garrisons', 'tokens', 'chess', 'config', 'effects', 'choices', 'backups'];

export class InstallError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * @typedef {{ id: string, label: string, family: string, dir: string }} GameVersion
 */

/** 解析 x.y.z。 */
function parseAppVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? ''));
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

/**
 * 打开一个原版安装目录。不可用时抛出 InstallError，message 为面向用户的中文说明。
 * @param {string} dir
 */
export async function openInstall(dir) {
  if (!dir || typeof dir !== 'string') throw new InstallError('INSTALL_MISSING', '还没有选择原版的安装目录。');
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new InstallError('INSTALL_MISSING', `找不到这个文件夹：${root}`);
  }
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    throw new InstallError('INSTALL_NOT_GAME', '这个文件夹中没有原版的 package.json，请选择“卫戍协议”原版解压或克隆后的那一层文件夹。');
  }
  if (pkg.name !== ORIGINAL_PACKAGE) {
    throw new InstallError('INSTALL_NOT_GAME', `这个文件夹看起来不是“卫戍协议”原版（package.json 的 name 是 ${pkg.name ?? '空'}）。`);
  }
  const app = parseAppVersion(pkg.version);
  if (!app || app.major !== SUPPORTED_APP.major || app.minor !== SUPPORTED_APP.minor) {
    throw new InstallError(
      'INSTALL_VERSION',
      `原版版本是 ${pkg.version}，编辑器目前支持 ${SUPPORTED_APP.major}.${SUPPORTED_APP.minor}.x。`,
    );
  }
  for (const rel of ['shared/versions.js', 'server/index.js', 'data']) {
    if (!fs.existsSync(path.join(root, rel))) {
      throw new InstallError('INSTALL_INCOMPLETE', `原版文件不完整，缺少 ${rel}。`);
    }
  }
  let mod;
  try {
    mod = await import(pathToFileURL(path.join(root, 'shared/versions.js')).href);
  } catch (err) {
    throw new InstallError('INSTALL_INCOMPLETE', `读取原版的版本列表失败：${err instanceof Error ? err.message : err}`);
  }
  /** @type {GameVersion[]} */
  const versions = (mod.VERSIONS ?? [])
    .map((v) => ({ id: v.id, label: v.label, family: v.family, dir: v.dir ?? '' }))
    .filter((v) => fs.existsSync(path.join(root, 'data', v.dir, 'bonds.json')));
  if (!versions.length) throw new InstallError('INSTALL_INCOMPLETE', '原版中没有找到任何游戏版本的数据。');
  const preferred = versions.find((v) => v.id === mod.LOBBY_DEFAULT_VERSION) ?? versions[0];
  return new GameInstall(root, pkg.version, versions, preferred.id);
}

export class GameInstall {
  /**
   * @param {string} root @param {string} appVersion @param {GameVersion[]} versions @param {string} defaultVersion
   */
  constructor(root, appVersion, versions, defaultVersion) {
    this.root = root;
    this.appVersion = appVersion;
    this.versions = versions;
    this.defaultVersion = defaultVersion;
    /** @type {Map<string, unknown>} */
    this.cache = new Map();
  }

  get pluginsDir() {
    return path.join(this.root, 'plugins');
  }

  /** 插件 manifest 的 app 字段：与这份原版处于同一条 x.y 版本线。 */
  get appRange() {
    const v = parseAppVersion(this.appVersion);
    return `>=${v.major}.${v.minor}.0 <${v.major}.${v.minor + 1}.0`;
  }

  /** @param {string} versionId */
  version(versionId) {
    const v = this.versions.find((x) => x.id === versionId);
    if (!v) throw new InstallError('INSTALL_GAME_VERSION', `原版中没有这个游戏版本：${versionId}`);
    return v;
  }

  /** @param {string} versionId */
  dataDir(versionId) {
    return path.join(this.root, 'data', this.version(versionId).dir);
  }

  /**
   * 某个版本的一张数据表（有缓存，调用方不要修改返回值）。
   * @param {string} versionId @param {string} name
   * @returns {any}
   */
  table(versionId, name) {
    if (!TABLES.includes(name)) throw new Error(`未知的数据表：${name}`);
    const key = `${versionId}/${name}`;
    if (!this.cache.has(key)) {
      const file = path.join(this.dataDir(versionId), `${name}.json`);
      this.cache.set(key, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
    }
    return this.cache.get(key);
  }

  /**
   * 原版美术清单（data/assets.json，所有游戏版本共用）中的盟约图标：key → 网址（/assets/bond/x.png）。
   * 新盟约可以借用其中任意一个，插件中只写引用，不带图片。
   * @returns {Record<string, string>}
   */
  bondIcons() {
    if (!this.cache.has('art/bonds')) {
      let icons = {};
      try {
        const art = JSON.parse(fs.readFileSync(path.join(this.root, 'data', 'assets.json'), 'utf8'));
        icons = Object.fromEntries(Object.entries(art.bonds ?? {}).filter(([k, v]) => /^[A-Za-z0-9_]+$/.test(k) && typeof v === 'string'));
      } catch {
        icons = {};
      }
      this.cache.set('art/bonds', icons);
    }
    return /** @type {Record<string, string>} */ (this.cache.get('art/bonds'));
  }

  /** 原版美术清单中的召唤物外观（data/assets.json 的 tokens）：key → 清单条目。新召唤物可以借用。 */
  summonLooks() {
    if (!this.cache.has('art/tokens')) {
      let looks = {};
      try {
        const art = JSON.parse(fs.readFileSync(path.join(this.root, 'data', 'assets.json'), 'utf8'));
        looks = Object.fromEntries(Object.entries(art.tokens ?? {}).filter(([k, v]) => /^[A-Za-z0-9_]+$/.test(k) && v && typeof v === 'object'));
      } catch {
        looks = {};
      }
      this.cache.set('art/tokens', looks);
    }
    return /** @type {Record<string, any>} */ (this.cache.get('art/tokens'));
  }

  /** 官方召唤物外观的头像文件（供编辑器预览）；未下载美术时返回 null。 */
  summonLookFile(key) {
    const look = this.summonLooks()[key];
    const url = typeof look?.avatar === 'string' ? look.avatar : null;
    if (!url || !/^\/assets\/[A-Za-z0-9_/.-]+\.png$/.test(url) || url.includes('..')) return null;
    const file = path.join(this.root, 'public', ...url.split('/').filter(Boolean));
    return fs.existsSync(file) ? file : null;
  }

  /** 本机已下载的盟约图标文件；未下载美术时返回 null。 */
  bondIconFile(key) {
    const url = this.bondIcons()[key];
    if (!url || !/^\/assets\/[A-Za-z0-9_/.-]+\.png$/.test(url) || url.includes('..')) return null;
    const file = path.join(this.root, 'public', ...url.split('/').filter(Boolean));
    return fs.existsSync(file) ? file : null;
  }

  /** 供界面显示的摘要。 */
  summary() {
    return {
      root: this.root,
      appVersion: this.appVersion,
      versions: this.versions.map(({ id, label, family }) => ({ id, label, family })),
      defaultVersion: this.defaultVersion,
    };
  }
}
