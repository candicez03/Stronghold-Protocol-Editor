// 开房使用的第三方工具：cloudflared（Cloudflare 免注册隧道）和 frpc（frp 客户端）。
// 固定版本，首次使用时从官方 GitHub Release 下载到编辑器的数据目录，校验 SHA-256 后解压。不打包进安装包。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

/**
 * 每个平台一个文件。kind：bin 为可执行文件本身，tgz / zip 需要从压缩包中取出 member。
 * sha256 为 GitHub 为每个发布文件计算的摘要（Release API 的 digest 字段），与 frp 的 frp_sha256_checksums.txt 一致。
 * 注意：cloudflared 的 Release 说明中 macOS 的两行是压缩包内程序本身的摘要，不是 .tgz 的摘要。
 */
export const TOOLS = Object.freeze({
  cloudflared: {
    label: 'cloudflared（Cloudflare 隧道）',
    version: '2026.11.1',
    url: (f) => `https://github.com/cloudflare/cloudflared/releases/download/2026.11.1/${f}`,
    files: {
      'darwin-arm64': { file: 'cloudflared-darwin-arm64.tgz', kind: 'tgz', member: 'cloudflared', sha256: '02fe4bcf08f2c09699cff30658228a739a0c47fb75f3653d1b8772a27ade4462', size: 19898712 },
      'darwin-x64': { file: 'cloudflared-darwin-amd64.tgz', kind: 'tgz', member: 'cloudflared', sha256: '5e0403b188dfee71fbd9b995e7dc9910d61b661c52371935ab6475d41185632f', size: 21857340 },
      'win32-x64': { file: 'cloudflared-windows-amd64.exe', kind: 'bin', sha256: '341deda3db5ec498a0482254d6c38c0b7cf01a30c37bb5dd95d2216d08955e35', size: 55483112 },
      'linux-x64': { file: 'cloudflared-linux-amd64', kind: 'bin', sha256: '97bb3b02d23a5980fc9c15a1a270e692da1923f103f920d5b16d4931d5ab55e7', size: 40346301 },
    },
    bin: process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared',
  },
  frpc: {
    label: 'frpc（frp 客户端）',
    version: '0.72.0',
    url: (f) => `https://github.com/fatedier/frp/releases/download/v0.72.0/${f}`,
    files: {
      'darwin-arm64': { file: 'frp_0.72.0_darwin_arm64.tar.gz', kind: 'tgz', member: 'frp_0.72.0_darwin_arm64/frpc', sha256: '6e8576c5b6b9914a86850f6ff4fb81c5a09e706f91f70f64d5f398558bdc9db8', size: 13217943 },
      'darwin-x64': { file: 'frp_0.72.0_darwin_amd64.tar.gz', kind: 'tgz', member: 'frp_0.72.0_darwin_amd64/frpc', sha256: '60439dc6bf794c4182a1a4cac147d642f839d55201607208979eb23aecd09be9', size: 14560907 },
      'win32-x64': { file: 'frp_0.72.0_windows_amd64.zip', kind: 'zip', member: 'frp_0.72.0_windows_amd64/frpc.exe', sha256: '5197c1b69564089cdc229fc1260a0e25db1e722b1b7db45fe1542c3c43edf9ae', size: 14472216 },
      'linux-x64': { file: 'frp_0.72.0_linux_amd64.tar.gz', kind: 'tgz', member: 'frp_0.72.0_linux_amd64/frpc', sha256: 'daf719b32ca2778770bb92955e231a07414d754378b9af328aa2642862479804', size: 14564595 },
    },
    bin: process.platform === 'win32' ? 'frpc.exe' : 'frpc',
  },
});

export class ToolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** 本机对应的文件；Windows 上的 ARM 使用 x64 版本（由系统自带转译运行）。 */
export function platformKey(platform = process.platform, arch = process.arch) {
  return `${platform}-${platform === 'win32' ? 'x64' : arch}`;
}

/**
 * 下载并安装工具。同一个工具同一时间只下载一次。
 * @param {{ dir: string, tools?: typeof TOOLS, fetchImpl?: typeof fetch, mirror?: string }} o
 *   dir：存放工具的文件夹；mirror：GitHub 加速前缀（国内使用），例如 https://gh-proxy.com/
 */
