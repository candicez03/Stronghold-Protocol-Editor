// 官方策略在插件中的新效果：官方效果保持不变（数值在下方“数值”中修改），再用积木添加效果；只在玩家选择该策略时生效。
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { RuleBlocks } from './bonds.js';
import { Issues, issuesOf, useFocus } from './common.js';
import { useBondOptions } from './options.js';

const html = htm.bind(h);

/**
 * @param {{ bandId: string, focusKey?: string | null, onChanged: (state: any) => void, createSummon: () => Promise<string>, openSummon: import('./bonds.js').OpenSummon, recordRev?: any, refresh?: number }} props
 *   recordRev：记录的描述文字修改后变化；refresh：召唤物改过后变化。两者都用于重新读取
 */
export function BandAddonSection({ bandId, focusKey, onChanged, createSummon, openSummon, recordRev = null, refresh = 0 }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const options = useBondOptions();
  useEffect(() => {
    api.bandAddon(bandId).then(setView).catch((e) => setError(e.message));
  }, [bandId, recordRev, refresh]);
  useFocus(!!view, focusKey);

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
  return html`<section data-section="band-rules" class="addon">
    <h3>在插件里给这个策略加效果 ${view.saved && html`<span class="chip">已修改</span>`}</h3>
    <p class="muted small">
      官方效果保持不变，数值在下面的“数值”中修改。这里拼的积木是额外的效果，只在玩家选择“${view.band.name}”时生效，由插件自带的脚本执行。
      ${saving ? ' 正在保存…' : ''}
    </p>
    ${error && html`<div class="error">${error}</div>`}
    <${Issues} list=${issuesOf(view)} />
    <${RuleBlocks} attach="band" rules=${view.addon.rules} loose=${view.addon.loose} setRules=${(rules, loose) => save({ rules, loose })} thresholds=${[]}
      thisBond="本盟约" options=${options} summons=${view.summons} createSummon=${createSummon} openSummon=${openSummon} />
    <h4>游戏中显示的说明</h4>
    <pre class="desc-preview">${view.preview || '（没有说明）'}</pre>
    <p class="muted small">新效果的说明接在官方说明之后，随积木自动更新。</p>
    ${view.saved && html`<div class="actions"><button class="ghost small" onClick=${() => confirm(`去掉【${view.band.name}】的所有新效果？`) && save({}, true)}>去掉所有新效果</button></div>`}
  </section>`;
}
