// 官方盟约在插件中的新效果：每档可以添加效果（与新盟约相同），按人数判断的高档位可以整档去掉，说明自动重写或自行编写。
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { RuleBlocks, Issues, useBondOptions } from './bonds.js';

const html = htm.bind(h);

/**
 * @param {{ bondId: string, focusKey?: string | null, onChanged: (state: any) => void, createSummon: () => Promise<string>, openSummon: (key: string) => void,
 *   fields?: any[], renderField?: (field: any) => any, recordRev?: any }} props
 *   focusKey：要跳转到的部分（addon、addon-desc）；该部分晚于记录读取，读取后再滚动
 *   fields / renderField：该官方记录的数值和绘制数值输入框的方法（与下方“数值”区共用，修改后两边同步）
 *   recordRev：记录修改后变化，用于重新读取说明
 */
export function BondAddonSection({ bondId, focusKey, onChanged, createSummon, openSummon, fields = [], renderField = null, recordRev = null }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(null);
  const [seed, setSeed] = useState(null);
  const options = useBondOptions();
  useEffect(() => {
    api.bondAddon(bondId).then(setView).catch((e) => setError(e.message));
  }, [bondId, recordRev]);
  useEffect(() => {
    if (!view || !focusKey?.startsWith('addon')) return;
    const el = document.querySelector(`[data-section="${CSS.escape(focusKey)}"]`);
    if (el) {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1600);
    }
  }, [!!view, focusKey]);

  const save = async (patch, reset = false) => {
    setSaving(true);
    setError(null);
    try {
      const out = await api.updateBondAddon(bondId, patch, reset);
      setView(out.view);
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (!view) return error ? html`<div class="error">${error}</div>` : null;
  const a = view.addon;
  const issues = (section) => [...view.problems.filter((p) => p.section === section).map((p) => ({ ...p, level: 'problem' })), ...view.warnings.filter((p) => p.section === section).map((p) => ({ ...p, level: 'warning' }))];
  const toggleDrop = (tier) => save({ dropTiers: a.dropTiers.includes(tier) ? a.dropTiers.filter((t) => t !== tier) : [...a.dropTiers, tier] });
  // 该档用到的数值：只取 bb 本身的那一份（buffs 中的副本会一起修改）
  const tierFields = (t) => t.keys.map((k) => fields.find((f) => f.bbKey === k && f.path[0] === 'bb')).filter(Boolean);
  const tierTop = (tier) => {
    const t = view.tiers[tier - 1];
    if (!t || !t.official.length) return null;
    const dropped = a.dropTiers.includes(tier);
    return html`<div class=${`official-tier${dropped ? ' dropped' : ''}`}>
      <span class="muted small">官方效果：</span>
      ${t.official.map((line) => html`<p class="small">${line}</p>`)}
      ${!dropped && renderField && tierFields(t).length > 0 &&
      html`<div class="field-table compact">
        <div class="field-row head muted small"><div>官方数值（可以直接改）</div><div class="official">官方值</div><div>当前值</div><div></div></div>
        ${tierFields(t).map((f) => renderField(f))}
      </div>`}
      ${t.droppable
        ? html`<span class="input-row">
            <label class="choice inline"><input type="radio" checked=${!dropped} onChange=${() => dropped && toggleDrop(tier)} />保留</label>
            <label class="choice inline"><input type="radio" checked=${dropped} onChange=${() => !dropped && toggleDrop(tier)} />去掉（换成下面的新效果）</label>
          </span>`
        : tier > 1 && html`<span class="muted small">这一档的官方效果不能整档去掉，新效果会与它同时生效。</span>`}
    </div>`;
  };
  const used = (a.rules ?? a.effects).length > 0 || a.dropTiers.length > 0 || !a.autoDesc;
  const desc = draft ?? (a.desc || view.generatedDesc);
  return html`<section data-section="addon" class="addon">
    <h3>在插件里改这个盟约的效果 ${used && html`<span class="chip">已修改</span>`}</h3>
    <p class="muted small">
      给“${view.bond.name}”的每一档添加新效果，或者整档替换官方的高档位效果，例如把 6 人档换成召唤物。
      召唤物和弹药效果需要通过原版的“脚本（沙箱）”插件实现。编辑器的“启动游戏”已按此模式启动，房间中这类对局会标记为非正式。
      ${saving ? ' 正在保存…' : ''}
    </p>
    ${error && html`<div class="error">${error}</div>`}
    <${Issues} list=${issues('effects')} />
    <div class="official-tiers">
      ${view.bond.thresholds.map((n, i) => html`<div class="tier"><h4>${n} 人时</h4>${tierTop(i + 1, n)}</div>`)}
    </div>
    <h4>新效果</h4>
    <p class="muted small">如需用自己的话描述效果并交给 AI 翻译，点击积木上方的“从说明文字读 · 让 AI 翻译”，每档写一行，例如“${view.bond.thresholds.at(-1) ?? 6}人：战斗开始时在场上放一台冰淇淋机”。然后点击“复制任务包”粘贴给任意聊天 AI，或者点击“直接让 AI 翻译”。</p>
    ${view.planText &&
    html`<div class="plan-note small">
      <span class="muted">新建向导中写的效果：</span>
      <pre>${view.planText}</pre>
      <button class="small" onClick=${() => setSeed({ key: Date.now(), normal: view.planText })}>读入规划时写的效果</button>
    </div>`}
    <${RuleBlocks} attach="addon" rules=${a.rules ?? []} loose=${a.loose} setRules=${(rules, loose) => save({ rules, loose, effects: [] })} thresholds=${view.bond.thresholds}
      thisBond=${view.bond.name} options=${options} summons=${view.summons} createSummon=${createSummon} openSummon=${openSummon} seed=${seed} />
    <div data-section="addon-desc">
      <h4>盟约说明（玩家在游戏中看到的文字）</h4>
      <${Issues} list=${issues('desc')} />
      <span class="input-row">
        <label class="choice inline"><input type="radio" checked=${a.autoDesc} onChange=${() => { setDraft(null); save({ autoDesc: true }); }} />官方原文 + 新效果（自动）</label>
        <label class="choice inline"><input type="radio" checked=${!a.autoDesc} onChange=${() => { const t = a.desc || view.generatedDesc; setDraft(t); save({ autoDesc: false, desc: t }); }} />自己写</label>
      </span>
      ${a.autoDesc
        ? html`<pre class="desc-preview">${view.generatedDesc || view.officialDesc}</pre>`
        : html`<textarea rows="5" value=${desc} onInput=${(e) => setDraft(e.currentTarget.value)} onChange=${(e) => save({ desc: e.currentTarget.value })}></textarea>
            <p class="muted small">自己写的说明不会随效果自动更新。官方原文中的层数占位符（例如“+{0:0%}”）需要改写成具体数值。</p>`}
    </div>
    ${used && html`<button class="ghost small" onClick=${() => confirm(`把“${view.bond.name}”恢复成官方效果？添加的新效果将被删除。`) && save({}, true)}>恢复成官方效果</button>`}
  </section>`;
}
