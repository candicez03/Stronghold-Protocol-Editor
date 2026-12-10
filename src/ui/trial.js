// “自动试一下”面板：一步一步显示进度，试完把每样改动的效果用白话列出来。
import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';

const html = htm.bind(h);

const ICON = { wait: '○', run: '◐', ok: '✓', fail: '✗', skip: '–' };
const SIDE = { battle: '战斗', prep: '备战' };

/** 试完的一句话总结。 */
function summary(info) {
  const parts = info.results.flatMap((r) => r.parts);
  const shown = parts.filter((p) => p.lines.some((l) => l.level === 'ok')).length;
  const same = parts.filter((p) => p.lines.some((l) => l.level === 'same')).length;
  const bits = [`试完了，用了 ${info.elapsed} 秒。`];
  if (shown) bits.push(`${shown} 处看到了效果`);
  if (same) bits.push(`${same} 处没有看出区别（下面标有“⚠”）。可能需要特定时机才会触发，也可能是效果写错了`);
  return bits.join(bits.length > 2 ? '，' : '');
}

export function TrialPanel({ Panel, onClose, onExport }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const timer = useRef(null);
  const poll = async () => {
    try {
      const next = await api.trial();
      setInfo(next);
      if (next.status === 'running') timer.current = setTimeout(poll, 700);
    } catch (err) {
      setError(err.message);
    }
  };
  useEffect(() => {
    poll();
    return () => clearTimeout(timer.current);
  }, []);
  const start = async () => {
    setError(null);
    clearTimeout(timer.current);
    try {
      setInfo(await api.startTrial());
      timer.current = setTimeout(poll, 400);
    } catch (err) {
      setError(err.message);
    }
  };
  const stop = async () => setInfo(await api.stopTrial());

  const running = info?.status === 'running';
  return html`<${Panel} title="自动试一下" onClose=${onClose} wide=${true}>
    <div class="trial" aria-live="polite">
      <p class="muted small">
        用原版的引擎对工程中改过的内容各模拟几场：新盟约和改过效果的官方盟约，逐档与未激活时对比；加了效果的策略，对比选与不选；用积木写的干员特质，观察干员上场时的变化。
        每场模拟 40 秒，通常十几秒到一分钟完成。试用期间会在原版的 plugins 中临时放一份试用插件，结束后删除，不影响已导出的插件。
      </p>
      ${error && html`<div class="error-box small">${error}</div>`}
      ${(!info || info.status === 'idle') && html`<div class="actions"><button class="primary" onClick=${start}>开始试</button></div>`}
      ${info && info.status !== 'idle' && html`
        <ol class="trial-steps">
          ${info.steps.map((s) => html`<li class=${`trial-step is-${s.state}`}>
            <span class="trial-icon" aria-hidden="true">${ICON[s.state]}</span>
            <span>${s.label}</span>
            ${s.note && html`<span class="muted small">${s.note}</span>`}
          </li>`)}
        </ol>
        ${running && html`<p class="small" role="status">${info.current ? `正在打：${info.current}` : '正在准备…'}<span class="muted">（已经 ${info.elapsed} 秒）</span></p>`}
        <div class="actions">
          ${running
            ? html`<button class="ghost" onClick=${stop}>停下</button>`
            : html`<button class="primary" onClick=${start}>再试一次</button>`}
        </div>
        ${info.status === 'stopped' && html`<p class="muted small">已停止，试用插件已删除。</p>`}
        ${info.status === 'failed' && html`<div class="error-box small">
          <strong>没试成：</strong>${info.error}
          ${/导出/.test(info.error ?? '') && html` <button class="link" onClick=${onExport}>打开“导出到游戏”看问题</button>`}
        </div>`}
        ${info.status === 'done' && info.empty && html`<p class="small">${info.empty}</p>`}
        ${info.status === 'done' && !info.empty && html`<p class="small"><strong>${summary(info)}</strong></p>`}
        ${(info.results ?? []).map((r) => html`<section class="trial-result">
          <h4>${r.title}</h4>
          ${r.parts.map((p) => html`<div class="trial-part">
            <div class="small"><span class="chip">${SIDE[p.side]}</span> ${p.label}</div>
            <ul>${p.lines.map((l) => html`<li class=${`trial-line is-${l.level}`}><span aria-hidden="true">${l.level === 'ok' ? '✓' : l.level === 'same' ? '⚠' : '·'}</span> ${l.text}</li>`)}</ul>
          </div>`)}
        </section>`)}
        ${info.skipped?.length > 0 && html`<details class="small" open=${info.status === 'done' && !info.results?.length}>
          <summary>没试的（${info.skipped.length}）</summary>
          <ul>${info.skipped.map((s) => html`<li class="muted">${s}</li>`)}</ul>
        </details>`}
        ${info.status === 'done' && !info.empty && html`<p class="muted small">自动试用只检查战斗开始后 40 秒、回合开始和休整期结束时。其他时机（被击倒、购买、刷新、升级等）和真人对局的手感，请导出后在测试房间中确认。</p>`}
      `}
    </div>
  </${Panel}>`;
}
