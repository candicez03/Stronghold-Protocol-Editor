import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tierLines, draftPlan, normalizeItem, applyPlan, todoStatus, blankItem } from '../src/core/plan.js';
import { createEditor } from '../src/server/app.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));

/** 与测试数据对应的认名资料。 */
const CTX = {
  bonds: [{ id: 'testShip', name: '测试盟约', thresholds: [3, 6] }],
  bands: [{ id: 'band_demo', name: '测试策略' }],
  shop: [
    { charId: 'char_a', name: '甲', faction: 'laterano' },
    { charId: 'char_b', name: '乙', faction: 'yan' },
  ],
  diy: [
    { charId: 'char_c', name: '丙', factions: ['laterano'] },
    { charId: 'char_d', name: '丁', factions: ['laterano', 'rhodes'] },
  ],
};

const LATERANO = '想加一个拉特兰盟约。\n3人：所有成员攻击力+20%\n6人：战斗开始时在场上放一台冰淇淋机\n成员获得时额外获得 1 资金。';

test('计划：读出“N人：”各档的效果', () => {
  assert.deepEqual(tierLines('3人：攻击+20%；6 人时：放一台冰淇淋机\n随便写点'), [
    { n: 3, text: '攻击+20%' },
    { n: 6, text: '放一台冰淇淋机' },
  ]);
  assert.deepEqual(tierLines('没有档位'), []);
});

test('计划：拉特兰盟约拆成新盟约、召唤物和特质', () => {
  const { items, notes } = draftPlan(LATERANO, [], CTX);
  const bond = items.find((x) => x.kind === 'newBond');
  assert.equal(bond.name, '拉特兰');
  assert.deepEqual(bond.thresholds, [3, 6]);
  assert.equal(bond.faction, 'laterano');
  assert.deepEqual(bond.members, ['char_a']);
  assert.deepEqual(bond.diyMembers, ['char_c', 'char_d']);
  assert.match(bond.intent, /^3人：所有成员攻击力\+20%\n6人：/);
  assert.deepEqual(items.filter((x) => x.kind === 'summon').map((x) => x.name), ['冰淇淋机']);
  const traits = items.find((x) => x.kind === 'traits');
  assert.equal(traits.bondRef, `plan:${bond.id}`);
  assert.equal(items.some((x) => x.kind === 'addon'), false);
  assert.deepEqual(notes, []);
});

test('计划：提到官方盟约时改它的效果；写了“新建”时新建', () => {
  let { items } = draftPlan('改一下测试盟约。6人：攻击+50%', [], CTX);
  const addon = items.find((x) => x.kind === 'addon');
  assert.equal(addon.bond, 'testShip');
  assert.equal(addon.intent, '6人：攻击+50%');
  assert.equal(items.some((x) => x.kind === 'newBond'), false);
  ({ items } = draftPlan('新建一个测试盟约', [], CTX));
  assert.equal(items.find((x) => x.kind === 'newBond').name, '测试盟约（新）');
});

test('计划：只勾常见目标，或者看不出要做什么', () => {
  let out = draftPlan('', ['roster', 'band', 'numbers'], CTX);
  assert.deepEqual(out.items.map((x) => x.kind), ['roster', 'band', 'numbers']);
  assert.equal(out.items[1].band, 'band_demo');
  out = draftPlan('随便看看', [], CTX);
  assert.equal(out.items.length, 0);
  assert.equal(out.notes.length, 1);
  assert.equal(normalizeItem({ kind: 'nope' }), null);
  assert.deepEqual(normalizeItem({ ...blankItem('newBond', CTX), thresholds: [6, 'x', 3, 3] }).thresholds, [3, 6]);
});

