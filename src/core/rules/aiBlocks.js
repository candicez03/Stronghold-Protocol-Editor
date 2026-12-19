// AI 兜底：规则解析无法识别的说明行，交给 AI 翻译为积木（规则 IR）。
// 给 AI 的规则背景完全由词表生成，与编辑器可拼的积木保持一致；AI 的回答逐条规整、检查，作者确认后才放上画布。
import { WHO, TRIGGERS, CONDITIONS, ACTIONS, STATS, STATUSES, DAMAGE, DURATIONS, PLACES, LAYER_BONDS, VALUE_PER, subjectWho, optionLabel, optionSide, MANY_MAX, GRANT } from './vocab.js';
import { normalizeRule, checkRule, ruleText, RULE_LIMITS } from './ir.js';
import { summonsDoc, readNewSummons, strList } from '../ai.js';

export const BLOCK_AI_LIMITS = Object.freeze({ lines: 24, lineMax: 300, names: 400, rules: 16 });

const SIDE_NOTE = { battle: '，只能用在战斗里', prep: '，只能用在备战阶段', both: '' };
const keyList = (o, f = (v) => `${optionLabel(v)}${SIDE_NOTE[optionSide(v)] ?? ''}`) => Object.entries(o).map(([k, v]) => `\`${k}\`（${f(v)}）`).join('、');

function paramDoc(name, d) {
  const range = d.min != null ? `，${d.min}–${d.max}` : '';
  const when = d.when ? `，只在 ${Object.entries(d.when).map(([k, v]) => `${k}=${[v].flat().join('/')}`).join('、')} 时写` : '';
  const extra = d.extra ? `，也可以写 ${keyList(d.extra)}` : '';
  const many = `${d.many ? `，可以写数组（最多 ${MANY_MAX[d.type]} 个${d.type === 'status' ? '，表示其中任意一种' : ''}）` : ''}${d.pct ? '，0.15 表示 15%' : ''}${extra}${SIDE_NOTE[d.side] ?? ''}`;
  const type = {
    int: '整数', num: '数', pct: '比例（0.15 表示 15%）', sec: '秒', value: '数值（见“数值”）', bond: '盟约 id（`this` 是本盟约）',
    item: '装备 id', chess: '干员 id', token: '召唤物 key', who: '对象', stat: '属性', status: '状态', dmg: '伤害类型', text: '文字',
    enum: `其中之一：${d.options ? keyList(d.options) : ''}`,
  }[d.type] ?? d.type;
  return `\`${name}\`：${type}${range}${many}${when}，默认 ${JSON.stringify(d.def)}${d.hint ? `（${d.hint}）` : ''}`;
}

/** 积木的句子：按参数换说法的积木列出每种说法。 */
const sentences = (d) => (typeof d.text === 'string'
  ? `“${d.text}”`
  : Object.entries(d.text).filter(([k]) => k !== 'by').map(([v, t]) => `${v === '*' ? `${d.text.by}为其他值` : `${d.text.by}=${v}`} 时“${t}”`).join('，'));

function blockLines(table, { skip = () => false } = {}) {
  return Object.entries(table)
    .filter(([k, d]) => !skip(k, d))
    .map(([k, d]) => {
      const ps = Object.entries(d.params ?? {}).map(([n, p]) => `      - ${paramDoc(n, p)}`);
      if (d.who) ps.unshift(`      - \`who\`：触发者，默认 \`${d.who}\`，能选 ${subjectWho(k).map((w) => `\`${w}\``).join('、')}`);
      return [`  - \`${k}\`：${sentences(d)}${d.side ? `（${d.side === 'battle' ? '战斗' : d.side === 'prep' ? '备战' : '战斗和备战都行'}）` : ''}${d.hint ? `，${d.hint}` : ''}`, ...ps].join('\n');
    })
    .join('\n');
}

