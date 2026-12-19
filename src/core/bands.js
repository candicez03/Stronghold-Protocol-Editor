// 官方策略在插件中的新效果：官方效果保持不变（数值在“数值”中修改），再用积木添加效果。
// 新效果交给插件自带的通用解释器（战斗 / 备战），只在玩家选择该策略时生效；说明文字后面接上新效果的白话。
import { checkRule, ruleText, splitRules } from './rules/ir.js';
import { lowerBandRules } from './rules/lower.js';
import { replaceLiteral } from './desc.js';
import { summonKeys } from './summons.js';

/**
 * @typedef {{ band: string, rules: any[] }} BandAddon
 */

/** @returns {BandAddon} */
export function normalizeBandAddon(a) {
  const { rules, loose } = splitRules(a?.rules ?? [], a?.loose);
  const untier = (list) => list.map(({ tier, ...r }) => r);
  return { band: String(a?.band ?? ''), rules: untier(rules), ...(loose ? { loose: untier(loose) } : {}) };
}

/** 在工程中修改官方策略的新效果（没有新效果时删除这一条）。 */
export function setBandAddon(project, band, patch) {
  const list = project.bandAddons ?? [];
  const i = list.findIndex((a) => a.band === band);
  const next = normalizeBandAddon({ ...(i >= 0 ? list[i] : { band }), ...patch, band });
  const bandAddons = !next.rules.length && !next.loose ? list.filter((a) => a.band !== band) : i >= 0 ? list.map((a, k) => (k === i ? next : a)) : [...list, next];
  return { ...project, bandAddons, updatedAt: new Date().toISOString() };
}

/** 官方策略记录，已应用工程中对其描述文字的修改。 */
export function editedBand(project, id, record) {
  const out = { ...record };
  for (const c of project.changes ?? []) {
    if (c.file !== 'bands' || c.id !== id || !c.replace) continue;
    for (const f of ['desc', 'descRaw']) if (typeof out[f] === 'string') out[f] = replaceLiteral(out[f], c.replace.from, c.replace.to);
  }
  return out;
}

/** 说明文字后面接上的新效果（每条一行）。 */
export function bandRuleLines(a, names) {
  return (a?.rules ?? []).map((r) => ruleText(r, names));
}

/**
 * 检查一个策略的新效果。
 * @param {BandAddon} a
 * @param {{ bands: Record<string, any>, bonds?: Record<string, any>, items?: Record<string, any>, summons?: any[], isBond?: (id: string) => boolean }} ctx
 */
export function checkBandAddon(a, ctx) {
  const problems = [];
  const warnings = [];
  if (!ctx.bands[a.band]) problems.push({ section: 'effects', message: `这一期没有策略“${a.band}”。` });
  const lowered = lowerBandRules(a.rules, { band: a.band });
  for (const r of a.rules) {
    const c = checkRule(r, { attach: 'band', items: ctx.items, tokens: summonKeys(ctx.summons), bonds: ctx.isBond ?? (ctx.bonds ? (id) => !!ctx.bonds[id] : undefined) });
    problems.push(...c.problems.map((message) => ({ section: 'effects', message })));
    warnings.push(...c.warnings.map((message) => ({ section: 'effects', message })));
  }
  problems.push(...lowered.problems.map((message) => ({ section: 'effects', message })));
  const uniq = (l) => [...new Map(l.map((x) => [x.message, x])).values()];
  return { problems: uniq(problems), warnings: uniq(warnings), lowered };
}

/**
 * 工程中所有官方策略的新效果 → 插件的各部分。
 * @param {{ bandAddons?: BandAddon[] }} project
 * @param {{ bands: Record<string, any>, bonds?: Record<string, any>, items?: Record<string, any>, summons?: any[], isBond?: (id: string) => boolean, names: any }} ctx
 */
export function buildBands(project, ctx) {
  const battle = [];
  const prep = [];
  const ops = [];
  const problems = [];
  const warnings = [];
  for (const a of project.bandAddons ?? []) {
    if (!a.rules.length) continue;
    const check = checkBandAddon(a, ctx);
    problems.push(...check.problems.map((p) => ({ ...p, band: a.band })));
    warnings.push(...check.warnings.map((w) => ({ ...w, band: a.band })));
    if (check.problems.length) continue;
    battle.push(...check.lowered.battle);
    prep.push(...check.lowered.prep);
    // 说明：在工程对该记录描述文字的修改基础上追加
    const record = editedBand(project, a.band, ctx.bands[a.band]);
    const more = bandRuleLines(a, ctx.names).join('\n');
    for (const f of ['desc', 'descRaw']) {
      if (typeof record[f] === 'string') ops.push({ op: 'set', file: 'bands', id: a.band, path: [f], value: `${record[f]}\n${more}` });
    }
  }
  return { battle, prep, ops, problems, warnings };
}
