// “自动试一下”：对工程中的每项改动各运行几场战斗，与未生效时对比，结果写成白话。
// 此处只负责“试什么”和“如何描述”（纯函数）；在原版中的运行方式见 server/trial.js。
import { rulesOf, bondRecordId } from './bonds.js';
import { isShopRecord } from './roster.js';
import { summonRecordId } from './summons.js';
import { sideOf } from './rules/ir.js';
import { STATUSES } from './rules/vocab.js';

/** 一次最多运行的场数（每场为几十秒的模拟）。 */
export const TRIAL_LIMITS = Object.freeze({ battles: 24, preps: 16, seconds: 40 });

/** 战斗中比较的属性。 */
export const TRIAL_STATS = Object.freeze({ atk: '攻击力', maxHp: '生命上限', def: '防御力', res: '法术抗性', aspd: '攻击速度', blockCnt: '阻挡数' });

const sidesOf = (rules) => new Set(rules.map(sideOf));

/**
 * 试什么：每个新盟约、改过的官方盟约的每一档（与未激活对比），每个添加了效果的策略（与未选择对比），每个用积木写了特质的干员。
 * @param {any} project 用于试玩的工程（pluginId 已替换为试玩用的 id）
 * @param {{ chess: Record<string, any>, bonds: Record<string, any>, bands: Record<string, any> }} t 已应用工程商店和自选设置的数据表
 * @returns {{ battles: any[], preps: any[], skipped: string[] }}
 */
export function planTrial(project, t) {
  const battles = [];
  const preps = [];
  const skipped = [];
  // 每名干员一枚商店棋子（普通）
  const pieceOf = new Map();
  for (const [key, r] of Object.entries(t.chess)) if (isShopRecord(r) && !pieceOf.has(r.charId)) pieceOf.set(r.charId, r.chessId ?? key);
  const membersOf = (bondId, extra = [], left = []) => {
    const ids = [...new Set([...Object.values(t.chess).filter((r) => isShopRecord(r) && (r.bonds ?? []).includes(bondId)).map((r) => r.charId), ...extra])].filter((c) => !left.includes(c));
    return ids.map((c) => pieceOf.get(c)).filter(Boolean);
  };

  const bondCase = (key, title, bondId, thresholds, members, rules) => {
    if (!rules.length) return;
    const sides = sidesOf(rules);
    const tiers = thresholds.map((need, i) => ({ tier: i + 1, need }));
    if (!members.length) {
      skipped.push(`${title}：商店中没有它的成员，无法上场试用。`);
      return;
    }
    if (sides.has('battle')) {
      const units = members.slice(0, Math.min(9, Math.max(...thresholds, 1)));
      battles.push({
        key, title, units, focus: { bond: bondId },
        variants: [
          { label: '没激活', bonds: {} },
          ...tiers.map((x) => ({ label: `第 ${x.tier} 档（${x.need} 人）`, bonds: { [bondId]: { active: true, tier: x.tier, layers: 10 } } })),
        ],
      });
    }
    if (sides.has('prep')) {
      const variants = [{ label: '没有成员上场', units: [] }];
      for (const x of tiers) {
        if (members.length < x.need) {
          skipped.push(`${title}：第 ${x.tier} 档要 ${x.need} 名成员，商店中只有 ${members.length} 名，未试用这一档的备战效果。`);
          continue;
        }
        variants.push({ label: `第 ${x.tier} 档（${x.need} 名上场）`, units: members.slice(0, x.need) });
      }
      if (variants.length > 1) preps.push({ key, title, focus: { bond: bondId }, variants });
    }
  };

  for (const b of project.bonds ?? []) {
    const id = bondRecordId(project.pluginId, b.key);
    bondCase(`newbond|${b.key}`, `新盟约【${b.name || b.key}】`, id, b.thresholds ?? [], (b.members ?? []).map((c) => pieceOf.get(c)).filter(Boolean), rulesOf(b));
  }
  for (const a of project.bondAddons ?? []) {
    const record = t.bonds[a.bond];
    if (!record) continue;
    const join = (project.joins ?? []).find((j) => j.bond === a.bond);
    bondCase(`addon|${a.bond}`, `【${record.name ?? a.bond}】的新效果`, a.bond, record.thresholds ?? [], membersOf(a.bond, join?.members ?? [], join?.leave ?? []), rulesOf(a));
  }
  // 策略：与未选择对比；上场几名普通的 1 阶干员
  const plain = Object.values(t.chess).filter((r) => isShopRecord(r) && r.tier === 1).map((r) => r.chessId).filter(Boolean).slice(0, 3);
  for (const a of project.bandAddons ?? []) {
    const record = t.bands[a.band];
    if (!record || !a.rules.length) continue;
    const sides = sidesOf(a.rules);
    const title = `策略【${record.name ?? a.band}】的新效果`;
    if (sides.has('battle')) battles.push({ key: `band|${a.band}`, title, units: plain, focus: {}, variants: [{ label: '不选这个策略', bonds: {}, bandId: null }, { label: '选了这个策略', bonds: {}, bandId: a.band }] });
    if (sides.has('prep')) preps.push({ key: `band|${a.band}`, title, focus: {}, variants: [{ label: '不选这个策略', units: [], bandId: null }, { label: '选了这个策略', units: [], bandId: a.band }] });
  }
  // 特质：无法“去掉特质”再运行一场，只报告观察到的情况（战斗）以及获得时 / 回合开始 / 休整期结束时的变化（备战）
  for (const tr of project.traits ?? []) {
    const rules = tr.rules ?? [];
    if (!rules.length) continue;
    const piece = pieceOf.get(tr.charId);
    const name = Object.values(t.chess).find((r) => r.charId === tr.charId)?.name ?? tr.charId;
    const title = `干员【${name}】的特质`;
    if (!piece) {
      skipped.push(`${title}：商店中没有这名干员（自选干员需要在测试房间中试用）。`);
      continue;
    }
    const sides = sidesOf(rules);
    if (sides.has('battle')) battles.push({ key: `trait|${tr.charId}`, title, units: [piece], focus: { op: piece }, variants: [{ label: '上场', bonds: {} }] });
    if (sides.has('prep')) preps.push({ key: `trait|${tr.charId}`, title, focus: { gain: piece }, variants: [{ label: '没有这名干员', units: [] }, { label: '获得这名干员、放上场', units: [piece], gain: piece }] });
  }

  const count = (list) => list.reduce((n, s) => n + s.variants.length, 0);
  while (count(battles) > TRIAL_LIMITS.battles) skipped.push(`${battles.pop().title}：一次试用的内容过多，未试用战斗（下次请减少改动后再试）。`);
  while (count(preps) > TRIAL_LIMITS.preps) skipped.push(`${preps.pop().title}：一次试用的内容过多，未试用备战。`);
  return { battles, preps, skipped };
}

