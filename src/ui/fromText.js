// 积木编辑器的“从说明文字读”：粘贴官方说明（或自己的描述），先按规则拆分为积木，无法识别的行可以交给 AI；
// 读出的效果先列出供作者勾选，点击“放上画布”后才加入。
import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { summonLine, copyText, AiPlan, AiSettings, Discuss, fixRequest } from './ai.js';
import { parseText, mergeElite } from './core/rules/parse.js';
import { ruleText, checkRule } from './core/rules/ir.js';
import { newToken, mapTokens } from './core/rules/aiBlocks.js';

const html = htm.bind(h);

/** 普通和精锐两段说明：逐行合并为一条（只有数字不同时），无法合并的按普通的数值处理并提醒。 */
function readBoth(normal, elite, ctx) {
  const a = parseText(normal, ctx);
  if (!elite.trim()) return { rules: a.rules.map((rule) => ({ rule, from: 'parse' })), rest: a.rest, notes: [] };
  const rows = (text) => text.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const nl = rows(normal);
  const el = rows(elite);
  const notes = [];
  if (nl.length !== el.length) {
    notes.push(`普通 ${nl.length} 行、精锐 ${el.length} 行，行数不一致。只读取了普通的说明，精锐的数值请在积木的“⋯”中填写。`);
    return { rules: a.rules.map((rule) => ({ rule, from: 'parse' })), rest: a.rest, notes };
  }
  const rules = [];
  const rest = [];
  nl.forEach((line, i) => {
    const n = parseText(line, ctx);
    const e = parseText(el[i], { ...ctx, elite: true });
    if (n.rest.length) return rest.push(...n.rest);
    n.rules.forEach((rule, j) => {
      const m = e.rules.length === n.rules.length ? mergeElite(rule, e.rules[j]) : null;
      if (!m) notes.push(`“${line}”与对应的精锐说明除数字外还有其他差异，已按普通的数值读取。`);
      rules.push({ rule: m ?? rule, from: 'parse' });
    });
  });
  return { rules, rest, notes };
}

/**
 * @param {{ attach: string, seed?: { normal: string, elite?: string, adopt?: string }, ctx: any, check: any,
 *   aiInput: any, onAdd: (rules: any[], prepare: (rules: any[]) => Promise<any[]>) => Promise<string|null>, createSummon?: (init: any) => Promise<string>, onClose: () => void, onText?: (text: string) => void,
 *   plan?: { bondKey: string, onState: (state: any) => void, onAccepted: (state: any) => void } }} props
 *   ctx：用于解析和显示（names、bondByName…）；check：checkRule 所需的资料；aiInput：交给 AI 的名字清单；
 *   createSummon：建好 AI 新建的召唤物，返回 key；
 *   onAdd 返回 null 表示已放上，否则为无法放上的原因（确定能放上后才调用 prepare）；onText：文字写完后保存到工程；
 *   plan：新盟约整段交给 AI 时得到完整方案（可以新建召唤物，附平衡说明），接受后替换当前效果
 */
