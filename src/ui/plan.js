// 新建向导和待办：作者描述想做什么，编辑器边写边列出计划；开始后建好草稿，再按步骤条逐项细调。
// 向导只让作者更正识别结果（去掉、换边）。名字、档位、成员、效果在各自的页面中修改，不在这里重复提供。
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { planPools, adjustPlan, itemKey, NO_FIXES } from './core/plan.js';
import { SIDE_LABEL, SIDE_BLOCK } from './core/roster.js';

const html = htm.bind(h);

const EXAMPLE = '想加一个拉特兰盟约，成员是拉特兰的干员。\n3人：所有成员攻击力+20%\n6人：战斗开始时在场上放一台冰淇淋机，每 8 秒吹一次寒风\n成员获得时额外获得 1 资金。';

/** 停止输入多久后重新识别（毫秒） */
const DRAFT_DELAY = 350;

/** 一项计划的标题。 */
function itemTitle(x, { bonds, bands }) {
  const bond = `“${bonds.find((b) => b.id === x.bond)?.name ?? x.bond}”`;
  switch (x.kind) {
    case 'newBond': return `新建盟约“${x.name}”（${x.thresholds.join(' / ')} 人）`;
    case 'addon': return `修改官方盟约${bond}的效果`;
    case 'join': return `把干员加入官方盟约${bond}`;
    case 'traits': return '编辑干员特质';
    case 'summon': return `新建召唤物“${x.name}”`;
    case 'roster': return '调整商店和自选';
    case 'numbers': return '修改官方数值';
    case 'band': return `给官方策略“${bands.find((b) => b.id === x.band)?.name ?? x.band}”加效果`;
    default: return x.kind;
  }
}

/**
 * 新建向导（对话框）：描述 → 计划（随描述更新）→ 开始。
 * @param {{ onDone: (state: any, view?: any) => void, onSkip: (state: any) => void, again?: boolean }} p
 */
export function PlanWizard({ onDone, onSkip, again = false }) {
  const [view, setView] = useState(null);
  const [text, setText] = useState('');
  const [found, setFound] = useState(null); // 识别结果：{ items, notes, switches }
  const [fixes, setFixes] = useState(NO_FIXES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.plan().then(setView).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (!text.trim()) {
      setFound(null);
      return undefined;
    }
    let live = true;
    const t = setTimeout(() => {
      api.planDraft(text).then((d) => live && (setFound(d), setError(null)), (e) => live && setError(e.message));
    }, DRAFT_DELAY);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text]);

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
  /** 这名干员在工程中当前的一边；其他一期才有的干员为 null */
  const home = (c) => (view.shop.some((o) => o.charId === c) ? 'shop' : view.diy.some((o) => o.charId === c) ? 'diy' : null);
  const draft = view && found ? adjustPlan(found, fixes, home) : null;
  const start = () => run(async () => {
    // 按最新的描述建立：点击时可能还没有识别完刚输入的内容
    const last = adjustPlan(await api.planDraft(text), fixes, home);
    const out = await api.planStart(last.items, text, last.switches);
    onDone(out.state, out.view);
  });
  const skip = () => run(async () => onSkip((await api.planSkip()).state));
  const picked = draft?.items.filter((x) => x.on).length ?? 0;

  return html`<div class="modal-backdrop">
    <div class="modal plan-wizard" role="dialog" aria-modal="true" aria-label="新建向导">
      <header>
        <h2>${again ? '规划更多内容' : '想做些什么？'}</h2>
        <button class="ghost" onClick=${skip} disabled=${busy} aria-label="关闭">✕</button>
      </header>
      <div class="modal-body">
        ${error && html`<div class="error">${error}</div>`}
        ${!view && !error && html`<p class="muted">正在读取…</p>`}
        ${view &&
        html`<p class="muted small">用自己的话描述，每档效果写一行。编辑器会认出盟约、势力、干员和召唤物的名字，其他一期的干员也可以写。</p>
          <textarea rows="7" aria-label="想做什么" maxlength=${view.limits.text} value=${text} onInput=${(e) => setText(e.currentTarget.value)} placeholder=${`例如：\n${EXAMPLE}`}></textarea>`}
        ${draft &&
        html`<section class="plan-preview" aria-label="计划">
          <h3>计划</h3>
          ${draft.notes.map((n) => html`<p class="warn-box small">${n}</p>`)}
          ${draft.items.length > 0 &&
          html`<ol class="plan-items">
              ${draft.items.map((x) => html`<${PlanItem} key=${itemKey(x)} x=${x} view=${view} switches=${draft.switches} home=${home} fixes=${fixes} setFixes=${setFixes} />`)}
            </ol>
            <p class="muted small">点击“开始”后建好草稿，并按步骤打开各个页面。名字、档位、成员和效果都在页面中修改。</p>`}
        </section>`}
      </div>
      <footer class="actions">
        <button class="primary" onClick=${start} disabled=${busy || !picked}>${busy ? '正在建立…' : picked ? `开始（${picked} 项）` : '开始'}</button>
        <button onClick=${skip} disabled=${busy}>${again ? '取消' : '跳过，直接开始编辑'}</button>
      </footer>
    </div>
  </div>`;
}

