// 句子主体 → 动作。三张表：ACTIONS（整句）、STATS（属性提升）、LAYERS（加层数，可以用“、”“，”连写几个）。
//
// 每行 { re, side?, build(m, env, s) }：按顺序尝试，正则匹配（且 side 符合）时调用 build：
//   返回动作数组    识别成功
//   返回 null       这句无法识别（不再尝试后面的行）
//   返回 undefined  不是这一行的写法，继续尝试后面的行
// env：{ side, when, bond, bonds, value, notes, ctx }
//   side 'battle' | 'prep'；when 句首或标签给出的时机（没有时为 null）；bond(名字) / bonds(名字列表) → 盟约 id（找不到为 null）；
//   value(n) → 数值表达式（带上句首的“每有…”和句尾的上限）；notes 句尾的括号；ctx 解析上下文

import { re, int, namesIn, BONDS, STATUS, statusOf, WHO_PHRASE, whoOf } from './text.js';

const STAT = { 攻击力: 'atkPct', 生命值: 'hpPct', 生命上限: 'hpPct', 防御力: 'defPct' };
const FLAT = { 攻击力: 'atkFlat', 生命值: 'hpFlat', 生命上限: 'hpFlat' };
const buff = (who, stat, value) => ({ t: 'buff', who, stat, value, dur: 'battle' });

/** “攻击力+1%”“攻击力和生命值+2%”“攻击速度+0.5”“技力自然回复速度+0.15/秒”“再部署时间-1.5%” → 属性提升。build(m, who, value) */
const STAT_NAME = '(?:攻击力|生命值|生命上限|防御力)';
const STATS = [
  {
    re: new RegExp(`^(${STAT_NAME}(?:和${STAT_NAME})*)\\+(\\d+(?:\\.\\d+)?)%$`),
    build: (m, who, value) => m[1].split('和').map((k) => buff(who, STAT[k], value(Number(m[2]) / 100))),
  },
  { re: /^基础(攻击力|生命值|生命上限)\+(\d+)$/, build: (m, who, value) => [buff(who, FLAT[m[1]], value(Number(m[2])))] },
  { re: /^(?:技力自然|自然技力)(?:恢复|回复)速度\+(\d+(?:\.\d+)?)\/秒$/, build: (m, who, value) => [buff(who, 'spRegen', value(Number(m[1])))] },
  { re: /^每秒回复(\d+(?:\.\d+)?)(?:点)?生命(?:值)?$/, build: (m, who, value) => [buff(who, 'hpRegen', value(Number(m[1])))] },
  { re: /^(?:攻击速度|攻速)\+(\d+(?:\.\d+)?)$/, build: (m, who, value) => [buff(who, 'aspd', value(Number(m[1])))] },
  { re: /^受到的(物理和法术)?伤害-(\d+(?:\.\d+)?)%$/, build: (m, who, value) => [buff(who, m[1] ? 'physArtsTakenPct' : 'takenPct', value(-Number(m[2]) / 100))] },
  { re: /^技力消耗-(\d+(?:\.\d+)?)%$/, build: (m, who, value) => [buff(who, 'spCostPct', value(-Number(m[1]) / 100))] },
  { re: /^造成的(?:物理和法术)?伤害变为弱点伤害$/, build: (m, who) => [{ t: 'weakness', who, dur: 'battle' }] },
  { re: /^部署费用-(\d+(?:\.\d+)?)%$/, build: (m, who, value) => [buff(who, 'costPct', value(-Number(m[1]) / 100))] },
  { re: /^移动速度-(\d+(?:\.\d+)?)%$/, build: (m, who, value) => [buff(who, 'moveSpeedPct', value(-Number(m[1]) / 100))] },
  { re: /^攻击无视(\d+(?:\.\d+)?)%防御力和法术抗性$/, build: (m, who, value) => [buff(who, 'ignoreDefPct', value(Number(m[1]) / 100))] },
  { re: /^初始技力\+(\d+)$/, build: (m, who, value) => [buff(who, 'initSp', value(Number(m[1])))] },
  // “攻击力每携带1件装备+50%”：每名对象数自己携带的装备
  {
    re: new RegExp(`^(${STAT_NAME})每携带1件(进阶)?装备\\+(\\d+(?:\\.\\d+)?)%$`),
    build: (m, who) => [buff(who, STAT[m[1]], { n: 0, per: { what: m[2] ? 'advItems' : 'items', add: Number(m[3]) / 100 } })],
  },
  // “造成的伤害+20%”“伤害提升至120%”（原版的 dmgDealtMul）
  { re: /^(?:造成的?)?伤害(?:提升至(\d+(?:\.\d+)?)%|\+(\d+(?:\.\d+)?)%)$/, build: (m, who, value) => [buff(who, 'dmgPct', value(m[1] ? (Number(m[1]) - 100) / 100 : Number(m[2]) / 100))] },
  { re: /^再部署时间(?:-|减少)(\d+(?:\.\d+)?)%$/, build: (m, who, value) => [buff(who, 'respawnPct', value(-Number(m[1]) / 100))] },
];

/** 属性提升：无法识别时返回 null。 */
function statSteps(s, who, value) {
  for (const p of STATS) {
    const m = p.re.exec(s);
    if (m) return p.build(m, who, value);
  }
  return null;
}

const plain = (n) => ({ n });
/** 属性的数值：句首有“每有…”或“受层数影响”时随之变化，否则为固定的数。 */
const statValue = ({ value }) => {
  const v = value(1);
  return v.per || v.layer ? value : plain;
};

/**
 * 属性提升的整段：“攻击速度+12（至多+300），持续8秒”“攻击力+5%，生命值+5%”。
 * 每项可以带“（至多+N）”（叠加的上限），句尾可以带“，持续N秒”“，持续至被击倒或战斗结束”；whoBond 为对象只算的盟约；
 * mk(n) → 数值（默认为固定的数）。“攻击力、生命值+20%”是同一个数值的几项属性。无法识别时返回 null。
 */
function statBody(s, who, whoBond = [], mk = plain) {
  let body = s.replace(new RegExp(`(${STAT_NAME})[、，](?=${STAT_NAME}(?:[、，和]${STAT_NAME})*\\+)`, 'g'), '$1和');
  let sec = null;
  let death = false;
  body = body.replace(/，持续至战斗结束$/, '').replace(/，持续至(?:该干员)?被击倒或战斗结束$/, () => ((death = true), ''));
  const d = /，持续(\d+(?:\.\d+)?)秒$/.exec(body);
  if (d) {
    body = body.slice(0, d.index);
    sec = Number(d[1]);
  }
  const out = [];
  for (const part0 of body.split(/[，、]/)) {
    let part = part0;
    let max = null;
    const c = /（至多\+?(\d+(?:\.\d+)?)(%?)）$/.exec(part);
    if (c) {
      part = part.slice(0, c.index);
      max = Number(c[1]) / (c[2] ? 100 : 1);
    }
    const got = statSteps(part, who, mk);
    if (!got) return null;
    for (const b of got) {
      out.push({ ...b, ...(whoBond.length ? { whoBond } : {}), ...(max != null ? { max: { n: max } } : {}), ...(sec != null ? { dur: 'sec', sec: { n: sec } } : {}), ...(death ? { dur: 'death' } : {}) });
    }
  }
  return out;
}

