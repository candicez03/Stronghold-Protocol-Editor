// 房客页：朋友在开房链接后加上 /editor/，查看房主工程中的新内容，并提交建议。
// 只读：除提交建议外，朋友无法修改任何内容。建议进入房主的“待批准”，由房主处理。
// 此处只处理以 /editor 开头的地址，其他地址照常交给游戏。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GUEST_PREFIX = '/editor';
export const GUEST_LIMITS = Object.freeze({
  name: 20, // 朋友的称呼
  text: 1000, // 一条建议
  body: 8 * 1024, // 请求体
  perMinute: 5, // 每个地址每分钟最多几条
  perHour: 30, // 每个地址每小时最多几条
  pending: 30, // 待处理的朋友建议上限，超过时暂不接收
  statusIds: 50, // 一次最多查询几条建议的状态
});

const PAGE_DIR = fileURLToPath(new URL('../guest/', import.meta.url));
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/guest.js': ['guest.js', 'text/javascript; charset=utf-8'],
  '/guest.css': ['guest.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
// 页面只能连接自身、只能使用自身的脚本和样式；图片也只从自身加载
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TARGET_KINDS = new Set(['bond', 'summon', 'change', 'general']);
const KEY_RE = /^[A-Za-z0-9_|:.@-]{1,200}$/;
const ID_RE = /^g[a-z0-9]{6,20}$/;

export class GuestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** 去掉控制字符（保留换行），去掉首尾空白，截断。 */
export function cleanText(value, max) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    // 控制字符、零宽字符和方向控制符（有意写在正则中）
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .slice(0, max);
}

export class GuestDesk {
  /**
   * @param {{
   *   enabled: () => boolean,
   *   view: () => any,
   *   suggest: (input: { projectId: string, name: string, target: { kind: string, key: string }, text: string }) => { id: string },
   *   statuses: (ids: string[]) => Record<string, string>,
   *   image: (key: string) => Buffer | null,
   *   pendingCount: () => number,
   *   log?: (line: string) => void,
   *   now?: () => number,
   * }} o
   *   enabled：房主是否开启“让朋友提建议”；view：供朋友查看的工程内容（未打开工程时为 null）
   */
  constructor({ enabled, view, suggest, statuses, image, pendingCount, log = () => {}, now = Date.now }) {
    Object.assign(this, { enabled, view, suggest, statuses, image, pendingCount, log, now });
    /** @type {Map<string, number[]>} 每个地址最近一小时提交的时间 */
    this.recent = new Map();
  }

