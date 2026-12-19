// AI 辅助：把用户用自己的话写的盟约效果，翻译为编辑器可实现的效果，附上平衡说明，放入待批准区。
// 浏览器和服务端共用，不联网、不读取文件。AI 不可用时编辑器照常工作：此处只负责生成任务、读取回答和检查。
//
// 一次翻译的流程：bondTask() 生成任务（规则背景 + 该盟约的资料 + 用户的描述）→ 交给 AI（复制粘贴到任意聊天 AI，
// 或用用户自己的 key 直接调用）→ parseReply() 从回答中取出 JSON → checkReply() 逐条检查 → 待批准区 →
// 用户接受时 applyProposal() 写入工程。AI 的提议未经用户同意不会生效。

import { BOND_STATS, EFFECT_KINDS, COUNT_MODES, DIY_SLOTS, SUMMON_PLACES, normalizeBond, checkBond, effectText, updateBond } from './bonds.js';
import { ATTACK_STYLES, SUMMON_STATS, ATK_SCALE, SKILL_FIELDS, SKILL_TRIGGERS, SKILL_ATTACKS, normalizeSummon, addSummon, summonDesc } from './summons.js';
import { ruleText } from './rules/ir.js';
import { bondEffectToRule } from './rules/presets.js';

/**
 * 常见的 OpenAI 兼容接口，仅用于帮助用户填写地址。模型名由用户填写（各家模型更新很快，编辑器不固定）。
 * 也可以把整段任务包复制到任意聊天 AI（包括网页版），不需要 key。
 */
export const AI_PRESETS = Object.freeze([
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '' },
  { id: 'ollama', label: '本机 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: '' },
  { id: 'custom', label: '其他 OpenAI 兼容接口', baseUrl: '', model: '' },
]);

export const AI_LIMITS = Object.freeze({ textMax: 4000, replyMax: 100_000, effects: 24, summons: 4, notes: 12, noteMax: 400 });

const pct = (v) => `${Math.round(v * 1000) / 10}%`;

/** 新召唤物的写法（两种 AI 任务共用）。fill：给召唤物填充弹药的效果或积木的叫法。 */
export function summonsDoc(fill) {
  const styles = Object.entries(ATTACK_STYLES).map(([k, s]) => `    - \`${k}\`：${s.label}`).join('\n');
  const sstats = Object.entries(SUMMON_STATS).map(([k, s]) => `    - \`${k}\`：${s.label}，${s.min}–${s.max}，默认 ${s.value}`).join('\n');
  const sfields = Object.entries(SKILL_FIELDS)
    .map(([k, f]) => `    - \`${k}\`：${f.label}，${f.pct ? `比例（1.5 表示 +150%），${f.min}–${f.max}` : `${f.min}–${f.max}`}，默认 ${f.value}`)
    .join('\n');
  const opts = (o) => Object.entries(o).map(([k, label]) => `\`${k}\`（${label}）`).join('、');
  return `- \`id\`：你起的名字，小写字母和数字，例如 \`s1\`，效果里用它引用
- \`name\`：中文名，最多 24 字
- \`style\`（攻击方式）：
${styles}
- \`stats\`：
${sstats}
- \`atkScale\`：可选，普通攻击的倍率（2 表示“攻击造成攻击力200%的伤害”），${ATK_SCALE.min}–${ATK_SCALE.max}，默认 1
- \`skill\`：可选，一个技能（不写就没有技能，只普通攻击或阻挡；\`wall\` 不能有技能）：
    - \`name\`：技能名，最多 24 字
    - \`kind\`：\`ammo\`（弹药型）或 \`duration\`（持续 \`duration\` 秒）。弹药型的召唤物有一条与技力条分开的弹药条：每次开启往弹药条装填 \`ammo\` 发，每次攻击消耗 \`perAttack\` 发，不够一次攻击时技能结束；没打完的弹药和技能外 ${fill} 填进来的弹药留在弹药条里，下次开启时与装填的弹药叠加；技能期间填进来的弹药让这次多打几次。“每次开启只能打一轮”就是 \`ammo\` 等于 \`perAttack\`、不加 ${fill}
    - \`trigger\`：技力满了以后什么时候开启：${opts(SKILL_TRIGGERS)}
    - \`attack\`：技能期间的攻击：${opts(SKILL_ATTACKS)}
${sfields}
- \`desc\`：可选，一句说明

召唤物的技能只有上面这些可调项，没有别的特殊能力。`;
}

