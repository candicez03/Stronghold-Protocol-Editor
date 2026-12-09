// 新召唤物：名字、攻击方式、属性、普通攻击倍率、技能、外观。它自己不会出场，要在盟约（新盟约或官方盟约）的效果里选「战斗开始时出现召唤物」。
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { ImageEditor } from './imageEditor.js';
import { ArtImage } from './art.js';

const html = htm.bind(h);

let optionsCache = null;
export function resetSummonOptions() {
  optionsCache = null;
}

/**
 * @param {{ summonKey: string, focusSection: string | null, onChanged: (state: any) => void, onDeleted: (state: any) => void,
 *   openBond: (target: { key: string, official: boolean }) => void }} props
 */
export function SummonEditor({ summonKey, focusSection, onChanged, onDeleted, openBond }) {
  const [view, setView] = useState(null);
  const [options, setOptions] = useState(optionsCache);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api.summon(summonKey).then(setView).catch((e) => setError(e.message));
    if (!optionsCache) api.summonOptions().then((o) => { optionsCache = o; setOptions(o); }).catch(() => {});
  }, [summonKey]);
  useEffect(() => {
    if (!view || !focusSection) return;
    document.querySelector(`[data-section="${CSS.escape(focusSection)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [!!view, focusSection]);

  const save = async (patch) => {
    setSaving(true);
    setError(null);
    try {
      const out = await api.updateSummon(summonKey, patch);
      setView(out.view);
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!confirm(`删除新召唤物「${view.summon.name}」？这一步不能撤销。`)) return;
    try {
      onDeleted((await api.removeSummon(summonKey)).state);
    } catch (err) {
      setError(err.message);
    }
  };

  if (error && !view) return html`<div class="error">${error}</div>`;
  if (!view || !options) return html`<div class="muted pad">正在读取…</div>`;
  const s = view.summon;
  const issues = (section) => [...view.problems.filter((p) => p.section === section).map((p) => ({ ...p, level: 'problem' })), ...view.warnings.filter((p) => p.section === section).map((p) => ({ ...p, level: 'warning' }))];
  const style = options.styles.find((x) => x.id === s.style);
  return html`
    <article class="record newbond">
      <header>
        <h2>${s.name || '（没有名字）'} <span class="chip">新召唤物</span></h2>
        <div class="muted small">${saving ? '正在保存…' : '每次修改都会自动保存到工程里。'}</div>
        <div class="muted small mono">tokens / ${view.recordId}</div>
      </header>
      ${error && html`<div class="error">${error}</div>`}
      <section data-section="usage">
        <h3>怎么出场</h3>
        ${view.usedBy.length
          ? html`<p>用到它的盟约：${view.usedBy.map((b, i) => html`${i ? '、' : ''}<button class="link" onClick=${() => openBond(b)}>${b.name}${b.official ? '（官方）' : ''}</button>`)}</p>`
          : html`<p class="muted">还没有盟约用它。到新盟约的「效果」，或者官方盟约页面的「在插件里改这个盟约的效果」，加一条「战斗开始时出现召唤物」，选这个召唤物。</p>`}
        ${view.usedBy.length > 0 && !view.spawned && html`<p class="muted">还没有盟约让它出场（只有填充弹药之类的效果）：再加一条「战斗开始时出现召唤物」。</p>`}
        <p class="muted small">召唤物由盟约在战斗开始时放到这名玩家的半场里（离干员最近的空位；或者地图最左侧，在地图外面、不占部署格、敌人打不到，攻击范围从那里往前覆盖整行），不需要玩家自己摆。</p>
      </section>
      <section data-section="basic">
        <h3>基本</h3>
        <${Issues} list=${issues('basic')} />
        <div class="form-grid">
          <label class="field">
            <span>名字</span>
            <input value=${s.name} maxlength="24" onChange=${(e) => save({ name: e.currentTarget.value.trim() })} />
          </label>
          <label class="field">
            <span>攻击方式</span>
            <select value=${s.style} onChange=${(e) => save({ style: e.currentTarget.value })}>
              ${options.styles.map((x) => html`<option value=${x.id}>${x.label}</option>`)}
            </select>
          </label>
        </div>
        <label class="field">
          <span>说明（玩家点开召唤物时看到；不写就按攻击方式和技能生成）</span>
          <textarea rows="3" maxlength="500" value=${s.desc} placeholder=${view.desc ?? style?.label ?? ''} onChange=${(e) => save({ desc: e.currentTarget.value })}></textarea>
        </label>
      </section>
      <section data-section="stats">
        <h3>属性</h3>
        <div class="form-grid">
          ${Object.entries(options.stats).map(([k, def]) => html`<label class="field">
            <span>${def.label}<span class="muted small">（${def.min}–${def.max}）</span></span>
            <input type="number" min=${def.min} max=${def.max} step=${def.step} value=${s.stats[k]}
              disabled=${k === 'atk' && s.style === 'wall'}
              onChange=${(e) => save({ stats: { [k]: Number(e.currentTarget.value) } })} />
          </label>`)}
          ${s.style !== 'wall' && html`<label class="field">
            <span>${options.atkScale.label}<span class="muted small">（攻击力的百分之几，${options.atkScale.min * 100}%–${options.atkScale.max * 100}%）</span></span>
            <span class="input-row"><input type="number" min=${options.atkScale.min * 100} max=${options.atkScale.max * 100} step="10" value=${Math.round(s.atkScale * 100)}
              onChange=${(e) => save({ atkScale: Number(e.currentTarget.value) / 100 })} /> %</span>
          </label>`}
        </div>
      </section>
      ${s.style !== 'wall' && html`<${RangeSection} s=${s} save=${save} options=${options} issues=${issues('range')} />`}
      <${SkillSection} s=${s} save=${save} options=${options} issues=${issues('skill')} />
      <${LookSection} s=${s} save=${save} options=${options} issues=${issues('look')} />
      <section class="danger-zone">
        <button class="ghost" onClick=${remove}>删除这个新召唤物</button>
      </section>
    </article>`;
}

function Issues({ list }) {
  if (!list.length) return null;
  return html`<ul class="inline-issues">
    ${list.map((p) => html`<li class=${p.level}><span class="tag">${p.level === 'warning' ? '提示' : '问题'}</span> ${p.message}</li>`)}
  </ul>`;
}

// ---- 攻击范围：在格子上点或按住拖着刷，每行可以一直延伸到地图尽头 ----

const cellKey = (r, c) => `${r},${c}`;

function RangeSection({ s, save, options, issues }) {
  const V = options.rangeView;
  // 没画过时显示攻击方式的默认范围（画了就变成自己的）
  const base = s.range ?? { cells: options.styleRanges[s.style] ?? [], far: [] };
  const [draft, setDraft] = useState(null);
  const paint = useRef(null); // { on: true / false }：按下时这一格是加还是去掉
  const cur = draft ?? base;
  const on = new Set(cur.cells.map(([r, c]) => cellKey(r, c)));
  const far = new Set(cur.far);
  const total = cur.cells.length + cur.far.length * (options.rangeFar - V.c1);
  const latest = useRef(null); // 刷的过程中最新的范围（松开时保存它，不等重画）
  const setCell = (r, c, value) => {
    const from = latest.current ?? cur;
    const next = new Set(from.cells.map(([a, b]) => cellKey(a, b)));
    if (value) next.add(cellKey(r, c));
    else next.delete(cellKey(r, c));
    latest.current = { cells: [...next].map((k) => k.split(',').map(Number)), far: [...from.far] };
    setDraft(latest.current);
  };
  const commit = () => {
    if (!paint.current) return;
    paint.current = null;
    const range = latest.current;
    latest.current = null;
    if (range) save({ range }).finally(() => setDraft(null));
    else setDraft(null);
  };
  useEffect(() => {
    window.addEventListener('pointerup', commit);
    return () => window.removeEventListener('pointerup', commit);
  });
  const rows = [];
  for (let r = V.r0; r <= V.r1; r++) rows.push(r);
  const cols = [];
  for (let c = V.c0; c <= V.c1; c++) cols.push(c);
  return html`<section data-section="range">
    <h3>攻击范围</h3>
    <${Issues} list=${issues} />
    <p class="muted small">召唤物朝右（敌人从右边来）。◆ 是它自己站的格子。点格子加上或去掉，按住拖着可以一次刷一片；
      每行最右边的「→」让这一行一直延伸到地图尽头（无限长的直线）。出现在地图最左侧的召唤物配上「前方整行」，可以打穿整个地图。</p>
    <div class="input-row">
      ${options.rangePresets.map((p) => html`<button class="small" onClick=${() => save({ range: p.range })}>${p.label}</button>`)}
      <button class="small ghost" onClick=${() => save({ range: { cells: [], far: [] } })}>清空</button>
      ${s.range && html`<button class="small ghost" onClick=${() => save({ range: null })}>用攻击方式的默认范围</button>`}
    </div>
    <div class="range-grid" role="grid" aria-label="攻击范围" style=${`grid-template-columns: repeat(${cols.length}, 26px) 34px`}
      onPointerMove=${(e) => {
        // 按住拖着刷（触屏的指针一直落在按下的那一格上，所以按位置找格子）
        if (!paint.current) return;
        const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.range-cell');
        if (!cell) return;
        const r = Number(cell.dataset.r);
        const c = Number(cell.dataset.c);
        const now = (latest.current ?? cur).cells.some(([a, b]) => a === r && b === c);
        if (now !== paint.current.on) setCell(r, c, paint.current.on);
      }}>
      ${rows.map((r) => html`
        ${cols.map((c) => {
          const lit = on.has(cellKey(r, c));
          const self = r === 0 && c === 0;
          return html`<button type="button" role="gridcell" class=${`range-cell${lit ? ' on' : ''}${self ? ' self' : ''}`} data-r=${r} data-c=${c}
            aria-label=${`${r === 0 ? '同一行' : r < 0 ? `上方第 ${-r} 行` : `下方第 ${r} 行`}，${c === 0 ? '同一列' : c > 0 ? `前方第 ${c} 格` : `后方第 ${-c} 格`}`}
            aria-pressed=${lit ? 'true' : 'false'}
            onPointerDown=${(e) => { e.preventDefault(); paint.current = { on: !lit }; setCell(r, c, !lit); }}
          >${self ? '◆' : ''}</button>`;
        })}
        <button type="button" class=${`range-far${far.has(r) ? ' on' : ''}`} aria-pressed=${far.has(r) ? 'true' : 'false'}
          title="这一行一直延伸到地图尽头" aria-label=${`${r === 0 ? '同一行' : r < 0 ? `上方第 ${-r} 行` : `下方第 ${r} 行`}一直延伸到地图尽头`}
          onClick=${() => save({ range: { cells: cur.cells, far: far.has(r) ? cur.far.filter((x) => x !== r) : [...cur.far, r] } })}>→</button>
      `)}
    </div>
    <p class="muted small">${s.range ? `自己画的范围，共 ${total} 格${cur.far.length ? '（包括延伸到地图尽头的）' : ''}。` : '现在是攻击方式的默认范围；点格子或上面的按钮就改成自己的。'}</p>
  </section>`;
}

// ---- 技能：弹药型（装填几发、每次攻击消耗几发，打完结束）或持续型 ----

function SkillSection({ s, save, options, issues }) {
  if (s.style === 'wall') return null;
  const k = s.skill;
  if (!k) {
    return html`<section data-section="skill">
      <h3>技能</h3>
      <p class="muted">没有技能：只做普通攻击。</p>
      <button class="small" onClick=${() => save({ skill: {} })}>加一个技能</button>
    </section>`;
  }
  const F = options.skillFields;
  const set = (patch) => save({ skill: patch });
  const num = (f, { pct = false, int = false } = {}) => {
    const def = F[f];
    const shown = pct ? Math.round(k[f] * 1000) / 10 : k[f];
    return html`<label class="field">
      <span>${def.label}<span class="muted small">（${pct ? `${def.min * 100}%–${def.max * 100}%` : `${def.min}–${def.max}`}）</span></span>
      <span class="input-row"><input type="number" min=${pct ? def.min * 100 : def.min} max=${pct ? def.max * 100 : def.max} step=${pct ? 5 : def.step} value=${shown}
        onChange=${(e) => { const v = Number(e.currentTarget.value); set({ [f]: pct ? v / 100 : int ? Math.trunc(v) : v }); }} />${pct ? ' %' : ''}</span>
    </label>`;
  };
  return html`<section data-section="skill" class="skill-box">
    <h3>技能</h3>
    <${Issues} list=${issues} />
    <div class="form-grid">
      <label class="field">
        <span>名字</span>
        <input value=${k.name} maxlength="24" onChange=${(e) => set({ name: e.currentTarget.value.trim() })} />
      </label>
      <div class="field">
        <span>类型</span>
        <span class="input-row">
          <label class="choice inline"><input type="radio" checked=${k.kind === 'ammo'} onChange=${() => set({ kind: 'ammo' })} />弹药型（打完弹药结束）</label>
          <label class="choice inline"><input type="radio" checked=${k.kind === 'duration'} onChange=${() => set({ kind: 'duration' })} />持续一段时间</label>
        </span>
      </div>
      <label class="field">
        <span>什么时候开启（技力满了以后）</span>
        <select value=${k.trigger} onChange=${(e) => set({ trigger: e.currentTarget.value })}>
          ${options.skillTriggers.map((x) => html`<option value=${x.id}>${x.label}</option>`)}
        </select>
      </label>
      <label class="field">
        <span>技能期间的攻击</span>
        <select value=${k.attack} onChange=${(e) => set({ attack: e.currentTarget.value })}>
          ${options.skillAttacks.map((x) => html`<option value=${x.id}>${x.label}</option>`)}
        </select>
      </label>
    </div>
    <div class="form-grid">
      ${num('spCost', { int: true })}
      ${num('initSp', { int: true })}
      ${num('spPerSec')}
      ${k.kind === 'ammo' ? [num('ammo', { int: true }), num('perAttack', { int: true })] : num('duration', { int: true })}
      ${num('atkPct', { pct: true })}
      ${num('bat')}
      ${num('scale', { pct: true })}
    </div>
    ${k.kind === 'ammo' &&
    html`<p class="muted small">弹药型技能：每次开启装填「每次开启装填的弹药」发，每次攻击消耗「每次攻击消耗的弹药」发，不够一次攻击时结束。
      盟约效果「成员每消耗1发弹药…给召唤物填充弹药」填进来的弹药也算：技能正在打时会多打几次，没在打时留到下一次开启。</p>`}
    <button class="ghost small" onClick=${() => save({ skill: null })}>去掉技能</button>
  </section>`;
}

function LookSection({ s, save, options, issues }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null); // 正在调整的图片：刚选的文件，或者已经存着的 PNG
  const file = useRef(null);
  const current = s.look?.ref ? options.looks.find((l) => l.key === s.look.ref) : null;
  const upload = (e) => {
    const f = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (f) setEditing(f);
  };
  const needle = q.trim().toLowerCase();
  const looks = options.looks.filter((l) => !needle || `${l.name} ${l.key}`.toLowerCase().includes(needle));
  return html`<section data-section="look">
    <h3>外观</h3>
    <${Issues} list=${issues} />
    <div class="input-row">
      <span class="look-preview">
        ${s.look?.png ? html`<img src=${`data:image/png;base64,${s.look.png}`} alt="" />` : current ? html`<${LookImage} look=${current} />` : html`<span class="icon-missing small">无</span>`}
      </span>
      <span class="muted small">${s.look?.png ? '上传的图片：战斗里显示成菱形头像（没有动作）' : current ? `借用官方外观：${current.name}（官方模型和动作）` : '还没有外观'}</span>
      <button class="small" onClick=${() => setOpen(!open)}>借用官方召唤物外观</button>
      <button class="small" onClick=${() => file.current?.click()}>上传图片…</button>
      ${s.look?.png && html`<button class="small" onClick=${() => setEditing(s.look.png)}>调整图片…</button>`}
      ${s.look && html`<button class="ghost small" onClick=${() => save({ look: null })}>清除</button>`}
      <input ref=${file} type="file" accept="image/*" hidden onChange=${upload} />
    </div>
    ${editing &&
    html`<${ImageEditor}
      target="summon"
      source=${editing}
      onCancel=${() => setEditing(null)}
      onDone=${async (png) => {
        await save({ look: { png } });
        setEditing(null);
        setOpen(false);
      }}
    />`}
    ${open &&
    html`<div>
      <input type="search" placeholder="搜索召唤物名字…" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
      <div class="icon-grid look-grid">
        ${looks.map((l) => html`<button class=${s.look?.ref === l.key ? 'active' : ''} title=${l.key} onClick=${() => { save({ look: { ref: l.key } }); setOpen(false); }}>
          <${LookImage} look=${l} /><span class="small">${l.name}</span>
        </button>`)}
      </div>
    </div>`}
    <p class="muted small">借用官方外观时插件里只写引用，不带任何官方文件。上传的图片可以缩放、拖动、把背景色变透明，存成 256×256 的 PNG 放进插件里。</p>
  </section>`;
}

function LookImage({ look }) {
  return html`<${ArtImage} src=${`/api/summon-look?key=${encodeURIComponent(look.key)}`}
    fallback=${html`<span class="icon-missing" title="这份原版还没有下载美术：到「原版游戏」面板下载美术后就能看到">${look.name.slice(0, 2)}</span>`} />`;
}