/** 给 AI 的规则背景：积木词表、数值写法、回答格式。 */
export function blocksDoc() {
  const stats = Object.entries(STATS).filter(([, s]) => !s.official).map(([k, s]) => `\`${k}\`（${s.label}${s.pct ? '，比例' : ''}，上限 ${s.max}）`).join('、');
  const who = Object.entries(WHO).map(([k, w]) => `\`${k}\`（${w.label}${w.side === 'both' ? '' : w.side === 'battle' ? '，只在战斗' : '，只在备战'}${w.byBond ? '，可以按盟约筛选' : ''}）`).join('、');
  const per = Object.entries(VALUE_PER).map(([k, p]) => `\`${k}\`（${p.label}）`).join('、');
  return `# 卫戍协议编辑器：把效果说明翻译成积木

你在帮“卫戍协议：盟约”（明日方舟自走棋的同人网页复刻）的一个插件作者。作者给你几行效果说明（官方的写法或作者自己的话），你把每一行翻译成编辑器的积木。编辑器会逐条检查你的回答，作者确认后才会放上画布。

## 积木

一条效果 = 一个“当…时”（\`when\`）+ 若干“如果…”（\`if\`，都成立才做）+ 若干“做什么”（\`do\`，按顺序做）。
“做什么”里可以套“如果”块：\`{ "t": "if", "cond": {条件}, "do": [ ... ] }\`，最多套 ${RULE_LIMITS.depth} 层。
一条效果最多 ${RULE_LIMITS.steps} 个动作、${RULE_LIMITS.conds} 个条件。战斗的触发只能接战斗的动作，备战的触发只能接备战的动作。

每条效果可选：
- \`tier\`：写在盟约里时属于第几档（1 起）。
- \`limit\`：\`{ "perBattle": 次数, "perRound": 次数, "cooldown": 秒, "every": N }\`，限制触发次数。\`every\` 为每 N 次触发才生效一次（例如“每消耗7发弹药时”写为“每消耗1发弹药时” + \`"every": 7\`）。
- \`grant\`：\`{ "who": 对象, "whoBond": [...] }\`，只用于战斗中的效果：把这条效果授予其他干员，他们作为效果里的“本干员”（\`self\`）。对象只能是 ${GRANT.who.map((k) => `\`${k}\``).join('、')}。例如“<战斗开始时>使身前一格干员获得特质“开启技能时使已激活【精准】层数+1”（每场战斗至多10层）”写为“开启技能时（\`self\`）使【精准】层数+1，上限10” + \`"grant": { "who": "front" }\`。

### 当…时（\`when.t\`）
${blockLines(TRIGGERS)}

### 如果…（条件 \`t\`）
${blockLines(CONDITIONS)}

### 做什么（动作 \`t\`）
${blockLines(ACTIONS, { skip: (k) => k === 'official' })}

### 取值表
- 对象 \`who\`：${who}。注明“可以按盟约筛选”的，战斗中可以在 \`who\` 旁边写 \`whoBond\`（盟约 id 数组，最多 ${MANY_MAX.bond} 个），只算属于其中任意一个盟约的干员，例如“周围八格的【阿戈尔】干员”
- 属性 \`stat\`：${stats}
- 状态 \`status\`：${keyList(STATUSES)}
- 伤害类型 \`dmg\`：${keyList(DAMAGE)}
- 持续 \`dur\`：${keyList(DURATIONS)}
- 召唤物位置 \`place\`：${keyList(PLACES)}
- 加层数的盟约 \`which\`：${keyList(LAYER_BONDS)}

## 数值

数值可以直接写数，也可以写对象 \`{ "n": 基础值, ... }\`：
- \`elite\`：精锐时改成这个基础值（特质“普通 / 精锐”两种写法时用）。
- \`layer\`：\`{ "add": 每次加多少, "every": 每几层, "bond": 盟约 id 或数组 }\`：盟约每叠加 every 层再加 add（数组时只算已激活的盟约，层数相加）。
- \`per\`：\`{ "add": 每次加多少, "what": 数什么, "every": 每几个, "eliteAdd": 精锐时的 add, "eliteEvery": 精锐时的 every }\`。what 是：${per}。
- \`max\`：上限，0 或不写是不限。

比例都写小数：攻击力 +15% 写 0.15；“-1 资金”写 -1。

## 召唤物

“场上出现召唤物”（\`summon\`）等积木的 \`token\` 写任务里列出的召唤物 key；任务里没有合适的，可以在 \`summons\` 里新建，\`token\` 写它的 \`id\`：

${summonsDoc('给召唤物填充弹药的积木')}

## 做不到的

词表里没有的积木都做不到。一行里有做不到的部分时，整行写进 \`unsupported\`（照抄原文），不要硬凑相近的积木，也不要编新的 \`t\`。

## 回答的格式

只回答一个 JSON 对象，放在 \`\`\`json 代码块里，不要别的内容：

\`\`\`json
{
  "rules": [
    { "line": 1, "when": { "t": "kill", "who": "self" }, "if": [], "do": [ { "t": "dp", "value": 1 } ] },
    { "line": 2, "when": { "t": "prepEnd" }, "if": [], "do": [ { "t": "layers", "which": "pick", "bond": ["某盟约id"], "value": { "n": 4, "elite": 8 }, "needActive": "yes" } ] }
  ],
  "summons": [],
  "unsupported": ["做不到的那一行原文"],
  "balance": ["可能太强或太弱的地方，以及建议改成多少"]
}
\`\`\`

\`line\` 是这条效果翻译自第几行（一行可以拆成几条效果）。\`summons\` 没有要新建的就写空数组。\`balance\` 写 1–4 条平衡说明，每条一句话，具体到数字。`;
}

