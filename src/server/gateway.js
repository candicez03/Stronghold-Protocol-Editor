// 房间网关：朋友从各个入口（局域网、Cloudflare 隧道、frp）进入时都先到达此处，再转发给本机的原版游戏服务器。
//
// - 每个入口使用一个监听端口，因此可以区分请求来自哪个入口，并分别统计流量。
// - 只放行原版对外的部分：GET / HEAD 和 WebSocket。原版的插件工作室（/studio）一律返回 404：
//   原版默认对局域网开放工作室，而房主不一定希望朋友修改自己的插件。
// - 朋友的真实地址写入 X-Forwarded-For，原版据此对每个地址做连接限制（原版只信任本机发来的转发头）。
//   朋友自带的转发头全部删除，防止伪造地址绕过限制：
//     局域网：对方地址即连接的来源地址；
//     Cloudflare：cloudflared 在本机运行，地址取 Cloudflare 写入的 CF-Connecting-IP（Cloudflare 会覆盖访客自己写的值）；
//     frp：frpc 在本机运行，用 PROXY 协议（v1）在连接开头告知访客地址。
// - 游戏未启动时返回说明页，而不是让浏览器报告无法连接。
import http from 'node:http';
import net from 'node:net';

/** 原版认可的各种“客户端地址”头（server/studio/gate.js FORWARD_HEADERS），转发前全部删除。 */
const FORWARD_HEADERS = ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'x-client-ip', 'x-cluster-client-ip', 'fastly-client-ip', 'forwarded', 'x-forwarded-proto', 'x-forwarded-host'];
const HOP_HEADERS = ['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-authorization'];

/** 流量分类：公开素材（原版从社区资源仓库下载的）、本地提取的素材、数据和代码、对局（WebSocket）。 */
export const CATEGORIES = Object.freeze({ assets: '美术和音频', local: '本地提取的素材', data: '游戏数据和代码', ws: '对局通信' });

/**
 * 该路径所属的流量类别。
 * @param {string} pathname
 * @returns {'assets'|'local'|'data'}
 */
export function categoryOf(pathname) {
  if (pathname.startsWith('/assets/local/')) return 'local';
  if (pathname.startsWith('/assets/') || pathname.startsWith('/fonts/')) return 'assets';
  return 'data';
}

/**
 * 朋友能否访问该路径。原版的工作室（/studio）不对朋友开放；斜杠、编码、大小写的各种写法都包括在内。
 * @param {string} rawUrl 请求行中的 URL
 */
