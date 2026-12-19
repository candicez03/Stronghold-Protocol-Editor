import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOALS, blankAnswers, missingAnswer, checklistItems, checklistSwitches, previewSteps, sameOfficial } from '../src/core/checklist.js';
import { applyPlan, mergeTodos, todoStatus } from '../src/core/plan.js';
import { addBond, addonUsed, placeSummon, updateBond } from '../src/core/bonds.js';
import { addSummon } from '../src/core/summons.js';
import { RULE_LIMITS } from '../src/core/rules/ir.js';

const CTX = {
  bonds: [{ id: 'testShip', name: '测试盟约', thresholds: [3, 6] }],
  bands: [{ id: 'band_demo', name: '测试策略' }],
  shop: [{ charId: 'char_a', name: '甲', faction: 'laterano' }],
  diy: [{ charId: 'char_c', name: '丙', factions: ['laterano'] }],
};
const OPS = { addBond, addSummon, placeSummon, setJoin: (p) => p };
const EMPTY = { bonds: [], summons: [], traits: [], joins: [], changes: [] };
const HELPERS = { rosterUsed: () => false, addonUsed };

/** 每个目标填好必需内容后的清单。 */
const FILLED = {
  newBond: { name: '冰雪', members: ['char_a'], diyMembers: ['char_c'], summons: ['冰淇淋机', ' '], traits: true },
  bond: { bond: 'testShip', join: true, members: ['char_a'], summons: ['炮台'], traits: true },
  traits: { members: ['char_a'], diyMembers: ['char_c'] },
  band: { band: 'band_demo' },
  roster: {},
  numbers: { list: 'enemy' },
};
const fill = (goal) => ({ ...blankAnswers(goal), ...FILLED[goal] });

test('清单：缺少必需的内容时说明缺什么，填好后可以开始', () => {
  for (const g of GOALS) {
    if (g.id !== 'roster') assert.match(missingAnswer(blankAnswers(g.id)), /^请/, g.id);
    assert.equal(missingAnswer(fill(g.id)), null, g.id);
  }
  assert.match(missingAnswer({ ...fill('bond'), effects: false, join: false, summons: [''], traits: false }), /至少勾选/);
  assert.match(missingAnswer({ ...fill('newBond'), thresholds: [] }), /人数档位/);
});

test('清单：预览的步骤与实际生成的待办一致', () => {
  for (const g of GOALS) {
    const items = checklistItems(fill(g.id));
    const { todos } = applyPlan(EMPTY, items, CTX, OPS);
    assert.deepEqual(previewSteps(items, CTX), todos.map((t) => t.title), g.id);
    assert.equal(todos.at(-1).kind, 'export', g.id);
  }
});

test('清单：新盟约的召唤物直接放入第一档，在盟约页上编辑；放入的积木不算编辑过效果', () => {
  const { project, todos } = applyPlan(EMPTY, checklistItems({ ...fill('newBond'), isCore: true }), CTX, OPS);
  assert.deepEqual(todos.map((t) => t.kind), ['bond.members', 'summon', 'bond.effects', 'bond.icon', 'traits', 'export'], '空的召唤物名字不计');
  const [bond] = project.bonds;
  assert.deepEqual([bond.name, bond.isCore, bond.members, bond.diyMembers], ['冰雪', true, ['char_a'], ['char_c']]);
  assert.deepEqual(bond.rules.map((r) => [r.tier, r.when.t, r.do[0].t, r.do[0].token]), [[1, 'battleStart', 'summon', project.summons[0].key]]);
  assert.deepEqual(todos[1].target, { kind: 'bond', id: `new:${bond.key}`, focusKey: 'effects', summon: project.summons[0].key });
  const done = (p) => todoStatus({ ...p, plan: { todos } }, HELPERS).find((t) => t.kind === 'bond.effects').finished;
  assert.equal(done(project), false);
  const more = placeSummon(project, project.summons[0].key, `new:${bond.key}`);
  assert.equal(done(more), true);
  // 不勾选图标时没有这一步
  assert.equal(applyPlan(EMPTY, checklistItems({ ...fill('newBond'), icon: false }), CTX, OPS).todos.some((t) => t.kind === 'bond.icon'), false);
});

test('清单：修改官方盟约时召唤物放入新效果；改过数值也算完成', () => {
  const { project, todos } = applyPlan(EMPTY, checklistItems(fill('bond')), CTX, OPS);
  assert.deepEqual(todos.map((t) => t.kind), ['join', 'summon', 'addon', 'traits', 'export']);
  assert.equal(project.bondAddons[0].rules[0].do[0].token, project.summons[0].key);
  const done = (p) => todoStatus({ ...p, plan: { todos } }, HELPERS).find((t) => t.kind === 'addon').finished;
  assert.equal(done(project), false);
  assert.equal(done({ ...project, changes: [{ file: 'bonds', id: 'testShip' }] }), true);
});

test('清单：每名干员一项特质；只改数值时打开所选的列表', () => {
  let { todos } = applyPlan(EMPTY, checklistItems(fill('traits')), CTX, OPS);
  assert.deepEqual(todos.slice(0, 2).map((t) => [t.title, t.target.kind, t.target.id]), [['给甲编辑特质', 'operator', 'char_a'], ['给丙编辑特质', 'operator', 'char_c']]);
  ({ todos } = applyPlan(EMPTY, checklistItems(fill('numbers')), CTX, OPS));
  assert.deepEqual(todos[0].target, { kind: 'enemy', id: null });
});

test('清单：再加一件事时不重复列出同一件事，“导出和试玩”只留最后一项', () => {
  const make = (goal) => applyPlan(EMPTY, checklistItems(fill(goal)), CTX, OPS).todos;
  const once = make('band');
  const both = mergeTodos(once, make('roster'));
  assert.deepEqual(both.map((t) => t.kind), ['band', 'roster', 'export']);
  assert.deepEqual(mergeTodos(both, make('band')).map((t) => t.kind), ['roster', 'band', 'export']);
});

test('清单：同名的官方盟约；没有用到成员名单时不换边', () => {
  assert.equal(sameOfficial('测试', CTX.bonds)?.id, 'testShip');
  assert.equal(sameOfficial('测试盟约', CTX.bonds)?.id, 'testShip');
  assert.equal(sameOfficial('', CTX.bonds), null);
  assert.equal(sameOfficial('冰雪', CTX.bonds), null);
  const switches = { char_e: 'shop' };
  assert.deepEqual(checklistSwitches({ ...fill('bond'), switches }), switches);
  assert.deepEqual(checklistSwitches({ ...fill('bond'), join: false, switches }), {});
});

test('把召唤物放入盟约：接在已有效果之后；找不到盟约或效果已满时说明原因', () => {
  let { project, bond } = addBond(EMPTY, { name: '冰雪' });
  project = placeSummon(project, 's1', `new:${bond.key}`);
  project = placeSummon(project, 's2', `new:${bond.key}`);
  assert.deepEqual(project.bonds[0].rules.map((r) => [r.id, r.do[0].token]), [['r1', 's1'], ['r2', 's2']]);
  assert.throws(() => placeSummon(project, 's1', 'new:none'), /找不到/);
  const full = updateBond(project, bond.key, { rules: Array.from({ length: RULE_LIMITS.rules }, (_, i) => ({ ...project.bonds[0].rules[0], id: `r${i + 1}` })) });
  assert.throws(() => placeSummon(full, 's1', `new:${bond.key}`), /请先删除/);
});
