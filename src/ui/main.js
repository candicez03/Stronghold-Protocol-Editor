import { h, render } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';

const html = htm.bind(h);

// ---------------------------------------------------------------------------------------------------------------------
// 顶层：没有原版目录 → 设置；没有工程 → 选工程；否则进编辑器

function App() {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const refresh = useCallback(() => api.state().then(setState).catch((e) => setError(e.message)), []);
  useEffect(() => {
    refresh();
  }, []);
  if (error) return html`<div class="center"><div class="card error">${error}</div></div>`;
  if (!state) return html`<div class="center muted">正在连接编辑器…</div>`;
  if (!state.install) return html`<${SetupScreen} state=${state} onDone=${setState} />`;
  if (!state.project) return html`<${ProjectScreen} state=${state} onDone=${setState} />`;
  return html`<${EditorScreen} state=${state} setState=${setState} />`;
}

function SetupScreen({ state, onDone }) {
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(state.installError?.message ?? null);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(await api.setInstall(dir.trim()));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return html`
    <div class="center">
      <form class="card setup" onSubmit=${submit}>
        <h1>卫戍协议编辑器</h1>
        <p>编辑器需要读取你电脑上的「卫戍协议」原版（0.4.x）。请填写原版所在的文件夹，就是里面有 <code>package.json</code>、<code>server</code>、<code>data</code> 的那一层。</p>
        <label class="field">
          <span>原版文件夹</span>
          <span class="input-row">
            <input value=${dir} onInput=${(e) => setDir(e.currentTarget.value)} placeholder="/Users/你/Stronghold-Protocol" autofocus />
            ${window.spEditor?.pickFolder &&
            html`<button type="button" onClick=${async () => { const picked = await window.spEditor.pickFolder(); if (picked) setDir(picked); }}>选择…</button>`}
          </span>
        </label>
        ${error && html`<div class="error">${error}</div>`}
        <div class="actions"><button class="primary" disabled=${busy || !dir.trim()}>${busy ? '正在检查…' : '使用这个文件夹'}</button></div>
        <p class="muted small">编辑器只读取原版的数据，导出插件时写入原版的 <code>plugins/</code> 文件夹，不会改动原版的其他文件。</p>
      </form>
    </div>`;
}

