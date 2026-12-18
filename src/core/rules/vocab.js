// 原子词表：一条效果 = “当…时”（触发）+“如果…”（条件）+“对谁”（对象）+“做什么”（动作）+“多少”（数值）。
// 盟约、官方盟约的新效果、干员特质、策略都使用同一套积木（浏览器和服务器共用，纯数据）。
//
// 词表的范围（2026-12-09 确定）：能表达所有官方盟约、特质、策略的效果，以及拉特兰测试用例。
// 每块积木注明在原版中的运行方式（run）：
//   script  由编辑器生成的沙箱脚本运行（战斗解释器 / 备战解释器，见 run.js）
//   dsl     原版的 DSL 即可运行（开销更小，导出时优先）
//   official 只有照搬官方的那一条才能运行（官方特质、官方策略的效果；可以改数字，不能移到别处）
// 一块积木在某个挂载点无法运行时，编辑器会标出，导出时报告问题，不会静默丢弃。
//
// 参数类型（params 的 type）：
//   int / num / pct（百分数，存为小数）/ sec（秒）/ bond（盟约 id，'this' 为本盟约）/ item / chess / token（工程中的召唤物 key）
//   stat / status / dmg / place / enum（options）/ who（对象）/ value（数值表达式，见下方 VALUE）
//   enum 的选项可以写成 { label, side }：side 表示这个选项只能用在战斗里或备战阶段（检查时报问题）
//   when：{ 参数: 值 } 只有满足时才有这个参数（积木上才显示）
//   many：bond / chess / status 可以选几个，个数上限见 MANY_MAX。bond、chess 存为数组；
//         status 一个时存为字符串，几个时存为数组（表示其中任意一种，例如“沉睡或晕眩”）
//   extra：bond 除了具体的盟约还能选的写法 { 值: 说明 }，例如“当前人数最多的盟约”，由处理器解释
//   side：这个参数只在战斗里或备战阶段有意义（同时能用在两边的积木，另一边的效果里不显示）
//   pct：value 类型的数值按百分数显示（“提升至150%”）
//
// 积木的句子（text）通常是一个字符串，{参数} 处填参数；同一块积木按某个参数换说法时写成
//   { by: '参数', 值1: '句子1', 值2: '句子2', '*': 其他值的句子 }，用 textOf() 取出当前的句子。
//
// 合并积木：意思相近的积木合成一块，用参数区分（例如“第几回合 / 从第几回合起 / 每几个回合”），积木盒里不必一块块找。
// 旧工程中合并前的写法由 ir.js 的 LEGACY 换成现在的写法。

/** 积木当前的句子（见文件开头）。 */
export function textOf(def, obj = {}) {
  const t = def?.text;
  if (!t || typeof t === 'string') return t ?? '';
  return t[obj[t.by]] ?? (obj[t.by] != null ? t['*'] : undefined) ?? t[def.params?.[t.by]?.def] ?? t['*'] ?? '';
}

/** many 的参数最多选几个。 */
export const MANY_MAX = Object.freeze({ bond: 4, chess: 6, item: 6, status: 3 });

/** 参数的 when 是否满足（值可以是几个中的一个）。 */
export const whenOk = (def, obj) => !def?.when || Object.entries(def.when).every(([k, v]) => [v].flat().includes(obj?.[k]));

/** enum 选项的文字和可用阶段（选项可以是字符串或 { label, side }）。 */
export const optionLabel = (o) => (typeof o === 'string' ? o : o?.label ?? '');
/** enum 选项在白话里的写法：有 text 时用 text（可以带参数），否则用 label。 */
export const optionText = (o) => (typeof o === 'string' ? o : o?.text ?? o?.label ?? '');
export const optionSide = (o) => (typeof o === 'string' ? 'both' : o?.side ?? 'both');

/** 挂载点：效果所在的位置。 */
export const ATTACH = Object.freeze({
  bond: { label: '新盟约的档位' },
  addon: { label: '官方盟约的档位' },
  trait: { label: '干员特质' },
  band: { label: '策略' },
});

/**
 * 积木盒的分类：积木的 cat 是这里的键，积木盒按这里的顺序分组显示。
 * 积木多了以后靠分类和搜索查找；新增积木时放进最贴近的一类，不要为一两块积木另开一类。
 */
export const CATEGORIES = Object.freeze({
  when: { flow: '战斗流程', act: '干员行动', hurt: '受伤和击倒', enemy: '敌人和异常状态', round: '回合', ops: '获得和售出干员', shop: '调度中心和资金', layers: '盟约层数' },
  if: { bond: '盟约', round: '回合', shop: '调度中心和购买', unit: '单位的状态', board: '场上和整备区', limit: '概率和次数' },
  do: { stat: '属性', fight: '伤害和状态', support: '回复和支援', summon: '弹药和召唤物', layers: '盟约层数', funds: '资金', gain: '获得干员和装备', shop: '调度中心', price: '价格', ops: '晋升和触发特质', other: '其他' },
});

// ---- 对象（谁） ----------------------------------------------------------------------------------------------

/**
 * 对象：动作作用的对象，或者触发者。side：battle 为战斗中的单位；prep 为备战阶段的棋子。
 * subject：能否作为触发者，以及触发者是哪一方：'ally' 我方单位，'enemy' 敌人（“攻击范围内的敌人被击倒时”），
 *   'both' 两方都可以（“范围内有敌人或干员进入沉睡时”）。
 * subjectSide：只在这个阶段能作为触发者（默认与 side 相同）。
 * byBond：战斗中可以只算某几个盟约的干员（积木的 whoBond，属于其中任意一个就算），{bond} 处为盟约名，例如“周围8格的【阿戈尔】干员”。
 * 触发能选的触发者见 subjectWho()。
 */
