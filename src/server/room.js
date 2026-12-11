// 开房：开启和关闭各个入口（局域网、Cloudflare 免注册隧道、自建的 frp 服务器），定时通过公网链接访问自身，确认连接正常。
// 所有入口都连接到同一个网关（gateway.js），网关再转发给本机的原版游戏服务器。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { Gateway } from './gateway.js';
import { ToolBox } from './tools.js';
import { readLines } from './proc.js';
import { checkFrp, ENTRANCES } from '../core/hosting.js';
import { GITHUB_MIRROR } from './original.js';

const HEALTH_EVERY_MS = 30_000;
const HEALTH_TIMEOUT_MS = 10_000;
const TUNNEL_TIMEOUT_MS = 60_000;
/** 局域网入口优先使用的端口：每次开房的链接保持不变，朋友保存的书签仍然可用。 */
const LAN_PORT = 3300;
/** Cloudflare 新发布的链接需要等待多久才能在 DNS 中查到。 */
const DNS_WAIT_MS = 90_000;

/**
 * 查询 *.trycloudflare.com 使用公共 DNS，不使用系统（路由器）的 DNS：链接刚发布时尚无法查到，路由器和运营商会把
 * “查不到”缓存数分钟甚至更久，期间房主自己的浏览器也无法打开。因此链接在公共 DNS 中可查到之前不显示，
 * 房主一侧的健康检查也绕过系统 DNS。实测（2026-12-08）：Cloudflare 给出链接几秒后查询结果为 NXDOMAIN，
 * 1.1.1.1 约一分钟后可以查到，家用路由器数分钟后仍返回 NXDOMAIN。
 */
const publicDns = new dns.promises.Resolver({ timeout: 3000, tries: 2 });
publicDns.setServers(['1.1.1.1', '8.8.8.8', '223.5.5.5']);

const viaPublicDns = (host) => /\.trycloudflare\.com$/i.test(host);

/** http(s).request 的 lookup：trycloudflare 的域名使用公共 DNS，其余使用系统 DNS。 */
function lookup(host, options, cb) {
  if (!viaPublicDns(host)) return dns.lookup(host, options, cb);
  publicDns.resolve4(host).then(
    (list) => (options?.all ? cb(null, list.map((address) => ({ address, family: 4 }))) : cb(null, list[0], 4)),
    (err) => cb(err),
  );
}

/**
 * GET 一个地址，返回状态码和 JSON 正文。
 * @param {string} url
 * @returns {Promise<{ status: number, body: any }>}
 */
function getJson(url, timeoutMs, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { lookup, timeout: timeoutMs, headers: { 'cache-control': 'no-store', ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        if (text.length < 65536) text += d;
      });
      res.on('end', () => {
        let body = null;
        try {
          body = JSON.parse(text);
        } catch {
          body = null;
        }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
  });
}

/**
 * 等待公共 DNS 能查到该域名。公共 DNS 本身无法连接时（部分网络会屏蔽），不能一直等待，超时后放行。
 * @returns {Promise<boolean>} 查到时为 true
 */
async function waitForDns(host, { until, alive }) {
  let unreachable = 0;
  while (Date.now() < until && alive()) {
    try {
      if ((await publicDns.resolve4(host)).length) return true;
    } catch (err) {
      if (err?.code !== 'ENOTFOUND' && err?.code !== 'ENODATA' && ++unreachable >= 3) {
        await new Promise((r) => setTimeout(r, 20_000));
        return false;
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

export class RoomError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** 本机的局域网 IPv4 地址（私有网段）。 */
export function lanAddresses(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const list of Object.values(interfaces)) {
    for (const a of list ?? []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4)) continue;
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) out.push(a.address);
    }
  }
  // 家用路由器常见的 192.168 排在前面
  return [...new Set(out)].sort((a, b) => Number(b.startsWith('192.168.')) - Number(a.startsWith('192.168.')));
}

/** cloudflared 输出中的公网链接。 */
export function quickTunnelUrl(line) {
  const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(line);
  return m ? `${m[0]}/` : null;
}

