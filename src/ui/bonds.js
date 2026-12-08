// 新建盟约：名字、人数档位、成员、每档的效果、图标。每次修改立刻保存到工程里。
import { h } from 'preact';
import { useState, useEffect, useMemo, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { AiSection } from './ai.js';
import { BOND_STATS, EFFECT_KINDS, FACTIONS, effectText } from './core/bonds.js';

const html = htm.bind(h);

/** 选项（干员、势力、装备、图标）每个工程只读一次。 */
let optionsCache = null;
function useBondOptions() {
  const [options, setOptions] = useState(optionsCache?.value ?? null);
  useEffect(() => {
    if (optionsCache) return;
    api.bondOptions().then((o) => {
      optionsCache = { value: o };
      setOptions(o);
    }).catch(() => {});
  }, []);
  return options;
}
/** 换工程以后选项要重新读（游戏版本可能不同）。 */
export function resetBondOptions() {
  optionsCache = null;
}

export const factionName = (f) => (f.label ? f.label : f.id);
export const iconLabel = (icon) => icon.name ?? FACTIONS[icon.key.replace(/Ship$/, '')] ?? icon.key;

/**
 * @param {{ bondKey: string, focusSection: string | null, onChanged: (state: any) => void, onDeleted: (state: any) => void,
 *   createSummon: () => Promise<string>, openSummon: (key: string) => void }} props
 *   createSummon：新建一个召唤物并返回 key；openSummon：跳到召唤物页
 */
export function NewBondEditor({ bondKey, focusSection, onChanged, onDeleted, createSummon, openSummon }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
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
  const remove = async () => {
    if (!confirm(`删除新盟约「${view.bond.name}」？这一步不能撤销。`)) return;
    const out = await api.removeBond(bondKey);
    onDeleted(out.state);
  };

  if (error && !view) return html`<div class="error">${error}</div>`;
  if (!view) return html`<div class="muted pad">正在读取…</div>`;
  const b = view.bond;
  const issues = (section) => [...view.problems.filter((p) => p.section === section).map((p) => ({ ...p, level: 'problem' })), ...view.warnings.filter((p) => p.section === section).map((p) => ({ ...p, level: 'warning' }))];
  return html`
    <article class="record newbond">
      <header>
        <h2>${b.name || '（没有名字）'} <span class="chip">新盟约</span></h2>
        <div class="muted small">${saving ? '正在保存…' : '每次修改都会自动保存到工程里。导出后在游戏里生效。'}</div>
        <div class="muted small mono">bonds / ${view.recordId}</div>
      </header>
      ${error && html`<div class="error">${error}</div>`}
      <${BasicSection} b=${b} save=${save} options=${options} issues=${issues('basic')} />
      <${MembersSection} b=${b} save=${save} options=${options} issues=${issues('members')} />
      <${AiSection} key=${`ai-${b.key}`} b=${b} onState=${onChanged}
        onAccepted=${async (next) => { onChanged(next); setView(await api.bond(bondKey)); }} />
      <${EffectsSection} b=${b} save=${save} options=${options} summons=${view.summons} createSummon=${createSummon} openSummon=${openSummon} issues=${issues('effects')} />
      <${DescSection} b=${b} view=${view} save=${save} />
      <section class="danger-zone">
        <button class="ghost" onClick=${remove}>删除这个新盟约</button>
      </section>
    </article>`;
}

function Issues({ list }) {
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
    // 删掉一档时，挂在后面档位上的效果往前挪，挂在这一档上的效果一起删掉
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
        <span>怎么数人数</span>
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
  const [error, setError] = useState(null);
  const file = useRef(null);
  const current = b.icon?.ref ? options?.icons.find((i) => i.key === b.icon.ref) : null;
  const upload = async (e) => {
    const f = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!f) return;
    setError(null);
    try {
      save({ icon: { png: await toIconPng(f) } });
      setOpen(false);
    } catch (err) {
      setError(err.message);
    }
  };
  return html`<div class="field icon-field">
    <span>图标</span>
    <span class="input-row">
      <span class="icon-preview">
        ${b.icon?.png ? html`<img src=${`data:image/png;base64,${b.icon.png}`} alt="" />` : current ? html`<${IconImage} icon=${current} />` : html`<span class="icon-missing small">默认</span>`}
      </span>
      <span class="muted small">${b.icon?.png ? '上传的图片' : current ? `借用官方图标：${iconLabel(current)}` : '没有设置图标，游戏里用默认图标'}</span>
      <button class="small" onClick=${() => setOpen(!open)}>借用官方图标</button>
      <button class="small" onClick=${() => file.current?.click()}>上传图片…</button>
      ${b.icon && html`<button class="ghost small" onClick=${() => save({ icon: null })}>不用图标</button>`}
      <input ref=${file} type="file" accept="image/*" hidden onChange=${upload} />
    </span>
    ${error && html`<span class="error small">${error}</span>`}
    ${open && options &&
    html`<div class="icon-grid">
      ${options.icons.map((i) => html`<button class=${b.icon?.ref === i.key ? 'active' : ''} title=${iconLabel(i)} onClick=${() => { save({ icon: { ref: i.key } }); setOpen(false); }}>
        <${IconImage} icon=${i} /><span class="small">${iconLabel(i)}</span>
      </button>`)}
    </div>`}
    <span class="muted small">借用官方图标时插件里只写引用，不带图片文件。上传的图片会缩到 256 像素以内存成 PNG。</span>
  </div>`;
}