/** 规则背景：AI 能做什么、不能做什么、数值界限、回答格式。只由编辑器的代码生成，与编辑器的能力保持一致。 */
export function rulesDoc() {
  const stats = Object.entries(BOND_STATS)
    .map(([k, s]) => `    - \`${k}\`：${s.label}，${s.pct ? `比例（0.15 表示 +15%），上限 ${s.max}（${pct(s.max)}）` : `数值，上限 ${s.max}`}`)
    .join('\n');
  const places = Object.entries(SUMMON_PLACES).map(([k, x]) => `\`${k}\`（${x.label}${x.hint ? `，${x.hint}` : ''}）`).join('、');
  return `# 卫戍协议编辑器：新盟约效果的规则

你在帮“卫戍协议：盟约”（明日方舟自走棋的同人网页复刻）的一个插件作者。作者用自己的话写了一个新盟约每一档的效果，你要把它翻译成编辑器能做的效果，并写平衡说明。编辑器会逐条检查你的回答，作者确认后才会生效。

## 游戏里的盟约

- 玩家把干员放上棋盘；一个盟约的成员凑够人数（例如 3 / 6）就激活对应的档位。
- 档位是叠加的：到了高档，低档的效果仍然生效。
- 计数方式：${COUNT_MODES.map((m) => m.label).join('；')}。
- 干员从商店买，分 1–6 阶，阶数越高越贵、越晚才容易买到。另外每名玩家有 ${DIY_SLOTS} 个“自选”位，可以放自选干员。所以一名玩家最多能凑出的不同成员 = 商店成员数 + min(${DIY_SLOTS}, 自选成员数)。
- 战斗是自动的；备战阶段是回合制，买卖干员、拿资金和装备。

## 能做的效果（只有这些）

每条效果都写 \`at\`：它属于哪一档，填这一档的人数（必须是这个盟约已有的人数档位之一）。

- \`stat\`：成员属性提升。战斗中这个盟约的成员（在场的）获得属性提升。字段 \`stat\`、\`value\`：
${stats}
- \`summon\`：战斗开始时，达到这一档的玩家在自己半场得到召唤物。字段 \`summon\`（召唤物 id，见下面）、\`count\`（1–3）、\`place\`（出现在哪里：${places}，默认 \`near\`）、\`atkPerLayer\`（盟约每有1层召唤物攻击力提升的比例，0–0.5，默认 0）、\`aspdPerLayer\`（每层攻击速度提升，0–20，默认 0）。
- \`ammoSummon\`：成员技能期间每消耗1发弹药（只对弹药型技能的成员有用），给召唤物填充弹药、回复技力。字段 \`summon\`、\`ammo\`（0–99 整数）、\`sp\`（0–50）。召唤物要另外有 \`summon\` 效果让它出场，并且有技能（填充弹药只对弹药型技能有用）。
- \`ammoGain\`：成员开启弹药型技能时，获得的弹药量提升（和官方拉特兰一样）。字段 \`base\`（基础比例，0–5，例如 0.05 表示 +5%）、\`perLayer\`（盟约每有1层再加的比例，0–1，例如 0.015）。
- \`ammoAtk\`：成员技能期间每消耗1发弹药，其他成员攻击力提升，持续到这名成员的技能结束。字段 \`value\`（每发的比例，0–1，例如 0.03）、\`cap\`（最多提升多少，0–20，0 表示不封顶）。
- \`coldWind\`：寒风。战斗中每隔 \`interval\` 秒（1–60），让全场敌人寒冷 \`duration\` 秒（大于 0，最多 30）；已经寒冷的敌人再次寒冷会冻结。
- \`funds\`：每回合开始时获得资金，\`value\` 是 1–99 的整数。
- \`income\`：每回合收入增加，\`value\` 是 1–99 的整数。
- \`layers\`：每回合开始时本盟约层数增加，\`value\` 1–99 整数。新盟约里目前没有别的效果会用到层数，除非作者明确要求，不要用。
- \`item\`：第 \`round\` 回合（≥1）开始时获得一件装备，\`item\` 是装备 id（只能用任务里列出的）。

## 召唤物

召唤物只能由 \`summon\` 效果放到场上。可以用任务里列出的、工程已有的召唤物（写它的 id），也可以在 \`summons\` 里新建：

${summonsDoc('`ammoSummon`')}

## 做不到的

上面没列的都做不到，例如：治疗、直接伤害、减速、眩晕、光环、成员的技能、只在某些条件下生效（如“血量低于一半时”）、随机效果、改商店、影响非成员或别的盟约、召唤物在上面的技能之外的特殊能力。
遇到做不到的部分：写进 \`unsupported\`，说清楚是作者原话的哪一部分；可以在 \`balance\` 里建议一个能做到的近似替代，但不要擅自把它放进 \`effects\`，除非作者的原话允许。

## 平衡说明（必须写）

\`balance\` 至少写 2 条，每条一句话，具体到数字：
- 风险：哪一档可能太强或太弱，和官方盟约比怎么样，有没有凑不齐人数的档位（看任务里的成员和编辑器的检查）。
- 建议：建议把哪个数加多少、减多少，或者加什么成员、改什么档位。成员和档位由作者决定，你只提建议，不要在回答里改。

## 回答的格式

只回答一个 JSON 对象，放在 \`\`\`json 代码块里，不要别的内容：

\`\`\`json
{
  "summary": "一句话说明你的方案",
  "effects": [
    { "at": 3, "kind": "stat", "stat": "atkPct", "value": 0.15 },
    { "at": 6, "kind": "summon", "summon": "s1", "count": 1 }
  ],
  "summons": [
    { "id": "s1", "name": "示例召唤物", "style": "wall", "stats": { "maxHp": 3000, "atk": 0, "def": 300, "res": 20, "blockCnt": 2, "bat": 1.2 } }
  ],
  "unsupported": ["作者原话里做不到的部分"],
  "balance": ["风险……", "建议……"]
}
\`\`\`

\`effects\` 是这个盟约完整的效果清单，会替换现在的效果。`;
}

