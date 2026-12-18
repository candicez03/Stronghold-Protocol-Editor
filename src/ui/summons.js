// 新召唤物：名字、攻击方式、属性、普通攻击倍率、技能、外观。召唤物不会自行出场，需要在盟约（新盟约或官方盟约）的效果中选择“战斗开始时出现召唤物”。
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
  const [removeError, setRemoveError] = useState(null);
  const remove = async () => {
    if (!confirm(`删除新召唤物“${view.summon.name}”？此操作无法撤销。`)) return;
    setRemoveError(null);
    try {
      onDeleted((await api.removeSummon(summonKey)).state);
    } catch (err) {
      setRemoveError(err.message); // 显示在按钮旁边：页面顶部的错误提示在这里看不到
    }
  };

  if (error && !view) return html`<div class="error">${error}</div>`;
  if (!view || !options) return html`<div class="muted pad">正在读取…</div>`;
  const s = view.summon;
  const issues = (section) => [...view.problems.filter((p) => p.section === section).map((p) => ({ ...p, level: 'problem' })), ...view.warnings.filter((p) => p.section === section).map((p) => ({ ...p, level: 'warning' }))];
  const style = options.styles.find((x) => x.id === s.style);
  const bondLinks = view.usedBy.map((b, i) => html`${i ? '、' : ''}<button class="link" onClick=${() => openBond(b)}>${b.name}${b.official ? '（官方）' : ''}</button>`);
  return html`
    <article class="record newbond">
      <header>
        <h2>${s.name || '（没有名字）'} <span class="chip">新召唤物</span></h2>
        <div class="muted small">${saving ? '正在保存…' : '修改会自动保存到工程中。'}</div>
        <div class="muted small mono">tokens / ${view.recordId}</div>
      </header>
      ${error && html`<div class="error">${error}</div>`}
      <section data-section="usage">
        <h3>出场方式</h3>
        ${view.usedBy.length
          ? html`<p>用到它的盟约：${bondLinks}</p>`
          : html`<p class="muted">还没有盟约使用它。在新盟约的“效果”或官方盟约页面的“在插件里改这个盟约的效果”中，添加一条“战斗开始时出现召唤物”，并选择这个召唤物。</p>`}
        ${view.usedBy.length > 0 && !view.spawned && html`<p class="muted">还没有盟约让它出场（只有填充弹药等效果），请再添加一条“战斗开始时出现召唤物”。</p>`}
        <p class="muted small">召唤物由盟约在战斗开始时放到玩家的半场，无需玩家手动部署。位置可以是离干员最近的空位，也可以是地图最左侧：那里在地图之外，不占部署格，敌人无法攻击，攻击范围从那里向前覆盖整行。</p>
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
          <span>说明（玩家点开召唤物时显示；留空则按攻击方式和技能生成）</span>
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
            <span>${options.atkScale.label}<span class="muted small">（占攻击力的百分比，${options.atkScale.min * 100}%–${options.atkScale.max * 100}%）</span></span>
            <span class="input-row"><input type="number" min=${options.atkScale.min * 100} max=${options.atkScale.max * 100} step="10" value=${Math.round(s.atkScale * 100)}
              onChange=${(e) => save({ atkScale: Number(e.currentTarget.value) / 100 })} /> %</span>
          </label>`}
        </div>
      </section>
      ${s.style !== 'wall' && html`<${RangeSection} s=${s} save=${save} options=${options} issues=${issues('range')} />`}
      <${SkillSection} s=${s} save=${save} options=${options} issues=${issues('skill')} />
      <${LookSection} s=${s} save=${save} options=${options} issues=${issues('look')} />
      <section class="danger-zone">
        <button class="ghost" onClick=${remove} disabled=${view.usedBy.length > 0}>删除这个新召唤物</button>
        ${view.usedBy.length > 0 && html`<p class="muted small">以下盟约仍在使用这个召唤物，无法删除：${bondLinks}。请先在这些盟约中删除用到它的效果。</p>`}
        ${removeError && html`<div class="error">${removeError}</div>`}
      </section>
    </article>`;
}

function Issues({ list }) {
  if (!list.length) return null;
  return html`<ul class="inline-issues">
    ${list.map((p) => html`<li class=${p.level}><span class="tag">${p.level === 'warning' ? '提示' : '问题'}</span> ${p.message}</li>`)}
  </ul>`;
}

// ---- 攻击范围：在格子上点击或按住刷选，每行可以延伸到地图尽头 ----

const cellKey = (r, c) => `${r},${c}`;

function RangeSection({ s, save, options, issues }) {
  const V = options.rangeView;
  // 未绘制时显示攻击方式的默认范围（绘制后变为自定义范围）
  const base = s.range ?? { cells: options.styleRanges[s.style] ?? [], far: [] };
  const [draft, setDraft] = useState(null);
  const paint = useRef(null); // { on: true / false }：按下时该格为添加还是移除
  const cur = draft ?? base;
  const on = new Set(cur.cells.map(([r, c]) => cellKey(r, c)));
  const far = new Set(cur.far);
  const total = cur.cells.length + cur.far.length * (options.rangeFar - V.c1);
  const latest = useRef(null); // 刷选过程中的最新范围（松开时保存，不等待重绘）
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
    <p class="muted small">召唤物朝右，敌人从右侧来。◆ 是召唤物所在的格子。点击格子可以添加或移除，按住拖动可以一次刷一片。
      每行最右侧的“→”让这一行一直延伸到地图尽头。出现在地图最左侧的召唤物配合“前方整行”，可以覆盖整个地图。</p>
    <div class="input-row">
      ${options.rangePresets.map((p) => html`<button class="small" onClick=${() => save({ range: p.range })}>${p.label}</button>`)}
      <button class="small ghost" onClick=${() => save({ range: { cells: [], far: [] } })}>清空</button>
      ${s.range && html`<button class="small ghost" onClick=${() => save({ range: null })}>用攻击方式的默认范围</button>`}
    </div>
    <div class="range-grid" role="grid" aria-label="攻击范围" style=${`grid-template-columns: repeat(${cols.length}, 26px) 34px`}
      onPointerMove=${(e) => {
        // 按住刷选（触屏的指针始终落在按下的那一格上，因此按位置查找格子）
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
    <p class="muted small">${s.range ? `自定义范围，共 ${total} 格${cur.far.length ? '（包括延伸到地图尽头的行）' : ''}。` : '当前使用攻击方式的默认范围。点击格子或上方的按钮可以改为自定义范围。'}</p>
  </section>`;
}