/**
 * 属性提升的主体：“所有干员”“我方干员”“【X】干员”“携带装备的【X】干员”“高台干员”“精锐状态的干员”“【灵巧】干员及周围4格的干员”，
 * 后面可以带“的”（“精锐干员的攻击力”）。
 */
const STAT_SUBJECT = /^(?:使)?(所有|全体|我方)?(携带装备的)?(非精锐|精锐)?((?:【[^】]+】)*)(地面|高台|精锐状态的|精锐)?干员(?:及周围([48])格的干员)?的?/;
const KIND_WHO = { 地面: 'ground', 高台: 'ranged', 非精锐: 'nonElite' };
/** 只有“每有…”的数值（加上句尾的上限）。 */
const perValue = (per, notes) => ({ n: 0, per: { ...per, ...(per.every > 1 ? {} : { every: undefined }) }, ...(notes.max ? { max: notes.max } : {}) });

/** “【坚守】干员”“本盟约干员”：本盟约为 members，其他盟约为按盟约筛选的所有干员。找不到盟约时为 null。 */
const bondWho = (name, { bond, ctx }) => {
  if (name === '本盟约') return ctx.attach === 'bond' || ctx.attach === 'addon' ? { who: 'members' } : null;
  const b = bond(name.slice(1, -1));
  if (!b) return null;
  return b === 'this' ? { who: 'members' } : { who: 'allies', whoBond: [b] };
};
const DMG_NAME = { 物理: 'phys', 法术: 'arts', 真实: 'true' };

