// 新建向导和待办清单：先询问作者想做什么，拆分为计划供作者确认，开始后建好草稿，再按待办逐项细调。
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { planPools, switchInPlan, pruneOthers } from './core/plan.js';

const html = htm.bind(h);

const KIND_LABEL = {
  newBond: '新建盟约',
  addon: '修改官方盟约的效果',
  join: '把干员加入官方盟约',
  traits: '编辑干员特质',
  summon: '新建召唤物',
  roster: '调整商店和自选',
  numbers: '修改官方数值',
  band: '给官方策略加效果',
};

const EXAMPLE = '想加一个拉特兰盟约，成员是拉特兰的干员。\n3人：所有成员攻击力+20%\n6人：战斗开始时在场上放一台冰淇淋机，每 8 秒吹一次寒风\n成员获得时额外获得 1 资金。';

/**
 * 新建向导（对话框）：描述 → 计划预览 → 开始。
 * @param {{ onDone: (state: any, view?: any) => void, onSkip: (state: any) => void, again?: boolean }} p
 */
export function PlanWizard({ onDone, onSkip, again = false }) {
  const [view, setView] = useState(null);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState(null); // { items, notes, switches }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.plan().then(setView).catch((e) => setError(e.message));
  }, []);

  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const makeDraft = () => run(async () => setDraft(await api.planDraft(text)));
  // 不写描述：直接进入计划，用“添加一项”逐项加入
  const emptyDraft = () => setDraft({ items: [], notes: [], switches: {} });
  const start = () => run(async () => {
    const out = await api.planStart(draft.items, text, draft.switches ?? {});
    onDone(out.state, out.view);
  });
  const skip = () => run(async () => onSkip((await api.planSkip()).state));
  const otherIds = new Set((view?.others ?? []).map((o) => o.charId));
  /** 修改计划项；其他一期的干员从名单中去掉后，同时去掉它的加入记录 */
  const withItems = (items) => {
    const next = { ...draft, items };
    return { ...next, switches: pruneOthers(next, otherIds) };
  };
  const setItem = (id, patch) => setDraft(withItems(draft.items.map((x) => (x.id === id ? { ...x, ...patch } : x))));
  const replaceItem = (id, next) => setDraft(withItems(draft.items.map((x) => (x.id === id ? next : x))));
  const addItem = (kind) => run(async () => {
    const { item } = await api.planBlank(kind);
    setDraft({ ...draft, items: [...draft.items, item] });
  });
  const picked = draft?.items.filter((x) => x.on).length ?? 0;
  // 商店 ⇄ 自选：向导中只改变预览，开始后才在整个工程中换边
  const switches = draft?.switches ?? {};
  const pools = view && draft ? planPools(view.shop, view.diy, switches, view.others ?? []) : null;
  /** 这名干员在工程中当前的一边；其他一期才有的干员为 null */
  const home = (c) => (view.shop.some((o) => o.charId === c) ? 'shop' : view.diy.some((o) => o.charId === c) ? 'diy' : null);
  const switchOp = (c, to) => setDraft({ ...draft, ...switchInPlan(draft, c, to, home(c)) });
  /** 把其他一期才有的干员加入一个计划项的名单：开始时加入这一期的商店（to = shop）或自选（to = diy） */
  const addOther = (itemId, field, c, to) => setDraft({
    ...draft,
    items: draft.items.map((x) => (x.id === itemId ? { ...x, [field]: [...new Set([...(x[field] ?? []), c])] } : x)),
    switches: { ...switches, [c]: to },
  });
  /** 能否换到另一边；不能时为原因 */
  const blocked = (side, c) => {
    const o = pools[side].find((x) => x.charId === c);
    if (side === 'shop') return home(c) === 'diy' || o?.canDiy ? null : '所有一期都没有这名干员的完整资料，无法放入自选';
    return home(c) === 'shop' || o?.canShop ? null : '所有一期都没有这名干员的商店棋子和自选资料，无法放入商店';
  };
  const opName = (c) => [...view.shop, ...view.diy, ...(view.others ?? [])].find((o) => o.charId === c)?.name ?? c;
  const switched = Object.entries(switches);

  return html`<div class="modal-backdrop">
    <div class="modal plan-wizard" role="dialog" aria-modal="true" aria-label="新建向导">
      <header>
        <h2>${draft ? '确认计划' : again ? '规划更多内容' : '想做些什么？'}</h2>
        <button class="ghost" onClick=${skip} disabled=${busy} aria-label="关闭">✕</button>
      </header>
      <div class="modal-body">
        ${error && html`<div class="error">${error}</div>`}
        ${!view && !error && html`<p class="muted">正在读取…</p>`}
        ${view && !draft &&
        html`<p class="muted small">描述这个插件要做什么。编辑器会把它拆成一份计划：建哪些盟约和召唤物、要编辑哪些干员。确认后先建好草稿，再按待办清单逐项细调。也可以跳过，直接开始编辑。</p>
          <textarea rows="7" aria-label="想做什么" maxlength=${view.limits.text} value=${text} onInput=${(e) => setText(e.currentTarget.value)} placeholder=${`例如：\n${EXAMPLE}`}></textarea>
          <p class="muted small">各档效果按“3人：…”“6人：…”每档写一行，编辑器会填入盟约。提到的干员名、势力名和召唤物也会认出来。不想写描述时，可以直接选择要做的项目。</p>`}
        ${view && draft &&
        html`${draft.notes.map((n) => html`<p class="warn-box small">${n}</p>`)}
          <p class="muted small">勾选的项目会在点击“开始”后建好草稿，并生成待办清单。这些草稿和手动建的一样，之后可以随时修改或删除。</p>
          ${switched.length > 0 && html`<p class="small member-notice" role="status">换边：${switched.map(([c, to]) => (home(c) ? `${opName(c)}换成${to === 'diy' ? '自选' : '商店'}干员` : `${opName(c)}加入这一期的${to === 'diy' ? '自选' : '商店'}`)).join('，')}。点击“开始”后在整个工程中生效，其他盟约的名单同步更换。</p>`}
          <ol class="plan-items">
            ${draft.items.map((x) => html`<li key=${x.id} class=${x.on ? '' : 'off'}>
              <label class="plan-item-head"><input type="checkbox" checked=${x.on} onChange=${(e) => setItem(x.id, { on: e.currentTarget.checked })} /><strong>${KIND_LABEL[x.kind]}</strong></label>
              ${x.on && html`<${ItemFields} x=${x} view=${view} pools=${pools} swap=${{ onSwitch: switchOp, blocked, addOther: (field, c, to) => addOther(x.id, field, c, to) }} items=${draft.items} set=${(patch) => setItem(x.id, patch)} replace=${(next) => replaceItem(x.id, next)} />`}
            </li>`)}
          </ol>
          ${draft.items.length === 0 && html`<p class="muted">计划为空。点击下方的按钮添加要做的项目。</p>`}
          <div class="plan-add" role="group" aria-label="添加一项">
            <span class="small muted">添加一项：</span>
            ${Object.entries(KIND_LABEL).map(([k, label]) => html`<button class="small" onClick=${() => addItem(k)} disabled=${busy}>＋ ${label}</button>`)}
          </div>`}
      </div>
      <footer class="actions">
        ${!draft
          ? html`<button class="primary" onClick=${makeDraft} disabled=${busy || !view || !text.trim()}>${busy ? '正在分析…' : '生成计划'}</button>
              <button onClick=${emptyDraft} disabled=${busy || !view}>不写描述，直接选择项目</button>
              <button onClick=${skip} disabled=${busy}>${again ? '取消' : '跳过，直接开始编辑'}</button>`
          : html`<button class="primary" onClick=${start} disabled=${busy || !picked}>${busy ? '正在建立…' : `开始（${picked} 项）`}</button>
              <button onClick=${() => setDraft(null)} disabled=${busy}>返回修改描述</button>`}
      </footer>
    </div>
  </div>`;
}

