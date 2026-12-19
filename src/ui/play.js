// “导出和试玩”面板：从上到下依次为导出并检查、自动试几场、进入游戏；以及顶栏的游戏状态。
import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { artChanged } from './art.js';
import { reveal } from './common.js';
import { TrialSection } from './trial.js';

const html = htm.bind(h);

/**
 * @param {{ Panel: any, focus?: 'trial' | 'game' | null, result: any, setResult: (r: any) => void, rev: number, pluginName: string,
 *   onClose: () => void, onJump: (target: any, label: string) => void, onSettings: () => void, onPlugins: () => void, onRoom: () => void }} p
 *   focus：打开时滚动到的一步；result / setResult：上次导出的结果（关闭面板后保留）；rev：见 ExportSection
 */
export function PlayPanel({ Panel, focus = null, result, setResult, rev, pluginName, onClose, onJump, onSettings, onPlugins, onRoom }) {
  const box = useRef(null);
  useEffect(() => {
    const el = focus && box.current?.querySelector(`[data-step="${focus}"]`);
    if (el) reveal(el);
  }, [focus]);
  return html`<${Panel} title="导出和试玩" onClose=${onClose} wide=${true}>
    <div class="play-steps" ref=${box}>
      <section data-step="export">
        <h3>1. 导出并检查</h3>
        <${ExportSection} result=${result} setResult=${setResult} rev=${rev} onJump=${onJump} onSettings=${onSettings} />
        <button class="link small" onClick=${onPlugins} title="查看、删除、恢复原版 plugins 文件夹中的插件">管理已导出的插件…</button>
      </section>
      <section data-step="trial">
        <h3>2. 自动试一下 <span class="chip">可选</span></h3>
        <${TrialSection} />
      </section>
      <section data-step="game">
        <h3>3. 进入游戏</h3>
        <${GameSection} pluginName=${pluginName} focused=${focus === 'game'} />
        <p class="small">和朋友一起玩：<button class="link" onClick=${onRoom}>开房…</button></p>
      </section>
    </div>
  </${Panel}>`;
}

// ---- 1. 导出并检查 ----

/**
 * rev：工程的当前版本（每保存一次加一）。上次的检查结果基于其他版本（例如点击“去修改”后做了修改）时，
 * 打开面板会自动重新导出并检查，不显示过时的问题。
 */
