// 官方策略在插件中的新效果：官方效果保持不变（数值在下方“数值”中修改），再用积木添加效果；只在玩家选择该策略时生效。
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { RuleBlocks, Issues, useBondOptions } from './bonds.js';

const html = htm.bind(h);

/**
 * @param {{ bandId: string, focusKey?: string | null, onChanged: (state: any) => void, recordRev?: any }} props
 *   recordRev：记录的描述文字修改后变化，用于重新读取说明
 */
export function BandAddonSection({ bandId, focusKey, onChanged, recordRev = null }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const options = useBondOptions();
  useEffect(() => {
    api.bandAddon(bandId).then(setView).catch((e) => setError(e.message));
  }, [bandId, recordRev]);
  useEffect(() => {
    if (!view || focusKey !== 'band-rules') return;
    const el = document.querySelector('[data-section="band-rules"]');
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
      const out = await api.updateBandAddon(bandId, patch, reset);
      setView(out.view);
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (!view) return error ? html`<div class="error">${error}</div>` : null;
  const issues = [...view.problems.map((p) => ({ ...p, level: 'problem' })), ...view.warnings.map((p) => ({ ...p, level: 'warning' }))];
  return html`<section data-section="band-rules" class="addon">
    <h3>在插件里给这个策略加效果 ${view.saved && html`<span class="chip">已修改</span>`}</h3>
    <p class="muted small">
      官方效果保持不变，数值在下面的“数值”中修改。这里拼的积木是额外的效果，只在玩家选择“${view.band.name}”时生效，由插件自带的脚本执行。
      ${saving ? ' 正在保存…' : ''}
    </p>
    ${error && html`<div class="error">${error}</div>`}
    <${Issues} list=${issues} />
    <${RuleBlocks} attach="band" rules=${view.addon.rules} loose=${view.addon.loose} setRules=${(rules, loose) => save({ rules, loose })} thresholds=${[]}
      thisBond="本盟约" options=${options} summons=${[]} />
    <h4>游戏中显示的说明</h4>
    <pre class="desc-preview">${view.preview || '（没有说明）'}</pre>
    <p class="muted small">新效果的说明接在官方说明之后，随积木自动更新。</p>
    ${view.saved && html`<div class="actions"><button class="ghost small" onClick=${() => confirm(`去掉【${view.band.name}】的所有新效果？`) && save({}, true)}>去掉所有新效果</button></div>`}
  </section>`;
}