/**
 * 一个干员名单：可以移除，也可以从下拉框添加。
 * side 和 swap（{ onSwitch, blocked, addOther }）：名字旁显示“↓ 自选”或“↑ 商店”，把这名干员换到另一边；
 * 下拉框中还列出其他一期才有的干员（others），选择后开始时加入这一期的商店或自选。
 */
function OperatorChips({ ids, all, onChange, label, side, swap, others = [], field }) {
  const name = (c) => all.find((o) => o.charId === c)?.name ?? c;
  const rest = all.filter((o) => !ids.includes(o.charId));
  const taken = new Set(all.map((o) => o.charId));
  const extra = side && swap?.addOther ? others.filter((o) => !taken.has(o.charId) && (side === 'shop' ? o.canShop : o.canDiy)) : [];
  const pick = (c) => {
    if (!c) return;
    if (extra.some((o) => o.charId === c)) swap.addOther(field, c, side);
    else onChange([...ids, c]);
  };
  const swapButton = (c) => {
    if (!side || !swap) return null;
    const why = swap.blocked(side, c);
    const to = side === 'shop' ? 'diy' : 'shop';
    return html`<button class="ghost tiny" disabled=${!!why} title=${why ? `${why}。` : `换成${to === 'diy' ? '自选' : '商店'}干员（开始后整个工程同步更换）`}
      aria-label=${`把${name(c)}换成${to === 'diy' ? '自选' : '商店'}干员`} onClick=${() => swap.onSwitch(c, to)}>${side === 'shop' ? '↓ 自选' : '↑ 商店'}</button>`;
  };
  return html`<div class="chips plan-ops">
    ${ids.map((c) => html`<span class="chip">${name(c)}${swapButton(c)}<button class="ghost tiny" aria-label=${`去掉${name(c)}`} onClick=${() => onChange(ids.filter((x) => x !== c))}>✕</button></span>`)}
    ${ids.length === 0 && html`<span class="muted small">无</span>`}
    ${(rest.length > 0 || extra.length > 0) && html`<select class="small" aria-label=${label} value="" onChange=${(e) => pick(e.currentTarget.value)}>
      <option value="">＋ 添加</option>
      ${rest.map((o) => html`<option value=${o.charId}>${o.name}</option>`)}
      ${extra.length > 0 && html`<optgroup label=${`其他一期的干员（开始后加入这一期的${side === 'shop' ? '商店' : '自选'}）`}>
        ${extra.map((o) => html`<option value=${o.charId}>${o.name}（${o.from}）</option>`)}
      </optgroup>`}
    </select>`}
  </div>`;
}