const ACTIONS = [
  {
    // 伤害分摊、反伤（见 clauses.js 的 REWRITES）：只在战斗开始时
    re: /^(【[^】]+】)干员平均承担其他干员所受伤害的(\d+)%$/,
    side: 'battle',
    build(m, env) {
      const w = env.when?.t === 'battleStart' ? bondWho(m[1], env) : null;
      return w ? [{ t: 'shareDamage', ...w, p: { n: Number(m[2]) / 100 } }] : undefined;
    },
  },
  {
    re: /^(【[^】]+】)干员受到伤害时使伤害来源受到(\d+(?:\.\d+)?)点(物理|法术|真实)伤害，每名干员每(\d+(?:\.\d+)?)秒至多1次(?:，并附加持续(\d+(?:\.\d+)?)秒的(\d+)%脆弱)?$/,
    side: 'battle',
    build(m, env) {
      const { value } = env;
      const w = env.when?.t === 'battleStart' ? bondWho(m[1], env) : null;
      if (!w) return undefined;
      return [{
        t: 'thorns', ...w, value: value(Number(m[2])), dmg: DMG_NAME[m[3]], cd: { n: Number(m[4]) },
        fragile: { n: m[6] ? Number(m[6]) / 100 : 0 }, fragileSec: { n: m[5] ? Number(m[5]) : 5 },
      }];
    },
  },
  {
    // 伤害结算之前（“攻击海怪敌人时，攻击力提升至150%”“…攻击束缚状态的敌人造成的伤害提升1%”）
    re: /^(攻击力提升至|造成的伤害提升至|伤害提升至|造成的伤害提升)(\d+(?:\.\d+)?)%$/,
    side: 'battle',
    build: (m, { when, value }) => (when?.t === 'beforeHit'
      ? [{ t: 'hitScale', mode: m[1] === '攻击力提升至' ? 'atk' : m[1].endsWith('至') ? 'to' : 'add', value: value(Number(m[2]) / 100) }] : undefined),
  },
  {
    // “【A】【B】每叠加3层，本干员攻击力+1%，攻击速度+0.5”：属性随这些已激活盟约的层数增加
    // 授予的特质里省略“本干员”（“【卡西米尔】每叠加3层，攻击速度+1”）：读不出属性时交给其他写法
    // “本干员部署后100秒内基础攻击力+10”：持续秒数从上场算起（一直生效的效果在上场时加上）
    re: re(`^(${BONDS.slice(1, -1)}|核心盟约)(?:盟约)?每叠加(\\d+)层，(本干员)?(?!使)(?:部署后(\\d+)秒内)?(.+)$`),
    side: 'battle',
    build(m, { bonds }) {
      const ids = m[1] === '核心盟约' ? ['core'] : bonds(namesIn(m[1]));
      if (!ids) return null;
      const every = Number(m[2]);
      const layered = (n) => ({ n: 0, layer: { add: n, every, bond: ids.length > 1 ? ids : ids[0] } });
      const out = [];
      for (const part of m[5].split(/[，、]/)) {
        const got = statSteps(part, 'self', layered);
        if (!got) return m[3] ? null : undefined;
        out.push(...got);
      }
      return m[4] ? out.map((b) => ({ ...b, dur: 'sec', sec: { n: Number(m[4]) } })) : out;
    },
  },
  {
    // “【阿戈尔】盟约每叠加20层，使自身及周围四格的干员攻击力+1%，持续30秒”
    re: re(`^${BONDS}盟约每叠加(\\d+)层，使(自身及周围四格的干员|自身及身前一格的?干员|自身及身后一格的?干员)(.+?)，持续(\\d+)秒$`),
    side: 'battle',
    build(m, { bonds }) {
      const ids = bonds(namesIn(m[1]));
      if (!ids) return null;
      const who = m[3].includes('周围') ? 'selfAround4' : m[3].includes('身前') ? 'selfFront' : 'selfBehind';
      const layered = (n) => ({ n: 0, layer: { add: n, every: Number(m[2]), bond: ids.length > 1 ? ids : ids[0] } });
      const got = statSteps(m[4], who, layered);
      return got ? got.map((b) => ({ ...b, dur: 'sec', sec: Number(m[5]) })) : null;
    },
  },
  {
    re: STAT_SUBJECT,
    build(m, env, s) {
      const { bonds } = env;
      const rest = s.slice(m[0].length);
      const names = namesIn(m[4]);
      // “精锐【协防干员】干员”“非精锐【X】干员”：写在盟约名前面的精锐与否
      const kind = m[3] ?? m[5];
      if (!rest || !(m[1] || m[2] || names.length || kind)) return undefined;
      if (m[3] && m[5]) return null;
      const ids = names.length ? bonds(names) : [];
      if (!ids) return null;
      const self = ids.length === 1 && ids[0] === 'this';
      // “本盟约干员及周围4格的干员”：以本盟约的各干员为准
      if (m[6]) return self && !m[2] && !kind ? statBody(rest, m[6] === '4' ? 'selfAround4' : 'selfAround8', [], statValue(env)) ?? undefined : undefined;
      const who = m[2] ? 'equipped' : kind ? KIND_WHO[kind] ?? 'elite' : self ? 'members' : 'allies';
      return statBody(rest, who, who === 'members' ? [] : ids, statValue(env)) ?? undefined;
    },
  },
  // 策略的写法：“场上剩余我方单位攻击力+20%”（包括召唤物）、“场上有同名干员的干员攻击力+30%”
  { re: /^场上(?:剩余|所有)?我方单位(.+)$/, side: 'battle', build: (m, env) => statBody(m[1], 'units', [], statValue(env)) ?? undefined },
  { re: /^场上有同名干员的干员(.+)$/, side: 'battle', build: (m, env) => statBody(m[1], 'sameName', [], statValue(env)) ?? undefined },
  {
    // 盟约中的写法：“所有成员”“本盟约干员”指本盟约的干员（“【本盟约名】干员”见上一行）
    re: /^(?:所有|全体)?(?:成员|盟约成员|本盟约干员)(.+)$/,
    build: (m, env) => (env.ctx.attach === 'bond' || env.ctx.attach === 'addon' ? statBody(m[1], 'members', [], statValue(env)) ?? undefined : undefined),
  },
  { re: /^(?:自身)?(?:在本场战斗内的)?/, build: (m, env, s) => statBody(s.slice(m[0].length), 'self', [], statValue(env)) ?? undefined },
  { re: /^购买价格为(\d+)$/, build: (m) => [{ t: 'price', who: 'self', value: { n: Number(m[1]) }, set: 'set' }] },
  {
    // 盟约“首次到达N层”的：“所有【远见】干员购买价格永久-1资金”“调度中心内所有干员的购买价格永久减少1资金”（“额外”是相对上一行说的）
    re: re(`^(?:调度中心内)?所有${BONDS}?干员的?购买价格(?:额外)?永久(?:-|减少){N}资金$`),
    side: 'prep',
    build(m, { bonds, when, value }) {
      const ids = m[1] ? bonds(namesIn(m[1])) : [];
      // 永久：要有触发的时机；对象只能是本盟约干员或所有干员
      if (!when || !ids || ids.length > 1 || (ids.length === 1 && ids[0] !== 'this')) return null;
      return [{ t: 'price', who: ids.length ? 'members' : 'allies', value: value(-int(m[2])), set: 'add' }];
    },
  },
  // “每回合购买的首名【谢拉格】干员消耗资金为1”（句首读出时机和条件）
  { re: re('^消耗资金为{N}$'), side: 'prep', build: (m, { when, value }) => (when?.t === 'pricing' ? [{ t: 'price', who: 'allies', value: value(int(m[1])), set: 'set' }] : null) },
  { re: /^售出价格为(\d+)$/, build: (m) => [{ t: 'sellPrice', value: { n: Number(m[1]) }, set: 'set' }] },
  { re: /^自身售出价格\+(\d+)$/, build: (m, { value }) => [{ t: 'sellPrice', value: value(Number(m[1])), set: 'add' }] },
  { re: re('^(?:使|进入)?(?:下个休整期|下回合)额外获得{N}资金$'), build: (m, { value }) => [{ t: 'nextFunds', value: value(int(m[1])) }] },
  { re: /^转化(\d+)层【([^】]+)】临时层数为固定层数$/, side: 'prep', build: (m, { bond, value }) => (bond(m[2]) ? [{ t: 'convertTemp', bond: bond(m[2]), value: value(int(m[1])) }] : null) },
  { re: re('^获得{N}次免费刷新$'), build: (m, { value }) => [{ t: 'freeRefresh', value: value(int(m[1])) }] },
  { re: re('^获得(?:一次)?{N}资金$'), build: (m, { value }) => [{ t: 'funds', value: value(int(m[1])) }] },
  { re: /^立刻(?:复活|重新部署)$/, side: 'battle', build: () => [{ t: 'revive', who: 'self' }] },
  { re: re('^下回合开始时资金\\+{N}$'), side: 'prep', build: (m, { value }) => [{ t: 'nextFunds', value: value(int(m[1])) }] },
  { re: re('^使?(?:场上)?所有(?:我方)?干员(?:的)?技力\\+{N}$'), side: 'battle', build: (m, { value }) => [{ t: 'sp', who: 'allies', value: value(int(m[1])) }] },
  {
    // “造成伤害时额外附加一次37%攻击力的法术伤害”
    re: /^(?:额外)?附加一次(\d+(?:\.\d+)?)%攻击力的(物理|法术|真实)伤害$/,
    side: 'battle',
    build: (m, { value }) => [{ t: 'damage', who: 'target', dmg: { 物理: 'phys', 法术: 'arts', 真实: 'true' }[m[2]], value: value(Number(m[1]) / 100), flat: 'atk' }],
  },
  {
    // “触发身前一格的其他干员的“获得时”类效果”
    re: /^触发(身前一格|身后一格|身前两格)的(?:其他)?干员的“(获得时|休整期结束时|进入休整期时)”类?(?:效果|特质)$/,
    side: 'prep',
    build: (m) => [{ t: 'triggerTrait', dir: { 身前一格: 'front', 身后一格: 'behind', 身前两格: 'front2' }[m[1]], kind: { 获得时: 'gain', 休整期结束时: 'prepEnd', 进入休整期时: 'prepStart' }[m[2]] }],
  },
  // 场上一名有这种特质的干员（顺序写在句尾的括号里，没写时整句读不出）
  {
    re: /^触发场上一名拥有“(获得时|休整期结束时|进入休整期时)”的干员的特质$/,
    side: 'prep',
    build: (m, { notes }) => (notes.order === 'topRight' ? [{ t: 'triggerTrait', dir: 'topRight', kind: { 获得时: 'gain', 休整期结束时: 'prepEnd', 进入休整期时: 'prepStart' }[m[1]] }] : null),
  },
  {
    re: /^触发战场上一名干员的(获得时|休整期结束时|进入休整期时)效果一次$/,
    side: 'prep',
    build: (m, { notes }) => (notes.order === 'rightBottom' ? [{ t: 'triggerTrait', dir: 'rightBottom', kind: { 获得时: 'gain', 休整期结束时: 'prepEnd', 进入休整期时: 'prepStart' }[m[1]] }] : null),
  },
  { re: /^本干员的特质与其相同$/, side: 'prep', build: (m, { when }) => (when?.t === 'prepStart' || when?.t === 'prepEnd' ? [{ t: 'triggerTrait', dir: 'front', kind: when.t, as: 'self' }] : null) },
  { re: /^使下次刷新不消耗资金$/, side: 'prep', build: () => [{ t: 'freeRefresh', value: { n: 1 } }] },
  { re: /^吹过一阵寒风(?:，)?使(?:所有)?敌人(?:受到)?寒冷(\d+(?:\.\d+)?)秒$/, side: 'battle', build: (m) => [{ t: 'wind', sec: { n: Number(m[1]) } }] },
  // 工程里的召唤物：“在场上放一台冰淇淋机”“召唤2个“冰淇淋机””，以及积木自己的写法“场上出现2个“冰淇淋机””
  {
    re: re('^(?:在)?(?:(场上|地图最左侧|触发者周围))?(?:放置?|召唤|出现|部署|摆放?|生成)出?(?:{N}[台个架只座名具辆])?[“"]?([^“”"，、。；]+)[”"]?$'),
    side: 'battle',
    build: (m, { when, ctx }) => {
      const token = ctx.tokenByName?.(m[3]);
      const count = m[2] ? int(m[2]) : 1;
      if (!token) return undefined;
      return when && count >= 1 && count <= 8 ? [{ t: 'summon', token, count, place: { 地图最左侧: 'left', 触发者周围: 'around' }[m[1]] ?? 'near' }] : null;
    },
  },
  // 只在“开启技能时”有效（vocab.js 的 ACTIONS.ammo.only）
  { re: /^获得的弹药量\+(\d+(?:\.\d+)?)%$/, side: 'battle', build: (m, { when, value }) => (when?.t === 'skillStart' ? [{ t: 'ammo', who: 'self', value: value(Number(m[1]) / 100) }] : undefined) },
  // “回复数次1.5%最大生命值”：官方按3次（立即一次，之后每秒一次）
  { re: /^(?:自身)?回复(数次)?(\d+(?:\.\d+)?)%最大生命值$/, side: 'battle', build: (m, { value }) => [{ t: 'heal', who: 'self', value: value(Number(m[2]) / 100), ...(m[1] ? { times: 3 } : {}) }] },
  { re: re('^(?:立刻|立即)(?:回复|获得){N}点(?:技力|sp)$'), side: 'battle', build: (m, { value }) => [{ t: 'sp', who: 'self', value: value(int(m[1])) }] },
  {
    re: re('^为((?:【[^】]+】)+)叠加{N}层临时层数$'),
    side: 'battle',
    build(m, { bonds, value, notes }) {
      const ids = bonds(namesIn(m[1]));
      return ids ? [{ t: 'layers', which: 'pick', bond: ids, value: value(int(m[2])), temp: 'yes', cap: notes.battleCap ?? 0 }] : null;
    },
  },
  // “攻击使目标失去特殊能力2秒”（原版为沉默，同时攻击的几个敌人都算）
  { re: /^使目标失去特殊能力(\d+(?:\.\d+)?)秒$/, side: 'battle', build: (m, { when }) => (when?.t === 'attack' ? [{ t: 'status', who: 'targets', status: 'silence', sec: { n: Number(m[1]) } }] : null) },
  { re: re(`^使目标陷入{N}秒${STATUS}$`), side: 'battle', build: (m) => [{ t: 'status', who: 'target', status: statusOf(m[2]), sec: { n: int(m[1]) } }] },
  {
    // 官方特质的叠层上限（REWRITES 已改为战斗开始时）
    re: new RegExp(`^(?:${WHO_PHRASE}|(场上其他与自身拥有相同盟约的干员))叠层上限\\+(\\d+)(%?)$`),
    side: 'battle',
    build(m, { bonds, when }) {
      if (when?.t !== 'battleStart') return null;
      const { who, bondNames } = m[5] ? { who: 'sameBond', bondNames: [] } : whoOf(m, 1);
      const whoBond = bondNames.length ? bonds(bondNames) : [];
      if (!whoBond) return null;
      const stat = m[7] ? 'layerCapPct' : 'layerCap';
      return [{ t: 'buff', who, ...(whoBond.length ? { whoBond } : {}), stat, value: { n: Number(m[6]) / (m[7] ? 100 : 1) }, dur: 'battle' }];
    },
  },
  {
    // “被击倒时召唤整备区的一名【卡西米尔】干员（优先选择最右侧）上场”“…最右侧的【卡西米尔】【突袭】干员上场，并使自身及被召唤干员已激活的盟约层数+6（每名干员每回合至多叠加12层）”
    re: /^召唤整备区(?:的一名|最右侧的)((?:【[^】]+】)+)干员(?:（优先选择最右侧）)?上场(?:，并使自身及被召唤干员已激活的盟约层数\+(\d+))?$/,
    side: 'battle',
    build(m, { bonds, when, notes }) {
      const ids = bonds(namesIn(m[1]));
      if (!ids || when?.t !== 'death' || when.who !== 'self' || (m[2] ? !notes.unitCap : notes.unitCap)) return null;
      return [{ t: 'benchSummon', bond: ids, ...(m[2] ? { withLayers: 'yes', layers: Number(m[2]), cap: notes.unitCap } : { withLayers: 'no' }) }];
    },
  },
  {
    re: /^使场上所有敌人(侵蚀|灼燃|神经|凋亡)损伤冷却恢复速度\+(\d+(?:\.\d+)?)%$/,
    side: 'battle',
    build: (m, { value }) => [{ t: 'burstRecover', element: { 侵蚀: 'erosion', 灼燃: 'burn', 神经: 'neural', 凋亡: 'apoptosis' }[m[1]], value: value(Number(m[2]) / 100) }],
  },
  {
    // 【聚合】：“【聚合】干员攻击范围内的我方单位每秒回复攻击力5%的生命值和攻击力3%的元素损伤”
    re: /^(【[^】]+】)干员攻击范围内的我方单位每秒回复攻击力(\d+(?:\.\d+)?)%的生命值(?:和攻击力(\d+(?:\.\d+)?)%的元素损伤)?$/,
    side: 'battle',
    build(m, env) {
      const w = !env.when || ['always', 'battleStart'].includes(env.when.t) ? bondWho(m[1], env) : null;
      return w ? [{ t: 'rangeRegen', ...w, value: env.value(Number(m[2]) / 100), ep: m[3] ? env.value(Number(m[3]) / 100) : { n: 0 } }] : undefined;
    },
  },
  {
    // 【聚合】：“【聚合】干员攻击范围内的所有干员获得10%的庇护”
    re: /^(【[^】]+】)干员攻击范围内的所有干员获得(\d+(?:\.\d+)?)%的庇护$/,
    side: 'battle',
    build(m, env) {
      const w = !env.when || ['always', 'battleStart'].includes(env.when.t) ? bondWho(m[1], env) : null;
      return w ? [{ t: 'rangeShelter', ...w, value: env.value(Number(m[2]) / 100) }] : undefined;
    },
  },
  {
    // 【叙拉古】第三期（见 clauses.js 的 REWRITES）
    re: /^(【[^】]+】|本盟约)干员每次对敌人造成伤害时有(\d+)%概率使其随机获得一种异常状态，持续(\d+(?:\.\d+)?)秒$/,
    side: 'battle',
    build(m, env) {
      const w = env.when?.t === 'battleStart' ? bondWho(m[1], env) : null;
      return w ? [{ t: 'randomStatus', ...w, p: { n: Number(m[2]) / 100 }, sec: env.value(Number(m[3])) }] : undefined;
    },
  },
  {
    re: /^敌人存在(\d+)种或以上异常状态时每秒对自身及周围的敌人造成(\d+(?:\.\d+)?)点真实伤害$/,
    side: 'battle',
    build(m, env) {
      const w = env.when?.t === 'battleStart' ? bondWho('本盟约', env) : null;
      return w ? [{ t: 'abnormalBurst', ...w, n: Number(m[1]), value: env.value(Number(m[2])) }] : undefined;
    },
  },
  {
    // 第二期【奥术】：“【奥术】干员造成法术伤害时使目标受到的法术伤害提升20%，持续3秒”
    re: /^(【[^】]+】|本盟约)干员造成法术伤害时使目标受到的法术伤害提升(\d+(?:\.\d+)?)%，持续(\d+(?:\.\d+)?)秒$/,
    side: 'battle',
    build(m, env) {
      const w = !env.when || ['always', 'battleStart'].includes(env.when.t) ? bondWho(m[1], env) : null;
      return w ? [{ t: 'artsVuln', ...w, value: env.value(Number(m[2]) / 100), sec: env.value(Number(m[3])) }] : undefined;
    },
  },
  // 第三期【奥术】第 2 档（见 clauses.js 的 REWRITES）：“场上所有敌人每次受到伤害时法术抗性-1（至多-30）”“【奥术】干员攻击范围内的敌人隐匿效果失效”
  {
    re: /^场上所有敌人受到伤害后法术抗性降低(\d+)点，累计下限为(-?\d+(?:\.\d+)?)$/,
    side: 'battle',
    build: (m, env) => (!env.when || ['always', 'battleStart'].includes(env.when.t) ? [{ t: 'resShred', step: Number(m[1]), floor: env.value(Number(m[2])) }] : undefined),
  },
  {
    re: /^(【[^】]+】|本盟约)干员攻击范围内的敌人隐匿效果失效$/,
    side: 'battle',
    build(m, env) {
      const w = !env.when || ['always', 'battleStart'].includes(env.when.t) ? bondWho(m[1], env) : null;
      return w ? [{ t: 'revealStealth', ...w }] : undefined;
    },
  },
  // 第二期【卡西米尔】第 2 档（见 clauses.js 的 REWRITES）
  {
    re: /^(【[^】]+】|本盟约)干员阻挡敌人期间每(\d+(?:\.\d+)?)秒对周围敌人造成攻击力(\d+(?:\.\d+)?)%的真实伤害和(\d+(?:\.\d+)?)秒晕眩$/,
    side: 'battle',
    build(m, env) {
      const w = !env.when || ['always', 'battleStart'].includes(env.when.t) ? bondWho(m[1], env) : null;
      return w ? [{ t: 'blockPulse', ...w, every: Number(m[2]), value: env.value(Number(m[3]) / 100), stun: env.value(Number(m[4])), radius: 0.8 }] : undefined;
    },
  },
  {
    re: /^(【[^】]+】|本盟约)干员未阻挡敌人期间攻击附带攻击力(\d+(?:\.\d+)?)%的真实伤害$/,
    side: 'battle',
    build(m, env) {
      const w = !env.when || ['always', 'battleStart'].includes(env.when.t) ? bondWho(m[1], env) : null;
      return w ? [{ t: 'unblockedRider', ...w, value: env.value(Number(m[2]) / 100) }] : undefined;
    },
  },
  {
    // 第二期【叙拉古】第 2 档（见 clauses.js 的 REWRITES）：隐匿时长与第 1 档的“持续{1}秒”相同，按官方数据的 {1} 取数值
    re: /^(【[^】]+】|本盟约)干员每次上场都进入与第1档等时长的隐匿状态，脱离隐匿(\d+(?:\.\d+)?)秒内仍算，期间造成伤害有(\d+(?:\.\d+)?)%概率追加(\d+(?:\.\d+)?)点真实伤害并恐惧(\d+(?:\.\d+)?)秒$/,
    side: 'battle',
    build(m, env) {
      const w = env.when?.t === 'battleStart' ? bondWho(m[1], env) : null;
      const d = env.ctx.templateParams && env.ctx.templateParams.get(1);
      if (!w || !d || !(d.base > 0)) return undefined;
      const sec = { n: d.base, ...(d.perStack ? { layer: { add: d.perStack, every: 1, bond: 'this' } } : {}) };
      return [{ t: 'stealthAmbush', ...w, sec, end: { n: Number(m[2]) }, p: { n: Number(m[3]) / 100 }, value: env.value(Number(m[4])), fear: { n: Number(m[5]) } }];
    },
  },
  // 【炎】：“全场敌人元素损伤恢复速度增加40%”（原版的 EP_BREAK_RECOVER_SPEED：爆发后的冷却）
  { re: /^全场敌人元素损伤恢复速度增加(\d+(?:\.\d+)?)%$/, side: 'battle', build: (m, { value }) => [{ t: 'burstRecover', element: 'all', value: value(Number(m[1]) / 100) }] },
  {
    // 【炎】：“【炎】干员每次攻击时造成攻击力6%的随机元素损伤”：战斗开始时生效
    re: /^(【[^】]+】)干员每次攻击时造成攻击力(\d+(?:\.\d+)?)%的随机元素损伤$/,
    side: 'battle',
    build(m, env) {
      const { value } = env;
      const w = env.when?.t === 'battleStart' ? bondWho(m[1], env) : null;
      return w ? [{ t: 'elementRider', ...w, value: value(Number(m[2]) / 100), element: 'random' }] : undefined;
    },
  },
  {
    // “每次造成伤害时使目标移动速度-1%，持续3秒”：与原版相同，同一效果再次触发时替换（重新计时），不叠加
    re: /^使目标(.+，持续\d+(?:\.\d+)?秒)$/,
    side: 'battle',
    build(m, env) {
      if (!['hitDealt', 'attack'].includes(env.when?.t)) return null;
      const got = statBody(m[1], 'target', [], statValue(env));
      return got && got.every((b) => b.t === 'buff') ? got.map((b) => ({ ...b, stack: 'no' })) : null;
    },
  },
  {
    // “攻击范围内每有一名敌人被击倒使攻击范围内及整备区中的干员再部署时间-3秒”
    re: /^使?(攻击范围内及整备区中|攻击范围内|整备区中)的干员再部署时间-(\d+(?:\.\d+)?)秒$/,
    side: 'battle',
    build: (m, { value }) => [{ t: 'respawnCut', scope: { 攻击范围内及整备区中: 'rangeBench', 攻击范围内: 'range', 整备区中: 'bench' }[m[1]], value: value(Number(m[2])) }],
  },
  { re: /^(?:使其额外层数|每次提升的层数额外)\+(\d+)$/, side: 'battle', build: (m, { when, value }) => (when?.t === 'layerGain' ? [{ t: 'layerBonus', value: value(Number(m[1])) }] : null) },
  // “获得1层护盾（最多1层）”：每次获得时护盾层数改为这个数，括号里的上限要与之相同
  {
    re: re('^(?:自身)?获得{N}层护盾$'),
    side: 'battle',
    build: (m, { notes }) => (notes.most == null || notes.most === int(m[1]) ? [{ t: 'shield', who: 'self', value: { n: int(m[1]) } }] : null),
  },
  { re: re('^使?周围[4四]格随机(?:1|一)名干员(?:回复|获得){N}点(?:技力|sp)$'), side: 'battle', build: (m, { value }) => [{ t: 'sp', who: 'around4One', value: value(int(m[1])) }] },
  {
    re: re(`^(?:使)?${WHO_PHRASE}(?:回复|获得){N}点(?:技力|sp)$`),
    side: 'battle',
    build(m, { value, bonds }) {
      const { who, bondNames } = whoOf(m, 1);
      const whoBond = bondNames.length ? bonds(bondNames) : [];
      return whoBond ? [{ t: 'sp', who, ...(whoBond.length ? { whoBond } : {}), value: value(int(m[5])) }] : null;
    },
  },
  // 原版的随机装备（pool_equip_normal）总是不高于调度中心等级，说明里写不写都一样
  { re: re('^获得{N}件随机装备$'), build: (m, { value }) => [{ t: 'item', source: 'random', count: value(int(m[1])) }] },
  { re: re('^获得{N}件当前调度中心等级的随机装备$'), build: (m, { value }) => [{ t: 'item', source: 'random', tier: 'exact', count: value(int(m[1])) }] },
  {
    // “进阶<博士投影>”为进阶装备（编辑器的装备列表中名字为“进阶博士投影”）
    re: re('^获得{N}[件个](?:特殊装备|特殊法术)?(进阶)?<([^<>]+)>$'),
    build(m, { value, ctx }) {
      const item = ctx.itemByName?.((m[2] ?? '') + m[3]);
      return item ? [{ t: 'item', item, count: value(int(m[1])) }] : null;
    },
  },
  {
    re: re('^获得{N}(?:[件个枚]“([^”]+)”|件([^“”，、]+))$'),
    build(m, { value, ctx }) {
      const item = ctx.itemByName?.(m[2] ?? m[3]);
      return item ? [{ t: 'item', item, count: value(int(m[1])) }] : null;
    },
  },
  {
    // “<售出时>变为烛煌（或对应的原型干员）”“变为2个烛煌”：与官方相同，售出后从补给池中获得
    re: /^变为(?:(\d+)个)?([^，、（）【】“”]+)$/,
    side: 'prep',
    build(m, { value, when, ctx }) {
      const id = ctx.chessByName?.(m[2]) ?? null;
      if (!id || when?.t !== 'sold') return null;
      return [{ t: 'chess', source: 'pick', chess: id, fromPool: 'yes', count: value(m[1] ? Number(m[1]) : 1) }];
    },
  },
  // 原版的“当前人数最多盟约的干员”总是不高于调度中心等级（SERVER_MOST_BOND）
  {
    re: re('^(?:随机)?获得{N}[名个]当前人数最多盟约的干员$'),
    side: 'prep',
    build: (m, { value, notes }) => [{ t: 'chess', source: 'random', bond: 'most', tier: 'shop', notSelf: notes.notSelf ? 'yes' : 'no', count: value(int(m[1])) }],
  },
  {
    // “获得一名不高于当前调度中心等级的随机干员”“获得1名【维多利亚】干员（等阶不高于当前调度中心）”：只认写明了等阶的
    re: re('^(?:随机)?获得{N}名(不高于当前调度中心等级的)?(?:随机)?(?:(【[^】]+】)|随机的?)?干员$'),
    side: 'prep',
    build(m, { value, notes, bond, ctx }) {
      // 策略“获得1名【维多利亚】干员”不写等阶：与原版的 gain_bond_char_per_round 相同，先不高于调度中心等级，没有时任意等阶
      const any = !m[2] && !notes.shopCap && m[3] && ctx.attach === 'band';
      if (!m[2] && !notes.shopCap && !any) return undefined;
      const b = m[3] ? bond(m[3].slice(1, -1)) : '';
      if (b == null) return null;
      return [{ t: 'chess', source: 'random', bond: b, tier: any ? 'shopAny' : 'shop', notSelf: 'no', count: value(int(m[1])) }];
    },
  },
  {
    // “获得1名4阶及以上随机的精锐【拉特兰】干员”：与原版 shopEligible 随机池的 minTier、golden 相同
    re: re('^获得{N}名(\\d)阶及以上随机的(精锐)?(?:【([^】]+)】|([^【】]+?))干员$'),
    side: 'prep',
    build(m, { value, bond }) {
      const b = bond(m[4] ?? m[5]);
      if (!b) return null;
      return [{ t: 'chess', source: 'random', bond: b, tier: 'min', minTier: int(m[2]), elite: m[3] ? 'yes' : 'no', notSelf: 'no', count: value(int(m[1])) }];
    },
  },
  {
    // “获得1个野鬃或灰毫，小概率获得远牙”“获得1件“盟约之币”或“萨尔贡浓茶”，有小概率发现“黄沙罗盘””“获得一件A、B或C，重复一次”
    // 官方数据中“重复2次”共2件，“重复一次”也是共2件。官方说明不写概率，按原版随机池的权重算（ctx.poolOdds），算不出时无法识别。
    // “获得一件维式重锤，小概率获得特殊维式重锤”：只写一件时要有后面的“小概率”；“特殊X”是名字以 X 结尾的其他装备中
    // 原版随机池里有的那几件，由 poolOdds 按池换成具体的装备
    re: re('^(?:随机)?获得{N}([名个件])((?:“[^”]+”|[^，“”])+?(?:或(?:“[^”]+”|[^，“”])+?)?)(?:，重复(\\d+|一)次)?(?:，有?小?概率(?:获得|发现)((?:“[^”]+”|[^，“”])+))?$'),
    side: 'prep',
    build(m, { value, ctx }) {
      const names = (s) => s.split(/、|或/).map((n) => n.replace(/^“|”$/g, ''));
      const ids = (list, by) => list.map((n) => by?.(n) ?? null);
      const common = names(m[3]);
      const rare = m[5] ? names(m[5]) : [];
      if (common.length < 2 && !rare.length) return undefined;
      // 干员和装备同名时按量词区分：“件”只找装备。类别（id 的数组）只用于装备，并且要有“小概率”
      let kind = 'item';
      const named = ids([...common, ...rare], ctx.itemByName).filter(Boolean);
      const items = (list) => list.map((n) => {
        const cat = rare.length && !ctx.itemByName?.(n) ? /^特殊(.+)$/.exec(n) : null;
        const got = cat && ctx.itemsEndingWith ? ctx.itemsEndingWith(cat[1]).filter((x) => !named.includes(x)) : [];
        return got.length ? got : ctx.itemByName?.(n) ?? null;
      });
      let pool = items(common);
      let alt = items(rare);
      if (m[2] !== '件' && [...pool, ...alt].some((x) => !x)) {
        kind = 'chess';
        pool = ids(common, ctx.chessByName);
        alt = ids(rare, ctx.chessByName);
      }
      if ([...pool, ...alt].some((x) => !x)) return null;
      const count = value(int(m[1]) * (m[4] === '一' ? 2 : m[4] ? Number(m[4]) : 1));
      if (!rare.length) return [{ t: kind, source: 'list', pool, count }];
      const odds = ctx.poolOdds?.({ kind, common: pool, rare: alt, elite: !!ctx.elite }) ?? null;
      return odds ? [{ t: kind, source: 'odds', pool: odds.common, rare: odds.rare, chance: { n: odds.chance }, count }] : null;
    },
  },
  // ---- 调度中心 ----
  {
    // “获得一次特殊刷新，下次刷新至少出现两名谢拉格干员”（官方特质：新回合开始时的刷新也算）
    re: re('^获得一次特殊刷新[，：]下次刷新至少出现{N}名【?([^【】]+?)】?干员$'),
    side: 'prep',
    build(m, { bond }) {
      const b = bond(m[2]);
      return b ? [{ t: 'specialRefresh', on: 'next', bond: b, count: int(m[1]) }] : null;
    },
  },
  {
    // 策略“博学多通”：留到下次主动刷新，出现的干员全部换成这个盟约的（原版 up_shop_next_refresh_must_present_bond_char）
    re: /^获得1次特殊刷新：此次刷新出现的干员优先为【([^】]+)】干员$/,
    side: 'prep',
    build(m, { bond }) {
      const b = bond(m[1]);
      return b ? [{ t: 'specialRefresh', on: 'manual', bond: b, count: 6 }] : null;
    },
  },
  {
    // 在刷新时改写调度中心：“优先刷新出1名【炎】干员”“至少出现一名等同于当前调度中心等级的干员”
    re: re('^(?:优先刷新出|至少出现){N}名(?:【([^】]+)】|(等同于当前调度中心等级的))干员$'),
    side: 'prep',
    build(m, { bond, when }) {
      if (when?.t !== 'refresh') return null;
      if (m[3]) return [{ t: 'shopChess', kind: 'tier', count: int(m[1]) }];
      const b = bond(m[2]);
      return b ? [{ t: 'shopChess', kind: 'bond', bond: b, count: int(m[1]) }] : null;
    },
  },
  { re: /^必定刷新2名同名干员，并冻结其中一名$/, side: 'prep', build: (m, { when }) => (when?.t === 'refresh' ? [{ t: 'shopCopy' }] : null) },
  { re: re('^随机获得(?:当前)?调度中心(?:中|内)?的{N}名干员$'), side: 'prep', build: (m) => [{ t: 'takeShop', count: int(m[1]) }] },
  { re: /^改为与调度中心中随机(?:一|1)名干员交换$/, side: 'prep', build: (m, { when }) => (when?.t === 'sold' ? [{ t: 'swapShop' }] : null) },
  {
    // “休整期首次主动刷新后的装备购买价格降低为1”：调度中心中的装备（官方只改第一件）
    re: re('^(?:的)?装备购买价格降低为{N}$'),
    side: 'prep',
    build: (m, { value }) => [{ t: 'slotPrice', count: 1, value: value(int(m[1])) }],
  },
  // ---- 招募和三选一 ----
  {
    re: /^进行一次(I|II|III|IV|V|VI)阶干员的免费特殊招募$/,
    side: 'prep',
    build: (m) => [{ t: 'recruit', tier: String(['I', 'II', 'III', 'IV', 'V', 'VI'].indexOf(m[1]) + 1) }],
  },
  { re: /^获得1次额外的晋升奖励$/, side: 'prep', build: (m, { when }) => (when?.t === 'merge' ? [{ t: 'recruit', tier: 'reward' }] : null) },
  {
    // “在调度中心出现3件装备（可能出现更高一阶的装备）免费获取其中1件”
    re: re('^在调度中心出现{N}件装备(（可能出现更高一阶的装备）)?，?免费获取其中1件$'),
    side: 'prep',
    build: (m) => [{ t: 'offerItems', count: int(m[1]), tier: m[2] ? 'up' : 'shop' }],
  },
  {
    re: /^(?:当前)?已激活且层数最多的盟约每有(\d+)名不同阶干员在场，层数\+(\d+)$/,
    side: 'prep',
    build: (m, { notes }) => [{ t: 'layers', which: 'top', value: perValue({ add: Number(m[2]), what: 'tiers', bond: 'top', every: Number(m[1]) }, notes), needActive: 'yes' }],
  },
  {
    re: re(`^(?:使)?已激活的${BONDS}叠加等同于场上所有干员售出价格(2倍)?的层数$`),
    side: 'prep',
    build(m, { bonds, notes }) {
      const ids = bonds(namesIn(m[1]));
      return ids ? [{ t: 'layers', which: 'pick', bond: ids, value: perValue({ add: m[2] ? 2 : 1, what: 'boardSell' }, notes), needActive: 'yes' }] : null;
    },
  },
  {
    re: /^获得等(?:于|同于)(两倍的)?“?当前调度中心等级”?(两倍)?的【([^】]+)】层数$/,
    side: 'prep',
    build(m, { bond, notes }) {
      const b = bond(m[3]);
      return b ? [{ t: 'layers', which: 'pick', bond: [b], value: perValue({ add: m[1] || m[2] ? 2 : 1, what: 'shopLevel' }, notes), needActive: notes.noActive ? 'no' : 'yes' }] : null;
    },
  },
  {
    re: /^使随机一个已激活的盟约层数\+(\d+)，重复(\d+)次$/,
    build: (m, { value }) => Array.from({ length: Number(m[2]) }, () => ({ t: 'layers', which: 'random', value: value(Number(m[1])), needActive: 'yes' })),
  },
];

