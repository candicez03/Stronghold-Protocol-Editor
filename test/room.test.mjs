// 开房：推荐、网关（转发、屏蔽工作室、访客地址、流量）、工具下载校验、入口管理。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Gateway, blockedPath, categoryOf, parseProxyLine, cleanIp } from '../src/server/gateway.js';
import { ToolBox, tarMember, platformKey, ToolError } from '../src/server/tools.js';
import { Room, frpcConfig, quickTunnelUrl, frpProblem, cloudflareProblem, lanAddresses } from '../src/server/room.js';
import { guessHostPlace, recommend, shareText, checkFrp, fmtBytes } from '../src/core/hosting.js';

let tmp;
/** 模拟的游戏服务器：回显收到的请求头；/ws 接受 WebSocket 升级后回显数据。 */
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

/** 发送一个原始 HTTP 请求，返回状态码、头、正文。 */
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
  assert.match(t, /请换另一个/);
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
  assert.match(frpProblem('dial tcp 1.2.3.4:7000: connect: connection refused'), /无法连接/);
  assert.equal(frpProblem('start proxy success'), null);
  assert.match(cloudflareProblem('quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed'), /开启次数过多（429）/);
  assert.match(cloudflareProblem('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": EOF'), /未分配隧道/);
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
    // 不计入房主自身的健康检查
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
    assert.match(r.body, /房间尚未就绪/);
  } finally {
    await dead.closeAll();
  }
});

/** 生成一个只含一个文件的 tar.gz。 */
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

/** 模拟的 cloudflared / frpc：一个 Node 脚本，按 FAKE_MODE 输出不同内容。在各个系统上都能运行。 */
function fakeTool(mode) {
  const script = path.join(tmp, 'fake-tool.mjs');
  fs.writeFileSync(
    script,
    `const mode = process.env.FAKE_MODE;
const say = (s) => process.stderr.write(s + '\\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if (mode === 'cf-ok' || mode === 'cf-die') {
  say('INF Requesting new quick Tunnel on trycloudflare.com...');
  say('INF |  https://fake-room-words.trycloudflare.com  |');
  if (mode === 'cf-die') { await wait(300); say('ERR connection lost'); process.exit(1); }
  await wait(30000);
}
if (mode === 'cf-429') { say('ERR failed to request quick Tunnel: status 429 Too Many Requests'); process.exit(1); }
if (mode === 'cf-quiet-exit') { process.exit(3); }
if (mode === 'frp-ok') { say('[I] [proxy_manager.go:144] [stronghold-x] start proxy success'); await wait(30000); }
if (mode === 'frp-token') { say('[E] login to server failed: authorization failed'); process.exit(1); }
`,
  );
  const calls = [];
  const spawnTool = (bin, args, opts) => {
    calls.push({ bin, args });
    return spawn(process.execPath, [script, ...args], { ...opts, env: { ...opts.env, FAKE_MODE: mode } });
  };
  return { spawnTool, calls };
}

function newRoom(mode, extra = {}) {
  let store = {};
  const { spawnTool, calls } = fakeTool(mode);
  const room = new Room({
    dataDir: tmp,
    gamePort,
    settings: { get: () => store, set: (n) => (store = n) },
    toolbox: { ensure: async (name) => `/fake/${name}`, progress: {}, mirror: '' },
    lanPort: 0,
    dnsWait: async () => true,
    spawnTool,
    ...extra,
  });
  return { room, calls, store: () => store };
}

async function until(fn, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return fn();
}

test('入口：Cloudflare 隧道拿到链接后可以关掉；frp 设置不全时不让开', async () => {
  const { room, calls, store } = newRoom('cf-ok');
  try {
    room.start('cloudflare');
    assert.ok(await until(() => room.entrances.cloudflare.state === 'running'));
    const e = room.info().entrances.find((x) => x.id === 'cloudflare');
    assert.deepEqual(e.urls, ['https://fake-room-words.trycloudflare.com/']);
    // 使用 HTTP/2，不使用 QUIC；隧道指向本机的网关端口
    assert.equal(calls[0].bin, '/fake/cloudflared');
    assert.deepEqual(calls[0].args.slice(0, 4), ['tunnel', '--no-autoupdate', '--protocol', 'http2']);
    const port = room.gateway.port('cloudflare');
    assert.equal(calls[0].args.at(-1), `http://127.0.0.1:${port}`);
    assert.equal((await get(port, '/healthz')).status, 200);
    // 再次点击“打开”不会开启第二个
    room.start('cloudflare');
    assert.equal(calls.length, 1);
    await room.stop('cloudflare');
    assert.equal(room.entrances.cloudflare.state, 'stopped');
    assert.equal(room.gateway.port('cloudflare'), null);

    assert.throws(() => room.start('frp'), (err) => err.code === 'FRP_SETTINGS');
    room.saveFrp({ serverAddr: 'frp.example.com', serverPort: 7000, remotePort: 6000, token: 'secret' });
    assert.equal(store().frp.token.enc, 'plain');
    assert.equal(room.info().frp.hasToken, true);
    assert.equal(JSON.stringify(room.info()).includes('secret'), false);
    room.saveFrp({ serverAddr: 'frp.example.com', serverPort: 7000, remotePort: 6001 });
    assert.equal(room.frpToken(), 'secret');
  } finally {
    await room.close();
  }
});

