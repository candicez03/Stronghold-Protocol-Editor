// 新建盟约：名字、人数档位、成员、每档的效果、图标。每次修改立即保存到工程。
import { h } from 'preact';
import { useState, useEffect, useMemo, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { AiSection } from './ai.js';
import { FACTIONS } from './core/bonds.js';
import { BlockEditor } from './blocks.js';
import { isLoose } from './core/rules/ir.js';
import { ImageEditor } from './imageEditor.js';
import { ArtImage } from './art.js';
import { usePointerDrag } from './dnd.js';

const html = htm.bind(h);

/** 选项（干员、势力、装备、图标）每个工程只读取一次。 */
let optionsCache = null;
/** 正在显示的组件：重新读取选项后一起更新 */
const optionListeners = new Set();
export function useBondOptions() {
  const [options, setOptions] = useState(optionsCache?.value ?? null);
  useEffect(() => {
    optionListeners.add(setOptions);
    if (!optionsCache) {
      api.bondOptions().then((o) => {
        optionsCache = { value: o };
        setOptions(o);
      }).catch(() => {});
    }
    return () => optionListeners.delete(setOptions);
  }, []);
  return options;
}
/** 切换工程后需要重新读取选项（游戏版本可能不同）。 */
export function resetBondOptions() {
  optionsCache = null;
}
/** 商店和自选有变化：重新读取选项，正在显示的组件立即更新。 */
export async function refreshBondOptions() {
  optionsCache = null;
  const o = await api.bondOptions();
  optionsCache = { value: o };
  for (const set of optionListeners) set(o);
}

export const factionName = (f) => (f.label ? f.label : f.id);
export const iconLabel = (icon) => icon.name ?? FACTIONS[icon.key.replace(/Ship$/, '')] ?? icon.key;

/**
 * @param {{ bondKey: string, focusSection: string | null, onChanged: (state: any) => void, onDeleted: (state: any) => void,
 *   createSummon: () => Promise<string>, openSummon: (key: string) => void }} props
 *   createSummon：新建一个召唤物并返回 key；openSummon：跳转到召唤物页
 */
export function NewBondEditor({ bondKey, focusSection, onChanged, onDeleted, createSummon, openSummon, openOperator }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [seed, setSeed] = useState(null);
  const options = useBondOptions();
  useEffect(() => {
    api.bond(bondKey).then(setView).catch((e) => setError(e.message));
  }, [bondKey]);
  useEffect(() => {
    if (!view || !focusSection) return;
    const el = document.querySelector(`[data-section="${CSS.escape(focusSection)}"]`);
    if (el) {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1600);
    }
  }, [!!view, focusSection]);

  const save = async (patch) => {
    setSaving(true);
    setError(null);
    try {
      const out = await api.updateBond(bondKey, patch);
      setView(out.view);
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const [notice, setNotice] = useState(null);
  // 成员拖到另一行：该干员在整个工程中换成商店或自选干员
  const switchSide = async (charId, to) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const out = await api.switchRoster(charId, to);
      await refreshBondOptions();
      setView(await api.bond(bondKey));
      onChanged(out.state);
      const others = out.moved.filter((n) => n !== (view.bond.name || bondKey));
      setNotice(`“${out.name}”换成了${to === 'diy' ? '自选' : '商店'}干员${others.length ? `，${others.join('、')}中也已同步更换` : ''}。`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!confirm(`删除新盟约“${view.bond.name}”？此操作无法撤销。`)) return;
    try {
      onDeleted((await api.removeBond(bondKey)).state);
    } catch (err) {
      setError(err.message);
    }
  };

  if (error && !view) return html`<div class="error">${error}</div>`;
  if (!view) return html`<div class="muted pad">正在读取…</div>`;
  const b = view.bond;
  const issues = (section) => [...view.problems.filter((p) => p.section === section).map((p) => ({ ...p, level: 'problem' })), ...view.warnings.filter((p) => p.section === section).map((p) => ({ ...p, level: 'warning' }))];
  return html`
    <article class="record newbond">
      <header>
        <h2>${b.name || '（没有名字）'} <span class="chip">新盟约</span></h2>
        <div class="muted small">${saving ? '正在保存…' : '修改会自动保存到工程中，导出后在游戏中生效。'}</div>
        <div class="muted small mono">bonds / ${view.recordId}</div>
      </header>
      ${error && html`<div class="error">${error}</div>`}
      <${BasicSection} b=${b} save=${save} options=${options} issues=${issues('basic')} />
      <${MembersSection} b=${b} save=${save} options=${options} issues=${issues('members')} openOperator=${(c) => openOperator(c, view.recordId)}
        onSwitch=${switchSide} busy=${saving} notice=${notice} />
      <${AiSection} key=${`ai-${b.key}`} b=${b} onState=${onChanged}
        onAccepted=${async (next) => { onChanged(next); setView(await api.bond(bondKey)); }} />
      <section data-section="effects">
        <h3>效果</h3>
        <p class="muted small">从左侧拖动“当…时”“如果…”“做什么”积木拼成效果，每条效果下方会显示对应的说明。
          战斗中的效果对盟约成员生效，官方技能和特性都会保留。资金、层数、装备等效果在备战阶段生效。
          官方不支持的组合由插件自带的脚本执行。编辑器的“启动游戏”已按此模式启动，房间中这类对局会标记为非正式。</p>
        <${Issues} list=${issues('effects')} />
        ${b.thresholds.length === 0 && html`<p class="muted">请先在上方添加人数档位。</p>`}
        ${b.intent?.trim() &&
        html`<div class="plan-note small">
          <span class="muted">用自己的话写的效果（规则能识别的行可以直接读成积木，其余的自己拼，或者在上方交给 AI 翻译）：</span>
          <pre>${b.intent}</pre>
          <button class="small" onClick=${() => setSeed({ key: Date.now(), normal: b.intent })}>读入规划时写的效果</button>
        </div>`}
        <${RuleBlocks} attach="bond" rules=${b.rules ?? []} loose=${b.loose} setRules=${(rules, loose) => save({ rules, loose, effects: [] })} thresholds=${b.thresholds}
          thisBond=${b.name || '本盟约'} options=${options} summons=${view.summons} createSummon=${createSummon} openSummon=${openSummon} seed=${seed} />
      </section>
      <${DescSection} b=${b} view=${view} save=${save} />
      <section class="danger-zone">
        <button class="ghost" onClick=${remove}>删除这个新盟约</button>
      </section>
    </article>`;
}

export function Issues({ list }) {
  if (!list.length) return null;
  return html`<ul class="inline-issues">
    ${list.map((p) => html`<li class=${p.level}><span class="tag">${p.level === 'warning' ? '提示' : '问题'}</span> ${p.message}</li>`)}
  </ul>`;
}

// ---- 基本信息：名字、核心 / 附加、人数档位、计数方式、图标 ----

function BasicSection({ b, save, options, issues }) {
  const [threshold, setThreshold] = useState('');
  const addThreshold = () => {
    const n = Number(threshold);
    if (!Number.isInteger(n) || n < 1 || n > 100) return;
    save({ thresholds: [...b.thresholds, n] });
    setThreshold('');
  };
  const removeThreshold = (n) => {
    const i = b.thresholds.indexOf(n);
    // 删除一档时，挂在后面档位上的效果前移，挂在该档上的效果一并删除
    const effects = b.effects.filter((e) => e.tier !== i + 1).map((e) => (e.tier > i + 1 ? { ...e, tier: e.tier - 1 } : e));
    save({ thresholds: b.thresholds.filter((x) => x !== n), effects });
  };
  return html`<section data-section="basic">
    <h3>基本</h3>
    <${Issues} list=${issues} />
    <div class="form-grid">
      <label class="field">
        <span>名字</span>
        <input value=${b.name} maxlength="24" onChange=${(e) => save({ name: e.currentTarget.value.trim() })} />
      </label>
      <div class="field">
        <span>类型</span>
        <span class="input-row">
          <label class="choice inline"><input type="radio" checked=${!b.isCore} onChange=${() => save({ isCore: false })} />附加盟约</label>
          <label class="choice inline"><input type="radio" checked=${b.isCore} onChange=${() => save({ isCore: true })} />核心盟约</label>
        </span>
      </div>
      <div class="field">
        <span>人数档位（达到几人生效）</span>
        <span class="input-row">
          ${b.thresholds.map((n) => html`<span class="chip">${n} 人 <button class="ghost tiny" title="删除这一档" onClick=${() => removeThreshold(n)}>✕</button></span>`)}
          <input class="short" type="number" min="1" max="100" placeholder="人数" value=${threshold} onInput=${(e) => setThreshold(e.currentTarget.value)} onKeyDown=${(e) => e.key === 'Enter' && addThreshold()} />
          <button class="small" onClick=${addThreshold} disabled=${!threshold}>添加一档</button>
        </span>
      </div>
      <label class="field">
        <span>人数计算方式</span>
        <select value=${b.countMode} onChange=${(e) => save({ countMode: e.currentTarget.value })}>
          ${(options?.countModes ?? [{ id: b.countMode, label: b.countMode }]).map((m) => html`<option value=${m.id}>${m.label}</option>`)}
        </select>
      </label>
    </div>
    <${IconPicker} b=${b} save=${save} options=${options} />
  </section>`;
}

function IconPicker({ b, save, options }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null); // 正在调整的图片：刚选择的文件，或已保存的 PNG
  const file = useRef(null);
  const current = b.icon?.ref ? options?.icons.find((i) => i.key === b.icon.ref) : null;
  const upload = (e) => {
    const f = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (f) setEditing(f);
  };
  return html`<div class="field icon-field">
    <span>图标</span>
    <span class="input-row">
      <span class="icon-preview">
        ${b.icon?.png ? html`<img src=${`data:image/png;base64,${b.icon.png}`} alt="" />` : current ? html`<${IconImage} icon=${current} />` : html`<span class="icon-missing small">默认</span>`}
      </span>
      <span class="muted small">${b.icon?.png ? '上传的图片' : current ? `借用官方图标：${iconLabel(current)}` : '未设置图标，游戏中使用默认图标'}</span>
      <button class="small" onClick=${() => setOpen(!open)}>借用官方图标</button>
      <button class="small" onClick=${() => file.current?.click()}>上传图片…</button>
      ${b.icon?.png && html`<button class="small" onClick=${() => setEditing(b.icon.png)}>调整图片…</button>`}
      ${b.icon && html`<button class="ghost small" onClick=${() => save({ icon: null })}>不用图标</button>`}
      <input ref=${file} type="file" accept="image/*" hidden onChange=${upload} />
    </span>
    ${editing &&
    html`<${ImageEditor}
      target="bond"
      source=${editing}
      onCancel=${() => setEditing(null)}
      onDone=${async (png) => {
        await save({ icon: { png } });
        setEditing(null);
        setOpen(false);
      }}
    />`}
    ${open && options &&
    html`<div class="icon-grid">
      ${options.icons.map((i) => html`<button class=${b.icon?.ref === i.key ? 'active' : ''} title=${iconLabel(i)} onClick=${() => { save({ icon: { ref: i.key } }); setOpen(false); }}>
        <${IconImage} icon=${i} /><span class="small">${iconLabel(i)}</span>
      </button>`)}
    </div>`}
    <span class="muted small">借用官方图标时，插件中只写入引用，不包含图片文件。游戏会把盟约图标显示为灰色剪影，因此上传的图片需要透明背景。上传后可以把背景色设为透明，并缩放和拖动图片。</span>
  </div>`;
}