/**
 * 本次任务：盟约的资料和用户的描述。
 * @param {{ bond: import('./bonds.js').NewBond, text: string,
 *   shop: { charId: string, name: string, tier: number }[], diy: { charId: string, name: string, hasTraitData: boolean }[],
 *   summons: import('./summons.js').NewSummon[], items: { id: string, name: string, tier?: number }[],
 *   officialBonds: { name: string, thresholds: number[], desc: string }[], warnings: string[], itemName?: (id: string) => string }} o
 */
export function bondTask({ bond, text, shop, diy, summons, items, officialBonds, warnings, itemName = (id) => id }) {
  const mode = COUNT_MODES.find((m) => m.id === bond.countMode)?.label ?? bond.countMode;
  const shopLine = shop.length ? shop.map((o) => `${o.name}（${o.tier} 阶）`).join('、') : '没有';
  const diyLine = diy.length ? diy.map((o) => `${o.name}${o.hasTraitData ? '' : '（拿不到属性提升）'}`).join('、') : '没有';
  const reach = shop.length + Math.min(DIY_SLOTS, diy.length);
  const summonName = (k) => summons.find((s) => s.key === k)?.name ?? k;
  const lines = [
    '## 这次的任务',
    '',
    `盟约“${bond.name || '（还没起名）'}”，${bond.isCore ? '核心' : '附加'}盟约。人数档位：${bond.thresholds.join(' / ') || '（还没有）'}。计数方式：${mode}。`,
    '',
    '成员：',
    `- 商店干员 ${shop.length} 名：${shopLine}`,
    `- 自选干员 ${diy.length} 名：${diyLine}`,
    `- 一名玩家最多能凑出 ${reach} 名不同成员。`,
    '',
    '编辑器的检查：',
    ...(warnings.length ? warnings.map((w) => `- ${w}`) : ['- 没有发现问题。']),
    '',
    '工程里已有的召唤物（可以直接用 id）：',
    ...(summons.length ? summons.map((s) => `- \`${s.key}\` ${s.name}：${summonDesc(s)}，生命 ${s.stats.maxHp}、攻击 ${s.stats.atk}、防御 ${s.stats.def}、法抗 ${s.stats.res}、阻挡 ${s.stats.blockCnt}`) : ['- 没有']),
    '',
    '现在的效果（会被你的方案整个替换）：',
    ...(bond.rules
      ? bond.rules.length ? bond.rules.map((r) => `- ${bond.thresholds[(r.tier ?? 1) - 1] ?? '?'} 人：${ruleText(r, { thisBond: bond.name || '本盟约', item: itemName, token: summonName })}`) : ['- 没有']
      : bond.effects.length ? bond.effects.map((e) => `- ${bond.thresholds[e.tier - 1] ?? '?'} 人：${effectText(e, itemName, summonName)}`) : ['- 没有']),
    '',
    '可以用的装备（id：名字）：',
    items.length ? items.map((i) => `${i.id}：${i.name}${i.tier ? `（${i.tier} 阶）` : ''}`).join('；') : '没有',
    '',
    '官方盟约参考（名字、档位、说明），用来比较强弱：',
    ...officialBonds.map((b) => `- ${b.name}（${b.thresholds.join('/')}）：${b.desc.replace(/\s+/g, ' ').slice(0, 240)}`),
    '',
    '作者写的效果：',
    '"""',
    String(text).slice(0, AI_LIMITS.textMax),
    '"""',
    '',
    '请按规则里的格式回答。',
  ];
  return lines.join('\n');
}