test('入口：隧道程序中途退出时标成出错，网关端口关掉', async () => {
  const { room } = newRoom('cf-die');
  try {
    room.start('cloudflare');
    assert.ok(await until(() => room.entrances.cloudflare.state === 'error'));
    const e = room.entrances.cloudflare;
    assert.match(e.error, /隧道程序退出了.*重新打开/);
    assert.equal(room.gateway.port('cloudflare'), null);
    assert.ok(e.log.some((l) => /connection lost/.test(l)), '保留了隧道程序的输出');
    // 出错后可以重新打开（该模拟程序仍会再断开一次）
    room.start('cloudflare');
    assert.notEqual(room.entrances.cloudflare.state, 'error');
    assert.ok(await until(() => room.entrances.cloudflare.state === 'error'));
  } finally {
    await room.close();
  }
});

test('入口：Cloudflare 拒绝或程序直接退出时给白话原因', async () => {
  for (const [mode, re] of [
    ['cf-429', /开启次数过多（429）/],
    ['cf-quiet-exit', /退出了（退出码 3）/],
  ]) {
    const { room } = newRoom(mode);
    try {
      room.start('cloudflare');
      assert.ok(await until(() => room.entrances.cloudflare.state === 'error'), mode);
      assert.match(room.entrances.cloudflare.error, re);
      assert.equal(room.gateway.port('cloudflare'), null);
    } finally {
      await room.close();
    }
  }
});

test('入口：frp 连上后显示 http://服务器:对外端口/；令牌不对时说明原因', async () => {
  const ok = newRoom('frp-ok');
  try {
    ok.room.saveFrp({ serverAddr: 'frp.example.com', serverPort: 7000, remotePort: 6000, token: 'secret' });
    ok.room.start('frp');
    assert.ok(await until(() => ok.room.entrances.frp.state === 'running'));
    assert.deepEqual(ok.room.entrances.frp.urls, ['http://frp.example.com:6000/']);
    assert.deepEqual(ok.calls[0].args.slice(0, 1), ['-c']);
    const conf = fs.readFileSync(ok.calls[0].args[1], 'utf8');
    assert.match(conf, /serverAddr = "frp\.example\.com"/);
    assert.match(conf, /secret/);
    if (process.platform !== 'win32') assert.equal(fs.statSync(ok.calls[0].args[1]).mode & 0o077, 0, '配置文件只有自己能读');
  } finally {
    await ok.room.close();
  }
  const bad = newRoom('frp-token');
  try {
    bad.room.saveFrp({ serverAddr: 'frp.example.com', serverPort: 7000, remotePort: 6000, token: 'wrong' });
    bad.room.start('frp');
    assert.ok(await until(() => bad.room.entrances.frp.state === 'error'));
    assert.match(bad.room.entrances.frp.error, /令牌不正确/);
  } finally {
    await bad.room.close();
  }
});

test('入口：局域网入口能从本机访问；健康检查分得清游戏没开和访问不到', async () => {
  const { room } = newRoom('cf-ok');
  try {
    room.start('lan');
    assert.ok(await until(() => room.entrances.lan.state !== 'starting'));
    if (room.entrances.lan.state === 'error') {
      // CI 机器可能没有私有网段的地址
      assert.match(room.entrances.lan.error, /没有找到局域网地址/);
    } else {
      const port = room.gateway.port('lan');
      assert.equal((await get(port, '/healthz')).status, 200);
      assert.equal((await get(port, '/studio/')).status, 404);
    }
    // 健康检查：链接指向一个无人监听的端口
    const dead = net.createServer();
    await new Promise((r) => dead.listen(0, '127.0.0.1', r));
    const deadPort = dead.address().port;
    await new Promise((r) => dead.close(r));
    const e = room.entrances.cloudflare;
    Object.assign(e, { state: 'running', urls: [`http://127.0.0.1:${deadPort}/`] });
    await room.check('cloudflare');
    assert.equal(e.health.ok, false);
    assert.match(e.health.error, /无法通过这个链接访问本机/);
    assert.equal(e.health.fails, 1);
    await room.check('cloudflare');
    assert.equal(e.health.fails, 2);
    // 链接连通、但游戏未启动：网关返回 503
    const port = await room.gateway.listen('cloudflare', { host: '127.0.0.1' });
    const noGame = new Room({ dataDir: tmp, gamePort: deadPort, settings: { get: () => ({}), set: () => {} }, toolbox: { ensure: async () => '', progress: {}, mirror: '' }, lanPort: 0 });
    try {
      const p2 = await noGame.gateway.listen('cloudflare', { host: '127.0.0.1' });
      Object.assign(noGame.entrances.cloudflare, { state: 'running', urls: [`http://127.0.0.1:${p2}/`] });
      await noGame.check('cloudflare');
      assert.equal(noGame.entrances.cloudflare.health.ok, false);
      assert.match(noGame.entrances.cloudflare.health.error, /游戏服务器没有运行/);
    } finally {
      await noGame.close();
    }
    // 连通后失败次数清零
    e.urls = [`http://127.0.0.1:${port}/`];
    await room.check('cloudflare');
    assert.equal(e.health.ok, true);
    assert.equal(e.health.fails, 0);
  } finally {
    await room.close();
  }
});