/** 加层数（一项）。build 返回一个动作、null 或 undefined，含义同上。 */
const LAYERS = [
  {
    re: re(`^(?:已激活的?)?${BONDS}(?:盟约)?(临时)?层数\\+(\\d+)$`),
    build(m, { side, bonds, value, notes, ctx }, s) {
      const already = /^已激活/.test(s);
      if (!(side === 'battle' || already || !m[2])) return undefined;
      const ids = bonds(namesIn(m[1]));
      if (!ids) return null;
      if (side === 'battle') {
        if (!already || value(1).per) return null;
        return { t: 'layers', which: 'pick', bond: ids, value: value(Number(m[3])), temp: m[2] ? 'yes' : 'no', cap: notes.battleCap ?? 0 };
      }
      if (m[2]) return null;
      // 特质与原版相同：写了“已激活”才要求盟约已激活（原版 garrisons/meta.js 的 requireActiveOf）
      const need = ctx.attach === 'trait' ? already : already || !notes.noActive;
      return { t: 'layers', which: 'pick', bond: ids, value: value(Number(m[3])), needActive: need ? 'yes' : 'no' };
    },
  },
  {
    re: /^自身(?:所属)?已激活的?盟约层数\+(\d+)$/,
    build(m, { side, value, notes }) {
      if (side === 'battle') return value(1).per ? null : { t: 'layers', which: 'ownActive', value: value(Number(m[1])), temp: 'no', cap: notes.battleCap ?? 0 };
      return { t: 'layers', which: 'ownActive', value: value(Number(m[1])), needActive: 'yes' };
    },
  },
  { re: /^(?:整备区中每名干员所在的已激活盟约分别|整备区每名干员已激活的盟约)层数\+(\d+)$/, side: 'prep', build: (m, { value }) => ({ t: 'layers', which: 'benchEach', value: value(Number(m[1])), needActive: 'yes' }) },
  { re: /^已激活的(核心|附加)盟约层数\+(\d+)$/, side: 'prep', build: (m, { value }) => ({ t: 'layers', which: m[1] === '核心' ? 'core' : 'extra', value: value(Number(m[2])), needActive: 'yes' }) },
  { re: /^自身正前方的所有干员所属已激活盟约分别各?层数\+(\d+)$/, side: 'prep', build: (m, { value }) => ({ t: 'layers', which: 'frontAll', value: value(Number(m[1])), needActive: 'yes' }) },
  {
    // 策略“重点监护”
    re: /^场上每个不同等阶的1个随机我方干员的?所属的?(已激活)?盟约层数\+(\d+)$/,
    side: 'prep',
    build: (m, { value }) => ({ t: 'layers', which: 'tierPick', value: value(Number(m[2])), needActive: m[1] ? 'yes' : 'no' }),
  },
  { re: /^(?:当前)?所有已激活的盟约层数\+(\d+)$/, side: 'prep', build: (m, { value }) => ({ t: 'layers', which: 'allActive', value: value(Number(m[1])), needActive: 'yes' }) },
  {
    // “【阿戈尔】干员被击倒时，使已激活的【阿戈尔】盟约叠加等同于该干员等阶的层数”
    re: re(`^(已激活的)?${BONDS}盟约叠加等同于该干员等阶的层数$`),
    build(m, { side, bonds, notes }) {
      const ids = bonds(namesIn(m[2]));
      if (!ids) return null;
      const value = { n: 0, per: { what: 'subjectTier', add: 1 } };
      return side === 'battle'
        ? (m[1] ? { t: 'layers', which: 'pick', bond: ids, value, temp: 'no', cap: notes.battleCap ?? 0 } : null)
        : { t: 'layers', which: 'pick', bond: ids, value, needActive: m[1] ? 'yes' : 'no' };
    },
  },
  { re: /^自身所属的?盟约层数\+(\d+)$/, side: 'prep', build: (m, { value, notes }) => ({ t: 'layers', which: 'own', value: value(Number(m[1])), needActive: notes.noActive ? 'no' : 'yes' }) },
  { re: /^(?:当前)?(?:已)?激活且层数最多的盟约层数\+(\d+)$/, build: (m, { value, notes }) => ({ t: 'layers', which: 'top', value: value(Number(m[1])), needActive: 'yes', cap: notes.battleCap ?? 0 }) },
  {
    re: /^(自身及身后一格|身后一格|自身及身前一格|身前一格)干员已激活的盟约层数\+(\d+)$/,
    side: 'battle',
    build: (m, { value, notes }) => ({ t: 'layers', which: 'units', who: { 自身及身后一格: 'selfBehind', 身后一格: 'behind', 自身及身前一格: 'selfFront', 身前一格: 'front' }[m[1]], value: value(Number(m[2])), cap: notes.battleCap ?? 0 }),
  },
  {
    re: /^自身以?及身(前|后)一格干员的?已激活的?盟约(?:分别各?)?层数\+(\d+)$/,
    side: 'prep',
    build: (m, { value }) => ({ t: 'layers', which: 'neighbors', dir: m[1] === '前' ? 'front' : 'behind', value: value(Number(m[2])), needActive: 'yes' }),
  },
  {
    re: /^使?自身及身(前|后)一格干员已激活的盟约叠加等同于其售出价格(?:(\d+)倍)?的层数$/,
    side: 'prep',
    build: (m) => ({ t: 'sellLayers', dir: m[1] === '前' ? 'front' : 'behind', multi: m[2] ? Number(m[2]) : 1 }),
  },
];