/** 完整的任务包（无 key 模式下复制给用户，粘贴到任意聊天 AI）。 */
export function taskPackage(task) {
  return `${rulesDoc()}\n\n${task}\n`;
}

/**
 * 从 AI 的回答中取出 JSON 对象：优先取 ```json 代码块，否则取第一个 { 到最后一个 }。
 * @returns {{ data: any } | { error: string }}
 */
export function parseReply(text) {
  const s = String(text ?? '').slice(0, AI_LIMITS.replyMax);
  if (!s.trim()) return { error: '回复是空的。' };
  const fenced = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1].trim()).filter((x) => x.startsWith('{'));
  const candidates = fenced.length ? fenced : s.includes('{') ? [s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)] : [];
  if (!candidates.length) return { error: '回复里找不到 JSON。请让 AI 按任务包最后的格式回答，或者把整段回复都粘贴进来。', noJson: true };
  for (const c of candidates) {
    try {
      const data = JSON.parse(c);
      if (data && typeof data === 'object' && !Array.isArray(data)) return { data };
    } catch {
      // 尝试下一个
    }
  }
  return { error: '回复里的 JSON 格式不对（可能被截断了）。请让 AI 重新回答，只回答一个完整的 JSON。' };
}

// ---- 多轮讨论 ----
// 一次讨论（thread）：AI 的第一个回答之后，作者的意见和 AI 的回答交替出现：[AI, 作者, AI, 作者, AI …]。
// 第一条“作者”消息（任务包）不保存：每次按工程的当前状态重新生成。作者的消息只保存原话，发送时再套上 followupText。

export const THREAD_LIMITS = Object.freeze({ messages: 13, replyMax: 20_000, feedbackMax: 2000, proseMax: 2000 });

/** AI 回答中 JSON 以外的文字（在讨论记录中显示）。 */
export function replyProse(text) {
  const s = String(text ?? '');
  let out = s.replace(/```[\s\S]*?(```|$)/g, ' ');
  if (out === s && s.includes('{') && s.lastIndexOf('}') > s.indexOf('{')) out = s.slice(0, s.indexOf('{')) + s.slice(s.lastIndexOf('}') + 1);
  return out.replace(/\n{3,}/g, '\n\n').trim().slice(0, THREAD_LIMITS.proseMax);
}

/** 回答中是否有 JSON（有则视为一版方案，没有则只是对话）。 */
export const replyHasJson = (text) => !parseReply(text).noJson;

/**
 * 浏览器传回的讨论：只保留 AI / 作者两种消息，必须从 AI 开始并交替出现，过长时截断。不符合时返回 null。
 * @returns {{ role: 'assistant'|'user', content: string }[] | null}
 */
export function cleanThread(v) {
  if (!Array.isArray(v) || !v.length) return null;
  const t = [];
  for (const [i, m] of v.entries()) {
    const role = i % 2 === 0 ? 'assistant' : 'user';
    if (!m || m.role !== role || typeof m.content !== 'string') return null;
    t.push({ role, content: m.content.slice(0, role === 'assistant' ? THREAD_LIMITS.replyMax : THREAD_LIMITS.feedbackMax) });
  }
  return trimThread(t);
}

/** 讨论过长时保留 AI 的第一个回答和最近几轮（去掉中间的整轮，保持交替）。 */
export function trimThread(t) {
  if (t.length <= THREAD_LIMITS.messages) return t;
  let tail = t.slice(-(THREAD_LIMITS.messages - 1));
  if (tail[0].role !== 'user') tail = tail.slice(1);
  return [t[0], ...tail];
}