/** frpc 的配置文件（TOML）。JSON 的字符串写法同时也是合法的 TOML 字符串。 */
export function frpcConfig({ serverAddr, serverPort, token, remotePort }, localPort, name) {
  const lines = [
    `serverAddr = ${JSON.stringify(String(serverAddr).trim().replace(/^\[|\]$/g, ''))}`,
    `serverPort = ${Number(serverPort)}`,
    'loginFailExit = true',
    'log.to = "console"',
    'log.level = "info"',
  ];
  if (token) lines.push('auth.method = "token"', `auth.token = ${JSON.stringify(String(token))}`);
  lines.push(
    '',
    '[[proxies]]',
    `name = ${JSON.stringify(name)}`,
    'type = "tcp"',
    'localIP = "127.0.0.1"',
    `localPort = ${localPort}`,
    `remotePort = ${Number(remotePort)}`,
    // 让 frpc 在每个连接开头告知网关访客的真实地址
    'transport.proxyProtocolVersion = "v1"',
    '',
  );
  return lines.join('\n');
}

/** cloudflared 无法获取免注册隧道时的白话说明。 */
export function cloudflareProblem(line) {
  if (/status 429|too many requests/i.test(line)) return 'Cloudflare 暂时不分配新的免注册隧道，原因是短时间内开启次数过多（429）。请等几分钟后点击“重新打开”，或者先使用其他入口。';
  if (/quick tunnel provisioning failed|failed to request quick tunnel|failed to unmarshal quick tunnel/i.test(line)) return `Cloudflare 未分配隧道（${line.slice(0, 160)}）。请几分钟后重试，或者先使用其他入口。`;
  return null;
}

/** 把 frpc 常见的错误日志转换为白话。 */
export function frpProblem(line) {
  if (/token|authorization|auth/i.test(line) && /fail|invalid|mismatch|error/i.test(line)) return '令牌不正确，请检查 frp 服务器的 auth.token。';
  if (/port already used|port not allowed|port unavailable/i.test(line)) return '服务器上的这个对外端口已被占用或不允许使用，请换一个对外端口。';
  if (/connection refused|i\/o timeout|no such host|connect: /i.test(line)) return '无法连接 frp 服务器，请检查服务器地址、端口和防火墙设置。';
  if (/login to (the )?server failed/i.test(line)) return `登录 frp 服务器失败：${line.replace(/^.*failed:?\s*/i, '')}`;
  if (/start error|proxy .* start error/i.test(line)) return `frp 服务器拒绝了这个入口：${line.replace(/^.*error:?\s*/i, '')}`;
  return null;
}

function newEntrance(id) {
  return { id, state: 'stopped', urls: /** @type {string[]} */ ([]), error: null, log: /** @type {string[]} */ ([]), health: null, startedAt: null, waiting: /** @type {string|null} */ (null) };
}

export class Room {
  /**
   * @param {{ dataDir: string, gamePort: number, log?: (line: string) => void,
   *   settings: { get: () => any, set: (next: any) => void },
   *   secrets?: { encrypt: (s: string) => string, decrypt: (s: string) => string } | null,
   *   toolbox?: ToolBox, gateway?: Gateway, lanPort?: number, dnsWait?: typeof waitForDns, route?: ConstructorParameters<typeof Gateway>[0]['route'],
   *   spawnTool?: typeof spawn }} o
   *   settings：保存在编辑器 config.json 中的开房设置；secrets：桌面版用系统钥匙串加密 frp 令牌；dnsWait：测试时替换 DNS 等待；route：房客页；
   *   spawnTool：启动 cloudflared / frpc（测试时替换为模拟程序）
   */
  constructor({ dataDir, gamePort, log = () => {}, settings, secrets = null, toolbox, gateway, lanPort = LAN_PORT, dnsWait = waitForDns, route, spawnTool = spawn }) {
    this.dnsWait = dnsWait;
    this.spawnTool = spawnTool;
    this.dir = path.join(dataDir, 'room');
    this.log = log;
    this.settings = settings;
    this.secrets = secrets;
    this.lanPort = lanPort;
    this.probeToken = crypto.randomBytes(16).toString('hex');
    this.gateway = gateway ?? new Gateway({ gamePort, log, probeToken: this.probeToken, route });
    this.tools = toolbox ?? new ToolBox({ dir: path.join(dataDir, 'tools') });
    /** @type {Record<string, ReturnType<typeof newEntrance>>} */
    this.entrances = Object.fromEntries(Object.keys(ENTRANCES).map((id) => [id, newEntrance(id)]));
    /** @type {Map<string, import('node:child_process').ChildProcess>} */
    this.children = new Map();
    this.timer = setInterval(() => this.checkAll(), HEALTH_EVERY_MS);
    this.timer.unref();
  }

