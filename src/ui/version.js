// 切换游戏版本：把工程切换到另一版本，或拷贝一份用于另一版本。先查看预览（切换后会出现哪些问题、哪些官方数值不同），再做决定。
// 用于工程设置（正在编辑的工程）和工程列表（原版中没有该工程的版本、工程无法打开时，只能在此切换）。
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';

const html = htm.bind(h);

/**
 * @param {{ versions: { id: string, label: string }[], project: { id: string, name: string, gameVersion: string },
 *   fromList?: boolean, onDone: (state: any) => void }} p
 */
export function VersionSwitch({ versions, project, fromList = false, onDone }) {
  const known = versions.some((v) => v.id === project.gameVersion);
  const firstOther = versions.find((v) => v.id !== project.gameVersion)?.id ?? project.gameVersion;
  const [to, setTo] = useState(firstOther);
  const [name, setName] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const same = to === project.gameVersion;
  const label = versions.find((v) => v.id === to)?.label ?? to;
  const id = fromList ? project.id : null;

  useEffect(() => {
    let live = true;
    setPreview(null);
    setError(null);
    if (same) return;
    api.versionPreview(to, id).then((p) => live && setPreview(p), (e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [to, project.gameVersion]);

  const go = async (copy) => {
    setBusy(true);
    setError(null);
    try {
      onDone(await api.switchVersion(to, { copy, id, name: copy ? name.trim() : '' }));
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return html`<div class="version-switch">
    ${!known && html`<p class="warn-box small">这份原版中没有这个工程使用的游戏版本（${project.gameVersion}），因此无法打开。换到这份原版中存在的一期即可继续编辑。</p>`}
    <label class="field">
      <span>换到</span>
      <select value=${to} onChange=${(e) => setTo(e.currentTarget.value)} aria-label="换到哪个游戏版本">
        ${versions.map((v) => html`<option value=${v.id}>${v.label}${v.id === project.gameVersion ? '（现在用的）' : ''}</option>`)}
      </select>
    </label>
    ${same
      ? html`<p class="muted small">这是当前使用的版本。如需原样复制，请使用下面的“拷贝一份”。</p>`
      : preview
        ? html`<${Preview} p=${preview} />`
        : !error && html`<p class="muted small">正在检查换版本的影响…</p>`}
    <p class="muted small">
      换版本不会删除工程中的任何内容。新版本用不上的改动会保留，导出检查会列出它们，换回原版本后恢复原样。
      拷贝会新建一个工程，插件 id 也不同。两份工程互不影响，可以同时导出到游戏中。
    </p>
    <div class="actions wrap">
      <button class="primary" disabled=${busy || same} onClick=${() => go(false)}>把这个工程换到${label}</button>
    </div>
    <div class="copy-row">
      <label class="field"><span>拷贝的名字</span><input value=${name} onInput=${(e) => setName(e.currentTarget.value)} placeholder=${`${project.name}（${same ? '拷贝' : label}）`} /></label>
      <button disabled=${busy} onClick=${() => go(true)}>拷贝一份，拷贝用${label}</button>
    </div>
    ${error && html`<div class="error">${error}</div>`}
  </div>`;
}

function Preview({ p }) {
  const clean = !p.problems.length && !p.warnings.length && !p.officialDiffs.length;
  return html`<div class="version-preview small">
    ${clean && html`<p class="ok-box">${p.changes} 处改动在${p.to.label}都用得上，没有新的问题。</p>`}
    ${p.problems.length > 0 &&
    html`<div class="warn-box">
      <strong>换过去以后要处理 ${p.problems.length} 个问题</strong>（处理完才能导出。也可以先换过去再处理，或者换回来）：
      <ul>${p.problems.map((x) => html`<li>${x.message}</li>`)}</ul>
    </div>`}
    ${p.officialDiffs.length > 0 &&
    html`<div>
      <strong>${p.officialDiffs.length} 处改过的数值，两期的官方值不一样</strong>：改过的值原样保留，不随官方值变化。
      <ul>${p.officialDiffs.map((x) => html`<li>${x.kindLabel}“${x.name}”${x.label}：官方 ${p.from.label} ${x.from}，${p.to.label} ${x.to}；改为 ${x.value}</li>`)}</ul>
    </div>`}
    ${p.warnings.length > 0 &&
    html`<div>
      <strong>${p.warnings.length} 条新提醒</strong>（不影响导出）：
      <ul>${p.warnings.map((x) => html`<li>${x.message}</li>`)}</ul>
    </div>`}
    ${p.fixed.length > 0 &&
    html`<div>
      <strong>换版本后消失的问题（${p.fixed.length}）</strong>：
      <ul>${p.fixed.map((x) => html`<li>${x.message}</li>`)}</ul>
    </div>`}
  </div>`;
}
