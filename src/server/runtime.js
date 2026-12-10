// 查找一个真正的 Node.js 来运行原版（游戏服务器、准备步骤、检查器）。
//
// 不能使用编辑器自身运行时的原因：桌面版中 process.execPath 为 Electron，需要依靠 ELECTRON_RUN_AS_NODE 才能按 Node 运行。
// 原版启动沙箱子进程（进入房间时的脚本检查、对局）时会替换整套环境变量，该变量也被丢弃，子进程被当作桌面应用启动，
// 一直阻塞到超时，导致所有脚本插件都无法进入房间。使用真正的 Node 时子进程也是 Node，与用户自行用 Node 启动原版完全相同。
//
// 查找顺序：
//   1. 编辑器本身运行在 Node 上（npm run serve、测试）：直接使用；
//   2. 环境变量 SP_EDITOR_NODE；
//   3. 安装包自带的 Node（resources/node/，见 scripts/fetch-node.mjs）；
//   4. 本机安装的 Node（PATH 和常见安装位置），版本需满足原版的要求。
// 都没有时退回 Electron + ELECTRON_RUN_AS_NODE：游戏可以启动，但脚本插件无法进入房间，界面会提示。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? 'node.exe' : 'node';

/**
 * @typedef {{ path: string, version: string, source: 'self'|'env'|'bundled'|'system'|'electron', ok: boolean }} NodeRuntime
 * ok 为 false 只在退回 Electron 时出现。
 */

/** 原版 package.json 中 engines.node 要求的最低主版本（只识别 ">=N" 写法），无法读取时为 22。 */
export function requiredMajor(gameDir) {
  try {
    const want = JSON.parse(fs.readFileSync(path.join(gameDir, 'package.json'), 'utf8'))?.engines?.node;
    const m = /^\s*>=?\s*v?(\d+)/.exec(String(want ?? ''));
    if (m) return Number(m[1]);
  } catch {
    /* 不存在或无法读取 */
  }
  return 22;
}

const major = (version) => Number(/^v?(\d+)/.exec(version)?.[1] ?? 0);

/** 运行 `node -v`，无法获取版本时为 null。 */
function versionOf(file) {
  try {
    if (!fs.statSync(file).isFile()) return null;
    const out = execFileSync(file, ['-v'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      // 该变量会让 Electron 以 Node 方式运行；此处查找的是真正的 Node，因此去掉该变量，避免把 Electron 误认为 Node
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    }).trim();
    return /^v\d+\.\d+\.\d+/.test(out) ? out : null;
  } catch {
    return null;
  }
}

/** 本机可能安装 Node 的位置。桌面应用从 Finder 启动时 PATH 很短，因此也检查常见安装位置。 */
export function systemCandidates(env = process.env, home = os.homedir()) {
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  if (IS_WIN) {
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]) {
      if (base) dirs.push(path.join(base, 'nodejs'));
    }
    if (env.NVM_SYMLINK) dirs.push(env.NVM_SYMLINK);
    if (env.APPDATA) dirs.push(...versionDirs(path.join(env.APPDATA, 'nvm'), ''));
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(home, '.volta', 'bin'), path.join(home, '.local', 'bin'));
    dirs.push(...versionDirs(path.join(home, '.nvm', 'versions', 'node'), 'bin'));
    dirs.push(...versionDirs(path.join(home, '.local', 'share', 'fnm', 'node-versions'), path.join('installation', 'bin')));
    dirs.push(...versionDirs(path.join(home, '.fnm', 'node-versions'), path.join('installation', 'bin')));
    dirs.push(...versionDirs(path.join(home, '.asdf', 'installs', 'nodejs'), 'bin'));
  }
  return [...new Set(dirs.map((d) => path.join(d, EXE)))];
}

/** dir 下每个版本文件夹中的 sub，新版本排在前面。 */
function versionDirs(dir, sub) {
  try {
    return fs
      .readdirSync(dir)
      .sort((a, b) => major(b) - major(a) || b.localeCompare(a, 'en', { numeric: true }))
      .map((v) => path.join(dir, v, sub));
  } catch {
    return [];
  }
}

/** 安装包自带的 Node 的位置（开发环境中没有）。 */
export function bundledNode(resourcesPath = process.resourcesPath) {
  return resourcesPath ? path.join(resourcesPath, 'node', EXE) : null;
}

const cache = new Map();

/**
 * @param {{ minMajor?: number, env?: NodeJS.ProcessEnv, resourcesPath?: string, isElectron?: boolean, candidates?: string[] }} [o]
 * @returns {NodeRuntime}
 */
export function findNode({ minMajor = 22, env = process.env, resourcesPath = process.resourcesPath, isElectron = !!process.versions.electron, candidates } = {}) {
  const key = JSON.stringify([minMajor, env.SP_EDITOR_NODE ?? '', resourcesPath ?? '', isElectron, candidates ?? null]);
  if (cache.has(key)) return cache.get(key);
  const found = search({ minMajor, env, resourcesPath, isElectron, candidates });
  cache.set(key, found);
  return found;
}

function search({ minMajor, env, resourcesPath, isElectron, candidates }) {
  if (!isElectron) return { path: process.execPath, version: process.version, source: 'self', ok: true };
  /** @type {[string | null | undefined, NodeRuntime['source']][]} */
  const tries = [[env.SP_EDITOR_NODE, 'env'], [bundledNode(resourcesPath), 'bundled'], ...(candidates ?? systemCandidates(env)).map((c) => /** @type {const} */ ([c, 'system']))];
  for (const [file, source] of tries) {
    if (!file) continue;
    const version = versionOf(file);
    if (version && major(version) >= minMajor) return { path: file, version, source, ok: true };
  }
  return { path: process.execPath, version: `v${process.versions.node}`, source: 'electron', ok: false };
}

/** 运行子进程的环境变量：退回 Electron 时使其按 Node 运行，使用真正的 Node 时去掉该变量。 */
export function runtimeEnv(runtime, env) {
  const out = { ...env };
  if (runtime.source === 'electron') out.ELECTRON_RUN_AS_NODE = '1';
  else delete out.ELECTRON_RUN_AS_NODE;
  return out;
}

/** 供界面显示的一句说明。 */
export function describeRuntime(runtime) {
  const where = { self: '编辑器自己的 Node', env: 'SP_EDITOR_NODE 指定的 Node', bundled: '安装包自带的 Node', system: '电脑上装的 Node', electron: '编辑器内置的运行时' }[runtime.source];
  return `${where} ${runtime.version}`;
}
