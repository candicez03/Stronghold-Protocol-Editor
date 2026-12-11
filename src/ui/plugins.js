// “插件”面板：列出原版 plugins/ 中的插件，可以在文件夹中显示、打开对应的工程、删除（可撤销），以及恢复或彻底删除最近删除的插件。
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { fmtBytes } from './core/hosting.js';

const html = htm.bind(h);
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

/**
 * @param {{ Panel: any, onClose: () => void, currentPluginId?: string, currentProjectId?: string, onOpenProject: (id: string) => Promise<void> }} p
 */
export function PluginsPanel({ Panel, onClose, currentPluginId, currentProjectId, onOpenProject }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null); // { text, undo?: entry }
  const [busy, setBusy] = useState(null);

  const load = () => api.plugins().then((d) => { setData(d); setError(null); }).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  const run = async (key, fn, after) => {
    setBusy(key);
    setError(null);
    if (key !== 'show') setNotice(null);
    try {
      const out = await fn();
      if (out?.plugins) setData(out);
      after?.(out);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const remove = (p) => {
    const mine = p.id === currentPluginId;
    const ask = mine
      ? `删除“${p.name}”？这是当前工程导出的插件，删除后再点击“导出到游戏”会重新生成。`
      : `删除“${p.name}”（${p.id}）？插件会移到 plugins/_removed/，可以在“最近删除”中恢复。`;
    if (!confirm(ask)) return;
    run(`rm:${p.id}`, () => api.removePlugin(p.id), (out) => {
      const entry = String(out.to ?? '').split('/').pop();
      setNotice({ text: `已删除“${p.name}”。${out.via === 'studio' ? '（游戏正在运行，已通过原版的插件工作室删除）' : ''}`, undo: entry || null });
    });
  };

  const restore = (entry, name) =>
    run(`re:${entry}`, () => api.restorePlugin(entry), (out) =>
      setNotice({ text: `已恢复“${name}”。${out.gameRunning ? '游戏正在运行。如果房间的插件列表中还没有出现，请重启游戏。' : ''}` }),
    );

  const purge = (r) => {
    if (!confirm(`彻底删除“${r.name}”（${r.id}，${fmtTime(r.removedAt)} 删除的那一份）？此操作无法撤销。`)) return;
    run(`pg:${r.entry}`, () => api.purgePlugin(r.entry), () => setNotice({ text: `已彻底删除“${r.name}”。` }));
  };

  const show = (target) => run('show', () => api.showPlugin(target));

  return html`<${Panel} title="插件" onClose=${onClose} wide=${true}>
    <div class="plugins">
      <p class="muted small">原版 <span class="mono">plugins</span> 文件夹中的插件。删除的插件会移到 <span class="mono">plugins/_removed/</span>（与原版插件工作室的做法相同），可以在下面的“最近删除”中恢复。</p>
      <div class="actions"><button class="small" onClick=${() => show()} disabled=${busy === 'show'}>打开 plugins 文件夹</button><button class="small ghost" onClick=${load}>刷新</button></div>
      ${data?.gameRunning && html`<p class="small warn">游戏正在运行，删除操作会交给原版的插件工作室处理。正在被房间使用的插件无法删除。</p>`}
      ${notice &&
      html`<div class="notice-box small">
        ${notice.text}
        ${notice.undo && html` <button class="link" disabled=${!!busy} onClick=${() => { const e = notice.undo; setNotice(null); restore(e, '刚才删除的插件'); }}>撤销</button>`}
        <button class="link" onClick=${() => setNotice(null)}>知道了</button>
      </div>`}
      ${error && html`<div class="error-box small">${error}</div>`}
      ${!data && !error && html`<p class="muted">正在读取…</p>`}
      ${data && data.plugins.length === 0 && html`<p class="muted">plugins 文件夹中还没有插件。</p>`}
      ${data?.plugins.map((p) => html`<${PluginRow} key=${p.id} p=${p} mine=${p.id === currentPluginId} currentProjectId=${currentProjectId} busy=${busy} onShow=${() => show({ id: p.id })} onRemove=${() => remove(p)} onOpenProject=${onOpenProject} />`)}
      ${data?.removed.length > 0 &&
      html`<details class="removed" open=${data.removed.length <= 5}>
        <summary>最近删除（${data.removed.length}）</summary>
        <ul>
          ${data.removed.map(
            (r) => html`<li key=${r.entry}>
              <div><strong>${r.name}</strong> <span class="mono small muted">${r.id}${r.version ? `@${r.version}` : ''}</span></div>
              <div class="small muted">${fmtTime(r.removedAt)} 删除 · ${fmtBytes(r.size)}</div>
              <div class="actions">
                <button class="small" disabled=${!!busy} onClick=${() => restore(r.entry, r.name)}>恢复</button>
                <button class="small ghost" disabled=${!!busy} onClick=${() => show({ entry: r.entry })}>在文件夹中显示</button>
                <button class="small ghost danger" disabled=${!!busy} onClick=${() => purge(r)}>彻底删除</button>
              </div>
            </li>`,
          )}
        </ul>
      </details>`}
      ${data && html`<p class="muted small mono path">${data.dir}</p>`}
    </div>
  </${Panel}>`;
}

function PluginRow({ p, mine, currentProjectId, busy, onShow, onRemove, onOpenProject }) {
  const [opening, setOpening] = useState(false);
  const project = p.editor;
  const canOpen = project?.projectName && project.projectId !== currentProjectId;
  return html`<div class=${`plugin-row${mine ? ' mine' : ''}`}>
    <div class="plugin-head">
      <strong>${p.name}</strong>
      ${p.kind && html`<span class="chip">${p.kind}</span>`}
      ${mine && html`<span class="chip accent">当前工程</span>`}
      ${!mine && project && html`<span class="chip">本编辑器制作</span>`}
      <span class="spacer"></span>
      <span class="small muted">${fmtBytes(p.size)}</span>
    </div>
    <div class="small muted"><span class="mono">${p.id}</span>${p.version ? ` · ${p.version}` : ''}${p.authors.length ? ` · 作者 ${p.authors.join('、')}` : ''}${p.license ? ` · ${p.license}` : ''}</div>
    ${p.versions.length > 0 && html`<div class="small muted">适用：${p.versions.map((v) => v.label).join('、')}${p.app ? `（原版 ${p.app}）` : ''}</div>`}
    ${p.description && html`<div class="small">${p.description}</div>`}
    ${p.problem && html`<div class="small warn">${p.problem}，原版可能不会加载它。</div>`}
    ${project && !project.projectName && html`<div class="small muted">用本编辑器制作，但工程不在这台电脑上。</div>`}
    ${p.modified && html`<div class="small muted">最后修改：${fmtTime(p.modified)}</div>`}
    <div class="actions">
      <button class="small" disabled=${!!busy} onClick=${onShow}>在文件夹中显示</button>
      ${canOpen && html`<button class="small" disabled=${!!busy || opening} onClick=${async () => { setOpening(true); try { await onOpenProject(project.projectId); } finally { setOpening(false); } }}>打开工程“${project.projectName}”</button>`}
      <button class="small ghost danger" disabled=${!!busy} onClick=${onRemove}>${busy === `rm:${p.id}` ? '正在删除…' : '删除'}</button>
    </div>
  </div>`;
}