function IconImage({ icon }) {
  return html`<${ArtImage} src=${icon.url}
    fallback=${html`<span class="icon-missing" title="这份原版尚未下载美术，在“原版游戏”面板下载美术后即可显示">${iconLabel(icon).slice(0, 2)}</span>`} />`;
}

// ---- 成员：商店干员和自选干员，可以按势力一次性加入 ----

function MembersSection({ b, save, options, issues, openOperator, onSwitch, busy, notice }) {
  const [q, setQ] = useState('');
  const [faction, setFaction] = useState('');
  /** 拖动成员：放到另一行即换边 */
  const dnd = usePointerDrag((d, zone) => {
    if (zone !== d.side && !blocked(d.side, d.c)) onSwitch(d.c, zone);
  });
  const byId = useMemo(() => {
    const m = new Map();
    for (const o of options?.shop ?? []) m.set(`shop:${o.charId}`, o);
    for (const o of options?.diy ?? []) m.set(`diy:${o.charId}`, o);
    return m;
  }, [options]);
  if (!options) return html`<section data-section="members"><h3>成员</h3><p class="muted">正在读取干员…</p></section>`;
  const has = (side, c) => (side === 'shop' ? b.members : b.diyMembers).includes(c);
  const toggle = (side, c) => {
    const field = side === 'shop' ? 'members' : 'diyMembers';
    const list = b[field];
    save({ [field]: list.includes(c) ? list.filter((x) => x !== c) : [...list, c] });
  };
  const addFaction = () => {
    const f = options.factions.find((x) => x.id === faction);
    if (!f) return;
    save({ members: [...new Set([...b.members, ...f.shop])], diyMembers: [...new Set([...b.diyMembers, ...f.diy])] });
  };
  const needle = q.trim().toLowerCase();
  const matches = needle
    ? [
        ...options.shop.filter((o) => `${o.name} ${o.charId} ${FACTIONS[o.faction] ?? ''}`.toLowerCase().includes(needle)).map((o) => ({ side: 'shop', o })),
        ...options.diy.filter((o) => `${o.name} ${o.charId} ${o.factions.map((f) => FACTIONS[f] ?? f).join(' ')}`.toLowerCase().includes(needle)).map((o) => ({ side: 'diy', o })),
      ].slice(0, 40)
    : [];
  const total = b.members.length + b.diyMembers.length;
  const other = (side) => (side === 'shop' ? 'diy' : 'shop');
  /** 能否换到另一边；不能时为原因 */
  const blocked = (side, c) => {
    const o = byId.get(`${side}:${c}`);
    if (side === 'shop') return o?.canDiy ? null : '这一期没有这名干员的完整自选资料，无法放入自选';
    return o?.canShop ? null : '所有一期的商店中都没有这名干员，无法放入商店';
  };
  const chip = (side, c) => {
    const o = byId.get(`${side}:${c}`);
    const why = blocked(side, c);
    return html`<span class=${`chip member${dnd.item?.c === c ? ' dragging' : ''}`} data-char=${c}
      title=${why ? `${why}。` : `拖到${side === 'shop' ? '下方“自选干员”' : '上方“商店里的干员”'}一行，换成${side === 'shop' ? '自选' : '商店'}干员`}
      ...${busy ? {} : dnd.handle({ c, side }, o?.name ?? c)}>
      <button class="link" title="编辑这名干员的特质" onClick=${() => openOperator(c)}>${o?.name ?? c}</button>${side === 'shop' && o ? html`<span class="muted small"> ${o.tier}阶</span>` : ''}
      <button class="ghost tiny" disabled=${busy || !!why} title=${why ?? `换成${side === 'shop' ? '自选' : '商店'}干员（整个工程同步更换）`} aria-label=${`把${o?.name ?? c}换成${side === 'shop' ? '自选' : '商店'}干员`}
        onClick=${() => onSwitch(c, other(side))}>${side === 'shop' ? '↓ 自选' : '↑ 商店'}</button>
      <button class="ghost tiny" title="移出盟约" onClick=${() => toggle(side, c)}>✕</button></span>`;
  };
  /** 每一行成员同时也是放置区：从另一行拖入即换边 */
  const zone = (side) => {
    const d = dnd.item;
    const incoming = d && d.side !== side;
    const why = incoming ? blocked(d.side, d.c) : null;
    return {
      class: `member-group drop-zone${incoming ? (why ? ' drop-no' : ' drop-ok') : ''}${incoming && !why && dnd.over === side ? ' drop-over' : ''}`,
      why,
    };
  };
  const shopZone = zone('shop');
  const diyZone = zone('diy');
  return html`<section data-section="members">
    <h3>成员（${total}）</h3>
    <${Issues} list=${issues} />
    ${notice && html`<p class="small member-notice" role="status">${notice}</p>`}
    ${dnd.ghost}
    <div class=${shopZone.class} data-zone="shop" data-drop="shop">
      <div class="muted small">商店里的干员（${b.members.length}）：普通和精英棋子都会加入这个盟约。点击名字可以为干员添加特质（获得时、休整期结束时等）。</div>
      <div class="chips">${b.members.map((c) => chip('shop', c))}${b.members.length === 0 && html`<span class="muted small">无</span>`}</div>
      ${shopZone.why && html`<div class="small warn">${shopZone.why}</div>`}
    </div>
    <div class=${diyZone.class} data-zone="diy" data-drop="diy">
      <div class="muted small">自选干员（${b.diyMembers.length}）</div>
      <div class="chips">${b.diyMembers.map((c) => chip('diy', c))}${b.diyMembers.length === 0 && html`<span class="muted small">无</span>`}</div>
      ${diyZone.why && html`<div class="small warn">${diyZone.why}</div>`}
    </div>
    <p class="muted small">在两行之间拖动成员，或点击名字旁的“↓ 自选”“↑ 商店”，可以把干员在整个工程中换成自选或商店干员。一名干员不能同时出现在商店和自选中，其他盟约的名单也会同步更换。</p>
    <div class="input-row">
      <select value=${faction} onChange=${(e) => setFaction(e.currentTarget.value)}>
        <option value="">按势力添加…</option>
        ${options.factions.map((f) => html`<option value=${f.id}>${factionName(f)}（商店 ${f.shop.length}，自选 ${f.diy.length}）</option>`)}
      </select>
      <button class="small" disabled=${!faction} onClick=${addFaction}>全部加入</button>
      <input type="search" placeholder="搜索干员名字…" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
    </div>
    ${matches.length > 0 &&
    html`<ul class="pick-list">
      ${matches.map(({ side, o }) => html`<li>
        <label class="choice inline">
          <input type="checkbox" checked=${has(side, o.charId)} onChange=${() => toggle(side, o.charId)} />
          ${o.name}
          <span class="muted small">${side === 'shop' ? `商店 · ${o.tier}阶 · ${FACTIONS[o.faction] ?? o.faction ?? '无势力'}` : `自选 · ${o.factions.map((f) => FACTIONS[f] ?? f).join('、') || '无势力'}${o.obtainable ? '' : ' · 平时无法选择'}`}</span>
        </label>
      </li>`)}
    </ul>`}
    ${needle && matches.length === 0 && html`<p class="muted small">没有找到“${q}”。</p>`}
  </section>`;
}