function ProjectScreen({ state, onDone }) {
  const [name, setName] = useState('');
  const [version, setVersion] = useState(state.install.defaultVersion);
  const [error, setError] = useState(null);
  const create = async (e) => {
    e.preventDefault();
    try {
      onDone(await api.createProject(name.trim() || '我的插件', version));
    } catch (err) {
      setError(err.message);
    }
  };
  const open = async (id) => {
    try {
      onDone(await api.openProject(id));
    } catch (err) {
      setError(err.message);
    }
  };
  const versionLabel = (id) => state.install.versions.find((v) => v.id === id)?.label ?? id;
  return html`
    <div class="center">
      <div class="card projects">
        <h1>选择工程</h1>
        <p class="muted small">原版：${state.install.root}（${state.install.appVersion}）</p>
        <form class="new-project" onSubmit=${create}>
          <h2>新建</h2>
          <label class="field"><span>插件名字</span><input value=${name} onInput=${(e) => setName(e.currentTarget.value)} placeholder="我的插件" /></label>
          <label class="field">
            <span>基于哪个游戏版本</span>
            <select value=${version} onChange=${(e) => setVersion(e.currentTarget.value)}>
              ${state.install.versions.map((v) => html`<option value=${v.id}>${v.label}</option>`)}
            </select>
          </label>
          <div class="actions"><button class="primary">新建工程</button></div>
        </form>
        ${state.projects.length > 0 &&
        html`<h2>打开</h2>
          <ul class="project-list">
            ${state.projects.map(
              (p) => html`<li>
                <button class="row" onClick=${() => open(p.id)}>
                  <span class="name">${p.name}</span>
                  <span class="muted small">${versionLabel(p.gameVersion)} · ${p.changes} 处改动 · ${new Date(p.updatedAt).toLocaleString()}</span>
                </button>
              </li>`,
            )}
          </ul>`}
        ${error && html`<div class="error">${error}</div>`}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// 编辑器

function EditorScreen({ state, setState }) {
  const [kind, setKind] = useState('bond');
  const [selected, setSelected] = useState(null); // { kind, id }
  const [focusKey, setFocusKey] = useState(null);
  const [panel, setPanel] = useState(null); // 'changes' | 'export' | 'settings'
  const [exportResult, setExportResult] = useState(null);
  const [returnTo, setReturnTo] = useState(null); // { panel, label }
  const [listVersion, setListVersion] = useState(0);

  const go = useCallback((target, from) => {
    setKind(target.kind);
    setSelected({ kind: target.kind, id: target.id });
    setFocusKey(target.focusKey ?? null);
    if (from) {
      setReturnTo(from);
      setPanel(null);
    }
  }, []);

  const onChanged = (next) => {
    setState(next);
    setListVersion((v) => v + 1);
  };

  return html`
    <div class="editor">
      <header class="topbar">
        <div class="title">
          <strong>${state.project.name}</strong>
          <span class="muted small">${state.project.gameVersionLabel} · 插件 ${state.project.pluginId}@${state.project.pluginVersion}</span>
        </div>
        <div class="spacer"></div>
        <button onClick=${() => setPanel(panel === 'changes' ? null : 'changes')} class=${panel === 'changes' ? 'active' : ''}>
          改动清单 <span class="badge">${state.project.changes}</span>
        </button>
        <button class="primary" onClick=${() => setPanel('export')}>导出到游戏</button>
        <${GameControl} onShowLog=${() => setPanel('game')} />
        <button onClick=${() => setPanel(panel === 'settings' ? null : 'settings')}>工程设置</button>
        <button class="ghost" onClick=${async () => setState(await api.closeProject())}>切换工程</button>
      </header>
      <div class="body">
        <${Sidebar} kinds=${state.kinds} kind=${kind} setKind=${(k) => setKind(k)} selected=${selected} onSelect=${(id) => go({ kind, id })} version=${listVersion} />
        <main class="detail">
          ${returnTo &&
          html`<div class="return-bar">
            <span>正在处理：${returnTo.label}</span>
            <button onClick=${() => { setPanel(returnTo.panel); setReturnTo(null); }}>返回${returnTo.panel === 'export' ? '检查结果' : '改动清单'}</button>
            <button class="ghost" onClick=${() => setReturnTo(null)}>关闭</button>
          </div>`}
          ${selected
            ? html`<${RecordView} key=${`${selected.kind}/${selected.id}`} target=${selected} focusKey=${focusKey} onChanged=${onChanged} />`
            : html`<${Welcome} />`}
        </main>
        ${panel === 'changes' && html`<${ChangesPanel} onClose=${() => setPanel(null)} onJump=${(t, label) => go(t, { panel: 'changes', label })} onChanged=${onChanged} version=${state.project.changes} />`}
        ${panel === 'export' &&
        html`<${ExportPanel} result=${exportResult} setResult=${setExportResult} onClose=${() => setPanel(null)} onJump=${(t, label) => go(t, { panel: 'export', label })} />`}
        ${panel === 'game' && html`<${GamePanel} onClose=${() => setPanel(null)} />`}
        ${panel === 'settings' && html`<${SettingsPanel} project=${state.project} onClose=${() => setPanel(null)} onSaved=${setState} />`}
      </div>
    </div>`;
}

function Welcome() {
  return html`<div class="welcome">
    <h2>从左边选一项开始</h2>
    <p>每个数值旁边都有官方值。改过的数值会标出来，可以单独恢复原版。</p>
    <p>改完点「导出到游戏」：编辑器会生成插件，放进原版的 <code>plugins/</code>，并用原版自己的检查器检查。</p>
  </div>`;
}

function Sidebar({ kinds, kind, setKind, selected, onSelect, version }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState([]);
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      api
        .list(kind, q)
        .then((r) => alive && (setRows(r.rows), setError(null)))
        .catch((e) => alive && setError(e.message));
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [kind, q, version]);
  return html`
    <nav class="sidebar">
      <div class="kinds">
        ${kinds.map((k) => html`<button class=${k.kind === kind ? 'active' : ''} onClick=${() => setKind(k.kind)}>${k.label}</button>`)}
      </div>
      <input class="search" type="search" placeholder="搜索名字、描述…" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
      ${error && html`<div class="error small">${error}</div>`}
      <ul class="list">
        ${rows.map(
          (r) => html`<li>
            <button class=${`row ${selected?.kind === kind && selected?.id === r.id ? 'selected' : ''}`} onClick=${() => onSelect(r.id)}>
              <span class="name">${r.name}${r.changes > 0 && html`<span class="dot" title=${`${r.changes} 处改动`}></span>`}</span>
              <span class="sub">${r.sub}</span>
            </button>
          </li>`,
        )}
        ${rows.length === 0 && !error && html`<li class="muted small pad">没有匹配的内容</li>`}
      </ul>
    </nav>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// 一条记录

function RecordView({ target, focusKey, onChanged }) {
  const [record, setRecord] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.record(target.kind, target.id).then(setRecord).catch((e) => setError(e.message));
  }, [target.kind, target.id]);
  useEffect(() => {
    if (!record || !focusKey) return;
    const el = document.querySelector(`[data-field="${CSS.escape(focusKey)}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('flash');
      el.querySelector('input')?.focus();
      setTimeout(() => el.classList.remove('flash'), 1600);
    }
  }, [record, focusKey]);

  const apply = async (change) => {
    const out = await api.change({ file: record.file, id: record.id, ...change });
    setRecord(out.record);
    onChanged(out.state);
  };

  if (error) return html`<div class="error">${error}</div>`;
  if (!record) return html`<div class="muted pad">正在读取…</div>`;
  const groups = groupFields(record.fields);
  return html`
    <article class="record">
      <header>
        <h2>${record.name}</h2>
        <div class="muted">${record.sub}</div>
        <div class="muted small mono">${record.file} / ${record.id}</div>
      </header>
      ${record.bond && html`<${BondSummary} bond=${record.bond} />`}
      ${record.descriptions.map((d) => html`<section class="desc"><h3>${d.title}</h3><p>${d.text}</p></section>`)}
      ${record.texts.length > 0 &&
      html`<section class="texts">
        <h3>描述文字的修改</h3>
        <ul>
          ${record.texts.map(
            (t) => html`<li>
              「${t.from}」→「${t.to}」
              <button class="ghost small" onClick=${() => apply({ removeKey: t.key })}>恢复</button>
            </li>`,
          )}
        </ul>
      </section>`}
      ${groups.length === 0 && html`<p class="muted">这一项没有可以修改的数值。</p>`}
      ${groups.map(
        (g) => html`<section class="fields">
          <h3>${g.title}</h3>
          <div class="field-table">
            <div class="field-row head muted small"><div>数值</div><div class="official">官方值</div><div>当前值</div><div></div></div>
            ${g.fields.map((f) => html`<${FieldRow} key=${f.key} field=${f} apply=${apply} />`)}
          </div>
        </section>`,
      )}
    </article>`;
}

function groupFields(fields) {
  const groups = new Map();
  for (const f of fields) {
    const title = f.where || (f.family === 'stats' ? '属性' : f.family === 'top' ? '基本' : '效果数值');
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(f);
  }
  return [...groups].map(([title, list]) => ({ title, fields: list }));
}

function BondSummary({ bond }) {
  return html`<section class="bond">
    <div class="chips">
      <span class="chip">${bond.isCore ? '核心盟约' : '附加盟约'}</span>
      <span class="chip">档位 ${bond.thresholds.join(' / ')} 人</span>
    </div>
    ${bond.template &&
    html`<div class="template">
      <h3>效果（0 层时）</h3>
      <p>${bond.template.map((part) => (part.keys ? html`<mark title=${part.keys.join('、')}>${part.text}</mark>` : part.text))}</p>
    </div>`}
    <div class="members">
      <h3>成员（${bond.members.length}）</h3>
      <p>${bond.members.map((m) => m.name).join('、') || '无'}</p>
    </div>
  </section>`;
}

function FieldRow({ field, apply }) {
  const [text, setText] = useState(String(field.value));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(null); // { from, to }
  const input = useRef(null);
  useEffect(() => setText(String(field.value)), [field.value]);

  const commit = async () => {
    const trimmed = text.trim();
    if (trimmed === String(field.value)) return setError(null);
    const value = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(value)) return setError('请输入数字');
    if (field.range && (value > field.range.max || value < field.range.min)) {
      return setError(`超出允许范围 ${field.range.min} ~ ${field.range.max}（原版最大 ${field.range.officialMax}）`);
    }
    if (field.range?.positiveMin && value > 0 && value < field.range.positiveMin) {
      return setError(`不能小于 ${field.range.positiveMin}`);
    }
    setBusy(true);
    try {
      await apply({ path: field.path, value });
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    setBusy(true);
    try {
      await apply({ path: field.path, value: field.official });
    } finally {
      setBusy(false);
    }
  };

  return html`
    <div class=${`field-row ${field.changed ? 'changed' : ''}`} data-field=${field.key}>
      <div class="label">
        <div>${field.label}</div>
        <div class="muted small mono" title=${field.path.join('.')}>${field.bbKey}${field.mirrors > 0 ? html` · <span title="这个数值在记录里还有副本，会一起修改">共 ${field.mirrors + 1} 处</span>` : ''}</div>
      </div>
      <div class="official muted" title="官方值">${field.official}</div>
      <div class="value">
        <input
          ref=${input}
          class=${error ? 'invalid' : ''}
          value=${text}
          disabled=${busy}
          inputmode="decimal"
          onInput=${(e) => setText(e.currentTarget.value)}
          onBlur=${commit}
          onKeyDown=${(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') { setText(String(field.value)); setError(null); }
          }}
        />
        <span class="muted small">${field.friendly !== String(field.value) ? field.friendly.replace(String(field.value), '') : ''}</span>
      </div>
      <div class="ops">${field.changed && html`<button class="ghost small" onClick=${reset} title="恢复官方值">恢复</button>`}</div>
      ${error && html`<div class="row-note error small">${error}</div>`}
      ${field.mentions.length > 0 &&
      html`<div class="row-note warn small">
        描述里还写着「${field.mentions.join('」「')}」，改数值不会自动改描述。
        ${!syncing && html`<button class="small" onClick=${() => setSyncing({ from: field.mentions[0], to: suggestText(field.mentions[0], field.official, field.value) })}>同步描述</button>`}
        ${syncing &&
        html`<span class="sync">
          「${syncing.from}」改成
          <input class="short" value=${syncing.to} onInput=${(e) => setSyncing({ ...syncing, to: e.currentTarget.value })} />
          <button class="small primary" onClick=${async () => { await apply({ replace: syncing }); setSyncing(null); }}>替换</button>
          <button class="small ghost" onClick=${() => setSyncing(null)}>取消</button>
        </span>`}
      </div>`}
    </div>`;
}

/** 描述里旧数值的写法 → 新数值的同样写法（20% → 25%，+20% → +25%，40 → 50）。 */
function suggestText(form, _official, value) {
  if (form.endsWith('%')) return `${form.startsWith('+') ? '+' : ''}${Number((value * 100).toPrecision(10))}%`;
  return String(value);
}

// ---------------------------------------------------------------------------------------------------------------------
// 侧边面板

function Panel({ title, onClose, children }) {
  return html`<aside class="panel">
    <header><h2>${title}</h2><button class="ghost" onClick=${onClose} title="关闭">✕</button></header>
    <div class="panel-body">${children}</div>
  </aside>`;
}

function ChangesPanel({ onClose, onJump, onChanged, version }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const load = () => api.changes().then((r) => setRows(r.rows)).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, [version]);
  const revert = async (row) => {
    const file = { bond: 'bonds', band: 'bands', enemy: 'enemies', item: 'items', garrison: 'garrisons', token: 'tokens' }[row.kind];
    const out = await api.change({ file, id: row.id, removeKey: row.key });
    onChanged(out.state);
    load();
  };
  return html`<${Panel} title="改动清单" onClose=${onClose}>
    ${error && html`<div class="error">${error}</div>`}
    ${rows && rows.length === 0 && html`<p class="muted">还没有改动。这个插件现在和官方完全一样。</p>`}
    ${rows &&
    html`<ul class="changes">
      ${rows.map(
        (r) => html`<li class=${r.missing ? 'missing' : ''}>
          <button class="link" onClick=${() => onJump({ kind: r.kind, id: r.id, focusKey: fieldKeyOf(r.key) }, `${r.name} · ${r.label}`)}>
            <span class="muted small">${r.kindLabel}</span> ${r.name}
          </button>
          <div>${r.label}：<span class="muted">${r.official}</span> → <strong>${r.value}</strong></div>
          <button class="ghost small" onClick=${() => revert(r)}>恢复官方</button>
        </li>`,
      )}
    </ul>`}
  </${Panel}>`;
}

function fieldKeyOf(changeKey) {
  const parts = changeKey.split('|');
  return parts[2] && parts[2] !== 'text' ? parts.slice(2).join('|') : null;
}

function ExportPanel({ result, setResult, onClose, onJump }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.exportPlugin());
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!result) run();
  }, []);
  const issues = result ? [...result.problems, ...result.warnings] : [];
  return html`<${Panel} title="导出到游戏" onClose=${onClose}>
    ${busy && html`<p class="muted">正在生成插件并用原版检查器检查…</p>`}
    ${error && html`<div class="error">${error}</div>`}
    ${result && !busy &&
    html`<div>
      ${result.ok
        ? html`<div class="ok-box">
            <strong>导出成功，原版检查通过。</strong>
            <p class="small">插件在原版的 <code>plugins/${result.pluginId}</code>。点顶上的「启动游戏」或「打开游戏」，建好房间后在房间的「插件」面板里打开它（原版会自动发现新插件，不用重启）。</p>
          </div>`
        : html`<div class="error-box"><strong>${result.written ? '插件已写入，但原版检查没有通过' : '没有导出'}</strong><p class="small">按下面的问题逐条修改，改完再导出一次。</p></div>`}
      ${issues.length > 0 &&
      html`<ol class="issues">
        ${issues.map((p, i) => {
          const target = targetOf(p.where);
          return html`<li class=${p.level}>
            <div><span class="tag">${p.level === 'warning' ? '提示' : '问题'}</span> ${p.message}</div>
            ${p.fix && html`<div class="muted small">改法：${p.fix}</div>`}
            ${target && html`<button class="small" onClick=${() => onJump(target, `问题 ${i + 1}/${issues.length}`)}>去修改</button>`}
          </li>`;
        })}
      </ol>`}
      <div class="actions"><button onClick=${run} disabled=${busy}>重新导出并检查</button></div>
    </div>`}
  </${Panel}>`;
}

const FILE_KIND = { bonds: 'bond', bands: 'band', enemies: 'enemy', items: 'item', garrisons: 'garrison', tokens: 'token' };

/** 检查结果里的位置（bonds.yanShip.buffs[0].bb.atk_base）→ 可以跳转的记录。 */
function targetOf(where) {
  const m = /^([a-z]+)\.([A-Za-z0-9_@-]+)(?:\.(.*))?$/.exec(String(where || ''));
  if (!m || !FILE_KIND[m[1]]) return null;
  return { kind: FILE_KIND[m[1]], id: m[2], focusKey: null };
}

// 原版游戏服务器：启动、停止、打开

function useGameInfo() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let alive = true;
    const tick = () => api.game().then((i) => alive && setInfo(i)).catch(() => {});
    tick();
    const t = setInterval(tick, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return [info, setInfo];
}

function GameControl({ onShowLog }) {
  const [info, setInfo] = useGameInfo();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    setInfo((i) => ({ ...(i ?? {}), status: 'starting' }));
    try {
      setInfo(await api.startGame());
    } catch (err) {
      setInfo((i) => ({ ...(i ?? {}), status: 'error', error: err.message }));
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => setInfo(await api.stopGame());
  if (!info) return null;
  if (info.status === 'running' || info.status === 'external') {
    return html`<span class="game-control">
      <a class="button" href=${info.url} target="_blank" rel="noopener" title=${info.status === 'external' ? '使用已经在运行的原版' : '在浏览器里打开游戏'}>打开游戏 ↗</a>
      ${info.status === 'running' && html`<button class="ghost small" onClick=${stop} title="停止编辑器启动的游戏服务器">停止</button>`}
    </span>`;
  }
  if (info.status === 'error') return html`<button class="error-button" onClick=${onShowLog}>游戏没能启动</button>`;
  return html`<button onClick=${start} disabled=${busy || info.status === 'starting'}>${info.status === 'starting' ? '游戏启动中…' : '启动游戏'}</button>`;
}

function GamePanel({ onClose }) {
  const [info, setInfo] = useGameInfo();
  return html`<${Panel} title="原版游戏" onClose=${onClose}>
    ${info &&
    html`<div>
      <p>状态：${{ stopped: '没有运行', starting: '启动中', running: '运行中（编辑器启动）', external: '运行中（已经在运行的原版）', error: '出错' }[info.status]}</p>
      ${info.error && html`<div class="error-box"><strong>${info.error}</strong></div>`}
      <p class="muted small">地址：${info.url}。编辑器启动的游戏会开启沙箱脚本（召唤物等功能需要）。端口被别的程序占用时，请先关掉它。</p>
      <div class="actions">
        <button onClick=${async () => setInfo(await api.startGame())}>启动</button>
        <button onClick=${async () => setInfo(await api.stopGame())}>停止</button>
      </div>
      ${info.log?.length > 0 && html`<h3>最近的输出</h3><pre class="log">${info.log.join('\n')}</pre>`}
    </div>`}
  </${Panel}>`;
}

function SettingsPanel({ project, onClose, onSaved }) {
  const [form, setForm] = useState({ name: project.name, pluginId: project.pluginId, pluginVersion: project.pluginVersion, description: project.description });
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    try {
      onSaved(await api.updateProject(form));
      setError(null);
      setSaved(true);
    } catch (err) {
      setError(err.message);
    }
  };
  const bind = (k) => ({ value: form[k], onInput: (e) => (setForm({ ...form, [k]: e.currentTarget.value }), setSaved(false)) });
  return html`<${Panel} title="工程设置" onClose=${onClose}>
    <form class="settings" onSubmit=${save}>
      <label class="field"><span>插件名字</span><input ...${bind('name')} /></label>
      <label class="field"><span>插件 id</span><input ...${bind('pluginId')} /><small class="muted">原版 plugins/ 里的文件夹名。小写字母、数字和 -。</small></label>
      <label class="field"><span>插件版本</span><input ...${bind('pluginVersion')} /><small class="muted">x.y.z。发给别人之前改大一点，方便区分。</small></label>
      <label class="field"><span>说明</span><textarea rows="4" ...${bind('description')}></textarea></label>
      ${error && html`<div class="error">${error}</div>`}
      <div class="actions"><button class="primary">保存</button>${saved && html`<span class="muted small">已保存</span>`}</div>
    </form>
  </${Panel}>`;
}

render(html`<${App} />`, document.getElementById('app'));
