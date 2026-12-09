// 干员特质（获得时、休整期结束时……）和「加入官方盟约」。每次修改立刻保存到工程里。
import { h } from 'preact';
import { useState, useEffect, useMemo, useRef } from 'preact/hooks';
import htm from 'htm';
import { api } from './api.js';
import { useBondOptions, resetBondOptions, RuleBlocks } from './bonds.js';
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
 *   fromBond：从哪个盟约点进来的（新效果默认选这个盟约）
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
  // 照着官方特质改：普通、精锐两段说明交给积木编辑器的「从说明文字读」，放上画布时顺带去掉官方特质（不然算两遍）
  const copyOfficial = () => {
    const lines = (which) => view.official.find((f) => f.which === which)?.lines.join('\n') ?? '';
    setSeed({
      key: Date.now(), normal: lines('normal'), elite: lines('elite'),
      adopt: '放上画布时会改成「去掉官方特质，只用下面的效果」，免得算两遍。',
      onAdopt: () => { adopt.current = true; setSeed(null); },
    });
    setTimeout(() => document.querySelector('[data-section="effects"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  const saveRules = (rules) => {
    const patch = { rules, effects: [] };
    if (adopt.current) {
      adopt.current = false;
      patch.keepOfficial = false;
    }
    return save(patch);
  };
  const reset = async () => {
    if (!confirm(`去掉「${view.name}」的所有特质修改，恢复官方？`)) return;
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
        <div class="muted small">${saving ? '正在保存…' : '每次修改都会自动保存到工程里。导出后在游戏里生效。'}</div>
        <div class="muted small mono">${charId}</div>
      </header>
      ${error && html`<div class="error">${error}</div>`}
      <${ShopSection} view=${view} saving=${saving} setTier=${setTier} />
      <section data-section="bonds">
        <h3>所属盟约</h3>
        <div class="chips">
          ${view.bonds.map((b) => html`<span class="chip">
            <button class="link" onClick=${() => openBond(b.how === 'new' ? `new:${b.key}` : b.id)}>${b.name}</button>
            ${b.how !== 'official' && html`<span class="muted small">${b.how === 'new' ? '新盟约' : '插件加入'}</span>`}
          </span>`)}
          ${view.bonds.length === 0 && html`<span class="muted small">无</span>`}
        </div>
        <p class="muted small">要把这名干员加进别的官方盟约：在「盟约」里打开那个盟约，在「成员」里添加。</p>
      </section>
      <section data-section="official">
        <h3>官方特质</h3>
        ${view.diy
          ? html`<p class="muted small">自选干员没有自己的官方特质（自选位的棋子是共用的），只能加下面的「自定义效果」。</p>`
          : html`
              ${view.official.map((f) => html`<div class="member-group">
                <div class="muted small">${f.which === 'elite' ? '精锐' : '普通'}</div>
                ${f.lines.length ? f.lines.map((l) => html`<div>${l}</div>`) : html`<div class="muted small">无</div>`}
              </div>`)}
              ${view.official.some((f) => f.lines.length) && html`<div class="actions">
                <button class="small" onClick=${copyOfficial}>照着官方特质改</button>
                <span class="muted small">把官方特质读成积木放进下面的「特质效果」，改完代替官方特质。</span>
              </div>`}
              <span class="input-row">
                <label class="choice inline"><input type="radio" name="keep" checked=${t.keepOfficial} onChange=${() => save({ keepOfficial: true })} />保留官方特质，再加上下面的效果</label>
                <label class="choice inline"><input type="radio" name="keep" checked=${!t.keepOfficial} onChange=${() => save({ keepOfficial: false })} />去掉官方特质，只用下面的效果</label>
              </span>`}
      </section>
      <section data-section="effects">
        <h3>特质效果</h3>
        <p class="muted small">
          从左边拖「当…时」「如果…」「做什么」拼成效果。
          ${view.diy
            ? '自选干员挂不上官方特质，效果由原版的特质 DSL 或插件自带的脚本执行。'
            : '和官方同类特质一样的（例如「获得时获得资金」「休整期结束时使指定盟约层数增加」）导出时照搬官方特质，游戏里和官方一样显示和生效；其余的由原版的特质 DSL 或插件自带的脚本执行。'}
          数值旁边的「⋯」可以填精锐时的数（官方一般是精锐翻倍）。
        </p>
        <${Issues} list=${issuesOf(view, 'effects')} />
        <${RuleBlocks} attach="trait" rules=${t.rules ?? []} setRules=${saveRules} thresholds=${[]}
          thisBond="本盟约" options=${options} summons=${view.summons ?? []} diy=${view.diy} seed=${seed} />
      </section>
      <section data-section="preview">
        <h3>游戏里显示的特质</h3>
        ${view.preview.map((f) => html`<div class="member-group">
          <div class="muted small">${f.which === 'elite' ? '精锐' : '普通'}</div>
          <pre class="desc-preview">${[...(view.diy || !t.keepOfficial ? [] : view.official.find((o) => o.which === f.which)?.lines ?? []), ...f.lines.map((l) => l.desc)].join('\n') || '（没有特质）'}</pre>
        </div>`)}
        <p class="muted small">描述按官方写法自动生成：原版从描述里的「已激活」「无需激活」判断要不要盟约已激活，所以不能自己改写。</p>
      </section>
      ${view.saved && html`<section class="danger-zone"><button class="ghost" onClick=${reset}>去掉这名干员的所有特质修改</button></section>`}
    </article>`;
}

/** 商店：这名干员是几阶（商店按阶级刷出干员，售价跟着阶级走）。 */
function ShopSection({ view, saving, setTier }) {
  const s = view.shop;
  const issues = [...s.problems.map((p) => ({ ...p, level: 'problem' })), ...s.warnings.map((p) => ({ ...p, level: 'warning' }))];
  if (!s.inShop) {
    return html`<section data-section="shop">
      <h3>商店</h3>
      <${Issues} list=${issues} />
      <p class="muted small">${view.diy ? '自选干员' : '这名干员'}不在这一期的商店里。想让它在商店里卖，到「干员 → 商店和自选…」把它加进商店。</p>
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
      商店按调度中心等级刷出各阶干员，阶级决定它在哪一档出现、卡池里有几张。改了阶级，普通和精锐棋子一起改，售价和出售价换成这一期同阶干员的价格。
      官方干员的练度和属性不变；从别的期加进来的干员按新阶级的练度做。
    </p>
  </section>`;
}

// ---- 官方盟约：成员和插件里加入的干员 ----

/**
 * @param {{ bondId: string, onChanged: (state: any) => void, openOperator: (charId: string) => void }} props
 */
export function JoinSection({ bondId, onChanged, openOperator }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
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
  if (error) return html`<section data-section="join"><div class="error">${error}</div></section>`;
  if (!view) return html`<section data-section="join"><h3>成员</h3><p class="muted">正在读取…</p></section>`;
  const j = view.join;
  const save = async (patch) => {
    setError(null);
    try {
      const out = await api.updateJoin(bondId, { members: j.members, diyMembers: j.diyMembers, ...patch });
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
    save({ [field]: j[field].includes(c) ? j[field].filter((x) => x !== c) : [...j[field], c] });
  };
  const traitMark = (c) => (view.traits.includes(c) ? html`<span class="dot" title="改过特质"></span>` : '');
  const person = (c, name, extra) => html`<span class="chip">
    <button class="link" title="编辑这名干员的特质" onClick=${() => openOperator(c)}>${name}</button>${traitMark(c)}${extra}
  </span>`;
  const needle = q.trim().toLowerCase();
  const matches = needle && options
    ? [
        ...options.shop.filter((o) => !isOfficial('shop', o.charId) && `${o.name} ${o.charId} ${FACTIONS[o.faction] ?? ''}`.toLowerCase().includes(needle)).map((o) => ({ side: 'shop', o })),
        ...options.diy.filter((o) => !isOfficial('diy', o.charId) && `${o.name} ${o.charId} ${o.factions.map((f) => FACTIONS[f] ?? f).join(' ')}`.toLowerCase().includes(needle)).map((o) => ({ side: 'diy', o })),
      ].slice(0, 40)
    : [];
  const top = Math.max(0, ...view.bond.thresholds);
  const added = j.members.length + j.diyMembers.length;
  return html`<section data-section="join" class="join">
    <h3>成员</h3>
    <div class="member-group">
      <div class="muted small">官方成员（${view.official.members.length + view.official.diyMembers.length}）：点名字编辑特质</div>
      <div class="chips">
        ${view.official.members.map((o) => person(o.charId, o.name, html`<span class="muted small"> ${o.tier}阶</span>`))}
        ${view.official.diyMembers.map((o) => person(o.charId, o.name, html`<span class="muted small"> 自选</span>`))}
      </div>
    </div>
    <div class="member-group">
      <div class="muted small">插件里加入的干员（${added}）</div>
      <div class="chips">
        ${j.members.map((c) => person(c, byId.get(c)?.name ?? c, html`<span class="muted small"> ${byId.get(c)?.tier ?? '?'}阶</span><button class="ghost tiny" title="移出盟约" onClick=${() => toggle('shop', c)}>✕</button>`))}
        ${j.diyMembers.map((c) => person(c, byId.get(c)?.name ?? c, html`<span class="muted small"> 自选</span><button class="ghost tiny" title="移出盟约" onClick=${() => toggle('diy', c)}>✕</button>`))}
        ${added === 0 && html`<span class="muted small">无</span>`}
      </div>
    </div>
    <${Issues} list=${[...view.problems.map((p) => ({ ...p, level: 'problem' })), ...view.warnings.map((p) => ({ ...p, level: 'warning' }))]} />
    ${top > 0 &&
    html`<p class=${`small ${view.reach < top ? '' : 'muted'}`}>
      一名玩家最多能凑出 ${view.reach} 名不同成员（档位 ${view.bond.thresholds.join(' / ')} 人${view.reach < top ? `，${top} 人档在正常对局里凑不齐` : ''}）。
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
    ${needle && options && matches.length === 0 && html`<p class="muted small">没有找到「${q}」（官方成员不用再加）。</p>`}
    <p class="muted small">加入后，商店干员的普通和精锐棋子都带上这个盟约，自选干员算进这个盟约的人数。盟约本身的效果不变；想给成员单独加效果，点名字编辑特质。</p>
  </section>`;
}
