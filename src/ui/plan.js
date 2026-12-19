// 待办：步骤条（逐项往下做）和待办清单（侧边面板）。待办由新建向导的清单生成，见 checklist.js。
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';

const html = htm.bind(h);

/** 能进入的待办：对应的内容没有被删除。 */
export const liveSteps = (todos) => (todos ?? []).filter((t) => !t.gone);

/**
 * 步骤条：当前步骤、上一步和下一步。一项做完后直接进入下一项，不需要回到待办清单。
 * @param {{ todos: any[], current: string, onGo: (todo: any) => void, onAll: () => void, onClose: () => void }} p
 */
export function StepBar({ todos, current, onGo, onAll, onClose }) {
  const steps = liveSteps(todos);
  const i = steps.findIndex((t) => t.id === current);
  if (i < 0) return null;
  const t = steps[i];
  return html`<nav class="return-bar step-bar" aria-label="当前步骤">
    <div class="step-text">
      <button class="link" title="回到这一步的页面" onClick=${() => onGo(t)}><strong>${t.finished ? '✓ ' : ''}第 ${i + 1} / ${steps.length} 步：${t.title}</strong></button>
      <span class="small muted">${t.detail}</span>
    </div>
    <button onClick=${() => onGo(steps[i - 1])} disabled=${i === 0}>上一步</button>
    ${i + 1 < steps.length
      ? html`<button class="primary" onClick=${() => onGo(steps[i + 1])} title=${steps[i + 1].title}>下一步</button>`
      : html`<button class="primary" onClick=${onClose}>完成</button>`}
    <button class="ghost" onClick=${onAll}>全部步骤</button>
    <button class="ghost" onClick=${onClose} aria-label="关闭步骤条">✕</button>
  </nav>`;
}

/**
 * 待办清单（侧边面板）。
 * @param {{ Panel: any, todos: any[], onClose: () => void, onGo: (todo: any) => void, onState: (s: any) => void, onPlanMore: () => void }} p
 */
export function PlanPanel({ Panel, todos, onClose, onGo, onState, onPlanMore }) {
  const [error, setError] = useState(null);
  const act = async (fn) => {
    try {
      onState((await fn()).state);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };
  const open = todos.filter((t) => !t.finished && !t.gone);
  return html`<${Panel} title="待办" onClose=${onClose}>
    ${error && html`<div class="error">${error}</div>`}
    <p class="muted small">${todos.length ? `还剩 ${open.length} 项，共 ${todos.length} 项。编辑器看得出已完成的项目会自动打勾，其余的可以手动勾选。` : '没有待办。'}</p>
    <ul class="plan-todos">
      ${todos.map((t) => html`<li key=${t.id} class=${t.finished ? 'done' : t.gone ? 'gone' : ''}>
        <label class="plan-todo-head">
          <input type="checkbox" checked=${t.finished} disabled=${t.auto} title=${t.auto ? '编辑器检测到已完成' : ''} onChange=${(e) => act(() => api.planCheck(t.id, e.currentTarget.checked))} />
          <strong>${t.title}</strong>
        </label>
        ${t.gone ? html`<p class="small muted">对应的内容已删除。</p>` : html`<button class="small" onClick=${() => onGo(t)}>去做</button>`}
      </li>`)}
    </ul>
    <div class="actions">
      <button class="small" onClick=${onPlanMore}>再加一件事…</button>
      ${todos.length > 0 && html`<button class="ghost small" onClick=${() => confirm('清空待办清单？已经建好的盟约、召唤物等不受影响。') && act(() => api.planClear())}>清空待办</button>`}
    </div>
  </${Panel}>`;
}
