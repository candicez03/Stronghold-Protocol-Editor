// 官方数值的表格：官方值、当前值、恢复、同步描述。各类记录、盟约的各档和干员的官方特质共用。
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

/**
 * @param {{ fields: any[], apply: (change: any) => Promise<void>, title?: string, compact?: boolean }} p
 */
export function FieldTable({ fields, apply, title = '数值', compact = false }) {
  return html`<div class=${`field-table${compact ? ' compact' : ''}`}>
    <div class="field-row head muted small"><div>${title}</div><div class="official">官方值</div><div>当前值</div><div></div></div>
    ${fields.map((f) => html`<${FieldRow} key=${f.key} field=${f} apply=${apply} />`)}
  </div>`;
}

/** 按所在位置分组：[{ title, fields }]。 */
export function groupFields(fields) {
  const groups = new Map();
  for (const f of fields) {
    const title = f.where || (f.family === 'stats' ? '属性' : f.family === 'top' ? '基本' : '效果数值');
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(f);
  }
  return [...groups].map(([title, list]) => ({ title, fields: list }));
}

function FieldRow({ field, apply }) {
  const [text, setText] = useState(String(field.value));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(null); // { from, to }
  const input = useRef(null);
  // 数值在别处修改（恢复、接受提案）后才同步到输入框。effect 在画面刷新后才执行：
  // 不能在刚出现时也同步一次，否则会覆盖此刻已输入的内容。
  const shown = useRef(field.value);
  useEffect(() => {
    if (Object.is(shown.current, field.value)) return;
    shown.current = field.value;
    setText(String(field.value));
  }, [field.value]);

  const commit = async () => {
    const trimmed = (input.current?.value ?? text).trim();
    if (trimmed === String(field.value)) return setError(null);
    const value = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(value)) return setError('请输入数字');
    if (field.range && (value > field.range.max || value < field.range.min)) {
      return setError(`超出允许范围 ${field.range.min} ~ ${field.range.max}（原版最大 ${field.range.officialMax}）`);
    }
    if (field.range?.positiveMin && value > 0 && value < field.range.positiveMin) {
      return setError(`不能小于 ${field.range.positiveMin}`);
    }
    setBusy(true);
    try {
      await apply({ path: field.path, value });
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    setBusy(true);
    try {
      await apply({ path: field.path, value: field.official });
    } finally {
      setBusy(false);
    }
  };

  return html`
    <div class=${`field-row ${field.changed ? 'changed' : ''}`} data-field=${field.key}>
      <div class="label">
        <div>${field.label}</div>
        <div class="muted small mono" title=${field.path.join('.')}>${field.bbKey}${field.mirrors > 0 ? html` · <span title="这个数值在记录中还有副本，会同时修改">共 ${field.mirrors + 1} 处</span>` : ''}</div>
      </div>
      <div class="official muted" title="官方值">${field.official}</div>
      <div class="value">
        <input
          ref=${input}
          class=${error ? 'invalid' : ''}
          value=${text}
          disabled=${busy}
          inputmode="decimal"
          onInput=${(e) => setText(e.currentTarget.value)}
          onBlur=${commit}
          onKeyDown=${(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') { setText(String(field.value)); setError(null); }
          }}
        />
        <span class="muted small">${field.friendly !== String(field.value) ? field.friendly.replace(String(field.value), '') : ''}</span>
      </div>
      <div class="ops">${field.changed && html`<button class="ghost small" onClick=${reset} title="恢复官方值">恢复</button>`}</div>
      ${error && html`<div class="row-note error small">${error}</div>`}
      ${field.mentions.length > 0 &&
      html`<div class="row-note warn small">
        描述中仍写着“${field.mentions.join('”“')}”，修改数值不会自动更新描述。
        ${!syncing && html`<button class="small" onClick=${() => setSyncing({ from: field.mentions[0], to: suggestText(field.mentions[0], field.official, field.value) })}>同步描述</button>`}
        ${syncing &&
        html`<span class="sync">
          “${syncing.from}”改成
          <input class="short" value=${syncing.to} onInput=${(e) => setSyncing({ ...syncing, to: e.currentTarget.value })} />
          <button class="small primary" onClick=${async () => { await apply({ replace: syncing }); setSyncing(null); }}>替换</button>
          <button class="small ghost" onClick=${() => setSyncing(null)}>取消</button>
        </span>`}
      </div>`}
    </div>`;
}

/** 描述中旧数值的写法 → 新数值的相同写法（20% → 25%，+20% → +25%，40 → 50）。 */
function suggestText(form, _official, value) {
  if (form.endsWith('%')) return `${form.startsWith('+') ? '+' : ''}${Number((value * 100).toPrecision(10))}%`;
  return String(value);
}