  /**
   * 网关的额外路由。返回 true 表示已处理。
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} _entrance
   * @param {string} ip
   */
  async route(req, res, _entrance, ip) {
    const raw = String(req.url ?? '');
    if (!raw.startsWith('/')) return false;
    const pathname = raw.split('?')[0];
    if (pathname !== GUEST_PREFIX && !pathname.startsWith(`${GUEST_PREFIX}/`)) return false;
    try {
      await this.serve(req, res, pathname.slice(GUEST_PREFIX.length), new URL(raw, 'http://guest.invalid'), ip);
    } catch (err) {
      const status = err instanceof GuestError ? err.status : 500;
      if (status === 500) this.log(`[guest] ${err?.stack ?? err}`);
      // 建议过长时不再读取：回复后断开连接，避免对方持续发送
      if (status === 413 && !res.headersSent) res.setHeader('connection', 'close');
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? '房主的编辑器出错了，请稍后再试。' : err.message });
      else res.end();
    }
    return true;
  }

  async serve(req, res, sub, url, ip) {
    const method = req.method ?? 'GET';
    if (sub === '') {
      res.writeHead(308, { location: `${GUEST_PREFIX}/`, 'content-length': 0 });
      return res.end();
    }
    if (FILES[sub]) {
      if (method !== 'GET' && method !== 'HEAD') throw new GuestError(405, '只能用 GET。');
      const [file, type] = FILES[sub];
      const body = fs.readFileSync(path.join(PAGE_DIR, file));
      res.writeHead(200, { ...SAFE_HEADERS, 'content-type': type, 'content-length': body.length, 'cache-control': 'no-cache' });
      return res.end(method === 'HEAD' ? undefined : body);
    }
    if (sub === '/api/view') {
      if (method !== 'GET') throw new GuestError(405, '只能用 GET。');
      if (!this.enabled()) return sendJson(res, 200, { open: false });
      return sendJson(res, 200, { open: true, limits: { name: GUEST_LIMITS.name, text: GUEST_LIMITS.text }, project: this.view() });
    }
    if (sub === '/api/status') {
      if (method !== 'GET') throw new GuestError(405, '只能用 GET。');
      const ids = String(url.searchParams.get('ids') ?? '')
        .split(',')
        .filter((id) => ID_RE.test(id))
        .slice(0, GUEST_LIMITS.statusIds);
      return sendJson(res, 200, { statuses: ids.length ? this.statuses(ids) : {} });
    }
    const img = /^\/img\/summon\/([a-z0-9]{1,12})\.png$/.exec(sub);
    if (img) {
      if (method !== 'GET' && method !== 'HEAD') throw new GuestError(405, '只能用 GET。');
      const buf = this.enabled() ? this.image(img[1]) : null;
      if (!buf) throw new GuestError(404, '没有这张图片。');
      res.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'image/png', 'content-length': buf.length, 'cache-control': 'no-cache' });
      return res.end(method === 'HEAD' ? undefined : buf);
    }
    if (sub === '/api/suggest') {
      if (method !== 'POST') throw new GuestError(405, '只能用 POST。');
      // 只接受 JSON：其他网站的表单无法提交（跨站发送 JSON 需要预检，此处不响应预检）
      if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new GuestError(415, '格式不对。');
      if (!this.enabled()) throw new GuestError(403, '房主目前没有开放建议。');
      const body = await readBody(req, GUEST_LIMITS.body);
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        throw new GuestError(400, '格式不对。');
      }
      const name = cleanText(input?.name, GUEST_LIMITS.name);
      const text = cleanText(input?.text, GUEST_LIMITS.text);
      const kind = String(input?.target?.kind ?? 'general');
      const key = String(input?.target?.key ?? '');
      if (!name) throw new GuestError(400, '请填写称呼，方便房主知道建议来自谁。');
      if (!text) throw new GuestError(400, '建议是空的。');
      if (!TARGET_KINDS.has(kind) || (kind !== 'general' && !KEY_RE.test(key))) throw new GuestError(400, '无法确定这条建议对应的内容，请刷新页面后重试。');
      this.allow(ip);
      if (this.pendingCount() >= GUEST_LIMITS.pending) throw new GuestError(429, '房主待处理的建议过多，请等房主处理后再提交。');
      const out = this.suggest({ projectId: String(input?.projectId ?? ''), name, target: { kind, key: kind === 'general' ? '' : key }, text });
      this.mark(ip);
      return sendJson(res, 200, { ok: true, id: out.id });
    }
    throw new GuestError(404, '没有这个地址。');
  }

  /** 每个地址的提交频率。 */
  allow(ip) {
    const now = this.now();
    const list = (this.recent.get(ip || '?') ?? []).filter((t) => now - t < 3600_000);
    this.recent.set(ip || '?', list);
    if (list.filter((t) => now - t < 60_000).length >= GUEST_LIMITS.perMinute) throw new GuestError(429, '提交过于频繁，请一分钟后再试。');
    if (list.length >= GUEST_LIMITS.perHour) throw new GuestError(429, '这一小时内提交次数过多，请稍后再试。');
  }

  mark(ip) {
    const key = ip || '?';
    this.recent.set(key, [...(this.recent.get(key) ?? []), this.now()]);
    if (this.recent.size > 2000) this.recent.delete(this.recent.keys().next().value);
  }
}

const SAFE_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
};

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { ...SAFE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const tooLong = () => new GuestError(413, `内容过长，一条建议最多 ${GUEST_LIMITS.text} 个字。`);
    if (Number(req.headers['content-length'] ?? 0) > max) {
      req.resume(); // 丢弃，不读入内存
      return reject(tooLong());
    }
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
        reject(tooLong());
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
