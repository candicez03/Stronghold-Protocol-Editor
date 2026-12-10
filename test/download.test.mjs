// 下载原版：由本机 HTTP 服务器提供测试中拼出的 zip（不访问网络，也不使用原版的文件）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { OriginalDownloader } from '../src/server/download.js';
import { createEditor } from '../src/server/app.js';

const FIXTURE_GAME = fileURLToPath(new URL('./fixtures/game', import.meta.url));

/**
 * 不压缩的 zip（足以用于测试）。
 * @param {{ name: string, data?: Buffer | string, mode?: number }[]} entries
 */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // 文件名为 UTF-8
    local.writeUInt16LE(0, 8); // 不压缩
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // 3 = Unix，外部属性中为权限
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const mode = e.mode ?? (e.name.endsWith('/') ? 0o040755 : 0o100644);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** 提供 /pkg.zip，支持 Range；记录收到的 Range 头。 */
async function serve(buf) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.range ?? null);
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    if (m) {
      const from = Number(m[1]);
      res.writeHead(206, { 'content-length': buf.length - from, 'content-range': `bytes ${from}-${buf.length - 1}/${buf.length}` });
      res.end(buf.subarray(from));
    } else {
      res.writeHead(200, { 'content-length': buf.length });
      res.end(buf);
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/pkg.zip`;
  return { url, seen, close: () => new Promise((r) => server.close(r)) };
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-dl-'));
}

function downloaderFor(zip, url, extra = {}) {
  const installed = [];
  const d = new OriginalDownloader({
    packages: { test: { file: 'pkg.zip', size: zip.length, sha256: sha(zip), label: '测试包', note: '' } },
    folder: 'Stronghold-Protocol',
    urlOf: () => url,
    onInstalled: (dir) => installed.push(dir),
    ...extra,
  });
  return { d, installed };
}

const SAMPLE = [
  { name: 'Stronghold-Protocol/' },
  { name: 'Stronghold-Protocol/package.json', data: '{"name":"x"}' },
  { name: 'Stronghold-Protocol/scripts/start.sh', data: '#!/bin/sh\necho hi\n', mode: 0o100755 },
  { name: 'Stronghold-Protocol/data/中文.json', data: '{}' },
  { name: '其他.txt', data: '不在顶层文件夹里，跳过' },
];

test('下载、校验、解压到 <位置>/Stronghold-Protocol', async () => {
  const zip = makeZip(SAMPLE);
  const srv = await serve(zip);
  try {
    const parent = tmpDir();
    const { d, installed } = downloaderFor(zip, srv.url);
    assert.equal(d.start({ kind: 'test', parentDir: parent }).state, 'downloading');
    await d.job;
    assert.equal(d.state, 'done', d.error);
    const root = path.join(parent, 'Stronghold-Protocol');
    assert.deepEqual(installed, [root]);
    assert.equal(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), '{"name":"x"}');
    assert.ok(fs.existsSync(path.join(root, 'data', '中文.json')));
    if (process.platform !== 'win32') assert.ok(fs.statSync(path.join(root, 'scripts', 'start.sh')).mode & 0o100, '保留可执行权限');
    // 不保留顶层文件夹以外的文件、下载的临时文件、解压的临时文件夹
    assert.deepEqual(fs.readdirSync(parent), ['Stronghold-Protocol']);
    assert.equal(d.received, zip.length);
  } finally {
    await srv.close();
  }
});

test('中断过的下载接着下，整个文件照样校验', async () => {
  const zip = makeZip(SAMPLE);
  const srv = await serve(zip);
  try {
    const parent = tmpDir();
    const half = Math.floor(zip.length / 2);
    fs.writeFileSync(path.join(parent, '.sp-editor-pkg.zip.part'), zip.subarray(0, half));
    const { d } = downloaderFor(zip, srv.url);
    d.start({ kind: 'test', parentDir: parent });
    await d.job;
    assert.equal(d.state, 'done', d.error);
    assert.deepEqual(srv.seen, [`bytes=${half}-`]);
  } finally {
    await srv.close();
  }
});

test('校验不通过时删掉下载的文件，报错', async () => {
  const zip = makeZip(SAMPLE);
  const srv = await serve(zip);
  try {
    const parent = tmpDir();
    const { d, installed } = downloaderFor(zip, srv.url);
    d.packages.test = { ...d.packages.test, sha256: '0'.repeat(64) };
    d.start({ kind: 'test', parentDir: parent });
    await d.job;
    assert.equal(d.state, 'error');
    assert.match(d.error, /未通过校验/);
    assert.deepEqual(installed, []);
    assert.deepEqual(fs.readdirSync(parent), []);
  } finally {
    await srv.close();
  }
});

test('压缩包里有跳出文件夹的路径时拒绝解压', async () => {
  const zip = makeZip([...SAMPLE, { name: 'Stronghold-Protocol/../../逃出去.txt', data: 'x' }]);
  const srv = await serve(zip);
  try {
    const parent = tmpDir();
    const { d, installed } = downloaderFor(zip, srv.url);
    d.start({ kind: 'test', parentDir: parent });
    await d.job;
    assert.equal(d.state, 'error');
    assert.deepEqual(installed, []);
    assert.ok(!fs.existsSync(path.join(parent, 'Stronghold-Protocol')));
    assert.ok(!fs.existsSync(path.join(path.dirname(parent), '逃出去.txt')));
    assert.ok(!fs.readdirSync(parent).some((n) => n.startsWith('.sp-editor-extract-')), '解压的临时文件夹已删除');
  } finally {
    await srv.close();
  }
});

test('位置不对时直接拒绝', () => {
  const zip = makeZip(SAMPLE);
  const parent = tmpDir();
  fs.mkdirSync(path.join(parent, 'Stronghold-Protocol'));
  const { d } = downloaderFor(zip, 'http://127.0.0.1:9/never');
  assert.throws(() => d.start({ kind: 'test', parentDir: parent }), { code: 'DOWNLOAD_EXISTS' });
  assert.throws(() => d.start({ kind: 'test', parentDir: 'relative/dir' }), { code: 'DOWNLOAD_DIR' });
  assert.throws(() => d.start({ kind: 'nope', parentDir: parent }), { code: 'DOWNLOAD_KIND' });
  assert.equal(d.state, 'idle');
});

test('取消后保留已下载的部分', async () => {
  const zip = makeZip([...SAMPLE, { name: 'Stronghold-Protocol/big.bin', data: crypto.randomBytes(4 * 1024 * 1024) }]);
  // 缓慢发送：先发送一部分，等待取消
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-length': zip.length });
    res.write(zip.subarray(0, 64 * 1024));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const parent = tmpDir();
    const { d } = downloaderFor(zip, `http://127.0.0.1:${server.address().port}/pkg.zip`);
    d.start({ kind: 'test', parentDir: parent });
    while (d.received < 64 * 1024) await new Promise((r) => setTimeout(r, 20));
    d.cancel();
    await d.job;
    assert.equal(d.state, 'cancelled');
    assert.equal(fs.statSync(path.join(parent, '.sp-editor-pkg.zip.part')).size, 64 * 1024);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

/** 把测试用的模拟原版打包为 zip。 */
function zipFixtureGame() {
  const entries = [];
  const walk = (dir, rel) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(path.join(dir, ent.name), r);
      else entries.push({ name: `Stronghold-Protocol/${r}`, data: fs.readFileSync(path.join(dir, ent.name)) });
    }
  };
  walk(FIXTURE_GAME, '');
  return makeZip(entries);
}

