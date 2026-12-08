// 开房：推荐、网关（转发、挡工作室、访客地址、流量）、工具下载校验、入口管理。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { Gateway, blockedPath, categoryOf, parseProxyLine, cleanIp } from '../src/server/gateway.js';
import { ToolBox, tarMember, platformKey, ToolError } from '../src/server/tools.js';
import { Room, frpcConfig, quickTunnelUrl, frpProblem, cloudflareProblem, lanAddresses } from '../src/server/room.js';
import { guessHostPlace, recommend, shareText, checkFrp, fmtBytes } from '../src/core/hosting.js';

let tmp;
/** 假的游戏服务器：回显收到的请求头；/ws 接受 WebSocket 升级后回显数据。 */
let fakeGame;
let gamePort;
const seen = [];

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-room-test-'));
  fakeGame = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, app: '0.4.2' }));
    }
    const body = req.url.startsWith('/assets/') ? Buffer.alloc(5000, 1) : Buffer.from(JSON.stringify({ url: req.url, xff: req.headers['x-forwarded-for'] ?? null, proto: req.headers['x-forwarded-proto'], host: req.headers.host, cf: req.headers['cf-connecting-ip'] ?? null }));
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
    res.end(body);
  });
  fakeGame.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, headers: req.headers });
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Xff: ${req.headers['x-forwarded-for']}\r\n\r\n`);
    socket.on('data', (d) => socket.write(Buffer.concat([Buffer.from('echo:'), d])));
  });
  await new Promise((r) => fakeGame.listen(0, '127.0.0.1', r));
  gamePort = fakeGame.address().port;
});
after(async () => {
  await new Promise((r) => fakeGame.close(r));
  fakeGame.closeAllConnections?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** 发一个原始 HTTP 请求，返回状态码、头、正文。 */
function raw(port, text, { prefix = '' } = {}) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(prefix + text));
    let buf = Buffer.alloc(0);
    s.on('data', (d) => (buf = Buffer.concat([buf, d])));
    s.on('close', () => {
      const str = buf.toString('utf8');
      const [head, ...rest] = str.split('\r\n\r\n');
      resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? 0), head, body: rest.join('\r\n\r\n') });
    });
    s.on('error', reject);
  });
}
const get = (port, url, headers = {}) =>
  raw(port, `GET ${url} HTTP/1.1\r\nHost: room.example\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}Connection: close\r\n\r\n`);

test('推荐：按房主和朋友的位置', () => {
  assert.equal(guessHostPlace('Asia/Shanghai'), 'cn');
  assert.equal(guessHostPlace('America/Los_Angeles'), 'abroad');
  assert.equal(guessHostPlace(undefined), 'abroad');
  assert.deepEqual(recommend('abroad', []), []);
  assert.deepEqual(recommend('abroad', ['lan']).map((p) => p.entrance), ['lan']);
  const a = recommend('abroad', ['abroad', 'cn']);
  assert.deepEqual(a.map((p) => [p.entrance, p.primary]), [['cloudflare', true], ['frp', false]]);
  assert.deepEqual(a[0].for, ['abroad', 'cn']);
  const c = recommend('cn', ['cn', 'lan']);
  assert.deepEqual(c.map((p) => [p.entrance, p.primary]), [['lan', true], ['frp', true], ['cloudflare', false]]);
});

test('分享文字：列出每个入口的链接', () => {
  assert.match(shareText([]), /用浏览器打开/);
  const t = shareText([
    { entrance: 'lan', urls: ['http://192.168.1.5:3300/'], for: ['lan'] },
    { entrance: 'cloudflare', urls: ['https://a-b.trycloudflare.com/'], for: ['abroad', 'cn'] },
  ]);
  assert.match(t, /· 同一个 Wi-Fi的朋友：\n {2}http:\/\/192\.168\.1\.5:3300\//);
  assert.match(t, /· 海外、大陆的朋友（Cloudflare）：/);
  assert.match(t, /换另一个试试/);
});

test('frp 设置检查和配置文件', () => {
  assert.deepEqual(checkFrp({ serverAddr: 'frp.example.com', serverPort: 7000, remotePort: 6000 }), []);
  assert.deepEqual(checkFrp({ serverAddr: 'http://x', serverPort: 0, remotePort: 'a', publicUrl: 'ftp://x' }).map((p) => p.field), ['serverAddr', 'serverPort', 'remotePort', 'publicUrl']);
  const toml = frpcConfig({ serverAddr: 'frp.example.com', serverPort: 7000, token: 'a"b\\c', remotePort: 6000 }, 51234, 'stronghold-x');
  assert.match(toml, /^serverAddr = "frp\.example\.com"$/m);
  assert.match(toml, /^auth\.token = "a\\"b\\\\c"$/m);
  assert.match(toml, /^localPort = 51234$/m);
  assert.match(toml, /^transport\.proxyProtocolVersion = "v1"$/m);
  assert.doesNotMatch(frpcConfig({ serverAddr: 'x', serverPort: 1, remotePort: 2 }, 3, 'n'), /auth/);
  assert.equal(quickTunnelUrl('INF |  https://some-words-here.trycloudflare.com   |'), 'https://some-words-here.trycloudflare.com/');
  assert.equal(quickTunnelUrl('https://api.trycloudflare.com'), 'https://api.trycloudflare.com/');
  assert.equal(quickTunnelUrl('nothing'), null);
  assert.match(frpProblem('login to server failed: token in login doesn\'t match token from configuration'), /令牌/);
  assert.match(frpProblem('[stronghold] start error: port already used'), /对外端口/);
  assert.match(frpProblem('dial tcp 1.2.3.4:7000: connect: connection refused'), /连不上/);
  assert.equal(frpProblem('start proxy success'), null);
  assert.match(cloudflareProblem('quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed'), /开得太多了（429）/);
  assert.match(cloudflareProblem('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": EOF'), /没有给出隧道/);
  assert.equal(cloudflareProblem('INF Registered tunnel connection'), null);
  assert.equal(fmtBytes(0), '0');
  assert.equal(fmtBytes(1536 * 1024), '1.5 MB');
});

test('局域网地址：只要私有网段的 IPv4，192.168 排前面', () => {
  const list = lanAddresses({
    lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    en0: [{ address: '10.0.0.8', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false }],
    en1: [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
    utun: [{ address: '8.8.8.8', family: 'IPv4', internal: false }],
  });
  assert.deepEqual(list, ['192.168.1.20', '10.0.0.8']);
});

test('网关：工作室的各种写法都挡住', () => {
  for (const u of ['/studio', '/studio/', '/Studio/api/x', '/%73tudio/', '//studio', '/./studio', '/x/../studio', '/studio?x', '/\\studio', '/studio;a', 'http://h/studio', '*', '/%E0%A4%A']) {
    assert.equal(blockedPath(u), true, u);
  }
  for (const u of ['/', '/index.html', '/studios-guide', '/js/studio.js', '/assets/x.png?studio']) assert.equal(blockedPath(u), false, u);
  assert.equal(categoryOf('/assets/local/bg.png'), 'local');
  assert.equal(categoryOf('/assets/spine/a.skel'), 'assets');
  assert.equal(categoryOf('/js/main.js'), 'data');
  assert.equal(parseProxyLine('PROXY TCP4 203.0.113.9 10.0.0.1 51000 6000'), '203.0.113.9');
  assert.equal(parseProxyLine('PROXY TCP6 2001:db8::1 2001:db8::2 1 2'), '2001:db8::1');
  assert.equal(parseProxyLine('PROXY UNKNOWN'), '');
  assert.equal(parseProxyLine('GET / HTTP/1.1'), null);
  assert.equal(parseProxyLine('PROXY TCP4 nope 1.1.1.1 1 2'), null);
  assert.equal(cleanIp('::ffff:192.168.1.2'), '192.168.1.2');
});

test('网关：转发 GET、换掉访客自己写的地址头、挡住工作室和写操作、统计流量', async () => {
  const gw = new Gateway({ gamePort, probeToken: 'probe-secret' });
  try {
    const port = await gw.listen('lan', { host: '127.0.0.1' });
    const ok = await get(port, '/hello?x=1', { 'X-Forwarded-For': '6.6.6.6', 'CF-Connecting-IP': '7.7.7.7', Forwarded: 'for=8.8.8.8' });
    assert.equal(ok.status, 200);
    const body = JSON.parse(ok.body);
    assert.equal(body.url, '/hello?x=1');
    assert.equal(body.xff, '127.0.0.1');
    assert.equal(body.cf, null);
    assert.equal(body.host, 'room.example');
    assert.equal(body.proto, 'http');
    assert.equal(seen.at(-1).headers.forwarded, undefined);

    assert.equal((await get(port, '/studio/')).status, 404);
    assert.equal((await get(port, '/%73tudio/api/plugins')).status, 404);
    const post = await raw(port, 'POST /api/x HTTP/1.1\r\nHost: a\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    assert.equal(post.status, 405);

    await get(port, '/assets/spine/a.skel');
    // 房主自己的健康检查不算
    await get(port, '/healthz', { 'x-sp-room-check': 'probe-secret' });
    assert.equal(seen.at(-1).headers['x-sp-room-check'], undefined);
    const info = gw.info().lan;
    assert.equal(info.bytes.assets, 5000);
    assert.ok(info.bytes.data > 0);
    assert.equal(info.blocked, 3);
    assert.equal(info.guests, 1);
  } finally {
    await gw.closeAll();
  }
});

test('网关：Cloudflare 入口用 CF-Connecting-IP；frp 入口用 PROXY 协议的地址', async () => {
  const gw = new Gateway({ gamePort });
  try {
    const cf = await gw.listen('cloudflare', { host: '127.0.0.1' });
    const a = JSON.parse((await get(cf, '/', { 'CF-Connecting-IP': '203.0.113.7', 'X-Forwarded-For': '1.1.1.1' })).body);
    assert.equal(a.xff, '203.0.113.7');
    assert.equal(a.proto, 'https');
    assert.equal(a.cf, null);

    const frp = await gw.listen('frp', { host: '127.0.0.1', proxyProtocol: true });
    const req = 'GET /p HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: 9.9.9.9\r\nConnection: close\r\n\r\n';
    const b = JSON.parse((await raw(frp, req, { prefix: 'PROXY TCP4 198.51.100.4 10.0.0.1 40000 6000\r\n' })).body);
    assert.equal(b.xff, '198.51.100.4');
    // 没有 PROXY 头的连接直接断开
    assert.equal((await raw(frp, req)).status, 0);
  } finally {
    await gw.closeAll();
  }
});

test('网关：WebSocket 升级和数据双向转发；游戏没开时给说明页', async () => {
  const gw = new Gateway({ gamePort });
  try {
    const port = await gw.listen('lan', { host: '127.0.0.1' });
    const reply = await new Promise((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
      });
      let buf = '';
      s.on('data', (d) => {
        buf += d;
        if (buf.includes('\r\n\r\n') && !buf.includes('echo:')) s.write('ping');
        if (buf.includes('echo:ping')) {
          s.destroy();
          resolve(buf);
        }
      });
      s.on('error', reject);
    });
    assert.match(reply, /^HTTP\/1\.1 101/);
    assert.match(reply, /X-Xff: 127\.0\.0\.1/);
    assert.equal(gw.info().lan.bytes.ws, 'echo:ping'.length);
    const wsStudio = await raw(port, 'GET /studio/ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    assert.equal(wsStudio.status, 404);
  } finally {
    await gw.closeAll();
  }
  const dead = new Gateway({ gamePort: 1 });
  try {
    const port = await dead.listen('lan', { host: '127.0.0.1' });
    const r = await get(port, '/');
    assert.equal(r.status, 503);
    assert.match(r.body, /房间还没准备好/);
  } finally {
    await dead.closeAll();
  }
});

/** 做一个只含一个文件的 tar.gz。 */
function tgz(name, content) {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write('0000755\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('00000000000\0', 136);
  header.write('        ', 148);
  header[156] = '0'.charCodeAt(0);
  header.write('ustar\0', 257);
  header.write('00', 263);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  const body = Buffer.alloc(Math.ceil(content.length / 512) * 512);
  content.copy(body);
  return zlib.gzipSync(Buffer.concat([header, body, Buffer.alloc(1024)]));
}

test('工具：下载、校验 SHA-256、从压缩包取出，校验不对时拒绝', async () => {
  const exe = Buffer.from('#!/bin/sh\necho fake\n');
  const archive = tgz('pkg/tool', exe);
  assert.deepEqual(tarMember(zlib.gunzipSync(archive), 'pkg/tool'), exe);
  assert.throws(() => tarMember(zlib.gunzipSync(archive), 'nope'), ToolError);
  const sha = crypto.createHash('sha256').update(archive).digest('hex');
  const key = platformKey();
  const tools = (hash) => ({ demo: { label: 'demo', version: '1', url: (f) => `https://example.invalid/${f}`, bin: 'tool', files: { [key]: { file: 'demo.tgz', kind: 'tgz', member: 'pkg/tool', sha256: hash, size: archive.length } } } });
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return new Response(archive);
  };
  const box = new ToolBox({ dir: path.join(tmp, 'tools'), tools: tools(sha), fetchImpl, mirror: 'https://mirror.invalid/' });
  const bin = await box.ensure('demo');
  assert.deepEqual(fs.readFileSync(bin), exe);
  assert.equal(urls[0], 'https://mirror.invalid/https://example.invalid/demo.tgz');
  assert.equal(await box.ensure('demo'), bin);
  assert.equal(urls.length, 1);

  const bad = new ToolBox({ dir: path.join(tmp, 'tools-bad'), tools: tools('0'.repeat(64)), fetchImpl });
  await assert.rejects(bad.ensure('demo'), (e) => e.code === 'TOOL_HASH');
  assert.equal(bad.installed('demo'), null);
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'tools-bad')), []);
});

