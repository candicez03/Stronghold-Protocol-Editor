// 干员特质（获得时、休整期结束时……）和“加入官方盟约”。每次修改立即保存到工程。
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { RuleBlocks } from './bonds.js';
import { Issues, issuesOf, useFocus } from './common.js';
import { FieldTable } from './fields.js';
import { MemberList, switchedNote } from './members.js';
import { useBondOptions, resetBondOptions, refreshBondOptions } from './options.js';

const html = htm.bind(h);

// ---- 一名干员的特质 ----

/**
 * @param {{ charId: string, fromBond: string | null, onChanged: (state: any) => void, openBond: (id: string) => void,
 *   createSummon: () => Promise<string>, openSummon: import('./bonds.js').OpenSummon, refresh?: number }} props
 *   fromBond：进入时所在的盟约（新效果默认选择该盟约）；focusKey：要跳转到的官方特质（garrison:<id>）
 */
export function OperatorEditor({ charId, fromBond, focusKey = null, onChanged, openBond, createSummon, openSummon, refresh = 0 }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const options = useBondOptions();
  const [seed, setSeed] = useState(null);
  const adopt = useRef(false);
  useEffect(() => {
    api.operator(charId).then(setView).catch((e) => setError(e.message));
  }, [charId, refresh]);
  useEffect(() => setSeed(null), [charId]);

  const save = async (patch) => {
    setSaving(true);
    setError(null);
    try {
      const out = await api.updateOperator(charId, patch);
      setView(out.view);
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const setTier = async (tier) => {
    setSaving(true);
    setError(null);
    try {
      const out = await api.updateRoster({ tier: { [charId]: tier === view.shop.officialTier ? null : tier } });
      resetBondOptions();
      onChanged(out.state);
      setView(await api.operator(charId));
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  /** 官方特质的数值或文字有变化：重新读取特质的说明 */
  const numbersChanged = async (next) => {
    onChanged(next);
    setView(await api.operator(charId));
  };
  // 照着官方特质改：普通、精锐两段说明交给积木编辑器的“从说明文字读”，放上画布时同时去掉官方特质（否则会重复计算）
  const copyOfficial = () => {
    // 由另一行触发的部分已写在那一行里，不单独读
    const lines = (which) => {
      const f = view.official.find((x) => x.which === which);
      return f ? f.lines.filter((_, i) => !f.parts?.includes(i)).join('\n') : '';
    };
    setSeed({
      key: Date.now(), normal: lines('normal'), elite: lines('elite'),
      adopt: '放上画布时会改为“去掉官方特质，只用下面的效果”，避免重复计算。',
      onAdopt: () => { adopt.current = true; setSeed(null); },
    });
    setTimeout(() => document.querySelector('[data-section="effects"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  const saveRules = (rules, loose) => {
    const patch = { rules, loose, effects: [] };
    if (adopt.current) {
      adopt.current = false;
      patch.keepOfficial = false;
    }
    return save(patch);
  };
  // 加入 / 退出一个盟约
  const setBond = async (bond, member) => {
    setSaving(true);
    setError(null);
    try {
      const out = await api.operatorBond(charId, bond, member);
      setView(out.view);
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const [notice, setNotice] = useState(null);
  // 换成商店干员 / 自选干员（整个工程中同步更换，盟约名单一并更新）
  const switchSide = async (to) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const out = await api.switchRoster(charId, to);
      await refreshBondOptions();
      setView(await api.operator(charId));
      onChanged(out.state);
      setNotice(switchedNote(out, to));
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const reset = async () => {
    if (!confirm(`去掉“${view.name}”的所有特质修改，恢复官方？`)) return;
    const out = await api.removeOperator(charId);
    setView(out.view);
    onChanged(out.state);
  };

  if (error && !view) return html`<div class="error">${error}</div>`;
  if (!view) return html`<div class="muted pad">正在读取…</div>`;
  const t = view.trait;
  return html`
    <article class="record newbond operator">
      <header>
        <h2>${view.name} <span class="chip">${view.diy ? '自选干员' : `商店 · ${view.tier}阶`}</span></h2>
        <div class="muted small"><span class="mono">${charId}</span>${saving && ' · 正在保存…'}</div>
      </header>
      ${error && html`<div class="error">${error}</div>`}
      <${ShopSection} view=${view} saving=${saving} setTier=${setTier} />
      <${BondsSection} view=${view} options=${options} saving=${saving} openBond=${openBond} setBond=${setBond} switchSide=${switchSide} notice=${notice} />
      <section data-section="official">
        <h3>官方特质</h3>
        ${view.diy
          ? html`<p class="muted small">自选干员没有独立的官方特质（自选位的棋子是共用的），只能添加下面的“自定义效果”。</p>`
          : html`
              ${view.official.map((f) => html`<div class="member-group">
                <div class="muted small">${f.which === 'elite' ? '精锐' : '普通'}</div>
                ${f.lines.length
                  ? f.lines.map((l, i) => (f.parts?.includes(i)
                    ? html`<div class="muted" title="这一行由上面的特质触发，效果已写在那一行里，读成积木时不单独读">↳ ${l}</div>`
                    : html`<div>${l}</div>`))
                  : html`<div class="muted small">无</div>`}
                ${t.keepOfficial && html`<${TraitNumbers} ids=${f.ids} focusKey=${focusKey} onChanged=${numbersChanged} />`}
              </div>`)}
              ${view.official.some((f) => f.lines.length) && html`<div class="actions">
                <button class="small" onClick=${copyOfficial}>照着官方特质改</button>
                <span class="muted small">把官方特质读成积木放入下面的“特质效果”，修改后替代官方特质。</span>
              </div>`}
              <span class="input-row">
                <label class="choice inline"><input type="radio" name="keep" checked=${t.keepOfficial} onChange=${() => save({ keepOfficial: true })} />保留官方特质，再加上下面的效果</label>
                <label class="choice inline"><input type="radio" name="keep" checked=${!t.keepOfficial} onChange=${() => save({ keepOfficial: false })} />去掉官方特质，只用下面的效果</label>
              </span>`}
      </section>
      <section data-section="effects">
        <h3>特质效果</h3>
        <p class="muted small">
          从左侧拖动“当…时”“如果…”“做什么”积木拼成效果。
          ${view.diy
            ? '自选干员无法使用官方特质，效果由原版的特质 DSL 或插件自带的脚本执行。'
            : '与官方特质同类的效果（例如“获得时获得资金”“休整期结束时使指定盟约层数增加”）导出时沿用官方特质，在游戏中的显示和效果与官方一致。其余效果由原版的特质 DSL 或插件自带的脚本执行。'}
          数值旁的“⋯”可以填写精锐时的数值，官方通常为普通的两倍。
        </p>
        <${Issues} list=${issuesOf(view, 'effects')} />
        <${RuleBlocks} attach="trait" rules=${t.rules ?? []} loose=${t.loose} setRules=${saveRules} thresholds=${[]}
          thisBond="本盟约" options=${options} summons=${view.summons} createSummon=${createSummon} openSummon=${openSummon} diy=${view.diy} seed=${seed} />
      </section>
      <section data-section="preview">
        <h3>游戏里显示的特质</h3>
        ${view.preview.map((f) => html`<div class="member-group">
          <div class="muted small">${f.which === 'elite' ? '精锐' : '普通'}</div>
          <pre class="desc-preview">${[...(view.diy || !t.keepOfficial ? [] : view.official.find((o) => o.which === f.which)?.lines ?? []), ...f.lines.map((l) => l.desc)].join('\n') || '（没有特质）'}</pre>
        </div>`)}
        <p class="muted small">描述按官方写法自动生成。原版根据描述中的“已激活”“无需激活”判断是否需要盟约已激活，因此不能手动改写。</p>
      </section>
      ${view.saved && html`<section class="danger-zone"><button class="ghost" onClick=${reset}>去掉这名干员的所有特质修改</button></section>`}
    </article>`;
}

/** 官方特质的数值：这名干员普通或精锐棋子带的每条特质。跳转到其中一条时默认展开。 */
function TraitNumbers({ ids, focusKey, onChanged }) {
  const [records, setRecords] = useState([]);
  useEffect(() => {
    let live = true;
    Promise.all(ids.map((id) => api.record('garrison', id))).then((list) => live && setRecords(list), () => {});
    return () => {
      live = false;
    };
  }, [ids.join()]);
  const list = records.filter((r) => r.fields.length > 0);
  useFocus(list.length > 0, list.some((r) => focusKey === `garrison:${r.id}`) ? focusKey : null);
  if (!list.length) return null;
  const apply = (r) => async (change) => {
    const out = await api.change({ file: r.file, id: r.id, ...change });
    setRecords((all) => all.map((x) => (x.id === r.id ? out.record : x)));
    onChanged(out.state);
  };
  const open = list.some((r) => focusKey === `garrison:${r.id}` || r.fields.some((f) => f.changed));
  return html`<details open=${open}>
    <summary class="small">修改官方数值</summary>
    ${list.map((r) => html`<div key=${r.id} data-section=${`garrison:${r.id}`}>
      <${FieldTable} fields=${r.fields} apply=${apply(r)} title=${r.name.includes('、') ? `${r.name}（同时修改）` : '数值'} compact />
    </div>`)}
  </details>`;
}

/** 所属盟约：官方盟约、插件中加入的盟约、新盟约。每个都可以退出，也可以加入其他盟约，还可以换成商店 / 自选干员。 */
function BondsSection({ view, options, saving, openBond, setBond, switchSide, notice }) {
  const [pick, setPick] = useState('');
  const keyOf = (b) => (b.how === 'new' ? `new:${b.key}` : b.id);
  const current = view.bonds.filter((b) => b.how !== 'left');
  const left = view.bonds.filter((b) => b.how === 'left');
  const mine = new Set(view.bonds.map((b) => b.id));
  const choices = (options?.bonds ?? []).filter((b) => !mine.has(b.id));
  const join = () => {
    const b = choices.find((x) => x.id === pick);
    if (!b) return;
    setBond(b.isNew ? `new:${b.key}` : b.id, true);
    setPick('');
  };
  const how = { official: '', joined: '插件加入', new: '新盟约' };
  return html`<section data-section="bonds">
    <h3>所属盟约</h3>
    ${notice && html`<p class="small member-notice" role="status">${notice}</p>`}
    <div class="chips">
      ${current.map((b) => html`<span class="chip member">
        <button class="link" onClick=${() => openBond(b.how === 'new' ? `new:${b.key}` : b.id)}>${b.name}</button>
        ${how[b.how] && html`<span class="muted small">${how[b.how]}</span>`}
        <button class="ghost tiny" disabled=${saving} title=${b.how === 'official' ? '退出这个盟约（在插件中去掉这名干员的这个盟约）' : '退出这个盟约'}
          aria-label=${`退出${b.name}`} onClick=${() => setBond(keyOf(b), false)}>✕</button>
      </span>`)}
      ${current.length === 0 && html`<span class="muted small">无</span>`}
    </div>
    ${left.length > 0 && html`<div class="member-group">
      <div class="muted small">已退出的官方盟约</div>
      <div class="chips">${left.map((b) => html`<span class="chip member left">${b.name}
        <button class="ghost tiny" disabled=${saving} aria-label=${`回到${b.name}`} onClick=${() => setBond(b.id, true)}>放回</button></span>`)}</div>
    </div>`}
    <div class="input-row">
      <select aria-label="加入盟约" value=${pick} onChange=${(e) => setPick(e.currentTarget.value)} disabled=${saving || !options}>
        <option value="">加入盟约…</option>
        ${choices.map((b) => html`<option value=${b.id}>${b.name}${b.isNew ? '（新盟约）' : ''}</option>`)}
      </select>
      <button class="small" disabled=${!pick || saving} onClick=${join}>加入</button>
      ${view.switchTo === null
        ? html`<button class="small" disabled=${saving} onClick=${() => switchSide(view.diy ? 'shop' : 'diy')}>${view.diy ? '换成商店干员' : '换成自选干员'}</button>`
        : html`<span class="muted small" title=${view.switchTo}>${view.diy ? '不能换成商店干员' : '不能换成自选干员'}</span>`}
    </div>
    <p class="muted small">加入官方盟约：${view.diy ? '自选干员计入这个盟约的人数' : '普通和精锐棋子都带有这个盟约'}。退出官方盟约：在插件中去掉这名干员的这个盟约，并从盟约的成员名单中移除。
      换成商店或自选干员时，整个工程同步更换。一名干员不能同时出现在商店和自选中。</p>
  </section>`;
}

/** 商店：该干员的阶级（商店按阶级刷出干员，售价随阶级变化）。 */
function ShopSection({ view, saving, setTier }) {
  const s = view.shop;
  const issues = issuesOf(s);
  if (!s.inShop) {
    return html`<section data-section="shop">
      <h3>商店</h3>
      <${Issues} list=${issues} />
      <p class="muted small">${view.diy ? '自选干员' : '这名干员'}不在这一期的商店中。如需在商店出售，请在“干员 → 商店和自选…”中把它加入商店。</p>
    </section>`;
  }
  const current = s.tier ?? s.officialTier;
  return html`<section data-section="shop">
    <h3>商店</h3>
    <span class="input-row">
      <label for="shop-tier">商店阶级</label>
      <select id="shop-tier" value=${current} disabled=${saving} onChange=${(ev) => setTier(Number(ev.currentTarget.value))}>
        ${s.tiers.map((t) => html`<option value=${t}>${t} 阶${t === s.officialTier ? '（官方）' : ''}</option>`)}
      </select>
      ${s.tier != null && html`<button class="ghost small" disabled=${saving} onClick=${() => setTier(s.officialTier)}>恢复官方（${s.officialTier} 阶）</button>`}
    </span>
    <${Issues} list=${issues} />
    <p class="muted small">
      商店按调度中心等级刷出各阶干员，阶级决定干员在哪一档出现以及卡池中的数量。修改阶级会同时修改普通和精锐棋子，售价和出售价改为这一期同阶干员的价格。
      官方干员的练度和属性不变。从其他期加入的干员按新阶级的练度制作。
    </p>
  </section>`;
}

// ---- 官方盟约：成员和插件中加入的干员 ----

/**
 * @param {{ bondId: string, onChanged: (state: any) => void, openOperator: (charId: string) => void }} props
 */
export function JoinSection({ bondId, onChanged, openOperator }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const reload = () => api.join(bondId).then(setView);
  useEffect(() => {
    reload().catch((e) => setError(e.message));
  }, [bondId]);
  if (!view) return html`<section data-section="join">${error ? html`<div class="error">${error}</div>` : html`<h3>成员</h3><p class="muted">正在读取…</p>`}</section>`;

  const { join, official, bond, reach } = view;
  const lists = { members: join.members, diyMembers: join.diyMembers, leave: join.leave ?? [], diyLeave: join.diyLeave ?? [] };
  /** 商店和自选两行各自的资料：官方成员、插件中加入的、官方成员中移出的 */
  const sides = {
    shop: { official: official.members, added: 'members', left: 'leave' },
    diy: { official: official.diyMembers, added: 'diyMembers', left: 'diyLeave' },
  };
  const isOfficial = (side, c) => sides[side].official.some((o) => o.charId === c);
  /** 加入或移出：官方成员记在“移出”名单中，其余记在“加入”名单中 */
  const setMembers = async (ids, on) => {
    const next = { ...lists };
    for (const side of ['shop', 'diy']) {
      for (const c of ids[side] ?? []) {
        const { added, left } = sides[side];
        const [field, include] = isOfficial(side, c) ? [left, !on] : [added, on];
        next[field] = include ? [...new Set([...next[field], c])] : next[field].filter((x) => x !== c);
      }
    }
    setError(null);
    try {
      const out = await api.updateJoin(bondId, next);
      setView(out.view);
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    }
  };
  const edited = (charId) => view.traits.includes(charId);
  const row = (side) => [
    ...sides[side].official.filter((o) => !lists[sides[side].left].includes(o.charId)).map((o) => ({ charId: o.charId, name: o.name, official: true, edited: edited(o.charId) })),
    ...lists[sides[side].added].filter((c) => !isOfficial(side, c)).map((charId) => ({ charId, official: false, edited: edited(charId) })),
  ];
  const left = ['shop', 'diy'].flatMap((side) => sides[side].official.filter((o) => lists[sides[side].left].includes(o.charId)).map((o) => ({ side, charId: o.charId, name: o.name })));
  const top = Math.max(0, ...bond.thresholds);
  return html`
    ${error && html`<div class="error">${error}</div>`}
    <${MemberList} section="join" bond=${bondId} bondName=${bond.name} rows=${{ shop: row('shop'), diy: row('diy') }} left=${left} issues=${issuesOf(view)}
      setMembers=${setMembers} reload=${reload} onChanged=${onChanged} openOperator=${openOperator}>
      ${top > 0 &&
      html`<p class=${`small ${reach < top ? '' : 'muted'}`}>一名玩家最多能凑齐 ${reach} 名不同成员（档位 ${bond.thresholds.join(' / ')} 人${reach < top ? `，${top} 人档在正常对局中无法凑齐` : ''}）。</p>`}
    </${MemberList}>`;
}