test('计划：开始后建草稿、生成待办，做完的自动打勾', () => {
  const { items } = draftPlan(LATERANO, [], CTX);
  let n = 0;
  const ops = {
    addBond: (p, init) => {
      const bond = { key: `b${++n}`, rules: [], effects: [], icon: null, ...init };
      return { project: { ...p, bonds: [...p.bonds, bond] }, bond };
    },
    addSummon: (p, init) => {
      const summon = { key: `s${++n}`, look: null, ...init };
      return { project: { ...p, summons: [...p.summons, summon] }, summon };
    },
    setJoin: (p) => p,
  };
  const start = { bonds: [], summons: [], traits: [], joins: [], changes: [] };
  const { project, todos } = applyPlan(start, items, CTX, ops);
  assert.equal(project.bonds.length, 1);
  assert.equal(project.bonds[0].name, '拉特兰');
  assert.equal(project.summons[0].name, '冰淇淋机');
  assert.deepEqual(todos.map((t) => t.kind), ['summon', 'bond.members', 'bond.effects', 'bond.icon', 'traits', 'export', 'trial']);
  const effects = todos.find((t) => t.kind === 'bond.effects');
  assert.equal(effects.target.focusKey, 'effects');
  assert.match(effects.detail, /“冰淇淋机”/);
  assert.equal(todos.find((t) => t.kind === 'traits').target.id, `new:${project.bonds[0].key}`);

  const helpers = { rosterUsed: () => false, addonUsed: () => false };
  const withPlan = { ...project, plan: { stage: 'todo', todos } };
  let status = todoStatus(withPlan, helpers);
  // 甲 + 丙丁（自选最多计 4 人）= 3 人，未达到 6 人档
  assert.equal(status.find((t) => t.kind === 'bond.members').finished, false);
  assert.equal(status.find((t) => t.kind === 'bond.effects').finished, false);
  const done = {
    ...withPlan,
    bonds: [{ ...project.bonds[0], rules: [{ id: 'r1' }], icon: 'x.png' }],
    summons: [{ ...project.summons[0], look: { from: 'official' } }],
    traits: [{ charId: 'char_a', rules: [{ id: 'r1' }] }],
  };
  status = todoStatus(done, helpers);
  for (const k of ['summon', 'bond.effects', 'bond.icon', 'traits']) assert.equal(status.find((t) => t.kind === k).auto, true, k);
  status = todoStatus({ ...withPlan, bonds: [] }, helpers);
  assert.equal(status.find((t) => t.kind === 'bond.icon').gone, true);
});

let tmp;
let game;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-plan-'));
  game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('新建向导接口：新工程先问想做什么，开始后有待办', async () => {
  const editor = await createEditor({ dataDir: path.join(tmp, 'data'), gameDir: game, port: 0 });
  const base = `http://127.0.0.1:${editor.port}`;
  const call = async (method, route, body) => {
    const res = await fetch(`${base}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  try {
    let r = await call('POST', 'projects', { name: '向导测试' });
    assert.deepEqual(r.body.project.plan, { stage: 'ask', open: 0, total: 0 });
    r = await call('POST', 'plan/draft', { text: `${LATERANO}\n顺便改一下测试盟约。`, goals: [] });
    const kinds = r.body.items.map((x) => x.kind);
    assert.ok(kinds.includes('newBond') && kinds.includes('summon') && kinds.includes('traits') && kinds.includes('addon'), kinds.join());
    assert.equal(r.body.view.shop.length > 0, true);
    r = await call('POST', 'plan/blank', { kind: 'nope' });
    assert.equal(r.status, 400);
    const items = (await call('POST', 'plan/draft', { text: LATERANO, goals: [] })).body.items;
    r = await call('POST', 'plan/start', { items, text: LATERANO });
    assert.equal(r.body.state.project.plan.stage, 'todo');
    assert.equal(r.body.view.todos.length, 7);
    assert.equal(r.body.state.project.plan.open, 7);
    const bond = (await call('GET', 'list?kind=bond')).body.rows.find((x) => x.name === '拉特兰');
    assert.ok(bond, '建好了新盟约');
    const icon = r.body.view.todos.find((t) => t.kind === 'bond.icon');
    r = await call('POST', 'plan/check', { id: icon.id, done: true });
    assert.equal(r.body.state.project.plan.open, 6);
    r = await call('POST', 'plan/ask');
    assert.equal(r.body.state.project.plan.stage, 'ask');
    r = await call('POST', 'plan/skip');
    assert.equal(r.body.state.project.plan.stage, 'todo');
    r = await call('POST', 'plan/clear');
    assert.equal(r.body.state.project.plan, null);
    // 没有待办时跳过向导，计划直接清除
    await call('POST', 'plan/ask');
    r = await call('POST', 'plan/skip');
    assert.equal(r.body.state.project.plan, null);
  } finally {
    await editor.close();
  }
});