/** AI 新建、尚未加入工程的召唤物在积木中的 token。 */
export const newToken = (ref) => `new:${ref}`;

/** 换掉积木（任意层）中的召唤物 token。 */
export function mapTokens(v, f) {
  if (Array.isArray(v)) return v.map((x) => mapTokens(x, f));
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'token' && typeof x === 'string' ? f(x) : mapTokens(x, f)]));
}

const cap = (s, n) => String(s ?? '').slice(0, n);

/**
 * 本次任务：需要翻译的行，以及可引用的名字。
 * @param {{ attach: keyof typeof ATTACH, lines: string[], thisBond?: string, thresholds?: number[],
 *   bonds?: { id: string, name: string }[], items?: { id: string, name: string }[], chess?: { id: string, name: string }[],
 *   summons?: { key: string, name: string }[] }} o
 */
export function blocksTask(o) {
  const lines = (o.lines ?? []).map((l) => cap(l, BLOCK_AI_LIMITS.lineMax)).filter((l) => l.trim()).slice(0, BLOCK_AI_LIMITS.lines);
  const list = (rows, k = 'id') => (rows ?? []).slice(0, BLOCK_AI_LIMITS.names).map((r) => `\`${cap(r[k], 60)}\` ${cap(r.name, 40)}`).join('；') || '（无）';
  const where = {
    bond: `新盟约“${cap(o.thisBond, 40)}”的效果。档位人数：${(o.thresholds ?? []).join(' / ') || '（还没设）'}，第 1 档是 ${o.thresholds?.[0] ?? '?'} 人。“本盟约”写 \`this\`。`,
    addon: `官方盟约“${cap(o.thisBond, 40)}”新加的效果。档位人数：${(o.thresholds ?? []).join(' / ') || '?'}。“本盟约”写 \`this\`。`,
    trait: '一名干员的特质。“本干员”写 `self`；没有“本盟约”，也不能用条件 `tier`。普通和精锐数不同的，用数值的 `elite`。',
    band: '一个策略（整局生效）。没有“本干员”“本盟约”，也不能用条件 `tier`。',
  }[o.attach] ?? '';
  return `## 任务

这些效果写在：${where}

要翻译的行：
${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}

能引用的盟约（id 名字）：${list(o.bonds)}
能引用的装备：${list(o.items)}
能引用的干员：${list(o.chess)}
能引用的召唤物（key 名字）：${list(o.summons, 'key')}

只能用上面列出的 id；\`token\` 还可以用你在 \`summons\` 里新建的 id。`;
}