test('接口：下载完自动使用这份原版', async () => {
  const zip = zipFixtureGame();
  const srv = await serve(zip);
  const dataDir = tmpDir();
  const editor = await createEditor({
    dataDir,
    port: 0,
    downloader: {
      packages: { full: { file: 'pkg.zip', size: zip.length, sha256: sha(zip), label: '完整包', note: '' } },
      urlOf: () => srv.url,
    },
  });
  const call = (method, p, body) =>
    new Promise((resolve, reject) => {
      const req = http.request(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: { 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  try {
    const meta = await call('GET', 'original');
    assert.equal(meta.status, 200);
    assert.equal(meta.json.packages.full.size, zip.length);
    assert.equal(meta.json.download.state, 'idle');
    const parent = tmpDir();
    assert.equal((await call('POST', 'original/download', { kind: 'full', parentDir: 'not/absolute' })).status, 400);
    const started = await call('POST', 'original/download', { kind: 'full', parentDir: parent });
    assert.equal(started.json.state, 'downloading');
    await editor.downloader.job;
    const state = await call('GET', 'state');
    assert.equal(state.json.install?.root, path.join(parent, 'Stronghold-Protocol'));
    assert.equal((await call('GET', 'original')).json.download.state, 'done');
  } finally {
    await editor.close();
    await srv.close();
  }
});