export const WHO = Object.freeze({
  self: { label: '本干员', side: 'both', subject: 'ally', hint: '特质的主人；盟约里是触发效果的那名干员' },
  members: { label: '本盟约干员', side: 'both', subject: 'ally' },
  otherMembers: { label: '其他本盟约干员', side: 'battle' },
  allies: { label: '所有我方干员', side: 'both', subject: 'ally', byBond: '所有{bond}干员' },
  ground: { label: '我方地面干员', side: 'battle', subject: 'ally', byBond: '{bond}地面干员' },
  ranged: { label: '我方远程干员', side: 'battle', subject: 'ally', byBond: '{bond}远程干员' },
  elite: { label: '我方精锐干员', side: 'both', subject: 'ally', byBond: '{bond}精锐干员' },
  nonElite: { label: '我方非精锐干员', side: 'battle', subject: 'ally', byBond: '{bond}非精锐干员' },
  equipped: { label: '携带装备的我方干员', side: 'battle', subject: 'ally', byBond: '携带装备的{bond}干员' },
  around4: { label: '周围4格的我方干员', side: 'battle', subject: 'ally', byBond: '周围4格的{bond}干员', hint: '作为触发者时看本干员周围；作为动作的对象时看触发者周围' },
  around8: { label: '周围8格的我方干员', side: 'battle', subject: 'ally', byBond: '周围8格的{bond}干员', hint: '作为触发者时看本干员周围；作为动作的对象时看触发者周围' },
  front: { label: '身前一格的干员', side: 'both', subject: 'ally', subjectSide: 'battle', byBond: '身前一格的{bond}干员', hint: '作为触发者时看本干员身前；作为动作的对象时看触发者身前' },
  behind: { label: '身后一格的干员', side: 'both', subject: 'ally', subjectSide: 'battle', byBond: '身后一格的{bond}干员', hint: '作为触发者时看本干员身后；作为动作的对象时看触发者身后' },
  selfFront: { label: '自身和身前一格的干员', side: 'battle', byBond: '自身和身前一格的{bond}干员' },
  selfBehind: { label: '自身和身后一格的干员', side: 'battle', byBond: '自身和身后一格的{bond}干员' },
  selfAround4: { label: '自身和周围4格的干员', side: 'battle', subject: 'ally', byBond: '自身和周围4格的{bond}干员', hint: '作为触发者时看本干员和周围；作为动作的对象时看触发者和周围' },
  selfAround8: { label: '自身和周围8格的干员', side: 'battle', byBond: '自身和周围8格的{bond}干员' },
  rightCol: {
    label: '最右边一列的我方干员', side: 'battle', subject: 'ally',
    hint: '战斗开始时本方棋盘最靠右的一列（镜像的一方为最靠左），之后不再变化。按场上所有单位（包括召唤物）的位置找这一列，只有其中的干员算',
  },
  sameName: { label: '场上有同名干员的我方干员', side: 'battle', hint: '同一名干员的普通和精锐状态也算同名' },
  around4One: { label: '周围4格随机1名有技能的干员', side: 'battle', hint: '在技能不是被动的干员中随机选1名；看触发者周围' },
  units: { label: '我方所有单位（包括召唤物）', side: 'battle' },
  sameBond: { label: '场上其他与本干员有相同盟约的干员', side: 'battle', hint: '看触发者（没有触发者时为规则的主人）的盟约' },
  rowEnd: { label: '同一行最右边的干员', side: 'battle', byBond: '同一行最右边的{bond}干员', hint: '规则主人所在的一行中最靠右的一名干员（以本方棋盘的方向为准）；作为动作的对象时看触发者所在的一行' },
  alliesInRange: { label: '攻击范围内的我方干员', side: 'battle', subject: 'ally', byBond: '攻击范围内的{bond}干员', hint: '作为触发者时看本干员的攻击范围（盟约为任意一名本盟约干员）；作为动作的对象时看触发者的攻击范围' },
  target: { label: '目标敌人', side: 'battle', hint: '被攻击、被击中的敌人' },
  targets: { label: '这次攻击的所有目标', side: 'battle', hint: '只在“攻击时”有效：同时攻击几个敌人时每个都算' },
  source: { label: '伤害来源', side: 'battle' },
  enemies: { label: '所有敌人', side: 'battle', subject: 'enemy' },
  enemiesInRange: { label: '攻击范围内的敌人', side: 'battle', subject: 'enemy', hint: '作为触发者时看本干员的攻击范围（盟约为任意一名本盟约干员）；作为动作的对象时看触发者的攻击范围' },
  enemiesAround: { label: '周围的敌人', side: 'battle', subject: 'enemy', hint: '作为触发者时看本干员周围8格；作为动作的对象时看目标或触发者周围' },
  enemiesAround12: { label: '周围12格的敌人', side: 'battle', subject: 'enemy', hint: '上下左右两格以内（共12格）。作为触发者时看本干员周围；作为动作的对象时看触发者周围' },
  unitsInRange: { label: '攻击范围内的敌人和干员', side: 'battle', subject: 'both', hint: '作为触发者时看本干员的攻击范围（盟约为任意一名本盟约干员）；作为动作的对象时看触发者的攻击范围' },
  unitsAround8: { label: '周围8格的敌人和干员', side: 'battle', subject: 'both', hint: '作为触发者时看本干员周围；作为动作的对象时看触发者周围' },
  summons: { label: '召唤物', side: 'battle', subject: 'ally', param: 'token' },
  bench: { label: '整备区的干员', side: 'prep' },
});

/**
 * 授予特质：战斗中的一条效果可以交给其他干员，由他们作为效果里的“本干员”（官方的“使身前一格干员获得特质“…””）。
 * 规则的 grant 为 { who, whoBond? }，who 只能是这里列出的对象；以规则原本的主人为准选出，战斗中随站位实时变化。
 */
export const GRANT = Object.freeze({
  text: '使{who}获得这条特质',
  who: Object.freeze(['front', 'behind', 'selfFront', 'selfBehind', 'selfAround4', 'around4', 'around8', 'rowEnd', 'alliesInRange', 'allies', 'members', 'ground', 'ranged', 'elite']),
  def: 'front',
});

/** 敌人的种类（原版敌人数据的 tags）。 */
export const ENEMY_KINDS = Object.freeze({ seamonster: '海怪', drone: '无人机', sarkaz: '萨卡兹', infection: '感染生物', machine: '机械', collapsal: '坍缩体' });

// ---- 触发（当…时） ---------------------------------------------------------------------------------------------

/**
 * text：积木上的文字，{who} {sec} {n} {status} 替换为参数。side：battle / prep。
 * who：需要选择触发者（默认值）。subjects：能选哪些触发者，对应 WHO 的 subject：'ally'（默认）、'enemy'、'both'
 *   或其中几个（数组）；'any' 为所有能当触发者的对象。run：见文件开头。
 * every：效果的次数限制设为“每 N 次生效一次”（limit.every）时的读法，{every} 为 N；没有时在说明后面注明“每N次生效1次”。
 * acts：后面只能接这几种动作（检查时报问题）。pure：运行时不能改计数、不能随机（原版 onPrice），条件“第一次”“概率”不能用。
 */
