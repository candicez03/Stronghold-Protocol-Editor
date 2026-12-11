// 下载并解压固定版本的原版 Release（供未安装原版的用户使用）。
// 下载可以中断后续传（.part 文件保留在目标位置旁），下载完成后按 original.js 中记录的 SHA-256 校验，
// 再解压到临时文件夹，最后整体移动到 <位置>/Stronghold-Protocol。
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
import { GITHUB_MIRROR, ORIGINAL, packageUrl } from './original.js';

/** @typedef {'idle'|'downloading'|'verifying'|'extracting'|'done'|'error'|'cancelled'} DownloadState */

export class DownloadError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class Cancelled extends Error {}

const MB = 1024 * 1024;

/** 解压后大约占用的空间（相对压缩包）；完整包中主要是已压缩的图片和音频，预留足够余量。 */
const EXTRACT_RATIO = 1.4;

/**
 * 打开 zip（按需读取条目）。
 * @param {string} file
 * @returns {Promise<import('yauzl').ZipFile>}
 */
function openZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true, strictFileNames: false, validateEntrySizes: true }, (err, zip) => (err ? reject(err) : resolve(zip)));
  });
}

export class OriginalDownloader {
  /**
   * @param {{
   *   packages?: typeof ORIGINAL.packages,
   *   folder?: string,
   *   urlOf?: (kind: string) => string,
   *   mirror?: string,
   *   onInstalled?: (dir: string) => Promise<void> | void,
   *   log?: (line: string) => void,
   * }} [o]
   */
  constructor({ packages = ORIGINAL.packages, folder = ORIGINAL.folder, urlOf = packageUrl, mirror = GITHUB_MIRROR, onInstalled = () => {}, log = () => {} } = {}) {
    this.packages = packages;
    this.folder = folder;
    this.urlOf = urlOf;
    this.mirror = mirror;
    this.onInstalled = onInstalled;
    this.log = log;
    this.reset();
  }

  reset() {
    /** @type {DownloadState} */
    this.state = 'idle';
    this.kind = null;
    this.received = 0;
    this.total = 0;
    this.files = 0;
    this.filesTotal = 0;
    this.target = null;
    this.error = null;
    this.speed = 0;
    /** @type {AbortController | null} */
    this.abort = null;
    /** @type {Promise<void>} */
    this.job = Promise.resolve();
  }

  get busy() {
    return this.state === 'downloading' || this.state === 'verifying' || this.state === 'extracting';
  }

  info() {
    return {
      state: this.state,
      kind: this.kind,
      received: this.received,
      total: this.total,
      files: this.files,
      filesTotal: this.filesTotal,
      target: this.target,
      error: this.error,
      speed: Math.round(this.speed),
    };
  }

  /**
   * 开始下载并立即返回；进度见 info()，`job` 在结束（成功、失败或取消）时完成。
   * @param {{ kind: string, parentDir: string, useMirror?: boolean }} o
   */
  start({ kind, parentDir, useMirror = false }) {
    if (this.busy) throw new DownloadError('DOWNLOAD_BUSY', '正在下载中。');
    const pkg = this.packages[kind];
    if (!pkg) throw new DownloadError('DOWNLOAD_KIND', `未知的下载包：${kind}`);
    if (!parentDir || !path.isAbsolute(parentDir)) throw new DownloadError('DOWNLOAD_DIR', '请填写完整的文件夹路径。');
    const parent = path.resolve(parentDir);
    const target = path.join(parent, this.folder);
    if (fs.existsSync(target)) {
      throw new DownloadError('DOWNLOAD_EXISTS', `这个位置已经有一个 ${this.folder} 文件夹了：${target}。如果它就是原版，请直接使用；否则请换一个位置。`);
    }
    fs.mkdirSync(parent, { recursive: true });
    const partBytes = fileSize(path.join(parent, `.sp-editor-${pkg.file}.part`));
    const need = pkg.size - Math.min(partBytes, pkg.size) + pkg.size * EXTRACT_RATIO + 100 * MB;
    const free = freeBytes(parent);
    if (free !== null && free < need) {
      throw new DownloadError('DOWNLOAD_SPACE', `磁盘空间不足：需要大约 ${gb(need)}，这个位置只剩 ${gb(free)}。请换一个位置或清理一些空间。`);
    }
    this.reset();
    this.state = 'downloading';
    this.kind = kind;
    this.total = pkg.size;
    this.target = target;
    this.abort = new AbortController();
    const url = (useMirror ? this.mirror : '') + this.urlOf(kind);
    this.job = this.run({ pkg, parent, target, url, signal: this.abort.signal });
    return this.info();
  }

  /** 取消。已下载的部分会保留，下次继续下载。 */
  cancel() {
    if (!this.busy) return this.info();
    this.abort?.abort();
    return this.info();
  }

