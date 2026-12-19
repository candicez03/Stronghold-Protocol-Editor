import { h, render } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { NewBondEditor, resetBondOptions } from './bonds.js';
import { OperatorEditor, JoinSection } from './traits.js';
import { SummonEditor, resetSummonOptions } from './summons.js';
import { BondAddonSection } from './bondAddon.js';
import { BandAddonSection } from './bandAddon.js';
import { TrialPanel } from './trial.js';
import { RosterEditor } from './roster.js';
import { artChanged } from './art.js';
import { useAutoSave, SaveNote, SaveStatus } from './autosave.js';
import { RoomPanel } from './room.js';
import { ProposalsPanel } from './ai.js';
import { PluginsPanel } from './plugins.js';
import { VersionSwitch } from './version.js';
import { PlanWizard, PlanPanel, StepBar, liveSteps } from './plan.js';

const html = htm.bind(h);

// ---------------------------------------------------------------------------------------------------------------------
// 顶层：没有原版目录 → 设置；没有工程 → 选择工程；否则进入编辑器

function App() {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [changingOriginal, setChangingOriginal] = useState(false);
  const refresh = useCallback(() => api.state().then(setState).catch((e) => setError(e.message)), []);
  useEffect(() => {
    refresh();
  }, []);
  if (error) return html`<div class="center"><div class="card error">${error}</div></div>`;
  if (!state) return html`<div class="center muted">正在连接编辑器…</div>`;
  if (!state.install || changingOriginal) {
    const done = (next) => {
      setChangingOriginal(false);
      setState(next);
    };
    return html`<${SetupScreen} state=${state} onDone=${done} onCancel=${state.install && !state.install.missing ? () => setChangingOriginal(false) : null} />`;
  }
  if (!state.project) return html`<${ProjectScreen} state=${state} onDone=${setState} onChangeOriginal=${() => setChangingOriginal(true)} />`;
  // 切换了工程或游戏版本：整个编辑器重新加载，各页面按新版本重新读取
  return html`<${EditorScreen} key=${`${state.project.id}|${state.project.gameVersion}`} state=${state} setState=${setState} />`;
}