export class ToolBox {
  constructor({ dir, tools = TOOLS, fetchImpl = fetch, mirror = '' }) {
    this.dir = dir;
    this.tools = tools;
    this.fetch = fetchImpl;
    this.mirror = mirror;
    /** @type {Map<string, Promise<string>>} */
    this.pending = new Map();
    /** @type {Record<string, { state: string, received: number, total: number, error?: string }>} */
    this.progress = {};
  }

  /** 已安装时返回可执行文件的路径，否则返回 null。 */
  installed(name) {
    const t = this.tools[name];
    const file = path.join(this.dir, `${name}-${t.version}`, t.bin);
    return fs.existsSync(file) ? file : null;
  }

  /** @param {string} name @returns {Promise<string>} 可执行文件的路径 */
  ensure(name) {
    const have = this.installed(name);
    if (have) return Promise.resolve(have);
    if (!this.pending.has(name)) {
      const job = this.install(name).finally(() => this.pending.delete(name));
      this.pending.set(name, job);
    }
    return /** @type {Promise<string>} */ (this.pending.get(name));
  }

  async install(name) {
    const t = this.tools[name];
    if (!t) throw new ToolError('TOOL_UNKNOWN', `未知的工具：${name}`);
    const f = t.files[platformKey()];
    if (!f) throw new ToolError('TOOL_PLATFORM', `${t.label} 没有这台电脑能用的版本（${platformKey()}）。`);
    const target = path.join(this.dir, `${name}-${t.version}`);
    const tmp = path.join(this.dir, `.${name}-${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(tmp, { recursive: true });
    const progress = (this.progress[name] = { state: 'downloading', received: 0, total: f.size });
    try {
      const archive = path.join(tmp, f.file);
      const url = `${this.mirror}${t.url(f.file)}`;
      const res = await this.fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new ToolError('TOOL_DOWNLOAD', `下载 ${t.label} 失败（HTTP ${res.status}）。`);
      const hash = crypto.createHash('sha256');
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          progress.received += chunk.length;
          hash.update(chunk);
          if (progress.received > f.size * 2) cb(new ToolError('TOOL_DOWNLOAD', '下载的文件远大于预期，已停止下载。'));
          else cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(/** @type {any} */ (res.body)), counter, fs.createWriteStream(archive));
      progress.state = 'verifying';
      if (hash.digest('hex') !== f.sha256) throw new ToolError('TOOL_HASH', `${t.label} 的校验和不正确，文件可能被篡改或下载不完整，已删除。`);
      const out = path.join(tmp, 'out');
      fs.mkdirSync(out);
      const bin = path.join(out, t.bin);
      if (f.kind === 'bin') fs.renameSync(archive, bin);
      else if (f.kind === 'tgz') fs.writeFileSync(bin, tarMember(zlib.gunzipSync(fs.readFileSync(archive)), f.member));
      else fs.writeFileSync(bin, await zipMember(archive, f.member));
      if (process.platform !== 'win32') fs.chmodSync(bin, 0o755);
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(out, target);
      progress.state = 'done';
      return path.join(target, t.bin);
    } catch (err) {
      progress.state = 'error';
      progress.error = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

/** 从 tar 中取出一个普通文件（只识别 ustar 普通文件，足以处理这两个工具的发布包）。 */
export function tarMember(buf, member) {
  let off = 0;
  let longName = null;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const str = (a, b) => header.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    let name = str(0, 100);
    const prefix = str(345, 500);
    if (prefix) name = `${prefix}/${name}`;
    if (longName) {
      name = longName;
      longName = null;
    }
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const body = buf.subarray(off + 512, off + 512 + size);
    if (type === 'L') longName = body.toString('utf8').replace(/\0.*$/s, '');
    else if ((type === '0' || type === '\0') && name.replace(/^\.\//, '') === member) return Buffer.from(body);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  throw new ToolError('TOOL_ARCHIVE', `压缩包中没有 ${member}。`);
}

function zipMember(file, member) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new ToolError('TOOL_ARCHIVE', '无法打开压缩包。'));
      zip.on('entry', (entry) => {
        if (entry.fileName !== member) return zip.readEntry();
        zip.openReadStream(entry, (e2, stream) => {
          if (e2 || !stream) return reject(e2);
          const chunks = [];
          stream.on('data', (c) => chunks.push(c));
          stream.on('end', () => {
            zip.close();
            resolve(Buffer.concat(chunks));
          });
          stream.on('error', reject);
        });
      });
      zip.on('end', () => reject(new ToolError('TOOL_ARCHIVE', `压缩包中没有 ${member}。`)));
      zip.readEntry();
    });
  });
}
