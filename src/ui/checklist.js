// 新建向导：选一件想做的事，填写与它有关的几项，开始后建好草稿，按步骤条逐项完成。
// 清单只问建草稿必需的内容；效果在积木画布上编辑，图标和其他细节在各自的步骤中设置。
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { OperatorSearch, joinSide } from './operatorSearch.js';
import { useBondOptions } from './options.js';
import { GOALS, MAX_SUMMONS, blankAnswers, missingAnswer, checklistItems, checklistSwitches, previewSteps, sameOfficial } from './core/checklist.js';
import { planPools, switchInPlan } from './core/plan.js';
import { KINDS } from './core/kinds.js';
import { SIDE_LABEL, SIDE_BLOCK } from './core/roster.js';

const html = htm.bind(h);

/** 可以只改数值的类别 */
const NUMBER_LISTS = ['bond', 'band', 'enemy', 'item', 'token'];

/** 想做的事，每件一张卡片（向导的第一步和欢迎页共用）。 */
export function GoalCards({ onPick, disabled = false }) {
  return html`<div class="start-cards">
    ${GOALS.map((g) => html`<button key=${g.id} class="start-card" disabled=${disabled} onClick=${() => onPick(g.id)}><strong>${g.label}</strong><span class="small muted">${g.note}</span></button>`)}
  </div>`;
}

/**
 * 新建向导（对话框）：选一件事 → 填写清单 → 开始。
 * @param {{ goal?: string | null, again?: boolean, onDone: (state: any) => void, onSkip: (state: any) => void }} p goal：已经选好的事
 */