const round1 = (x) => Math.round(x * 10) / 10;
const sum = (o) => Object.values(o ?? {}).reduce((a, b) => a + b, 0);

/**
 * 一组战斗结果写成白话：每个变体与第一个变体（未生效）对比。
 * @param {any} sc planTrial 的一项 @param {any[]} obs 每个变体的观察
 * @param {{ token: (id: string) => string }} names
 * @returns {{ label: string, lines: { text: string, level: 'ok'|'same'|'info' }[] }[]}
 */
export function explainBattle(sc, obs, names) {
  const base = sc.variants.length > 1 ? obs[0] : null;
  const vs = (x) => `（${sc.variants[0].label}：${x}）`;
  const out = [];
  sc.variants.forEach((v, i) => {
    if (base && i === 0) return;
    const o = obs[i];
    const lines = [];
    if (!o) {
      out.push({ label: v.label, lines: [{ text: '这一场没打成。', level: 'same' }] });
      return;
    }
    if (o.error) {
      out.push({ label: v.label, lines: [{ text: `这一场出错了：${o.error}`, level: 'same' }] });
      return;
    }
    // 召唤物
    for (const [id, n] of Object.entries(o.tokens ?? {})) {
      const before = base?.tokens?.[id] ?? 0;
      if (n > before) lines.push({ text: `召唤物“${names.token(id)}”出场 ${n} 个${before ? vs(`${before} 个`) : ''}`, level: 'ok' });
    }
    // 属性：所有上场干员一起统计（平均值）
    const avg = (x, k) => {
      const vals = Object.values(x?.stats ?? {}).map((s) => s[k]).filter((n) => typeof n === 'number');
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    };
    if (base) {
      for (const [k, label] of Object.entries(TRIAL_STATS)) {
        const a = avg(base, k);
        const b = avg(o, k);
        if (a == null || b == null || Math.abs(b - a) < Math.max(0.5, Math.abs(a) * 0.005)) continue;
        const pct = a ? ` (${b > a ? '+' : ''}${round1(((b - a) / a) * 100)}%)` : '';
        lines.push({ text: `上场干员的${label}平均 ${round1(a)} → ${round1(b)}${pct}`, level: 'ok' });
      }
    }
    // 状态
    for (const [s, n] of Object.entries(o.status ?? {})) {
      const before = base?.status?.[s] ?? 0;
      if (!base || n > before) lines.push({ text: `“${STATUSES[s] ?? s}”施加了 ${n} 次${base ? vs(`${before} 次`) : ''}`, level: base ? 'ok' : 'info' });
    }
    // 弹药型技能刚开启时的弹药：两边都开启过技能的干员
    if (base) {
      const both = Object.keys(o.ammo ?? {}).filter((k) => k in (base.ammo ?? {}));
      const up = both.filter((k) => o.ammo[k] !== base.ammo[k]);
      if (up.length) {
        const a = up.reduce((n, k) => n + base.ammo[k], 0) / up.length;
        const b = up.reduce((n, k) => n + o.ammo[k], 0) / up.length;
        lines.push({ text: `弹药型技能开启时的弹药平均 ${round1(a)} → ${round1(b)}（${up.length} 名干员）`, level: 'ok' });
      }
    }
    // 部署费用、技能、击倒
    if (base ? o.dp > base.dp : o.dp > 0) lines.push({ text: base ? `战斗中获得部署费用 ${o.dp}${vs(base.dp)}` : `战斗中部署费用一共涨了 ${o.dp}（包括自然回复）`, level: base ? 'ok' : 'info' });
    const sk = sum(o.skills);
    const skBase = sum(base?.skills);
    if (base ? sk > skBase : sk > 0) lines.push({ text: `开了 ${sk} 次技能${base ? vs(`${skBase} 次`) : ''}`, level: base ? 'ok' : 'info' });
    if (!base) lines.push({ text: `${TRIAL_LIMITS.seconds} 秒里击倒 ${o.kills} 名敌人`, level: 'info' });
    else if (o.kills !== base.kills) lines.push({ text: `${TRIAL_LIMITS.seconds} 秒里击倒 ${o.kills} 名敌人${vs(`${base.kills} 名`)}`, level: o.kills > base.kills ? 'ok' : 'info' });
    if (base && !lines.some((l) => l.level === 'ok')) {
      lines.push({ text: `与“${sc.variants[0].label}”相比没有看出区别。可能需要特定时机才会触发（例如被击倒、生命值低于一半），而这 ${TRIAL_LIMITS.seconds} 秒内没有出现；也可能是效果写错了。请在测试房间中确认。`, level: 'same' });
    }
    out.push({ label: v.label, lines });
  });
  return out;
}