function IconImage({ icon }) {
  const [broken, setBroken] = useState(false);
  if (broken) return html`<span class="icon-missing" title="这份原版还没有下载美术">${iconLabel(icon).slice(0, 2)}</span>`;
  return html`<img src=${icon.url} alt="" onError=${() => setBroken(true)} />`;
}

/** 把用户选的图片画到画布上，缩到 256 像素以内，存成 8 位 RGBA 的 PNG（原版要求的格式），返回 base64。 */
export async function toIconPng(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('图片太大了。');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('读不了这张图片，请换一张 PNG 或 JPG。'));
      el.src = url;
    });
    const scale = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const hgt = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = hgt;
    canvas.getContext('2d').drawImage(img, 0, 0, w, hgt);
    const data = canvas.toDataURL('image/png').split(',')[1];
    if (data.length * 0.75 > 512 * 1024) throw new Error('图片缩小以后仍然超过 512 KB，请换一张简单一些的图。');
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- 成员：商店干员和自选干员，可以按势力一次加进来 ----

function MembersSection({ b, save, options, issues }) {
  const [q, setQ] = useState('');
  const [faction, setFaction] = useState('');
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
  const chip = (side, c) => {
    const o = byId.get(`${side}:${c}`);
    return html`<span class="chip">${o?.name ?? c}${side === 'shop' && o ? html`<span class="muted small"> ${o.tier}费</span>` : ''}
      <button class="ghost tiny" title="移出盟约" onClick=${() => toggle(side, c)}>✕</button></span>`;
  };
  return html`<section data-section="members">
    <h3>成员（${total}）</h3>
    <${Issues} list=${issues} />
    <div class="member-group">
      <div class="muted small">商店里的干员（${b.members.length}）：普通和精英棋子都会加上这个盟约</div>
      <div class="chips">${b.members.map((c) => chip('shop', c))}${b.members.length === 0 && html`<span class="muted small">无</span>`}</div>
    </div>
    <div class="member-group">
      <div class="muted small">自选干员（${b.diyMembers.length}）</div>
      <div class="chips">${b.diyMembers.map((c) => chip('diy', c))}${b.diyMembers.length === 0 && html`<span class="muted small">无</span>`}</div>
    </div>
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
          <span class="muted small">${side === 'shop' ? `商店 · ${o.tier}费 · ${FACTIONS[o.faction] ?? o.faction ?? '无势力'}` : `自选 · ${o.factions.map((f) => FACTIONS[f] ?? f).join('、') || '无势力'}${o.obtainable ? '' : ' · 平时选不到'}`}</span>
        </label>
      </li>`)}
    </ul>`}
    ${needle && matches.length === 0 && html`<p class="muted small">没有找到「${q}」。</p>`}
  </section>`;
}