/** 按顺序尝试一张表：返回第一行的结果（动作或 null）；没有一行是这种写法时返回 undefined。 */
function tryTable(table, s, env) {
  for (const p of table) {
    if (p.side && p.side !== env.side) continue;
    const m = p.re.exec(s);
    if (!m) continue;
    const got = p.build(m, env, s);
    if (got !== undefined) return got;
  }
  return undefined;
}

/**
 * 句子主体 → 动作。无法识别时返回 null。
 * 整句的写法都不符合时，按“、”“，”分成几项，每项按加层数读，读不出再按整句的写法读
 * （“【炎】层数+6、【奇迹】层数+3”“自身回复1点技力，并使已激活的【谢拉格】层数+1”）。
 * “使已激活的【A】层数+7、【B】层数+3”中，“已激活的”对后面几项同样有效。
 */
export function actions(s, env) {
  const whole = tryTable(ACTIONS, s, env);
  if (whole !== undefined) return whole;
  const out = [];
  let already = false;
  for (const part0 of s.split(/[、，]/)) {
    const part = part0.replace(/^并/, '');
    let one = part.replace(/^使/, '');
    if (/^已激活的【/.test(one)) already = true;
    else if (already && /^【/.test(one)) one = '已激活的' + one;
    let step = tryTable(LAYERS, one, env);
    if (step === undefined) step = tryTable(ACTIONS, part, env);
    if (!step) return null;
    out.push(...[step].flat());
  }
  return out;
}