  info() {
    const frp = this.settings.get()?.frp ?? {};
    return {
      entrances: Object.values(this.entrances).map((e) => ({ ...e, log: e.log.slice(-30) })),
      traffic: this.gateway.info(),
      tools: this.tools.progress,
      frp: { serverAddr: frp.serverAddr ?? '', serverPort: frp.serverPort ?? 7000, remotePort: frp.remotePort ?? '', publicUrl: frp.publicUrl ?? '', hasToken: !!frp.token?.value },
      mirror: !!this.settings.get()?.mirror,
      guests: !!this.settings.get()?.guests,
      secure: !!this.secrets,
    };
  }

  /** 让朋友打开 /editor/ 查看工程、提交建议。 */
  setGuests(on) {
    this.settings.set({ ...(this.settings.get() ?? {}), guests: !!on });
    return this.info();
  }

  /** 保存 frp 设置。token 为 undefined 时保留原有令牌。 */
  saveFrp(input) {
    const current = this.settings.get() ?? {};
    const prev = current.frp ?? {};
    const next = {
      serverAddr: String(input.serverAddr ?? '').trim(),
      serverPort: Number(input.serverPort ?? 7000),
      remotePort: Number(input.remotePort),
      publicUrl: String(input.publicUrl ?? '').trim(),
      token: prev.token ?? null,
    };
    const problems = checkFrp(next);
    if (problems.length) throw new RoomError('FRP_SETTINGS', problems.map((p) => p.message).join(' '));
    if (typeof input.token === 'string') {
      next.token = input.token ? (this.secrets ? { enc: 'os', value: this.secrets.encrypt(input.token) } : { enc: 'plain', value: input.token }) : null;
    }
    this.settings.set({ ...current, frp: next });
    return this.info();
  }

  setMirror(on) {
    this.settings.set({ ...(this.settings.get() ?? {}), mirror: !!on });
    return this.info();
  }

  frpToken() {
    const t = this.settings.get()?.frp?.token;
    if (!t?.value) return '';
    if (t.enc === 'os') {
      if (!this.secrets) throw new RoomError('FRP_TOKEN', '令牌由桌面版通过系统钥匙串加密保存，此处无法读取。请重新填写令牌。');
      return this.secrets.decrypt(t.value);
    }
    return String(t.value);
  }

  note(id, line) {
    const e = this.entrances[id];
    e.log.push(line);
    if (e.log.length > 200) e.log.splice(0, e.log.length - 200);
    this.log(`[room:${id}] ${line}`);
  }

  /**
   * 开启一个入口。立即返回，界面轮询 info()；下载工具、等待隧道连接都在后台进行。
   * @param {string} id
   */
  start(id) {
    const e = this.entrances[id];
    if (!e) throw new RoomError('ROOM_UNKNOWN', `没有这种入口：${id}`);
    if (e.state === 'running' || e.state === 'starting' || e.state === 'preparing') return this.info();
    if (id === 'frp') {
      const problems = checkFrp(this.settings.get()?.frp);
      if (problems.length) throw new RoomError('FRP_SETTINGS', `请先完成 frp 设置：${problems.map((p) => p.message).join(' ')}`);
    }
    Object.assign(e, newEntrance(id), { state: id === 'lan' ? 'starting' : 'preparing', startedAt: Date.now() });
    const run = id === 'lan' ? this.startLan() : id === 'cloudflare' ? this.startCloudflare() : this.startFrp();
    run.catch(async (err) => {
      if (e.state === 'stopped') return;
      const message = err instanceof Error ? err.message : String(err);
      this.note(id, message);
      // 先清理再标记为出错：出错后用户立即点击“重新打开”时，旧端口已经关闭
      await this.teardown(id);
      if (e.state === 'stopped') return;
      e.state = 'error';
      e.error = message;
    });
    return this.info();
  }