export function PlanWizard({ goal = null, again = false, onDone, onSkip }) {
  const [view, setView] = useState(null);
  const [answers, setAnswers] = useState(goal ? blankAnswers(goal) : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const options = useBondOptions();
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
  const start = () => run(async () => onDone((await api.planStart(checklistItems(answers), checklistSwitches(answers))).state));
  const skip = () => run(async () => onSkip((await api.planSkip()).state));
  const ready = view && options;
  const missing = answers && missingAnswer(answers);
  const pools = ready && answers ? planPools(options.shop, options.diy, answers.switches ?? {}, options.others) : null;
  const steps = pools && !missing ? previewSteps(checklistItems(answers), { bonds: view.bonds, bands: view.bands, ...pools }) : [];
  const set = (patch) => setAnswers((a) => ({ ...a, ...patch }));

  return html`<div class="modal-backdrop">
    <div class="modal plan-wizard" role="dialog" aria-modal="true" aria-label="新建向导">
      <header>
        <h2>${answers ? GOALS.find((g) => g.id === answers.goal).label : again ? '再加一件事' : '想做些什么？'}</h2>
        <button class="ghost" onClick=${skip} disabled=${busy} aria-label="关闭">✕</button>
      </header>
      <div class="modal-body">
        ${error && html`<div class="error">${error}</div>`}
        ${!ready && !error && html`<p class="muted">正在读取…</p>`}
        ${ready && !answers && html`<p class="muted small">先选一件事，做完后可以在“待办”中再加。</p><${GoalCards} onPick=${(id) => setAnswers(blankAnswers(id))} disabled=${busy} />`}
        ${ready && answers && html`<${Checklist} a=${answers} set=${set} setAnswers=${setAnswers} view=${view} options=${options} pools=${pools} />
          <section class="plan-preview" aria-label="步骤">
            <h3>开始后的步骤</h3>
            ${missing ? html`<p class="muted small">${missing}</p>` : html`<ol class="plan-steps small">${steps.map((s) => html`<li>${s}</li>`)}</ol>`}
          </section>`}
      </div>
      <footer class="actions">
        ${answers && html`<button class="primary" onClick=${start} disabled=${busy || !ready || !!missing}>${busy ? '正在建立…' : '开始'}</button>
          <button onClick=${() => setAnswers(null)} disabled=${busy}>重新选择</button>`}
        <button class=${answers ? 'ghost' : ''} onClick=${skip} disabled=${busy}>${again ? '取消' : '跳过，直接开始编辑'}</button>
      </footer>
    </div>
  </div>`;
}

/** 一件事的清单。 */
function Checklist({ a, set, setAnswers, view, options, pools }) {
  const tick = (key, label, note) => html`<label class="choice"><input type="checkbox" checked=${a[key]} onChange=${(e) => set({ [key]: e.currentTarget.checked })} /><span>${label}${note && html`<span class="muted small"> ${note}</span>`}</span></label>`;
  const members = (title) => html`<${Picker} title=${title} a=${a} set=${set} options=${options} pools=${pools} />`;
  const summons = html`<${SummonNames} list=${a.summons} onChange=${(list) => set({ summons: list })} />`;
  switch (a.goal) {
    case 'newBond': {
      const official = sameOfficial(a.name, view.bonds);
      return html`
        <label class="field"><span>名字</span><input value=${a.name} maxlength="24" placeholder="例如：冰雪" onInput=${(e) => set({ name: e.currentTarget.value })} /></label>
        ${official && html`<p class="warn-box small">这一期已有官方盟约“${official.name}”。继续填写会另外新建一个同名的盟约。
          <button class="small" onClick=${() => setAnswers({ ...blankAnswers('bond'), bond: official.id })}>改为修改官方盟约</button></p>`}
        <div class="field"><span>类型</span><span class="input-row">
          <label class="choice inline"><input type="radio" checked=${!a.isCore} onChange=${() => set({ isCore: false })} />附加盟约</label>
          <label class="choice inline"><input type="radio" checked=${a.isCore} onChange=${() => set({ isCore: true })} />核心盟约</label>
        </span></div>
        <${Tiers} list=${a.thresholds} onChange=${(thresholds) => set({ thresholds })} />
        ${members('成员')}
        ${summons}
        <div class="field"><span>还要做什么</span>
          ${tick('icon', '设置图标', '借用官方图标或上传图片')}
          ${tick('traits', '给成员编辑特质', '例如获得时、休整期结束时的效果')}
        </div>`;
    }
    case 'bond':
      return html`
        <label class="field"><span>官方盟约</span><select value=${a.bond} onChange=${(e) => set({ bond: e.currentTarget.value })}>
          <option value="">选择盟约…</option>${view.bonds.map((b) => html`<option value=${b.id}>${b.name}</option>`)}</select></label>
        <div class="field"><span>要做什么</span>
          ${tick('effects', '修改效果和数值', '改官方数值、添加新效果、替换高档位的效果')}
          ${tick('join', '加入或移出干员')}
          ${tick('traits', '给成员编辑特质')}
        </div>
        ${a.join && members('要加入的干员')}
        ${summons}`;
    case 'traits':
      return members('要编辑的干员');
    case 'band':
      return html`<label class="field"><span>官方策略</span><select value=${a.band} onChange=${(e) => set({ band: e.currentTarget.value })}>
        <option value="">选择策略…</option>${view.bands.map((b) => html`<option value=${b.id}>${b.name}</option>`)}</select></label>`;
    case 'numbers':
      return html`<div class="field"><span>哪一类</span><span class="input-row">
        ${NUMBER_LISTS.map((k) => html`<label class="choice inline"><input type="radio" name="numbers" checked=${a.list === k} onChange=${() => set({ list: k })} />${KINDS[k].label}</label>`)}
      </span></div>`;
    default:
      return html`<p class="muted small">没有需要填写的内容，点击“开始”打开页面。</p>`;
  }
}

/** 人数档位：每档一个输入框。 */
function Tiers({ list, onChange }) {
  const put = (i, v) => {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1 && n <= 100) onChange([...new Set(list.map((x, k) => (k === i ? n : x)))].sort((x, y) => x - y));
  };
  return html`<div class="field"><span>人数档位（场上达到几人时生效）</span><span class="input-row">
    ${list.map((n, i) => html`<span key=${n} class="chip"><input type="number" min="1" max="100" aria-label=${`第 ${i + 1} 档人数`} value=${n} onChange=${(e) => put(i, e.currentTarget.value)} /> 人
      ${list.length > 1 && html`<button type="button" class="ghost tiny" aria-label=${`去掉 ${n} 人档`} onClick=${() => onChange(list.filter((x) => x !== n))}>✕</button>`}</span>`)}
    ${list.length < 6 && html`<button type="button" class="small" onClick=${() => onChange([...list, list[list.length - 1] + 3])}>＋ 加一档</button>`}
  </span></div>`;
}

