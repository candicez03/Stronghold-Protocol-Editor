// 商店和自选：该版本商店中出售哪些干员、自选编队可以选择哪些干员。每次修改立即保存到工程。
import { h } from 'preact';
import { useState, useEffect, useMemo } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { resetBondOptions } from './bonds.js';
import { usePointerDrag } from './dnd.js';

const html = htm.bind(h);

const PROFESSIONS = { PIONEER: '先锋', WARRIOR: '近卫', TANK: '重装', SNIPER: '狙击', CASTER: '术师', MEDIC: '医疗', SUPPORT: '辅助', SPECIAL: '特种' };

/**
 * @param {{ onChanged: (state: any) => void }} props
 */
export function RosterEditor({ onChanged }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [q, setQ] = useState('');
  const [faction, setFaction] = useState('');
  useEffect(() => {
    api.roster().then(setView).catch((e) => setError(e.message));
  }, []);

  const save = async (patch, reset = false) => {
    setSaving(true);
    setError(null);
    try {
      const out = await api.updateRoster(patch, reset);
      setView(out.view);
      // 需要重新读取盟约的成员列表
      resetBondOptions();
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const [notice, setNotice] = useState(null);
  // 拖到另一边：该干员在整个工程中换成商店或自选干员（盟约名单一并更新）
  const switchSide = async (charId, to) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const out = await api.switchRoster(charId, to);
      setView(await api.roster());
      resetBondOptions();
      onChanged(out.state);
      setNotice(`“${out.name}”换成了${to === 'diy' ? '自选' : '商店'}干员${out.moved.length ? `，${out.moved.join('、')}中也已同步更换` : ''}。`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const dnd = usePointerDrag((d, zone) => {
    if (zone === d.side || canMove(d, zone)) return;
    if (d.side === 'candidate') save({ [zone]: { [d.c]: true } });
    else switchSide(d.c, zone);
  });
  /** 能否拖到 zone；可以时为 null，不可以时为原因 */
  const canMove = (d, zone) => {
    if (!view || zone === d.side) return null;
    if (d.side === 'candidate') {
      const o = view.candidates.find((x) => x.charId === d.c);
      if (zone === 'diy') return o?.canDiy ? null : '所有一期都没有这名干员的完整资料，无法放入自选';
      return o?.canShop ? null : '所有一期都没有这名干员的商店棋子和自选资料，无法放入商店';
    }
    const o = view.diy.find((x) => x.charId === d.c);
    if (zone === 'diy') return o?.hasData ? null : '所有一期都没有这名干员的完整资料，无法放入自选';
    return o?.canShop ? null : '所有一期都没有这名干员的商店棋子和自选资料，无法放入商店';
  };
  const zoneClass = (zone) => {
    const d = dnd.item;
    if (!d || d.side === zone) return '';
    const why = canMove(d, zone);
    return ` drop-zone${why ? ' drop-no' : ' drop-ok'}${!why && dnd.over === zone ? ' drop-over' : ''}`;
  };
  const zoneWhy = (zone) => (dnd.item && dnd.item.side !== zone ? canMove(dnd.item, zone) : null);

  const match = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (o, factions) => (!needle || `${o.name} ${o.charId}`.toLowerCase().includes(needle)) && (!faction || factions.includes(faction));
  }, [q, faction]);

  if (!view) return error ? html`<div class="error">${error}</div>` : html`<div class="muted pad">正在读取…</div>`;
  const fname = (id) => view.factions[id] ?? id;
  const shopFactions = (o) => (o.faction ? [o.faction] : []);
  const shop = view.shop.filter((o) => match(o, shopFactions(o)));
  const candidates = view.candidates.filter((o) => match(o, shopFactions(o)));
  const diy = view.diy.filter((o) => match(o, o.factions));
  const allFactions = [...new Set([...view.shop.flatMap(shopFactions), ...view.candidates.flatMap(shopFactions), ...view.diy.flatMap((o) => o.factions)])].sort(
    (a, b) => (view.factions[a] ? 0 : 1) - (view.factions[b] ? 0 : 1) || String(fname(a)).localeCompare(String(fname(b)), 'zh'),
  );
  const issues = (side) => [
    ...view.problems.filter((p) => p.side === side).map((p) => ({ ...p, level: 'problem' })),
    ...view.warnings.filter((p) => p.side === side).map((p) => ({ ...p, level: 'warning' })),
  ];
  // 一名干员不能同时在商店和自选中：加入一边时，服务器会将其从另一边移除
  const addToShop = (c) => save({ shop: { [c]: true } });
  const addToDiy = (c) => save({ diy: { [c]: true } });

  return html`<article class="record roster">
    <header>
      <h2>商店和自选</h2>
      <div class="muted">${view.versionLabel} · 修改后自动保存${saving ? ' · 正在保存…' : ''}</div>
    </header>
    <p class="muted small">
      设置这一期商店出售的干员和自选编队可选的干员。任何一期出现过的干员都可以使用：其他期才有的干员（例如第二期的隐现、
      第三期中只能自选的能天使），可以按那一期的资料加入这一期的商店或自选。练度按这一期计算，数值和技能沿用那一期，插件中会包含这些数据。
    </p>
    ${error && html`<div class="error">${error}</div>`}
    <span class="input-row">
      <input type="search" placeholder="搜索干员…" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
      <select value=${faction} onChange=${(e) => setFaction(e.currentTarget.value)}>
        <option value="">所有势力</option>
        ${allFactions.map((f) => html`<option value=${f}>${fname(f)}</option>`)}
      </select>
      ${view.changes.length > 0 && html`<button class="ghost small" onClick=${() => confirm('把商店和自选都恢复成官方设置？') && save({}, true)}>全部恢复成官方</button>`}
    </span>

    ${dnd.ghost}
    ${notice && html`<p class="small member-notice" role="status">${notice}</p>`}
    <section data-section="shop" data-drop="shop" class=${`roster-zone${zoneClass('shop')}`}>
      <h3>商店 <span class="muted small">${view.shop.filter((o) => o.inShop).length} 名</span></h3>
      <${Issues} list=${[...issues('shop'), ...issues('tier')]} />
      ${zoneWhy('shop') && html`<div class="small warn">${zoneWhy('shop')}</div>`}
      <div class="roster-list">
        ${shop.map(
          (o) => html`<label class=${`roster-row${o.inShop ? '' : ' off'}${dnd.item?.c === o.charId ? ' dragging' : ''}`}
            title="拖到下方的“自选”，换成自选干员" ...${saving || !o.inShop ? {} : dnd.handle({ c: o.charId, side: 'shop' }, o.name)}>
            <input type="checkbox" checked=${o.inShop} disabled=${saving} onChange=${(e) => save({ shop: { [o.charId]: e.currentTarget.checked ? (o.official ? null : true) : o.official ? false : null } })} />
            <span class="name">${o.name}</span>
            <span class="muted small">${o.tier}阶 · ${PROFESSIONS[o.profession] ?? ''}${o.faction ? ` · ${fname(o.faction)}` : ''}</span>
            ${o.officialTier != null && html`<span class="chip tiny" title="在这名干员的页面中修改">改成 ${o.tier} 阶（官方 ${o.officialTier} 阶）</span>`}
            ${!o.official && !o.failed && html`<span class="chip tiny" title="按这一期的棋子制作">照搬${o.from}</span>`}
            ${!o.official && o.failed && html`<span class="chip tiny warn" title="参见上方的问题">无法加入商店</span>`}
            ${o.official && !o.inShop && html`<span class="chip tiny">已撤下</span>`}
          </label>`,
        )}
        ${shop.length === 0 && html`<p class="muted small">没有匹配的干员。</p>`}
      </div>
      <details open=${!!q || !!faction}>
        <summary>加入其他期的干员（${candidates.length}）</summary>
        <div class="roster-list">
          ${candidates.slice(0, 80).map(
            (o) => html`<div class=${`roster-row${dnd.item?.c === o.charId ? ' dragging' : ''}`} title="拖到商店或自选中"
              ...${saving ? {} : dnd.handle({ c: o.charId, side: 'candidate' }, o.name)}>
              <span class="name">${o.name}</span>
              <span class="muted small">${o.tier != null ? `${o.tier}阶` : `${o.rarity}★`} · ${PROFESSIONS[o.profession] ?? ''}${o.faction ? ` · ${fname(o.faction)}` : ''} · 来自${o.from}</span>
              ${o.diy && html`<span class="chip tiny">这一期能自选</span>`}
              ${o.canShop && html`<button class="small" disabled=${saving} onClick=${() => addToShop(o.charId)}>加进商店</button>`}
              ${o.canDiy && !o.diy && html`<button class="small" disabled=${saving} onClick=${() => addToDiy(o.charId)}>放进自选</button>`}
            </div>`,
          )}
          ${candidates.length > 80 && html`<p class="muted small">还有 ${candidates.length - 80} 名，可以搜索名字或选择势力缩小范围。</p>`}
          ${candidates.length === 0 && html`<p class="muted small">没有匹配的干员。</p>`}
        </div>
      </details>
    </section>

    <section data-section="diy" data-drop="diy" class=${`roster-zone${zoneClass('diy')}`}>
      <h3>自选 <span class="muted small">${view.diy.filter((o) => o.inPool).length} 名能选</span></h3>
      <p class="muted small">这一期没有自选资料的干员，会按其他期的资料补全；练度不一致时，数值取最接近的练度。带召唤物的干员暂时无法补全。一名干员不能同时出现在商店和自选中：勾选自选会把它从商店撤下，加入商店会把它从自选中移除。
        可以在商店和自选之间直接拖动干员，盟约的成员名单会同步更换。</p>
      <${Issues} list=${issues('diy')} />
      ${zoneWhy('diy') && html`<div class="small warn">${zoneWhy('diy')}</div>`}
      <div class="roster-list">
        ${diy.map(
          (o) => html`<div class=${`roster-row${o.inPool ? '' : ' off'}${dnd.item?.c === o.charId ? ' dragging' : ''}`}
            title="拖到上方的商店，换成商店干员" ...${saving || o.inShop ? {} : dnd.handle({ c: o.charId, side: 'diy' }, o.name)}>
            <label class="inline">
              <input type="checkbox" checked=${o.inPool} disabled=${saving || (!o.hasData && !o.inPool)}
                onChange=${(e) => save({ diy: { [o.charId]: e.currentTarget.checked === o.official ? null : e.currentTarget.checked } })} />
              <span class="name">${o.name}</span>
            </label>
            <span class="muted small">${o.rarity}★${o.factions.length ? ` · ${o.factions.map(fname).join('、')}` : ''}${o.hasData ? '' : ' · 没有完整资料'}</span>
            ${o.from && !o.failed && html`<span class="chip tiny" title="这一期没有该干员的自选资料">照搬${o.from}</span>`}
            ${o.from && o.failed && html`<span class="chip tiny warn" title="参见上方的问题">无法补全自选资料</span>`}
            ${o.inShop && html`<span class="chip tiny" title="勾选自选会把它从商店撤下">在商店里</span>`}
            ${!o.inShop && o.canShop && html`<button class="small" disabled=${saving} onClick=${() => addToShop(o.charId)}>移到商店</button>`}
          </div>`,
        )}
        ${diy.length === 0 && html`<p class="muted small">没有匹配的干员。</p>`}
      </div>
    </section>
  </article>`;
}

function Issues({ list }) {
  if (!list.length) return null;
  return html`<ul class="inline-issues">
    ${list.map((p) => html`<li class=${p.level}><span class="tag">${p.level === 'warning' ? '提示' : '问题'}</span> ${p.message}</li>`)}
  </ul>`;
}
