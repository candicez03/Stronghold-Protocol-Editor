import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tierLines, draftPlan, normalizeItem, applyPlan, todoStatus, blankItem, normalizeSwitches, planPools, switchInPlan, adjustPlan, itemKey, NO_FIXES } from '../src/core/plan.js';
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
  assert.deepEqual(todos.map((t) => t.kind), ['summon', 'bond.members', 'bond.effects', 'bond.icon', 'traits', 'export']);
  const effects = todos.find((t) => t.kind === 'bond.effects');
  assert.equal(effects.target.focusKey, 'effects');
  // 描述中写到的召唤物会随“读成积木”读出，不再提醒；没有写到的才提醒添加
  assert.match(effects.detail, /读成积木/);
  assert.doesNotMatch(effects.detail, /“冰淇淋机”/);
  const bare = applyPlan(start, items.map((x) => (x.kind === 'newBond' ? { ...x, intent: '' } : x)), CTX, ops).todos;
  assert.match(bare.find((t) => t.kind === 'bond.effects').detail, /“冰淇淋机”/);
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
    assert.deepEqual(r.body.project.plan, { stage: 'ask', open: 0, total: 0, todos: [] });
    r = await call('POST', 'plan/draft', { text: `${LATERANO}\n顺便改一下测试盟约。`, goals: [] });
    const kinds = r.body.items.map((x) => x.kind);
    assert.ok(kinds.includes('newBond') && kinds.includes('summon') && kinds.includes('traits') && kinds.includes('addon'), kinds.join());
    assert.equal((await call('GET', 'plan')).body.shop.length > 0, true);
    const items = (await call('POST', 'plan/draft', { text: LATERANO, goals: [] })).body.items;
    r = await call('POST', 'plan/start', { items, text: LATERANO });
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
    const item = { ...blankItem('newBond', CTX), name: '换边盟约', members: ['char_a'], diyMembers: ['char_c', 'char_d'] };
    // 换不过去的干员：整个开始失败，工程不变
    let r = await call('POST', 'plan/start', { items: [item], text: '', switches: { char_a: 'diy' } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /甲/);
    assert.equal((await call('GET', 'list?kind=bond')).body.rows.some((x) => x.name === '换边盟约'), false);
    r = await call('POST', 'plan/start', { items: [item], text: '', switches: { char_c: 'shop' } });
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

test('计划：盟约名前后的“叫做”“新的”“两个”不算名字，同一个盟约只建一次', () => {
  const names = (t) => draftPlan(t, [], CTX).items.filter((x) => x.kind === 'newBond').map((x) => x.name);
  assert.deepEqual(names('想要一个新盟约叫做冰雪盟约'), ['冰雪']);
  assert.deepEqual(names('做一个新的盟约，名字叫冰雪盟约'), ['冰雪']);
  assert.deepEqual(names('我想新建一个盟约，叫冰雪盟约'), ['冰雪']);
  assert.deepEqual(names('新建一个叫冰雪的盟约'), ['冰雪']);
  assert.deepEqual(names('新建盟约“冰雪”，3人：攻击+10%'), ['冰雪']);
  assert.deepEqual(names('新增两个盟约：冰雪盟约和火焰盟约'), ['冰雪', '火焰']);
  assert.deepEqual(names('想加一个和平盟约'), ['和平'], '名字里的“和”不拆');
  assert.deepEqual(names('我想做一个新的盟约，3人：攻击+10%'), ['新盟约'], '没有名字时用默认名');
});

test('计划中的其他一期干员：选择后加入名单和加入记录，从所有名单去掉后不再加入', () => {
  const others = [{ charId: 'char_e', name: '戊', faction: 'yan', canShop: true, canDiy: false }];
  let pools = planPools(CTX.shop, CTX.diy, {}, others);
  assert.equal(pools.shop.some((o) => o.charId === 'char_e'), false, '没有选择时不在名单中');
  pools = planPools(CTX.shop, CTX.diy, { char_e: 'shop' }, others);
  assert.deepEqual(pools.shop.map((o) => o.charId), ['char_a', 'char_b', 'char_e']);
  pools = planPools(CTX.shop, CTX.diy, { char_e: 'diy' }, others);
  assert.deepEqual(pools.diy.find((o) => o.charId === 'char_e').factions, ['yan']);
  const draft = { items: [{ id: 'n', kind: 'newBond', name: '冰雪', members: ['char_a', 'char_e'], diyMembers: [] }], notes: [], switches: { char_e: 'shop' } };
  const home = (c) => (CTX.shop.some((o) => o.charId === c) ? 'shop' : CTX.diy.some((o) => o.charId === c) ? 'diy' : null);
  assert.deepEqual(adjustPlan(draft, NO_FIXES, home).switches, { char_e: 'shop' }, '还在名单中');
  const key = itemKey(draft.items[0]);
  const dropped = adjustPlan(draft, { ...NO_FIXES, gone: { [`${key} char_e`]: true } }, home);
  assert.deepEqual([dropped.items[0].members, dropped.switches], [['char_a'], {}], '从名单去掉后不再加入');
  const off = adjustPlan(draft, { ...NO_FIXES, off: { [key]: true } }, home);
  assert.deepEqual([off.items[0].on, off.switches], [false, {}], '整项不做时不再加入');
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
    const item = { ...blankItem('newBond', CTX), name: '加入盟约', members: ['char_a', 'char_e'], diyMembers: [] };
    const r = await call('POST', 'plan/start', { items: [item], text: '', switches: { char_e: 'shop' } });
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

test('计划：描述中写其他一期的干员也能认出，加入这一期的商店；写明放进自选时加入自选', () => {
  const ctx = { ...CTX, others: [
    { charId: 'char_e', name: '隐现', faction: 'yan', canShop: true, canDiy: true },
    { charId: 'char_f', name: '流明', faction: 'laterano', canShop: false, canDiy: true },
    { charId: 'char_g', name: '新约隐现', faction: 'yan', canShop: true, canDiy: true },
  ] };
  let out = draftPlan('想加一个冰雪盟约，成员有隐现和流明。\n3人：攻击+10%', [], ctx);
  let bond = out.items.find((x) => x.kind === 'newBond');
  assert.deepEqual([bond.name, bond.members, bond.diyMembers], ['冰雪', ['char_e'], ['char_f']]);
  assert.deepEqual(out.switches, { char_e: 'shop', char_f: 'diy' }, '没有商店资料的加入自选');
  out = draftPlan('想加一个冰雪盟约，把隐现放进自选', [], ctx);
  bond = out.items.find((x) => x.kind === 'newBond');
  assert.deepEqual([bond.members, bond.diyMembers, out.switches], [[], ['char_e'], { char_e: 'diy' }]);
  // 长名字优先：“新约隐现”不算提到“隐现”
  out = draftPlan('想加一个冰雪盟约，成员有新约隐现', [], ctx);
  assert.deepEqual(out.items.find((x) => x.kind === 'newBond').members, ['char_g']);
  // 没有用在盟约中：只加入商店
  out = draftPlan('把隐现加进商店', [], ctx);
  assert.deepEqual(out.items.map((x) => [x.kind, x.operators]), [['roster', ['char_e']]]);
  assert.deepEqual(out.switches, { char_e: 'shop' });
  // 加入官方盟约
  out = draftPlan('改一下测试盟约，加入隐现', [], ctx);
  assert.deepEqual(out.items.find((x) => x.kind === 'join').members, ['char_e']);
  // 没有提到时不加入，势力也不会带上其他一期的干员
  out = draftPlan(LATERANO, [], ctx);
  assert.deepEqual(out.switches, {});
});

test('计划：各档效果归前面提到的盟约；效果中提到的盟约不算要做的盟约', () => {
  const { items } = draftPlan('新增两个盟约\n冰雪盟约：\n3人：攻击+10%\n火焰盟约：\n2人：防御+10%\n4人：使测试盟约层数+4', [], CTX);
  const bonds = items.filter((x) => x.kind === 'newBond');
  assert.deepEqual(bonds.map((x) => [x.name, x.thresholds, x.intent]), [['冰雪', [3], '3人：攻击+10%'], ['火焰', [2, 4], '2人：防御+10%\n4人：使测试盟约层数+4']]);
  assert.equal(items.some((x) => x.kind === 'addon'), false);
});

test('计划的更正：描述再次识别后按名字保留', () => {
  const home = (c) => (CTX.shop.some((o) => o.charId === c) ? 'shop' : 'diy');
  const fixes = { off: { 'summon:冰淇淋机': true }, gone: { 'newBond:拉特兰 char_d': true }, side: { char_c: 'shop' } };
  for (const text of [LATERANO, `${LATERANO}\n再改几个字`]) {
    const { items, switches } = adjustPlan(draftPlan(text, [], CTX), fixes, home);
    const bond = items.find((x) => x.kind === 'newBond');
    assert.deepEqual([bond.members, bond.diyMembers], [['char_a', 'char_c'], []]);
    assert.deepEqual(switches, { char_c: 'shop' });
    assert.equal(items.find((x) => x.kind === 'summon').on, false);
  }
});
