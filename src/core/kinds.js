// 编辑器可浏览的几类内容，以及它们在原版数据中的位置。纯数据，服务端和界面共用。

/**
 * @typedef {{ kind: string, table: string, label: string, numeric: string[], top?: Record<string,string> }} KindDef
 * numeric  哪些容器中的数字属于“可修改的数值”
 * top      记录顶层可修改的数字字段：字段名 → 中文名
 */

/** @type {Record<string, KindDef>} */
export const KINDS = {
  bond: { kind: 'bond', table: 'bonds', label: '盟约', numeric: ['bb'] },
  band: { kind: 'band', table: 'bands', label: '策略', numeric: ['bb', 'params'], top: { totalHp: '初始生命值' } },
  enemy: { kind: 'enemy', table: 'enemies', label: '敌人', numeric: ['stats', 'bb', 'blackboard'] },
  item: { kind: 'item', table: 'items', label: '装备', numeric: ['bb', 'params'], top: { price: '价格' } },
  garrison: { kind: 'garrison', table: 'garrisons', label: '特质', numeric: ['bb'] },
  token: { kind: 'token', table: 'tokens', label: '召唤物', numeric: ['stats', 'bb', 'blackboard'] },
};

/** 侧栏中的类别和顺序。“干员”不是官方数据表；官方特质（garrison）的数值在干员页中修改，不单独列出。 */
export const SIDEBAR_KINDS = [
  { kind: 'bond', label: KINDS.bond.label },
  { kind: 'operator', label: '干员' },
  ...['band', 'enemy', 'item', 'token'].map((k) => ({ kind: k, label: KINDS[k].label })),
];

/** 表名 → kind。 */
export const KIND_OF_TABLE = Object.fromEntries(Object.values(KINDS).map((k) => [k.table, k.kind]));
