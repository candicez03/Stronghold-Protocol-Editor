// 各页面共用的小部件：检查结果列表、跳到页面中的某一部分。
import { h } from 'preact';
import { useEffect } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

/** 一个视图中的问题和提示（problems / warnings）；给出 section 时只取这一部分的。 */
export const issuesOf = (view, section = null) => [
  ...view.problems.map((p) => ({ ...p, level: 'problem' })),
  ...view.warnings.map((p) => ({ ...p, level: 'warning' })),
].filter((p) => section === null || p.section === section);

/** @param {{ list: { level: string, message: string }[] }} p */
export function Issues({ list }) {
  if (!list.length) return null;
  return html`<ul class="inline-issues">
    ${list.map((p) => html`<li class=${p.level}><span class="tag">${p.level === 'warning' ? '提示' : '问题'}</span> ${p.message}</li>`)}
  </ul>`;
}

/** 滚动到一个元素并短暂高亮。 */
export function reveal(el, block = 'start') {
  el.scrollIntoView({ block, behavior: 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
}

/**
 * 内容读取后跳到指定的部分（data-section）或数值（data-field）。
 * @param {boolean} ready 内容是否已经显示 @param {string | null | undefined} key
 */
export function useFocus(ready, key) {
  useEffect(() => {
    if (!ready || !key) return;
    const id = CSS.escape(key);
    const field = document.querySelector(`[data-field="${id}"]`);
    const el = field ?? document.querySelector(`[data-section="${id}"]`);
    if (!el) return;
    reveal(el, field ? 'center' : 'start');
    field?.querySelector('input')?.focus();
  }, [ready, key]);
}
