import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPlan, todoStatus, normalizeItem, normalizeSwitches, planPools, switchInPlan } from '../src/core/plan.js';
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

/** 清单得到的计划项：一个新盟约，带一个召唤物和成员特质。 */
const ITEMS = [
  { id: 'bond', kind: 'newBond', name: '拉特兰', thresholds: [3, 6], members: ['char_a'], diyMembers: ['char_c', 'char_d'] },
  { id: 's0', kind: 'summon', name: '冰淇淋机', bondRef: 'plan:bond' },
  { id: 'traits', kind: 'traits', bondRef: 'plan:bond', operators: [] },
];

test('计划：开始后建草稿、生成待办，做完的自动打勾', () => {
  assert.equal(normalizeItem({ kind: 'nope' }), null);
  assert.deepEqual(normalizeItem({ ...ITEMS[0], thresholds: [6, 'x', 3, 3] }).thresholds, [3, 6]);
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
    placeSummon: (p) => p,
  };
  const start = { bonds: [], summons: [], traits: [], joins: [], changes: [] };
  const { project, todos } = applyPlan(start, ITEMS, CTX, ops);
  assert.equal(project.bonds.length, 1);
  assert.equal(project.bonds[0].name, '拉特兰');
  assert.equal(project.summons[0].name, '冰淇淋机');
  assert.deepEqual(todos.map((t) => t.kind), ['bond.members', 'summon', 'bond.effects', 'bond.icon', 'traits', 'export']);
  const effects = todos.find((t) => t.kind === 'bond.effects');
  assert.equal(effects.target.focusKey, 'effects');
  assert.match(effects.detail, /召唤物已放入第 1 档/);
  assert.equal(todos.find((t) => t.kind === 'traits').target.id, `new:${project.bonds[0].key}`);

  const helpers = { rosterUsed: () => false, addonUsed: () => false };
  const withPlan = { ...project, plan: { stage: 'todo', todos } };
  let status = todoStatus(withPlan, helpers);
  // 甲 + 丙丁（自选最多计 4 人）= 3 人，未达到 6 人档
  assert.equal(status.find((t) => t.kind === 'bond.members').finished, false);
  assert.equal(status.find((t) => t.kind === 'bond.effects').finished, false);
  const done = {
    ...withPlan,
    // 第一条是向导放入的召唤物，另加一条才算编辑过效果
    bonds: [{ ...project.bonds[0], rules: [{ id: 'r1' }, { id: 'r2' }], icon: 'x.png' }],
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
    assert.deepEqual(r.body.project.plan, { stage: 'ask', open: 0, total: 0, todos: [] });
    assert.equal((await call('GET', 'plan')).body.shop.length > 0, true);
    r = await call('POST', 'plan/start', { items: ITEMS });
    assert.equal(r.body.state.project.plan.stage, 'todo');
    assert.equal(r.body.view.todos.length, 6);
    assert.equal(r.body.state.project.plan.open, 6);
    const bond = (await call('GET', 'list?kind=bond')).body.rows.find((x) => x.name === '拉特兰');
    assert.ok(bond, '建好了新盟约');
    const icon = r.body.view.todos.find((t) => t.kind === 'bond.icon');
    const { rev } = r.body.state.project;
    r = await call('POST', 'plan/check', { id: icon.id, done: true });
    assert.equal(r.body.state.project.rev, rev, '勾选待办不改变插件内容，导出检查的结果不算过时');
    assert.equal(r.body.state.project.plan.open, 5);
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

test('计划中的商店 ⇄ 自选：换边只改预览，各项名单同步移到另一行，换回原来的一边时不再记录', () => {
  assert.deepEqual(normalizeSwitches({ char_a: 'diy', char_c: 'shop', 'bad id': 'diy', char_b: 'up' }), { char_a: 'diy', char_c: 'shop' });
  assert.deepEqual(normalizeSwitches(['char_a']), {});
  const pools = planPools(CTX.shop, CTX.diy, { char_a: 'diy', char_c: 'shop' });
  assert.deepEqual(pools.shop.map((o) => [o.charId, o.faction]), [['char_b', 'yan'], ['char_c', 'laterano']]);
  assert.deepEqual(pools.diy.map((o) => [o.charId, o.factions]), [['char_d', ['laterano', 'rhodes']], ['char_a', ['laterano']]]);
  const draft = {
    items: [
      { id: 'n', kind: 'newBond', members: ['char_a', 'char_b'], diyMembers: ['char_c'] },
      { id: 'j', kind: 'join', members: ['char_a'], diyMembers: [] },
      { id: 's', kind: 'summon', name: '机' },
    ],
  };
  let next = switchInPlan(draft, 'char_a', 'diy', 'shop');
  assert.deepEqual(next.switches, { char_a: 'diy' });
  assert.deepEqual(next.items.map((x) => [x.members, x.diyMembers]), [[['char_b'], ['char_c', 'char_a']], [[], ['char_a']], [undefined, undefined]]);
  assert.equal(next.items[2], draft.items[2], '没有名单的项不变');
  next = switchInPlan(next, 'char_a', 'shop', 'shop');
  assert.deepEqual(next.switches, {}, '换回原来的一边');
  assert.deepEqual(next.items[0].members, ['char_b', 'char_a']);
});

test('新建向导接口：计划中换边的干员在开始时整个工程同步换边，盟约按换边后的名单建好', async () => {
  // “丙”平时是自选干员，这一期的商店棋子中也有，可以换进商店
  const g = path.join(tmp, 'game-switch');
  fs.cpSync(FIXTURE, g, { recursive: true });
  // 每个棋子带上练度（新棋子的练度参照该版本同阶的干员）
  const status = (golden) => (golden ? { phase: 1, level: 50, skillLevel: 7, equipLevel: 0 } : { phase: 1, level: 1, skillLevel: 4, equipLevel: 0 });
  for (const rel of ['data/chess.json', 'data/versions/demo-b/chess.json']) {
    const file = path.join(g, rel);
    const chess = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const rec of Object.values(chess)) rec.status = status(rec.isGolden);
    if (rel === 'data/chess.json') {
      chess.chess_c_1 = { chessId: 'chess_c_1', name: '丙', isGolden: false, bonds: ['testShip'], charId: 'char_c', nationId: 'laterano', tier: 1, isDiy: false, upgradeChessId: 'chess_c_2', status: status(false) };
      chess.chess_c_2 = { ...chess.chess_c_1, chessId: 'chess_c_2', isGolden: true, upgradeChessId: null, status: status(true) };
    }
    fs.writeFileSync(file, JSON.stringify(chess, null, 1));
  }
  const editor = await createEditor({ dataDir: path.join(tmp, 'data-switch'), gameDir: g, port: 0 });
  const call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  try {
    await call('POST', 'projects', { name: '换边' });
    const view = (await call('GET', 'plan')).body;
    assert.equal(view.diy.find((o) => o.charId === 'char_c').canShop, true);
    assert.equal(view.shop.find((o) => o.charId === 'char_a').canDiy, false);
    // 名单里“丙”还在自选一行：开始时也按换边移到商店一行
    const item = { kind: 'newBond', thresholds: [3, 6], name: '换边盟约', members: ['char_a'], diyMembers: ['char_c', 'char_d'] };
    // 换不过去的干员：整个开始失败，工程不变
    let r = await call('POST', 'plan/start', { items: [item], switches: { char_a: 'diy' } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /甲/);
    assert.equal((await call('GET', 'list?kind=bond')).body.rows.some((x) => x.name === '换边盟约'), false);
    r = await call('POST', 'plan/start', { items: [item], switches: { char_c: 'shop' } });
    assert.equal(r.status, 200);
    const roster = (await call('GET', 'roster')).body;
    assert.deepEqual(roster.changes.map((c) => [c.side, c.charId, c.on]), [['shop', 'char_c', true]]);
    const row = (await call('GET', 'list?kind=bond')).body.rows.find((x) => x.name === '换边盟约');
    const bond = (await call('GET', `newbond?key=${row.id.slice(4)}`)).body.bond;
    assert.deepEqual([bond.members, bond.diyMembers], [['char_a', 'char_c'], ['char_d']]);
  } finally {
    await editor.close();
  }
});

test('新建向导接口：其他一期才有的干员可以加入计划，开始时加入这一期的商店，盟约按名单建好', async () => {
  // “戊”只在 demo 这一期的商店中（新工程使用默认的 demo@B）
  const g = path.join(tmp, 'game-other');
  fs.cpSync(FIXTURE, g, { recursive: true });
  const status = (golden) => (golden ? { phase: 1, level: 50, skillLevel: 7, equipLevel: 0 } : { phase: 1, level: 1, skillLevel: 4, equipLevel: 0 });
  for (const rel of ['data/chess.json', 'data/versions/demo-b/chess.json']) {
    const file = path.join(g, rel);
    const chess = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const rec of Object.values(chess)) rec.status = status(rec.isGolden);
    if (rel === 'data/chess.json') {
      chess.chess_e_1 = { chessId: 'chess_e_1', name: '戊', isGolden: false, bonds: [], charId: 'char_e', nationId: 'yan', tier: 1, isDiy: false, upgradeChessId: 'chess_e_2', status: status(false) };
      chess.chess_e_2 = { ...chess.chess_e_1, chessId: 'chess_e_2', isGolden: true, upgradeChessId: null, status: status(true) };
    }
    fs.writeFileSync(file, JSON.stringify(chess, null, 1));
  }
  const editor = await createEditor({ dataDir: path.join(tmp, 'data-other'), gameDir: g, port: 0 });
  const call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  try {
    await call('POST', 'projects', { name: '其他一期' });
    const view = (await call('GET', 'plan')).body;
    const e = view.others.find((o) => o.charId === 'char_e');
    assert.ok(e && e.name === '戊' && e.canShop, JSON.stringify(view.others));
    assert.equal(view.shop.some((o) => o.charId === 'char_e'), false);
    const item = { kind: 'newBond', thresholds: [3, 6], name: '加入盟约', members: ['char_a', 'char_e'], diyMembers: [] };
    const r = await call('POST', 'plan/start', { items: [item], switches: { char_e: 'shop' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const roster = (await call('GET', 'roster')).body;
    assert.deepEqual(roster.changes.map((c) => [c.side, c.charId, c.on]), [['shop', 'char_e', true]]);
    const row = (await call('GET', 'list?kind=bond')).body.rows.find((x) => x.name === '加入盟约');
    const bond = (await call('GET', `newbond?key=${row.id.slice(4)}`)).body.bond;
    assert.deepEqual(bond.members, ['char_a', 'char_e']);
  } finally {
    await editor.close();
  }
});