/** 一项计划：标题、认出的干员。可以去掉整项或某名干员，也可以把干员换到商店或自选。 */
function PlanItem({ x, view, switches, home, fixes, setFixes }) {
  const key = itemKey(x);
  const setOff = (off) => setFixes({ ...fixes, off: { ...fixes.off, [key]: off } });
  if (!x.on) {
    return html`<li class="off"><div class="plan-item-head"><strong>${itemTitle(x, view)}</strong><span class="spacer"></span><button class="ghost small" onClick=${() => setOff(false)}>放回</button></div></li>`;
  }
  const pools = planPools(view.shop, view.diy, switches, view.others);
  const other = (c) => view.others.find((o) => o.charId === c);
  const drop = (c) => setFixes({ ...fixes, gone: { ...fixes.gone, [`${key} ${c}`]: true } });
  const move = (c, to) => setFixes({ ...fixes, side: { ...fixes.side, [c]: to } });
  const chip = (side, c) => {
    const o = pools[side].find((y) => y.charId === c);
    const to = side === 'shop' ? 'diy' : 'shop';
    const label = SIDE_LABEL[to];
    const can = home(c) === to || (to === 'diy' ? o?.canDiy : o?.canShop);
    const why = can ? null : `${SIDE_BLOCK[to]}。`;
    const name = o?.name ?? c;
    return html`<span class="chip">${name}${other(c) && html`<span class="muted small" title="点击“开始”后加入这一期"> ${other(c).from}</span>`}
      <button class="ghost tiny" disabled=${!can} title=${why ?? `换成${label}干员（开始后整个工程同步更换）`} aria-label=${`把${name}换成${label}干员`} onClick=${() => move(c, to)}>${to === 'diy' ? '↓ 自选' : '↑ 商店'}</button>
      <button class="ghost tiny" aria-label=${`去掉${name}`} onClick=${() => drop(c)}>✕</button></span>`;
  };
  const row = (label, side, ids) => ids?.length > 0 && html`<div class="field small"><span>${label}（${ids.length}）</span><div class="chips plan-ops">${ids.map((c) => chip(side, c))}</div></div>`;
  const named = (x.operators ?? []).map((c) => [...pools.shop, ...pools.diy].find((o) => o.charId === c)?.name ?? c);
  const empty = (x.kind === 'newBond' || x.kind === 'join') && !x.members.length && !x.diyMembers.length;
  return html`<li>
    <div class="plan-item-head"><strong>${itemTitle(x, view)}</strong><span class="spacer"></span><button class="ghost small" aria-label=${`不做：${itemTitle(x, view)}`} title="不做这一项" onClick=${() => setOff(true)}>✕</button></div>
    ${row('商店干员', 'shop', x.members)}
    ${row('自选干员', 'diy', x.diyMembers)}
    ${empty && html`<p class="muted small">没有认出成员。可以在描述中写干员或势力的名字，也可以开始后再添加。</p>`}
    ${named.length > 0 && html`<p class="small">${x.kind === 'roster' ? '加入这一期：' : ''}${named.join('、')}</p>`}
    ${x.intent?.trim() && html`<pre class="plan-intent small">${x.intent}</pre>`}
  </li>`;
}