/** 需要的新召唤物：只填名字，开始后在盟约页上设置外观和属性。 */
function SummonNames({ list, onChange }) {
  return html`<div class="field"><span>新召唤物（可选）</span>
    ${list.map((name, i) => html`<span class="input-row"><input aria-label=${`召唤物 ${i + 1} 的名字`} value=${name} maxlength="24" placeholder="例如：冰淇淋机" onInput=${(e) => onChange(list.map((x, k) => (k === i ? e.currentTarget.value : x)))} />
      <button type="button" class="ghost small" aria-label=${`去掉召唤物 ${i + 1}`} onClick=${() => onChange(list.filter((_, k) => k !== i))}>✕</button></span>`)}
    ${list.length < MAX_SUMMONS && html`<span><button type="button" class="small" onClick=${() => onChange([...list, ''])}>＋ 加一个召唤物</button></span>`}
    ${list.length > 0 && html`<span class="muted small">开始后自动放入这个盟约的第 1 档，在战斗开始时出现。外观、属性和技能在下一步设置。</span>`}
  </div>`;
}

/** 挑选干员：已选的分为商店和自选两行，可以换边；换边和加入其他一期的干员在开始后才对整个工程生效。 */
function Picker({ title, a, set, options, pools }) {
  const home = (c) => (options.shop.some((o) => o.charId === c) ? 'shop' : options.diy.some((o) => o.charId === c) ? 'diy' : null);
  const field = { shop: 'members', diy: 'diyMembers' };
  const has = (side, c) => a[field[side]].includes(c);
  const drop = (c) => {
    const { [c]: _gone, ...switches } = a.switches;
    set({ members: a.members.filter((x) => x !== c), diyMembers: a.diyMembers.filter((x) => x !== c), switches });
  };
  const toggle = (side, o, other) => {
    const c = o.charId;
    if (has('shop', c) || has('diy', c)) drop(c);
    else set({ [field[side]]: [...a[field[side]], c], ...(other ? { switches: { ...a.switches, [c]: joinSide(o) } } : {}) });
  };
  const move = (c, to) => {
    const { items, switches } = switchInPlan({ items: [{ members: a.members, diyMembers: a.diyMembers }], switches: a.switches }, c, to, home(c));
    set({ ...items[0], switches });
  };
  const addFaction = (f) => {
    const members = [...new Set([...a.members, ...f.shop.filter((c) => !has('diy', c))])];
    set({ members, diyMembers: [...new Set([...a.diyMembers, ...f.diy.filter((c) => !members.includes(c))])] });
  };
  const row = (side) => {
    const ids = a[field[side]];
    const to = side === 'shop' ? 'diy' : 'shop';
    return ids.length > 0 && html`<div class="field small"><span>${SIDE_LABEL[side]}干员（${ids.length}）</span><div class="chips plan-ops">${ids.map((c) => {
      const o = pools[side].find((x) => x.charId === c);
      const name = o?.name ?? c;
      const can = home(c) === to || (to === 'diy' ? o?.canDiy : o?.canShop);
      const from = options.others.find((x) => x.charId === c)?.from;
      return html`<span class="chip" key=${c}>${name}${from && html`<span class="muted small" title="点击“开始”后加入这一期"> ${from}</span>`}
        <button type="button" class="ghost tiny" disabled=${!can} title=${can ? `换成${SIDE_LABEL[to]}干员（开始后整个工程同步更换）` : `${SIDE_BLOCK[to]}。`} aria-label=${`把${name}换成${SIDE_LABEL[to]}干员`} onClick=${() => move(c, to)}>${to === 'diy' ? '↓ 自选' : '↑ 商店'}</button>
        <button type="button" class="ghost tiny" aria-label=${`去掉${name}`} onClick=${() => drop(c)}>✕</button></span>`;
    })}</div></div>`;
  };
  return html`<div class="field plan-picker"><span>${title}（${a.members.length + a.diyMembers.length}）</span>
    ${row('shop')}${row('diy')}
    <${OperatorSearch} options=${options} has=${(side, c) => has('shop', c) || has('diy', c)} onToggle=${toggle} onFaction=${addFaction} />
  </div>`;
}