function ExportSection({ result, setResult, onJump, onSettings, rev }) {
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
  return html`<div>
    ${busy && html`<p class="muted">${stale ? '工程已修改，正在重新导出并检查…' : '正在生成插件并用原版检查器检查…'}</p>`}
    ${error && html`<div class="error">${error}</div>`}
    ${result && !busy &&
    html`<div>
      ${stale && html`<div class="warn-box small">检查后工程又有修改，下面的结果可能已过时。<button class="small" onClick=${run}>重新导出并检查</button></div>`}
      ${result.ok
        ? html`<div class="ok-box">
            <strong>导出成功，原版检查通过。</strong>
            <p class="small">插件位于原版的 <code>plugins/${result.pluginId}</code>。原版会自动识别新版本，游戏正在运行时无需重启。</p>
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
  </div>`;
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

// ---- 3. 原版游戏服务器：启动、停止、打开 ----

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

/** 顶栏的游戏状态：只在启动中、运行中或出错时显示；启动在“导出和试玩”中进行。 */
export function GameStatus({ onShow }) {
  const [info] = useGameInfo();
  useEffect(() => {
    if (openWhenReady && info?.status === 'running') openGame(info);
    if (info?.status === 'error' || info?.status === 'stopped') openWhenReady = false;
  }, [info?.status]);
  if (!info || info.status === 'stopped') return null;
  if (info.status === 'error') return html`<button class="error-button" onClick=${onShow}>游戏启动失败</button>`;
  if (info.status === 'starting') return html`<button class="ghost" onClick=${onShow} title=${info.log?.at(-1) ?? ''}>游戏启动中…</button>`;
  return html`<span class="game-control">
    <a class="button" href=${info.url} target="_blank" rel="noopener" title=${info.status === 'external' ? '使用已在运行的原版' : '在浏览器中打开游戏'}>打开游戏 ↗</a>
    ${info.runtimeWarning && html`<button class="error-button small" onClick=${onShow} title=${info.runtimeWarning}>脚本插件无法进入房间</button>`}
  </span>`;
}

const GAME_STATUS = { stopped: '没有运行', starting: '启动中…', running: '运行中', external: '运行中（已在运行的原版）', error: '出错' };

function GameSection({ pluginName, focused }) {
  const [info, setInfo] = useGameInfo();
  const [autoOpen, setAutoOpen] = useState(autoOpenGame);
  const [assets, setAssets] = useState(null);
  const loadAssets = () => api.assets().then(setAssets).catch(() => {});
  useEffect(() => {
    loadAssets();
  }, []);
  const start = async () => {
    try {
      setInfo((i) => ({ ...(i ?? {}), status: 'starting' }));
      const next = await api.startGame();
      gameStarted(next);
      setInfo(next);
    } catch (err) {
      setInfo((i) => ({ ...(i ?? {}), status: 'error', error: err.message }));
    }
  };
  if (!info) return null;
  const on = info.status === 'running' || info.status === 'external';
  const busy = info.status === 'running' || info.status === 'starting';
  // 尚无美术和音频：先选择下载或直接启动
  const noAssets = assets && (!assets.hasAssets || assets.task.state === 'running');
  return html`<div>
    ${info.error && html`<div class="error-box"><strong>${info.error}</strong></div>`}
    ${info.runtimeWarning && html`<div class="error-box"><strong>${info.runtimeWarning}</strong></div>`}
    ${noAssets && !busy && html`<${AssetsSection} gameBusy=${busy} onStart=${start} onDone=${loadAssets} />`}
    <div class="actions">
      ${on && html`<a class="button primary" href=${info.url} target="_blank" rel="noopener">打开游戏 ↗</a>`}
      ${!on && !noAssets && html`<button class="primary" onClick=${start} disabled=${busy}>${info.status === 'starting' ? '启动中…' : '启动游戏'}</button>`}
      ${busy && html`<button onClick=${async () => setInfo(await api.stopGame())} title="停止编辑器启动的游戏服务器">停止</button>`}
      <span class="muted small">${GAME_STATUS[info.status]}</span>
    </div>
    <ul class="small">
      <li>快速试效果：在游戏中点击“独立模拟”，勾选“测试房间”。对局中按 ${'`'} 键打开测试面板，可以直接拿干员、改资金、激活高档位。</li>
      <li>正式游玩：点击“同盟模拟”→“创建同盟”，开始一局普通对局。</li>
      <li>两种方式都要在房间的“原版 / 插件”面板中选择“${pluginName}”。</li>
    </ul>
    <details class="small" open=${focused || info.status === 'error'}>
      <summary>游戏设置、美术和音频、输出</summary>
      <label class="check"><input type="checkbox" checked=${autoOpen} onChange=${(e) => { setAutoOpenGame(e.target.checked); setAutoOpen(e.target.checked); }} /> 启动游戏后自动在浏览器中打开</label>
      <p class="muted small">地址：${info.url}。编辑器启动的游戏会开启沙箱脚本（召唤物等功能需要）和测试模式。端口被其他程序占用时，请先关闭该程序。${info.runtime ? ` 运行环境：${info.runtime}。` : ''}</p>
      ${!(noAssets && !busy) && html`<${AssetsSection} gameBusy=${busy} onStart=${start} onDone=${loadAssets} />`}
      ${info.log?.length > 0 && html`<h4>游戏的输出</h4><pre class="log">${info.log.join('\n')}</pre>`}
    </details>
  </div>`;
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString() : '');

/** 美术和音频：是否缺失、上次补全的结果、下载进度。onDone：下载结束。 */
function AssetsSection({ gameBusy, onStart, onDone }) {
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
      onDone();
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
    <h4>美术和音频</h4>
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