// ---- 技能：弹药型（装填几发、每次攻击消耗几发，打完结束）或持续型 ----

function SkillSection({ s, save, options, issues }) {
  if (s.style === 'wall') return null;
  const k = s.skill;
  if (!k) {
    return html`<section data-section="skill">
      <h3>技能</h3>
      <p class="muted">没有技能，只进行普通攻击。</p>
      <button class="small" onClick=${() => save({ skill: {} })}>加一个技能</button>
    </section>`;
  }
  const F = options.skillFields;
  const set = (patch) => save({ skill: patch });
  const num = (f, { pct = false, int = false } = {}) => {
    const def = F[f];
    const shown = pct ? Math.round(k[f] * 1000) / 10 : k[f];
    const sign = def.plus ? '+' : '';
    return html`<label class="field">
      <span>${def.label}<span class="muted small">（${pct ? `${sign}${def.min * 100}%–${sign}${def.max * 100}%` : `${def.min}–${def.max}`}）</span></span>
      <span class="input-row">${sign}<input type="number" min=${pct ? def.min * 100 : def.min} max=${pct ? def.max * 100 : def.max} step=${pct ? 5 : def.step} value=${shown}
        onChange=${(e) => { const v = Number(e.currentTarget.value); set({ [f]: pct ? v / 100 : int ? Math.trunc(v) : v }); }} />${pct ? ' %' : ''}</span>
      ${def.hint && html`<span class="muted small">${def.hint}</span>`}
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
          <label class="choice inline"><input type="radio" checked=${k.kind === 'ammo'} onChange=${() => set({ kind: 'ammo' })} />弹药型（弹药耗尽时结束）</label>
          <label class="choice inline"><input type="radio" checked=${k.kind === 'duration'} onChange=${() => set({ kind: 'duration' })} />持续一段时间</label>
        </span>
      </div>
      <label class="field">
        <span>开启时机（技力回满后）</span>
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
    html`<p class="muted small">弹药型技能：每次开启时装填“每次开启装填的弹药”发，每次攻击消耗“每次攻击消耗的弹药”发，剩余弹药不足一次攻击时结束。
      盟约效果“成员每消耗1发弹药…给召唤物填充弹药”补充的弹药同样计入：技能进行中时会增加攻击次数，技能未开启时保留到下次开启。</p>`}
    <button class="ghost small" onClick=${() => save({ skill: null })}>去掉技能</button>
  </section>`;
}

function LookSection({ s, save, options, issues }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null); // 正在调整的图片：刚选择的文件，或已保存的 PNG
  const [read, setRead] = useState(null); // 刚按官方召唤物读入的属性：{ name, prev }，prev 供“恢复原来的属性”
  const file = useRef(null);
  const current = s.look?.ref ? options.looks.find((l) => l.key === s.look.ref) : null;
  /** 借用外观，同时读入这个官方召唤物的属性、攻击方式和攻击范围 */
  const pick = async (l) => {
    setOpen(false);
    const prev = { style: s.style, stats: s.stats, range: s.range };
    await save({ look: { ref: l.key }, ...(l.from ?? {}) });
    setRead(l.from ? { name: l.name, prev } : null);
  };
  const reread = async () => {
    const prev = { style: s.style, stats: s.stats, range: s.range };
    await save(current.from);
    setRead({ name: current.name, prev });
  };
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
      <span class="muted small">${s.look?.png ? '上传的图片：战斗中显示为菱形头像（没有动作）' : current ? `借用官方外观：${current.name}（官方模型和动作）` : '未设置外观'}</span>
      <button class="small" onClick=${() => setOpen(!open)}>借用官方召唤物外观</button>
      <button class="small" onClick=${() => file.current?.click()}>上传图片…</button>
      ${s.look?.png && html`<button class="small" onClick=${() => setEditing(s.look.png)}>调整图片…</button>`}
      ${current?.from && !read && html`<button class="small" onClick=${reread}>按这个官方召唤物重新读取属性</button>`}
      ${s.look && html`<button class="ghost small" onClick=${() => save({ look: null })}>清除</button>`}
      <input ref=${file} type="file" accept="image/*" hidden onChange=${upload} />
    </div>
    ${read && html`<p class="member-notice small" role="status">已按官方召唤物“${read.name}”读入属性、攻击方式和攻击范围，可以在上面再改。
      <button class="link small" onClick=${async () => { await save(read.prev); setRead(null); }}>恢复原来的属性</button></p>`}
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
        ${looks.map((l) => html`<button class=${s.look?.ref === l.key ? 'active' : ''} title=${l.key} onClick=${() => pick(l)}>
          <${LookImage} look=${l} /><span class="small">${l.name}</span>
        </button>`)}
      </div>
    </div>`}
    <p class="muted small">借用官方外观时，同时读入这个官方召唤物的属性、攻击方式和攻击范围。插件中只写入外观的引用，不包含任何官方文件。上传的图片可以缩放、拖动，并把背景色设为透明，最后存为 256×256 的 PNG 放入插件。</p>
  </section>`;
}

function LookImage({ look }) {
  return html`<${ArtImage} src=${`/api/summon-look?key=${encodeURIComponent(look.key)}`}
    fallback=${html`<span class="icon-missing" title="这份原版尚未下载美术，在“原版游戏”面板下载美术后即可显示">${look.name.slice(0, 2)}</span>`} />`;
}