// ---- 效果：每一档达到时发生什么 ----

const KIND_ORDER = ['stat', 'summon', 'coldWind', 'funds', 'income', 'layers', 'item'];

function EffectsSection({ b, save, options, summons, createSummon, openSummon, issues }) {
  const setEffects = (effects) => save({ effects });
  const add = (tier, kind) => {
    const id = `e${Date.now().toString(36)}`;
    const e = { id, tier, kind };
    if (kind === 'stat') Object.assign(e, { stat: 'atkPct', value: 0.1 });
    else if (kind === 'summon') Object.assign(e, { summon: summons[0]?.key ?? '', count: 1 });
    else if (kind === 'coldWind') Object.assign(e, { interval: 10, duration: 3 });
    else if (kind === 'item') Object.assign(e, { item: options?.items[0]?.id ?? '', round: 1 });
    else e.value = 1;
    setEffects([...b.effects, e]);
  };
  const change = (id, patch) => setEffects(b.effects.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  const remove = (id) => setEffects(b.effects.filter((e) => e.id !== id));
  return html`<section data-section="effects">
    <h3>效果</h3>
    <p class="muted small">「成员属性提升」在战斗里对盟约成员生效（官方技能和特性都保留）；资金、收入、层数、装备在备战阶段生效。
      召唤物和寒风要用原版的「脚本（沙箱）」插件实现：编辑器的「启动游戏」已经按这个模式启动，房间里这类对局会标成非正式。</p>
    <${Issues} list=${issues} />
    ${b.thresholds.length === 0 && html`<p class="muted">先在上面添加人数档位。</p>`}
    ${b.thresholds.map((n, i) => {
      const tier = i + 1;
      const list = b.effects.filter((e) => e.tier === tier);
      return html`<div class="tier">
        <h4>${n} 人时</h4>
        ${list.length === 0 && html`<p class="muted small">这一档还没有效果。</p>`}
        ${list.map((e) => html`<${EffectRow} key=${e.id} e=${e} options=${options} summons=${summons}
          onNewSummon=${async () => { const key = await createSummon(); await change(e.id, { summon: key }); openSummon(key); }}
          openSummon=${openSummon}
          onChange=${(p) => change(e.id, p)} onRemove=${() => remove(e.id)} />`)}
        <span class="input-row">
          <select value="" onChange=${(ev) => { const k = ev.currentTarget.value; ev.currentTarget.value = ''; if (k) add(tier, k); }}>
            <option value="">＋ 添加效果…</option>
            ${KIND_ORDER.map((k) => html`<option value=${k}>${EFFECT_KINDS[k].label}</option>`)}
          </select>
        </span>
      </div>`;
    })}
  </section>`;
}

function EffectRow({ e, options, summons, onNewSummon, openSummon, onChange, onRemove }) {
  const itemName = (id) => options?.items.find((i) => i.id === id)?.name ?? id;
  const summonName = (key) => summons.find((s) => s.key === key)?.name ?? '（未选择）';
  let controls;
  if (e.kind === 'summon') {
    controls = html`
      <span>战斗开始时出现</span>
      <input class="short" type="number" min="1" max="3" value=${e.count} onChange=${(ev) => onChange({ count: Math.trunc(Number(ev.currentTarget.value)) })} />
      <span>个</span>
      ${summons.length
        ? html`<select value=${e.summon} onChange=${(ev) => onChange({ summon: ev.currentTarget.value })}>
            ${!summons.some((s) => s.key === e.summon) && html`<option value="">选择召唤物…</option>`}
            ${summons.map((s) => html`<option value=${s.key}>${s.name}</option>`)}
          </select>`
        : html`<span class="muted small">还没有召唤物</span>`}
      ${summons.some((s) => s.key === e.summon) && html`<button class="small" onClick=${() => openSummon(e.summon)}>编辑召唤物</button>`}
      <button class="small" onClick=${onNewSummon}>新建召唤物…</button>`;
  } else if (e.kind === 'coldWind') {
    controls = html`
      <span>每</span>
      <input class="short" type="number" min="1" max="60" value=${e.interval} onChange=${(ev) => onChange({ interval: Number(ev.currentTarget.value) })} />
      <span>秒刮一次寒风，所有敌人寒冷</span>
      <input class="short" type="number" min="0.5" max="30" step="0.5" value=${e.duration} onChange=${(ev) => onChange({ duration: Number(ev.currentTarget.value) })} />
      <span>秒</span>`;
  } else if (e.kind === 'stat') {
    const s = BOND_STATS[e.stat];
    const shown = s.pct ? Math.round(e.value * 1000) / 10 : e.value;
    controls = html`
      <select value=${e.stat} onChange=${(ev) => onChange({ stat: ev.currentTarget.value, value: BOND_STATS[ev.currentTarget.value].pct ? 0.1 : 10 })}>
        ${Object.entries(BOND_STATS).map(([k, v]) => html`<option value=${k}>${v.label}</option>`)}
      </select>
      <span>+</span>
      <input class="short" type="number" step=${s.pct ? 1 : 1} value=${shown} onChange=${(ev) => onChange({ value: s.pct ? Number(ev.currentTarget.value) / 100 : Number(ev.currentTarget.value) })} />
      <span>${s.pct ? '%' : '点'}</span>`;
  } else if (e.kind === 'item') {
    controls = html`
      <span>第</span>
      <input class="short" type="number" min="1" value=${e.round} onChange=${(ev) => onChange({ round: Number(ev.currentTarget.value) })} />
      <span>回合开始时获得</span>
      <select value=${e.item} onChange=${(ev) => onChange({ item: ev.currentTarget.value })}>
        ${(options?.items ?? []).map((i) => html`<option value=${i.id}>${i.tier ?? '?'}阶 · ${i.name}</option>`)}
      </select>`;
  } else {
    controls = html`
      <span>${EFFECT_KINDS[e.kind].label}</span>
      <input class="short" type="number" min="1" max="99" value=${e.value} onChange=${(ev) => onChange({ value: Math.trunc(Number(ev.currentTarget.value)) })} />`;
  }
  return html`<div class="effect-row">
    <span class="input-row">${controls}</span>
    <span class="muted small">${effectText(e, itemName, summonName)}</span>
    <button class="ghost small" onClick=${onRemove}>删除</button>
  </div>`;
}

// ---- 描述：按效果自动生成，或者自己写 ----

function DescSection({ b, view, save }) {
  const [draft, setDraft] = useState(b.desc || view.generatedDesc);
  return html`<section data-section="desc">
    <h3>盟约说明（玩家在游戏里看到的文字）</h3>
    <span class="input-row">
      <label class="choice inline"><input type="radio" checked=${b.autoDesc} onChange=${() => save({ autoDesc: true })} />按效果自动生成</label>
      <label class="choice inline"><input type="radio" checked=${!b.autoDesc} onChange=${() => { setDraft(b.desc || view.generatedDesc); save({ autoDesc: false, desc: b.desc || view.generatedDesc }); }} />自己写</label>
    </span>
    ${b.autoDesc
      ? html`<pre class="desc-preview">${view.generatedDesc || '（还没有效果）'}</pre>`
      : html`<textarea rows="5" value=${draft} onInput=${(e) => setDraft(e.currentTarget.value)} onChange=${(e) => save({ desc: e.currentTarget.value })}></textarea>
          <p class="muted small">自己写的说明不会随效果自动更新。改了效果以后记得同步文字。</p>`}
  </section>`;
}