export const TRIGGERS = Object.freeze({
  // 战斗
  always: { cat: 'flow', side: 'battle', text: '一直', run: ['dsl', 'script'], hint: '常驻效果：上场就有' },
  battleStart: { cat: 'flow', side: 'battle', text: '战斗开始时', run: ['dsl', 'script'] },
  deploy: { cat: 'act', side: 'battle', text: '{who}部署时', every: '{who}每部署{every}次时', who: 'members', run: ['dsl', 'script'] },
  every: { cat: 'flow', side: 'battle', text: '战斗中每{sec}秒', params: { sec: { type: 'sec', min: 0.5, max: 300, def: 10 } }, run: ['dsl', 'script'] },
  attack: { cat: 'act', side: 'battle', text: '{who}攻击时', every: '{who}每攻击{every}次时', who: 'members', run: ['dsl', 'script'] },
  hitDealt: { cat: 'act', side: 'battle', text: '{who}造成伤害时', every: '{who}每造成{every}次伤害时', who: 'members', run: ['dsl', 'script'] },
  hitTaken: { cat: 'hurt', side: 'battle', text: '{who}受到伤害时', every: '{who}每受到{every}次伤害时', who: 'members', run: ['dsl', 'script'] },
  kill: {
    cat: 'hurt', side: 'battle', text: '{who}击倒{victim}时', every: '{who}每击倒{every}名{victim}时', who: 'members', run: ['dsl', 'script'],
    params: { victim: { type: 'enum', options: { enemy: '敌人', unit: '单位' }, def: 'enemy', hint: '单位：敌人和我方干员都算' } },
  },
  death: {
    cat: 'hurt', side: 'battle', text: { by: 'swap', no: '{who}被击倒时', yes: '{who}被击倒或与替身切换时' }, every: '{who}每被击倒{every}次时', who: 'members', subjects: 'any', run: ['script'],
    params: { swap: { type: 'enum', options: { no: '只算被击倒', yes: '也算与替身切换' }, def: 'no', hint: '有替身的干员在本体和替身之间切换时也触发（两个方向都算）' } },
  },
  skillStart: { cat: 'act', side: 'battle', text: '{who}开启技能时', every: '{who}每开启{every}次技能时', who: 'members', run: ['dsl', 'script'] },
  skillEnd: { cat: 'act', side: 'battle', text: '{who}技能结束时', every: '{who}每结束{every}次技能时', who: 'members', run: ['dsl', 'script'], hint: '被击倒而结束的不算' },
  beforeHit: {
    cat: 'act', side: 'battle', text: '{who}即将对敌人造成伤害时', who: 'members', run: ['script'],
    hint: '在伤害结算之前，可以用动作“这次伤害提升”改变这次的伤害；持续伤害和元素损伤不算',
  },
  ammoUsed: { cat: 'act', side: 'battle', text: '{who}每消耗1发弹药时', every: '{who}每消耗{every}发弹药时', who: 'members', run: ['script'] },
  hpBelow: { cat: 'hurt', side: 'battle', text: '{who}生命值低于{p}时', who: 'self', params: { p: { type: 'pct', min: 0.01, max: 1, def: 0.5 } }, run: ['dsl', 'script'] },
  enemyStatus: {
    cat: 'enemy', side: 'battle', text: '{who}陷入{status}时', who: 'enemiesInRange', subjects: ['enemy', 'both'], run: ['script'],
    params: { status: { type: 'status', def: 'freeze', many: true, hint: '选几种时陷入其中任意一种都算' } },
  },
  layerGain: {
    cat: 'layers', side: 'battle', text: { by: 'from', trait: '{who}因特质提升盟约层数时', traitItem: '{who}因特质或装备提升盟约层数时' }, who: 'front', run: ['script'],
    params: { from: { type: 'enum', options: { trait: '特质', traitItem: '特质和装备' }, def: 'trait' } },
    hint: '官方特质和编辑器做的特质都算。可以用动作“这次提升的层数”改变加的层数，多加的不计入那条特质的叠层上限',
  },
  elementBurst: { cat: 'enemy', side: 'battle', text: '{who}触发元素爆发时', who: 'enemiesAround', subjects: 'enemy', run: ['script'] },
  // 备战
  roundStart: { cat: 'round', side: 'prep', text: '每回合开始时', run: ['dsl', 'script'] },
  income: { cat: 'round', side: 'prep', text: '结算收入时', run: ['dsl', 'script'] },
  prepStart: { cat: 'round', side: 'prep', text: '进入休整期时', run: ['official', 'script'] },
  prepEnd: { cat: 'round', side: 'prep', text: '休整期结束时', run: ['official', 'script'] },
  gain: { cat: 'ops', side: 'prep', text: '获得{who}时', who: 'self', run: ['official', 'dsl', 'script'] },
  sold: { cat: 'ops', side: 'prep', text: '售出{who}时', who: 'self', run: ['official', 'dsl', 'script'] },
  buy: { cat: 'ops', side: 'prep', text: '购买{who}时', every: '每购买{every}名{who}时', who: 'members', run: ['dsl', 'script'] },
  place: { cat: 'ops', side: 'prep', text: '把{who}放上场时', who: 'self', run: ['dsl'], hint: '休整期里从手里放到棋盘上' },
  refresh: { cat: 'shop', side: 'prep', text: '刷新调度中心时', every: '每刷新{every}次调度中心时', run: ['dsl', 'script'] },
  levelUp: { cat: 'shop', side: 'prep', text: '调度中心升级时', run: ['dsl', 'script'] },
  pricing: {
    cat: 'shop', side: 'prep', text: '调度中心计算购买价格时', run: ['script'], acts: ['price'], pure: true,
    hint: '每次显示和购买时都会重新计算，条件按当时的情况判断。只能接“购买价格”；不能用“第一次”和“概率”',
  },
  merge: { cat: 'ops', side: 'prep', text: '合成精锐时', every: '每合成{every}次精锐时', run: ['dsl', 'script'] },
  itemMerge: { cat: 'ops', side: 'prep', text: '装备合并进阶时', every: '每合并进阶{every}次装备时', run: ['script'] },
  spend: { cat: 'shop', side: 'prep', text: '每花费{n}资金时', params: { n: { type: 'int', min: 1, max: 999, def: 20 } }, run: ['script'] },
  battleEnd: { cat: 'round', side: 'prep', text: '战斗结束时', run: ['dsl', 'script'] },
  layersEvery: { cat: 'layers', side: 'prep', text: '{bond}每叠加{n}层时', params: { bond: { type: 'bond', def: 'this' }, n: { type: 'int', min: 1, max: 999, def: 10 } }, run: ['script'] },
  layersReach: { cat: 'layers', side: 'prep', text: '{bond}首次达到{n}层时', params: { bond: { type: 'bond', def: 'this' }, n: { type: 'int', min: 1, max: 999, def: 50 } }, run: ['script'] },
});

/** 该触发能选的触发者（WHO 的键）：触发者的一方和阶段都要对得上。 */
export function subjectWho(t) {
  const tdef = TRIGGERS[t];
  if (!tdef?.who) return [];
  const want = [tdef.subjects ?? 'ally'].flat();
  return Object.keys(WHO).filter((k) => {
    const w = WHO[k];
    const side = w.subjectSide ?? w.side;
    return !!w.subject && (side === 'both' || side === tdef.side) && (want.includes('any') || want.includes(w.subject));
  });
}

// ---- 条件（如果…） ---------------------------------------------------------------------------------------------

export const CONDITIONS = Object.freeze({
  tier: { cat: 'bond', text: '本盟约达到第{n}档', params: { n: { type: 'int', min: 1, max: 16, def: 1 } }, side: 'both', run: ['dsl', 'script'] },
  layers: { cat: 'bond', text: '{bond}层数至少{n}', params: { bond: { type: 'bond', def: 'this' }, n: { type: 'int', min: 1, max: 999, def: 40 } }, side: 'both', run: ['script'] },
  active: { cat: 'bond', text: '{bond}已激活', params: { bond: { type: 'bond', def: 'this' } }, side: 'both', run: ['dsl', 'script'] },
  memberOf: {
    cat: 'bond', text: '这名干员属于{bond}', side: 'prep', run: ['script'], params: { bond: { type: 'bond', def: 'this', many: true } },
    hint: '购买、获得、售出、合成或计算价格的这名干员属于其中任意一个盟约就算（已激活的【调和】干员算核心盟约）；战斗中在对象上选“只算某几个盟约”',
  },
  activeBonds: {
    cat: 'bond', text: '已激活的盟约{cmp}{n}种', side: 'both', run: ['script'],
    params: { cmp: { type: 'enum', options: { least: '至少', only: '只有' }, def: 'least' }, n: { type: 'int', min: 1, max: 20, def: 3 } },
  },
  round: {
    cat: 'round', side: 'prep', run: ['dsl', 'script'], hint: '“第几回合”可以走原版 DSL；另外两种由备战解释器判断',
    text: { by: 'mode', at: '第{n}回合', from: '第{n}回合起', every: '每{n}个回合（从第{from}回合起）', odd: '当前为奇数回合', even: '当前为偶数回合' },
    params: {
      mode: { type: 'enum', options: { at: '只在这一回合', from: '从这一回合起', every: '每隔几个回合', odd: '奇数回合', even: '偶数回合' }, def: 'at' },
      n: { type: 'int', min: 1, max: 99, def: 1, when: { mode: ['at', 'from', 'every'] } }, from: { type: 'int', min: 1, max: 99, def: 2, when: { mode: 'every' } },
    },
  },
  shopLevel: {
    cat: 'shop', side: 'prep', run: ['script'],
    text: { by: 'mode', at: '调度中心等级为{n}', from: '调度中心等级至少为{n}', even: '调度中心等级为偶数' },
    params: { mode: { type: 'enum', options: { at: '为', from: '至少为', even: '为偶数' }, def: 'at' }, n: { type: 'int', min: 1, max: 6, def: 2, when: { mode: ['at', 'from'] } } },
  },
  roundCount: {
    cat: 'shop', side: 'prep', run: ['script'], hint: '包括触发这次效果的这一次',
    text: { by: 'what', refreshes: '本回合刷新调度中心至少{n}次', buys: '本回合购买至少{n}次', gainedChess: '本回合获得干员至少{n}名', spent: '本回合花费至少{n}资金' },
    params: { what: { type: 'enum', options: { refreshes: '刷新调度中心', buys: '购买', gainedChess: '获得干员', spent: '花费资金' }, def: 'refreshes' }, n: { type: 'int', min: 1, max: 999, def: 1 } },
  },
  firstBuy: {
    cat: 'shop', side: 'prep', text: '本回合尚未购买过{bond}干员', run: ['script'], params: { bond: { type: 'bond', def: 'this' } },
    hint: '用在“调度中心计算购买价格时”：每回合购买的第一名某盟约干员（“每回合购买的首名【谢拉格】干员消耗资金为1”）',
  },
  difficulty: {
    cat: 'round', text: '当前为{level}', side: 'battle', run: ['script'],
    params: { level: { type: 'enum', options: { FUNNY: '标准模拟', NORMAL: '险境模拟', HARD: '绝境模拟', ABYSS: '终极模拟', TRAINING: '入门协议' }, def: 'FUNNY' } },
    hint: '这局对局的模式（原版的难度）',
  },
  chance: { cat: 'limit', text: '{p}的概率', params: { p: { type: 'value', pct: true, def: 0.5, hint: '可以随层数变化' } }, side: 'both', run: ['dsl', 'script'] },
  hpBelow: { cat: 'unit', text: '{who}生命值低于{p}', params: { who: { type: 'who', def: 'target' }, p: { type: 'pct', min: 0.01, max: 1, def: 0.5 } }, side: 'battle', run: ['dsl', 'script'] },
  has: {
    cat: 'unit', text: { by: 'neg', no: '{who}处于{status}', yes: '{who}不处于{status}' }, side: 'battle', run: ['dsl', 'script'],
    params: {
      who: { type: 'who', def: 'target' }, status: { type: 'status', def: 'cold', many: true, hint: '选几种时处于其中任意一种都算' },
      neg: { type: 'enum', options: { no: '处于', yes: '不处于' }, def: 'no' },
    },
  },
  enemyKind: {
    cat: 'unit', text: '{who}是{kind}', side: 'battle', run: ['script'],
    params: { who: { type: 'who', def: 'target' }, kind: { type: 'enum', options: ENEMY_KINDS, def: 'seamonster' } },
  },
  state: {
    cat: 'unit', text: { by: 'neg', no: '{who}{state}', yes: '{who}不{state}' }, side: 'both', run: ['script'],
    params: {
      who: { type: 'who', def: 'self' }, state: { type: 'enum', options: { elite: '是精锐', equipped: '携带装备', blocking: { label: '正在阻挡敌人', side: 'battle' } }, def: 'elite' },
      neg: { type: 'enum', options: { no: '是', yes: '不是' }, def: 'no' },
    },
  },
  first: { cat: 'limit', text: '{per}第一次', params: { per: { type: 'enum', options: { battle: '每场战斗', round: '每回合', match: '整局' }, def: 'battle' } }, side: 'both', run: ['script'] },
  firstOnTarget: { cat: 'limit', text: '对这名目标是第一次', side: 'battle', run: ['script'], hint: '每名触发者对每名目标敌人每场战斗只生效一次（“对每名敌人首次造成伤害时”）；没有目标的触发不会生效' },
  onBoard: {
    cat: 'board', text: '场上{cmp}{n}名{who}', side: 'both', run: ['script'],
    params: { cmp: { type: 'enum', options: { least: '至少有', only: '只有' }, def: 'least' }, n: { type: 'int', min: 1, max: 12, def: 2 }, who: { type: 'who', def: 'elite' } },
  },
  sameRow: { cat: 'board', text: '同一行至少有{n}名干员', params: { n: { type: 'int', min: 1, max: 9, def: 3 } }, side: 'both', run: ['official', 'script'], hint: '备战中看棋盘上的这一行，战斗中看触发者所在的这一行（都包括自己）' },
  inBench: {
    cat: 'board', side: 'prep', run: ['official', 'script'], text: { by: 'need', always: '在整备区里也有效', active: '已激活{bond}时在整备区里也有效' },
    params: {
      need: { type: 'enum', options: { always: '总是', active: '已激活某盟约时' }, def: 'always' },
      bond: { type: 'bond', def: '', many: true, when: { need: 'active' }, hint: '选几个时，其中任意一个已激活就有效' },
    },
  },
});

