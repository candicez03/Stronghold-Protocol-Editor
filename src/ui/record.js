// 一条官方记录（盟约、策略、敌人、装备、召唤物）：摘要、描述和数值。盟约和策略另有成员和效果部分。
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { useFocus } from './common.js';
import { BondAddonSection } from './bondAddon.js';
import { BandAddonSection } from './bandAddon.js';
import { FieldTable, groupFields } from './fields.js';
import { JoinSection } from './traits.js';

const html = htm.bind(h);

export function RecordView({ target, focusKey, onChanged, openOperator, createSummon, openSummon, refresh }) {
  const [record, setRecord] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.record(target.kind, target.id).then(setRecord).catch((e) => setError(e.message));
  }, [target.kind, target.id]);
  useFocus(!!record, focusKey);

  const apply = async (change) => {
    const out = await api.change({ file: record.file, id: record.id, ...change });
    setRecord(out.record);
    onChanged(out.state);
  };

  if (error) return html`<div class="error">${error}</div>`;
  if (!record) return html`<div class="muted pad">正在读取…</div>`;
  const isBond = record.kind === 'bond';
  // 盟约的数值和说明在“效果”和“盟约说明”中，与各档放在一起，这里不重复
  const groups = isBond ? [] : groupFields(record.fields);
  return html`
    <article class=${`record${isBond || record.kind === 'band' ? ' newbond' : ''}`}>
      <header>
        <h2>${record.name}</h2>
        <div class="muted">${record.sub}</div>
        <div class="muted small mono">${record.file} / ${record.id}</div>
      </header>
      ${isBond && html`<${JoinSection} bondId=${record.id} onChanged=${onChanged} openOperator=${openOperator} />`}
      ${isBond && html`<${BondAddonSection} bondId=${record.id} focusKey=${focusKey} onChanged=${onChanged} createSummon=${createSummon} openSummon=${openSummon} refresh=${refresh}
        fields=${record.fields} applyField=${apply} recordRev=${record.fields.map((f) => f.value).join(',') + record.texts.length} />`}
      ${record.kind === 'band' && html`<${BandAddonSection} bandId=${record.id} focusKey=${focusKey} onChanged=${onChanged} createSummon=${createSummon} openSummon=${openSummon} refresh=${refresh} recordRev=${record.texts.length} />`}
      ${!isBond && record.descriptions.map((d) => html`<section class="desc"><h3>${d.title}</h3><p>${d.text}</p></section>`)}
      ${record.texts.length > 0 &&
      html`<section class="texts">
        <h3>描述文字的修改</h3>
        <ul>
          ${record.texts.map(
            (t) => html`<li>
              “${t.from}”→“${t.to}”
              <button class="ghost small" onClick=${() => apply({ removeKey: t.key })}>恢复</button>
            </li>`,
          )}
        </ul>
      </section>`}
      ${!isBond && groups.length === 0 && html`<p class="muted">这一项没有可以修改的数值。</p>`}
      ${groups.map(
        (g) => html`<section class="fields">
          <h3>${g.title}</h3>
          <${FieldTable} fields=${g.fields} apply=${apply} />
        </section>`,
      )}
    </article>`;
}
