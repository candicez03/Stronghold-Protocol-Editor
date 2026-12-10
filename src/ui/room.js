// “开房”面板：提出两个白话问题，按回答推荐入口，一键开启，并给出可直接转发的分享文字。
import { h } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { useAutoSave, SaveNote } from './autosave.js';
import { ENTRANCES, HOST_PLACES, FRIEND_PLACES, WHO, guessHostPlace, recommend, shareText, guestUrl, fmtBytes, checkFrp } from './core/hosting.js';

const html = htm.bind(h);

const PREFS_KEY = 'sp-editor-room';
function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
  } catch {
    return null;
  }
}
function savePrefs(p) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* 无法保存时忽略，下次重新询问 */
  }
}

const STATE_LABEL = { stopped: '没有打开', preparing: '准备中', starting: '正在连接', running: '已打开', error: '出错了' };
const TOOL_OF = { cloudflare: 'cloudflared', frp: 'frpc' };

export function RoomPanel({ Panel, onClose }) {
  const saved = useMemo(loadPrefs, []);
  const [host, setHost] = useState(saved?.host ?? guessHostPlace(Intl.DateTimeFormat().resolvedOptions().timeZone));
  const [friends, setFriends] = useState(saved?.friends ?? []);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [showAll, setShowAll] = useState(false);

  const busy = info?.entrances.some((e) => e.state === 'preparing' || e.state === 'starting');
  const load = () => api.room().then((i) => { setInfo(i); setError(null); }).catch((err) => setError(err.message));
  useEffect(() => {
    load();
    const t = setInterval(load, busy ? 1000 : 4000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => savePrefs({ host, friends }), [host, friends]);

  const picks = recommend(host, friends);
  const picked = new Set(picks.map((p) => p.entrance));
  const others = Object.keys(ENTRANCES).filter((id) => !picked.has(id));
  const byId = Object.fromEntries((info?.entrances ?? []).map((e) => [e.id, e]));
  const open = (info?.entrances ?? []).filter((e) => e.state === 'running' && e.urls.length);
  const share = shareText(open.map((e) => ({ entrance: e.id, urls: e.urls, for: picks.find((p) => p.entrance === e.id)?.for })), { guests: !!info?.guests });

  const act = async (fn) => {
    try {
      setInfo({ ...info, ...(await fn()) });
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };
  const toggleFriend = (k) => setFriends((f) => (f.includes(k) ? f.filter((x) => x !== k) : [...f, k]));

  return html`<${Panel} title="开房" onClose=${onClose} wide=${true}>
    <div class="room">
      <p class="muted small">把游戏分享给朋友。朋友用浏览器打开链接即可进入房间，无需安装任何软件。编辑器会自动打开入口。开房期间这台电脑需要保持开机，游戏服务器需要保持运行。</p>
      ${info && html`<${GameLine} game=${info.game} />`}

      <h3>房主在哪？</h3>
      <div class="choices-inline">
        ${Object.entries(HOST_PLACES).map(([k, label]) => html`<label><input type="radio" name="room-host" checked=${host === k} onChange=${() => setHost(k)} /> ${label}</label>`)}
      </div>
      <p class="muted small">根据这台电脑的时区推测，不对请修改。</p>

      <h3>朋友在哪？（可以多选）</h3>
      <div class="choices-col">
        ${Object.entries(FRIEND_PLACES).map(([k, label]) => html`<label><input type="checkbox" checked=${friends.includes(k)} onChange=${() => toggleFriend(k)} /> ${label}</label>`)}
      </div>

      ${error && html`<div class="error-box"><strong>${error}</strong></div>`}

      ${friends.length > 0 && html`<h3>推荐这样开</h3>`}
      ${info &&
      picks.map((p) => html`<${EntranceCard} key=${p.entrance} id=${p.entrance} entrance=${byId[p.entrance]} pick=${p} info=${info} act=${act} />`)}
      ${info &&
      others.length > 0 &&
      html`<p class="small"><button class="link" onClick=${() => setShowAll(!showAll)}>${showAll ? '收起其他入口' : `其他入口（${others.length}）`}</button></p>
        ${showAll && others.map((id) => html`<${EntranceCard} key=${id} id=${id} entrance=${byId[id]} info=${info} act=${act} />`)}`}

      ${info &&
      html`<h3>让朋友提建议</h3>
        <label class="small"><input type="checkbox" checked=${info.guests} onChange=${(e) => act(() => api.roomGuests(e.currentTarget.checked))} /> 允许朋友查看这个工程的新内容并提建议</label>
        <p class="muted small">朋友在游戏链接后加上 <span class="mono">/editor/</span> 打开页面，可以看到新盟约、新召唤物和改过的数值（名字、数值和说明），并对每一项提建议。建议会出现在顶栏的“待批准”中，由房主决定如何处理。朋友无法修改任何内容。</p>
        ${info.guests &&
        open.length > 0 &&
        html`<ul class="room-urls">${open.flatMap((e) => e.urls).map((u) => html`<li><a href=${guestUrl(u)} target="_blank" rel="noopener" class="mono">${guestUrl(u)}</a></li>`)}</ul>`}`}

      ${open.length > 0 &&
      html`<h3>发给朋友</h3>
        <${ShareCard} text=${share} />`}

      ${info && html`<${TrafficSection} info=${info} />`}

      ${info &&
      html`<label class="small muted mirror-line"><input type="checkbox" checked=${info.mirror} onChange=${(e) => act(() => api.roomMirror(e.currentTarget.checked))} /> 下载 cloudflared 和 frpc 时使用 GitHub 国内加速（与下载原版共用此设置）</label>`}
    </div>
  </${Panel}>`;
}

function GameLine({ game }) {
  if (game.status === 'running' || game.status === 'external') return html`<p class="small"><span class="dot ok"></span> 游戏服务器在运行。</p>`;
  if (game.status === 'starting') return html`<p class="small">游戏服务器启动中…</p>`;
  if (game.status === 'error') return html`<div class="error-box small">游戏服务器出错了：${game.error}。可以在“原版…”面板中查看输出。</div>`;
  return html`<p class="small muted">游戏服务器未运行，打开任意入口时会自动启动。</p>`;
}

function Badges({ id }) {
  const m = ENTRANCES[id];
  return html`<span class="room-badges">
    <span class=${`tag ${m.account ? 'warn' : 'ok'}`}>${m.account ? '要自己的服务器' : '免注册'}</span>
    <span class=${`tag ${m.money ? 'warn' : 'ok'}`}>${m.money ? '服务器要花钱' : '免费'}</span>
  </span>`;
}

function EntranceCard({ id, entrance, pick, info, act }) {
  const meta = ENTRANCES[id];
  const e = entrance ?? { state: 'stopped', urls: [], log: [] };
  const [showLog, setShowLog] = useState(false);
  const tool = TOOL_OF[id] && info.tools[TOOL_OF[id]];
  const on = e.state === 'running' || e.state === 'preparing' || e.state === 'starting';
  return html`<div class=${`room-card ${e.state}`}>
    <div class="room-card-head">
      <strong>${meta.label}</strong>
      ${pick?.primary && html`<span class="tag accent">推荐</span>`}
      <${Badges} id=${id} />
      <span class="spacer"></span>
      <span class=${`small state-${e.state}`}>${STATE_LABEL[e.state] ?? e.state}</span>
    </div>
    ${pick
      ? html`<ul class="room-reasons small">${pick.reasons.map((r) => html`<li><strong>${WHO[r.who]}的朋友：</strong>${r.text}</li>`)}</ul>`
      : html`<p class="small muted">${meta.about}</p>`}
    ${pick && html`<details class="small muted"><summary>关于这个入口</summary>${meta.about}</details>`}
    ${id === 'frp' && !on && html`<${FrpForm} frp=${info.frp} secure=${info.secure} act=${act} />`}
    ${e.state === 'preparing' && tool?.state === 'downloading' && html`<p class="small">正在下载 ${TOOL_OF[id]}：${fmtBytes(tool.received)} / ${fmtBytes(tool.total)}</p>`}
    ${e.state === 'preparing' && tool?.state === 'verifying' && html`<p class="small">正在校验 ${TOOL_OF[id]}…</p>`}
    ${e.state === 'starting' && html`<p class="small">正在连接…${id === 'cloudflare' ? '通常需要十几秒。' : ''}</p>`}
    ${e.error && html`<div class="error-box small">${e.error}</div>`}
    ${e.state === 'running' &&
    html`<ul class="room-urls">
        ${e.urls.map((u) => html`<li><a href=${u} target="_blank" rel="noopener" class="mono">${u}</a></li>`)}
      </ul>
      <${Health} health=${e.health} />`}
    <div class="actions">
      ${on
        ? html`<button onClick=${() => act(() => api.roomStop(id))}>关闭这个入口</button>`
        : html`<button class=${pick?.primary ? 'primary' : ''} onClick=${() => act(() => api.roomStart(id))}>${e.state === 'error' ? '重新打开' : '打开'}</button>`}
      ${e.log?.length > 0 && html`<button class="ghost small" onClick=${() => setShowLog(!showLog)}>${showLog ? '收起输出' : '查看输出'}</button>`}
    </div>
    ${showLog && html`<pre class="log">${e.log.join('\n')}</pre>`}
  </div>`;
}

function Health({ health }) {
  if (!health) return html`<p class="small muted">正在通过这个链接访问本机，确认可以打开…</p>`;
  if (health.ok) return html`<p class="small"><span class="dot ok"></span> 通过这个链接访问本机正常（${health.ms} ms）。这只说明入口可用，朋友那边的速度需要问朋友。</p>`;
  if (health.fails < 2) return html`<p class="small muted">访问本机失败，即将重试。隧道偶尔会断开后自动重连。</p>`;
  return html`<p class="small warn">${health.error}（连续 ${health.fails} 次）。朋友现在可能也无法进入，可以关闭这个入口后重新打开，或者换用其他入口。</p>`;
}

function FrpForm({ frp, secure, act }) {
  const [form, setForm] = useState({ serverAddr: frp.serverAddr, serverPort: frp.serverPort, remotePort: frp.remotePort, publicUrl: frp.publicUrl, token: '' });
  const problems = checkFrp(form);
  // 每修改一项即保存（填写完整且没有问题时）；令牌保存后清空输入框
  const s = useAutoSave(async (next) => {
    let failed = null;
    await act(async () => {
      try {
        return await api.roomFrp({ ...next, token: next.token ? next.token : undefined });
      } catch (err) {
        failed = err;
        throw err;
      }
    });
    if (failed) throw failed;
    if (next.token) setForm((f) => ({ ...f, token: '' }));
  });
  const set = (k) => (ev) => setForm({ ...form, [k]: ev.currentTarget.value });
  const commit = (k) => (ev) => {
    const next = { ...form, [k]: ev.currentTarget.value };
    if (!checkFrp(next).length) s.commit(next);
  };
  const field = (k, label, props = {}) => html`<label class="field small">
    <span>${label}</span>
    <input value=${form[k]} onInput=${set(k)} onChange=${commit(k)} ...${props} />
    ${problems.find((p) => p.field === k) && form[k] !== '' && html`<span class="error">${problems.find((p) => p.field === k).message}</span>`}
  </label>`;
  return html`<div class="frp-form">
    ${field('serverAddr', '服务器地址（域名或 IP）', { placeholder: 'frp.example.com' })}
    <div class="form-grid">
      ${field('serverPort', '服务器端口（frps 的 bindPort）', { inputmode: 'numeric' })}
      ${field('remotePort', '对外端口（朋友连的端口）', { inputmode: 'numeric', placeholder: '例如 6000' })}
    </div>
    ${field('token', frp.hasToken ? '令牌（已保存，不修改请留空）' : '令牌（frps 的 auth.token，没有请留空）', { type: 'password', autocomplete: 'off' })}
    ${field('publicUrl', '分享链接（可选。服务器配置了域名或 https 时填写，默认为 http://地址:对外端口/）')}
    <p class="muted small">${secure ? '令牌用系统钥匙串加密后保存在这台电脑上。' : '令牌保存在这台电脑的编辑器数据文件夹中，未加密。'}服务器上的 frps 需要允许这个对外端口。</p>
    <${SaveNote} s=${s} idle=${problems.length ? '填写完整且没有问题后自动保存' : '修改后自动保存'} />
  </div>`;
}

function ShareCard({ text }) {
  const [copied, setCopied] = useState(false);
  const copy = async (ev) => {
    const area = ev.currentTarget.closest('.share-card').querySelector('textarea');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      area.select();
      document.execCommand('copy');
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return html`<div class="share-card">
    <textarea readonly rows=${Math.min(12, text.split('\n').length + 1)}>${text}</textarea>
    <div class="actions">
      <button class="primary" onClick=${copy}>${copied ? '已复制' : '复制，发到微信 / QQ / Discord'}</button>
    </div>
  </div>`;
}

const CATEGORY_LABEL = { assets: '美术和音频', local: '本地提取的素材', data: '数据和代码', ws: '对局' };

function TrafficSection({ info }) {
  const rows = Object.entries(info.traffic).filter(([, t]) => t.requests > 0);
  if (!rows.length) return null;
  return html`<h3>朋友的流量</h3>
    <p class="muted small">这台电脑发给朋友的数据，从本次打开编辑器开始统计。房间卡顿时先看这里，瓶颈通常是宽带的上传速度和隧道的限速。</p>
    <table class="traffic">
      <thead><tr><th>入口</th><th>在线</th><th>共发出</th><th>其中</th></tr></thead>
      <tbody>
        ${rows.map(([id, t]) => {
          const total = Object.values(t.bytes).reduce((a, b) => a + b, 0);
          const parts = Object.entries(t.bytes).filter(([, n]) => n > 0).map(([k, n]) => `${CATEGORY_LABEL[k]} ${fmtBytes(n)}`).join('，');
          return html`<tr><td>${ENTRANCES[id]?.short ?? id}</td><td>${t.guests} 人</td><td>${fmtBytes(total)}</td><td class="small">${parts}</td></tr>`;
        })}
      </tbody>
    </table>`;
}