  async startLan() {
    const e = this.entrances.lan;
    const saved = this.settings.get()?.lanPort;
    const port = await this.gateway.listen('lan', { host: '0.0.0.0', port: saved ?? this.lanPort });
    if (port !== saved) this.settings.set({ ...(this.settings.get() ?? {}), lanPort: port });
    const ips = lanAddresses();
    if (!ips.length) throw new RoomError('LAN_NONE', '没有找到局域网地址，这台电脑可能没有连接 Wi-Fi 或网线。');
    e.urls = ips.map((ip) => `http://${ip}:${port}/`);
    e.state = 'running';
    this.note('lan', `局域网入口：${e.urls.join('  ')}`);
    this.checkSoon('lan');
  }

  async startCloudflare() {
    const e = this.entrances.cloudflare;
    this.tools.mirror = this.settings.get()?.mirror ? GITHUB_MIRROR : '';
    const bin = await this.tools.ensure('cloudflared');
    if (e.state !== 'preparing') return;
    e.state = 'starting';
    const port = await this.gateway.listen('cloudflare', { host: '127.0.0.1' });
    // 使用单独的 HOME：用户自己的 ~/.cloudflared/config.yml 会使免注册隧道拒绝启动
    const home = path.join(this.dir, 'cloudflared-home');
    fs.mkdirSync(home, { recursive: true });
    // 使用 HTTP/2（TCP）而非默认的 QUIC（UDP）：实测 QUIC 连接会因“一段时间无网络活动”断开重连；
    // 国内宽带也常对 UDP 限速。稳定性优先于速度。
    const child = this.spawnTool(bin, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`], {
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    await this.watchChild('cloudflare', child, (line) => {
      const url = quickTunnelUrl(line);
      if (url && !e.urls.length) {
        e.urls = [url];
        return true;
      }
      const refused = cloudflareProblem(line);
      if (refused) throw new RoomError('CF_REFUSED', refused);
      return false;
    });
    // 链接在公共 DNS 中可查到后才显示，避免朋友过早打开、被缓存为“找不到网站”
    const url = e.urls[0];
    e.urls = [];
    e.waiting = 'dns';
    this.note('cloudflare', `拿到链接 ${url}，等它在 DNS 里能查到…`);
    const found = await this.dnsWait(new URL(url).hostname, { until: Date.now() + DNS_WAIT_MS, alive: () => e.state === 'starting' });
    if (e.state !== 'starting') return;
    if (!found) this.note('cloudflare', '公共 DNS 一直查询不到（当前网络可能屏蔽了公共 DNS），先显示链接。');
    e.waiting = null;
    e.urls = [url];
    e.state = 'running';
    this.checkSoon('cloudflare', 1000);
  }

  async startFrp() {
    const e = this.entrances.frp;
    this.tools.mirror = this.settings.get()?.mirror ? GITHUB_MIRROR : '';
    const settings = this.settings.get().frp;
    const token = this.frpToken();
    const bin = await this.tools.ensure('frpc');
    if (e.state !== 'preparing') return;
    e.state = 'starting';
    const port = await this.gateway.listen('frp', { host: '127.0.0.1', proxyProtocol: true });
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, 'frpc.toml');
    fs.writeFileSync(file, frpcConfig({ ...settings, token }, port, `stronghold-${crypto.randomBytes(4).toString('hex')}`), { mode: 0o600 });
    const child = this.spawnTool(bin, ['-c', file], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
    const host = String(settings.serverAddr).includes(':') && !String(settings.serverAddr).startsWith('[') ? `[${settings.serverAddr}]` : settings.serverAddr;
    await this.watchChild('frp', child, (line) => {
      if (/start proxy success/i.test(line)) {
        e.urls = [settings.publicUrl ? settings.publicUrl.replace(/\/?$/, '/') : `http://${host}:${settings.remotePort}/`];
        e.state = 'running';
        return true;
      }
      const problem = frpProblem(line);
      if (problem) throw new RoomError('FRP_FAILED', problem);
      return false;
    });
    this.checkSoon('frp', 1500);
  }

  /**
   * 监视隧道程序的输出，onLine 返回 true 表示已连接。此后程序退出即视为断开。
   * @param {string} id
   * @param {import('node:child_process').ChildProcess} child
   * @param {(line: string) => boolean} onLine
   */
  watchChild(id, child, onLine) {
    const e = this.entrances[id];
    this.children.set(id, child);
    return new Promise((resolve, reject) => {
      let ready = false;
      const timer = setTimeout(() => {
        if (!ready) reject(new RoomError('TUNNEL_TIMEOUT', '等待一分钟仍未连接。以下是隧道程序的输出。'));
      }, TUNNEL_TIMEOUT_MS);
      readLines(child, (line) => {
        this.note(id, line);
        if (ready) return;
        try {
          if (onLine(line)) {
            ready = true;
            clearTimeout(timer);
            resolve(undefined);
          }
        } catch (err) {
          clearTimeout(timer);
          reject(err);
        }
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new RoomError('TUNNEL_SPAWN', `隧道程序无法启动：${err.message}`));
      });
      // 使用 close 而非 exit：exit 可能早于最后几行输出到达，程序输出“429”后立即退出时会丢失原因
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (this.children.get(id) !== child) return;
        this.children.delete(id);
        if (e.state === 'stopped') return;
        const why = `隧道程序退出了（${signal ?? `退出码 ${code}`}）。`;
        if (!ready) return reject(new RoomError('TUNNEL_EXIT', `${why}下面是它的输出。`));
        // 端口关闭后再标记为出错（关闭期间仍视为 running，不会被重复开启）
        this.gateway.close(id).finally(() => {
          if (e.state === 'stopped') return;
          e.state = 'error';
          e.error = `${why}朋友暂时无法连接这个入口，请点击“重新打开”（链接可能会变化）。`;
        });
      });
    });
  }

  async stop(id) {
    const e = this.entrances[id];
    if (!e) throw new RoomError('ROOM_UNKNOWN', `没有这种入口：${id}`);
    e.state = 'stopped';
    e.urls = [];
    e.health = null;
    e.error = null;
    await this.teardown(id);
    return this.info();
  }

  async teardown(id) {
    const child = this.children.get(id);
    this.children.delete(id);
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      const t = setTimeout(() => child.kill('SIGKILL'), 3000);
      await exited;
      clearTimeout(t);
    }
    await this.gateway.close(id);
  }

  async close() {
    clearInterval(this.timer);
    for (const id of Object.keys(this.entrances)) {
      this.entrances[id].state = 'stopped';
      await this.teardown(id);
    }
    await this.gateway.closeAll();
  }

  checkSoon(id, ms = 500) {
    setTimeout(() => this.check(id), ms).unref();
  }

  checkAll() {
    for (const id of Object.keys(this.entrances)) if (this.entrances[id].state === 'running') this.check(id);
  }

  /** 通过公网链接访问自身。只能说明隧道仍然连通，不能说明各地区的朋友都能连接。 */
  async check(id) {
    const e = this.entrances[id];
    const url = e.urls[0];
    if (e.state !== 'running' || !url) return;
    const t0 = Date.now();
    let health;
    try {
      const res = await getJson(new URL('healthz', url).href, HEALTH_TIMEOUT_MS, { 'x-sp-room-check': this.probeToken });
      const game = res.status === 200 && res.body?.ok === true;
      health = { ok: game, ms: Date.now() - t0, at: Date.now(), error: game ? null : res.status === 503 ? '入口可用，但游戏服务器没有运行。' : `访问本机时返回 HTTP ${res.status}。` };
    } catch (err) {
      const code = err?.code ?? err?.name ?? 'error';
      const why = code === 'ENOTFOUND' ? 'DNS 中查询不到这个链接' : code === 'ETIMEDOUT' ? '10 秒内没有响应' : `连接出错：${code}`;
      health = { ok: false, ms: null, at: Date.now(), error: `无法通过这个链接访问本机（${why}）。` };
    }
    if (e.state === 'running' && e.urls[0] === url) {
      const fails = health.ok ? 0 : (e.health?.fails ?? 0) + 1;
      e.health = { ...health, fails };
      // 隧道偶尔会自行断开重连：失败一次时先很快重试一次
      if (fails === 1) this.checkSoon(id, 8000);
    }
  }
}