// ---- 效果：每一档达到时的效果 ----

/**
 * 盟约使用的积木编辑器（新盟约和官方盟约共用）：把选项整理为积木所需的形式。
 */
export function RuleBlocks({ attach, rules, loose, setRules, thresholds, thisBond, options, summons, createSummon, openSummon, diy, seed }) {
  const chess = useMemo(() => [
    ...(options?.shop ?? []).map((c) => ({ id: c.charId, name: `${c.name}（${c.tier}阶）` })),
    ...(options?.diy ?? []).map((c) => ({ id: c.charId, name: `${c.name}（自选）` })),
  ], [options]);
  // 尚未接上“当…时”的散积木与效果位于同一块画布，保存时分开（setRules(效果, 散积木)）
  const all = useMemo(() => [...(rules ?? []), ...(loose ?? [])], [rules, loose]);
  const save = (list) => setRules(list.filter((r) => !isLoose(r)), list.filter(isLoose));
  return html`<${BlockEditor} attach=${attach} rules=${all} setRules=${save} thresholds=${thresholds}
    names=${{ thisBond }} bonds=${options?.bonds ?? []} items=${options?.items ?? []} chess=${chess} pools=${options?.pools ?? []}
    summons=${summons} createSummon=${createSummon} openSummon=${openSummon} diy=${diy} seed=${seed} />`;
}

// ---- 描述：按效果自动生成，或自行编写 ----

function DescSection({ b, view, save }) {
  const [draft, setDraft] = useState(b.desc || view.generatedDesc);
  return html`<section data-section="desc">
    <h3>盟约说明（玩家在游戏中看到的文字）</h3>
    <span class="input-row">
      <label class="choice inline"><input type="radio" checked=${b.autoDesc} onChange=${() => save({ autoDesc: true })} />按效果自动生成</label>
      <label class="choice inline"><input type="radio" checked=${!b.autoDesc} onChange=${() => { setDraft(b.desc || view.generatedDesc); save({ autoDesc: false, desc: b.desc || view.generatedDesc }); }} />自己写</label>
    </span>
    ${b.autoDesc
      ? html`<pre class="desc-preview">${view.generatedDesc || '（尚无效果）'}</pre>`
      : html`<textarea rows="5" value=${draft} onInput=${(e) => setDraft(e.currentTarget.value)} onChange=${(e) => save({ desc: e.currentTarget.value })}></textarea>
          <p class="muted small">自己写的说明不会随效果自动更新，修改效果后请同步修改文字。</p>`}
  </section>`;
}