/** 追加一轮：作者本次的意见（首次回答时可以为空）和 AI 的回答。 */
export function extendThread(thread, feedback, reply) {
  return trimThread([
    ...(thread ?? []),
    ...(feedback ? [{ role: 'user', content: String(feedback).slice(0, THREAD_LIMITS.feedbackMax) }] : []),
    { role: 'assistant', content: String(reply ?? '').slice(0, THREAD_LIMITS.replyMax) },
  ]);
}

/** 讨论记录（界面显示）：作者的原话、AI 的话，以及是否给出了方案。 */
export function threadView(t) {
  return (t ?? []).map((m) => (m.role === 'user'
    ? { who: 'me', text: m.content }
    : { who: 'ai', text: replyProse(m.content), plan: replyHasJson(m.content) }));
}

const FORMAT_HINT = {
  bond: '一个 ```json 代码块，包含 summary、effects、summons、unsupported、balance，effects 是完整的效果清单',
  blocks: '一个 ```json 代码块，包含 rules、summons、unsupported、balance，rules 是所有行完整的翻译',
};

/**
 * 作者的一条意见，接续上一版（发送给 AI 的形式）。
 * @param {string} feedback 作者的原话
 * @param {{ kind: 'bond'|'blocks', last?: string }} o last：AI 最近一次给出结果的回答
 */
export function followupText(feedback, { kind, last = '' }) {
  const got = last ? parseReply(last) : { noJson: true };
  const prev = 'data' in got
    ? ['上一版（你最近给的结果）：', '```json', JSON.stringify(got.data, null, 1).slice(0, THREAD_LIMITS.replyMax), '```', '']
    : [];
  return [
    '## 作者的意见（接着上面说）',
    '',
    ...prev,
    '作者说：',
    '"""',
    String(feedback ?? '').slice(0, THREAD_LIMITS.feedbackMax),
    '"""',
    '',
    '如果作者在提问或者想先商量，用几句话直接回答，不用写 JSON。',
    `如果要改，按规则里的格式回答改好以后的**完整**结果：${FORMAT_HINT[kind] ?? FORMAT_HINT.bond}，不要只写改了的部分；代码块外面可以用一两句话说明改了什么。`,
  ].join('\n');
}

/**
 * 直接调用接口时的消息：先是任务，然后是整段讨论，最后是作者本次的意见（规则背景放在 system 中）。
 */
export function threadMessages(task, thread, feedback, kind) {
  const msgs = [{ role: 'user', content: task }];
  let last = '';
  for (const m of thread) {
    if (m.role === 'assistant') {
      msgs.push({ role: 'assistant', content: m.content });
      // “上一版”为最近一次给出结果的回答（AI 中间可能只是对话）
      if (replyHasJson(m.content)) last = m.content;
    } else msgs.push({ role: 'user', content: followupText(m.content, { kind, last }) });
  }
  msgs.push({ role: 'user', content: followupText(feedback, { kind, last }) });
  return msgs;
}

/** 复制给聊天 AI 的追问；full：开启新对话时使用，前面带上规则背景、任务和之前的意见。 */
export function followupPackage({ doc, task, thread, feedback, kind, full = false }) {
  const last = [...thread].reverse().find((m) => m.role === 'assistant' && replyHasJson(m.content))?.content ?? '';
  const now = followupText(feedback, { kind, last });
  if (!full) return `${now}\n`;
  const said = thread.filter((m) => m.role === 'user').map((m) => `- ${m.content.replace(/\s+/g, ' ')}`);
  return [doc, '', task, '', ...(said.length ? ['## 之前作者说过的意见', '', ...said, ''] : []), now, ''].join('\n');
}

export const strList = (v, max = AI_LIMITS.notes) =>
  (Array.isArray(v) ? v : [])
    .filter((x) => typeof x === 'string' && x.trim())
    .slice(0, max)
    .map((x) => x.trim().slice(0, AI_LIMITS.noteMax));

/**
 * 检查 AI 新建的召唤物（写法见 summonsDoc）。ref 为 AI 起的 id，效果中用它引用。
 * @param {any} raw @returns {{ summons: any[], problems: string[] }}
 */
