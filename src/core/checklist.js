// 新建向导的清单：先选一件事，再填写与它有关的几项，得到计划项（plan.js 的 applyPlan 据此建草稿和待办）。
// 每一项都由作者直接选择或填写，不从文字中猜测。效果不在清单中填写，只在积木画布上编辑。
//
//   目标（goal）     想做的事，见 GOALS
//   回答（answers）  { goal, ...字段 }    只存在于向导中
import { PLAN_LIMITS, applyPlan } from './plan.js';

export const GOALS = Object.freeze([
  { id: 'newBond', label: '新建盟约', note: '名字、人数档位、成员，每一档的效果' },
  { id: 'bond', label: '修改官方盟约', note: '改效果和数值，加入或移出干员' },
  { id: 'traits', label: '编辑干员特质', note: '给选中的干员添加或替换特质' },
  { id: 'band', label: '修改官方策略', note: '添加新效果，或者改数值' },
  { id: 'roster', label: '调整商店和自选', note: '撤下或加入干员，包括其他一期的干员' },
  { id: 'numbers', label: '只改官方数值', note: '盟约、策略、敌人、装备、召唤物' },
]);

/** 一个盟约至多新建几个召唤物（向导中；之后可以在积木中继续新建） */
export const MAX_SUMMONS = 4;

const picks = () => ({ members: [], diyMembers: [], switches: {} });

/** 一个目标的空白清单。 */
export function blankAnswers(goal) {
  switch (goal) {
    case 'newBond': return { goal, name: '', isCore: false, thresholds: [3, 6], ...picks(), summons: [], icon: true, traits: false };
    case 'bond': return { goal, bond: '', effects: true, join: false, ...picks(), summons: [], traits: false };
    case 'traits': return { goal, ...picks() };
    case 'band': return { goal, band: '' };
    case 'numbers': return { goal, list: '' };
    default: return { goal };
  }
}

const bare = (name) => String(name).trim().replace(/盟约$/, '');

/** 与新盟约同名的官方盟约（“测试”和“测试盟约”视为同名）。 */
export const sameOfficial = (name, bonds) => (bare(name) ? bonds.find((b) => bare(b.name) === bare(name)) ?? null : null);

/** 还缺什么，填好后才能开始；没有缺少时为 null。 */
export function missingAnswer(a) {
  const n = a.members?.length + a.diyMembers?.length;
  switch (a.goal) {
    case 'newBond':
      if (!a.name.trim()) return '请填写盟约的名字。';
      return a.thresholds.length ? null : '请至少填写一个人数档位。';
    case 'bond':
      if (!a.bond) return '请选择一个官方盟约。';
      return a.effects || a.join || a.traits || summonNames(a).length ? null : '请至少勾选一件要做的事。';
    case 'traits': return n ? null : '请至少选择一名干员。';
    case 'band': return a.band ? null : '请选择一个策略。';
    case 'numbers': return a.list ? null : '请选择一个类别。';
    default: return null;
  }
}

const summonNames = (a) => a.summons.map((s) => s.trim()).filter(Boolean).slice(0, MAX_SUMMONS);

/** 清单 → 计划项。 */
export function checklistItems(a) {
  const summons = (bondRef) => summonNames(a).map((name, i) => ({ id: `s${i}`, kind: 'summon', on: true, name, bondRef }));
  switch (a.goal) {
    case 'newBond': {
      const { name, isCore, thresholds, members, diyMembers, icon } = a;
      return [
        { id: 'bond', kind: 'newBond', on: true, name, isCore, thresholds, members, diyMembers, icon },
        ...summons('plan:bond'),
        ...(a.traits ? [{ id: 'traits', kind: 'traits', on: true, bondRef: 'plan:bond', operators: [] }] : []),
      ];
    }
    case 'bond': {
      const own = summons(a.bond);
      return [
        ...(a.join ? [{ id: 'join', kind: 'join', on: true, bond: a.bond, members: a.members, diyMembers: a.diyMembers }] : []),
        ...own,
        ...(a.effects || own.length ? [{ id: 'addon', kind: 'addon', on: true, bond: a.bond }] : []),
        ...(a.traits ? [{ id: 'traits', kind: 'traits', on: true, bondRef: a.bond, operators: [] }] : []),
      ];
    }
    case 'traits': return [{ id: 'traits', kind: 'traits', on: true, bondRef: null, operators: [...a.members, ...a.diyMembers] }];
    case 'band': return [{ id: 'band', kind: 'band', on: true, band: a.band }];
    case 'roster': return [{ id: 'roster', kind: 'roster', on: true, operators: [] }];
    case 'numbers': return [{ id: 'numbers', kind: 'numbers', on: true, list: a.list }];
    default: return [];
  }
}

/** 只用到其他一期的干员时才换边或加入：没有用到名单的目标不带换边记录。 */
export const checklistSwitches = (a) => (a.goal === 'bond' && !a.join ? {} : a.switches ?? {});

/**
 * 开始后的步骤标题，与实际生成的待办一致：用同一个 applyPlan，只是不建立任何内容。
 * @param {any[]} items @param {import('./plan.js').PlanCtx} ctx
 * @returns {string[]}
 */
export function previewSteps(items, ctx) {
  let n = 0;
  const ops = {
    addBond: (p, init) => { const bond = { ...init, key: `b${++n}` }; return { project: { ...p, bonds: [...p.bonds, bond] }, bond }; },
    addSummon: (p, init) => ({ project: p, summon: { ...init, key: `s${++n}` } }),
    setJoin: (p) => p,
    placeSummon: (p) => p,
  };
  return applyPlan({ bonds: [], joins: [] }, items.slice(0, PLAN_LIMITS.items), ctx, ops).todos.map((t) => t.title);
}