  /**
   * @param {{ pkg: { file: string, size: number, sha256: string }, parent: string, target: string, url: string, signal: AbortSignal }} o
   */
  async run({ pkg, parent, target, url, signal }) {
    const part = path.join(parent, `.sp-editor-${pkg.file}.part`);
    const tmp = path.join(parent, `.sp-editor-extract-${crypto.randomBytes(4).toString('hex')}`);
    try {
      const digest = await this.download(url, part, pkg, signal);
      this.state = 'verifying';
      if (digest !== pkg.sha256) {
        fs.rmSync(part, { force: true });
        throw new DownloadError('DOWNLOAD_HASH', '下载的文件未通过校验（可能是网络中断或镜像出错），已删除，请重新下载。');
      }
      this.state = 'extracting';
      await this.extract(part, tmp, signal);
      const extracted = path.join(tmp, this.folder);
      if (!fs.existsSync(path.join(extracted, 'package.json'))) throw new DownloadError('DOWNLOAD_LAYOUT', '压缩包中没有找到原版的文件。');
      if (fs.existsSync(target)) throw new DownloadError('DOWNLOAD_EXISTS', `${target} 在下载期间被占用了，请换一个位置。`);
      fs.renameSync(extracted, target);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(part, { force: true });
      await this.onInstalled(target);
      this.state = 'done';
      this.log(`[download] 原版已安装到 ${target}`);
    } catch (err) {
      fs.rmSync(tmp, { recursive: true, force: true });
      if (err instanceof Cancelled || signal.aborted) {
        this.state = 'cancelled';
        this.error = null;
      } else {
        this.state = 'error';
        this.error = err instanceof DownloadError ? err.message : `下载或解压失败：${err?.message ?? err}`;
        this.log(`[download] ${this.error}`);
      }
    }
  }

  /**
   * 下载到 .part，可以从上次中断处继续。返回整个文件的 SHA-256。
   * @returns {Promise<string>}
   */
  async download(url, part, pkg, signal) {
    const hash = crypto.createHash('sha256');
    let have = fileSize(part);
    if (have > pkg.size) {
      fs.rmSync(part, { force: true });
      have = 0;
    }
    if (have > 0) {
      // 先把已有部分计入校验
      for await (const chunk of fs.createReadStream(part)) hash.update(chunk);
    }
    this.received = have;
    if (have === pkg.size) return hash.digest('hex');
    let res;
    try {
      res = await fetch(url, { signal, headers: have > 0 ? { range: `bytes=${have}-` } : {}, redirect: 'follow' });
    } catch (err) {
      if (signal.aborted) throw new Cancelled();
      throw new DownloadError('DOWNLOAD_NETWORK', `无法连接下载服务器（${err?.cause?.code ?? err?.message ?? err}）。国内网络可以勾选“使用国内加速”后重试。`);
    }
    if (!(res.status === 200 || res.status === 206)) {
      throw new DownloadError('DOWNLOAD_HTTP', `下载服务器返回了错误（HTTP ${res.status}）。请稍后重试，或者更换网络。`);
    }
    if (res.status === 200 && have > 0) {
      // 服务器不支持续传：从头开始
      this.received = 0;
      return this.receive(res, part, false, crypto.createHash('sha256'), signal);
    }
    return this.receive(res, part, have > 0, hash, signal);
  }

  /** 把响应写入 .part，同时计算校验和速度。 */
  async receive(res, part, append, hash, signal) {
    const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
    let windowStart = Date.now();
    let windowBytes = 0;
    try {
      for await (const chunk of res.body) {
        if (signal.aborted) throw new Cancelled();
        hash.update(chunk);
        this.received += chunk.length;
        windowBytes += chunk.length;
        const now = Date.now();
        if (now - windowStart >= 1000) {
          this.speed = (windowBytes * 1000) / (now - windowStart);
          windowStart = now;
          windowBytes = 0;
        }
        if (!out.write(chunk)) await once(out, 'drain');
      }
    } catch (err) {
      if (signal.aborted || err instanceof Cancelled) throw new Cancelled();
      throw new DownloadError('DOWNLOAD_NETWORK', `下载中断了（${err?.cause?.code ?? err?.message ?? err}）。再次下载时会从断点继续。`);
    } finally {
      out.end();
      await once(out, 'close').catch(() => {});
    }
    return hash.digest('hex');
  }

  /** 解压到 tmp。只取顶层文件夹中的内容；不跟随链接，不写到 tmp 之外。 */
  async extract(file, tmp, signal) {
    const zip = await openZip(file);
    this.filesTotal = zip.entryCount;
    this.files = 0;
    const prefix = `${this.folder}/`;
    fs.mkdirSync(tmp, { recursive: true });
    await new Promise((resolve, reject) => {
      const fail = (err) => {
        try {
          zip.close();
        } catch {
          /* 已关闭 */
        }
        reject(err);
      };
      zip.on('error', fail);
      zip.on('end', resolve);
      zip.on('entry', (entry) => {
        if (signal.aborted) return fail(new Cancelled());
        this.files++;
        const name = entry.fileName.replace(/\\/g, '/');
        if (!name.startsWith(prefix) && name !== this.folder) return zip.readEntry();
        const dest = path.join(tmp, ...name.split('/'));
        if (!dest.startsWith(tmp + path.sep)) return fail(new DownloadError('DOWNLOAD_LAYOUT', `压缩包里有不安全的路径：${name}`));
        const mode = (entry.externalFileAttributes >>> 16) & 0o170777;
        if ((mode & 0o170000) === 0o120000) return zip.readEntry(); // 符号链接：跳过
        if (name.endsWith('/')) {
          fs.mkdirSync(dest, { recursive: true });
          return zip.readEntry();
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        zip.openReadStream(entry, (err, stream) => {
          if (err) return fail(err);
          const out = fs.createWriteStream(dest, { mode: mode & 0o777 ? (mode & 0o777) | 0o600 : 0o644 });
          stream.on('error', fail);
          out.on('error', fail);
          out.on('close', () => zip.readEntry());
          stream.pipe(out);
        });
      });
      zip.readEntry();
    });
  }
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function freeBytes(dir) {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

function gb(bytes) {
  return bytes >= 1024 * MB ? `${(bytes / 1024 / MB).toFixed(1)} GB` : `${Math.ceil(bytes / MB)} MB`;
}
