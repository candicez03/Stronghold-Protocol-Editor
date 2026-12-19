// 挑选干员（盟约的成员列表和新建向导共用）：按名字或势力搜索，或者一次加入整个势力。
// 搜索范围包括其他一期才有的干员，加入时同时放进这一期的商店或自选。
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { factionName } from './options.js';
import { FACTIONS } from './core/bonds.js';
import { SIDE_LABEL } from './core/roster.js';

const html = htm.bind(h);

/** 搜索结果至多显示几名 */
const MATCH_LIMIT = 40;

const factionText = (list) => list.map((f) => FACTIONS[f] ?? f).join('、') || '无势力';

/** 其他一期的干员加入到哪一边：优先商店，之后可以换到自选。 */
export const joinSide = (o) => (o.canShop ? 'shop' : 'diy');

/** 名字或势力中包含 q 的干员。other：其他一期才有。 */
function findOperators(options, q) {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const hit = (o, factions) => `${o.name} ${o.charId} ${factions.map((f) => FACTIONS[f] ?? f).join(' ')}`.toLowerCase().includes(needle);
  return [
    ...options.shop.filter((o) => hit(o, [o.faction ?? ''])).map((o) => ({ side: 'shop', o, note: `商店 · ${o.tier}阶 · ${factionText(o.faction ? [o.faction] : [])}` })),
    ...options.diy.filter((o) => hit(o, o.factions)).map((o) => ({ side: 'diy', o, note: `自选 · ${factionText(o.factions)}${o.obtainable ? '' : ' · 平时无法选择'}` })),
    ...options.others.filter((o) => hit(o, [o.faction ?? ''])).map((o) => ({ side: joinSide(o), o, other: true, note: `${o.from} · 加入后同时放进这一期的${SIDE_LABEL[joinSide(o)]}` })),
  ];
}

/**
 * @param {{ options: any, has: (side: 'shop' | 'diy', charId: string) => boolean, busy?: boolean,
 *   onToggle: (side: 'shop' | 'diy', operator: any, other: boolean) => void, onFaction: (faction: { shop: string[], diy: string[] }) => void }} p
 *   has：是否已经选上；onToggle：勾选或取消一名；onFaction：加入整个势力
 */
export function OperatorSearch({ options, has, busy = false, onToggle, onFaction }) {
  const [q, setQ] = useState('');
  const [faction, setFaction] = useState('');
  const found = findOperators(options, q);
  const matches = found.slice(0, MATCH_LIMIT);
  const addFaction = () => {
    const f = options.factions.find((x) => x.id === faction);
    if (f) onFaction(f);
  };
  return html`<div class="input-row">
      <input type="search" aria-label="搜索要加入的干员" placeholder="搜索干员名字或势力，包括其他一期的干员…" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
      <select aria-label="按势力添加" value=${faction} onChange=${(e) => setFaction(e.currentTarget.value)}>
        <option value="">按势力添加…</option>
        ${options.factions.map((f) => html`<option value=${f.id}>${factionName(f)}（商店 ${f.shop.length}，自选 ${f.diy.length}）</option>`)}
      </select>
      <button type="button" class="small" disabled=${!faction || busy} onClick=${addFaction}>全部加入</button>
    </div>
    ${matches.length > 0 &&
    html`<ul class="pick-list">
      ${matches.map(({ side, o, note, other }) => html`<li key=${`${side}:${o.charId}`}>
        <label class="choice inline">
          <input type="checkbox" checked=${has(side, o.charId)} disabled=${!!other && busy} onChange=${() => onToggle(side, o, !!other)} />
          ${o.name} <span class="muted small">${note}</span>
        </label>
      </li>`)}
    </ul>`}
    ${found.length > MATCH_LIMIT && html`<p class="muted small">还有 ${found.length - MATCH_LIMIT} 名，可以输入更完整的名字。</p>`}
    ${q.trim() && found.length === 0 && html`<p class="muted small">没有找到“${q}”。</p>`}`;
}