// ---- 待办 ----

/** 能进入的待办：对应的内容没有被删除。 */
export const liveSteps = (todos) => (todos ?? []).filter((t) => !t.gone);

/**
 * 步骤条：当前步骤、上一步和下一步。一项做完后直接进入下一项，不需要回到待办清单。
 * @param {{ todos: any[], current: string, onGo: (todo: any) => void, onAll: () => void, onClose: () => void }} p
 */
export function StepBar({ todos, current, onGo, onAll, onClose }) {
  const steps = liveSteps(todos);
  const i = steps.findIndex((t) => t.id === current);
  if (i < 0) return null;
  const t = steps[i];
  return html`<nav class="return-bar step-bar" aria-label="当前步骤">
    <div class="step-text">
      <button class="link" title="回到这一步的页面" onClick=${() => onGo(t)}><strong>${t.finished ? '✓ ' : ''}第 ${i + 1} / ${steps.length} 步：${t.title}</strong></button>
      <span class="small muted">${t.detail}</span>
    </div>
    <button onClick=${() => onGo(steps[i - 1])} disabled=${i === 0}>上一步</button>
    ${i + 1 < steps.length
      ? html`<button class="primary" onClick=${() => onGo(steps[i + 1])} title=${steps[i + 1].title}>下一步</button>`
      : html`<button class="primary" onClick=${onClose}>完成</button>`}
    <button class="ghost" onClick=${onAll}>全部步骤</button>
    <button class="ghost" onClick=${onClose} aria-label="关闭步骤条">✕</button>
  </nav>`;
}

/**
 * 待办清单（侧边面板）。
 * @param {{ Panel: any, todos: any[], onClose: () => void, onGo: (todo: any) => void, onState: (s: any) => void, onPlanMore: () => void }} p
 */
export function PlanPanel({ Panel, todos, onClose, onGo, onState, onPlanMore }) {
  const [error, setError] = useState(null);
  const act = async (fn) => {
    try {
      onState((await fn()).state);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };
  const open = todos.filter((t) => !t.finished && !t.gone);
  return html`<${Panel} title="待办" onClose=${onClose}>
    ${error && html`<div class="error">${error}</div>`}
    <p class="muted small">${todos.length ? `还剩 ${open.length} 项，共 ${todos.length} 项。编辑器看得出已完成的项目会自动打勾，其余的可以手动勾选。` : '没有待办。'}</p>
    <ul class="plan-todos">
      ${todos.map((t) => html`<li key=${t.id} class=${t.finished ? 'done' : t.gone ? 'gone' : ''}>
        <label class="plan-todo-head">
          <input type="checkbox" checked=${t.finished} disabled=${t.auto} title=${t.auto ? '编辑器检测到已完成' : ''} onChange=${(e) => act(() => api.planCheck(t.id, e.currentTarget.checked))} />
          <strong>${t.title}</strong>
        </label>
        ${t.gone ? html`<p class="small muted">对应的内容已删除。</p>` : html`<button class="small" onClick=${() => onGo(t)}>去做</button>`}
      </li>`)}
    </ul>
    <div class="actions">
      <button class="small" onClick=${onPlanMore}>规划更多内容…</button>
      ${todos.length > 0 && html`<button class="ghost small" onClick=${() => confirm('清空待办清单？已经建好的盟约、召唤物等不受影响。') && act(() => api.planClear())}>清空待办</button>`}
    </div>
  </${Panel}>`;
}
