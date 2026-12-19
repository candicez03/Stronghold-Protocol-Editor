// 盟约的成员名单（新盟约和官方盟约共用）：搜索添加、按势力添加、换到商店或自选、移出，点击名字编辑特质。
// 搜索范围包括其他一期才有的干员：加入时同时放进这一期的商店或自选。
import { h } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { Issues } from './common.js';
import { usePointerDrag } from './dnd.js';
import { useBondOptions, refreshBondOptions, factionName } from './options.js';
import { FACTIONS } from './core/bonds.js';
import { SIDE_LABEL, SIDE_BLOCK } from './core/roster.js';

const html = htm.bind(h);

/** 搜索结果至多显示几名 */
const MATCH_LIMIT = 40;

const otherSide = (side) => (side === 'shop' ? 'diy' : 'shop');

/** 换边后的说明：哪些盟约的名单也更换了（except：正在编辑的盟约，不重复列出）。 */
export function switchedNote({ name, moved }, to, except = null) {
  const others = moved.filter((n) => n !== except);
  return `“${name}”换成了${SIDE_LABEL[to]}干员${others.length ? `，${others.join('、')}中也已同步更换` : ''}。`;
}

/**
 * @typedef {{ charId: string, name?: string, official?: boolean, edited?: boolean }} Member
 *   official：官方成员（移出后列在“已移出的官方成员”中，可以放回）；edited：改过特质
 * @param {{ section: string, bond: string, bondName: string, rows: { shop: Member[], diy: Member[] }, left?: { side: 'shop' | 'diy', charId: string, name: string }[],
 *   issues: any[], setMembers: (ids: { shop?: string[], diy?: string[] }, on: boolean) => Promise<void> | void, reload: () => Promise<void>,
 *   onChanged: (state: any) => void, openOperator: (charId: string) => void, children?: any }} p
 *   bond：盟约的标识（官方盟约的 id，或新盟约的 new:<key>）；setMembers：加入或移出；reload：商店和自选变化后重新读取名单
 */
