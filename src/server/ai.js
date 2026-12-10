// 用户自己的 AI 接口（BYOK）：任何 OpenAI 兼容的 chat/completions 接口，包括本机跑的模型。
// 只在用户点「直接让 AI 翻译」时调用；key 存在本机（桌面版用系统钥匙串加密），只发给用户填的地址。

export class AiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** 检查接口地址：要以 http:// 或 https:// 开头，不带 /chat/completions。 */
export function checkBaseUrl(url) {
  const s = String(url ?? '').trim();
  if (!s) return '请填接口地址。';
  let u;
  try {
    u = new URL(s);
  } catch {
    return '接口地址的格式不对。';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '接口地址要以 http:// 或 https:// 开头。';
  if (u.username || u.password) return '接口地址里不要写用户名和密码，key 请填在下面。';
  return null;
}

/**
 * 调用一次 chat/completions，返回回答的文字。
 * @param {{ baseUrl: string, apiKey?: string, model: string, system: string, user?: string, messages?: { role: string, content: string }[],
 *   timeoutMs?: number, fetchImpl?: typeof fetch }} o messages：整段对话（反复讨论时），不传就只发 user 一条
 */
export async function chatComplete({ baseUrl, apiKey = '', model, system, user, messages = null, timeoutMs = 240_000, fetchImpl = fetch }) {
  const problem = checkBaseUrl(baseUrl);
  if (problem) throw new AiError('AI_SETTINGS', problem);
  if (!String(model ?? '').trim()) throw new AiError('AI_SETTINGS', '请填模型名。');
  const url = `${String(baseUrl).trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '')}/chat/completions`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      // 不传 temperature 等参数：有的模型只接受默认值
      body: JSON.stringify({ model: String(model).trim(), messages: [{ role: 'system', content: system }, ...(messages ?? [{ role: 'user', content: user }])] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const why = err?.name === 'TimeoutError' ? `等了 ${Math.round(timeoutMs / 1000)} 秒没有回答` : `连不上（${err?.cause?.code ?? err?.message ?? err}）`;
    throw new AiError('AI_NETWORK', `AI 接口${why}。请检查接口地址和网络。`);
  }
  const raw = await res.text();
  let body = null;
  try {
    body = JSON.parse(raw);
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg = body?.error?.message ?? body?.message ?? raw.slice(0, 200);
    const hint = res.status === 401 || res.status === 403 ? 'key 不对或没有权限。' : res.status === 404 ? '接口地址或模型名不对。' : res.status === 429 ? '请求太频繁或额度用完了。' : '';
    throw new AiError('AI_HTTP', `AI 接口返回 HTTP ${res.status}。${hint}${msg ? `（${String(msg).slice(0, 200)}）` : ''}`);
  }
  const content = body?.choices?.[0]?.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('') : '';
  if (!text.trim()) throw new AiError('AI_EMPTY', 'AI 接口没有返回文字。换一个模型试试，或者用「复制任务包」的方式。');
  return text;
}
