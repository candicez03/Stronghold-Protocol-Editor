// 真实网络：下载固定版本的 cloudflared 和 frpc（校验 SHA-256），用真实程序开启入口。
// 需要联网，设置 SP_NET_TESTS=1 时才运行（CI 会设置）：
//   - frp：在本机启动真实的 frps，编辑器用真实的 frpc 连接，朋友从对外端口进入
//   - Cloudflare：实际开启一个免注册隧道，从公网访问回来（Cloudflare 不分配隧道时跳过，不算失败）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ToolBox, TOOLS } from '../src/server/tools.js';
import { Room } from '../src/server/room.js';
import { readLines } from '../src/server/proc.js';

const skip = process.env.SP_NET_TESTS === '1' ? false : '没有设置 SP_NET_TESTS=1（需要联网）';
const EXE = process.platform === 'win32' ? '.exe' : '';

let tmp;
let toolDir;
let game;
let gamePort;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-net-test-'));
  // 下载过的工具可以保留供下次使用（本机反复运行时节省流量）；CI 每次都从官方发布页重新下载、重新校验
  toolDir = process.env.SP_TOOLS_CACHE || path.join(tmp, 'tools');
  game = http.createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ url: req.url, xff: req.headers['x-forwarded-for'] ?? null }));
  });
  await new Promise((r) => game.listen(0, '127.0.0.1', r));
  gamePort = game.address().port;
});
after(async () => {
  game?.closeAllConnections?.();
  await new Promise((r) => (game ? game.close(r) : r()));
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function until(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return fn();
}

function getJson(url, { lookup } = {}) {
  const lib = url.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(url, { lookup, timeout: 15_000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error('超时')));
    req.on('error', reject);
  });
}

function newRoom(settings) {
  let store = settings;
  return new Room({
    dataDir: tmp,
    gamePort,
    settings: { get: () => store, set: (n) => (store = n) },
    toolbox: new ToolBox({ dir: toolDir }),
    lanPort: 0,
  });
}

test('工具：cloudflared 和 frpc 的固定版本还能从官方发布页下载，校验和对得上', { skip, timeout: 300_000 }, async () => {
  const box = new ToolBox({ dir: toolDir });
  for (const name of ['cloudflared', 'frpc']) {
    const bin = await box.ensure(name);
    assert.ok(fs.statSync(bin).size > 1_000_000, `${name} 太小了`);
  }
});

test('frp：本机起真的 frps，编辑器用真的 frpc 开入口，朋友从对外端口进来；令牌不对时说明原因', { skip, timeout: 300_000 }, async () => {
  // frps 和 frpc 在同一个发布包中：同一个文件、同一个校验和，只是取出的是 frps
  const frps = {
    ...TOOLS.frpc,
    label: 'frps',
    bin: `frps${EXE}`,
    files: Object.fromEntries(Object.entries(TOOLS.frpc.files).map(([k, f]) => [k, { ...f, member: f.member.replace(/frpc(\.exe)?$/, `frps${EXE}`) }])),
  };
  const serverBin = await new ToolBox({ dir: toolDir, tools: { frps } }).ensure('frps');
  const bindPort = await freePort();
  const remotePort = await freePort();
  const conf = path.join(tmp, 'frps.toml');
  fs.writeFileSync(conf, `bindAddr = "127.0.0.1"\nbindPort = ${bindPort}\nproxyBindAddr = "127.0.0.1"\nauth.method = "token"\nauth.token = "right-token"\nlog.to = "console"\n`);
  const server = spawn(serverBin, ['-c', conf], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const serverLog = [];
  readLines(server, (l) => serverLog.push(l));
  assert.ok(await until(() => serverLog.some((l) => /frps started successfully/i.test(l)), 20_000), serverLog.join('\n'));

  const room = newRoom({});
  try {
    room.saveFrp({ serverAddr: '127.0.0.1', serverPort: bindPort, remotePort, token: 'right-token' });
    room.start('frp');
    assert.ok(await until(() => room.entrances.frp.state !== 'preparing' && room.entrances.frp.state !== 'starting', 60_000));
    const e = room.entrances.frp;
    assert.equal(e.state, 'running', `${e.error}\n${e.log.join('\n')}`);
    assert.deepEqual(e.urls, [`http://127.0.0.1:${remotePort}/`]);
    // 朋友从 frps 的对外端口进入：经过 frpc、网关到达游戏；网关从 PROXY 协议获取朋友的地址
    const r = await getJson(`http://127.0.0.1:${remotePort}/hello`);
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { url: '/hello', xff: '127.0.0.1' });
    assert.equal((await getJson(`http://127.0.0.1:${remotePort}/studio/`)).status, 404);
    await room.check('frp');
    assert.equal(e.health?.ok, true, JSON.stringify(e.health));
    // 关闭入口：frpc 退出，对外端口不再连通
    await room.stop('frp');
    assert.ok(await until(() => !room.children.has('frp'), 10_000));
    await assert.rejects(getJson(`http://127.0.0.1:${remotePort}/hello`));

    room.saveFrp({ serverAddr: '127.0.0.1', serverPort: bindPort, remotePort, token: 'wrong-token' });
    room.start('frp');
    assert.ok(await until(() => room.entrances.frp.state === 'error', 60_000), room.entrances.frp.log.join('\n'));
    assert.match(room.entrances.frp.error, /令牌不正确|登录 frp 服务器失败/);
  } finally {
    await room.close();
    server.kill();
  }
});

test('Cloudflare：真的开一个免注册隧道，从公网访问回来，关掉后失效', { skip, timeout: 300_000 }, async (t) => {
  const room = newRoom({});
  const resolver = new dns.promises.Resolver();
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  const lookup = (host, options, cb) =>
    resolver.resolve4(host).then(
      (list) => (options?.all ? cb(null, list.map((address) => ({ address, family: 4 }))) : cb(null, list[0], 4)),
      (err) => cb(err),
    );
  try {
    room.start('cloudflare');
    await until(() => !['preparing', 'starting'].includes(room.entrances.cloudflare.state), 180_000);
    const e = room.entrances.cloudflare;
    if (e.state !== 'running' && /Cloudflare 暂时不分配|未分配隧道/.test(e.error ?? '')) {
      t.skip(`Cloudflare 这次没给隧道：${e.error}`);
      return;
    }
    assert.equal(e.state, 'running', `${e.error}\n${e.log.join('\n')}`);
    assert.match(e.urls[0], /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/$/);
    let r = null;
    for (let i = 0; i < 10 && r?.status !== 200; i++) {
      r = await getJson(new URL('hello', e.urls[0]).href, { lookup }).catch(() => null);
      if (r?.status !== 200) await new Promise((res) => setTimeout(res, 3000));
    }
    assert.equal(r?.status, 200);
    assert.equal(JSON.parse(r.body).url, '/hello');
    await room.check('cloudflare');
    assert.equal(e.health?.ok, true, JSON.stringify(e.health));
    await room.stop('cloudflare');
    assert.ok(await until(() => !room.children.has('cloudflare'), 10_000));
  } finally {
    await room.close();
  }
});