// ---- 动作（做什么） ---------------------------------------------------------------------------------------------

/**
 * 属性：动作“属性提升”可修改的属性。pct：数值为百分数。
 * official：通用解释器改不了，只能照搬官方效果（积木盒不列出，用了检查报问题）。
 */
export const STATS = Object.freeze({
  atkPct: { label: '攻击力', pct: true, max: 10 },
  hpPct: { label: '生命值', pct: true, max: 10 },
  defPct: { label: '防御力', pct: true, max: 10 },
  atkFlat: { label: '基础攻击力', pct: false, max: 2000 },
  hpFlat: { label: '基础生命值', pct: false, max: 20000 },
  resFlat: { label: '法术抗性', pct: false, max: 100 },
  aspd: { label: '攻击速度', pct: false, max: 300 },
  spRegen: { label: '技力自然恢复速度', pct: false, max: 5 },
  hpRegen: { label: '每秒回复的生命值', pct: false, max: 5000 },
  spCostPct: { label: '技力消耗', pct: true, max: 1 },
  initSp: { label: '初始技力', pct: false, max: 100 },
  respawnPct: { label: '再部署时间', pct: true, max: 1 },
  costPct: { label: '部署所需费用', pct: true, max: 1 },
  blockCnt: { label: '阻挡数', pct: false, max: 4 },
  dmgPct: { label: '造成的伤害', pct: true, max: 10 },
  takenPct: { label: '受到的伤害', pct: true, max: 1 },
  physArtsTakenPct: { label: '受到的物理和法术伤害', pct: true, max: 1 },
  ignoreDefPct: { label: '无视防御力和法术抗性', pct: true, max: 1 },
  moveSpeedPct: { label: '移动速度', pct: true, max: 1 },
  // 官方特质每场战斗的叠层上限（原版 battle._garInstances 的 cap）：在这一刻改变对象身上的官方特质，之后上场的单位不变
  layerCap: { label: '官方特质每场战斗的叠层上限', pct: false, max: 999 },
  layerCapPct: { label: '官方特质每场战斗的叠层上限（比例）', pct: true, max: 10 },
});

/** 状态：动作“施加状态”和条件“处于…”。 */
export const STATUSES = Object.freeze({
  cold: '寒冷', freeze: '冻结', stun: '晕眩', sleep: '沉睡', fear: '恐惧', slow: '减速', bind: '束缚', sluggish: '停顿',
  silence: '沉默', stealth: '隐匿', fragile: '脆弱', artsFragile: '法术脆弱', elemFragile: '元素脆弱', weaken: '虚弱',
});

/** 伤害类型。 */
export const DAMAGE = Object.freeze({ phys: '物理', arts: '法术', true: '真实', burn: '灼燃损伤', erosion: '侵蚀损伤', neural: '神经损伤', apoptosis: '凋亡损伤' });

/** 持续时间。 */
export const DURATIONS = Object.freeze({
  battle: '直到战斗结束',
  sec: '持续几秒',
  skill: '直到这名干员的技能结束',
  death: '直到这名干员被击倒',
});

/** 召唤物出现的位置。 */
export const PLACES = Object.freeze({ near: '离自己的干员最近的空位', left: '地图最左侧（地图外，不占部署格，敌人无法攻击）', around: '触发者周围' });

/** 召唤物位置的补充说明（选项保持简短，说明给 AI 和积木的提示）。 */
export const PLACE_HINTS = Object.freeze({ left: '从中间的行向两边排开，2 个时在中间两排' });

/** 加层数加给哪些盟约。写成 { label, side } 的只能用在战斗里或备战阶段。 */
export const LAYER_BONDS = Object.freeze({
  this: '本盟约',
  pick: '指定的盟约',
  own: { label: '自身所属的盟约', side: 'prep' },
  ownActive: '自身已激活的盟约',
  top: '层数最多的已激活盟约',
  random: '随机一个已激活的盟约',
  allActive: '所有已激活的盟约',
  neighbors: '自身和相邻一格干员各自的已激活盟约',
  frontAll: { label: '自身正前方所有干员各自的已激活盟约', side: 'prep' },
  benchEach: { label: '整备区每名干员各自的已激活盟约', side: 'prep' },
  tierPick: { label: '场上每个等阶随机1名干员各自所属的盟约', side: 'prep' },
  units: { label: '这些干员各自的已激活盟约', side: 'battle' },
  core: '已激活的核心盟约',
  extra: '已激活的附加盟约',
});

