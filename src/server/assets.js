// 原版的美术和音频：检查是否缺失、单独下载（运行原版自身的 tools/setup.mjs），并记录结果。
//
// 原版的素材来自社区整理的官方客户端资源。来源中本就不存在的文件（个别干员的背面模型、部分音效等），
// 原版每次准备时都会重试，但永远无法补全；此处把上次的结果告知用户，不在每次启动游戏时自动重试。
import fs from 'node:fs';
import path from 'node:path';
import { readLines, spawnScript, stopTree } from './proc.js';

/** @typedef {'idle'|'running'|'done'|'error'|'cancelled'} AssetState */

/** 原版准备步骤的进度行，例如 `[files] 1254/19358 ok=1254 skip=0 miss=0 err=0 98.7 MB 9.62 MB/s` */
const PROGRESS_RE = /^\[(\w+)\]\s+(\d+)\/(\d+)\s+ok=(\d+)\s+skip=(\d+)\s+miss=(\d+)\s+err=(\d+)\s+([\d.]+)\s*MB\s+([\d.]+)\s*MB\/s/;

const PHASE_LABEL = { files: '图片和音频', spine: '动画模型', fonts: '字体' };

/**
 * 原版目录中素材的情况。
 * @param {string} root
 */
export function assetStatus(root) {
  const dir = path.join(root, 'public', 'assets');
  let hasAssets = false;
  try {
    hasAssets = fs.readdirSync(dir).length > 0;
  } catch {
    hasAssets = false;
  }
  return { hasAssets, report: readReport(root) };
}

/** 原版上次下载素材时生成的报告（.cache/assets-report.json）：缺少哪些、哪些是必需的、哪些是网络错误。 */
export function readReport(root) {
  const file = path.join(root, '.cache', 'assets-report.json');
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    const count = (v) => (Array.isArray(v) ? v.length : 0);
    return {
      misses: count(r.misses),
      requiredMisses: count(r.requiredMisses),
      downloadErrors: count(r.downloadErrors),
      at: fs.statSync(file).mtime.toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * 从一行输出中读取进度。
 * @param {string} line
 */
export function parseProgress(line) {
  const m = PROGRESS_RE.exec(line.trim());
  if (!m) return null;
  return {
    phase: m[1],
    label: PHASE_LABEL[m[1]] ?? m[1],
    done: Number(m[2]),
    total: Number(m[3]),
    ok: Number(m[4]),
    skip: Number(m[5]),
    miss: Number(m[6]),
    err: Number(m[7]),
    mb: Number(m[8]),
    speed: Number(m[9]),
  };
}

export class AssetTask {
  /**
   * @param {{ log?: (line: string) => void, onFinished?: (root: string, result: object) => void }} [o]
   */
  constructor({ log = () => {}, onFinished = () => {} } = {}) {
    this.log = log;
    this.onFinished = onFinished;
    /** @type {AssetState} */
    this.state = 'idle';
    this.root = null;
    this.progress = null;
    this.error = null;
    this.result = null;
    /** @type {string[]} */
    this.lines = [];
    /** @type {import('node:child_process').ChildProcess | null} */
    this.child = null;
    /** @type {Promise<void>} */
    this.job = Promise.resolve();
  }

  get busy() {
    return this.state === 'running';
  }

  info() {
    return { state: this.state, progress: this.progress, error: this.error, result: this.result, log: this.lines.slice(-30) };
  }

  /**
   * 开始下载（立即返回）。
   * @param {string} root 原版目录
   * @param {{ mirror?: boolean }} [o] mirror：GitHub 下载使用国内加速（原版自身的镜像选项）
   */
  start(root, { mirror = false } = {}) {
    if (this.busy) return this.info();
    const setup = path.join(root, 'tools', 'setup.mjs');
    if (!fs.existsSync(setup)) {
      this.state = 'error';
      this.error = '这份原版没有 tools/setup.mjs，无法自动下载素材。请按原版的说明准备。';
      return this.info();
    }
    this.state = 'running';
    this.root = root;
    this.progress = null;
    this.error = null;
    this.result = null;
    this.lines = [];
    const child = spawnScript([setup, '--quiet'], { cwd: root, env: mirror ? { SP_ASSET_SOURCE: 'mirror' } : {} });
    this.child = child;
    readLines(child, (line) => {
      const p = parseProgress(line);
      if (p) this.progress = p;
      this.lines.push(line);
      if (this.lines.length > 300) this.lines.splice(0, this.lines.length - 300);
      if (!p) this.log(`[assets] ${line}`);
    });
    this.job = new Promise((resolve) => {
      child.on('error', (err) => {
        if (this.child !== child) return resolve();
        this.child = null;
        this.state = 'error';
        this.error = `无法运行原版的准备步骤：${err.message}`;
        resolve();
      });
      child.on('exit', (code) => {
        if (this.child !== child) return resolve();
        this.child = null;
        const report = readReport(root);
        const last = this.progress;
        this.result = report ?? (last ? { misses: last.miss, requiredMisses: 0, downloadErrors: last.err, at: new Date().toISOString() } : null);
        if (code === 0) {
          this.state = 'done';
          if (this.result) this.onFinished(root, this.result);
        } else {
          this.state = 'error';
          this.error = `原版的准备步骤没有完成（退出码 ${code}）。下面是它最后的输出。`;
        }
        resolve();
      });
    });
    return this.info();
  }

  /** 取消。已下载的文件保留，下次只补全缺少的部分。 */
  async cancel() {
    const child = this.child;
    if (!child) return this.info();
    this.child = null;
    this.state = 'cancelled';
    await stopTree(child);
    return this.info();
  }
}
