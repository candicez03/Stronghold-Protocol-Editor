// 下载安装包需要附带的 Node.js（官方发布的可执行文件 + LICENSE），放到 .runtime/node/<os>-<arch>/，
// electron-builder 再把它复制到安装包的 resources/node/（package.json 的 build.extraResources）。
//
// 附带 Node 的原因：原版启动沙箱子进程时会替换环境变量，Electron 代替的 Node 在此时会变回桌面应用并卡死，
// 导致脚本插件无法进入房间（见 src/server/runtime.js）。
//
//   node scripts/fetch-node.mjs                     当前系统（macOS 上同时下载 x64 和 arm64，供通用安装包使用）
//   node scripts/fetch-node.mjs --target win-x64    指定一个或多个（逗号分隔）
//
// 版本和每个压缩包的 SHA-256 都固定写在下方；校验不一致时报错，不使用下载的文件。
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import yauzl from 'yauzl';

export const NODE_VERSION = 'v24.23.0';
/** 来自 https://nodejs.org/dist/v24.23.0/SHASUMS256.txt */
const SHA256 = {
  'darwin-arm64.tar.gz': 'fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6',
  'darwin-x64.tar.gz': 'fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666',
  'linux-arm64.tar.gz': 'bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd',
  'linux-x64.tar.gz': '87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a',
  'win-arm64.zip': 'aae1d7736df4a9ba8d29aa4e15690b067f3444d19c1988ffddc9edfa7e9fc348',
  'win-x64.zip': '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772',
};
/** electron-builder 的 ${os} 与 Node 发布文件名中的系统名 */
const NODE_OS = { mac: 'darwin', win: 'win', linux: 'linux' };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.runtime', 'node');

function defaultTargets() {
  if (process.platform === 'darwin') return ['mac-x64', 'mac-arm64'];
  if (process.platform === 'win32') return [`win-${process.arch}`];
  return [`linux-${process.arch}`];
}

async function fetchTo(url, file) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载 ${url}：HTTP ${res.status}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 从 zip 中取出几个文件（按压缩包中的路径），写入 dir 下的同名文件。 */
function unzip(zipFile, wanted, dir) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipFile, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return reject(err);
      const left = new Map(wanted.map((w) => [w, path.basename(w)]));
      zip.on('entry', (entry) => {
        const name = left.get(entry.fileName);
        if (!name) return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e) return reject(e);
          const out = fs.createWriteStream(path.join(dir, name));
          stream.pipe(out);
          out.on('finish', () => {
            left.delete(entry.fileName);
            zip.readEntry();
          });
          out.on('error', reject);
        });
      });
      zip.on('end', () => (left.size ? reject(new Error(`压缩包里没有：${[...left.keys()].join('、')}`)) : resolve()));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

/** @param {string} target 例如 mac-arm64 */
export async function fetchNode(target) {
  const [os, arch] = target.split('-');
  const ext = os === 'win' ? 'zip' : 'tar.gz';
  const key = `${NODE_OS[os]}-${arch}.${ext}`;
  const want = SHA256[key];
  if (!want) throw new Error(`不支持的目标：${target}`);
  const dir = path.join(OUT, target);
  const stamp = path.join(dir, '.version');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === `${NODE_VERSION} ${want}`) {
    console.log(`✔ ${target}：已经有 Node ${NODE_VERSION}`);
    return dir;
  }
  const base = `node-${NODE_VERSION}-${NODE_OS[os]}-${arch}`;
  const tmp = fs.mkdtempSync(path.join(OUT, '.tmp-'));
  try {
    const archive = path.join(tmp, `${base}.${ext}`);
    await fetchTo(`https://nodejs.org/dist/${NODE_VERSION}/${base}.${ext}`, archive);
    const got = sha256(archive);
    if (got !== want) throw new Error(`${base}.${ext} 的 SHA-256 不对：${got}，应该是 ${want}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    if (ext === 'zip') {
      await unzip(archive, [`${base}/node.exe`, `${base}/LICENSE`], dir);
    } else {
      execFileSync('tar', ['-xzf', archive, '-C', tmp, `${base}/bin/node`, `${base}/LICENSE`]);
      fs.copyFileSync(path.join(tmp, base, 'bin', 'node'), path.join(dir, 'node'));
      fs.copyFileSync(path.join(tmp, base, 'LICENSE'), path.join(dir, 'LICENSE'));
      fs.chmodSync(path.join(dir, 'node'), 0o755);
    }
    fs.writeFileSync(stamp, `${NODE_VERSION} ${want}`);
    console.log(`✔ ${target}：Node ${NODE_VERSION}`);
    return dir;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { target: { type: 'string' } } });
  fs.mkdirSync(OUT, { recursive: true });
  const targets = values.target ? values.target.split(',').map((t) => t.trim()).filter(Boolean) : defaultTargets();
  for (const t of targets) await fetchNode(t);
}
