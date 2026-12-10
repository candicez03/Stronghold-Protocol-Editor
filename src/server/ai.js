// 用户自己的 AI 接口（BYOK）：任何 OpenAI 兼容的 chat/completions 接口，包括本机运行的模型。
// 只在用户点击“直接让 AI 翻译”时调用；key 保存在本机（桌面版用系统钥匙串加密），只发送到用户填写的地址。

export class AiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** 检查接口地址：须以 http:// 或 https:// 开头，不带 /chat/completions。 */
export function checkBaseUrl(url) {
  const s = String(url ?? '').trim();
  if (!s) return '请填写接口地址。';
  let u;
  try {
    u = new URL(s);
  } catch {
    return '接口地址格式不正确。';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '接口地址必须以 http:// 或 https:// 开头。';
  if (u.username || u.password) return '接口地址中不能包含用户名和密码，key 请填写在下方。';
  return null;
}

/**
 * 调用一次 chat/completions，返回回答的文字。
 * @param {{ baseUrl: string, apiKey?: string, model: string, system: string, user?: string, messages?: { role: string, content: string }[],
 *   timeoutMs?: number, fetchImpl?: typeof fetch }} o messages：整段对话（多轮讨论时），不传时只发送一条 user 消息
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
      // 不传 temperature 等参数：部分模型只接受默认值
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
    const hint = res.status === 401 || res.status === 403 ? 'key 不正确或没有权限。' : res.status === 404 ? '接口地址或模型名不正确。' : res.status === 429 ? '请求过于频繁或额度已用完。' : '';
    throw new AiError('AI_HTTP', `AI 接口返回 HTTP ${res.status}。${hint}${msg ? `（${String(msg).slice(0, 200)}）` : ''}`);
  }
  const content = body?.choices?.[0]?.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('') : '';
  if (!text.trim()) throw new AiError('AI_EMPTY', 'AI 接口没有返回文字。请换一个模型，或者改用“复制任务包”。');
  return text;
}
