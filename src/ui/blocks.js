// 积木编辑器：类似 Scratch，把“当…时”“如果…”“做什么”拼成一条条效果，摆放在二维画布上。
// 盟约（新盟约、官方盟约的新效果）、干员特质、策略共用。数据为 rules/ir.js 的 Rule 列表，修改见 rules/edit.js。
//
// 操作：把左侧的积木拖到画布上（或者点击，加入选中的效果）；画布上的积木可以拖到别处，拖回左侧即删除；
// 拖动“当…时”一块即拖动整条效果。每条效果下方显示其含义，以及问题和提示。
// 动作和条件单独放到画布上时不自动配“当…时”：成为一组散积木（顶部有虚线框），把一块“当…时”拖进虚线框即可接上，
// 也可以把整组拖进其他效果。散积木不生效、不导出（rules/ir.js 的 isLoose）。
import { h } from 'preact';
import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { TRIGGERS, CONDITIONS, ACTIONS, WHO, STATS, STATUSES, DAMAGE, VALUE_PER, CATEGORIES, subjectWho, textOf, optionLabel, optionSide, whenOk, MANY_MAX, GRANT } from './core/rules/vocab.js';
import { normalizeRules, normalizeValue, defaults, ruleText, triggerText, condText, actionText, checkRule, RULE_LIMITS, newRuleId, isLoose, LOOSE } from './core/rules/ir.js';
import { FromText } from './fromText.js';
import { poolOdds } from './core/rules/pools.js';
import * as E from './core/rules/edit.js';

const html = htm.bind(h);

/** 正在拖动的对象。HTML5 拖放在 dragover 中无法读取 dataTransfer 的内容，因此保存在此处。 */
let drag = null;
/** 按在输入框、下拉框上时不开始拖动（否则无法选中文字）。 */
let pressedField = false;

const SIDE_LABEL = { battle: '战斗里', prep: '备战阶段' };
const ATTACH_TIERED = new Set(['bond', 'addon']);

/** 参数不在积木句子中时，前面显示的小字。 */
const EXTRA_LABEL = {
  dur: '持续', sec: '秒数', max: '上限', value: '强度', flat: '', place: '出现在', atkPerLayer: '每层攻击力 +', aspdPerLayer: '每层攻击速度 +',
  temp: '', cap: '每场至多', victim: '', swap: '', needActive: '', dir: '', set: '', mode: '', neg: '', source: '', bond: '盟约', count: '数量', from: '从第几回合起', which: '加给哪些盟约', notSelf: '',
};

/** 积木上的句子与词表不同的情况（词表的句子用于白话，积木上需要留出输入框的位置）。 */
const BLOCK_TEXT = { buff: '{who}的{stat}提升{value}' };

/** 输入框的名字（供读屏和测试使用）。 */
const labelOf = (obj, k) => (k === 'value' ? (obj.t === 'status' ? '强度' : '数值') : EXTRA_LABEL[k] || k);

/** 该数是否为百分数（输入框中显示 ×100，后面带 %）。 */
function isPct(obj, key) {
  if (ACTIONS[obj.t]?.params?.[key]?.pct || CONDITIONS[obj.t]?.params?.[key]?.pct) return true;
  if (key === 'value') {
    if (obj.t === 'buff') return !!STATS[obj.stat]?.pct;
    if (obj.t === 'status' || obj.t === 'heal' || obj.t === 'ammo') return true;
    if (obj.t === 'damage') return obj.flat !== 'flat';
  }
  if (key === 'max' && obj.t === 'buff') return !!STATS[obj.stat]?.pct;
  return false;
}

const r4 = (n) => Math.round(n * 10000) / 10000;
const shown = (v, pct) => (pct ? r4(v * 100) : r4(v));
const parsed = (s, pct) => (pct ? Number(s) / 100 : Number(s));

/** 积木在左侧列表中的显示：用默认参数读出的句子。 */
const sampleNames = { token: () => '召唤物', item: () => '装备', chess: () => '干员', bond: () => '盟约', thisBond: '本盟约' };

const SIDE_ORDER = { battle: 0, prep: 1, both: 2 };

/** 积木是否在所选阶段可用：空为全部；两个阶段通用的积木总是可用。 */
const sideFits = (side) => (item) => !side || item.side === side || item.side === 'both';

/**
 * 积木盒的内容：每类（当…时 / 如果… / 做什么）按词表的分类分组，组内战斗在前、备战在后。
 * @returns {Record<string, { cat: string, label: string, items: any[] }[]>}
 */
function paletteGroups(attach) {
  const tiered = ATTACH_TIERED.has(attach);
  const group = (table, kind, text, keep = () => true) => {
    const byCat = new Map(Object.keys(CATEGORIES[kind]).map((c) => [c, []]));
    for (const [key, def] of Object.entries(table)) {
      if (!keep(key, def)) continue;
      const d = defaults(kind, key);
      if (attach === 'trait' && d.who === 'members') d.who = 'self';
      // 按选项换说法的积木：其他说法也能搜到
      const alt = def.text && typeof def.text === 'object' ? Object.entries(def.text).filter(([k]) => k !== 'by').map(([, t]) => t).join(' ') : '';
      byCat.get(def.cat).push({ kind, key, side: def.side, text: text(d), alt, hint: def.hint, cat: CATEGORIES[kind][def.cat] });
    }
    return [...byCat].filter(([, items]) => items.length)
      .map(([cat, items]) => ({ cat, label: CATEGORIES[kind][cat], items: items.sort((a, b) => SIDE_ORDER[a.side] - SIDE_ORDER[b.side]) }));
  };
  return {
    when: group(TRIGGERS, 'when', (w) => triggerText(w, sampleNames)),
    if: group(CONDITIONS, 'if', (c) => condText(c, sampleNames), (key) => tiered || key !== 'tier'),
    do: group(ACTIONS, 'do', (a) => actionText(a, sampleNames), (_k, def) => !(def.run.length === 1 && def.run[0] === 'official')),
  };
}

// ---- 左侧：积木盒，兼作垃圾桶 ----

/** 搜索时的近义词：搜索词含左边的字时，也匹配积木上右边的词。 */
const SEARCH_ALIASES = [
  ['钱', '资金'], ['金币', '资金'], ['费用', '部署费用'], ['cost', '部署费用'], ['血', '生命'], ['治疗', '回复'], ['奶', '回复'],
  ['召唤', '召唤物'], ['冰', '寒冷'], ['冻', '冻结'], ['抽', '刷新'], ['商店', '调度中心'], ['商店', '刷新'], ['杀', '击倒'],
  ['死', '被击倒'], ['盾', '护盾'], ['子弹', '弹药'], ['技能点', '技力'], ['buff', '属性提升'], ['攻速', '攻击速度'], ['开局', '战斗开始时'],
];
const SEARCH_KINDS = [['when', '当…时'], ['if', '如果…'], ['do', '做什么']];

