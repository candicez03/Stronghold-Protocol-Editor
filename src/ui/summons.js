// 新召唤物：名字、攻击方式、属性、普通攻击倍率、技能、外观。召唤物不会自行出场，由盟约、特质或策略的积木放到场上。
// 同一个编辑器用在两处：从积木打开时为当前页面上的对话框（SummonDialog），从左侧“召唤物”列表打开时为单独的页面。
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { Issues, issuesOf } from './common.js';
import { ImageEditor } from './imageEditor.js';
import { ArtImage } from './art.js';

const html = htm.bind(h);

let optionsCache = null;
export function resetSummonOptions() {
  optionsCache = null;
}

/**
 * 在当前页面上编辑召唤物：关闭后回到原来的效果，画布不变。
 * @param {{ summonKey: string, onChanged: (state: any) => void, onClose: () => void, onCopied?: (key: string) => void }} props
 *   onCopied：复制了一份，把打开它的那块积木换成新的召唤物
 */
export function SummonDialog({ summonKey, onChanged, onClose, onCopied }) {
  const saving = useRef(Promise.resolve()); // 最近一次保存：关闭前等它完成，页面才能读到新的内容
  const box = useRef(null);
  const close = async () => {
    // 正在输入的内容在失去焦点时保存
    if (box.current?.contains(document.activeElement)) document.activeElement.blur();
    await saving.current;
    onClose();
  };
  useEffect(() => box.current?.focus(), []);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('.image-editor')) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return html`<div class="modal-backdrop">
    <div class="modal summon-dialog" role="dialog" aria-modal="true" aria-label="编辑召唤物" tabindex="-1" ref=${box}>
      <header><h2>编辑召唤物</h2><button class="ghost" onClick=${close} aria-label="关闭">✕</button></header>
      <div class="modal-body">
        <${SummonEditor} summonKey=${summonKey} focusSection=${null} onChanged=${onChanged} inPlace=${{ saving, onCopied }} />
      </div>
      <footer class="actions"><button class="primary" onClick=${close}>完成，返回效果</button></footer>
    </div>
  </div>`;
}

/**
 * @param {{ summonKey: string, focusSection: string | null, onChanged: (state: any) => void, onDeleted?: (state: any) => void,
 *   onJump?: (target: { kind: string, id: string, focusKey: string }) => void,
 *   inPlace?: { saving: { current: Promise<any> }, onCopied?: (key: string) => void } | null }} props
 *   inPlace：在对话框中编辑；没有时为单独的页面，可以删除和跳转到使用它的内容
 */