function SetupScreen({ state, onDone, onCancel = null }) {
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
      <div class="setup-stack">
        <form class="card setup" onSubmit=${submit}>
          <h1>卫戍协议编辑器</h1>
          <p>编辑器需要读取本机上的“卫戍协议”原版（0.4.x）。请选择原版所在的文件夹，即包含 <code>package.json</code>、<code>server</code> 和 <code>data</code> 的那一层。</p>
          <label class="field">
            <span>原版文件夹</span>
            <span class="input-row">
              <input value=${dir} onInput=${(e) => setDir(e.currentTarget.value)} placeholder="/Users/name/Stronghold-Protocol" autofocus />
              ${window.spEditor?.pickFolder &&
              html`<button type="button" onClick=${async () => { const picked = await window.spEditor.pickFolder(); if (picked) setDir(picked); }}>选择…</button>`}
            </span>
          </label>
          ${error && html`<div class="error">${error}</div>`}
          <div class="actions">
            <button class="primary" disabled=${busy || !dir.trim()}>${busy ? '正在检查…' : '使用这个文件夹'}</button>
            ${onCancel && html`<button type="button" class="ghost" onClick=${onCancel}>取消</button>`}
          </div>
          <p class="muted small">编辑器只读取原版的数据。导出插件时写入原版的 <code>plugins/</code> 文件夹，不会改动原版的其他文件。</p>
        </form>
        <${DownloadOriginal} onDone=${onDone} />
      </div>
    </div>`;
}

const mb = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

/** 未安装原版：下载固定版本的官方 Release，解压后直接使用。 */
function DownloadOriginal({ onDone }) {
  const [meta, setMeta] = useState(null);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('full');
  const [parent, setParent] = useState('');
  const [mirror, setMirror] = useState(false);
  const [error, setError] = useState(null);
  const dl = meta?.download;
  const busy = dl && ['downloading', 'verifying', 'extracting'].includes(dl.state);
  useEffect(() => {
    let alive = true;
    api.original().then((m) => {
      if (!alive) return;
      setMeta(m);
      setParent((p) => p || m.suggestedDir);
      if (m.download.state !== 'idle') setOpen(true);
      if (m.download.kind) setKind(m.download.kind);
    }).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  // 下载过程中每秒刷新进度；安装完成后进入下一步
  useEffect(() => {
    if (!busy) return undefined;
    const t = setInterval(async () => {
      try {
        const m = await api.original();
        setMeta(m);
        if (m.download.state === 'done') onDone(await api.state());
      } catch {
        /* 下一秒重试 */
      }
    }, 1000);
    return () => clearInterval(t);
  }, [busy]);
  if (!meta) return null;
  const start = async () => {
    setError(null);
    try {
      const download = await api.downloadOriginal(kind, parent.trim(), mirror);
      setMeta({ ...meta, download });
    } catch (err) {
      setError(err.message);
    }
  };
  const cancel = async () => setMeta({ ...meta, download: await api.cancelDownload() });
  const sep = parent.includes('\\') ? '\\' : '/';
  const target = `${parent.trim().replace(/[\\/]+$/, '')}${sep}${meta.folder}`;
  if (!open) {
    return html`<div class="card setup">
      <p>还没有原版？编辑器可以下载原版作者发布的 ${meta.tag}，安装后直接使用。</p>
      <div class="actions"><button onClick=${() => setOpen(true)}>下载原版…</button></div>
    </div>`;
  }
  return html`<div class="card setup download">
    <h2>下载原版 ${meta.tag}</h2>
    ${!busy &&
    html`<div>
      ${Object.entries(meta.packages).map(
        ([k, p]) => html`<label class="choice">
          <input type="radio" name="pkg" checked=${kind === k} onChange=${() => setKind(k)} />
          <span><strong>${p.label}</strong>（${mb(p.size)}）<br /><span class="muted small">${p.note}</span></span>
        </label>`,
      )}
      <label class="field">
        <span>安装位置</span>
        <span class="input-row">
          <input value=${parent} onInput=${(e) => setParent(e.currentTarget.value)} />
          ${window.spEditor?.pickFolder &&
          html`<button type="button" onClick=${async () => { const picked = await window.spEditor.pickFolder(); if (picked) setParent(picked); }}>选择…</button>`}
        </span>
        <span class="muted small">将安装到 <code>${target}</code></span>
      </label>
      <label class="choice">
        <input type="checkbox" checked=${mirror} onChange=${(e) => setMirror(e.currentTarget.checked)} />
        <span>使用国内加速（通过 gh-proxy.com 下载 GitHub 文件。下载后仍按官方发布的校验码检查，内容不会被替换）</span>
      </label>
      ${(error || dl.state === 'error') && html`<div class="error">${error || dl.error}</div>`}
      ${dl.state === 'cancelled' && html`<p class="muted small">已取消。已下载的部分会保留，再次下载时从断点继续。</p>`}
      <div class="actions">
        <button class="primary" onClick=${start} disabled=${!parent.trim()}>${dl.state === 'error' || dl.state === 'cancelled' ? '继续下载' : '下载并安装'}</button>
      </div>
    </div>`}
    ${busy &&
    html`<div>
      <p>${{ downloading: '正在下载…', verifying: '正在校验…', extracting: '正在解压…' }[dl.state]}</p>
      <progress max=${dl.state === 'extracting' ? dl.filesTotal || 1 : dl.total || 1} value=${dl.state === 'extracting' ? dl.files : dl.received}></progress>
      <p class="muted small">
        ${dl.state === 'downloading' && html`${mb(dl.received)} / ${mb(dl.total)}${dl.speed > 0 ? ` · ${mb(dl.speed)}/秒` : ''}`}
        ${dl.state === 'extracting' && html`${dl.files} / ${dl.filesTotal} 个文件`}
      </p>
      <p class="muted small">安装到 <code>${dl.target}</code></p>
      ${dl.state === 'downloading' && html`<div class="actions"><button onClick=${cancel}>取消</button></div>`}
    </div>`}
    <p class="muted small">原版是独立的同人项目，从它的 GitHub Release 下载。完整包含有原版作者附带的美术和音频，仅供非商业使用。</p>
  </div>`;
}

function ProjectScreen({ state, onDone, onChangeOriginal }) {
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
  const hasVersion = (p) => state.install.versions.some((v) => v.id === p.gameVersion);
  const [switching, setSwitching] = useState(null);
  return html`
    <div class="center">
      <div class="card projects">
        <h1>选择工程</h1>
        <p class="muted small">
          原版：${state.install.root}（${state.install.appVersion}）
          <button type="button" class="ghost small" onClick=${onChangeOriginal}>换一个原版…</button>
        </p>
        ${state.install.missing &&
        html`<div class="error">找不到这份原版，文件夹可能已被移动或删除。工程不受影响，点击“换一个原版…”重新选择原版所在的文件夹。</div>`}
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
              (p) => html`<li class="project-item">
                <div class="project-line">
                  <button class="row" onClick=${() => open(p.id)}>
                    <span class="name">${p.name}</span>
                    <span class="muted small">${versionLabel(p.gameVersion)}${hasVersion(p) ? '' : '（这份原版中没有）'} · ${p.changes} 处改动 · ${new Date(p.updatedAt).toLocaleString()}</span>
                  </button>
                  <button class="ghost small" aria-expanded=${switching === p.id} onClick=${() => setSwitching(switching === p.id ? null : p.id)} title="把这个工程换到其他一期，或者拷贝一份">换版本 / 拷贝…</button>
                </div>
                ${switching === p.id && html`<${VersionSwitch} versions=${state.install.versions} project=${p} fromList=${true} onDone=${onDone} />`}
              </li>`,
            )}
          </ul>`}
        ${state.retiredProjects &&
        html`<div class="warn-box small">
          <strong>1.0.0 改用积木编写效果，之前的 ${state.retiredProjects.names.length} 个工程无法再打开</strong>：${state.retiredProjects.names.join('、')}。
          文件没有删除，已移到 <code>${state.retiredProjects.dir}</code>。已导出的插件不受影响，可以照常使用。
        </div>`}
        ${state.brokenProjects &&
        html`<div class="warn-box small">
          <strong>有 ${state.brokenProjects.files.length} 个工程文件无法读取</strong>，没有显示在上面。编辑器没有删除这些文件：
          <ul>
            ${state.brokenProjects.files.map((f) => html`<li><code>${f.file}</code>：${f.reason}</li>`)}
          </ul>
          <span class="muted">位置：<code>${state.brokenProjects.dir}</code></span>
        </div>`}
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
  const [step, setStep] = useState(null); // 步骤条正在处理的待办 id
  const [listVersion, setListVersion] = useState(0);
  const [bondReload, setBondReload] = useState(0); // 待批准区接受了提案：重新读取当前打开的盟约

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

  // 新建盟约、新建召唤物、商店和自选：侧栏、欢迎页和积木共用
  const newBond = async () => {
    const out = await api.newBond();
    onChanged(out.state);
    go({ kind: 'bond', id: `new:${out.view.bond.key}`, focusKey: 'basic' });
  };
  const createSummon = async () => {
    const out = await api.newSummon();
    onChanged(out.state);
    return out.view.summon.key;
  };
  const newSummon = async () => go({ kind: 'token', id: `new:${await createSummon()}`, focusKey: 'basic' });
  const openRoster = () => go({ kind: 'operator', id: 'roster' });

  const plan = state.project.plan;
  /** 进入一项待办：打开对应的页面或面板，步骤条停在这一项 */
  const goTodo = (t) => {
    setStep(t.id);
    setReturnTo(null);
    setPanel(t.target?.panel ?? null);
    if (t.target && !t.target.panel) go(t.target);
  };
  // 向导建好了盟约和召唤物：清除列表缓存，直接进入第一步
  const planStarted = (next) => {
    resetBondOptions();
    resetSummonOptions();
    onChanged(next);
    const added = liveSteps(next.project.plan?.todos).filter((t) => !plan?.todos?.some((o) => o.id === t.id));
    if (added.length) goTodo(added[0]);
  };
  const planMore = async () => setState((await api.planAsk()).state);
  /** 编辑器能确认已完成的一步（导出通过检查、试用完成）：自动打勾 */
  const finishStep = async (kind) => {
    let next = null;
    for (const t of plan?.todos ?? []) if (t.kind === kind && !t.finished) next = (await api.planCheck(t.id, true)).state;
    if (next) setState(next);
  };

  // 朋友随时可能提交建议：定时检查待处理的条数，有变化时才重新读取整个状态
  const pending = state.project.pending;
  useEffect(() => {
    const check = async () => {
      if (document.hidden) return;
      try {
        const { pending: n } = await api.pendingCount();
        if (n !== pending) setState(await api.state());
      } catch {
        // 下次再检查
      }
    };
    const t = setInterval(check, 8000);
    // 切回编辑器时立即检查，不等待下一轮
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', check);
    };
  }, [pending]);

  return html`
    <div class="editor">
      <header class="topbar">
        <div class="title">
          <strong>${state.project.name}</strong>
          <span class="muted small">${state.project.gameVersionLabel} · 插件 ${state.project.pluginId}@${state.project.pluginVersion}</span>
        </div>
        <${SaveStatus} rev=${state.project.rev} />
        <div class="spacer"></div>
        ${plan?.total > 0 &&
        html`<button onClick=${() => setPanel(panel === 'plan' ? null : 'plan')} class=${panel === 'plan' ? 'active' : ''} title="新建向导生成的待办清单">
          待办 <span class="badge">${plan.open}</span>
        </button>`}
        <button onClick=${() => setPanel(panel === 'changes' ? null : 'changes')} class=${panel === 'changes' ? 'active' : ''}>
          改动清单 <span class="badge">${state.project.changes}</span>
        </button>
        ${state.project.pending > 0 &&
        html`<button onClick=${() => setPanel(panel === 'proposals' ? null : 'proposals')} class=${panel === 'proposals' ? 'active' : ''} title="等待处理的 AI 方案和朋友的建议">
          待批准 <span class="badge">${state.project.pending}</span>
        </button>`}
        <button onClick=${() => setPanel(panel === 'trial' ? null : 'trial')} class=${panel === 'trial' ? 'active' : ''} title="在原版中对改过的内容各模拟几场，检查效果是否生效">自动试一下</button>
        <button class="primary" onClick=${() => setPanel('export')}>导出到游戏</button>
        <${GameControl} onShowLog=${() => setPanel('game')} />
        <button class=${`ghost small${panel === 'plugins' ? ' active' : ''}`} onClick=${() => setPanel(panel === 'plugins' ? null : 'plugins')} title="查看、删除、恢复原版 plugins 文件夹中的插件">插件…</button>
        <button onClick=${() => setPanel(panel === 'room' ? null : 'room')} class=${panel === 'room' ? 'active' : ''} title="把游戏分享给朋友">开房</button>
        <button onClick=${() => setPanel(panel === 'settings' ? null : 'settings')}>工程设置</button>
        <button class="ghost" onClick=${async () => { resetBondOptions(); resetSummonOptions(); setState(await api.closeProject()); }}>切换工程</button>
      </header>
      <div class="body">
        <${Sidebar}
          kinds=${state.kinds}
          kind=${kind}
          setKind=${(k) => setKind(k)}
          selected=${selected}
          onSelect=${(id) => go({ kind, id })}
          onNewBond=${newBond}
          onNewSummon=${newSummon}
          onRoster=${openRoster}
          version=${listVersion} />
        <main class="detail">
          <div class="detail-bars">
          ${step && html`<${StepBar} todos=${plan?.todos} current=${step} onGo=${goTodo} onAll=${() => setPanel('plan')} onClose=${() => setStep(null)} />`}
          ${returnTo &&
          html`<div class="return-bar">
            <span>正在处理：${returnTo.label}</span>
            ${returnTo.back
              ? html`<button onClick=${() => { const back = returnTo.back; setReturnTo(null); go({ focusKey: 'effects', ...back }); }}>返回盟约</button>`
              : html`<button onClick=${() => { setPanel(returnTo.panel); setReturnTo(null); }}>返回${{ export: '检查结果', proposals: '待批准' }[returnTo.panel] ?? '改动清单'}</button>`}
            <button class="ghost" onClick=${() => setReturnTo(null)}>关闭</button>
          </div>`}
          </div>
          ${selected && selected.kind === 'bond' && selected.id.startsWith('new:')
            ? html`<${NewBondEditor}
                key=${`${selected.id}:${bondReload}`}
                bondKey=${selected.id.slice(4)}
                focusSection=${focusKey}
                onChanged=${onChanged}
                onDeleted=${(next) => { onChanged(next); setSelected(null); }}
                createSummon=${createSummon}
                openSummon=${(key) => go({ kind: 'token', id: `new:${key}`, focusKey: 'basic' }, { panel: null, label: '编辑召唤物', back: { kind: 'bond', id: selected.id } })}
                openOperator=${(c, bondId) => go({ kind: 'operator', id: c, focusKey: `bond:${bondId}` })} />`
            : selected && selected.kind === 'token' && selected.id.startsWith('new:')
              ? html`<${SummonEditor}
                  key=${selected.id}
                  summonKey=${selected.id.slice(4)}
                  focusSection=${focusKey}
                  onChanged=${onChanged}
                  onDeleted=${(next) => { onChanged(next); setSelected(null); }}
                  openBond=${(b) => go(b.official ? { kind: 'bond', id: b.key, focusKey: 'addon' } : { kind: 'bond', id: `new:${b.key}`, focusKey: 'effects' })} />`
            : selected && (selected.kind === 'roster' || (selected.kind === 'operator' && selected.id === 'roster'))
              ? html`<${RosterEditor} onChanged=${onChanged} />`
            : selected && selected.kind === 'operator'
              ? html`<${OperatorEditor}
                  key=${selected.id}
                  charId=${selected.id}
                  fromBond=${focusKey?.startsWith('bond:') ? focusKey.slice(5) : null}
                  onChanged=${onChanged}
                  openBond=${(id) => go({ kind: 'bond', id, focusKey: id.startsWith('new:') ? 'members' : 'join' })} />`
            : selected
              ? html`<${RecordView} key=${`${selected.kind}/${selected.id}`} target=${selected} focusKey=${focusKey} onChanged=${onChanged}
                  openOperator=${(c) => go({ kind: 'operator', id: c, focusKey: `bond:${selected.id}` })}
                  createSummon=${createSummon}
                  openSummon=${(key) => go({ kind: 'token', id: `new:${key}`, focusKey: 'basic' }, { panel: null, label: '编辑召唤物', back: { kind: 'bond', id: selected.id, focusKey: 'addon' } })} />`
              : html`<${Welcome} version=${state.editorVersion} next=${liveSteps(plan?.todos).find((t) => !t.finished)} onGo=${goTodo} onPlan=${planMore} onNewBond=${newBond} onNewSummon=${newSummon} onRoster=${openRoster} />`}
        </main>
        ${panel === 'changes' && html`<${ChangesPanel} onClose=${() => setPanel(null)} onJump=${(t, label) => go(t, { panel: 'changes', label })} onChanged=${onChanged} version=${state.project.changes} />`}
        ${panel === 'export' &&
        html`<${ExportPanel}
          result=${exportResult}
          setResult=${(r) => { setExportResult(r); if (r.ok) finishStep('export'); }}
          onClose=${() => setPanel(null)}
          onJump=${(t, label) => go(t, { panel: 'export', label })}
          onSettings=${() => setPanel('settings')}
          rev=${state.project.rev}
        />`}
        ${panel === 'game' && html`<${GamePanel} onClose=${() => setPanel(null)} />`}
        ${panel === 'trial' && html`<${TrialPanel} Panel=${Panel} onClose=${() => setPanel(null)} onExport=${() => setPanel('export')} />`}
        ${panel === 'room' && html`<${RoomPanel} Panel=${Panel} onClose=${() => setPanel(null)} />`}
        ${panel === 'plugins' &&
        html`<${PluginsPanel}
          Panel=${Panel}
          onClose=${() => setPanel(null)}
          currentPluginId=${state.project.pluginId}
          currentProjectId=${state.project.id}
          onOpenProject=${async (id) => {
            setState(await api.openProject(id));
            setPanel(null);
          }} />`}
        ${panel === 'proposals' &&
        html`<${ProposalsPanel}
          Panel=${Panel}
          onClose=${() => setPanel(null)}
          version=${state.project.pending}
          onOpen=${(target, label) => go(target, { panel: 'proposals', label: label ? `处理朋友的建议：${label}` : '处理朋友的建议' })}
          onChanged=${(next, bondKey, focus) => {
            onChanged(next);
            if (bondKey) {
              setBondReload((n) => n + 1);
              go({ kind: 'bond', id: `new:${bondKey}`, focusKey: focus ?? 'effects' });
            }
          }}
          onJump=${(bondKey, section) => go({ kind: 'bond', id: `new:${bondKey}`, focusKey: section }, { panel: 'proposals', label: '处理待批准的提案' })} />`}
        ${panel === 'plan' &&
        html`<${PlanPanel}
          Panel=${Panel}
          todos=${plan?.todos ?? []}
          onClose=${() => setPanel(null)}
          onGo=${goTodo}
          onState=${setState}
          onPlanMore=${planMore} />`}
        ${plan?.stage === 'ask' &&
        html`<${PlanWizard} again=${plan.total > 0} onDone=${planStarted} onSkip=${setState} />`}
        ${panel === 'settings' && html`<${SettingsPanel} project=${state.project} versions=${state.install.versions} onClose=${() => setPanel(null)} onSaved=${setState} />`}
      </div>
    </div>`;
}

/** 没有打开任何内容时：继续未完成的步骤，或者选择从哪里开始。 */
function Welcome({ version, next, onGo, onPlan, onNewBond, onNewSummon, onRoster }) {
  const start = (label, note, onClick) => html`<button class="start-card" onClick=${onClick}><strong>${label}</strong><span class="small muted">${note}</span></button>`;
  return html`<div class="welcome">
    <h2>从哪里开始？</h2>
    <div class="start-cards">
      ${next && start('继续上次的步骤', next.title, () => onGo(next))}
      ${start('用文字描述', '写下想做的内容，编辑器建好草稿并列出步骤', onPlan)}
      ${start('新建盟约', '名字、成员、每档的效果和图标', onNewBond)}
      ${start('新建召唤物', '外观、属性和技能，由盟约效果放到场上', onNewSummon)}
      ${start('商店和自选', '撤下或加入干员，包括其他一期的干员', onRoster)}
    </div>
    <p>修改官方内容：在左侧选择类别，再选择一项。每个数值旁边都显示官方值，改过的数值可以单独恢复。</p>
    <p>修改完成后点击“导出到游戏”。编辑器会生成插件，放入原版的 <code>plugins/</code>，并用原版的检查器检查。</p>
    <p class="muted small">
      ${`编辑器版本 ${version} · `}<a href="https://github.com/candicez03/Stronghold-Protocol-Editor/issues/new/choose" target="_blank" rel="noopener">反馈问题</a>${'（请注明此版本号） · '}<a href="https://github.com/candicez03/Stronghold-Protocol-Editor/blob/main/docs/GUIDE.md" target="_blank" rel="noopener">使用指南</a>
    </p>
  </div>`;
}

function Sidebar({ kinds, kind, setKind, selected, onSelect, onNewBond, onNewSummon, onRoster, version }) {
  const [q, setQ] = useState('');
  // 记录列表所属的类别：刚切换类别时，旧列表不可点击（否则会用新类别打开旧的 id）
  const [list, setList] = useState({ kind: null, rows: [] });
  const [error, setError] = useState(null);
  const loading = list.kind !== kind;
  const rows = loading ? [] : list.rows;
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      api
        .list(kind, q)
        .then((r) => alive && (setList({ kind, rows: r.rows }), setError(null)))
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
      ${kind === 'bond' && html`<button class="new-item" onClick=${onNewBond}>＋ 新建盟约</button>`}
      ${kind === 'token' && html`<button class="new-item" onClick=${onNewSummon}>＋ 新建召唤物</button>`}
      ${kind === 'operator' && html`<button class=${`new-item${selected?.id === 'roster' ? ' selected' : ''}`} onClick=${onRoster}>商店和自选…</button>`}
      ${error && html`<div class="error small">${error}</div>`}
      <ul class="list">
        ${rows.map(
          (r) => html`<li>
            <button class=${`row ${selected?.kind === kind && selected?.id === r.id ? 'selected' : ''}`} onClick=${() => onSelect(r.id)}>
              <span class="name">${r.name}${r.isNew ? html`<span class="chip tiny">新</span>` : r.changes > 0 && html`<span class="dot" title=${`${r.changes} 处改动`}></span>`}</span>
              <span class="sub">${r.sub}</span>
            </button>
          </li>`,
        )}
        ${loading && !error && html`<li class="muted small pad">正在读取…</li>`}
        ${!loading && rows.length === 0 && !error && html`<li class="muted small pad">没有匹配的内容</li>`}
      </ul>
    </nav>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// 一条记录

function RecordView({ target, focusKey, onChanged, openOperator, createSummon, openSummon }) {
  const [record, setRecord] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.record(target.kind, target.id).then(setRecord).catch((e) => setError(e.message));
  }, [target.kind, target.id]);
  useEffect(() => {
    if (!record || !focusKey) return;
    const el = document.querySelector(`[data-field="${CSS.escape(focusKey)}"]`) ?? document.querySelector(`[data-section="${CSS.escape(focusKey)}"]`);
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
      ${record.kind === 'bond' && html`<${JoinSection} bondId=${record.id} onChanged=${onChanged} openOperator=${openOperator} />`}
      ${record.kind === 'bond' && html`<${BondAddonSection} bondId=${record.id} focusKey=${focusKey} onChanged=${onChanged} createSummon=${createSummon} openSummon=${openSummon}
        fields=${record.fields} recordRev=${record.fields.map((f) => f.value).join(',') + record.texts.length} renderField=${(f) => html`<${FieldRow} key=${f.key} field=${f} apply=${apply} />`} />`}
      ${record.kind === 'band' && html`<${BandAddonSection} bandId=${record.id} focusKey=${focusKey} onChanged=${onChanged} recordRev=${record.texts.length} />`}
      ${record.descriptions.map((d) => html`<section class="desc"><h3>${d.title}</h3><p>${d.text}</p></section>`)}
      ${record.texts.length > 0 &&
      html`<section class="texts">
        <h3>描述文字的修改</h3>
        <ul>
          ${record.texts.map(
            (t) => html`<li>
              “${t.from}”→“${t.to}”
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
  </section>`;
}

function FieldRow({ field, apply }) {
  const [text, setText] = useState(String(field.value));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(null); // { from, to }
  const input = useRef(null);
  // 数值在别处修改（恢复、接受提案）后才同步到输入框。effect 在画面刷新后才执行：
  // 不能在刚出现时也同步一次，否则会覆盖此刻已输入的内容。
  const shown = useRef(field.value);
  useEffect(() => {
    if (Object.is(shown.current, field.value)) return;
    shown.current = field.value;
    setText(String(field.value));
  }, [field.value]);

  const commit = async () => {
    const trimmed = (input.current?.value ?? text).trim();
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
        <div class="muted small mono" title=${field.path.join('.')}>${field.bbKey}${field.mirrors > 0 ? html` · <span title="这个数值在记录中还有副本，会同时修改">共 ${field.mirrors + 1} 处</span>` : ''}</div>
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
        描述中仍写着“${field.mentions.join('”“')}”，修改数值不会自动更新描述。
        ${!syncing && html`<button class="small" onClick=${() => setSyncing({ from: field.mentions[0], to: suggestText(field.mentions[0], field.official, field.value) })}>同步描述</button>`}
        ${syncing &&
        html`<span class="sync">
          “${syncing.from}”改成
          <input class="short" value=${syncing.to} onInput=${(e) => setSyncing({ ...syncing, to: e.currentTarget.value })} />
          <button class="small primary" onClick=${async () => { await apply({ replace: syncing }); setSyncing(null); }}>替换</button>
          <button class="small ghost" onClick=${() => setSyncing(null)}>取消</button>
        </span>`}
      </div>`}
    </div>`;
}

/** 描述中旧数值的写法 → 新数值的相同写法（20% → 25%，+20% → +25%，40 → 50）。 */
function suggestText(form, _official, value) {
  if (form.endsWith('%')) return `${form.startsWith('+') ? '+' : ''}${Number((value * 100).toPrecision(10))}%`;
  return String(value);
}

// ---------------------------------------------------------------------------------------------------------------------
// 侧边面板

function Panel({ title, onClose, children, wide = false }) {
  return html`<aside class=${wide ? 'panel wide' : 'panel'}>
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
    ${rows && rows.length === 0 && html`<p class="muted">还没有改动，这个插件目前与官方完全相同。</p>`}
    ${rows &&
    html`<ul class="changes">
      ${rows.map(
        (r) => r.isNew
          ? html`<li>
              <button class="link" onClick=${() => onJump({ kind: r.kind, id: r.id, focusKey: { addon: 'addon', join: 'join', bandaddon: 'band-rules' }[r.key.split('|')[0]] ?? null }, r.name)}>
                <span class="muted small">${r.kindLabel}</span> ${r.name}
              </button>
              <div class="muted small">${r.label}</div>
            </li>`
          : html`<li class=${r.missing ? 'missing' : ''}>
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

/**
 * rev：工程的当前版本（每保存一次加一）。上次的检查结果基于其他版本（例如点击“去修改”后做了修改）时，
 * 打开面板会自动重新导出并检查，不显示过时的问题。
 */
function ExportPanel({ result, setResult, onClose, onJump, onSettings, rev }) {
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
  const stale = !!result && result.rev !== rev;
  useEffect(() => {
    if (!result || stale) run();
  }, []);
  const issues = result ? [...result.problems, ...result.warnings] : [];
  return html`<${Panel} title="导出到游戏" onClose=${onClose}>
    ${busy && html`<p class="muted">${stale ? '工程已修改，正在重新导出并检查…' : '正在生成插件并用原版检查器检查…'}</p>`}
    ${error && html`<div class="error">${error}</div>`}
    ${result && !busy &&
    html`<div>
      ${stale && html`<div class="warn-box small">检查后工程又有修改，下面的结果可能已过时。<button class="small" onClick=${run}>重新导出并检查</button></div>`}
      ${result.ok
        ? html`<div class="ok-box">
            <strong>导出成功，原版检查通过。</strong>
            <p class="small">插件位于原版的 <code>plugins/${result.pluginId}</code>。点击顶部的“启动游戏”或“打开游戏”，创建房间后在房间的“插件”面板中启用它。原版会自动发现新插件，无需重启。</p>
          </div>`
        : html`<div class="error-box"><strong>${result.written ? '插件已写入，但未通过原版检查' : '没有导出'}</strong><p class="small">请按下面的问题逐条修改，然后重新导出。</p></div>`}
      ${issues.length > 0 &&
      html`<ol class="issues">
        ${issues.map((p, i) => {
          const target = targetOf(p.where);
          return html`<li class=${p.level}>
            <div><span class="tag">${p.level === 'warning' ? '提示' : '问题'}</span> ${p.message}</div>
            ${p.fix && html`<div class="muted small">改法：${p.fix}</div>`}
            ${target && html`<button class="small" onClick=${() => onJump(target, `问题 ${i + 1}/${issues.length}`)}>去修改</button>`}
            ${p.where === 'settings' && html`<button class="small" onClick=${onSettings}>打开工程设置</button>`}
          </li>`;
        })}
      </ol>`}
      <div class="actions"><button onClick=${run} disabled=${busy}>重新导出并检查</button></div>
    </div>`}
  </${Panel}>`;
}

const FILE_KIND = { bonds: 'bond', bands: 'band', enemies: 'enemy', items: 'item', garrisons: 'garrison', tokens: 'token' };

/** 检查结果中的位置（bonds.yanShip.buffs[0].bb.atk_base）→ 可跳转的记录。 */
function targetOf(where) {
  const m = /^([a-z]+)\.([A-Za-z0-9_@-]+)(?:\.(.*))?$/.exec(String(where || ''));
  if (!m) return null;
  // 编辑器自行检查新盟约、新召唤物：newbond.<key>.<部分>、newsummon.<key>.<部分>
  if (m[1] === 'newbond') return { kind: 'bond', id: `new:${m[2]}`, focusKey: m[3] ?? null };
  if (m[1] === 'newsummon') return { kind: 'token', id: `new:${m[2]}`, focusKey: m[3] ?? null };
  // 干员特质、加入官方盟约：trait.<charId>.<部分>、join.<盟约>.join
  if (m[1] === 'trait') return { kind: 'operator', id: m[2], focusKey: null };
  if (m[1] === 'join') return { kind: 'bond', id: m[2], focusKey: 'join' };
  // 商店和自选：roster.shop.<干员>、roster.diy.<干员>
  if (m[1] === 'roster') return { kind: 'operator', id: 'roster', focusKey: m[2] };
  // 官方盟约的新效果：addon.<盟约>.<部分>
  if (m[1] === 'addon') return { kind: 'bond', id: m[2], focusKey: m[3] === 'desc' ? 'addon-desc' : 'addon' };
  // 官方策略的新效果：band.<策略>.effects
  if (m[1] === 'band') return { kind: 'band', id: m[2], focusKey: 'band-rules' };
  if (!FILE_KIND[m[1]]) return null;
  // 原版检查器报告的新盟约记录：bond_x_<插件>_<key>
  if (m[1] === 'bonds' && m[2].startsWith('bond_x_')) return { kind: 'bond', id: `new:${m[2].split('_').pop()}`, focusKey: null };
  if (m[1] === 'tokens' && m[2].startsWith('token_x_')) return { kind: 'token', id: `new:${m[2].split('_').pop()}`, focusKey: null };
  return { kind: FILE_KIND[m[1]], id: m[2], focusKey: null };
}

// 原版游戏服务器：启动、停止、打开

// 点击“启动游戏”后，游戏一旦可以打开，就自动在浏览器中打开一次（可以在设置中关闭；只保存在本机的当前浏览器中）
const AUTO_OPEN_KEY = 'sp-editor.autoOpenGame';
function autoOpenGame() {
  try {
    return localStorage.getItem(AUTO_OPEN_KEY) !== 'off';
  } catch {
    return true;
  }
}
function setAutoOpenGame(on) {
  try {
    localStorage.setItem(AUTO_OPEN_KEY, on ? 'on' : 'off');
  } catch {
    /* 无法保存时只在本次有效 */
  }
}
/** 等待自动打开：只有用户主动点击启动时才打开，状态刷新或其他途径启动的游戏都不会触发。 */
let openWhenReady = false;
function gameStarted(info) {
  if (info?.status === 'running' || info?.status === 'external') openGame(info);
  else openWhenReady = autoOpenGame();
}
function openGame(info) {
  openWhenReady = false;
  if (!autoOpenGame()) return;
  // 桌面版中新窗口交给系统浏览器打开（electron/main.js）
  window.open(info.url, '_blank', 'noopener');
}

function useGameInfo() {
  const [info, setInfo] = useState(null);
  // 启动过程中（原版首次准备素材可能需要几分钟）每秒刷新，其余时间降低频率
  const starting = info?.status === 'starting';
  useEffect(() => {
    let alive = true;
    const tick = () => api.game().then((i) => alive && setInfo(i)).catch(() => {});
    tick();
    const t = setInterval(tick, starting ? 1000 : 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [starting]);
  return [info, setInfo];
}

function GameControl({ onShowLog }) {
  const [info, setInfo] = useGameInfo();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      // 尚无美术和音频：先在“原版游戏”面板中选择下载或直接启动
      const assets = await api.assets().catch(() => null);
      if (assets && (!assets.hasAssets || assets.task.state === 'running')) {
        onShowLog();
        return;
      }
      setInfo((i) => ({ ...(i ?? {}), status: 'starting' }));
      const next = await api.startGame();
      gameStarted(next);
      setInfo(next);
    } catch (err) {
      setInfo((i) => ({ ...(i ?? {}), status: 'error', error: err.message }));
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => setInfo(await api.stopGame());
  useEffect(() => {
    if (openWhenReady && info?.status === 'running') openGame(info);
    if (info?.status === 'error' || info?.status === 'stopped') openWhenReady = false;
  }, [info?.status]);
  if (!info) return null;
  const more = html`<button class="ghost small" onClick=${onShowLog} title="原版游戏的状态、美术和音频">原版…</button>`;
  if (info.status === 'running' || info.status === 'external') {
    return html`<span class="game-control">
      <a class="button" href=${info.url} target="_blank" rel="noopener" title=${info.status === 'external' ? '使用已在运行的原版' : '在浏览器中打开游戏'}>打开游戏 ↗</a>
      ${info.runtimeWarning && html`<button class="error-button small" onClick=${onShowLog} title=${info.runtimeWarning}>脚本插件无法进入房间</button>`}
      ${info.status === 'running' && html`<button class="ghost small" onClick=${stop} title="停止编辑器启动的游戏服务器">停止</button>`}
      ${more}
    </span>`;
  }
  if (info.status === 'error') return html`<span class="game-control"><button class="error-button" onClick=${onShowLog}>游戏启动失败</button></span>`;
  if (info.status === 'starting') {
    return html`<span class="game-control"><button class="ghost" onClick=${onShowLog} title=${info.log?.at(-1) ?? ''}>游戏启动中…</button></span>`;
  }
  return html`<span class="game-control"><button onClick=${start} disabled=${busy}>启动游戏</button>${more}</span>`;
}

function GamePanel({ onClose }) {
  const [info, setInfo] = useGameInfo();
  const [autoOpen, setAutoOpen] = useState(autoOpenGame);
  const start = async () => {
    try {
      const next = await api.startGame();
      gameStarted(next);
      setInfo(next);
    } catch (err) {
      setInfo((i) => ({ ...(i ?? {}), status: 'error', error: err.message }));
    }
  };
  return html`<${Panel} title="原版游戏" onClose=${onClose}>
    ${info &&
    html`<div>
      <p>状态：${{ stopped: '没有运行', starting: '启动中', running: '运行中（编辑器启动）', external: '运行中（已在运行的原版）', error: '出错' }[info.status]}</p>
      ${info.error && html`<div class="error-box"><strong>${info.error}</strong></div>`}
      ${info.runtimeWarning && html`<div class="error-box"><strong>${info.runtimeWarning}</strong></div>`}
      <p class="muted small">地址：${info.url}。编辑器启动的游戏会开启沙箱脚本（召唤物等功能需要）和测试模式（可以创建测试房间，对局中按 ${"`"} 键打开测试面板）。端口被其他程序占用时，请先关闭该程序。${info.runtime ? ` 运行环境：${info.runtime}。` : ''}</p>
      <label class="check"><input type="checkbox" checked=${autoOpen} onChange=${(e) => { setAutoOpenGame(e.target.checked); setAutoOpen(e.target.checked); }} /> 启动游戏后自动在浏览器中打开</label>
      <div class="actions">
        <button onClick=${start}>启动</button>
        <button onClick=${async () => setInfo(await api.stopGame())}>停止</button>
      </div>
      <${AssetsSection} gameBusy=${info.status === 'running' || info.status === 'starting'} onStart=${start} />
      ${info.log?.length > 0 && html`<h3>游戏的输出</h3><pre class="log">${info.log.join('\n')}</pre>`}
    </div>`}
  </${Panel}>`;
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString() : '');

/** 美术和音频：是否缺失、上次补全的结果、下载进度。 */
function AssetsSection({ gameBusy, onStart }) {
  const [a, setA] = useState(null);
  const [error, setError] = useState(null);
  const running = a?.task.state === 'running';
  const load = () => api.assets().then(setA).catch((err) => setError(err.message));
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(load, 1000);
    return () => {
      clearInterval(t);
      // 下载结束：重新读取预览图
      artChanged();
    };
  }, [running]);
  if (!a) return error ? html`<div class="error">${error}</div>` : null;
  const run = async (mirror) => {
    setError(null);
    try {
      setA({ ...a, mirror, task: await api.startAssets(mirror) });
    } catch (err) {
      setError(err.message);
    }
  };
  const result = a.task.state === 'done' ? a.task.result : a.lastRun ?? a.report;
  const p = a.task.progress;
  return html`<section class="assets">
    <h3>美术和音频</h3>
    ${!a.hasAssets && !running &&
    html`<div class="warn-box">
      <p><strong>这份原版还没有美术和音频</strong>（约 1 GB，从原版使用的社区素材来源下载）。不下载也可以游玩，但游戏中会显示占位图，并且没有声音。</p>
      <div class="actions">
        <button class="primary" onClick=${() => run(a.mirror)} disabled=${gameBusy}>下载美术和音频</button>
        <button onClick=${onStart} disabled=${gameBusy}>先不下载，直接启动游戏</button>
      </div>
    </div>`}
    ${a.hasAssets && !running && html`<${AssetResult} result=${result} />`}
    ${running &&
    html`<div>
      <p>正在下载${p ? `：${p.label} ${p.done} / ${p.total}` : '…'}</p>
      ${p && html`<progress max=${p.total || 1} value=${p.done}></progress>`}
      <p class="muted small">${p ? `已下载 ${p.mb} MB · ${p.speed} MB/秒 · 跳过已有 ${p.skip} 个${p.miss ? ` · 来源中缺少 ${p.miss} 个` : ''}${p.err ? ` · 网络错误 ${p.err} 个` : ''}` : '正在检查哪些文件需要下载…'}</p>
      <div class="actions"><button onClick=${async () => setA({ ...a, task: await api.cancelAssets() })}>取消</button></div>
      <p class="muted small">取消后已下载的文件会保留，下次只下载缺少的文件。</p>
    </div>`}
    ${a.task.state === 'error' && html`<div class="error-box"><strong>${a.task.error}</strong><pre class="log">${a.task.log.join('\n')}</pre></div>`}
    ${error && html`<div class="error">${error}</div>`}
    ${!running &&
    html`<div class="actions">
      ${a.hasAssets && html`<button onClick=${() => run(a.mirror)} disabled=${gameBusy} title=${gameBusy ? '请先停止游戏' : ''}>重新检查并补全</button>`}
      <label class="choice inline"><input type="checkbox" checked=${a.mirror} onChange=${(e) => setA({ ...a, mirror: e.currentTarget.checked })} /> 使用国内加速</label>
    </div>
    ${gameBusy && html`<p class="muted small">补全素材前需要先停止游戏。</p>`}`}
  </section>`;
}

function AssetResult({ result }) {
  if (!result) return html`<p class="ok">已有美术和音频。</p>`;
  if (result.requiredMisses > 0) {
    return html`<p class="error">缺 ${result.requiredMisses} 个必需的文件，游戏可能显示异常。可以开启国内加速后重新补全。</p>`;
  }
  return html`<div>
    <p class="ok">美术和音频可以正常使用。</p>
    ${result.misses > 0 &&
    html`<p class="muted small">
      有 ${result.misses} 个文件在原版使用的素材来源中本来就不存在（多为个别干员的背面模型和部分音效）。这些文件不影响游玩，也无法补全，启动游戏时不会再自动下载。
    </p>`}
    ${result.downloadErrors > 0 && html`<p class="warn">有 ${result.downloadErrors} 个文件因网络问题下载失败，可以稍后点击“重新检查并补全”。</p>`}
    ${result.at && html`<p class="muted small">上次检查：${fmtDate(result.at)}</p>`}
  </div>`;
}

const LICENSES = [
  ['CC-BY-4.0', '允许转载和修改，需要署名（原版插件模板的默认值）'],
  ['CC-BY-NC-4.0', '同上，另外禁止商用'],
  ['CC-BY-SA-4.0', '同上，修改后再发布须使用相同的许可证'],
  ['CC0-1.0', '放弃所有权利，可以任意使用'],
  ['MIT', '常用的宽松代码许可证'],
];

function SettingsPanel({ project, versions, onClose, onSaved }) {
  const [form, setForm] = useState({
    name: project.name,
    pluginId: project.pluginId,
    pluginVersion: project.pluginVersion,
    description: project.description,
    authors: (project.authors ?? []).join('，'),
    license: project.license ?? 'CC-BY-4.0',
    homepage: project.homepage ?? '',
  });
  // 每一项修改后立即保存（只发送该项）；出错时输入框保留已填写的内容，改正后再保存
  const s = useAutoSave(async (patch) => onSaved(await api.updateProject(patch)));
  const bind = (k) => ({
    value: form[k],
    onInput: (e) => setForm((f) => ({ ...f, [k]: e.currentTarget.value })),
    onChange: (e) => s.commit({ [k]: e.currentTarget.value }),
  });
  const known = LICENSES.find(([id]) => id === form.license.trim());
  return html`<${Panel} title="工程设置" onClose=${onClose}>
    <form class="settings" onSubmit=${(e) => e.preventDefault()}>
      <${SaveNote} s=${s} />
      <label class="field"><span>插件名字</span><input ...${bind('name')} /></label>
      <label class="field"><span>插件 id</span><input ...${bind('pluginId')} /><small class="muted">原版 plugins/ 中的文件夹名，只能包含小写字母、数字和 -。</small></label>
      <label class="field"><span>插件版本</span><input ...${bind('pluginVersion')} /><small class="muted">格式为 x.y.z。分享前调高版本号，便于区分。</small></label>
      <label class="field"><span>说明</span><textarea rows="4" ...${bind('description')}></textarea></label>
      <h3>分享信息</h3>
      <label class="field"
        ><span>作者</span><input placeholder="网名或 GitHub 账号" ...${bind('authors')} /><small class="muted"
          >写入插件，其他人发现问题时会联系这里填写的人。多个作者用逗号隔开。这些信息对所有拿到插件的人公开，请勿填写真名、邮箱和电话等不想公开的信息。</small
        ></label
      >
      <label class="field"
        ><span>许可证</span><input list="license-choices" ...${bind('license')} />
        <datalist id="license-choices">${LICENSES.map(([id, note]) => html`<option value=${id}>${note}</option>`)}</datalist>
        <small class="muted"
          >规定其他人可以如何使用这个插件。${known ? `${known[0]}：${known[1]}。` : ''}许可证只覆盖自己制作的部分。游戏的名称、美术和数据不属于插件作者，无论选择哪种许可证，都只能非商业使用。</small
        ></label
      >
      <label class="field"
        ><span>反馈地址</span><input placeholder="https://…（可选）" ...${bind('homepage')} /><small class="muted"
          >可选。其他人联系作者的地址，例如 GitHub 仓库或个人主页。必须以 https:// 开头。</small
        ></label
      >
      <${SaveNote} s=${s} />
    </form>
    <h3>游戏版本</h3>
    <p class="muted small">当前使用${project.gameVersionLabel}。可以把这个工程换到其他一期，或者拷贝一份用于其他一期。</p>
    <${VersionSwitch}
      versions=${versions}
      project=${project}
      onDone=${(next) => {
        resetBondOptions();
        resetSummonOptions();
        onSaved(next);
      }}
    />
  </${Panel}>`;
}

render(html`<${App} />`, document.getElementById('app'));
