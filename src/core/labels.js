// 把原版数据中的英文字段名翻译为游戏中的说法。无法翻译的部分保留原词，界面上同时显示原字段名备查。

/** 属性（stats）字段。 */
export const STAT_LABELS = {
  maxHp: '生命上限',
  atk: '攻击力',
  def: '防御力',
  res: '法术抗性',
  moveSpeed: '移动速度',
  bat: '攻击间隔（秒）',
  aspd: '攻击速度',
  blockCnt: '阻挡数',
  massLevel: '重量等级',
  hpRecoveryPerSec: '每秒生命回复',
  tauntLevel: '嘲讽等级',
  rangeRadius: '攻击范围半径',
  rawRangeRadius: '原始攻击范围半径',
  lpr: '进点扣除目标生命',
  elementRes: '元素抗性',
  elementDmgRes: '元素损伤抗性',
  hitRatePhys: '物理闪避',
  hitRateArts: '法术闪避',
  cost: '部署费用',
  respawnTime: '再部署时间（秒）',
  spRecovery: '技力回复',
  deployLimit: '部署上限',
  deckStack: '手牌叠放数',
};

/**
 * 黑板（bb）字段名中的词。按词组长度优先匹配（例如 max_hp 先于 max）。
 * 此处只收录常见、含义明确的词；不确定的词不翻译。
 */
const BB_WORDS = [
  ['attack_speed', '攻击速度'],
  ['move_speed', '移动速度'],
  ['max_hp', '生命上限'],
  ['per_stack', '每层增加'],
  ['magic_resistance', '法术抗性'],
  ['damage_resistance', '减伤'],
  ['damage_scale', '伤害倍率'],
  ['atk_scale', '攻击倍率'],
  ['hp_ratio', '生命比例'],
  ['sp_recovery', '技力回复'],
  ['respawn_time', '再部署时间'],
  ['block_cnt', '阻挡数'],
  ['attack', '攻击'],
  ['atk', '攻击力'],
  ['def', '防御力'],
  ['res', '法术抗性'],
  ['hp', '生命'],
  ['base', '基础值'],
  ['max', '上限'],
  ['min', '下限'],
  ['scale', '倍率'],
  ['ratio', '比例'],
  ['damage', '伤害'],
  ['dmg', '伤害'],
  ['count', '数量'],
  ['cnt', '数量'],
  ['num', '数量'],
  ['times', '次数'],
  ['duration', '持续时间'],
  ['interval', '间隔'],
  ['delay', '延迟'],
  ['cd', '冷却'],
  ['cooldown', '冷却'],
  ['time', '时间'],
  ['speed', '速度'],
  ['prob', '概率'],
  ['range', '范围'],
  ['radius', '半径'],
  ['stack', '层数'],
  ['layer', '层数'],
  ['bond', '盟约'],
  ['char', '干员'],
  ['enemy', '敌人'],
  ['power', '阵营'],
  ['round', '回合'],
  ['battle', '战斗'],
  ['add', '增加'],
  ['sp', '技力'],
  ['ep', '元素'],
  ['heal', '治疗'],
  ['shield', '护盾'],
  ['stun', '晕眩'],
  ['slow', '减速'],
  ['cost', '费用'],
  ['price', '价格'],
  ['coin', '金币'],
  ['value', '数值'],
  ['block', '阻挡'],
  ['magic', '法术'],
  ['buff', '增益'],
  ['target', '目标'],
  ['kill', '击倒'],
  ['recovery', '回复'],
  ['recover', '回复'],
  ['taunt', '嘲讽'],
  ['level', '等级'],
  ['deploy', '部署'],
  ['refresh', '刷新'],
  ['extra', '额外'],
  ['ex', '额外'],
  ['per', '每'],
  ['total', '总'],
  ['limit', '上限'],
  ['weak', '虚弱'],
  ['cold', '寒冷'],
  ['freeze', '冻结'],
  ['bleed', '流血'],
  ['equip', '装备'],
  ['shop', '商店'],
  ['golden', '进阶'],
  ['token', '召唤物'],
  ['summon', '召唤'],
  ['silence', '沉默'],
  ['first', '首次'],
  ['init', '初始'],
  ['chance', '概率'],
].sort((a, b) => b[0].length - a[0].length);

/**
 * bb 字段名 → 中文说明；完全无法翻译时返回 null。
 * @param {string} key
 * @returns {string | null}
 */
export function bbLabel(key) {
  const tail = /^(.*?)_?(\d+)$/.exec(key);
  const stem = tail ? tail[1] : key;
  const index = tail ? Number(tail[2]) : null;
  const words = [];
  let unknown = 0;
  const parts = stem.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < parts.length; ) {
    let hit = null;
    for (const [en, zh] of BB_WORDS) {
      const n = en.split('_').length;
      if (parts.slice(i, i + n).join('_') === en) {
        hit = { zh, n };
        break;
      }
    }
    if (hit) {
      if (words[words.length - 1] !== hit.zh) words.push(hit.zh);
      i += hit.n;
    } else {
      words.push(parts[i]);
      unknown += 1;
      i += 1;
    }
  }
  if (!words.length || unknown === words.length) return null;
  const text = words.join(' · ');
  return index === null ? text : `${text}（第 ${index} 项）`;
}

/**
 * 一个数值字段的中文名。
 * @param {(string|number)[]} path
 * @param {Record<string,string>} [top]
 */
export function fieldLabel(path, top = {}) {
  const key = String(path[path.length - 1]);
  if (path.length === 1 && top[key]) return top[key];
  if (path.includes('stats') && STAT_LABELS[key]) return STAT_LABELS[key];
  return bbLabel(key) ?? key;
}

/**
 * 数值的友好写法：0 到 1 之间的小数附带百分比。
 * @param {number} v
 */
export function friendlyNumber(v) {
  if (!Number.isFinite(v)) return String(v);
  const plain = Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(12)));
  if (!Number.isInteger(v) && Math.abs(v) > 0 && Math.abs(v) < 1) return `${plain}（${formatPercent(v)}）`;
  return plain;
}

/** 0.23 → "23%"，0.009 → "0.9%"。 */
export function formatPercent(v, digits = null) {
  const p = v * 100;
  const d = digits ?? (Number.isInteger(Number(p.toFixed(6))) ? 0 : Math.min(2, decimals(p)));
  return `${Number(p.toFixed(d))}%`;
}

function decimals(x) {
  const s = String(Number(x.toPrecision(12)));
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}