export function FromText({ attach, seed, ctx, check, aiInput, onAdd, createSummon, onClose, onText, plan }) {
  const [normal, setNormal] = useState(seed?.normal ?? '');
  const [elite, setElite] = useState(seed?.elite ?? '');
  const [found, setFound] = useState(null); // { rows: [{ rule, from, on, problems, warnings }], rest, unsupported, notes }
  const [busy, setBusy] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState(null);
  const [settings, setSettings] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [pkg, setPkg] = useState(null);
  const [copied, setCopied] = useState(false);
  const [reply, setReply] = useState('');
  const [bad, setBad] = useState(null); // AI 的回答无法使用时：{ text, reply }
  // 与 AI 的讨论：{ thread, discussion, sent（交给 AI 的行，继续讨论时仍为这些行）, problems }
  const [talk, setTalk] = useState(null);
  const box = useRef(null);
  useEffect(() => { api.aiSettings().then(setSettings).catch(() => {}); }, []);
  useEffect(() => {
    if (busy !== 'run') return undefined;
    setElapsed(0);
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const ready = settings && settings.baseUrl && settings.model;
  const hasElite = attach === 'trait' && (seed?.elite != null);

  // 读出的效果可以引用 AI 新建、尚未加入工程的召唤物
  const judge = (rule, made = []) => checkRule(rule, { ...check, tokens: new Set([...check.tokens, ...made.map((s) => newToken(s.ref))]) });
  const names = { ...ctx.names, token: (k) => found?.summons?.find((s) => newToken(s.ref) === k)?.name ?? ctx.names.token(k) };
  const read = () => {
    setError(null);
    setBad(null);
    setPkg(null);
    const got = readBoth(normal, hasElite ? elite : '', ctx);
    const rows = got.rules.map(({ rule, from }) => {
      const c = judge(rule);
      return { rule, from, on: !c.problems.length, ...c };
    });
    setFound({ rows, rest: got.rest, unsupported: [], notes: got.notes });
    setTalk(null);
  };

  // 交给 AI 的行：未识别的行；整段交给 AI 时为写下的每一行
  const allLines = () => {
    const rows = (t) => t.split(/\n+/).map((x) => x.trim()).filter(Boolean);
    const nl = rows(normal);
    if (!hasElite || !elite.trim()) return nl;
    const el = rows(elite);
    return nl.length === el.length ? nl.map((l, i) => `${l}（精锐：${el[i]}）`) : [...nl, ...el.map((l) => `精锐：${l}`)];
  };
  const input = (base = found) => ({ ...aiInput, attach, lines: base?.rest ?? [] });
  // 整段交给 AI：先清空已识别的效果，所有行都视为“未识别”
  const whole = () => {
    const base = { rows: [], rest: allLines(), unsupported: [], notes: [], whole: true };
    setFound(base);
    setPkg(null);
    setReply('');
    setTalk(null);
    return base;
  };
  // AI 的回答：只是对话时记入讨论；给出结果时替换上一版由 AI 读出的效果（继续讨论时 base 已去掉上一版）
  const takeAi = (out, base = found, sent = base?.rest ?? []) => {
    if (out.thread) setTalk({ thread: out.thread, discussion: out.discussion ?? [], sent, problems: out.error ? [out.error] : [] });
    if (out.talk) {
      setPkg(null);
      setReply('');
      return;
    }
    if (!out.ok) {
      setBad({ text: out.error, reply: out.reply });
      return;
    }
    const rows = out.rules.filter((r) => r.rule).map((r) => {
      const c = judge(r.rule, out.summons);
      const problems = [...new Set([...r.problems, ...c.problems])];
      return { rule: r.rule, from: 'ai', on: !problems.length, problems, warnings: c.warnings };
    });
    const broken = out.rules.filter((r) => !r.rule).flatMap((r) => r.problems);
    const done = new Set(out.rules.filter((r) => r.rule && r.line).map((r) => r.line - 1));
    const left = (base.rest ?? []).filter((_, i) => !done.has(i));
    setFound({ ...base, rows: [...base.rows, ...rows], rest: left, unsupported: out.unsupported, summons: out.summons, balance: out.balance, notes: [...base.notes, ...out.problems, ...broken], whole: false });
    setPkg(null);
    setReply('');
  };
  const run = async (kind, fn) => {
    setBusy(kind);
    setError(null);
    setBad(null);
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  const askAi = () => run('run', async () => takeAi(await api.aiBlocksRun(input())));
  const askAiAll = () => run('run', async () => {
    const base = whole();
    takeAi(await api.aiBlocksRun(input(base)), base);
  });
  const makePkg = (all = false) => run('task', async () => {
    const out = await api.aiBlocksTask(input(all === true ? whole() : found));
    setPkg(out.package);
    setTimeout(async () => setCopied(await copyText(out.package, box.current?.querySelector('textarea.ai-package'))), 0);
  });
  const checkPasted = () => run('check', async () => takeAi(await api.aiBlocksReply(input(), reply)));
  // 继续讨论：仍为这些行，带上之前的讨论
  const followBase = () => ({ ...found, rows: found.rows.filter((r) => r.from !== 'ai'), rest: talk.sent, unsupported: [], summons: [], balance: [], notes: [] });
  const talkInput = (feedback, extra = {}) => ({ ...aiInput, attach, lines: talk.sent, thread: talk.thread, feedback, ...extra });
  const followed = (out) => {
    setBad(null);
    takeAi(out, followBase(), talk.sent);
  };
  const aiProblems = [...(talk?.problems ?? []), ...(found?.rows ?? []).filter((r) => r.from === 'ai').flatMap((r) => r.problems)];

  const picked = found?.rows.filter((r) => r.on) ?? [];
  // 先建好勾上的效果用到的新召唤物，再把效果放上画布
  const usesNew = (rules, s) => JSON.stringify(rules).includes(JSON.stringify(newToken(s.ref)));
  const makeSummons = async (rules) => {
    const keys = new Map();
    for (const { ref, ...init } of (found.summons ?? []).filter((s) => usesNew(rules, s))) keys.set(newToken(ref), await createSummon(init));
    return mapTokens(rules, (t) => keys.get(t) ?? t);
  };
  const add = () => run('add', async () => {
    const why = await onAdd(picked.map((r) => r.rule), makeSummons);
    if (why) setError(why);
  });
  const toggle = (i) => setFound({ ...found, rows: found.rows.map((r, j) => (j === i ? { ...r, on: !r.on } : r)) });
  const waitText = elapsed < 20 ? '通常需要十几秒到一分钟' : elapsed < 90 ? 'AI 仍在处理，较慢时需要一两分钟' : '耗时比平时长，可以继续等待，或者关闭后改用“复制给 AI 的话”';

  const readButton = html`<button class="primary" onClick=${read} disabled=${!normal.trim() || !!busy}>读成积木</button>`;
  const settingsButton = html`<button class="ghost small" onClick=${() => setShowSettings(!showSettings)}>AI 设置${ready ? '' : '（未设置）'}</button>`;
  const settingsForm = showSettings && settings && html`<${AiSettings} settings=${settings} onSaved=${(s) => { setSettings(s); setShowSettings(false); }} />`;

  return html`<div class="bk-fromtext" ref=${box}>
    <div class="bk-fromtext-head">
      <strong>用文字写效果</strong>
      <button class="ghost small" onClick=${onClose} aria-label="关闭">关闭</button>
    </div>
    <p class="muted small">每行一条效果。按官方说明的写法可以直接“读成积木”，例如“${'<休整期结束时>使已激活的【炎】层数+4'}”；用自己的话写的可以整段交给 AI。${plan
      ? 'AI 给出这个盟约的完整方案，接受后替换当前的效果。'
      : '结果先列在下方，勾选的效果才会放上画布。'}AI 可以新建召唤物，并附上平衡说明。</p>
    ${hasElite
      ? html`<div class="bk-fromtext-two">
          <label>普通<textarea rows="4" value=${normal} onInput=${(e) => setNormal(e.currentTarget.value)}></textarea></label>
          <label>精锐<textarea rows="4" value=${elite} onInput=${(e) => setElite(e.currentTarget.value)}></textarea></label>
        </div>`
      : html`<textarea rows=${Math.min(14, Math.max(4, normal.split('\n').length + 1))} maxlength="4000" aria-label="说明文字" value=${normal} onInput=${(e) => setNormal(e.currentTarget.value)} onBlur=${() => onText?.(normal)} placeholder=${aiInput?.thresholds?.length && ['bond', 'addon'].includes(attach) ? `每行一条，例如：\n${aiInput.thresholds[0]}人：战斗开始时所有成员攻击力+20%` : '把说明粘贴到这里，每行一条'}></textarea>`}
    ${plan
      ? html`<${AiPlan} ...${plan} text=${normal} settings=${settings} setSettings=${setSettings}>${readButton}</${AiPlan}>`
      : html`<div class="actions">
          ${readButton}
          <button onClick=${askAiAll} disabled=${!normal.trim() || !!busy || !ready} title=${ready ? `整段交给 ${settings.model} 翻译` : '请先在“AI 设置”中填写接口'}>直接让 AI 翻译</button>
          <button onClick=${() => makePkg(true)} disabled=${!normal.trim() || !!busy} title="不需要 key：整段复制到任意聊天 AI（包括网页版），再把回答粘贴回来">复制任务包</button>
          ${!found && settingsButton}
        </div>
        ${!found && settingsForm}`}
    ${error && html`<div class="error-box small">${error}</div>`}
    ${found && html`
      <div class="bk-found">
        ${!found.whole && html`<p class="small">${found.rows.length ? `读出 ${found.rows.length} 条效果${found.rows.some((r) => r.from === 'ai') ? '（标有“AI”的是 AI 翻译的，放上画布前请检查）' : ''}：` : '没有识别出任何效果。'}</p>`}
        <ul class="bk-found-list">${found.rows.map((r, i) => html`<li>
          <label class="choice">
            <input type="checkbox" checked=${r.on} onChange=${() => toggle(i)} disabled=${r.problems.length > 0} />
            ${r.from === 'ai' && html`<span class="chip">AI</span>`}
            <span>${ruleText(r.rule, names)}</span>
          </label>
          ${r.problems.map((p) => html`<div class="bk-problem small">${p}</div>`)}
          ${r.warnings.map((p) => html`<div class="bk-warning small">${p}</div>`)}
        </li>`)}</ul>
        ${found.notes.map((n) => html`<p class="bk-warning small">${n}</p>`)}
        ${found.summons?.length > 0 && html`<div class="small"><p>AI 新建的召唤物（放上用到它的效果时一并建好，之后在召唤物页面选择外观）：</p><ul>${found.summons.map((s) => html`<li>${summonLine(s)}</li>`)}</ul></div>`}
        ${found.balance?.length > 0 && html`<div class="small"><p>平衡说明（AI）：</p><ul>${found.balance.map((x) => html`<li>${x}</li>`)}</ul></div>`}
        ${found.unsupported.length > 0 && html`<div class="small"><p>AI 认为以下效果无法实现（编辑器没有对应的积木）：</p><ul>${found.unsupported.map((l) => html`<li class="muted">${l}</li>`)}</ul></div>`}
        ${found.rest.length > 0 && html`<div class="bk-rest">
          <p class="small">${found.whole ? `整段交给 AI 的 ${found.rest.length} 行：` : `还有 ${found.rest.length} 行未识别：`}</p>
          <ul class="small">${found.rest.map((l) => html`<li class="muted">${l}</li>`)}</ul>
          <div class="actions">
            <button class=${ready ? 'primary' : ''} onClick=${askAi} disabled=${!!busy || !ready} title=${ready ? `用 ${settings.model} 翻译` : '请先在“AI 设置”中填写接口'}>
              ${busy === 'run' ? `正在问 AI…${elapsed} 秒` : `让 AI 试这 ${found.rest.length} 行`}
            </button>
            <button onClick=${() => makePkg()} disabled=${!!busy} title="不需要 key：复制到任意聊天 AI，再把回答粘贴回来">${busy === 'task' ? '正在生成…' : '复制给 AI 的话'}</button>
            ${!plan && settingsButton}
          </div>
          ${busy === 'run' && html`<p class="muted small" role="status">已把 ${found.rest.length} 行和积木的说明发送给 ${settings.model}，${waitText}。</p>`}
          ${!plan && settingsForm}
          ${pkg && html`<div class="ai-paste">
            <p class="small">${copied ? '已复制。' : '复制下面的内容。'}粘贴到任意聊天 AI，再把完整回答粘贴到下面：</p>
            <details class="small"><summary>查看要复制的内容（${pkg.length} 字）</summary><textarea class="ai-package mono" readonly rows="6">${pkg}</textarea></details>
            <textarea rows="5" placeholder="把 AI 的回答粘贴到这里" value=${reply} onInput=${(e) => setReply(e.currentTarget.value)}></textarea>
            <div class="actions"><button class="primary" onClick=${checkPasted} disabled=${!!busy || !reply.trim()}>${busy === 'check' ? '正在检查…' : '读 AI 的回答'}</button></div>
          </div>`}
        </div>`}
        ${bad && html`<div class="error-box small">
          <strong>AI 的回答无法使用：</strong>${bad.text}
          ${bad.reply && html`<details><summary>AI 的原话</summary><pre class="log">${bad.reply}</pre></details>`}
        </div>`}
        ${talk && html`<${Discuss} key=${talk.thread.length} log=${talk.discussion} prefill=${fixRequest([...new Set(aiProblems)], '结果')} ready=${!!ready} model=${settings?.model} what="结果"
          ask=${async (feedback) => followed(await api.aiBlocksRun(talkInput(feedback)))}
          copy=${async (feedback, full) => (await api.aiBlocksTask(talkInput(feedback, { full }))).package}
          paste=${async (feedback, text) => followed(await api.aiBlocksReply(talkInput(feedback), text))} />`}
        <div class="actions">
          <button class="primary" onClick=${add} disabled=${!picked.length || !!busy}>${picked.length ? `把勾上的 ${picked.length} 条放上画布` : '没有勾上的效果'}</button>
          ${seed?.adopt && picked.length > 0 && html`<span class="muted small">${seed.adopt}</span>`}
        </div>
      </div>`}
  </div>`;
}