/** only：{ after, name } 这块积木只在触发 after 之后有效（接在别的触发后面时检查给出提醒），name 为提醒中的叫法。 */
export const ACTIONS = Object.freeze({
  // 战斗
  buff: {
    cat: 'stat', side: 'battle', text: '{who}{stat}{value}', run: ['dsl', 'script'],
    params: {
      who: { type: 'who', def: 'members' }, stat: { type: 'stat', def: 'atkPct' }, value: { type: 'value', def: 0.1 },
      dur: { type: 'enum', options: DURATIONS, def: 'battle' }, sec: { type: 'value', def: 10, when: { dur: 'sec' } },
      max: { type: 'value', def: 0, hint: '叠加的上限，0 是不限' },
      stack: {
        type: 'enum', options: { auto: '按触发方式叠加或替换', yes: '每次触发叠加一层', no: '再次触发时替换（不叠加）' }, def: 'auto',
        hint: '按触发方式：攻击、造成或受到伤害、击倒、被击倒、开启技能、消耗弹药、每隔几秒时叠加，其他时机替换（写了上限时也叠加）。替换时重新计时',
      },
    },
  },
  status: {
    cat: 'fight', side: 'battle', text: '使{who}{status}{sec}秒', run: ['dsl', 'script'],
    params: { who: { type: 'who', def: 'target' }, status: { type: 'status', def: 'cold' }, sec: { type: 'value', def: 3 }, value: { type: 'value', def: 0, hint: '脆弱、减速这类状态的强度' } },
  },
  damage: {
    cat: 'fight', side: 'battle', text: '对{who}造成{value}的{dmg}伤害', run: ['dsl', 'script'],
    params: { who: { type: 'who', def: 'target' }, dmg: { type: 'dmg', def: 'phys' }, value: { type: 'value', def: 1, hint: '攻击力的倍数' }, flat: { type: 'enum', options: { atk: '按攻击力', flat: '固定数值' }, def: 'atk' } },
  },
  heal: {
    cat: 'support', side: 'battle', run: ['dsl', 'script'],
    text: { by: 'times', 1: '为{who}回复{value}最大生命值', '*': '为{who}回复{value}最大生命值，共{times}次，每秒一次' },
    params: {
      who: { type: 'who', def: 'self' }, value: { type: 'value', def: 0.1 },
      times: { type: 'int', min: 1, max: 10, def: 1, hint: '几次时立即回复一次，之后每秒一次；对象不在场上时不再回复（官方的“回复数次”为3次）' },
    },
  },
  sp: { cat: 'support', side: 'battle', text: '为{who}回复{value}点技力', run: ['dsl', 'script'], params: { who: { type: 'who', def: 'self' }, value: { type: 'value', def: 5 } } },
  ammo: { cat: 'summon', side: 'battle', text: '{who}这次获得的弹药量{value}', run: ['script'], params: { who: { type: 'who', def: 'self' }, value: { type: 'value', def: 0.05 } }, hint: '只在“开启技能时”有效：弹药型技能的弹药量按比例增加', only: { after: 'skillStart', name: '获得的弹药量' } },
  refill: { cat: 'summon', side: 'battle', text: '为{who}填充{value}发弹药', run: ['script'], params: { who: { type: 'who', def: 'summons' }, value: { type: 'value', def: 5 } }, hint: '给弹药型技能的召唤物装弹（技能外装填的弹药保留到下次）' },
  shield: { cat: 'support', side: 'battle', text: '{who}获得{value}层护盾', run: ['dsl', 'script'], params: { who: { type: 'who', def: 'self' }, value: { type: 'value', def: 1 } } },
  revive: { cat: 'support', side: 'battle', text: '{who}立刻复活', run: ['script'], params: { who: { type: 'who', def: 'self' } } },
  redeploy: { cat: 'support', side: 'battle', text: '{who}再部署时间减少{value}秒', run: ['script'], params: { who: { type: 'who', def: 'bench' }, value: { type: 'value', def: 3 } } },
  summon: {
    cat: 'summon', side: 'battle', text: '场上出现{count}个{token}', run: ['script'],
    params: {
      token: { type: 'token', def: '' }, count: { type: 'int', min: 1, max: 8, def: 1 }, place: { type: 'enum', options: PLACES, def: 'near', hint: `地图最左侧：${PLACE_HINTS.left}` },
      atkPerLayer: { type: 'pct', min: 0, max: 1, def: 0, hint: '本盟约每有1层，攻击力提升' },
      aspdPerLayer: { type: 'num', min: 0, max: 50, def: 0, hint: '本盟约每有1层，攻击速度提升' },
    },
  },
  hitScale: {
    cat: 'fight', side: 'battle', run: ['script'], hint: '只在“即将对敌人造成伤害时”有效', only: { after: 'beforeHit', name: '这次伤害' },
    text: { by: 'mode', atk: '这次攻击力提升至{value}', to: '这次伤害提升至{value}', add: '这次伤害提升{value}' },
    // atk：按攻击力计算的部分乘上倍数（受防御、法抗影响，与官方“攻击某种敌人时攻击力提升至”相同）；to：最终伤害乘上倍数；add：最终伤害加算提升
    params: { mode: { type: 'enum', options: { atk: '攻击力提升至（倍数）', to: '伤害提升至（倍数）', add: '伤害提升（加算）' }, def: 'to' }, value: { type: 'value', def: 1.5, pct: true } },
  },
  weakness: {
    cat: 'fight', side: 'battle', text: '{who}造成的物理和法术伤害变为弱点伤害', run: ['script'],
    params: { who: { type: 'who', def: 'self' }, dur: { type: 'enum', options: DURATIONS, def: 'battle' }, sec: { type: 'value', def: 10, when: { dur: 'sec' } } },
    hint: '与官方相同：按敌人的防御力和法术抗性，每次改为伤害更高的一种',
  },
  wind: { cat: 'fight', side: 'battle', text: '刮一阵寒风，所有敌人寒冷{sec}秒', run: ['script'], params: { sec: { type: 'value', def: 3 } }, hint: '官方谢拉格的寒风：再次寒冷会冻结，带官方特效' },
  benchSummon: {
    cat: 'summon', side: 'battle', run: ['script'], only: { after: 'death', name: '从整备区召唤' },
    text: { by: 'withLayers', no: '从整备区召唤最右侧的1名{bond}干员，在本干员倒下的位置上场', yes: '从整备区召唤最右侧的1名{bond}干员，在本干员倒下的位置上场，并使本干员和被召唤的干员已激活的盟约层数+{layers}（每名干员每个盟约每场战斗至多{cap}层）' },
    hint: '只在“本干员被击倒时”有效。与官方相同：整备区中同时属于这些盟约的干员，从最右侧开始找能站在这一格的；不选盟约时任意干员都可以',
    params: {
      bond: { type: 'bond', def: '', many: true },
      withLayers: { type: 'enum', options: { no: '不加层数', yes: '同时加层数' }, def: 'no' },
      layers: { type: 'int', min: 1, max: 99, def: 6, when: { withLayers: 'yes' } },
      cap: { type: 'int', min: 1, max: 999, def: 12, when: { withLayers: 'yes' } },
    },
  },
  burstRecover: {
    cat: 'fight', side: 'battle', run: ['script'], text: '使场上所有敌人{element}损伤冷却恢复速度{value}',
    hint: '元素损伤爆发后的冷却时间按这个比例更快结束（与官方相同）。数值随层数变化时按当时的层数；同一条效果只生效一次。所有元素：每0.5秒按当时的比例缩短（与官方【炎】相同）',
    params: {
      element: { type: 'enum', options: { erosion: '侵蚀', burn: '灼燃', neural: '神经', apoptosis: '凋亡', all: '所有元素' }, def: 'erosion' },
      value: { type: 'value', def: 0.01, pct: true, signed: true },
    },
  },
  elementRider: {
    cat: 'fight', side: 'battle', run: ['script'], text: '{who}每次对敌人造成伤害时，额外造成{value}攻击力的{element}损伤',
    hint: '接在“战斗开始时”后面，整场战斗有效。与官方【炎】相同：元素损伤、生命流失、附加伤害和持续伤害不触发',
    params: {
      who: { type: 'who', def: 'members' },
      value: { type: 'value', pct: true, def: 0.06, hint: '攻击力的倍数' },
      element: { type: 'enum', options: { random: '随机元素（神经、侵蚀、灼燃、凋亡、狂躁）', burn: '灼燃', erosion: '侵蚀', neural: '神经', apoptosis: '凋亡' }, def: 'random' },
    },
  },
  rangeRegen: {
    cat: 'support', side: 'battle', run: ['script'], text: '{who}攻击范围内的我方单位每秒回复其攻击力{value}的生命值，并回复其攻击力{ep}的元素损伤',
    hint: '整场战斗有效。与官方【聚合】相同：生命回复速度按这名干员当时的攻击力，几名干员同时覆盖时相加；元素损伤每秒回复一次。元素损伤为 0 时不回复',
    params: { who: { type: 'who', def: 'members' }, value: { type: 'value', pct: true, def: 0.05 }, ep: { type: 'value', pct: true, def: 0 } },
  },
  rangeShelter: {
    cat: 'support', side: 'battle', run: ['script'], text: '{who}攻击范围内的所有干员获得{value}的庇护',
    hint: '整场战斗有效，每秒检查一次。与官方【聚合】相同：几名干员同时覆盖时取最高的，不相加；离开范围后失去',
    params: { who: { type: 'who', def: 'members' }, value: { type: 'value', pct: true, def: 0.1 } },
  },
  randomStatus: {
    cat: 'fight', side: 'battle', run: ['script'], text: '{who}每次对敌人造成伤害时，有{p}的概率使目标随机获得一种异常状态（晕眩、恐惧、吸引、寒冷、麻痹、束缚），持续{sec}秒',
    hint: '整场战斗有效。与官方【叙拉古】相同：元素损伤、生命流失、附加伤害和持续伤害不触发；每名干员成功一次后 0.2 秒内不再触发',
    params: { who: { type: 'who', def: 'members' }, p: { type: 'value', pct: true, def: 0.3 }, sec: { type: 'value', def: 1 } },
  },
  abnormalBurst: {
    cat: 'fight', side: 'battle', run: ['script'], text: '敌人身上有{n}种及以上异常状态时，每秒对其自身及周围的敌人造成{value}点真实伤害',
    hint: '整场战斗有效。与官方【叙拉古】相同：异常状态数晕眩、寒冷、恐惧、吸引、束缚、麻痹；周围为半径 1.1 格；伤害记在{who}中的第一名名下',
    params: { who: { type: 'who', def: 'members' }, n: { type: 'int', min: 1, max: 6, def: 2 }, value: { type: 'value', def: 100 } },
  },
  artsVuln: {
    cat: 'fight', side: 'battle', run: ['script'], text: '{who}造成法术伤害时，使目标受到的法术伤害提升{value}，持续{sec}秒（同一目标只保留最高的一份）',
    hint: '整场战斗有效。与官方第二期【奥术】相同：只算干员本人造成的法术伤害（包括附加的法术伤害）；同一名敌人身上只保留最高的一份，几名玩家同场时也一样，再次施加时重新计时',
    params: { who: { type: 'who', def: 'members' }, value: { type: 'value', pct: true, def: 0.2 }, sec: { type: 'value', def: 3 } },
  },
  resShred: {
    cat: 'fight', side: 'battle', run: ['script'], text: '场上所有敌人每次受到伤害时法术抗性-{step}（至多{floor}）',
    hint: '整场战斗有效。与官方第三期【奥术】相同：元素损伤和生命流失不算；累计降低的下限不低于 -100；几名玩家同场时按其中最低的下限（层数最高的玩家），共用一份；法术抗性降到 0 以下时，受到的法术伤害按负数的法术抗性继续提升',
    params: { step: { type: 'int', min: 1, max: 100, def: 1 }, floor: { type: 'value', def: -30, hint: '累计降低的下限，写负数' } },
  },
  revealStealth: {
    cat: 'fight', side: 'battle', run: ['script'], text: '{who}攻击范围内的敌人隐匿效果失效',
    hint: '整场战斗有效，每 0.2 秒检查一次，敌人获得隐匿时立即检查。与官方第三期【奥术】相同：离开范围后恢复隐匿',
    params: { who: { type: 'who', def: 'members' } },
  },
  blockPulse: {
    cat: 'fight', side: 'battle', run: ['script'], text: '{who}阻挡敌人时每{every}秒对周围敌人造成攻击力{value}的真实伤害和{stun}秒晕眩',
    hint: '整场战斗有效。与官方第二期【卡西米尔】相同：周围为半径 0.8 格（可以改），不打隐匿和不可选中的敌人；这次伤害不会闪避，算作干员造成的伤害',
    params: {
      who: { type: 'who', def: 'members' }, every: { type: 'sec', min: 0.5, max: 60, def: 2 }, value: { type: 'value', pct: true, def: 1.2 },
      stun: { type: 'value', def: 0.1 }, radius: { type: 'num', min: 0.1, max: 5, def: 0.8, hint: '周围的半径（格）' },
    },
  },
  unblockedRider: {
    cat: 'fight', side: 'battle', run: ['script'], text: '{who}未阻挡敌人时，攻击附带攻击力{value}的真实伤害',
    hint: '整场战斗有效。与官方第二期【卡西米尔】相同：只算普通伤害（溅射、持续伤害、附加伤害和元素损伤不算）；附带的伤害没有来源，不受干员的伤害加成影响，记在这名干员名下',
    params: { who: { type: 'who', def: 'members' }, value: { type: 'value', pct: true, def: 0.3 } },
  },
  stealthAmbush: {
    cat: 'fight', side: 'battle', run: ['script'], text: '{who}部署后进入隐匿状态，持续{sec}秒；在隐匿状态和脱离隐匿{end}秒内对敌人造成伤害时，有{p}的概率使目标恐惧{fear}秒，并造成真实伤害{value}点',
    hint: '整场战斗有效。与官方第二期【叙拉古】相同：只算普通伤害（溅射、持续伤害、附加伤害、元素损伤、装备和盟约的伤害不算）；处于其他来源的隐匿时也算；概率为伪随机，每名玩家共用一个计数，未触发时逐次提高，触发后重置',
    params: {
      who: { type: 'who', def: 'members' }, sec: { type: 'value', def: 32 }, end: { type: 'value', def: 10 },
      p: { type: 'value', pct: true, def: 0.03 }, value: { type: 'value', def: 5000 }, fear: { type: 'value', def: 3 },
    },
  },
  shareDamage: {
    cat: 'fight', side: 'battle', run: ['script'], text: '其他我方干员受到伤害时，其中{p}由场上的{who}平均承担',
    hint: '接在“战斗开始时”后面，整场战斗有效。承担的部分作为真实伤害平均分给场上的这些干员，与官方【坚守】相同',
    params: { who: { type: 'who', def: 'members' }, p: { type: 'value', pct: true, def: 0.4 } },
  },
  thorns: {
    cat: 'fight', side: 'battle', run: ['script'], text: '{who}受到伤害时，伤害来源受到{value}点{dmg}伤害',
    hint: '接在“战斗开始时”后面，整场战斗有效。与官方【坚守】相同：元素损伤、生命流失和分摊来的伤害不触发；伤害不受干员的伤害加成影响',
    params: {
      who: { type: 'who', def: 'members' },
      value: { type: 'value', def: 100 },
      dmg: { type: 'enum', options: { phys: '物理', arts: '法术', true: '真实' }, def: 'arts' },
      cd: { type: 'value', def: 0.2, hint: '每名干员分别计算，秒' },
      fragile: { type: 'value', pct: true, def: 0, hint: '为 0 时不附加' },
      fragileSec: { type: 'value', def: 5 },
    },
  },
  respawnCut: {
    cat: 'ops', side: 'battle', run: ['script'], text: '使{scope}再部署时间-{value}秒',
    hint: '与官方相同：已倒下的干员立即缩短；在场上的干员在下次被击倒时缩短；整备区中的干员在上场后被击倒时缩短。攻击范围按本干员的攻击范围，不含本干员',
    params: {
      scope: { type: 'enum', options: { rangeBench: '攻击范围内及整备区中的干员', range: '攻击范围内的干员', bench: '整备区中的干员' }, def: 'rangeBench' },
      value: { type: 'value', def: 3 },
    },
  },
  layerBonus: {
    cat: 'layers', side: 'battle', text: '这次提升的层数+{value}', run: ['script'], params: { value: { type: 'value', def: 1 } },
    hint: '只在“因特质提升盟约层数时”有效', only: { after: 'layerGain', name: '这次提升的层数' },
  },
  dp: { cat: 'support', side: 'battle', text: '获得{value}点部署费用', run: ['dsl', 'script'], params: { value: { type: 'value', def: 1 } } },
  // 备战
  funds: { cat: 'funds', side: 'prep', text: '获得{value}资金', run: ['dsl', 'script'], params: { value: { type: 'value', def: 2 } } },
  nextFunds: { cat: 'funds', side: 'prep', text: '下个休整期额外获得{value}资金', run: ['official', 'script'], params: { value: { type: 'value', def: 1 } } },
  setIncome: { cat: 'funds', side: 'prep', text: '这回合的收入改为{value}', run: ['dsl', 'script'], params: { value: { type: 'value', def: 0 } } },
  layers: {
    cat: 'layers', side: 'both', text: '使{which}层数+{value}', run: ['official', 'dsl', 'script'],
    params: {
      which: { type: 'enum', options: LAYER_BONDS, def: 'this' }, bond: { type: 'bond', def: '', when: { which: 'pick' }, many: true },
      who: { type: 'who', def: 'behind', when: { which: 'units' } },
      dir: { type: 'enum', options: { front: '身前', behind: '身后' }, def: 'front', when: { which: 'neighbors' } },
      value: { type: 'value', def: 2 }, needActive: { type: 'enum', options: { yes: '盟约要已激活', no: '无需激活盟约' }, def: 'yes', side: 'prep' },
      temp: { type: 'enum', options: { no: '固定层数', yes: '临时层数' }, def: 'no', side: 'battle' },
      cap: { type: 'int', min: 0, max: 999, def: 0, side: 'battle', hint: '每场战斗至多加几层，0 是不限' },
    },
  },
  item: {
    cat: 'gain', side: 'prep', run: ['official', 'dsl', 'script'], hint: '指定的装备可以走原版 DSL；其他由备战解释器发放',
    text: {
      by: 'source', pick: '获得{count}件{item}', random: '获得{count}件随机装备（{tier}）', list: '获得{count}件装备：从{pool}中随机',
      odds: '获得{count}件装备：从{pool}中随机，每件有{chance}的概率改为从{rare}中随机',
    },
    params: {
      source: { type: 'enum', options: { pick: '指定的装备', random: '随机装备', list: '从几件装备中随机', odds: '从几件中随机，有一定概率改为另外几件' }, def: 'pick' },
      item: { type: 'item', def: '', when: { source: 'pick' } },
      pool: { type: 'item', many: true, def: '', when: { source: ['list', 'odds'] }, hint: '每次从中等概率随机一件' },
      rare: { type: 'item', many: true, def: '', when: { source: 'odds' }, hint: '改为从这几件中等概率随机' },
      chance: { type: 'value', pct: true, def: 0.1, when: { source: 'odds' }, hint: '每件分别计算' },
      count: { type: 'value', def: 1 },
      tier: { type: 'enum', options: { shop: '不高于调度中心等级', exact: '等于调度中心等级' }, def: 'shop', when: { source: 'random' } },
    },
  },
  chess: {
    cat: 'gain', side: 'prep', run: ['official', 'script'],
    text: {
      by: 'source', pick: '获得{count}名{chess}', random: '获得{count}名{elite}{bond}干员（{tier}）', list: '获得{count}名干员：从{pool}中随机',
      odds: '获得{count}名干员：从{pool}中随机，每名有{chance}的概率改为从{rare}中随机',
    },
    params: {
      source: { type: 'enum', options: { pick: '指定的干员', random: '随机干员', list: '从几名干员中随机', odds: '从几名中随机，有一定概率改为另外几名' }, def: 'pick' },
      chess: { type: 'chess', def: '', when: { source: 'pick' } },
      fromPool: {
        type: 'enum', options: { no: '总能获得', yes: '从补给池中取' }, def: 'no', when: { source: 'pick' },
        hint: '从补给池中取：与其他玩家共用的干员池中没有这名干员时不获得（官方“售出时变为…”）',
      },
      pool: { type: 'chess', many: true, def: '', when: { source: ['list', 'odds'] }, hint: '每次从中等概率随机一名' },
      rare: { type: 'chess', many: true, def: '', when: { source: 'odds' }, hint: '改为从这几名中等概率随机' },
      chance: { type: 'value', pct: true, def: 0.1, when: { source: 'odds' }, hint: '每名分别计算' },
      bond: { type: 'bond', def: '', extra: { most: '当前人数最多的盟约' }, when: { source: 'random' }, hint: '不选是任意盟约' },
      tier: {
        type: 'enum', def: 'shop', when: { source: 'random' },
        options: { shop: '不高于调度中心等级', shopAny: '不高于调度中心等级，没有时任意等阶', same: '同等阶', any: '任意等阶', min: { label: '不低于某个等阶', text: '{minTier}阶及以上' } },
      },
      minTier: { type: 'int', min: 1, max: 6, def: 4, when: { source: 'random', tier: 'min' } },
      elite: { type: 'enum', options: { no: { label: '普通干员', text: '' }, yes: { label: '精锐干员', text: '精锐' } }, def: 'no', when: { source: 'random' } },
      notSelf: { type: 'enum', options: { no: '可以是本干员', yes: '不会是本干员' }, def: 'no', when: { source: 'random' } },
      count: { type: 'value', def: 1 },
    },
  },
  freeRefresh: { cat: 'shop', side: 'prep', text: '获得{value}次免费刷新', run: ['official', 'script'], params: { value: { type: 'value', def: 1 } } },
  specialRefresh: {
    cat: 'shop', side: 'prep', text: '获得1次特殊刷新：{on}至少出现{count}名{bond}干员', run: ['official', 'script'],
    hint: '下次刷新：与官方特质相同，新回合开始时的刷新也算。下次主动刷新：留到玩家点击刷新时。6 名即全部',
    params: { on: { type: 'enum', options: { next: '下次刷新', manual: '下次主动刷新' }, def: 'next' }, bond: { type: 'bond', def: '' }, count: { type: 'int', min: 1, max: 6, def: 1 } },
  },
  shopChess: {
    cat: 'shop', side: 'prep', run: ['script'], hint: '把调度中心里其他未售出的干员换掉，直到达到这个数量；换上的干员不高于调度中心等级',
    text: { by: 'kind', bond: '使调度中心至少出现{count}名{bond}干员', tier: '使调度中心至少出现{count}名等同于调度中心等级的干员' },
    params: { kind: { type: 'enum', options: { bond: '某盟约的', tier: '等同于调度中心等级的' }, def: 'bond' }, bond: { type: 'bond', def: '', when: { kind: 'bond' } }, count: { type: 'int', min: 1, max: 6, def: 1 } },
  },
  shopCopy: { cat: 'shop', side: 'prep', text: '在调度中心复制一名等阶最高的干员，并冻结复制出的这名', run: ['script'], hint: '“必定刷新2名同名干员，并冻结其中一名”' },
  takeShop: { cat: 'shop', side: 'prep', text: '随机获得调度中心中的{count}名干员', run: ['script'], params: { count: { type: 'int', min: 1, max: 6, def: 1 } } },
  swapShop: {
    cat: 'shop', side: 'prep', text: '这名干员改为与调度中心中随机一名干员交换（不获得资金）', run: ['script'], only: { after: 'sold', name: '与调度中心交换' },
    hint: '只在“售出…时”有效：售出的干员放进调度中心，换回那一格的干员',
  },
  recruit: {
    cat: 'gain', side: 'prep', run: ['script'], text: { by: 'tier', reward: '获得1次额外的晋升奖励', '*': '进行一次{tier}干员的免费特殊招募' },
    hint: '从几名干员中免费选择1名（与官方相同，按原版的招募池）；晋升奖励与合成精锐时的相同',
    params: { tier: { type: 'enum', options: { 1: 'I阶', 2: 'II阶', 3: 'III阶', 4: 'IV阶', 5: 'V阶', 6: 'VI阶', reward: '晋升奖励' }, def: '1' } },
  },
  offerItems: {
    cat: 'gain', side: 'prep', text: '调度中心出现{count}件随机装备（{tier}），免费选择其中1件', run: ['script'],
    params: { count: { type: 'int', min: 1, max: 6, def: 3 }, tier: { type: 'enum', options: { shop: '不高于调度中心等级', up: '可能高一阶', any: '任意等阶' }, def: 'shop' } },
  },
  slotPrice: { cat: 'price', side: 'prep', text: '调度中心中{count}件装备的价格改为{value}', run: ['script'], params: { count: { type: 'int', min: 1, max: 6, def: 1 }, value: { type: 'value', def: 1 } } },
  price: {
    cat: 'price', side: 'prep', text: '{who}的购买价格{value}', run: ['official', 'script'],
    hint: '接在“调度中心计算购买价格时”后面：条件成立时有效。接在其他时机后面：从那时起永久生效，每触发一次再加减一次',
    params: { who: { type: 'who', def: 'members' }, value: { type: 'value', def: -1 }, set: { type: 'enum', options: { add: '加减', set: '改为' }, def: 'add' } },
  },
  sellPrice: {
    cat: 'price', side: 'prep', text: '自身售出价格{value}', run: ['official', 'script'],
    hint: '接在“售出时”后面：只改这一次。接在其他时机后面：记在这枚棋子上，“至多”为售出价格的上限；合成精锐时保留其中最高的价格',
    params: { value: { type: 'value', def: 1 }, set: { type: 'enum', options: { add: '加减', set: '改为' }, def: 'add' } },
  },
  deployCap: { cat: 'other', side: 'prep', text: '可部署人数+{value}', run: ['script'], params: { value: { type: 'value', def: 1 } } },
  convertTemp: {
    cat: 'layers', side: 'prep', text: '{bond}临时层数转为固定层数：{value}层', run: ['script'],
    hint: '临时层数不够时有多少转多少；转出的层数不要求盟约已激活',
    params: { bond: { type: 'bond', def: 'this' }, value: { type: 'value', def: 2 } },
  },
  sellLayers: {
    cat: 'layers', side: 'prep', run: ['script'],
    text: { by: 'multi', 1: '使自身及{dir}一格干员已激活的盟约叠加等同于其售出价格的层数', '*': '使自身及{dir}一格干员已激活的盟约叠加等同于其售出价格{multi}倍的层数' },
    hint: '本干员和这名干员分别按各自的售出价格加层数，加给各自已激活的盟约。本干员要在场上；这一格没有干员时只加本干员的（与官方特质相同）',
    params: { dir: { type: 'enum', options: { front: '身前', behind: '身后' }, def: 'front' }, multi: { type: 'int', min: 1, max: 10, def: 1 } },
  },
  extraCount: { cat: 'layers', side: 'prep', text: '{bond}的激活人数+{value}', run: ['script'], params: { bond: { type: 'bond', def: 'this' }, value: { type: 'value', def: 1 } } },
  promote: { cat: 'ops', side: 'prep', text: '{who}晋升为精锐', run: ['official', 'script'], params: { who: { type: 'who', def: 'self' } } },
  triggerTrait: {
    cat: 'ops', side: 'prep', run: ['script'],
    text: { by: 'as', other: '触发{dir}干员的“{kind}”特质', self: '把{dir}干员的“{kind}”特质当作本干员的特质触发' },
    hint: '按这种时机再运行一次那名干员的官方特质（原版的 triggerGarrisons）。“场上一名”只在有这种特质的其他干员中选。'
      + '“当作本干员的特质”：效果中的“自身”“身前一格”等都指本干员；身前也是同样写法的干员时，接着看它身前的（官方“本干员的特质与其相同”）',
    params: {
      dir: { type: 'enum', options: { front: '身前一格', behind: '身后一格', front2: '身前两格', topRight: '场上一名（优先靠上、靠右）', rightBottom: '场上一名（优先靠右、靠下）' }, def: 'front' },
      kind: { type: 'enum', options: { gain: '获得时', prepEnd: '休整期结束时', prepStart: '进入休整期时' }, def: 'gain' },
      as: { type: 'enum', options: { other: '那名干员的特质', self: '当作本干员的特质' }, def: 'other', when: { dir: 'front' } },
    },
  },
  // 只有照搬官方才能运行（编辑器能识别、能改数字，不能移到别处）
  official: { cat: 'other', side: 'both', text: '官方效果：{text}', run: ['official'], params: { text: { type: 'text', def: '' } }, hint: '编辑器能识别这条官方效果，但没有拆成积木，只能修改其中的数字' },
});