/** 积木是否符合搜索词：每个词都要出现在积木文字、说明或类别中（含近义词）。 */
function searchHit(item, query) {
  const hay = `${item.text} ${item.alt ?? ''} ${item.hint ?? ''} ${item.cat ?? ''} ${SEARCH_KINDS.find(([k]) => k === item.kind)?.[1] ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w) || SEARCH_ALIASES.some(([a, b]) => w.includes(a) && hay.includes(b.toLowerCase())));
}

function Palette({ attach, onPick, onTrash }) {
  const [tab, setTab] = useState('when');
  const [cat, setCat] = useState(''); // 只看这一类；空为全部
  const [side, setSide] = useState(''); // 只看战斗里或备战阶段；空为全部
  const [hot, setHot] = useState(false);
  const [query, setQuery] = useState('');
  const groups = paletteGroups(attach);
  const start = (item) => (ev) => {
    drag = { src: 'palette', kind: item.kind, key: item.key };
    ev.dataTransfer.effectAllowed = 'copy';
    ev.dataTransfer.setData('text/plain', item.text);
    document.body.classList.add('bk-dragging');
  };
  const blockItem = (item) => (item.kind === 'do' && item.key === 'if'
    ? html`<div class="blk blk-ifp" draggable="true" title=${IF_BLOCK.hint} onDragStart=${start(IF_BLOCK)} onDragEnd=${dragEnd}
        onClick=${() => onPick(IF_BLOCK)}>${IF_BLOCK.text}</div>`
    : html`<div class=${`blk ${blockClass(item.kind, item.side)}`} draggable="true" title=${item.hint ?? ''}
        onDragStart=${start(item)} onDragEnd=${dragEnd} onClick=${() => onPick(item)}>${item.text}</div>`);
  const pickTab = (k) => { setTab(k); setCat(''); };
  // 只看某个阶段：没有剩下积木的分类收起；选中的分类收起时回到全部
  const inSide = (s, k) => groups[k].map((g) => ({ ...g, items: g.items.filter(sideFits(s)) })).filter((g) => g.items.length);
  const tabGroups = inSide(side, tab);
  const pickSide = (s) => {
    const next = side === s ? '' : s;
    setSide(next);
    if (cat && !inSide(next, tab).some((g) => g.cat === cat)) setCat('');
  };
  // 搜索：跨三类列出符合的积木
  const found = query.trim()
    ? SEARCH_KINDS.map(([k, label]) => ({
        k,
        label,
        items: [...(k === 'do' ? [IF_BLOCK] : []), ...groups[k].flatMap((g) => g.items)].filter((x) => sideFits(side)(x) && searchHit(x, query)),
      })).filter((g) => g.items.length)
    : null;
  const shownGroups = tabGroups.filter((g) => !cat || g.cat === cat);
  return html`<div class=${`bk-palette${hot ? ' trash' : ''}`}
      onDragOver=${(ev) => { if (drag?.src === 'canvas') { ev.preventDefault(); setHot(true); } }}
      onDragLeave=${() => setHot(false)}
      onDrop=${(ev) => { ev.preventDefault(); setHot(false); onTrash(); }}>
    <div class="bk-search">
      <input type="search" placeholder="搜索积木，例如：资金、召唤物、开启技能" aria-label="搜索积木" value=${query} onInput=${(e) => setQuery(e.currentTarget.value)}
        onKeyDown=${(e) => { if (e.key === 'Escape') setQuery(''); }} />
    </div>
    <div class="bk-sides" role="group" aria-label="阶段">
      ${Object.entries(SIDE_LABEL).map(([k, label]) => html`<button class=${side === k ? `${k} on` : k} aria-pressed=${side === k}
        title=${side === k ? '再点一次显示全部积木' : `只看${label}能用的积木（积木的颜色表示阶段）`} onClick=${() => pickSide(k)}><span class=${`bk-dot ${k}`}></span>${label}</button>`)}
    </div>
    ${found
      ? html`<div class="bk-palette-list" role="region" aria-label="搜索结果">
          ${found.length === 0 && html`<p class="muted small">没有找到符合“${query.trim()}”的积木${side ? `（只看${SIDE_LABEL[side]}）` : ''}。换一个词试试，或者清空搜索后按类别浏览。</p>`}
          ${found.map((g) => html`<div class="bk-group">
            <div class="bk-group-title">${g.label}</div>
            ${g.items.map(blockItem)}
          </div>`)}
        </div>`
      : html`<div class="bk-tabs" role="tablist">
      ${SEARCH_KINDS.map(([k, label]) => html`<button role="tab" aria-selected=${tab === k} class=${tab === k ? 'on' : ''} onClick=${() => pickTab(k)}>${label}</button>`)}
    </div>
    <div class="bk-palette-list">
      <div class="bk-cats" role="group" aria-label="分类">
        <button class=${cat ? '' : 'on'} aria-pressed=${!cat} onClick=${() => setCat('')}>全部</button>
        ${tabGroups.map((g) => html`<button class=${cat === g.cat ? 'on' : ''} aria-pressed=${cat === g.cat} onClick=${() => setCat(cat === g.cat ? '' : g.cat)}>${g.label}</button>`)}
      </div>
      ${tab === 'do' && !cat && html`<div class="bk-group">${blockItem(IF_BLOCK)}</div>`}
      ${shownGroups.map((g) => html`<div class="bk-group" role="group" aria-label=${g.label}>
        <div class="bk-group-title">${g.label}</div>
        ${g.items.map(blockItem)}
      </div>`)}
    </div>`}
    <div class="bk-trash-tip muted small">${hot ? '松开即删除' : '把画布上的积木拖到这里即可删除'}</div>
  </div>`;
}

/** “如果…就…”块：放在“做什么”的最前面。 */
const IF_BLOCK = { kind: 'do', key: 'if', side: 'both', text: '如果 ◇ 就…', hint: '满足条件时才执行里面的动作，可以嵌套多层' };

function dragEnd() {
  drag = null;
  document.body.classList.remove('bk-dragging');
  for (const el of document.querySelectorAll('.bk-hot')) el.classList.remove('bk-hot');
}

const blockClass = (kind, side) => (kind === 'when' ? `blk-hat ${side}` : kind === 'if' ? 'blk-cond' : `blk-act ${side}`);

// ---- 参数输入 ----

/** 数字框。输入过程中，保存完成引起的重绘不能把未输完的数字改回，因此输入中的文字由组件自己保存。 */
function NumberField({ value, pct, min, max, step, onChange, label }) {
  const [draft, setDraft] = useState(null);
  const commit = (ev) => {
    const v = parsed(ev.currentTarget.value, pct);
    setDraft(null);
    if (Number.isFinite(v) && ev.currentTarget.value !== '' && v !== value) onChange(v);
  };
  return html`<span class="bk-numwrap"><input class="bk-num" type="number" aria-label=${label ?? '数值'} value=${draft ?? shown(value, pct)}
    min=${min != null ? shown(min, pct) : undefined} max=${max != null ? shown(max, pct) : undefined} step=${step ?? 'any'}
    onInput=${(ev) => setDraft(ev.currentTarget.value)} onChange=${commit} onBlur=${() => setDraft(null)}
    onKeyDown=${(ev) => { if (ev.key === 'Enter') ev.currentTarget.blur(); }} />${pct ? '%' : ''}</span>`;
}

function Select({ value, options, onChange, label }) {
  return html`<select class="bk-sel" aria-label=${label ?? ''} value=${value} onChange=${(ev) => onChange(ev.currentTarget.value)}>
    ${!options.some(([k]) => k === value) && html`<option value=${value}>${value ? `（${value}）` : '选择…'}</option>`}
    ${options.map(([k, v]) => html`<option value=${k}>${v}</option>`)}
  </select>`;
}

/** 数值：一个数，展开后可以添加“受层数影响”“按数量”“上限”“精锐时”。 */
function ValueField({ value, pct, ctx, onChange, label }) {
  const v = normalizeValue(value);
  const [open, setOpen] = useState(false);
  const fancy = !!(v.layer || v.per || v.grow || v.max || v.elite != null);
  const set = (patch) => {
    const next = { ...v, ...patch };
    for (const k of Object.keys(patch)) if (patch[k] == null) delete next[k];
    onChange(next);
  };
  const bondOpts = bondOptions(ctx);
  return html`<span class="bk-value">
    <${NumberField} value=${v.n} pct=${pct} label=${label} onChange=${(n) => set({ n })} />
    <button class=${`bk-more${fancy ? ' on' : ''}`} title="受层数影响、按数量、每次触发后升级、上限" aria-expanded=${open} onClick=${() => setOpen(!open)}>${fancy ? '＋…' : '⋯'}</button>
    ${open && html`<span class="bk-pop" onPointerDown=${(ev) => ev.stopPropagation()}>
      <label class="bk-pop-row"><input type="checkbox" checked=${!!v.layer} onChange=${(ev) => set({ layer: ev.currentTarget.checked ? { add: pct ? 0.01 : 1, every: 1, bond: bondOpts[0]?.[0] ?? 'this' } : null })} />受层数影响</label>
      ${v.layer && html`<span class="bk-pop-row sub">
        <${OneOrMore} value=${v.layer.bond} options=${bondOpts} max=${MANY_MAX.bond} fallback="this" text=${LAYER_BONDS_TEXT} onChange=${(bond) => set({ layer: { ...v.layer, bond } })} />
        每 <${NumberField} value=${v.layer.every} min=${1} step=${1} label="每几层" onChange=${(every) => set({ layer: { ...v.layer, every: Math.max(1, Math.trunc(every)) } })} /> 层再
        <${NumberField} value=${v.layer.add} pct=${pct} label="每次加多少" onChange=${(add) => set({ layer: { ...v.layer, add } })} />
      </span>`}
      <label class="bk-pop-row"><input type="checkbox" checked=${!!v.per} onChange=${(ev) => set({ per: ev.currentTarget.checked ? { add: pct ? 0.01 : 1, what: 'members' } : null })} />按数量</label>
      ${v.per && html`<span class="bk-pop-row sub">
        <${Select} value=${v.per.what} options=${Object.entries(VALUE_PER).map(([k, x]) => [k, x.label])} label="数什么" onChange=${(what) => set({ per: { ...v.per, what, bond: VALUE_PER[what].bond ? v.per.bond : undefined } })} />
        ${VALUE_PER[v.per.what]?.bond && html`<${Select} value=${v.per.bond ?? ''} label="只数哪个盟约的干员"
          options=${[['', VALUE_PER[v.per.what].anyLabel ?? '所有干员'], ...bondOptions(ctx), ['top', '层数最多的已激活盟约']]} onChange=${(bond) => set({ per: { ...v.per, bond: bond || undefined } })} />`}
        每 <${NumberField} value=${v.per.every ?? 1} min=${1} step=${1} label="每几个" onChange=${(every) => set({ per: { ...v.per, every: Math.max(1, Math.trunc(every)) } })} /> 个再
        <${NumberField} value=${v.per.add} pct=${pct} label="每次加多少" onChange=${(add) => set({ per: { ...v.per, add } })} />
      </span>`}
      <label class="bk-pop-row" title="只用于备战阶段：这条效果每触发几次，数值再加多少（官方“每次触发后升级”）"><input type="checkbox" checked=${!!v.grow} onChange=${(ev) => set({ grow: ev.currentTarget.checked ? { add: pct ? 0.01 : 1, every: 1 } : null })} />每次触发后升级</label>
      ${v.grow && html`<span class="bk-pop-row sub">
        每触发 <${NumberField} value=${v.grow.every} min=${1} step=${1} label="每触发几次" onChange=${(every) => set({ grow: { ...v.grow, every: Math.max(1, Math.trunc(every)) } })} /> 次再
        <${NumberField} value=${v.grow.add} pct=${pct} label="每次升级加多少" onChange=${(add) => set({ grow: { ...v.grow, add } })} />
      </span>`}
      <span class="bk-pop-row">至多 <${NumberField} value=${v.max ?? 0} pct=${pct} min=${0} label="上限" onChange=${(max) => set({ max: max || null })} /><span class="muted small">0 表示不限</span></span>
      ${ctx.attach === 'trait' && html`<label class="bk-pop-row"><input type="checkbox" checked=${v.elite != null} onChange=${(ev) => set({ elite: ev.currentTarget.checked ? v.n : null })} />精锐时改为</label>`}
      ${ctx.attach === 'trait' && v.elite != null && html`<span class="bk-pop-row sub"><${NumberField} value=${v.elite} pct=${pct} label="精锐时的数值" onChange=${(elite) => set({ elite })} /></span>`}
      <button class="small" onClick=${() => setOpen(false)}>完成</button>
    </span>`}
  </span>`;
}

/**
 * 一个或几个：一个时存为字符串，几个时存为数组（选到只剩一个时又存回字符串）。
 * text：{ join 两项之间的字, one 只有一个时的名字, nth(i) 第 i 个的名字, drop(i) 去掉第 i 个的按钮, add 添加按钮, addTitle }
 */
function OneOrMore({ value, options, max, fallback, text, onChange }) {
  const list = Array.isArray(value) ? value : [value];
  const put = (next) => onChange(next.length > 1 ? next : next[0] ?? fallback);
  const free = options.filter(([k]) => !list.includes(k));
  return html`<span class="bk-multi">
    ${list.map((b, i) => html`<span class="bk-multi-item">
      ${i > 0 && html`<span class="muted small">${text.join}</span>`}
      <${Select} value=${b} options=${options.filter(([k]) => k === b || !list.includes(k))} label=${list.length > 1 ? text.nth(i + 1) : text.one}
        onChange=${(x) => put(list.map((y, j) => (j === i ? x : y)))} />
      ${list.length > 1 && html`<button class="bk-x small" title=${text.drop(i + 1)} aria-label=${text.drop(i + 1)} onClick=${() => put(list.filter((_, j) => j !== i))}>×</button>`}
    </span>`)}
    ${list.length < max && free.length > 0 && html`<button class="ghost small" title=${text.addTitle ?? ''} onClick=${() => put([...list, free[0][0]])}>${text.add}</button>`}
  </span>`;
}

/** “受层数影响”统计哪些盟约的层数：一个，或多个合计（与官方“【A】【B】每叠加3层”相同，只计已激活的盟约）。 */
const LAYER_BONDS_TEXT = {
  join: '加上', one: '哪个盟约的层数', nth: (i) => `第 ${i} 个盟约的层数`, drop: (i) => `不算第 ${i} 个盟约`, add: '＋盟约', addTitle: '多个盟约的层数合并计算（只计算已激活的）',
};

/** 几种状态中的任意一种。 */
const STATUS_TEXT = { join: '或', one: '状态', nth: (i) => `第 ${i} 种状态`, drop: (i) => `去掉第 ${i} 种状态`, add: '＋状态', addTitle: '处于或陷入其中任意一种都算' };

function bondOptions(ctx) {
  const out = ATTACH_TIERED.has(ctx.attach) ? [['this', `本盟约（${ctx.names.thisBond}）`]] : [];
  for (const b of ctx.bonds ?? []) out.push([b.id, b.name]);
  return out;
}

/** 对象的选项；trigger 为触发的键时只列出该触发能选的触发者，choices 为限定的几个对象（授予特质）。 */
function whoOptions(ctx, { trigger, choices } = {}) {
  if (trigger) return subjectWho(trigger).map((k) => [k, WHO[k].label]);
  if (choices) return choices.map((k) => [k, WHO[k].label]);
  return Object.entries(WHO)
    .filter(([, w]) => w.side === 'both' || ctx.side === 'both' || w.side === ctx.side)
    .map(([k, w]) => [k, w.label]);
}

/** 一个参数的输入框。 */
function Field({ def, k, obj, ctx, onPatch }) {
  const v = obj[k];
  const set = (x) => onPatch({ [k]: x });
  switch (def.type) {
    case 'int': return html`<${NumberField} value=${v} min=${def.min} max=${def.max} step=${1} label=${labelOf(obj, k)} onChange=${(x) => set(Math.trunc(x))} />`;
    case 'num': case 'sec': return html`<${NumberField} value=${v} min=${def.min} max=${def.max} label=${labelOf(obj, k)} onChange=${set} />`;
    case 'pct': return html`<${NumberField} value=${v} pct=${true} min=${def.min} max=${def.max} label=${labelOf(obj, k)} onChange=${set} />`;
    case 'value': return html`<${ValueField} value=${v} pct=${isPct(obj, k)} ctx=${ctx} label=${labelOf(obj, k)} onChange=${set} />`;
    case 'who': {
      const pick = html`<${Select} value=${v} options=${whoOptions(ctx, def)} label="对谁" onChange=${set} />`;
      if (v === 'summons' && !def.trigger) return html`${pick}<${TokenPick} value=${obj.token ?? ''} ctx=${ctx} onChange=${(token) => onPatch({ token })} />`;
      // 战斗中可以只算某几个盟约的干员
      if (WHO[v]?.byBond && ctx.side !== 'prep') {
        return html`${pick}<${ChipList} value=${obj.whoBond ?? []} options=${bondOptions(ctx)} max=${MANY_MAX.bond} noun="盟约" title="只算这些盟约的干员（属于其中任意一个就算）"
          onChange=${(whoBond) => onPatch({ whoBond })} />`;
      }
      return pick;
    }
    case 'stat': return html`<${Select} value=${v} label="属性" options=${Object.entries(STATS).filter(([s, x]) => !x.official || s === v).map(([s, x]) => [s, x.label])}
      onChange=${(stat) => onPatch({ stat, ...(STATS[stat].pct !== STATS[v]?.pct ? { value: normalizeValue(STATS[stat].pct ? 0.1 : 10) } : {}) })} />`;
    case 'status': {
      if (!def.many) return html`<${Select} value=${v} label="状态" options=${Object.entries(STATUSES)} onChange=${set} />`;
      return html`<${OneOrMore} value=${v} options=${Object.entries(STATUSES)} max=${MANY_MAX.status} fallback=${def.def} text=${STATUS_TEXT} onChange=${set} />`;
    }
    case 'dmg': return html`<${Select} value=${v} label="伤害类型" options=${Object.entries(DAMAGE)} onChange=${set} />`;
    case 'enum': {
      // 只能用在另一阶段的选项不列出（已经选了的照常显示，检查时报问题）
      const fits = (key, o) => key === v || ctx.side === 'both' || optionSide(o) === 'both' || optionSide(o) === ctx.side;
      return html`<${Select} value=${v} label=${labelOf(obj, k)} options=${Object.entries(def.options).filter(([key, o]) => fits(key, o)).map(([key, o]) => [key, optionLabel(o)])} onChange=${set} />`;
    }
    case 'bond': {
      const options = [...bondOptions(ctx), ...Object.entries(def.extra ?? {})];
      if (!def.many) return html`<${Select} value=${v} label="盟约" options=${options} onChange=${set} />`;
      return html`<${ChipList} value=${v} options=${options} max=${MANY_MAX.bond} noun="盟约" onChange=${set} />`;
    }
    case 'item': {
      const options = (ctx.items ?? []).map((i) => [i.id, `${i.tier ?? '?'}阶 · ${i.name}`]);
      if (!def.many) return html`<${Select} value=${v} label="装备" options=${options} onChange=${set} />`;
      return html`<${ChipList} value=${v} options=${options} max=${MANY_MAX.item} noun="装备" onChange=${set} />`;
    }
    case 'chess': {
      const options = (ctx.chess ?? []).map((c) => [c.id, c.name]);
      if (!def.many) return html`<${Select} value=${v} label="干员" options=${options} onChange=${set} />`;
      return html`<${ChipList} value=${v} options=${options} max=${MANY_MAX.chess} noun="干员" onChange=${set} />`;
    }
    case 'token': return html`<${TokenPick} value=${v} ctx=${ctx} onChange=${set} />`;
    case 'text': return html`<${TextField} value=${v} onChange=${set} />`;
    default: return null;
  }
}

function TextField({ value, onChange }) {
  const [draft, setDraft] = useState(null);
  return html`<input class="bk-text" aria-label="文字" value=${draft ?? value} onInput=${(ev) => setDraft(ev.currentTarget.value)}
    onChange=${(ev) => { setDraft(null); onChange(ev.currentTarget.value); }} onBlur=${() => setDraft(null)} />`;
}

function TokenPick({ value, ctx, onChange }) {
  const list = ctx.summons ?? [];
  return html`<span class="bk-token">
    <select class="bk-sel" aria-label="召唤物" value=${value} onChange=${async (ev) => {
      const k = ev.currentTarget.value;
      if (k === '__new') {
        ev.currentTarget.value = value;
        const key = await ctx.createSummon?.();
        if (key) { onChange(key); ctx.openSummon?.(key, onChange); }
      } else onChange(k);
    }}>
      ${!list.some((s) => s.key === value) && html`<option value=${value}>选择召唤物…</option>`}
      ${list.map((s) => html`<option value=${s.key}>${s.name}</option>`)}
      ${ctx.createSummon && html`<option value="__new">＋ 新建召唤物…</option>`}
    </select>
    ${list.some((s) => s.key === value) && ctx.openSummon && html`<button class="bk-link" title="在当前页面编辑这个召唤物的外观、属性和技能" onClick=${() => ctx.openSummon(value, onChange)}>编辑</button>`}
  </span>`;
}

/** 积木上的句子：{参数} 处替换为输入框，句子中没有的参数放在后面。 */
/** 可以选几个的参数（盟约、干员）：已选的显示为标签，点 × 去掉，下拉框再加一个。 */
function ChipList({ value, options, max, noun, title, onChange }) {
  const list = Array.isArray(value) ? value : [];
  const name = (id) => options.find(([x]) => x === id)?.[1] ?? id;
  return html`<span class="bk-chips" title=${title ?? ''}>
    ${list.map((id) => html`<span class="bk-chip">${name(id)}<button aria-label=${`去掉${name(id)}`} onClick=${() => onChange(list.filter((x) => x !== id))}>×</button></span>`)}
    ${list.length < max && html`<select class="bk-sel" aria-label=${`加一个${noun}`} value="" onChange=${(ev) => { const id = ev.currentTarget.value; if (id) onChange([...list, id]); }}>
      <option value="">＋${noun}</option>
      ${options.filter(([x]) => !list.includes(x)).map(([x, n]) => html`<option value=${x}>${n}</option>`)}
    </select>`}
  </span>`;
}

function Sentence({ text, defs, obj, ctx, onPatch }) {
  const used = new Set();
  const parts = text.split(/(\{\w+\})/).filter(Boolean).map((p) => {
    const m = /^\{(\w+)\}$/.exec(p);
    if (!m) return html`<span class="bk-word">${p}</span>`;
    const def = defs[m[1]];
    if (!def) return null;
    used.add(m[1]);
    return html`<${Field} def=${def} k=${m[1]} obj=${obj} ctx=${ctx} onPatch=${onPatch} />`;
  });
  const visible = (def) => whenOk(def, obj) && (!def.side || !ctx.side || ctx.side === 'both' || def.side === ctx.side);
  const extra = Object.entries(defs).filter(([k, def]) => !used.has(k) && visible(def));
  return html`${parts}${extra.length > 0 && html`<span class="bk-extra">
    ${extra.map(([k, def]) => html`<span class="bk-extra-item" title=${def.hint ?? ''}>${EXTRA_LABEL[k] ? html`<span class="bk-word small">${EXTRA_LABEL[k]}</span>` : ''}<${Field} def=${def} k=${k} obj=${obj} ctx=${ctx} onPatch=${onPatch} /></span>`)}
  </span>`}`;
}

// ---- 画布上的积木 ----

/** 可以接收拖入对象的位置。accept(drag) 为真时高亮，松开时调用 onDrop。 */
function dropProps(accept, onDrop) {
  return {
    onDragOver: (ev) => {
      if (!drag || !accept(drag)) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.currentTarget.classList.add('bk-hot');
    },
    onDragLeave: (ev) => ev.currentTarget.classList.remove('bk-hot'),
    onDrop: (ev) => {
      if (!drag || !accept(drag)) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.currentTarget.classList.remove('bk-hot');
      onDrop(drag);
      dragEnd();
    },
  };
}

function dragProps(payload) {
  return {
    draggable: true,
    onPointerDown: (ev) => { pressedField = !!ev.target.closest('input, select, textarea, button, .bk-pop'); },
    onDragStart: (ev) => {
      if (pressedField) { ev.preventDefault(); return; }
      ev.stopPropagation();
      const box = ev.currentTarget.getBoundingClientRect();
      drag = { src: 'canvas', ...payload, dx: ev.clientX - box.left, dy: ev.clientY - box.top };
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', payload.kind);
      document.body.classList.add('bk-dragging');
    },
    onDragEnd: dragEnd,
  };
}

// 整组散积木也可以拖进其他效果（其中的动作和条件一起移入）
const isStepDrag = (d) => (d.src === 'palette' && d.kind === 'do') || (d.src === 'canvas' && (d.kind === 'step' || (d.kind === 'rule' && d.loose)));
const isCondDrag = (d) => (d.src === 'palette' && d.kind === 'if') || (d.src === 'canvas' && d.kind === 'cond');

function Gap({ rule, parent, index, ops, label }) {
  return html`<div class=${label ? 'bk-gap bk-empty' : 'bk-gap'} ...${dropProps(isStepDrag, (d) => ops.dropStep(d, { rule, parent, index }))}>${label ?? ''}</div>`;
}

function Steps({ rule, parent, steps, ops, ctx }) {
  if (!steps.length) return html`<div class="bk-steps"><${Gap} rule=${rule.id} parent=${parent} index=${0} ops=${ops} label="把动作拖到这里" /></div>`;
  return html`<div class="bk-steps">
    <${Gap} rule=${rule.id} parent=${parent} index=${0} ops=${ops} />
    ${steps.map((s, i) => {
      const path = [...parent, i];
      return html`${s.t === 'if'
        ? html`<${IfBlock} rule=${rule} path=${path} step=${s} ops=${ops} ctx=${ctx} />`
        : html`<${ActBlock} rule=${rule} path=${path} step=${s} ops=${ops} ctx=${ctx} />`}
        <${Gap} rule=${rule.id} parent=${parent} index=${i + 1} ops=${ops} />`;
    })}
  </div>`;
}

function ActBlock({ rule, path, step, ops, ctx }) {
  const def = ACTIONS[step.t];
  const text = BLOCK_TEXT[step.t] ?? textOf(def, step);
  const side = def.side === 'both' ? (ctx.side === 'both' ? 'battle' : ctx.side) : def.side;
  const wrong = def.side !== 'both' && ctx.side !== 'both' && def.side !== ctx.side;
  return html`<div class=${`blk blk-act ${side}${wrong ? ' wrong' : ''}`} title=${def.hint ?? ''} ...${dragProps({ kind: 'step', rule: rule.id, path })}>
    <${Sentence} text=${text} defs=${def.params ?? {}} obj=${step} ctx=${ctx} onPatch=${(p) => ops.patchStep({ rule: rule.id, path }, p)} />
    <button class="bk-x" aria-label="删除这块" onClick=${() => ops.removeStep({ rule: rule.id, path })}>×</button>
  </div>`;
}

function CondBlock({ cond, at, ops, ctx }) {
  const def = CONDITIONS[cond.t];
  const wrong = def.side !== 'both' && ctx.side !== 'both' && def.side !== ctx.side;
  return html`<span class=${`blk blk-cond${wrong ? ' wrong' : ''}`} ...${dragProps({ kind: 'cond', at })}>
    <${Sentence} text=${textOf(def, cond)} defs=${def.params ?? {}} obj=${cond} ctx=${ctx} onPatch=${(p) => ops.patchCond(at, p)} />
    <button class="bk-x" aria-label="删除这个条件" onClick=${() => ops.removeCond(at)}>×</button>
  </span>`;
}

function IfBlock({ rule, path, step, ops, ctx }) {
  const at = { rule: rule.id, path };
  return html`<div class="blk-c" ...${dragProps({ kind: 'step', rule: rule.id, path })}>
    <div class="blk-c-top" ...${dropProps(isCondDrag, (d) => ops.dropCond(d, at))}>
      <span class="bk-word">如果</span>
      <${CondBlock} cond=${step.cond} at=${at} ops=${ops} ctx=${ctx} />
      <span class="bk-word">就</span>
      <button class="bk-x" aria-label="删除这个“如果”块和里面的动作" onClick=${() => ops.removeStep(at)}>×</button>
    </div>
    <div class="blk-c-body"><${Steps} rule=${rule} parent=${path} steps=${step.do} ops=${ops} ctx=${ctx} /></div>
    <div class="blk-c-foot"></div>
  </div>`;
}

const GRANT_DEFS = { who: { type: 'who', choices: GRANT.who } };

function Stack({ rule, pos, ops, ctx, selected, onSelect, check }) {
  if (isLoose(rule)) return html`<${LooseStack} rule=${rule} pos=${pos} ops=${ops} ctx=${ctx} selected=${selected} onSelect=${onSelect} check=${check} />`;
  const tdef = TRIGGERS[rule.when.t];
  const whenDefs = { ...(tdef.params ?? {}), ...(tdef.who ? { who: { type: 'who', trigger: rule.when.t } } : {}) };
  const tiered = ATTACH_TIERED.has(ctx.attach);
  const limits = [['every', '每几次生效一次'], ...(tdef.side === 'battle' ? [['perBattle', '每场战斗至多几次'], ['cooldown', '冷却（秒）']] : [['perRound', '每回合至多几次']])];
  const hatText = rule.when.t === 'always' ? '一直（常驻）' : textOf(tdef, rule.when);
  return html`<div class=${`bk-stack${selected ? ' selected' : ''}`} data-rule=${rule.id} style=${`left:${pos.x}px;top:${pos.y}px`}
      onPointerDown=${() => onSelect(rule.id)}>
    <div class=${`blk blk-hat ${tdef.side}`} title=${tdef.hint ?? '拖动此处移动整条效果'} ...${dragProps({ kind: 'rule', rule: rule.id })}
      ...${dropProps((d) => d.src === 'palette' && d.kind === 'when', (d) => ops.setTrigger(rule.id, d.key))}>
      ${tiered && html`<select class="bk-sel bk-tier" aria-label="第几档" value=${rule.tier ?? 1} onChange=${(ev) => ops.patchRule(rule.id, { tier: Number(ev.currentTarget.value) })}>
        ${(ctx.thresholds.length ? ctx.thresholds : [0]).map((n, i) => html`<option value=${i + 1}>第${i + 1}档${n ? `（${n}人）` : ''}</option>`)}
      </select>`}
      ${rule.when.t !== 'always' && html`<span class="bk-when">当</span>`}
      <${Sentence} text=${hatText} defs=${whenDefs} obj=${rule.when} ctx=${ctx} onPatch=${(p) => ops.patchTrigger(rule.id, p)} />
      <button class="bk-x" aria-label="删除整条效果" onClick=${() => ops.removeRule(rule.id)}>×</button>
    </div>
    ${rule.grant && html`<div class="bk-grant" title="被授予的干员作为这条效果里的“本干员”，以原本的主人为准选出，随站位变化">
      <${Sentence} text=${GRANT.text} defs=${GRANT_DEFS} obj=${rule.grant} ctx=${ctx} onPatch=${(p) => ops.patchRule(rule.id, { grant: { ...rule.grant, ...p } })} />
      <button class="bk-x" aria-label="不再授予其他干员" onClick=${() => ops.patchRule(rule.id, { grant: undefined })}>×</button>
    </div>`}
    <div class=${`bk-conds${rule.if.length ? '' : ' empty'}`} ...${dropProps(isCondDrag, (d) => ops.dropCond(d, { rule: rule.id, path: null }))}>
      ${rule.if.length > 0 && html`<span class="bk-word">如果</span>`}
      ${rule.if.map((c, i) => html`${i > 0 && html`<span class="bk-word">且</span>`}<${CondBlock} cond=${c} at=${{ rule: rule.id, path: null, i }} ops=${ops} ctx=${ctx} />`)}
      ${rule.if.length === 0 && html`<span class="bk-cond-tip">＋ 条件拖到这里</span>`}
    </div>
    <${Steps} rule=${rule} parent=${[]} steps=${rule.do} ops=${ops} ctx=${ctx} />
    <div class="bk-foot">
      <div class="bk-read">${ruleText(rule, ctx.names)}</div>
      ${check.problems.map((m) => html`<div class="bk-problem">问题：${m}</div>`)}
      ${check.warnings.map((m) => html`<div class="bk-warning">提示：${m}</div>`)}
      <details class="bk-limit">
        <summary>${rule.limit ? '有次数限制' : '次数限制'}</summary>
        ${limits.map(([k, label]) => html`<label class="bk-limit-row">${label}
          <input class="bk-num" type="number" min="0" value=${rule.limit?.[k] ?? 0}
            onChange=${(ev) => { const lim = { ...(rule.limit ?? {}), [k]: Math.max(0, Number(ev.currentTarget.value) || 0) }; if (!lim[k]) delete lim[k]; ops.patchRule(rule.id, { limit: Object.keys(lim).length ? lim : undefined }); }} />
          <span class="muted small">0 表示不限</span></label>`)}
      </details>
      ${tdef.side === 'battle' && !rule.grant && html`<button class="bk-link" title="把这条效果交给其他干员，由他们作为效果里的“本干员”（例如“使身前一格干员获得特质”）"
        onClick=${() => ops.patchRule(rule.id, { grant: { who: GRANT.def } })}>授予其他干员</button>`}
    </div>
  </div>`;
}

/** 尚未接上“当…时”的一组积木：顶部为虚线框，拖入一块“当…时”即可接上；按住虚线框可拖动整组。 */
function LooseStack({ rule, pos, ops, ctx, selected, onSelect, check }) {
  return html`<div class=${`bk-stack bk-loose${selected ? ' selected' : ''}`} data-rule=${rule.id} style=${`left:${pos.x}px;top:${pos.y}px`}
      onPointerDown=${() => onSelect(rule.id)}>
    <div class="bk-hat-slot" title="按住此处拖动这组积木，把“当…时”拖进来即可接上" ...${dragProps({ kind: 'rule', rule: rule.id, loose: true })}
      ...${dropProps((d) => d.src === 'palette' && d.kind === 'when', (d) => ops.setTrigger(rule.id, d.key))}>
      <span>＋ 把“当…时”拖到这里接上</span>
      <button class="bk-x" aria-label="删除这组积木" onClick=${() => ops.removeRule(rule.id)}>×</button>
    </div>
    <div class=${`bk-conds${rule.if.length ? '' : ' empty'}`} ...${dropProps(isCondDrag, (d) => ops.dropCond(d, { rule: rule.id, path: null }))}>
      ${rule.if.length > 0 && html`<span class="bk-word">如果</span>`}
      ${rule.if.map((c, i) => html`${i > 0 && html`<span class="bk-word">且</span>`}<${CondBlock} cond=${c} at=${{ rule: rule.id, path: null, i }} ops=${ops} ctx=${ctx} />`)}
      ${rule.if.length === 0 && html`<span class="bk-cond-tip">＋ 条件拖到这里</span>`}
    </div>
    <${Steps} rule=${rule} parent=${[]} steps=${rule.do} ops=${ops} ctx=${ctx} />
    <div class="bk-foot">
      ${check.warnings.map((m) => html`<div class="bk-warning">${m}</div>`)}
    </div>
  </div>`;
}

// ---- 整个编辑器 ----

/**
 * @param {{ rules: any[], setRules: (rules: any[]) => void, attach: 'bond'|'addon'|'trait'|'band', thresholds?: number[],
 *   names: { thisBond: string, bond?: (id: string) => string, item?: (id: string) => string, chess?: (id: string) => string, token?: (k: string) => string },
 *   bonds?: { id: string, name: string }[], items?: any[], chess?: { id: string, name: string }[],
 *   summons?: { key: string, name: string }[], createSummon?: () => Promise<string>, openSummon?: import('./bonds.js').OpenSummon, diy?: boolean,
 *   seed?: { key: any, normal: string, elite?: string, adopt?: string, onAdopt?: () => void, open?: boolean, onText?: (text: string) => void },
 *   aiPlan?: { bondKey: string, onState: (state: any) => void, onAccepted: (state: any) => void } }} props
 *   seed：“从说明文字读”中预先填入的文字，更换 key 时重新填入并打开（open 为 false 时只填入）；aiPlan：见 fromText.js 的 plan
 */
export function BlockEditor(props) {
  const { setRules, attach, thresholds = [] } = props;
  const [rules, setLocal] = useState(props.rules ?? []);
  const [selected, setSelected] = useState(null);
  const [auto, setAuto] = useState({});
  const [height, setHeight] = useState(360);
  const [note, setNote] = useState(null);
  const [textOpen, setTextOpen] = useState(false);
  const canvasRef = useRef(null);
  // 外部（例如特质的“照着官方特质改”）带着文字打开“从说明文字读”
  useEffect(() => { if (props.seed) setTextOpen(props.seed.open !== false); }, [props.seed?.key]);
  // 以服务器返回的（规整后的）数据为准，但仍有未保存完的改动时不采用：先发出的保存结果会覆盖之后的改动
  const pending = useRef(0);
  const incoming = JSON.stringify(props.rules ?? []);
  useEffect(() => { if (pending.current === 0) setLocal(props.rules ?? []); }, [incoming]);

  const commit = (next, why) => {
    if (next === rules) {
      if (why) setNote(why);
      return;
    }
    setNote(null);
    // 动作和条件都已移走的散积木不保留
    const clean = normalizeRules(next).filter((r) => !isLoose(r) || r.do.length || r.if.length);
    setLocal(clean);
    pending.current += 1;
    Promise.resolve(setRules(clean)).finally(() => { pending.current -= 1; });
  };
  const tierOf = () => (ATTACH_TIERED.has(attach) ? 1 : undefined);
  // 特质中“本干员”比“本盟约干员”更常用：新积木的对象和触发者默认为本干员
  const forTrait = (x) => (attach === 'trait' && x && x.who === 'members' ? { ...x, who: 'self' } : x);
  const newWhen = (key) => forTrait(defaults('when', key));
  const newStep = (key, side) => forTrait(E.makeStep(key, side));
  const sideOfRule = (id) => TRIGGERS[rules.find((r) => r.id === id)?.when.t]?.side ?? 'battle';
  const looseRule = (fields) => E.makeRule(rules, { when: { t: LOOSE }, tier: tierOf(), ...fields });
  const real = rules.filter((r) => !isLoose(r));
  const tooMany = `一处最多 ${RULE_LIMITS.rules} 条效果、每条最多 ${RULE_LIMITS.steps} 个动作、“如果”最多套 ${RULE_LIMITS.depth} 层。`;

  const ops = {
    patchRule: (id, patch) => commit(E.patchRule(rules, id, patch)),
    removeRule: (id) => commit(E.removeRule(rules, id)),
    setTrigger: (id, key) => {
      // 散积木接上“当…时”：与新拖出的“当…时”相同（特质中触发者默认为本干员）
      const loose = isLoose(rules.find((r) => r.id === id));
      let next = E.setTrigger(rules, id, key);
      if (loose) next = E.patchTrigger(next, id, forTrait(next.find((r) => r.id === id).when));
      commit(next);
    },
    patchTrigger: (id, patch) => commit(E.patchTrigger(rules, id, patch)),
    patchStep: (at, patch) => commit(E.patchStep(rules, at, patch)),
    removeStep: (at) => commit(E.removeStep(rules, at)),
    patchCond: (at, patch) => commit(E.patchCond(rules, at, patch)),
    removeCond: (at) => commit(E.removeCond(rules, at)),
    dropStep: (d, to) => {
      if (d.kind === 'rule') {
        // 整组散积木拖进其他效果：动作按顺序插入此处，条件接在该效果开头的条件之后
        const from = rules.find((r) => r.id === d.rule);
        if (!from || from.id === to.rule) return;
        let next = rules;
        from.do.forEach((st, i) => { next = E.putStep(next, { ...to, index: to.index + i }, st); });
        for (const c of from.if) next = E.putCond(next, { rule: to.rule, path: null }, c);
        const target = (list) => list.find((r) => r.id === to.rule);
        const moved = JSON.stringify(target(next)) !== JSON.stringify(target(rules));
        return commit(moved ? E.removeRule(next, from.id) : rules, tooMany);
      }
      if (d.src === 'palette') commit(E.putStep(rules, to, newStep(d.key, sideOfRule(to.rule))), tooMany);
      else commit(E.moveStep(rules, { rule: d.rule, path: d.path }, to), tooMany);
    },
    dropCond: (d, to) => {
      if (d.src === 'palette') commit(E.putCond(rules, to, defaults('if', d.key)), tooMany);
      else commit(E.moveCond(rules, d.at, to), tooMany);
    },
  };

  // 拖到画布空白处
  const dropCanvas = (ev) => {
    const d = drag;
    if (!d) return;
    ev.preventDefault();
    const box = canvasRef.current.getBoundingClientRect();
    const at = { x: ev.clientX - box.left + canvasRef.current.scrollLeft - (d.dx ?? 16), y: ev.clientY - box.top + canvasRef.current.scrollTop - (d.dy ?? 12) };
    dragEnd();
    // 尚无位置的效果先固定在当前显示的位置：否则新放入的积木有了位置后，这些效果会被移到它下方
    let pinned = rules;
    for (const r of rules) if (!r.at && auto[r.id]) pinned = E.patchRule(pinned, r.id, { at: auto[r.id] });
    dropOn(pinned, d, at);
  };
  const dropOn = (rules, d, at) => {
    if (d.src === 'canvas' && d.kind === 'rule') return commit(E.patchRule(rules, d.rule, { at: { x: Math.max(0, at.x), y: Math.max(0, at.y) } }));
    if (d.src === 'palette' && d.kind === 'when') return commit(E.addRule(rules, E.makeRule(rules, { when: newWhen(d.key), tier: tierOf(), at })), tooMany);
    // 动作、条件放到空白处：形成单独一组，不自动配“当…时”
    if (d.src === 'palette' && d.kind === 'do') {
      const side = d.key === 'if' ? 'battle' : ACTIONS[d.key].side === 'prep' ? 'prep' : 'battle';
      return commit(E.addRule(rules, looseRule({ at, step: newStep(d.key, side) })), tooMany);
    }
    if (d.src === 'palette' && d.kind === 'if') return commit(E.addRule(rules, looseRule({ at, cond: defaults('if', d.key) })), tooMany);
    if (d.src === 'canvas' && d.kind === 'step') {
      // 拖出动作：形成单独一组散积木（沿用原效果的档位）
      const from = rules.find((r) => r.id === d.rule);
      const step = E.getStep(rules, d);
      if (!from || !step) return;
      const next = E.removeStep(rules, d);
      return commit(E.addRule(next, E.makeRule(next, { when: { t: LOOSE }, tier: from.tier, at, step })), tooMany);
    }
  };
  const trash = () => {
    const d = drag;
    dragEnd();
    if (!d || d.src !== 'canvas') return;
    if (d.kind === 'rule') commit(E.removeRule(rules, d.rule));
    else if (d.kind === 'step') commit(E.removeStep(rules, d));
    else if (d.kind === 'cond') commit(E.removeCond(rules, d.at));
  };
  // 点击左侧的积木：加入选中的效果，未选中时新建一条
  const pick = (item) => {
    const target = rules.find((r) => r.id === selected);
    if (item.kind === 'when') {
      // 选中的是散积木：为其接上这个“当…时”
      if (target && isLoose(target)) return commit(E.setTrigger(rules, target.id, item.key));
      const r = E.makeRule(rules, { when: newWhen(item.key), tier: target?.tier ?? tierOf() });
      setSelected(r.id);
      return commit(E.addRule(rules, r), tooMany);
    }
    if (item.kind === 'if') {
      if (target) return commit(E.putCond(rules, { rule: target.id, path: null }, defaults('if', item.key)), tooMany);
      const r = looseRule({ cond: defaults('if', item.key) });
      setSelected(r.id);
      return commit(E.addRule(rules, r), tooMany);
    }
    const side = item.key === 'if' ? null : ACTIONS[item.key].side;
    const s = side === 'prep' ? 'prep' : 'battle';
    if (target && isLoose(target)) return commit(E.putStep(rules, { rule: target.id, parent: [], index: target.do.length }, newStep(item.key, s)), tooMany);
    if (target && (!side || side === 'both' || side === sideOfRule(target.id))) {
      return commit(E.putStep(rules, { rule: target.id, parent: [], index: target.do.length }, newStep(item.key, sideOfRule(target.id))), tooMany);
    }
    // 未选中效果（或选中的效果无法接上这块）：形成单独一组，不自动配“当…时”
    const r = looseRule({ tier: target?.tier ?? tierOf(), step: newStep(item.key, s) });
    setSelected(r.id);
    commit(E.addRule(rules, r), tooMany);
  };
  // 整理：按档位排成一列，记录位置
  const tidy = () => {
    const el = canvasRef.current;
    const heightOf = (id) => el.querySelector(`[data-rule="${CSS.escape(id)}"]`)?.offsetHeight ?? 120;
    const order = [...rules].sort((a, b) => (a.tier ?? 1) - (b.tier ?? 1));
    let y = 16;
    let next = rules;
    for (const r of order) {
      next = E.patchRule(next, r.id, { at: { x: 16, y } });
      y += heightOf(r.id) + 20;
    }
    commit(next);
  };

  // 没有位置的效果（新点击添加的、AI 写的、从说明读出的）排在已摆好的效果下方
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const box = (id) => el.querySelector(`[data-rule="${CSS.escape(id)}"]`);
    let bottom = 16;
    for (const r of rules) if (r.at) bottom = Math.max(bottom, r.at.y + (box(r.id)?.offsetHeight ?? 0) + 20);
    const next = {};
    for (const r of [...rules].filter((x) => !x.at).sort((a, b) => (a.tier ?? 1) - (b.tier ?? 1))) {
      next[r.id] = { x: 16, y: bottom };
      bottom += (box(r.id)?.offsetHeight ?? 120) + 20;
    }
    const h = Math.max(360, bottom + 140);
    if (JSON.stringify(next) !== JSON.stringify(auto)) setAuto(next);
    if (h !== height) setHeight(h);
  });

  const ctxBase = {
    attach, thresholds, bonds: props.bonds, items: props.items, chess: props.chess, summons: props.summons,
    createSummon: props.createSummon, openSummon: props.openSummon,
    names: { thisBond: props.names?.thisBond ?? '本盟约', bond: props.names?.bond ?? ((id) => props.bonds?.find((b) => b.id === id)?.name ?? id),
      item: props.names?.item ?? ((id) => props.items?.find((i) => i.id === id)?.name ?? id),
      chess: props.names?.chess ?? ((id) => props.chess?.find((c) => c.id === id)?.name ?? id),
      token: props.names?.token ?? ((k) => props.summons?.find((s) => s.key === k)?.name ?? k) },
  };
  const tokens = new Set((props.summons ?? []).map((s) => s.key));
  const checkCtx = { attach, tiers: thresholds.length || undefined, tokens, diy: props.diy };
  const byName = (rows) => {
    const m = new Map((rows ?? []).map((x) => [String(x.name).replace(/（.*）$/, ''), x.id]));
    return (n) => m.get(n) ?? null;
  };
  const parseCtx = {
    attach, names: ctxBase.names, thisBond: props.names?.thisBond, bondByName: byName(props.bonds), itemByName: byName(props.items), chessByName: byName(props.chess),
    tokenByName: (n) => props.summons?.find((s) => String(s.name).replace(/\s+/g, '') === n)?.key ?? null,
    poolOdds: (q) => poolOdds(props.pools, q),
    // 进阶装备的名字以“进阶”开头，不算“特殊X”
    itemsEndingWith: (x) => (props.items ?? []).filter((i) => !String(i.name).startsWith('进阶') && i.name !== x && String(i.name).endsWith(x)).map((i) => i.id),
    tierOf: (n) => (thresholds.indexOf(n) >= 0 ? thresholds.indexOf(n) + 1 : null),
  };
  const aiInput = {
    thisBond: props.names?.thisBond ?? '', thresholds, diy: !!props.diy,
    bonds: (props.bonds ?? []).map((b) => ({ id: b.id, name: b.name })), items: (props.items ?? []).map((i) => ({ id: i.id, name: i.name })),
    chess: (props.chess ?? []).map((c) => ({ id: c.id, name: c.name })), summons: (props.summons ?? []).map((x) => ({ key: x.key, name: x.name })),
  };
  // 接受 AI 的完整方案后，画布由外部换成新的效果
  const aiPlan = props.aiPlan && {
    ...props.aiPlan,
    onAccepted: (state) => {
      setTextOpen(false);
      setNote('已换成 AI 方案中的效果，可以继续修改。');
      return props.aiPlan.onAccepted(state);
    },
  };
  // 从说明读出的效果：换上不重复的 id，排在画布下方
  const addRead = async (found, prepare) => {
    if (rules.length + found.length > RULE_LIMITS.rules) return `超出上限：一处最多 ${RULE_LIMITS.rules} 条效果，当前已有 ${rules.length} 条。请少勾选几条，或者先删除一些。`;
    const list = await prepare(found);
    let next = rules;
    for (const r of list) {
      const { at, official, ...rest } = r;
      const one = { ...rest, id: newRuleId(next) };
      if (ATTACH_TIERED.has(attach)) one.tier = r.tier ?? 1;
      else delete one.tier;
      next = [...next, one];
    }
    // 先通知外部（特质需要同时改为“不要官方特质”，与本次保存一起发送）
    props.seed?.onAdopt?.();
    commit(next);
    setTextOpen(false);
    setNote(`已放上 ${list.length} 条效果，排在画布下方，可以继续修改。`);
    return null;
  };
  return html`<div class="bk-editor">
    <${Palette} attach=${attach} onPick=${pick} onTrash=${trash} />
    <div class="bk-main">
      <div class="bk-toolbar">
        <span class="muted small">${real.length ? `${real.length} 条效果` : '还没有效果。从左侧拖一块“当…时”到下方，或者直接点击它。'}${rules.length > real.length ? ` · ${rules.length - real.length} 组尚未接上“当…时”` : ''}</span>
        ${note && html`<span class="bk-note">${note}</span>`}
        <button class="small" onClick=${() => setTextOpen(!textOpen)} aria-expanded=${textOpen} title="粘贴官方说明读成积木，或者用自己的话描述并交给 AI 翻译">从说明文字读 · 让 AI 翻译</button>
        ${rules.length > 1 && html`<button class="small" onClick=${tidy}>整理</button>`}
      </div>
      ${textOpen && html`<${FromText} key=${props.seed?.key ?? 'plain'} attach=${attach} seed=${props.seed} ctx=${parseCtx} check=${checkCtx}
        aiInput=${aiInput} onAdd=${addRead} createSummon=${props.createSummon} onClose=${() => setTextOpen(false)} onText=${props.seed?.onText} plan=${aiPlan} />`}
      <div class="bk-canvas" ref=${canvasRef} style=${`height:${height}px`}
        onDragOver=${(ev) => { if (drag) ev.preventDefault(); }} onDrop=${dropCanvas}
        onPointerDown=${(ev) => { if (ev.target === ev.currentTarget) setSelected(null); }}>
        ${rules.map((r) => {
          const ctx = { ...ctxBase, side: isLoose(r) ? 'both' : TRIGGERS[r.when.t].side };
          const check = checkRule(r, checkCtx);
          return html`<${Stack} key=${r.id} rule=${r} pos=${r.at ?? auto[r.id] ?? { x: 16, y: 16 }} ops=${ops} ctx=${ctx}
            selected=${selected === r.id} onSelect=${setSelected} check=${check} />`;
        })}
      </div>
    </div>
  </div>`;
}