export function readNewSummons(raw) {
  const problems = [];
  const newSummons = [];
  const rawSummons = Array.isArray(raw) ? raw : [];
  if (rawSummons.length > AI_LIMITS.summons) problems.push(`一次最多新建 ${AI_LIMITS.summons} 个召唤物。`);
  for (const [i, s] of rawSummons.slice(0, AI_LIMITS.summons).entries()) {
    const ref = String(s?.id ?? '');
    if (!/^[a-z0-9]{1,12}$/.test(ref)) {
      problems.push(`第 ${i + 1} 个新召唤物的 id“${ref}”不对：只能用小写字母和数字。`);
      continue;
    }
    if (newSummons.some((x) => x.ref === ref)) problems.push(`新召唤物的 id“${ref}”重复了。`);
    if (!ATTACK_STYLES[s.style]) problems.push(`召唤物“${s.name ?? ref}”的攻击方式“${s.style}”不认识。`);
    for (const [k, def] of Object.entries(SUMMON_STATS)) {
      const v = s.stats?.[k];
      if (v !== undefined && !(Number(v) >= def.min && Number(v) <= def.max)) problems.push(`召唤物“${s.name ?? ref}”的${def.label} ${v} 超出了 ${def.min}–${def.max}。`);
    }
    if (s.atkScale !== undefined && !(Number(s.atkScale) >= ATK_SCALE.min && Number(s.atkScale) <= ATK_SCALE.max)) problems.push(`召唤物“${s.name ?? ref}”的普通攻击倍率 ${s.atkScale} 超出了 ${ATK_SCALE.min}–${ATK_SCALE.max}。`);
    if (s.skill != null) {
      if (typeof s.skill !== 'object') problems.push(`召唤物“${s.name ?? ref}”的技能要写成一个对象。`);
      else {
        for (const [k, def] of Object.entries(SKILL_FIELDS)) {
          const v = s.skill[k];
          if (v !== undefined && !(Number(v) >= def.min && Number(v) <= def.max)) problems.push(`召唤物“${s.name ?? ref}”技能的${def.label} ${v} 超出了 ${def.min}–${def.max}。`);
        }
        if (s.skill.kind !== undefined && !['ammo', 'duration'].includes(s.skill.kind)) problems.push(`召唤物“${s.name ?? ref}”技能的类型“${s.skill.kind}”不认识。`);
        if (s.skill.trigger !== undefined && !SKILL_TRIGGERS[s.skill.trigger]) problems.push(`召唤物“${s.name ?? ref}”技能的开启条件“${s.skill.trigger}”不认识。`);
        if (s.skill.attack !== undefined && !SKILL_ATTACKS[s.skill.attack]) problems.push(`召唤物“${s.name ?? ref}”技能的攻击“${s.skill.attack}”不认识。`);
      }
    }
    const norm = normalizeSummon({ key: 'tmp', name: s.name, desc: s.desc ?? '', style: s.style, stats: s.stats ?? {}, atkScale: s.atkScale, skill: s.skill, look: null });
    if (!norm.name.trim()) problems.push(`第 ${i + 1} 个新召唤物没有名字。`);
    if (norm.skill && !norm.skill.name.trim()) norm.skill.name = '技能';
    newSummons.push({ ref, name: norm.name, desc: norm.desc, style: norm.style, stats: norm.stats, atkScale: norm.atkScale, skill: norm.skill });
  }
  return { summons: newSummons, problems };
}

/**
 * 检查 AI 的回答，整理为待批准的提案。problems 不为空时不能放入待批准区。
 * @param {any} data parseReply 取出的对象
 * @param {{ bond: import('./bonds.js').NewBond, summons: import('./summons.js').NewSummon[], checkCtx: any }} ctx
 *   checkCtx：checkBond 所需的资料（chess、diy、units、items、officialNames）
 */