// ---- 数值（多少） ----------------------------------------------------------------------------------------------

/**
 * 数值表达式：{ n, layer?, per?, max?, elite? }
 *   n      基础值
 *   layer  { add, every = 1, bond = 'this' }：盟约每叠加 every 层再增加 add（“受层数影响”）；bond 为 'core' 时是已激活的核心盟约的层数合计
 *   per    { add, what, every = 1, bond? }：每有 every 个 what 再增加 add（what：VALUE_PER 的键）
 *          bond：只数这个盟约的干员（VALUE_PER 中带 bond 的项；'this' 为本盟约，'top' 为层数最多的已激活盟约）
 *   max    上限（0 或不写表示不限）
 *   elite  精锐时改用该基础值（特质的“普通 / 精锐”）
 * 也可以直接写数字。
 */
/** same：数值恰好等于这个数量（基础为 0、每 1 个 +1）时的读法。 */
export const VALUE_PER = Object.freeze({
  elite: { label: '场上的精锐干员', text: (k) => `场上每有${k}名精锐干员` },
  members: { label: '场上的盟约干员', bond: true, anyLabel: '本盟约', text: (k, b = '') => `场上每有${k}名${b || '本盟约'}干员` },
  activeBonds: { label: '已激活的盟约', text: (k) => `每有${k}种已激活的盟约` },
  tiers: { label: '场上不同等阶的干员', bond: true, text: (k, b = '') => `场上每有${k}名不同阶的${b}干员` },
  equipped: { label: '携带装备的干员', text: (k) => `每有${k}名携带装备的干员` },
  // target：每名对象分别数自己的（只用在战斗中的属性提升）
  items: { label: '对象自己携带的装备', target: true, text: (k) => `每携带${k}件装备` },
  advItems: { label: '对象自己携带的进阶装备', target: true, text: (k) => `每携带${k}件进阶装备` },
  roundGain: { label: '本回合获得的干员', text: (k) => `本回合每获得${k}名干员` },
  roundRefresh: { label: '本回合刷新的次数', text: (k) => `本回合每刷新${k}次` },
  roundSpend: { label: '本回合花费的资金', text: (k) => `本回合每花费${k}资金` },
  shopLevel: { label: '调度中心等级', text: (k) => `调度中心每${k}级` },
  sellPrice: { label: '自身售出价格', text: (k) => `自身售出价格每${k}资金` },
  alive: { label: '存活的我方干员', text: (k) => `每有${k}名存活的我方干员` },
  bench: { label: '整备区的干员', text: (k) => `整备区每有${k}名干员` },
  row: { label: '同一行的干员', text: (k) => `同一行每有${k}名干员` },
  boardSell: { label: '场上所有干员的售出价格', text: (k) => `场上所有干员的售出价格每有${k}资金` },
  subjectTier: { label: '触发者的等阶', text: (k) => `触发者每${k}阶`, same: '等同于触发者等阶' },
});
