// AI 辅助的界面：盟约页中的“用自己的话写效果，让 AI 翻译”、提案卡片、待批准区面板、AI 设置。
import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { useAutoSave, SaveNote } from './autosave.js';

const html = htm.bind(h);

const SOURCE_LABEL = { paste: '粘贴的 AI 回复', api: 'AI 接口', guest: '朋友的建议' };

/** 复制文字；剪贴板不可用时选中文本框，由用户自行复制。 */
export async function copyText(text, area) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (area) {
      area.focus();
      area.select();
      return document.execCommand('copy');
    }
    return false;
  }
}

function template(thresholds) {
  return thresholds.map((n) => `${n}人：`).join('\n');
}

/**
 * 盟约页中的 AI 区：写效果 → 复制任务包 / 直接调用 → 粘贴回答 → 检查 → 提案卡片（接受 / 拒绝）。
 * @param {{ b: any, onAccepted: (state: any) => void, onState: (state: any) => void }} p
 */
export function AiSection({ b, onAccepted, onState }) {
  const [text, setText] = useState(b.intent || template(b.thresholds));
  const [pkg, setPkg] = useState(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(null); // 'task' | 'check' | 'run'
  const [result, setResult] = useState(null); // { ok, problems, proposal, reply }
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const [settings, setSettings] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  useEffect(() => {
    api.aiSettings().then(setSettings).catch(() => {});
  }, []);
  const ready = settings && settings.baseUrl && settings.model;

  const run = async (kind, fn) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  const makePackage = (ev) => {
    const area = ev.currentTarget.closest('.ai-box');
    return run('task', async () => {
      const out = await api.aiTask(b.key, text);
      onState(out.state);
      setPkg(out.package);
      setResult(null);
      // 等待文本框渲染完成后再复制
      setTimeout(async () => {
        const ok = await copyText(out.package, area?.querySelector('textarea.ai-package'));
        setCopied(ok);
      }, 0);
    });
  };
  const check = () =>
    run('check', async () => {
      const out = await api.aiReply(b.key, reply);
      onState(out.state);
      setResult(out);
      if (out.ok) setReply('');
    });
  const direct = () =>
    run('run', async () => {
      const out = await api.aiRun(b.key, text);
      onState(out.state);
      setResult(out);
    });
  // 未形成方案时继续讨论：形成方案后换成方案卡片，未形成时继续显示讨论
  const talk = async (fn) => {
    const out = await fn();
    onState(out.state);
    setResult(out);
  };

  return html`<section data-section="ai" class="ai-box">
    <h3>用自己的话写效果，让 AI 翻译 <span class="chip">可选</span></h3>
    <p class="muted small">每档写一行，写法不限，例如“6人：战斗开始时在场上放一台冰淇淋机，每 8 秒吹一次寒风”。AI 会把它翻译成可用的效果并附上平衡说明，无法实现的部分单独列出。AI 的方案先放进“待批准”，接受后才会生效。</p>
    <textarea rows=${Math.min(14, Math.max(3, b.thresholds.length + 1, Math.ceil(text.length / 48) + text.split('\n').length))} value=${text} onInput=${(e) => setText(e.currentTarget.value)} maxlength="4000"></textarea>
    <div class="actions">
      <button onClick=${makePackage} disabled=${!!busy || !text.trim()} title="不需要 key：复制到任意聊天 AI（包括网页版），再把回答粘贴回来">${busy === 'task' ? '正在生成…' : '复制任务包'}</button>
      <button class=${ready ? 'primary' : ''} onClick=${direct} disabled=${!!busy || !ready || !text.trim()} title=${ready ? `用 ${settings.model} 直接翻译` : '请先在“AI 设置”中填写接口'}>${busy === 'run' ? 'AI 正在翻译…（可能需要一两分钟）' : '直接让 AI 翻译'}</button>
      <button class="ghost small" onClick=${() => setShowSettings(!showSettings)}>AI 设置${ready ? '' : '（未设置）'}</button>
    </div>
    ${showSettings && settings && html`<${AiSettings} settings=${settings} onSaved=${(s) => { setSettings(s); setShowSettings(false); }} />`}
    ${error && html`<div class="error-box small">${error}</div>`}
    ${pkg &&
    html`<div class="ai-paste">
      <p class="small">${copied ? '任务包已复制。' : '复制下面的任务包。'}粘贴到任意聊天 AI（DeepSeek、ChatGPT、Claude、Kimi、通义等），再把完整回答粘贴到下面：</p>
      <details class="small"><summary>查看任务包（${pkg.length} 字）</summary><textarea class="ai-package mono" readonly rows="8">${pkg}</textarea></details>
      <textarea rows="6" placeholder="把 AI 的回答粘贴到这里" value=${reply} onInput=${(e) => setReply(e.currentTarget.value)}></textarea>
      <div class="actions"><button class="primary" onClick=${check} disabled=${!!busy || !reply.trim()}>${busy === 'check' ? '正在检查…' : '检查回答'}</button></div>
    </div>`}
    ${result && !result.ok && result.problems.length > 0 &&
    html`<div class="error-box small">
      <strong>AI 的回答未通过检查，没有放进待批准区：</strong>
      <ul>${result.problems.map((p) => html`<li>${p}</li>`)}</ul>
      <p>可以在下面让 AI 按这些问题修改${result.reply ? '。AI 的原话如下' : ''}。</p>
      ${result.reply && html`<details><summary>AI 的原话</summary><pre class="log">${result.reply}</pre></details>`}
    </div>`}
    ${result && !result.ok && result.thread &&
    html`<${Discuss} key=${`fail-${result.thread.length}`} log=${result.discussion ?? []} prefill=${fixRequest(result.problems)} ready=${ready} model=${settings?.model}
      ask=${(feedback) => talk(() => api.aiTalkRun({ key: b.key, thread: result.thread, feedback }))}
      copy=${async (feedback, full) => (await api.aiTalkTask({ key: b.key, thread: result.thread, feedback, full })).package}
      paste=${(feedback, reply) => talk(() => api.aiReply(b.key, reply, { thread: result.thread, feedback }))} />`}
    ${result?.ok &&
    html`<${ProposalCard} p=${result.proposal} ready=${ready} model=${settings?.model}
      onTalk=${(out) => { onState(out.state); if (out.proposal) setResult({ ok: true, proposal: out.proposal }); }}
      onDone=${(out) => { setResult(null); if (out.accepted) onAccepted(out.state); else onState(out.state); }} />`}
  </section>`;
}

/** 一条提案：效果、新召唤物、无法实现的部分、平衡说明、编辑器的提醒；待批准时可以接受或拒绝。 */
export function ProposalCard({ p, onDone, onJump, onOpen, onTalk, ready, model }) {
  if (p.kind === 'note') return html`<${NoteCard} p=${p} onDone=${onDone} onOpen=${onOpen} />`;
  return html`<${AiProposalCard} p=${p} onDone=${onDone} onJump=${onJump} onTalk=${onTalk} ready=${ready} model=${model} />`;
}

const STATUS_LABEL = { pending: '待批准', accepted: '已接受', rejected: '已拒绝', replaced: '已改成新方案' };

/** 朋友在 /editor/ 提交的建议：只是一段文字，由房主处理（交给 AI、自行修改、标记已处理或不采用）。 */
function NoteCard({ p, onDone, onOpen }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (fn, extra = {}) => {
    setBusy(true);
    setError(null);
    try {
      onDone?.({ ...(await fn()), ...extra });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const when = new Date(p.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const done = { pending: '待处理', accepted: p.usedForAi ? '已交给 AI' : '已处理', rejected: '没有采用' }[p.status];
  const target = p.bondKey ? { kind: 'bond', id: `new:${p.bondKey}` } : p.summonKey ? { kind: 'token', id: `new:${p.summonKey}` } : null;
  return html`<div class=${`proposal note ${p.status}`}>
    <div class="proposal-head">
      <strong>${p.from}</strong>
      <span class="small muted">对${p.target?.label ?? '整个工程'}</span>
      <span class="spacer"></span>
      <span class="chip">${SOURCE_LABEL.guest}</span>
      <span class="small muted">${when} · ${done}</span>
    </div>
    <p class="note-text">${p.text}</p>
    ${error && html`<div class="error-box small">${error}</div>`}
    ${p.status === 'pending' &&
    html`<div class="actions">
      ${p.bondKey && html`<button class="primary" disabled=${busy} title="把这条建议加入这个盟约的“用自己的话写效果”，再交给 AI 翻译" onClick=${() => run(() => api.proposalToAi(p.id), { accepted: true, focus: 'ai' })}>交给 AI 翻译</button>`}
      ${target && onOpen && html`<button disabled=${busy} onClick=${() => onOpen(target, p.target?.label)}>查看</button>`}
      <button disabled=${busy} title="已经看过，或者已经自己改好" onClick=${() => run(() => api.acceptProposal(p.id))}>标记已处理</button>
      <button disabled=${busy} onClick=${() => run(() => api.rejectProposal(p.id))}>不采用</button>
    </div>`}
  </div>`;
}

function AiProposalCard({ p, onDone, onJump, onTalk, ready, model }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // 讨论：有过对话的方案默认展开；notice：AI 最近一次回答未形成新方案时的问题
  const [talking, setTalking] = useState(p.discussion?.length > 1);
  const [notice, setNotice] = useState(null);
  const talked = async (fn) => {
    const out = await fn();
    setNotice(out.ok ? null : out);
    onTalk?.(out);
  };
  const decide = async (accept) => {
    setBusy(true);
    setError(null);
    try {
      const out = accept ? await api.acceptProposal(p.id) : await api.rejectProposal(p.id);
      onDone?.({ ...out, accepted: accept });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<div class=${`proposal ${p.status}`}>
    <div class="proposal-head">
      <strong>${p.bondName}</strong>
      <span class="chip">${SOURCE_LABEL[p.source] ?? p.source}${p.model ? ` · ${p.model}` : ''}</span>
      <span class="spacer"></span>
      <span class="small muted">${STATUS_LABEL[p.status]}</span>
    </div>
    ${p.summary && html`<p class="small">${p.summary}</p>`}
    <h4>效果（将替换这个盟约当前的效果）</h4>
    ${p.lines.length ? html`<ul class="small">${p.lines.map((l) => html`<li><strong>${l.at} 人：</strong>${l.text}</li>`)}</ul>` : html`<p class="small muted">没有效果。</p>`}
    ${p.summons.length > 0 &&
    html`<h4>新建召唤物</h4>
      <ul class="small">${p.summons.map((s) => html`<li><strong>${s.name}</strong>：${s.style}。生命 ${s.stats.maxHp}，攻击 ${s.stats.atk}，防御 ${s.stats.def}，法抗 ${s.stats.res}，阻挡 ${s.stats.blockCnt}，攻击间隔 ${s.stats.bat} 秒。接受后在召唤物页面选择外观。</li>`)}</ul>`}
    ${p.unsupported.length > 0 && html`<h4>无法实现的部分</h4><ul class="small warn">${p.unsupported.map((x) => html`<li>${x}</li>`)}</ul>`}
    <h4>平衡说明（AI）</h4>
    <ul class="small">${p.balance.map((x) => html`<li>${x}</li>`)}</ul>
    ${p.editorNotes.length > 0 &&
    html`<h4>编辑器的提醒</h4>
      <ul class="small">${p.editorNotes.map((n) => html`<li>${n.message}${onJump && html` <button class="link" onClick=${() => onJump(p.bondKey, n.section)}>去修改</button>`}</li>`)}</ul>`}
    ${error && html`<div class="error-box small">${error}</div>`}
    ${p.status === 'pending' &&
    html`<div class="actions">
      <button class="primary" onClick=${() => decide(true)} disabled=${busy || p.missing}>接受</button>
      <button onClick=${() => decide(false)} disabled=${busy}>拒绝</button>
      ${onTalk && !p.missing && html`<button class=${talking ? 'ghost' : ''} onClick=${() => setTalking(!talking)} aria-expanded=${talking}>${talking ? '收起讨论' : '继续与 AI 讨论'}</button>`}
    </div>`}
    ${p.status === 'pending' && onTalk && !p.missing && talking && html`
      ${notice?.problems?.length > 0 && html`<div class="error-box small">
        <strong>AI 这次给出的方案未通过检查，上面仍是原来的方案：</strong>
        <ul>${notice.problems.map((x) => html`<li>${x}</li>`)}</ul>
      </div>`}
      <${Discuss} key=${`${p.id}-${p.discussion?.length ?? 0}`} log=${p.discussion ?? []} prefill=${fixRequest(notice?.problems)} ready=${ready} model=${model}
        ask=${(feedback) => talked(() => api.aiTalkRun({ key: p.bondKey, id: p.id, feedback }))}
        copy=${async (feedback, full) => (await api.aiTalkTask({ key: p.bondKey, id: p.id, feedback, full })).package}
        paste=${(feedback, reply) => talked(() => api.aiReply(p.bondKey, reply, { id: p.id, feedback }))} />`}
    ${p.status === 'replaced' && p.discussion?.length > 1 && html`<details class="small"><summary>讨论记录</summary>
      <ol class="ai-log">${p.discussion.map((m) => html`<li class=${m.who}><strong>${m.who === 'me' ? '我' : 'AI'}：</strong>${m.text}${m.plan && html` <span class="chip">给出了新方案</span>`}</li>`)}</ol>
    </details>`}
  </div>`;
}

/** 待批准区：AI 的提案和朋友的建议。 */
export function ProposalsPanel({ Panel, onClose, onChanged, onJump, onOpen, version }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [settings, setSettings] = useState(null);
  useEffect(() => {
    api.aiSettings().then(setSettings).catch(() => {});
  }, []);
  const ready = !!(settings && settings.baseUrl && settings.model);
  // version：待处理的条数变化时（朋友刚提交了建议）重新读取
  useEffect(() => {
    api.proposals().then((o) => setRows(o.rows)).catch((e) => setError(e.message));
  }, [version]);
  const pending = rows?.filter((r) => r.status === 'pending') ?? [];
  const done = rows?.filter((r) => r.status !== 'pending') ?? [];
  return html`<${Panel} title="待批准" onClose=${onClose} wide=${true}>
    <p class="muted small">AI 的方案和朋友的建议先放在这里，接受后才会写入工程。</p>
    ${error && html`<div class="error">${error}</div>`}
    ${rows && pending.length === 0 && html`<p class="muted">没有待批准的提案。</p>`}
    ${pending.map((p) => html`<${ProposalCard} key=${p.id} p=${p} onJump=${onJump} onOpen=${onOpen} ready=${ready} model=${settings?.model}
      onTalk=${(out) => { if (out.rows) setRows(out.rows); onChanged(out.state); }}
      onDone=${(out) => { setRows(out.rows); onChanged(out.state, out.accepted ? out.bondKey : null, out.focus); }} />`)}
    ${done.length > 0 &&
    html`<details class="small"><summary>处理过的（${done.length}）</summary>
      ${done.map((p) => html`<${ProposalCard} key=${p.id} p=${p} />`)}
    </details>`}
  </${Panel}>`;
}

/** AI 设置：OpenAI 兼容接口的地址、模型、key。 */
export function AiSettings({ settings, onSaved }) {
  const [form, setForm] = useState({ baseUrl: settings.baseUrl, model: settings.model, apiKey: '' });
  // 每修改一项即保存；key 保存后清空输入框（不在页面上保留）
  const s = useAutoSave(async (next) => {
    onSaved(await api.saveAiSettings({ ...next, apiKey: next.apiKey ? next.apiKey : undefined }));
    if (next.apiKey) setForm((f) => ({ ...f, apiKey: '' }));
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.currentTarget.value });
  const commit = (k) => (e) => s.commit({ ...form, [k]: e.currentTarget.value });
  return html`<div class="ai-settings">
    <p class="small muted">支持任何 OpenAI 兼容的接口，包括本机运行的模型。点击“直接让 AI 翻译”时，会把这个盟约的资料和填写的效果发送到这里的地址。不设置也可以使用“复制任务包”。</p>
    <div class="chips">
      ${settings.presets.map((p) => html`<button class="chip" onClick=${() => { const next = { ...form, baseUrl: p.baseUrl || form.baseUrl, model: p.model || (p.baseUrl ? '' : form.model) }; setForm(next); s.commit(next); }}>${p.label}</button>`)}
    </div>
    <label class="field small"><span>接口地址（到 /v1 为止）</span><input value=${form.baseUrl} onInput=${set('baseUrl')} onChange=${commit('baseUrl')} placeholder="https://api.example.com/v1" /></label>
    <label class="field small"><span>模型名</span><input value=${form.model} onInput=${set('model')} onChange=${commit('model')} placeholder="服务商文档中的模型名" /></label>
    <label class="field small"><span>${settings.hasKey ? 'key（已保存，不修改请留空）' : 'key（本机模型可以不填）'}</span><input type="password" autocomplete="off" value=${form.apiKey} onInput=${set('apiKey')} onChange=${commit('apiKey')} /></label>
    <p class="small muted">${settings.secure ? 'key 用系统钥匙串加密后保存在这台电脑上。' : 'key 保存在这台电脑的编辑器数据文件夹中，未加密。'}</p>
    <${SaveNote} s=${s} />
  </div>`;
}

/** 编辑器检查出的问题，写成给 AI 的话（预先填入讨论框，作者可以修改）。 */
export const fixRequest = (problems, what = '方案') => (problems?.length
  ? `编辑器检查出这些问题，请改好以后给我完整的${what}：\n${problems.map((x) => `- ${x}`).join('\n')}`
  : '');

/**
 * 继续与 AI 讨论：写下意见或问题 → 直接询问 AI，或复制追问给聊天 AI、再粘贴回答。
 * AI 只是对话时记入讨论；给出新的完整结果时由外部替换。需要清空输入框时由外部更换 key。
 * @param {{ log: { who: 'me'|'ai', text: string, plan?: boolean }[], prefill?: string, ready: boolean, model?: string,
 *   ask: (feedback: string) => Promise<void>, copy: (feedback: string, full: boolean) => Promise<string>,
 *   paste: (feedback: string, reply: string) => Promise<void>, what?: string }} p
 */
export function Discuss({ log, prefill = '', ready, model, ask, copy, paste, what = '方案' }) {
  const [text, setText] = useState(prefill);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [pkg, setPkg] = useState(null); // { text, feedback, copied }
  const [reply, setReply] = useState('');
  const box = useRef(null);
  const run = async (kind, fn) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  const said = text.trim();
  const doAsk = () => run('run', async () => {
    await ask(said);
    setText('');
    setPkg(null);
  });
  const doCopy = (full) => run('task', async () => {
    const t = await copy(said, full);
    setPkg({ text: t, feedback: said, copied: false, full });
    setTimeout(async () => {
      const ok = await copyText(t, box.current?.querySelector('textarea.ai-package'));
      setPkg((p) => p && { ...p, copied: ok });
    }, 0);
  });
  const doPaste = () => run('check', async () => {
    await paste(pkg.feedback, reply);
    setReply('');
    setPkg(null);
    setText('');
  });
  return html`<div class="ai-discuss" ref=${box}>
    <strong class="small">继续与 AI 讨论</strong>
    ${log.length > 1 || log.some((m) => m.who === 'ai' && m.text)
      ? html`<ol class="ai-log small">${log.map((m) => html`<li class=${m.who}>
          <strong>${m.who === 'me' ? '我' : 'AI'}：</strong>${m.text || (m.plan ? '' : '（没有说话）')}${m.plan && html` <span class="chip">给出了新${what}</span>`}
        </li>`)}</ol>`
      : null}
    <textarea rows="3" aria-label="跟 AI 说的话" maxlength="2000" value=${text} onInput=${(e) => setText(e.currentTarget.value)}
      placeholder=${`写下想修改的地方或疑问，例如“6 人档太强了，召唤物攻击降一半”“为什么 3 人档要加防御？”。AI 可以只回答问题，也可以给出新的${what}。`}></textarea>
    <div class="actions">
      <button class=${ready ? 'primary' : ''} onClick=${doAsk} disabled=${!!busy || !ready || !said} title=${ready ? `发给 ${model}` : '请先在“AI 设置”中填写接口'}>${busy === 'run' ? 'AI 正在回答…' : '直接问 AI'}</button>
      <button onClick=${() => doCopy(false)} disabled=${!!busy || !said} title="粘贴到之前的聊天 AI 对话中继续提问">复制追问</button>
      <button class="ghost small" onClick=${() => doCopy(true)} disabled=${!!busy || !said} title="用于新对话：包含完整的规则、资料和之前的对话">复制完整版（新对话用）</button>
    </div>
    ${error && html`<div class="error-box small">${error}</div>`}
    ${pkg && html`<div class="ai-paste">
      <p class="small">${pkg.copied ? '已复制。' : '复制下面的内容。'}${pkg.full ? '粘贴到新的聊天 AI 对话中' : '粘贴到之前的聊天 AI 对话中'}，再把完整回答粘贴到下面：</p>
      <details class="small"><summary>查看要复制的内容（${pkg.text.length} 字）</summary><textarea class="ai-package mono" readonly rows="6">${pkg.text}</textarea></details>
      <textarea rows="5" placeholder="把 AI 这次的回答粘贴到这里" value=${reply} onInput=${(e) => setReply(e.currentTarget.value)}></textarea>
      <div class="actions"><button class="primary" onClick=${doPaste} disabled=${!!busy || !reply.trim()}>${busy === 'check' ? '正在读…' : '读 AI 这次的回答'}</button></div>
    </div>`}
  </div>`;
}
