// 新建盟约：名字、人数档位、成员、每档的效果、图标。每次修改立即保存到工程。
import { h } from 'preact';
import { useState, useEffect, useMemo, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { FACTIONS } from './core/bonds.js';
import { BlockEditor } from './blocks.js';
import { isLoose } from './core/rules/ir.js';
import { ImageEditor } from './imageEditor.js';
import { ArtImage } from './art.js';
import { Issues, issuesOf, useFocus } from './common.js';
import { MemberList } from './members.js';
import { useBondOptions } from './options.js';

const html = htm.bind(h);

export const iconLabel = (icon) => icon.name ?? FACTIONS[icon.key.replace(/Ship$/, '')] ?? icon.key;

/** @typedef {(key: string, replace?: (key: string) => void) => void} OpenSummon replace：把打开面板的那块积木换成另一个召唤物 */

/**
 * @param {{ bondKey: string, focusSection: string | null, onChanged: (state: any) => void, onDeleted: (state: any) => void,
 *   createSummon: () => Promise<string>, openSummon: OpenSummon, refresh?: number }} props
 *   createSummon：新建一个召唤物并返回 key；openSummon：在当前页面上打开召唤物的编辑面板；refresh：变化时重新读取（召唤物改过）
 */
export function NewBondEditor({ bondKey, focusSection, onChanged, onDeleted, createSummon, openSummon, openOperator, refresh = 0 }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const options = useBondOptions();
  // 朋友的建议刚加入效果描述（text:<建议的 id>）：打开“从说明文字读”
  const askText = focusSection?.startsWith('text:') ? focusSection : null;
  useEffect(() => {
    api.bond(bondKey).then(setView).catch((e) => setError(e.message));
  }, [bondKey, refresh]);
  useFocus(!!view, askText ? 'effects' : focusSection);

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
  /** 加入或移出成员 */
  const setMembers = (ids, on) => {
    const next = (list, c) => (on ? [...new Set([...list, ...(c ?? [])])] : list.filter((x) => !(c ?? []).includes(x)));
    return save({ members: next(view.bond.members, ids.shop), diyMembers: next(view.bond.diyMembers, ids.diy) });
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
  const issues = (section) => issuesOf(view, section);
  const member = (charId) => ({ charId, edited: view.traits.includes(charId) });
  return html`
    <article class="record newbond">
      <header>
        <h2>${b.name || '（没有名字）'} <span class="chip">新盟约</span></h2>
        <div class="muted small"><span class="mono">bonds / ${view.recordId}</span>${saving && ' · 正在保存…'}</div>
      </header>
      ${error && html`<div class="error">${error}</div>`}
      <${BasicSection} b=${b} save=${save} options=${options} issues=${issues('basic')} />
      <${MemberList} section="members" bond=${`new:${b.key}`} bondName=${b.name || b.key} issues=${issues('members')}
        rows=${{ shop: b.members.map(member), diy: b.diyMembers.map(member) }}
        setMembers=${setMembers} reload=${async () => setView(await api.bond(bondKey))} onChanged=${onChanged} openOperator=${(c) => openOperator(c, view.recordId)} />
      <section data-section="effects">
        <h3>效果</h3>
        <p class="muted small">从左侧拖动“当…时”“如果…”“做什么”积木拼成效果，每条效果下方会显示对应的说明。
          战斗中的效果对盟约成员生效，官方技能和特性都会保留。资金、层数、装备等效果在备战阶段生效。
          官方不支持的组合由插件自带的脚本执行。编辑器的“启动游戏”已按此模式启动，房间中这类对局会标记为非正式。</p>
        <${Issues} list=${issues('effects')} />
        ${b.thresholds.length === 0 && html`<p class="muted">请先在上方添加人数档位。</p>`}
        <${RuleBlocks} attach="bond" rules=${b.rules ?? []} loose=${b.loose} setRules=${(rules, loose) => save({ rules, loose, effects: [] })} thresholds=${b.thresholds}
          thisBond=${b.name || '本盟约'} options=${options} summons=${view.summons} createSummon=${createSummon} openSummon=${openSummon}
          seed=${{ key: askText ?? b.key, normal: b.intent, open: !!askText || (!!b.intent.trim() && !(b.rules ?? []).length), onText: (intent) => intent !== b.intent && save({ intent }) }}
          aiPlan=${{ bondKey: b.key, onState: onChanged, onAccepted: async (next) => { onChanged(next); setView(await api.bond(bondKey)); } }} />
      </section>
      <${DescSection} b=${b} view=${view} save=${save} />
      <section class="danger-zone">
        <button class="ghost" onClick=${remove}>删除这个新盟约</button>
      </section>
    </article>`;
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

// ---- 效果：每一档达到时的效果 ----

/**
 * 盟约使用的积木编辑器（新盟约和官方盟约共用）：把选项整理为积木所需的形式。
 */
export function RuleBlocks({ attach, rules, loose, setRules, thresholds, thisBond, options, summons, createSummon, openSummon, diy, seed, aiPlan }) {
  const chess = useMemo(() => [
    ...(options?.shop ?? []).map((c) => ({ id: c.charId, name: `${c.name}（${c.tier}阶）` })),
    ...(options?.diy ?? []).map((c) => ({ id: c.charId, name: `${c.name}（自选）` })),
  ], [options]);
  // 尚未接上“当…时”的散积木与效果位于同一块画布，保存时分开（setRules(效果, 散积木)）
  const all = useMemo(() => [...(rules ?? []), ...(loose ?? [])], [rules, loose]);
  const save = (list) => setRules(list.filter((r) => !isLoose(r)), list.filter(isLoose));
  return html`<${BlockEditor} attach=${attach} rules=${all} setRules=${save} thresholds=${thresholds}
    names=${{ thisBond }} bonds=${options?.bonds ?? []} items=${options?.items ?? []} chess=${chess} pools=${options?.pools ?? []}
    summons=${summons} createSummon=${createSummon} openSummon=${openSummon} diy=${diy} seed=${seed} aiPlan=${aiPlan} />`;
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