function ItemFields({ x, view, pools, swap, items, set, replace }) {
  const thresholdText = (v) => v.join('、');
  const parseThresholds = (s) => s.split(/[^\d]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 100);
  const bondSelect = (value, onChange, label = '盟约') => html`<select aria-label=${label} value=${value} onChange=${(e) => onChange(e.currentTarget.value)}>
    ${view.bonds.map((b) => html`<option value=${b.id}>${b.name}</option>`)}
  </select>`;
  if (x.kind === 'newBond') {
    const fill = (faction) => {
      const f = view.factions.find((y) => y.id === faction);
      if (!f) return set({ faction: null });
      const members = pools.shop.filter((o) => o.faction === faction).map((o) => o.charId);
      const diyMembers = pools.diy.filter((o) => o.factions.includes(faction) && !members.includes(o.charId)).map((o) => o.charId);
      set({ faction, members, diyMembers });
    };
    return html`<div class="plan-fields">
      <label class="field small"><span>名字</span><input value=${x.name} maxlength="24" onInput=${(e) => set({ name: e.currentTarget.value })} /></label>
      <label class="field small"><span>人数档位</span><input value=${thresholdText(x.thresholds)} onChange=${(e) => set({ thresholds: parseThresholds(e.currentTarget.value) })} placeholder="例如 3、6" /></label>
      <label class="field small"><span>按势力加入成员</span>
        <select value=${x.faction ?? ''} onChange=${(e) => fill(e.currentTarget.value)}>
          <option value="">不按势力</option>
          ${view.factions.filter((f) => f.label).map((f) => html`<option value=${f.id}>${f.label}（商店 ${pools.shop.filter((o) => o.faction === f.id).length}，自选 ${pools.diy.filter((o) => o.factions.includes(f.id)).length}）</option>`)}
        </select>
      </label>
      <div class="field small"><span>商店干员（${x.members.length}）</span><${OperatorChips} ids=${x.members} all=${pools.shop} others=${view.others} field="members" side="shop" swap=${swap} label="添加商店干员" onChange=${(members) => set({ members })} /></div>
      <div class="field small"><span>自选干员（${x.diyMembers.length}）</span><${OperatorChips} ids=${x.diyMembers} all=${pools.diy} others=${view.others} field="diyMembers" side="diy" swap=${swap} label="添加自选干员" onChange=${(diyMembers) => set({ diyMembers })} /></div>
      <p class="muted small">点击名字旁的“↓ 自选”“↑ 商店”，可以把干员换到另一边。一名干员不能同时出现在商店和自选中，开始后整个工程同步更换。“＋ 添加”中也列出其他一期才有的干员，选择后开始时加入这一期。</p>
      <label class="field small"><span>各档效果（用自己的话写，之后可以交给 AI 翻译）</span>
        <textarea rows="3" value=${x.intent} onInput=${(e) => set({ intent: e.currentTarget.value })} placeholder=${x.thresholds.map((n) => `${n}人：`).join('\n')}></textarea>
      </label>
    </div>`;
  }
  if (x.kind === 'addon') {
    const b = view.bonds.find((y) => y.id === x.bond);
    return html`<div class="plan-fields">
      <label class="field small"><span>官方盟约</span>${bondSelect(x.bond, (bond) => set({ bond }))}</label>
      <label class="field small"><span>新效果（用自己的话写）</span><textarea rows="3" value=${x.intent} onInput=${(e) => set({ intent: e.currentTarget.value })}></textarea></label>
      ${b && html`<button class="link small" onClick=${() => replace({ id: x.id, kind: 'newBond', on: true, name: `${b.name}（新）`, thresholds: b.thresholds.length ? b.thresholds : [3, 6], faction: null, members: [], diyMembers: [], intent: x.intent })}>改为新建一个盟约</button>`}
    </div>`;
  }
  if (x.kind === 'join') {
    return html`<div class="plan-fields">
      <label class="field small"><span>官方盟约</span>${bondSelect(x.bond, (bond) => set({ bond }))}</label>
      <div class="field small"><span>加入的商店干员</span><${OperatorChips} ids=${x.members} all=${pools.shop} others=${view.others} field="members" side="shop" swap=${swap} label="添加商店干员" onChange=${(members) => set({ members })} /></div>
      <div class="field small"><span>加入的自选干员</span><${OperatorChips} ids=${x.diyMembers} all=${pools.diy} others=${view.others} field="diyMembers" side="diy" swap=${swap} label="添加自选干员" onChange=${(diyMembers) => set({ diyMembers })} /></div>
    </div>`;
  }
  if (x.kind === 'traits') {
    const planned = items.filter((y) => y.kind === 'newBond' && y.on);
    return html`<div class="plan-fields">
      <label class="field small"><span>哪个盟约的成员</span>
        <select value=${x.bondRef ?? ''} onChange=${(e) => set({ bondRef: e.currentTarget.value || null })}>
          <option value="">不限盟约</option>
          ${planned.map((y) => html`<option value=${`plan:${y.id}`}>${y.name}（新建）</option>`)}
          ${view.bonds.map((b) => html`<option value=${b.id}>${b.name}</option>`)}
        </select>
      </label>
      <div class="field small"><span>提到的干员</span><${OperatorChips} ids=${x.operators} all=${[...pools.shop, ...pools.diy]} label="添加干员" onChange=${(operators) => set({ operators })} /></div>
    </div>`;
  }
  if (x.kind === 'summon') {
    return html`<div class="plan-fields"><label class="field small"><span>名字</span><input value=${x.name} maxlength="24" onInput=${(e) => set({ name: e.currentTarget.value })} /></label></div>`;
  }
  if (x.kind === 'band') {
    return html`<div class="plan-fields"><label class="field small"><span>官方策略</span>
      <select value=${x.band} onChange=${(e) => set({ band: e.currentTarget.value })}>${view.bands.map((b) => html`<option value=${b.id}>${b.name}</option>`)}</select>
    </label></div>`;
  }
  return html`<p class="muted small plan-fields">${x.kind === 'roster' ? '开始后在待办中进入“商店和自选”。' : '开始后在左侧列表中选择要修改的项目。'}</p>`;
}