/**
 * 一组备战结果：回合开始、休整期结束（以及获得时）的资金、层数、装备变化，与第一个变体对比。
 * @param {{ bond: (id: string) => string }} names
 */
export function explainPrep(sc, obs, names) {
  const base = obs[0];
  const out = [];
  const phases = { gain: '获得这名干员时', roundStart: '回合开始时', prepEnd: '休整期结束时' };
  const signed = (n) => `${n >= 0 ? '+' : ''}${n}`;
  const vs = (ph, n) => (ph === 'gain' ? '' : `（${sc.variants[0].label}：${signed(n)}）`);
  sc.variants.forEach((v, i) => {
    if (i === 0) return;
    const o = obs[i];
    if (!o || o.error) {
      out.push({ label: v.label, lines: [{ text: o?.error ? `这一次出错了：${o.error}` : '这一次没跑成。', level: 'same' }] });
      return;
    }
    const lines = [];
    for (const [ph, label] of Object.entries(phases)) {
      const d = o[ph];
      if (!d) continue;
      const b = base?.[ph] ?? { funds: 0, items: 0, pieces: 0, layers: {} };
      if (d.funds !== b.funds) lines.push({ text: `${label}资金 ${signed(d.funds)}${vs(ph, b.funds)}`, level: 'ok' });
      for (const [bond, n] of Object.entries(d.layers ?? {})) {
        const bn = b.layers?.[bond] ?? 0;
        if (n !== bn) lines.push({ text: `${label}【${names.bond(bond)}】层数 ${signed(n)}${vs(ph, bn)}`, level: 'ok' });
      }
      if (d.items !== b.items) lines.push({ text: `${label}装备 ${signed(d.items)} 件${vs(ph, b.items)}`, level: 'ok' });
      if (d.pieces !== b.pieces && !(ph === 'gain' && d.pieces === 1)) lines.push({ text: `${label}干员 ${signed(d.pieces)} 名${vs(ph, b.pieces)}`, level: 'ok' });
    }
    if (sc.focus?.bond && o.tiers) {
      const tier = o.tiers[sc.focus.bond] ?? 0;
      lines.unshift({ text: tier ? `盟约激活到第 ${tier} 档` : '盟约没有激活', level: 'info' });
    }
    if (!lines.some((l) => l.level === 'ok')) {
      lines.push({ text: `回合开始、休整期结束时与“${sc.variants[0].label}”相比没有区别。其他时机（购买、刷新、升级、售出等）未在此试用，请在测试房间中确认。`, level: 'same' });
    }
    out.push({ label: v.label, lines });
  });
  return out;
}

/** 召唤物 id → 名字（工程中的新召唤物）。 */
export function tokenNames(project, tokens = {}) {
  const mine = new Map((project.summons ?? []).map((s) => [summonRecordId(project.pluginId, s.key), s.name || s.key]));
  return (id) => mine.get(id) ?? tokens[id]?.name ?? id;
}