export function SummonEditor({ summonKey, focusSection, onChanged, onDeleted, onJump, inPlace = null }) {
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

  const save = (patch) => {
    const done = send(patch);
    if (inPlace) inPlace.saving.current = done;
    return done;
  };
  const send = async (patch) => {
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
  const issues = (section) => issuesOf(view, section);
  const style = options.styles.find((x) => x.id === s.style);
  const userLinks = view.usedBy.map((b, i) => html`${i ? '、' : ''}<button class="link" onClick=${() => onJump(b.target)}>${b.name}${b.note ? `（${b.note}）` : ''}</button>`);
  return html`
    <article class="record newbond">
      <header>
        <h2>${s.name || '（没有名字）'} <span class="chip">新召唤物</span></h2>
        <div class="muted small">${saving ? '正在保存…' : '修改会自动保存到工程中。'}</div>
        <div class="muted small mono">tokens / ${view.recordId}</div>
      </header>
      ${error && html`<div class="error">${error}</div>`}
      ${inPlace && html`<${SharedNote} view=${view} onChanged=${onChanged} onCopied=${inPlace.onCopied} />`}
      ${!inPlace && html`<section data-section="usage">
        <h3>出场方式</h3>
        ${view.usedBy.length
          ? html`<p>用到它的内容：${userLinks}</p>`
          : html`<${PlaceSummon} summonKey=${summonKey} bonds=${view.bonds} onPlaced=${(state, target) => { onChanged(state); onJump(target); }} />`}
        ${view.usedBy.length > 0 && !view.spawned && html`<p class="muted">还没有效果让它出场（只有填充弹药等效果），请再添加一条“战斗开始时出现召唤物”。</p>`}
        <p class="muted small">召唤物由积木效果放到玩家的半场，无需玩家手动部署。位置可以是离干员最近的空位，也可以是地图最左侧：那里在地图之外，不占部署格，敌人无法攻击，攻击范围从那里向前覆盖整行。</p>
      </section>`}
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
      ${!inPlace && html`<section class="danger-zone">
        <button class="ghost" onClick=${remove} disabled=${view.usedBy.length > 0}>删除这个新召唤物</button>
        ${view.usedBy.length > 0 && html`<p class="muted small">以下内容仍在使用这个召唤物，无法删除：${userLinks}。请先删除用到它的效果。</p>`}
        ${removeError && html`<div class="error">${removeError}</div>`}
      </section>`}
    </article>`;
}

/** 对话框开头：这里编辑什么、出场方式在哪里编辑；多处使用时说明影响范围，可以复制一份。 */
function SharedNote({ view, onChanged, onCopied }) {
  const [error, setError] = useState(null);
  const copy = async () => {
    try {
      const { key: _key, ...rest } = view.summon;
      const out = await api.newSummon({ ...rest, name: `${rest.name.slice(0, 21)} 副本` });
      onChanged(out.state);
      onCopied(out.view.summon.key);
    } catch (err) {
      setError(err.message);
    }
  };
  return html`<p class="muted small">这里编辑召唤物本身：外观、属性、攻击范围和技能。何时出现、出现几个、出现在哪里，在积木中设置。</p>
    ${view.usedBy.length > 1 && html`<div class="warn-box small">有 ${view.usedBy.length} 处使用这个召唤物：${view.usedBy.map((b) => `${b.name}${b.note ? `（${b.note}）` : ''}`).join('、')}。修改会同时影响这些内容。
      ${onCopied && html` <button class="small" onClick=${copy}>复制一份单独修改</button>`}</div>`}
    ${error && html`<div class="error">${error}</div>`}`;
}

/** 还没有内容使用的召唤物：选择盟约，添加“战斗开始时场上出现召唤物”并打开那条效果。 */
function PlaceSummon({ summonKey, bonds, onPlaced }) {
  const [bond, setBond] = useState('');
  const [error, setError] = useState(null);
  const place = async () => {
    try {
      const out = await api.placeSummon(summonKey, bond);
      onPlaced(out.state, out.target);
    } catch (err) {
      setError(err.message);
    }
  };
  return html`<p>还没有内容使用它，不会在游戏中出现。放入一个盟约后，在战斗开始时出现，之后可以在积木中修改时机、数量和位置。</p>
    <div class="input-row">
      <select aria-label="放入哪个盟约" value=${bond} onChange=${(e) => setBond(e.currentTarget.value)}>
        <option value="">选择盟约…</option>
        ${bonds.map((b) => html`<option value=${b.id}>${b.name}${b.isNew ? '（新）' : ''}</option>`)}
      </select>
      <button class="small" disabled=${!bond} onClick=${place}>放入盟约</button>
    </div>
    ${error && html`<div class="error">${error}</div>`}
    <p class="muted small">干员特质和策略也可以使用：在它们的积木中添加“场上出现召唤物”。</p>`;
}


// ---- 攻击范围：在格子上点击或按住刷选，每行可以延伸到地图尽头 ----

const cellKey = (r, c) => `${r},${c}`;
// 格子相对召唤物的位置（召唤物朝右，右侧为前方）
const rowName = (r) => (r === 0 ? '同一行' : r < 0 ? `上方第 ${-r} 行` : `下方第 ${r} 行`);
const colName = (c) => (c === 0 ? '同一列' : c > 0 ? `前方第 ${c} 格` : `后方第 ${-c} 格`);

/** 指针所在格子的说明：位置、现在能否攻击到、点击的结果 */
function cellHint(at, on, far) {
  if (!at) return '把指针移到格子上，可以查看这一格的位置和作用。';
  const { r, c } = at;
  if (c === null) {
    return far.has(r)
      ? `${rowName(r)}的最右侧：这一行已延伸到地图尽头。点击取消延伸。`
      : `${rowName(r)}的最右侧：点击后，这一行从格子图右侧直到地图尽头都能攻击到。`;
  }
  const where = r === 0 && c === 0 ? '召唤物所在的格子' : `${colName(c)}，${rowName(r)}`;
  return on.has(cellKey(r, c)) ? `${where}：能攻击到这一格的敌人。点击移除。` : `${where}：攻击不到这一格的敌人。点击添加。`;
}

function RangeSection({ s, save, options, issues }) {
  const V = options.rangeView;
  // 未绘制时显示攻击方式的默认范围（绘制后变为自定义范围）
  const base = s.range ?? { cells: options.styleRanges[s.style] ?? [], far: [] };
  const [draft, setDraft] = useState(null);
  const [at, setAt] = useState(null); // 指针或键盘所在的格子：{ r, c }，c 为 null 表示最右侧的“→”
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
  const cellAt = (el) => {
    const b = el.closest?.('.range-cell, .range-far');
    return b ? { r: Number(b.dataset.r), c: b.dataset.c === undefined ? null : Number(b.dataset.c) } : null;
  };
  const rows = [];
  for (let r = V.r0; r <= V.r1; r++) rows.push(r);
  const cols = [];
  for (let c = V.c0; c <= V.c1; c++) cols.push(c);
  return html`<section data-section="range">
    <h3>攻击范围</h3>
    <${Issues} list=${issues} />
    <p class="muted small">每个小格代表战场上的一格。敌人走进蓝色的格子时，召唤物可以攻击它。点击格子可以添加或移除，按住拖动可以一次刷一片。</p>
    <ul class="range-legend small" aria-label="图例">
      <li><span class="range-key on"></span>能攻击到</li>
      <li><span class="range-key"></span>攻击不到</li>
      <li><span class="range-key self">◆</span>召唤物的位置（朝右）</li>
      <li><span class="range-key far on">→</span>这一行延伸到地图尽头</li>
    </ul>
    <div class="input-row">
      ${options.rangePresets.map((p) => html`<button class="small" onClick=${() => save({ range: p.range })}>${p.label}</button>`)}
      <button class="small ghost" onClick=${() => save({ range: { cells: [], far: [] } })}>清空</button>
      ${s.range && html`<button class="small ghost" onClick=${() => save({ range: null })}>用攻击方式的默认范围</button>`}
    </div>
    <div class="range-grid" role="grid" aria-label="攻击范围" style=${`grid-template-columns: max-content repeat(${cols.length}, 26px) 34px`}
      onPointerOver=${(e) => setAt(cellAt(e.target))} onPointerLeave=${() => setAt(null)} onFocusIn=${(e) => setAt(cellAt(e.target))}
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
      <span></span>
      <span class="range-axis" style=${`grid-column: span ${-V.c0}`}>后方</span>
      <span></span>
      <span class="range-axis" style=${`grid-column: span ${V.c1}`}>前方 · 敌人从右侧来 ←</span>
      <span class="range-axis">尽头</span>
      ${rows.map((r) => html`
        <span class="range-row">${r === 0 ? '同一行' : r < 0 ? `上 ${-r} 行` : `下 ${r} 行`}</span>
        ${cols.map((c) => {
          const lit = on.has(cellKey(r, c));
          const self = r === 0 && c === 0;
          return html`<button type="button" role="gridcell" class=${`range-cell${lit ? ' on' : ''}${self ? ' self' : ''}`} data-r=${r} data-c=${c}
            aria-label=${`${rowName(r)}，${colName(c)}`}
            aria-pressed=${lit ? 'true' : 'false'}
            onPointerDown=${(e) => { e.preventDefault(); paint.current = { on: !lit }; setCell(r, c, !lit); }}
          >${self ? '◆' : ''}</button>`;
        })}
        <button type="button" class=${`range-far${far.has(r) ? ' on' : ''}`} data-r=${r} aria-pressed=${far.has(r) ? 'true' : 'false'}
          aria-label=${`${rowName(r)}一直延伸到地图尽头`}
          onClick=${() => save({ range: { cells: cur.cells, far: far.has(r) ? cur.far.filter((x) => x !== r) : [...cur.far, r] } })}>→</button>
      `)}
    </div>
    <p class="range-hint small">${cellHint(at, on, far)}</p>
    <p class="muted small">出现在地图最左侧的召唤物配合“前方整行”，可以从左到右覆盖一整行。${s.range ? `自定义范围，共 ${total} 格${cur.far.length ? '（包括延伸到地图尽头的行）' : ''}。` : '当前使用攻击方式的默认范围。点击格子或上方的按钮可以改为自定义范围。'}</p>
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
  const [read, setRead] = useState(null); // 已按官方召唤物读入属性：{ name, prev }，prev 为第一次读取前的属性，供“恢复原来的属性”
  const file = useRef(null);
  const current = s.look?.ref ? options.looks.find((l) => l.key === s.look.ref) : null;
  /** 只借用外观，不改动已填写的属性 */
  const pick = (l) => {
    setOpen(false);
    return save({ look: { ref: l.key } });
  };
  /** 读入当前外观对应的官方召唤物的属性、攻击方式和攻击范围 */
  const readStats = async () => {
    const prev = read?.prev ?? { style: s.style, stats: s.stats, range: s.range };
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
      ${current?.from && html`<button class="small" onClick=${readStats}>按这个官方召唤物${read ? '重新' : ''}读取属性</button>`}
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
    <p class="muted small">借用官方外观只改变外观，不改动上面填写的属性。需要官方数值时，点击“按这个官方召唤物读取属性”，同时读入攻击方式和攻击范围。插件中只写入外观的引用，不包含任何官方文件。上传的图片可以缩放、拖动，并把背景色设为透明，最后存为 256×256 的 PNG 放入插件。</p>
  </section>`;
}

function LookImage({ look }) {
  return html`<${ArtImage} src=${`/api/summon-look?key=${encodeURIComponent(look.key)}`}
    fallback=${html`<span class="icon-missing" title="这份原版尚未下载美术，在“原版游戏”面板下载美术后即可显示">${look.name.slice(0, 2)}</span>`} />`;
}