test('入口：Cloudflare 隧道拿到链接后可以关掉；frp 设置不全时不让开', { skip: process.platform === 'win32' }, async () => {
  // 假的 cloudflared：打印一个链接然后一直等着
  const fake = path.join(tmp, 'fake-cloudflared');
  fs.writeFileSync(fake, '#!/bin/sh\necho "INF Requesting new quick Tunnel" >&2\necho "INF |  https://fake-room-words.trycloudflare.com  |" >&2\nexec sleep 30\n', { mode: 0o755 });
  let store = {};
  const room = new Room({
    dataDir: tmp,
    gamePort,
    settings: { get: () => store, set: (n) => (store = n) },
    toolbox: { ensure: async () => fake, progress: {}, mirror: '' },
    lanPort: 0,
    dnsWait: async () => true,
  });
  try {
    room.start('cloudflare');
    for (let i = 0; i < 100 && room.entrances.cloudflare.state !== 'running'; i++) await new Promise((r) => setTimeout(r, 50));
    const e = room.info().entrances.find((x) => x.id === 'cloudflare');
    assert.equal(e.state, 'running');
    assert.deepEqual(e.urls, ['https://fake-room-words.trycloudflare.com/']);
    const port = room.gateway.port('cloudflare');
    assert.equal((await get(port, '/healthz')).status, 200);
    await room.stop('cloudflare');
    assert.equal(room.entrances.cloudflare.state, 'stopped');
    assert.equal(room.gateway.port('cloudflare'), null);

    assert.throws(() => room.start('frp'), (err) => err.code === 'FRP_SETTINGS');
    room.saveFrp({ serverAddr: 'frp.example.com', serverPort: 7000, remotePort: 6000, token: 'secret' });
    assert.equal(store.frp.token.enc, 'plain');
    assert.equal(room.info().frp.hasToken, true);
    assert.equal(JSON.stringify(room.info()).includes('secret'), false);
    room.saveFrp({ serverAddr: 'frp.example.com', serverPort: 7000, remotePort: 6001 });
    assert.equal(room.frpToken(), 'secret');
  } finally {
    await room.close();
  }
});