export function MemberList({ section, bond, bondName, rows, left = [], issues, setMembers, reload, onChanged, openOperator, children }) {
  const [q, setQ] = useState('');
  const [faction, setFaction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const options = useBondOptions();
  const byId = useMemo(() => new Map([
    ...(options?.shop ?? []).map((o) => [`shop:${o.charId}`, o]),
    ...(options?.diy ?? []).map((o) => [`diy:${o.charId}`, o]),
  ]), [options]);

  /** 修改整个工程的商店和自选（换边、加入其他一期的干员），然后重新读取名单 */
  const changeRoster = async (charId, to, join) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await api.switchRoster(charId, to, join ? bond : null);
      await refreshBondOptions();
      await reload();
      onChanged(out.state);
      setNotice(join ? `“${out.name}”已加入，同时放进了这一期的${SIDE_LABEL[to]}。` : switchedNote(out, to, bondName));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  /** 能否换到另一边；不能时为原因 */
  const blocked = (side, c) => {
    const o = byId.get(`${side}:${c}`);
    if (!o) return '这个游戏版本中没有这名干员';
    const to = otherSide(side);
    return (to === 'diy' ? o.canDiy : o.canShop) ? null : SIDE_BLOCK[to];
  };
  const dnd = usePointerDrag((d, to) => {
    if (to !== d.side && !blocked(d.side, d.c)) changeRoster(d.c, to, false);
  });

  if (!options) return html`<section data-section=${section}><h3>成员</h3><p class="muted">正在读取干员…</p></section>`;

  const has = (side, c) => rows[side].some((m) => m.charId === c);
  const chip = (side, m) => {
    const c = m.charId;
    const o = byId.get(`${side}:${c}`);
    const name = m.name ?? o?.name ?? c;
    const to = otherSide(side);
    const why = blocked(side, c);
    return html`<span class=${`chip member${dnd.item?.c === c ? ' dragging' : ''}`} data-char=${c}
      title=${why ? `${why}。` : `拖到“${SIDE_LABEL[to]}干员”一行，换成${SIDE_LABEL[to]}干员`} ...${busy ? {} : dnd.handle({ c, side }, name)}>
      <button class="link" title="编辑这名干员的特质" onClick=${() => openOperator(c)}>${name}</button>${m.edited && html`<span class="dot" title="改过特质"></span>`}
      ${side === 'shop' && o && html`<span class="muted small"> ${o.tier}阶</span>`}
      ${m.official === false && html`<span class="muted small"> 插件加入</span>`}
      <button class="ghost tiny" disabled=${busy || !!why} title=${why ?? `换成${SIDE_LABEL[to]}干员（整个工程同步更换）`} aria-label=${`把${name}换成${SIDE_LABEL[to]}干员`}
        onClick=${() => changeRoster(c, to, false)}>${to === 'diy' ? '↓ 自选' : '↑ 商店'}</button>
      <button class="ghost tiny" disabled=${busy} title="移出盟约" aria-label=${`把${name}移出盟约`} onClick=${() => setMembers({ [side]: [c] }, false)}>✕</button></span>`;
  };
  /** 每一行成员同时也是放置区：从另一行拖入即换边 */
  const row = (side) => {
    const d = dnd.item;
    const incoming = d && d.side !== side;
    const why = incoming ? blocked(d.side, d.c) : null;
    return html`<div class=${`member-group drop-zone${incoming ? (why ? ' drop-no' : ' drop-ok') : ''}${incoming && !why && dnd.over === side ? ' drop-over' : ''}`} data-zone=${side} data-drop=${side}>
      <div class="muted small">${SIDE_LABEL[side]}干员（${rows[side].length}）</div>
      <div class="chips">${rows[side].map((m) => chip(side, m))}${rows[side].length === 0 && html`<span class="muted small">无</span>`}</div>
      ${why && html`<div class="small warn">${why}</div>`}
    </div>`;
  };

  const addFaction = () => {
    const f = options.factions.find((x) => x.id === faction);
    if (!f) return;
    const fresh = (side) => f[side].filter((c) => !has(side, c) && !left.some((m) => m.side === side && m.charId === c));
    setMembers({ shop: fresh('shop'), diy: fresh('diy') }, true);
  };
  const needle = q.trim().toLowerCase();
  const hit = (o, factions) => `${o.name} ${o.charId} ${factions.map((f) => FACTIONS[f] ?? f).join(' ')}`.toLowerCase().includes(needle);
  const factionText = (list) => list.map((f) => FACTIONS[f] ?? f).join('、') || '无势力';
  const found = needle
    ? [
        ...options.shop.filter((o) => hit(o, [o.faction ?? ''])).map((o) => ({ side: 'shop', o, note: `商店 · ${o.tier}阶 · ${factionText(o.faction ? [o.faction] : [])}` })),
        ...options.diy.filter((o) => hit(o, o.factions)).map((o) => ({ side: 'diy', o, note: `自选 · ${factionText(o.factions)}${o.obtainable ? '' : ' · 平时无法选择'}` })),
        // 其他一期才有的干员：优先放进商店，之后可以换到自选
        ...options.others.filter((o) => hit(o, [o.faction ?? ''])).map((o) => {
          const side = o.canShop ? 'shop' : 'diy';
          return { side, o, other: true, note: `${o.from} · 加入后同时放进这一期的${SIDE_LABEL[side]}` };
        }),
      ]
    : [];
  const matches = found.slice(0, MATCH_LIMIT);

  return html`<section data-section=${section}>
    <h3>成员（${rows.shop.length + rows.diy.length}）</h3>
    <${Issues} list=${issues} />
    ${error && html`<div class="error">${error}</div>`}
    ${notice && html`<p class="small member-notice" role="status">${notice}</p>`}
    ${dnd.ghost}
    ${row('shop')}
    ${row('diy')}
    ${left.length > 0 && html`<div class="member-group">
      <div class="muted small">已移出的官方成员（${left.length}）</div>
      <div class="chips">${left.map((m) => html`<span class="chip member left" data-char=${m.charId}>${m.name}<span class="muted small"> ${SIDE_LABEL[m.side]}</span>
        <button class="ghost tiny" disabled=${busy} title="放回这个盟约" aria-label=${`把${m.name}放回盟约`} onClick=${() => setMembers({ [m.side]: [m.charId] }, true)}>放回</button>
      </span>`)}</div>
    </div>`}
    ${children}
    <div class="input-row">
      <input type="search" aria-label="搜索要加入的干员" placeholder="搜索干员名字或势力，包括其他一期的干员…" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
      <select aria-label="按势力添加" value=${faction} onChange=${(e) => setFaction(e.currentTarget.value)}>
        <option value="">按势力添加…</option>
        ${options.factions.map((f) => html`<option value=${f.id}>${factionName(f)}（商店 ${f.shop.length}，自选 ${f.diy.length}）</option>`)}
      </select>
      <button class="small" disabled=${!faction || busy} onClick=${addFaction}>全部加入</button>
    </div>
    ${matches.length > 0 &&
    html`<ul class="pick-list">
      ${matches.map(({ side, o, note, other }) => html`<li key=${`${side}:${o.charId}`}>
        <label class="choice inline">
          <input type="checkbox" checked=${has(side, o.charId)} disabled=${other && busy}
            onChange=${() => (other ? changeRoster(o.charId, side, true) : setMembers({ [side]: [o.charId] }, !has(side, o.charId)))} />
          ${o.name} <span class="muted small">${note}</span>
        </label>
      </li>`)}
    </ul>`}
    ${found.length > MATCH_LIMIT && html`<p class="muted small">还有 ${found.length - MATCH_LIMIT} 名，可以输入更完整的名字。</p>`}
    ${needle && found.length === 0 && html`<p class="muted small">没有找到“${q}”。</p>`}
    <p class="muted small">点击名字编辑干员的特质。在两行之间拖动，或点击“↓ 自选”“↑ 商店”，把干员在整个工程中换成自选或商店干员。一名干员不能同时出现在商店和自选中。</p>
  </section>`;
}