export function checkReply(data, { bond, summons, checkCtx }) {
  const problems = [];
  const { summons: newSummons, problems: summonProblems } = readNewSummons(data.summons);
  problems.push(...summonProblems);
  // 效果
  const rawEffects = Array.isArray(data.effects) ? data.effects : null;
  if (!rawEffects) problems.push('回复里没有 effects（效果清单）。');
  const effects = [];
  for (const [i, e] of (rawEffects ?? []).slice(0, AI_LIMITS.effects).entries()) {
    const where = `第 ${i + 1} 条效果`;
    if (!e || !EFFECT_KINDS[e.kind]) {
      problems.push(`${where}的种类“${e?.kind}”编辑器做不到。`);
      continue;
    }
    const tier = bond.thresholds.indexOf(Number(e.at)) + 1;
    if (!tier) {
      problems.push(`${where}写在 ${e.at} 人档，但这个盟约的档位是 ${bond.thresholds.join(' / ')}。`);
      continue;
    }
    const eff = { ...e, id: `e${i + 1}`, tier };
    delete eff.at;
    if (e.kind === 'stat' && !BOND_STATS[e.stat]) problems.push(`${where}的属性“${e.stat}”不认识。`);
    if (e.kind === 'summon' || e.kind === 'ammoSummon') {
      const ref = String(e.summon ?? '');
      if (newSummons.some((s) => s.ref === ref)) eff.newSummon = ref;
      else if (!summons.some((s) => s.key === ref)) problems.push(`${where}用的召唤物“${ref}”不存在：既不是新建的，也不是工程里已有的。`);
    }
    effects.push(eff);
  }
  if (rawEffects && rawEffects.length > AI_LIMITS.effects) problems.push(`效果最多 ${AI_LIMITS.effects} 条。`);
  const balance = strList(data.balance);
  if (!balance.length) problems.push('回复里没有平衡说明（balance）。每个方案都必须写风险和建议。');

  // 把方案应用到盟约的副本上，用与界面相同的检查再验证一遍
  const temp = newSummons.map((s, i) => ({ ...s, key: `zz${i}` }));
  // 去掉 rules：检查只看方案中的 effects（接受时再转换为积木）
  const candidate = normalizeBond({ ...bond, rules: undefined, effects: effects.map((e) => (e.newSummon ? { ...e, summon: temp[newSummons.findIndex((s) => s.ref === e.newSummon)].key } : e)) });
  const spawned = new Set([...(checkCtx.spawned ?? []), ...candidate.effects.filter((e) => e.kind === 'summon').map((e) => e.summon)]);
  const check = checkBond(candidate, { ...checkCtx, summons: [...summons, ...temp], spawned });
  for (const p of check.problems) if (p.section === 'effects') problems.push(p.message);
  const normalized = candidate.effects.map((e, i) => (effects[i]?.newSummon ? { ...e, summon: '', newSummon: effects[i].newSummon } : e));
  return {
    problems: [...new Set(problems)],
    proposal: {
      kind: 'bondEffects',
      bondKey: bond.key,
      summary: typeof data.summary === 'string' ? data.summary.trim().slice(0, AI_LIMITS.noteMax) : '',
      effects: normalized,
      summons: newSummons,
      unsupported: strList(data.unsupported),
      balance,
      // 编辑器自行发现的问题（与 AI 的说明无关）：人数不足等，界面上可以跳转修改
      editorNotes: check.warnings.map((w) => ({ section: w.section, message: w.message })),
    },
  };
}

/**
 * 接受提案：新建召唤物，替换盟约的效果。
 * @param {any} project
 * @param {ReturnType<typeof checkReply>['proposal']} proposal
 */
export function applyProposal(project, proposal) {
  if (!(project.bonds ?? []).some((b) => b.key === proposal.bondKey)) throw new Error('这个提案对应的盟约已经删掉了。');
  let p = project;
  const keyOf = {};
  for (const s of proposal.summons) {
    const out = addSummon(p, { name: s.name, desc: s.desc, style: s.style, stats: s.stats, atkScale: s.atkScale ?? 1, skill: s.skill ?? null });
    p = out.project;
    keyOf[s.ref] = out.summon.key;
  }
  const effects = proposal.effects.map(({ newSummon, ...e }) => (newSummon ? { ...e, summon: keyOf[newSummon] } : e));
  // 编辑界面使用积木：方案转换为积木保存（effects 留空，导出只使用积木）
  return updateBond(p, proposal.bondKey, { effects: [], rules: effects.map(bondEffectToRule).filter(Boolean) });
}

/** 提案中每条效果的白话（供界面和待批准区使用）。 */
export function proposalLines(proposal, bond, { itemName = (id) => id, summonName = (k) => k } = {}) {
  const newName = (ref) => proposal.summons.find((s) => s.ref === ref)?.name ?? ref;
  return proposal.effects.map((e) => ({
    at: bond?.thresholds[e.tier - 1] ?? null,
    text: effectText(e, itemName, (k) => (e.newSummon ? `${newName(e.newSummon)}（新建）` : summonName(k))),
  }));
}