export function blockedPath(rawUrl) {
  // 只接受以 / 开头的普通写法；http://host/studio 这类代理写法原版也可能识别，一律拒绝
  if (!String(rawUrl).startsWith('/')) return true;
  const pathPart = String(rawUrl).split(/[?#]/)[0];
  let decoded;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return true;
  }
  const p = decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase();
  // 点号路径段：/./studio、/x/../studio
  const parts = [];
  for (const seg of p.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts[0] === 'studio' || parts[0]?.startsWith('studio;') === true;
}

/** 规范化 IP（去掉 IPv4 映射前缀），不是 IP 时返回 ''。 */
export function cleanIp(ip) {
  const s = String(ip ?? '').trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  return net.isIP(s) ? s : '';
}

/**
 * 解析 PROXY 协议 v1 的首行（frpc 的 transport.proxyProtocolVersion = "v1"）。
 * @param {string} line 不含 \r\n
 * @returns {string | null} 访客地址；UNKNOWN 时为 ''；格式错误时为 null
 */
export function parseProxyLine(line) {
  const m = /^PROXY (TCP4|TCP6|UNKNOWN)(?: (\S+) (\S+) (\d+) (\d+))?$/.exec(line);
  if (!m) return null;
  if (m[1] === 'UNKNOWN') return '';
  const ip = cleanIp(m[2]);
  return ip || null;
}

const UNAVAILABLE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>房间尚未就绪</title><body style="font-family:system-ui,sans-serif;max-width:32em;margin:3em auto;padding:0 1em;line-height:1.6">
<h1>房间尚未就绪</h1><p>房主的游戏服务器目前没有运行。请让房主在编辑器中点击“启动游戏”，然后刷新此页面。</p>
<p style="color:#666">The host's game server is not running yet. Ask the host to start it, then reload this page.</p></body>`;

function newStats() {
  return { since: Date.now(), requests: 0, blocked: 0, sockets: 0, bytes: { assets: 0, local: 0, data: 0, ws: 0 }, guests: new Map() };
}

export class Gateway {
  /**
   * @param {{ gamePort: number, log?: (line: string) => void, probeToken?: string,
   *   route?: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, entrance: string, ip: string) => boolean | Promise<boolean> }} o
   *   route：房客页（/editor）的额外路由，返回 true 表示已处理；ip 为朋友的真实地址；
   *   probeToken：房主自身的健康检查会带上它（x-sp-room-check 头），不计入朋友的流量和人数
   */
  constructor({ gamePort, log = () => {}, route, probeToken = '' }) {
    this.gamePort = gamePort;
    this.probeToken = probeToken;
    this.log = log;
    this.route = route;
    this.agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
    /** @type {Map<string, { server: net.Server, port: number, host: string, sockets: Set<net.Socket> }>} */
    this.listeners = new Map();
    /** @type {Record<string, ReturnType<typeof newStats>>} */
    this.stats = {};
    /** 每个连接的访客地址（由 PROXY 协议提供）。 */
    this.proxied = new WeakMap();
  }

  /**
   * 为一个入口开启监听端口。
   * @param {string} entrance 入口 id（lan / cloudflare / frp）
   * @param {{ host: string, port?: number, proxyProtocol?: boolean }} o port 为 0 表示任一空闲端口；被占用时也改用任一空闲端口
   * @returns {Promise<number>} 实际端口
   */
  async listen(entrance, { host, port = 0, proxyProtocol = false }) {
    await this.close(entrance);
    const httpServer = http.createServer((req, res) => this.handle(entrance, req, res));
    httpServer.on('upgrade', (req, socket, head) => this.upgrade(entrance, req, socket, head));
    httpServer.on('clientError', (_err, socket) => socket.destroy());
    httpServer.keepAliveTimeout = 30_000;
    httpServer.headersTimeout = 20_000;
    const sockets = new Set();
    /** @type {net.Server} */
    let server = httpServer;
    if (proxyProtocol) {
      server = net.createServer((socket) => this.readProxyHeader(socket, httpServer));
    }
    server.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    const bind = (p) =>
      new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        server.once('error', onError);
        server.listen(p, host, () => {
          server.off('error', onError);
          resolve(undefined);
        });
      });
    try {
      await bind(port);
    } catch (err) {
      if (port === 0 || /** @type {any} */ (err).code !== 'EADDRINUSE') throw err;
      await bind(0);
    }
    const actual = /** @type {net.AddressInfo} */ (server.address()).port;
    this.listeners.set(entrance, { server, port: actual, host, sockets });
    this.stats[entrance] ??= newStats();
    return actual;
  }

  /** 关闭一个入口的监听，断开其上的所有连接（包括对局中的连接）。 */
  async close(entrance) {
    const l = this.listeners.get(entrance);
    if (!l) return;
    this.listeners.delete(entrance);
    for (const s of l.sockets) s.destroy();
    await new Promise((resolve) => l.server.close(() => resolve(undefined)));
  }

  async closeAll() {
    await Promise.all([...this.listeners.keys()].map((e) => this.close(e)));
    this.agent.destroy();
  }

  port(entrance) {
    return this.listeners.get(entrance)?.port ?? null;
  }

  /** 供界面显示的流量统计。最近 2 分钟内有请求的地址计为“在线”。 */
  info() {
    const out = {};
    const now = Date.now();
    for (const [id, s] of Object.entries(this.stats)) {
      let recent = 0;
      for (const at of s.guests.values()) if (now - at < 120_000) recent++;
      out[id] = { since: s.since, requests: s.requests, blocked: s.blocked, sockets: s.sockets, bytes: { ...s.bytes }, guests: recent, guestsTotal: s.guests.size };
    }
    return out;
  }

  /** frp 的连接：先读取 PROXY 协议的一行，再交给 HTTP 服务器。 */
  readProxyHeader(socket, httpServer) {
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => socket.destroy(), 5000);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n');
      if (end < 0) {
        if (buf.length > 108) socket.destroy();
        return;
      }
      socket.off('data', onData);
      clearTimeout(timer);
      const ip = parseProxyLine(buf.subarray(0, end).toString('latin1'));
      if (ip === null) return socket.destroy();
      this.proxied.set(socket, ip);
      socket.pause();
      const rest = buf.subarray(end + 2);
      if (rest.length) socket.unshift(rest);
      httpServer.emit('connection', socket);
      socket.resume();
    };
    socket.on('data', onData);
    socket.on('error', () => socket.destroy());
  }

  /** 访客的地址。 */
  clientIp(entrance, req) {
    const peer = cleanIp(req.socket.remoteAddress);
    if (this.proxied.has(req.socket)) return this.proxied.get(req.socket) || peer;
    if (entrance === 'cloudflare') {
      const cf = cleanIp(String(req.headers['cf-connecting-ip'] ?? '').split(',')[0]);
      if (cf) return cf;
    }
    return peer;
  }

  /** 转发给游戏服务器的请求头。 */
  forwardHeaders(entrance, req, ip) {
    const headers = { ...req.headers };
    const connection = String(headers.connection ?? '').toLowerCase().split(',').map((s) => s.trim());
    for (const h of [...FORWARD_HEADERS, ...HOP_HEADERS, ...connection, 'x-sp-room-check']) if (h) delete headers[h];
    if (ip) headers['x-forwarded-for'] = ip;
    headers['x-forwarded-proto'] = entrance === 'cloudflare' ? 'https' : 'http';
    return headers;
  }

  seen(entrance, ip) {
    const s = this.stats[entrance];
    if (!s) return;
    s.requests++;
    if (ip) {
      s.guests.delete(ip);
      s.guests.set(ip, Date.now());
      if (s.guests.size > 1000) s.guests.delete(s.guests.keys().next().value);
    }
  }

  async handle(entrance, req, res) {
    const probe = !!this.probeToken && req.headers['x-sp-room-check'] === this.probeToken;
    // 房主自身的健康检查：照常转发，但记入一份不显示的统计
    const stats = probe ? newStats() : this.stats[entrance];
    const ip = this.clientIp(entrance, req);
    if (!probe) this.seen(entrance, ip);
    try {
      if (this.route && (await this.route(req, res, entrance, ip))) return;
    } catch (err) {
      this.log(`[room] ${err?.stack ?? err}`);
      if (!res.headersSent) res.writeHead(500);
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      stats.blocked++;
      res.writeHead(405, { allow: 'GET, HEAD', 'content-length': 0 });
      return res.end();
    }
    if (blockedPath(req.url ?? '/')) {
      stats.blocked++;
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end('Not found');
    }
    const category = categoryOf(String(req.url ?? '/').split('?')[0]);
    const upstream = http.request(
      { host: '127.0.0.1', port: this.gamePort, method: req.method, path: req.url, headers: this.forwardHeaders(entrance, req, ip), agent: this.agent },
      (up) => {
        const headers = { ...up.headers };
        for (const h of ['connection', 'keep-alive', 'transfer-encoding']) delete headers[h];
        res.writeHead(up.statusCode ?? 502, headers);
        up.on('data', (chunk) => {
          stats.bytes[category] += chunk.length;
        });
        up.pipe(res);
        res.on('close', () => up.destroy());
      },
    );
    upstream.on('error', () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '5' });
      res.end(req.method === 'HEAD' ? undefined : UNAVAILABLE);
    });
    req.on('aborted', () => upstream.destroy());
    req.pipe(upstream);
  }

  upgrade(entrance, req, socket, head) {
    const stats = this.stats[entrance];
    const ip = this.clientIp(entrance, req);
    this.seen(entrance, ip);
    socket.on('error', () => socket.destroy());
    if (req.method !== 'GET' || blockedPath(req.url ?? '/') || String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
      stats.blocked++;
      return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    }
    const headers = this.forwardHeaders(entrance, req, ip);
    headers.connection = 'Upgrade';
    headers.upgrade = req.headers.upgrade;
    const upstream = http.request({ host: '127.0.0.1', port: this.gamePort, method: 'GET', path: req.url, headers });
    upstream.on('upgrade', (up, upSocket, upHead) => {
      const lines = [`HTTP/1.1 ${up.statusCode} ${up.statusMessage}`];
      for (let i = 0; i < up.rawHeaders.length; i += 2) lines.push(`${up.rawHeaders[i]}: ${up.rawHeaders[i + 1]}`);
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upHead?.length) socket.write(upHead);
      if (head?.length) upSocket.write(head);
      stats.sockets++;
      upSocket.on('data', (chunk) => {
        stats.bytes.ws += chunk.length;
      });
      upSocket.pipe(socket);
      socket.pipe(upSocket);
      let open = true;
      const done = () => {
        if (!open) return;
        open = false;
        stats.sockets--;
        socket.destroy();
        upSocket.destroy();
      };
      upSocket.on('close', done);
      upSocket.on('error', done);
      socket.on('close', done);
    });
    upstream.on('response', (up) => {
      // 游戏服务器未接受升级：把其响应原样返回
      socket.write(`HTTP/1.1 ${up.statusCode} ${up.statusMessage}\r\nConnection: close\r\n\r\n`);
      up.pipe(socket);
    });
    upstream.on('error', () => socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
    upstream.end();
  }
}
