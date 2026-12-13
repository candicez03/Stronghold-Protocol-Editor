// 干员特质（获得时、休整期结束时……）和“加入官方盟约”。每次修改立即保存到工程。
import { h } from 'preact';
import { useState, useEffect, useMemo, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { useBondOptions, resetBondOptions, refreshBondOptions, RuleBlocks } from './bonds.js';
import { usePointerDrag } from './dnd.js';
import { FACTIONS } from './core/bonds.js';

const html = htm.bind(h);

function Issues({ list }) {
  if (!list.length) return null;
  return html`<ul class="inline-issues">
    ${list.map((p) => html`<li class=${p.level}><span class="tag">${p.level === 'warning' ? '提示' : '问题'}</span> ${p.message}</li>`)}
  </ul>`;
}
const issuesOf = (view, section) => [
  ...view.problems.filter((p) => p.section === section).map((p) => ({ ...p, level: 'problem' })),
  ...view.warnings.filter((p) => p.section === section).map((p) => ({ ...p, level: 'warning' })),
];


// ---- 一名干员的特质 ----

/**
 * @param {{ charId: string, fromBond: string | null, onChanged: (state: any) => void, openBond: (id: string) => void }} props
 *   fromBond：进入时所在的盟约（新效果默认选择该盟约）
 */
export function OperatorEditor({ charId, fromBond, onChanged, openBond }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const options = useBondOptions();
  const [seed, setSeed] = useState(null);
  const adopt = useRef(false);
  useEffect(() => {
    api.operator(charId).then(setView).catch((e) => setError(e.message));
    setSeed(null);
  }, [charId]);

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
      setNotice(`已换成${to === 'diy' ? '自选' : '商店'}干员${out.moved.length ? `，${out.moved.join('、')}中也已同步更换` : ''}。`);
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
        <div class="muted small">${saving ? '正在保存…' : '修改会自动保存到工程中，导出后在游戏中生效。'}</div>
        <div class="muted small mono">${charId}</div>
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
          thisBond="本盟约" options=${options} summons=${view.summons ?? []} diy=${view.diy} seed=${seed} />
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
  const issues = [...s.problems.map((p) => ({ ...p, level: 'problem' })), ...s.warnings.map((p) => ({ ...p, level: 'warning' }))];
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
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const options = useBondOptions();
  useEffect(() => {
    api.join(bondId).then(setView).catch((e) => setError(e.message));
  }, [bondId]);
  const byId = useMemo(() => {
    const m = new Map();
    for (const o of options?.shop ?? []) m.set(o.charId, o);
    for (const o of options?.diy ?? []) m.set(o.charId, o);
    return m;
  }, [options]);
  // 拖到另一行：该干员在整个工程中换成商店或自选干员
  const switchSide = async (charId, to) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await api.switchRoster(charId, to);
      await refreshBondOptions();
      setView(await api.join(bondId));
      onChanged(out.state);
      setNotice(`“${out.name}”换成了${to === 'diy' ? '自选' : '商店'}干员${out.moved.length ? `，${out.moved.join('、')}中也已同步更换` : ''}。`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const dnd = usePointerDrag((d, zone) => {
    if (zone !== d.side && !view?.switchTo?.[d.c]) switchSide(d.c, zone);
  });
  if (error && !view) return html`<section data-section="join"><div class="error">${error}</div></section>`;
  if (!view) return html`<section data-section="join"><h3>成员</h3><p class="muted">正在读取…</p></section>`;
  const j = view.join;
  const lists = { members: j.members, diyMembers: j.diyMembers, leave: j.leave ?? [], diyLeave: j.diyLeave ?? [] };
  // 保存时不把整块变灰：勾选框为受控组件，保存中重绘会取消刚刚勾选的项
  const save = async (patch) => {
    setError(null);
    try {
      const out = await api.updateJoin(bondId, { ...lists, ...patch });
      setView(out.view);
      onChanged(out.state);
    } catch (err) {
      setError(err.message);
    }
  };
  const isOfficial = (side, c) => (side === 'shop' ? view.official.members : view.official.diyMembers).some((o) => o.charId === c);
  const has = (side, c) => (side === 'shop' ? j.members : j.diyMembers).includes(c);
  const toggle = (side, c) => {
    const field = side === 'shop' ? 'members' : 'diyMembers';
    save({ [field]: lists[field].includes(c) ? lists[field].filter((x) => x !== c) : [...lists[field], c] });
  };
  /** 官方成员移出 / 放回 */
  const setLeft = (side, c, left) => {
    const field = side === 'shop' ? 'leave' : 'diyLeave';
    save({ [field]: left ? [...new Set([...lists[field], c])] : lists[field].filter((x) => x !== c) });
  };
  const traitMark = (c) => (view.traits.includes(c) ? html`<span class="dot" title="改过特质"></span>` : '');
  const nameOf = (c, fallback) => fallback ?? byId.get(c)?.name ?? c;
  const other = (side) => (side === 'shop' ? 'diy' : 'shop');
  /** 一名成员：official 为官方成员（✕ = 从盟约中移出），否则为插件中加入的成员（✕ = 取消加入） */
  const chip = (side, c, name, official) => {
    const why = view.switchTo?.[c] ?? null;
    return html`<span class=${`chip member${dnd.item?.c === c ? ' dragging' : ''}`} data-char=${c}
      title=${why ? `${why}。` : `拖到${side === 'shop' ? '下方“自选干员”' : '上方“商店里的干员”'}一行，换成${side === 'shop' ? '自选' : '商店'}干员`}
      ...${busy ? {} : dnd.handle({ c, side }, name)}>
      <button class="link" title="编辑这名干员的特质" onClick=${() => openOperator(c)}>${name}</button>${traitMark(c)}
      ${side === 'shop' && html`<span class="muted small"> ${byId.get(c)?.tier ?? '?'}阶</span>`}
      ${!official && html`<span class="muted small"> 插件加入</span>`}
      <button class="ghost tiny" disabled=${busy || !!why} title=${why ?? `换成${side === 'shop' ? '自选' : '商店'}干员（整个工程同步更换）`} aria-label=${`把${name}换成${side === 'shop' ? '自选' : '商店'}干员`}
        onClick=${() => switchSide(c, other(side))}>${side === 'shop' ? '↓ 自选' : '↑ 商店'}</button>
      <button class="ghost tiny" disabled=${busy} title=${official ? '从这个盟约中移出（在插件中去掉这名干员的这个盟约）' : '移出盟约'} aria-label=${`把${name}移出盟约`}
        onClick=${() => (official ? setLeft(side, c, true) : toggle(side, c))}>✕</button></span>`;
  };
  const row = (side) => {
    const off = side === 'shop' ? view.official.members : view.official.diyMembers;
    const left = side === 'shop' ? lists.leave : lists.diyLeave;
    const added = side === 'shop' ? j.members : j.diyMembers;
    return [...off.filter((o) => !left.includes(o.charId)).map((o) => chip(side, o.charId, o.name, true)), ...added.map((c) => chip(side, c, nameOf(c), false))];
  };
  const zone = (side) => {
    const d = dnd.item;
    const incoming = d && d.side !== side;
    const why = incoming ? view.switchTo?.[d.c] ?? null : null;
    return { class: `member-group drop-zone${incoming ? (why ? ' drop-no' : ' drop-ok') : ''}${incoming && !why && dnd.over === side ? ' drop-over' : ''}`, why };
  };
  const shopRow = row('shop');
  const diyRow = row('diy');
  const shopZone = zone('shop');
  const diyZone = zone('diy');
  const leftList = [
    ...view.official.members.filter((o) => lists.leave.includes(o.charId)).map((o) => ({ side: 'shop', ...o })),
    ...view.official.diyMembers.filter((o) => lists.diyLeave.includes(o.charId)).map((o) => ({ side: 'diy', ...o })),
  ];
  const needle = q.trim().toLowerCase();
  const matches = needle && options
    ? [
        ...options.shop.filter((o) => !isOfficial('shop', o.charId) && `${o.name} ${o.charId} ${FACTIONS[o.faction] ?? ''}`.toLowerCase().includes(needle)).map((o) => ({ side: 'shop', o })),
        ...options.diy.filter((o) => !isOfficial('diy', o.charId) && `${o.name} ${o.charId} ${o.factions.map((f) => FACTIONS[f] ?? f).join(' ')}`.toLowerCase().includes(needle)).map((o) => ({ side: 'diy', o })),
      ].slice(0, 40)
    : [];
  const top = Math.max(0, ...view.bond.thresholds);
  return html`<section data-section="join" class="join">
    <h3>成员（${shopRow.length + diyRow.length}）</h3>
    ${error && html`<div class="error">${error}</div>`}
    ${notice && html`<p class="small member-notice" role="status">${notice}</p>`}
    ${dnd.ghost}
    <div class=${shopZone.class} data-zone="shop" data-drop="shop">
      <div class="muted small">商店里的干员（${shopRow.length}）：点击名字编辑特质，点击 ✕ 移出这个盟约</div>
      <div class="chips">${shopRow}${shopRow.length === 0 && html`<span class="muted small">无</span>`}</div>
      ${shopZone.why && html`<div class="small warn">${shopZone.why}</div>`}
    </div>
    <div class=${diyZone.class} data-zone="diy" data-drop="diy">
      <div class="muted small">自选干员（${diyRow.length}）</div>
      <div class="chips">${diyRow}${diyRow.length === 0 && html`<span class="muted small">无</span>`}</div>
      ${diyZone.why && html`<div class="small warn">${diyZone.why}</div>`}
    </div>
    ${leftList.length > 0 && html`<div class="member-group">
      <div class="muted small">已移出的官方成员（${leftList.length}）：插件中已去掉它们的这个盟约</div>
      <div class="chips">${leftList.map((o) => html`<span class="chip member left" data-char=${o.charId}>
        ${o.name}<span class="muted small"> ${o.side === 'shop' ? `${o.tier ?? '?'}阶` : '自选'}</span>
        <button class="ghost tiny" disabled=${busy} title="放回这个盟约" aria-label=${`把${o.name}放回盟约`} onClick=${() => setLeft(o.side, o.charId, false)}>放回</button>
      </span>`)}</div>
    </div>`}
    <${Issues} list=${[...view.problems.map((p) => ({ ...p, level: 'problem' })), ...view.warnings.map((p) => ({ ...p, level: 'warning' }))]} />
    ${top > 0 &&
    html`<p class=${`small ${view.reach < top ? '' : 'muted'}`}>
      一名玩家最多能凑齐 ${view.reach} 名不同成员（档位 ${view.bond.thresholds.join(' / ')} 人${view.reach < top ? `，${top} 人档在正常对局中无法凑齐` : ''}）。
    </p>`}
    <div class="input-row">
      <input type="search" aria-label="搜索要加入的干员" placeholder="搜索要加入的干员…" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
    </div>
    ${matches.length > 0 &&
    html`<ul class="pick-list">
      ${matches.map(({ side, o }) => html`<li>
        <label class="choice inline">
          <input type="checkbox" checked=${has(side, o.charId)} onChange=${() => toggle(side, o.charId)} />
          ${o.name}
          <span class="muted small">${side === 'shop' ? `商店 · ${o.tier}阶 · ${FACTIONS[o.faction] ?? o.faction ?? '无势力'}` : `自选 · ${o.factions.map((f) => FACTIONS[f] ?? f).join('、') || '无势力'}`}</span>
        </label>
      </li>`)}
    </ul>`}
    ${needle && options && matches.length === 0 && html`<p class="muted small">没有找到“${q}”（官方成员无需再添加）。</p>`}
    <p class="muted small">
      加入后，商店干员的普通和精锐棋子都会带有这个盟约，自选干员计入这个盟约的人数。移出的官方成员则会去掉这个盟约。
      在两行之间拖动，或点击“↓ 自选”“↑ 商店”，可以把干员换成自选或商店干员，整个工程同步更换。盟约本身的效果不变。如需为成员单独添加效果，请点击名字编辑特质。
    </p>
  </section>`;
}