function countBlocks(r) {
  let n = 0;
  const walk = (steps) => {
    for (const s of Array.isArray(steps) ? steps : []) {
      n += 1;
      if (s?.t === 'if') walk(s.do);
    }
  };
  walk(r?.do);
  return n + (Array.isArray(r?.if) ? r.if.length : 0);
}

/**
 * 检查 AI 的回答：逐条规整并运行编辑器的检查。词表外的积木、引用不存在的内容都视为问题，该条不放上画布。
 * @param {any} data parseReply 取出的对象
 * @param {{ attach: string, lines: string[], tiers?: number, bonds?: (id: string) => boolean, items?: Record<string, any>,
 *   chess?: (id: string) => boolean, tokens?: Set<string>, diy?: boolean }} ctx
 * @returns {{ rules: { rule: any, line: number|null, text: string, problems: string[], warnings: string[] }[], summons: any[], balance: string[], unsupported: string[], problems: string[] }}
 *   summons：AI 新建的召唤物；积木中引用它们的 token 写成 newToken(ref)，放上画布时才建好并换成工程中的 key
 */
export function checkBlocksReply(data, ctx) {
  const problems = [];
  const raw = Array.isArray(data?.rules) ? data.rules : [];
  if (!Array.isArray(data?.rules)) problems.push('回答里没有 rules。');
  if (raw.length > BLOCK_AI_LIMITS.rules) problems.push(`一次最多 ${BLOCK_AI_LIMITS.rules} 条效果，多出来的没要。`);
  const made = readNewSummons(data?.summons);
  problems.push(...made.problems);
  const refs = new Set(made.summons.map((s) => s.ref));
  const toNew = (t) => (refs.has(t) ? newToken(t) : t);
  const tokens = ctx.tokens && new Set([...ctx.tokens, ...[...refs].map(newToken)]);
  const nameOf = (t) => made.summons.find((s) => newToken(s.ref) === t)?.name ?? t;
  const rules = [];
  for (const [i, r] of raw.slice(0, BLOCK_AI_LIMITS.rules).entries()) {
    const line = Number.isInteger(r?.line) && r.line >= 1 && r.line <= ctx.lines.length ? r.line : null;
    const rule = normalizeRule({ ...mapTokens(r, toNew), id: `ai${i + 1}`, at: undefined, official: undefined }, i);
    if (!rule) {
      rules.push({ rule: null, line, text: '', problems: [`第 ${i + 1} 条的“当…时”不是编辑器有的积木（${cap(r?.when?.t, 30) || '空'}）。`], warnings: [] });
      continue;
    }
    if (!['bond', 'addon'].includes(ctx.attach)) delete rule.tier;
    const own = [];
    if (countBlocks(rule) < countBlocks(r)) own.push('里面有编辑器没有的积木，或者套得太深，被去掉了。');
    const c = checkRule(rule, { ...ctx, tokens });
    rules.push({ rule, line, text: ruleText(rule, { token: nameOf }), problems: [...own, ...c.problems], warnings: c.warnings });
  }
  const unsupported = (Array.isArray(data?.unsupported) ? data.unsupported : [])
    .filter((x) => typeof x === 'string' && x.trim()).slice(0, BLOCK_AI_LIMITS.lines).map((x) => cap(x.trim(), BLOCK_AI_LIMITS.lineMax));
  return { rules, summons: made.summons, balance: strList(data?.balance), unsupported, problems };
}