/**
 * 待办清单（侧边面板）。
 * @param {{ Panel: any, onClose: () => void, onGo: (todo: any) => void, onState: (s: any) => void, onPlanMore: () => void, version: any }} p
 */
export function PlanPanel({ Panel, onClose, onGo, onState, onPlanMore, version }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const load = () => api.plan().then(setView).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, [version]);
  const act = async (fn) => {
    try {
      const out = await fn();
      if (out.view) setView(out.view);
      if (out.state) onState(out.state);
    } catch (err) {
      setError(err.message);
    }
  };
  const todos = view?.todos ?? [];
  const open = todos.filter((t) => !t.finished && !t.gone);
  return html`<${Panel} title="待办" onClose=${onClose}>
    ${error && html`<div class="error">${error}</div>`}
    ${!view && !error && html`<p class="muted">正在读取…</p>`}
    ${view && html`<p class="muted small">${todos.length ? `还剩 ${open.length} 项，共 ${todos.length} 项。编辑器看得出已完成的项目会自动打勾，其余的可以手动勾选。` : '没有待办。'}</p>
      <ul class="plan-todos">
        ${todos.map((t) => html`<li key=${t.id} class=${t.finished ? 'done' : t.gone ? 'gone' : ''}>
          <label class="plan-todo-head">
            <input type="checkbox" checked=${t.finished} disabled=${t.auto} title=${t.auto ? '编辑器检测到已完成' : ''} onChange=${(e) => act(() => api.planCheck(t.id, e.currentTarget.checked))} />
            <strong>${t.title}</strong>
          </label>
          <p class="small muted">${t.gone ? '对应的内容已删除。' : t.detail}</p>
          ${!t.gone && (t.target || t.kind === 'numbers') && html`<button class="small" onClick=${() => onGo(t)}>去做</button>`}
        </li>`)}
      </ul>
      <div class="actions">
        <button class="small" onClick=${onPlanMore}>规划更多内容…</button>
        ${todos.length > 0 && html`<button class="ghost small" onClick=${() => confirm('清空待办清单？已经建好的盟约、召唤物等不受影响。') && act(() => api.planClear())}>清空待办</button>`}
      </div>`}
  </${Panel}>`;
}
