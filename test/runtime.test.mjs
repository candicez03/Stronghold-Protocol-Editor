// 通用解释器的单元测试：在假战斗事件总线和假备战上下文中运行 runtimeBattle.js、runtimePrep.js，
// 按原版接口的调用记录判断行为。重构解释器时以这些测试保证行为不变。原版引擎中的运行见 integration.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installRules } from '../src/core/rules/runtimeBattle.js';
import { prepHandler } from '../src/core/rules/runtimePrep.js';
import { flatRules, op, enemy, skill, fakeBattle, calls, fakePrep, compileBattle, compilePrep } from './fake-runtime.mjs';

const BAND = { kind: 'band', band: 'x' };
const near = (a, b) => Math.abs(a - b) < 1e-9;
/** 选了策略 x 的玩家 p1（【炎】已激活 10 层，【谢拉格】未激活 30 层）和没选的 p2。 */
const players = () => [
  { playerId: 'p1', bandId: 'x', bonds: { yan: { active: true, tier: 1, layers: 10 }, kj: { active: false, tier: 0, layers: 30 } } },
  { playerId: 'p2', bandId: 'y', bonds: {} },
];
/** 战斗的每项测试运行两遍：直接调用模块中的解释器，以及用生成脚本的源代码。 */
const MODES = [
  (battle, RULES, hooks) => installRules(battle, RULES, hooks),
  (battle, RULES, hooks) => compileBattle(RULES.generic)(battle, RULES, hooks),
];
const both = (fn) => {
  for (const install of MODES) {
    const setup = (rules, o = {}) => {
      const battle = fakeBattle({ players: players(), ...o });
      install(battle, { generic: rules }, o.hooks);
      return battle;
    };
    fn({ install, setup });
  }
};

// ---- 战斗 ------------------------------------------------------------------------------------------------------

test('战斗解释器：常驻属性加给对象，之后上场的单位也获得；只对达到档位的玩家生效', () =>
  both(({ install, setup }) => {
    const owner = { kind: 'bond', bond: 'yan', tier: 2, core: false };
    const rules = flatRules(owner, { when: { t: 'always' }, do: [{ t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0.1 }, dur: 'battle' }] });
    const a = op({ bonds: ['yan'] });
    const b = op({});
    const c = op({ owner: 'p2', bonds: ['yan'] });
    const battle = fakeBattle({
      players: [{ playerId: 'p1', bonds: { yan: { active: true, tier: 2 } } }, { playerId: 'p2', bonds: { yan: { active: true, tier: 1 } } }],
      units: [a, b, c],
    });
    install(battle, { generic: rules });
    battle.emit('battleStart');
    assert.deepEqual(calls(battle.log, 'buff').map((x) => [x[0], x[2]]), [[a.id, { atkPct: 0.1 }]]);
    const d = op({ bonds: ['yan'] });
    battle.allyUnits.push(d);
    battle.emit('deploy', { unit: d, initial: false });
    const key = 'sp-editor:r:r1';
    assert.deepEqual([a, b, c, d].map((u) => u.buffs.filter((x) => x.key === key).length), [1, 0, 0, 1]);
  }));

test('战斗解释器：没有规则时不注册任何钩子；只为用到的触发注册', () =>
  both(({ install, setup }) => {
    const none = fakeBattle({ players: players() });
    install(none, { generic: [] });
    assert.equal(none.hooked('battleStart'), false);
    const one = setup(flatRules(BAND, { when: { t: 'kill', who: 'allies' }, do: [{ t: 'dp', value: { n: 1 } }] }));
    assert.equal(one.hooked('kill'), true);
    assert.equal(one.hooked('attack'), false);
    assert.equal(one.hooked('damaged'), false);
  }));

test('战斗解释器：数值按层数（一个或几个已激活的盟约）、数量、上限和精锐计算', () =>
  both(({ install, setup }) => {
    const buff = (value, who = 'allies') => ({ t: 'buff', who, stat: 'atkPct', value, dur: 'battle' });
    const rules = flatRules(
      BAND,
      { id: 'layer', when: { t: 'battleStart' }, do: [buff({ n: 0.1, layer: { add: 0.01, every: 3, bond: 'yan' } })] },
      { id: 'multi', when: { t: 'battleStart' }, do: [buff({ n: 0, layer: { add: 0.01, every: 1, bond: ['yan', 'kj'] } })] },
      { id: 'per', when: { t: 'battleStart' }, do: [buff({ n: 0, per: { add: 0.05, what: 'elite' } })] },
      { id: 'max', when: { t: 'battleStart' }, do: [buff({ n: 0.5, max: 0.2 })] },
      { id: 'elite', when: { t: 'deploy', who: 'allies' }, do: [buff({ n: 0.1, elite: 0.2 }, 'self')] },
    );
    const a = op({ golden: true });
    const b = op({ golden: true });
    const battle = setup(rules, { units: [a, b] });
    battle.emit('battleStart');
    const got = (id) => calls(battle.log, 'buff').find((x) => x[0] === a.id && x[1] === `sp-editor:r:${id}`)?.[2].atkPct;
    assert.ok(near(got('layer'), 0.13));
    assert.ok(near(got('multi'), 0.1), '只计已激活的【炎】');
    assert.ok(near(got('per'), 0.1));
    assert.ok(near(got('max'), 0.2));
    battle.emit('deploy', { unit: a, initial: true });
    assert.ok(near(got('elite'), 0.2));
  }));

test('战斗解释器：有触发者的事件只在触发者符合时执行；每场次数和冷却生效', () =>
  both(({ install, setup }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const rules = [
      ...flatRules(trait, { id: 'k', when: { t: 'kill', who: 'self' }, do: [{ t: 'dp', value: { n: 1 } }], limit: { perBattle: 2 } }),
      ...flatRules(BAND, { id: 'cd', when: { t: 'attack', who: 'allies' }, do: [{ t: 'dp', value: { n: 5 } }], limit: { cooldown: 5 } }),
    ];
    const mine = op({ charId: 'c1' });
    const other = op({ charId: 'c2' });
    const battle = setup(rules, { units: [mine, other] });
    battle.emit('kill', { killer: other, victim: enemy() });
    for (let i = 0; i < 3; i++) battle.emit('kill', { killer: mine, victim: enemy() });
    assert.deepEqual(calls(battle.log, 'dp'), [['p1', 1], ['p1', 1]]);
    battle.log.length = 0;
    for (const t of [0, 3, 6]) {
      battle.time = t;
      battle.emit('attack', { attacker: mine, targets: [enemy()] });
    }
    assert.deepEqual(calls(battle.log, 'dp'), [['p1', 5], ['p1', 5]]);
  }));

test('战斗解释器：叠加的增益按上限封顶；“直到技能结束”“直到被击倒”的增益按时移除', () =>
  both(({ install, setup }) => {
    const owner = { kind: 'bond', bond: 'lat', tier: 1, core: false };
    const rules = [
      ...flatRules(owner, { id: 'ammo', when: { t: 'ammoUsed', who: 'members' }, do: [{ t: 'buff', who: 'otherMembers', stat: 'atkPct', value: { n: 0.04 }, dur: 'skill', max: { n: 0.08 } }] }),
      ...flatRules(BAND, { id: 'd', when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'allies', stat: 'defPct', value: { n: 0.1 }, dur: 'death' }] }),
    ];
    const m1 = op({ bonds: ['lat'] });
    const m2 = op({ bonds: ['lat'] });
    const battle = fakeBattle({ players: [{ playerId: 'p1', bandId: 'x', bonds: { lat: { active: true, tier: 1 } } }], units: [m1, m2] });
    install(battle, { generic: rules });
    battle.emit('battleStart');
    for (let i = 0; i < 3; i++) battle.emit('ammoUsed', { unit: m1, skill: {} });
    const key = `sp-editor:r:ammo:${m1.id}`;
    assert.equal(calls(battle.log, 'buff').filter((x) => x[1] === key).length, 1);
    assert.equal(m2.findBuff(key).stacks, 2);
    assert.equal(m1.findBuff(key), null, '不加给触发者自己');
    battle.emit('skillEnd', { unit: m1, skill: {} });
    assert.equal(m2.findBuff(key), null);
    battle.emit('death', { unit: m1 });
    assert.equal(m1.findBuff('sp-editor:r:d'), null);
    assert.ok(m2.findBuff('sp-editor:r:d'));
  }));

test('战斗解释器：条件（层数、已激活、几种盟约、概率、生命、状态、精锐、装备、阻挡、场上人数、第一次）', () =>
  both(({ install, setup }) => {
    const rule = (n, c, t = 'battleStart') => ({ id: `c${n}`, when: { t, ...(t === 'attack' ? { who: 'allies' } : {}) }, if: [c], do: [{ t: 'dp', value: { n } }] });
    const conds = [
      { t: 'layers', bond: 'yan', n: 10 },
      { t: 'layers', bond: 'yan', n: 11 },
      { t: 'active', bond: 'kj' },
      { t: 'activeBonds', n: 1 },
      { t: 'chance', p: 0.5 },
      { t: 'chance', p: 0.3 },
      { t: 'hpBelow', who: 'allies', p: 0.5 },
      { t: 'has', who: 'enemies', status: 'cold' },
      { t: 'isElite', who: 'allies' },
      { t: 'equipped', who: 'allies' },
      { t: 'blocking', who: 'allies' },
      { t: 'onBoard', who: 'allies', n: 2 },
      { t: 'onlyOne', who: 'allies' },
      { t: 'activeBonds', cmp: 'only', n: 1 },
      { t: 'activeBonds', cmp: 'only', n: 2 },
    ];
    const rules = flatRules(BAND, ...conds.map((c, i) => rule(i + 1, c)), rule(99, { t: 'first', per: 'battle' }, 'attack'));
    const a = op({ hp: 40, items: ['i'] });
    const b = op({ golden: true, blocking: ['e'] });
    const cold = enemy();
    cold.buffs.push({ key: 'cold' });
    const battle = setup(rules, { units: [a, b], enemies: [cold], rng: () => 0.4 });
    battle.emit('battleStart');
    battle.emit('attack', { attacker: a, targets: [cold] });
    battle.emit('attack', { attacker: a, targets: [cold] });
    assert.deepEqual(calls(battle.log, 'dp').map((x) => x[1]), [1, 4, 5, 7, 8, 9, 10, 11, 12, 14, 99]);
  }));

test('战斗解释器：本盟约的档位条件；核心盟约时变形者（maniShip）也算成员', () =>
  both(({ install, setup }) => {
    const owner = { kind: 'bond', bond: 'yan', tier: 1, core: true };
    const rules = flatRules(
      owner,
      { id: 't2', when: { t: 'battleStart' }, if: [{ t: 'tier', n: 2 }], do: [{ t: 'dp', value: { n: 2 } }] },
      { id: 't3', when: { t: 'battleStart' }, if: [{ t: 'tier', n: 3 }], do: [{ t: 'dp', value: { n: 3 } }] },
      { id: 'm', when: { t: 'always' }, do: [{ t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0.1 }, dur: 'battle' }] },
    );
    const mani = op({ bonds: ['maniShip'] });
    const battle = fakeBattle({ players: [{ playerId: 'p1', bonds: { yan: { active: true, tier: 2 }, maniShip: { active: true, tier: 1 } } }], units: [mani] });
    install(battle, { generic: rules });
    battle.emit('battleStart');
    assert.deepEqual(calls(battle.log, 'dp'), [['p1', 2]]);
    assert.deepEqual(calls(battle.log, 'buff').map((x) => x[0]), [mani.id]);
  }));

test('战斗解释器：对象（本干员、周围、身前身后、攻击范围内、周围的敌人、整备区、地面、远程、精锐、携带装备）', () =>
  both(({ install, setup }) => {
    const whos = ['self', 'around4', 'around8', 'front', 'behind', 'enemiesInRange', 'enemiesAround', 'bench', 'ground', 'ranged', 'elite', 'equipped', 'allies', 'enemiesAround12'];
    const rules = flatRules(BAND, ...whos.map((who, i) => ({ id: who, when: { t: 'deploy', who: 'allies' }, do: [{ t: 'heal', who, value: { n: (i + 1) / 100 } }] })));
    const s = op({ id: 's', r: 1, c: 1, range: [1 * 21 + 5] });
    const f = op({ id: 'f', r: 1, c: 2, position: 'RANGED' });
    const d = op({ id: 'd', r: 2, c: 2, golden: true });
    const bk = op({ id: 'bk', r: 1, c: 0, items: ['i'] });
    const dead = op({ id: 'dead', alive: false });
    const e1 = enemy({ id: 'e1', x: 5, y: 1 });
    const e2 = enemy({ id: 'e2', x: 7, y: 3 });
    // 上下左右两格以内
    const e3 = enemy({ id: 'e3', x: 3, y: 1 });
    const battle = setup(rules, { units: [s, f, d, bk, dead], enemies: [e1, e2, e3] });
    battle.emit('deploy', { unit: s, initial: true });
    const by = {};
    for (const [id, amount] of calls(battle.log, 'heal')) (by[whos[Math.round(amount) - 1]] ??= []).push(id);
    assert.deepEqual(by, {
      self: ['s'], around4: ['f', 'bk'], around8: ['f', 'd', 'bk'], front: ['f'], behind: ['bk'], enemiesInRange: ['e1'], enemiesAround: ['e1', 'e2', 'e3'],
      bench: ['dead'], ground: ['s', 'd', 'bk'], ranged: ['f'], elite: ['d'], equipped: ['bk'], allies: ['s', 'f', 'd', 'bk'], enemiesAround12: ['e3'],
    });
  }));

test('战斗解释器：动作调用原版接口（状态、伤害、治疗、技力、护盾、部署费用、加层数及其上限、属性的特殊写法）', () =>
  both(({ install, setup }) => {
    const on = (id, a) => ({ id, when: { t: 'attack', who: 'allies' }, do: [a] });
    const rules = flatRules(
      BAND,
      on('st', { t: 'status', who: 'target', status: 'cold', sec: { n: 3 } }),
      on('ph', { t: 'damage', who: 'target', dmg: 'phys', value: { n: 1.5 } }),
      on('tr', { t: 'damage', who: 'target', dmg: 'true', value: { n: 20 }, flat: 'flat' }),
      on('bu', { t: 'damage', who: 'target', dmg: 'burn', value: { n: 0.5 } }),
      on('he', { t: 'heal', who: 'self', value: { n: 0.1 } }),
      on('sp', { t: 'sp', who: 'self', value: { n: 5 } }),
      on('sh', { t: 'shield', who: 'self', value: { n: 2 } }),
      on('dp', { t: 'dp', value: { n: 2 } }),
      on('ly', { t: 'layers', which: 'pick', bond: ['yan'], value: { n: 3 }, cap: 4 }),
      on('tl', { t: 'battleLayers', bond: ['yan'], value: { n: 1 }, temp: 'yes' }),
      on('own', { t: 'battleLayers', bond: ['ownActive'], value: { n: 1 } }),
      on('rp', { t: 'buff', who: 'self', stat: 'respawnPct', value: { n: -0.1 }, dur: 'battle' }),
      on('ig', { t: 'buff', who: 'self', stat: 'ignoreDefPct', value: { n: 0.3 }, dur: 'battle' }),
      on('is', { t: 'buff', who: 'self', stat: 'initSp', value: { n: 7 }, dur: 'battle' }),
    );
    const s = op({ id: 's', bonds: ['yan', 'kj'], skill: skill() });
    const e = enemy({ id: 'e' });
    const battle = setup(rules, { units: [s], enemies: [e] });
    battle.emit('attack', { attacker: s, targets: [e] });
    battle.emit('attack', { attacker: s, targets: [e] });
    const log = battle.log;
    assert.deepEqual(calls(log, 'status')[0], ['e', 'cold', 3, null]);
    assert.deepEqual(calls(log, 'damage').slice(0, 2), [['e', 'phys', 150], ['e', 'true', 20]]);
    assert.deepEqual(calls(log, 'element')[0], ['e', 'burn', 50]);
    assert.deepEqual(calls(log, 'heal')[0], ['s', 10]);
    assert.equal(s.skill.sp, 5 * 2 + 7 * 2);
    assert.ok(s.findBuff('sp-editor:shield:sh'));
    assert.deepEqual(calls(log, 'dp'), [['p1', 2], ['p1', 2]]);
    assert.deepEqual(calls(log, 'layers'), [['p1', 'yan', 3], ['p1', 'yan', 1], ['p1', 'yan', 1], ['p1', 'yan', 1]], '上限 4：第二次只加 1；“自身已激活的盟约”不含未激活的【谢拉格】');
    assert.deepEqual(calls(log, 'tempLayers'), [['p1', 'yan', 1], ['p1', 'yan', 1]]);
    const mods = (k) => calls(log, 'buff').find((x) => x[1] === `sp-editor:r:${k}`)[2];
    assert.ok(near(mods('rp').redeployMul, 0.9));
    assert.deepEqual(mods('ig'), { defIgnorePct: 0.3, resIgnorePct: 0.3 });
  }));

test('战斗解释器：加层数加给最多、核心、附加、随机、所有已激活、相邻、这些干员各自的盟约，上限按盟约分别计算；本干员和身前、身后、周围四格；核心盟约的层数', () =>
  both(({ setup }) => {
    const on = (id, a) => ({ id, when: { t: 'deploy', who: 'self' }, do: [a] });
    const rules = flatRules(
      { kind: 'char', char: 'cs' },
      on('top', { t: 'layers', which: 'top', value: { n: 1 } }),
      on('core', { t: 'layers', which: 'core', value: { n: 2 } }),
      on('extra', { t: 'layers', which: 'extra', value: { n: 3 } }),
      on('units', { t: 'layers', which: 'units', who: 'selfBehind', value: { n: 4 } }),
      on('nb', { t: 'layers', which: 'neighbors', dir: 'front', value: { n: 5 } }),
      on('rnd', { t: 'layers', which: 'random', value: { n: 6 } }),
      on('all', { t: 'layers', which: 'allActive', value: { n: 7 } }),
      on('cap', { t: 'layers', which: 'units', who: 'selfAround4', value: { n: 8 }, cap: 10 }),
      on('tmp', { t: 'layers', which: 'core', value: { n: 9 }, temp: 'yes' }),
      on('cv', { t: 'dp', value: { n: 0, layer: { bond: 'core', add: 1, every: 5 } } }),
      ...['selfFront', 'selfBehind', 'selfAround4'].map((who, i) => on(who, { t: 'heal', who, value: { n: (i + 1) / 100 } })),
    );
    const ps = [{ playerId: 'p1', bonds: { yan: { active: true, tier: 1, layers: 10 }, lat: { active: true, tier: 1, layers: 20 }, kj: { active: false, tier: 0, layers: 30 } } }];
    const s = op({ id: 's', charId: 'cs', r: 1, c: 1, bonds: ['yan'] });
    const f = op({ id: 'f', r: 1, c: 2, bonds: ['lat'] });
    const bk = op({ id: 'bk', r: 1, c: 0, bonds: ['kj', 'lat'] });
    const d = op({ id: 'd', r: 2, c: 2, bonds: ['yan'] });
    const battle = setup(rules, { players: ps, core: ['yan'], units: [s, f, bk, d] });
    battle.emit('deploy', { unit: s, initial: true });
    assert.deepEqual(
      calls(battle.log, 'layers').map(([, bond, n]) => bond + n),
      ['lat1', 'yan2', 'lat3', 'yan4', 'lat4', 'yan5', 'lat5', 'yan6', 'yan7', 'lat7', 'yan8', 'lat8', 'lat2'],
      '未激活的【谢拉格】不加；周围四格有两名【拉特兰】干员，上限 10 时第二次只加 2',
    );
    assert.deepEqual(calls(battle.log, 'tempLayers'), [['p1', 'yan', 9]]);
    assert.deepEqual(calls(battle.log, 'dp'), [['p1', 2]], '核心盟约【炎】10 层，每 5 层 +1');
    const heal = {};
    for (const [id, amount] of calls(battle.log, 'heal')) (heal[Math.round(amount)] ??= []).push(id);
    assert.deepEqual(heal, { 1: ['s', 'f'], 2: ['s', 'bk'], 3: ['s', 'f', 'bk'] });
  }));

test('战斗解释器：弹药、补充弹药、复活、再部署、寒风', () =>
  both(({ install, setup }) => {
    const owner = { kind: 'bond', bond: 'lat', tier: 1, core: false };
    const rules = flatRules(
      owner,
      { id: 'am', when: { t: 'skillStart', who: 'members' }, do: [{ t: 'ammo', who: 'self', value: { n: 0.25 } }] },
      { id: 'rf', when: { t: 'ammoUsed', who: 'members' }, do: [{ t: 'refill', who: 'summons', value: { n: 5 } }] },
      { id: 'rv', when: { t: 'death', who: 'members' }, do: [{ t: 'revive', who: 'self' }, { t: 'redeploy', who: 'bench', value: { n: 3 } }] },
      { id: 'wd', when: { t: 'every', sec: 5 }, do: [{ t: 'wind', sec: 2 }] },
    );
    const sk = skill({ kind: 'ammo', active: true, ammoLeft: 10 });
    const m = op({ id: 'm', bonds: ['lat'], skill: sk });
    const tok = op({ id: 'tok', kind: 'token', defId: 'tk', skill: skill({ active: true }) });
    const other = op({ id: 'other', alive: false, respawnAt: 10 });
    const refilled = [];
    const battle = fakeBattle({ players: [{ playerId: 'p1', bonds: { lat: { active: true, tier: 1 } } }], units: [m, tok, other], enemies: [enemy({ id: 'e' })] });
    install(battle, { generic: rules }, { refill: (u, n) => (refilled.push([u.id, n]), false) });
    battle.emit('battleStart');
    battle.emit('skillStart', { unit: m, skill: sk });
    assert.equal(sk.ammoLeft, 12, '10 × 1.25 向下取整');
    battle.emit('ammoUsed', { unit: m, skill: sk });
    assert.deepEqual(refilled, [['tok', 5]]);
    assert.equal(tok.skill.ammoLeft, 5);
    m.alive = false;
    battle.emit('death', { unit: m });
    assert.deepEqual(calls(battle.log, 'revive'), [['m']]);
    assert.equal(other.respawnAt, 7);
    battle.tick(11);
    assert.deepEqual(calls(battle.log, 'fx'), [['coldWind', 1], ['coldWind', 1]]);
  }));

test('战斗解释器：召唤物放在离棋盘中心最近的空位或地图最左侧，经过 spawn 和 onSummon 钩子', () =>
  both(({ install, setup }) => {
    const rules = flatRules(
      BAND,
      { id: 'n', when: { t: 'battleStart' }, do: [{ t: 'summon', token: 'tk', count: 2, place: 'near' }] },
      { id: 'l', when: { t: 'battleStart' }, do: [{ t: 'summon', token: 'tl', count: 2, place: 'left' }] },
    );
    const seen = [];
    const battle = setup(rules, { hooks: { spawn: () => ({ opts: { kit: 1 } }), onSummon: (ps, a, u) => seen.push(u.defId) } });
    battle.rect = { r0: 0, r1: 3, c0: -1, c1: 8 };
    battle.emit('battleStart');
    assert.deepEqual(calls(battle.log, 'spawn'), [['p1', 'tk', 1, 2, false], ['p1', 'tk', 2, 2, false], ['p1', 'tl', 1, -1, true], ['p1', 'tl', 2, -1, true]]);
    assert.deepEqual(seen, ['tk', 'tk', 'tl', 'tl']);
  }));

test('战斗解释器：敌人陷入状态、元素爆发、造成和受到伤害、生命低于、每隔几秒、技能结束的触发', () =>
  both(({ install, setup }) => {
    const dp = (id, when) => ({ id, when, do: [{ t: 'dp', value: { n: Number(id.slice(1)) } }] });
    const rules = flatRules(
      BAND,
      dp('d1', { t: 'enemyStatus', who: 'enemiesInRange', status: 'freeze' }),
      dp('d2', { t: 'elementBurst', who: 'enemiesAround' }),
      dp('d3', { t: 'hitDealt', who: 'allies' }),
      dp('d4', { t: 'hitTaken', who: 'allies' }),
      dp('d5', { t: 'hpBelow', who: 'allies', p: 0.5 }),
      dp('d6', { t: 'every', sec: 5 }),
      dp('d7', { t: 'skillEnd', who: 'allies' }),
    );
    // 敌人在干员身前一格：既在攻击范围内，也在周围8格内
    const s = op({ hp: 40, range: [1] });
    const e = enemy({ x: 1 });
    const battle = setup(rules, { units: [s], enemies: [e] });
    battle.emit('battleStart');
    battle.emit('statusApplied', { source: s, target: e, status: 'freeze', entered: true });
    battle.emit('statusApplied', { source: s, target: e, status: 'cold', entered: true });
    battle.emit('elementBurst', { source: s, target: e });
    battle.emit('damaged', { source: s, target: e, amount: 5 });
    battle.emit('damaged', { source: e, target: s, amount: 5 });
    battle.emit('damaged', { source: s, target: e, amount: 0 });
    battle.emit('hpChanged', { target: s });
    battle.emit('hpChanged', { target: s });
    battle.tick(10);
    battle.emit('skillEnd', { unit: s, skill: {} });
    assert.deepEqual(calls(battle.log, 'dp'), [['p1', 1], ['p1', 2], ['p1', 3], ['p1', 4], ['p1', 5], ['p1', 6], ['p1', 6], ['p1', 7]], '只对选了该策略的 p1 生效');
  }));

// ---- 备战 ------------------------------------------------------------------------------------------------------

/** 备战的每项测试也运行两遍。 */
const PREP_MODES = [(RULES) => prepHandler(RULES), (RULES) => compilePrep(RULES.prep)(RULES)];
const bothPrep = (fn) => {
  for (const handler of PREP_MODES) fn({ handler });
};

const prepPlayer = (o = {}) => ({ bandId: 'x', bonds: { yan: { active: true, tier: 1, layers: 10 }, kj: { active: false, tier: 0, layers: 0 } }, ...o });

test('备战解释器：只为用到的时机注册处理器；盟约档位和策略决定是否生效', () =>
  bothPrep(({ handler }) => {
    const owner = { kind: 'bond', bond: 'yan', tier: 2 };
    const h = handler({ prep: flatRules(owner, { when: { t: 'roundStart' }, do: [{ t: 'funds', value: { n: 2 } }] }) });
    assert.deepEqual(Object.keys(h), ['onRoundStart']);
    const low = fakePrep(prepPlayer());
    h.onRoundStart(low, {});
    assert.deepEqual(low.log, []);
    const high = fakePrep(prepPlayer({ bonds: { yan: { active: true, tier: 2 } } }));
    h.onRoundStart(high, {});
    assert.deepEqual(high.log, [['funds', 2]]);
    const band = handler({ prep: flatRules(BAND, { when: { t: 'prepEnd' }, do: [{ t: 'freeRefresh', value: { n: 1 } }] }) });
    const other = fakePrep(prepPlayer({ bandId: 'y' }));
    band.onPrepEnd(other, {});
    assert.deepEqual(other.log, []);
  }));

test('备战解释器：数值和条件（层数、本回合统计、回合、第一次、同一行、场上人数）', () =>
  bothPrep(({ handler }) => {
    const rule = (id, conds, value = { n: 1 }) => ({ id, when: { t: 'roundStart' }, if: conds, do: [{ t: 'funds', value }] });
    const h = handler({
      prep: flatRules(
        BAND,
        rule('layer', [], { n: 1, layer: { add: 1, every: 5, bond: 'yan' } }),
        rule('spend', [], { n: 0, per: { add: 1, what: 'roundSpend', every: 3 } }),
        rule('round', [{ t: 'round', n: 4 }], { n: 10 }),
        rule('from', [{ t: 'roundFrom', n: 5 }], { n: 20 }),
        rule('every', [{ t: 'roundEvery', n: 2, from: 2 }], { n: 30 }),
        rule('first', [{ t: 'first', per: 'round' }], { n: 40 }),
        rule('board', [{ t: 'onBoard', who: 'allies', n: 2 }], { n: 50 }),
        rule('active', [{ t: 'active', bond: 'kj' }], { n: 60 }),
      ),
    });
    const ctx = fakePrep(prepPlayer({ round: 4, roundStats: { spent: 7 }, board: [{ uid: 1, id: 'a', row: 0, col: 0 }, { uid: 2, id: 'b', row: 0, col: 1 }] }));
    h.onRoundStart(ctx, {});
    h.onRoundStart(ctx, {});
    assert.deepEqual(ctx.log.map((x) => x[1]), [3, 2, 10, 30, 40, 50, 3, 2, 10, 30, 50], '第一次：每回合一次');
  }));

test('备战解释器：加层数的对象（本盟约、指定、自身所属、自身已激活、最多、随机、所有已激活、相邻）', () =>
  bothPrep(({ handler }) => {
    const chess = { a: { charId: 'c1', bonds: ['yan', 'kj'] }, b: { charId: 'c2', bonds: ['zz'] } };
    const which = (w, extra = {}) => ({ id: w, when: { t: 'prepEnd' }, do: [{ t: 'layers', which: w, value: { n: 1 }, needActive: 'yes', ...extra }] });
    const trait = { kind: 'trait', char: 'c1' };
    const h = handler({
      prep: flatRules(trait, which('pick', { bond: ['kj'], needActive: 'no' }), which('own'), which('ownActive'), which('top'), which('random'), which('allActive'), which('neighbors', { dir: 'front' })),
    });
    const ctx = fakePrep(prepPlayer({ bonds: { yan: { active: true, layers: 10 }, zz: { active: true, layers: 20 }, kj: { active: false } }, board: [{ uid: 1, id: 'a', row: 0, col: 0 }, { uid: 2, id: 'b', row: 0, col: 1 }] }), chess);
    h.onPrepEnd(ctx, {});
    assert.deepEqual(ctx.log, [
      ['layers', 'kj', 1, false], ['layers', 'yan', 1, true], ['layers', 'kj', 1, true], ['layers', 'yan', 1, true], ['layers', 'zz', 1, true],
      ['layers', 'yan', 1, true], ['layers', 'yan', 1, true], ['layers', 'zz', 1, true], ['layers', 'yan', 1, true], ['layers', 'zz', 1, true],
    ]);
    const bond = handler({ prep: flatRules({ kind: 'bond', bond: 'yan', tier: 1 }, which('this')) });
    const c2 = fakePrep(prepPlayer());
    bond.onPrepEnd(c2, {});
    assert.deepEqual(c2.log, [['layers', 'yan', 1, true]]);
  }));

test('备战解释器：整备区人数、同一行人数、某盟约不同阶的干员数、售出价格合计；加给核心盟约、附加盟约、整备区每名干员、正前方所有干员', () =>
  bothPrep(({ handler }) => {
    const chess = { a: { charId: 'c1', bonds: ['yan'], tier: 1 }, b: { charId: 'c2', bonds: ['yan', 'zz'], tier: 2 }, c: { charId: 'c3', bonds: ['zz'], tier: 2 }, d: { charId: 'c4', bonds: ['yan'], tier: 2 } };
    const funds = (id, per) => ({ id, when: { t: 'prepEnd' }, do: [{ t: 'funds', value: { n: 0, per: { add: 1, ...per } } }] });
    const which = (w) => ({ id: w, when: { t: 'prepEnd' }, do: [{ t: 'layers', which: w, value: { n: 1 }, needActive: 'yes' }] });
    const trait = { kind: 'trait', char: 'c1' };
    const h = handler({
      prep: flatRules(
        trait,
        funds('bench', { what: 'bench' }), funds('row', { what: 'row' }), funds('tiersYan', { what: 'tiers', bond: 'yan' }), funds('tiersTop', { what: 'tiers', bond: 'top' }),
        funds('sell', { what: 'boardSell' }),
        which('core'), which('extra'), which('benchEach'), which('frontAll'),
      ),
    });
    const ctx = fakePrep(prepPlayer({
      bonds: { yan: { active: true, layers: 5 }, zz: { active: true, layers: 9 }, kj: { active: false } }, core: ['yan', 'kj'], sell: { 1: 2, 2: 3, 3: 4 },
      board: [{ uid: 1, id: 'a', row: 0, col: 0 }, { uid: 2, id: 'b', row: 0, col: 1 }, { uid: 3, id: 'c', row: 1, col: 0 }],
      hand: [{ uid: 4, id: 'd' }, { uid: 5, id: 'b' }],
    }), chess);
    h.onPrepEnd(ctx, {});
    assert.deepEqual(ctx.log, [
      ['funds', 2], ['funds', 2], ['funds', 2], ['funds', 1], ['funds', 9],
      ['layers', 'yan', 1, true], ['layers', 'zz', 1, true],
      ['layers', 'yan', 1, true], ['layers', 'yan', 1, true], ['layers', 'zz', 1, true],
      ['layers', 'yan', 1, true], ['layers', 'zz', 1, true],
    ]);
  }));

test('备战解释器：动作调用原版接口（资金、暂存资金、收入、装备、干员、刷新、部署人数、激活人数、晋升、触发获得时、售出价格）', () =>
  bothPrep(({ handler }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const chess = { a: { charId: 'c1', bonds: ['yan'], tier: 3 }, b: { charId: 'c2' } };
    const on = (t, a) => ({ id: a.t, when: { t, who: 'self' }, do: [a] });
    const h = handler({
      prep: flatRules(
        trait,
        on('gain', { t: 'funds', value: { n: 2 } }),
        on('gain', { t: 'nextFunds', value: { n: 1 } }),
        on('gain', { t: 'item', item: 'it', count: { n: 2 } }),
        on('gain', { t: 'randomItem', count: { n: 1 } }),
        on('gain', { t: 'chess', chess: 'ch' }),
        on('gain', { t: 'randomChess', bond: 'yan', tier: 'same' }),
        on('gain', { t: 'freeRefresh', value: { n: 1 } }),
        on('gain', { t: 'deployCap', value: { n: 1 } }),
        on('gain', { t: 'extraCount', bond: 'yan', value: { n: 1 } }),
        on('gain', { t: 'promote', who: 'self' }),
        on('gain', { t: 'triggerGain', who: 'front' }),
        on('sold', { t: 'sellPrice', value: { n: 2 }, set: 'add' }),
      ),
    });
    const piece = { uid: 1, id: 'a', row: 0, col: 0 };
    const ctx = fakePrep(prepPlayer({ board: [piece, { uid: 2, id: 'b', row: 0, col: 1 }] }), chess);
    h.onGain(ctx, { piece });
    h.onGain(ctx, { piece: { uid: 3, id: 'b' } });
    h.onGain(ctx, { piece, kind: 'item' });
    assert.deepEqual(ctx.log, [
      ['funds', 2], ['nextFunds', 1], ['item', 'it'], ['item', 'it'], ['item', 'item@3'], ['chess', 'ch'], ['chess', 'chess:yan::3'],
      ['freeRefresh', 1], ['deployCap', 1], ['extraCount', 'yan', 1], ['promote', 1], ['trigger', 2, 'SERVER_GAIN'],
    ]);
    const ev = { piece, gain: 3 };
    h.onSold(ctx, ev);
    assert.equal(ev.gain, 5);
    const income = handler({ prep: flatRules(BAND, { when: { t: 'income' }, do: [{ t: 'setIncome', value: { n: 0 } }] }) });
    const ie = { income: 5 };
    income.onIncome(fakePrep(prepPlayer()), ie);
    assert.equal(ie.income, 0);
  }));

test('备战解释器：获得干员（指定的按普通版发放、从几名中随机、当前人数最多盟约的、不会是本干员、数量）；奇数和偶数回合', () =>
  bothPrep(({ handler }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const chess = { kj_a: { charId: 'c1', tier: 3 }, c2n: { charId: 'c2', isGolden: false }, c2e: { charId: 'c2', isGolden: true }, x3: { charId: 'c3' } };
    const on = (id, a, cond) => ({ id, when: { t: 'gain', who: 'self' }, if: cond ? [cond] : [], do: [a] });
    const h = handler({
      prep: flatRules(
        trait,
        on('pick', { t: 'chess', chess: 'c2' }),
        on('list', { t: 'chess', source: 'list', pool: ['c3', 'c2'], count: { n: 2 } }),
        on('most', { t: 'chess', source: 'random', bond: 'most', tier: 'shop' }),
        on('ns', { t: 'chess', source: 'random', bond: 'kj', tier: 'any', notSelf: 'yes' }),
        on('odd', { t: 'funds', value: { n: 1 } }, { t: 'round', mode: 'odd' }),
        on('even', { t: 'funds', value: { n: 2 } }, { t: 'round', mode: 'even' }),
      ),
    });
    const ctx = fakePrep(prepPlayer({ round: 3, bonds: { yan: { active: true, tier: 1, count: 2 }, kj: { active: true, tier: 1, count: 4 } } }), chess);
    h.onGain(ctx, { piece: { uid: 1, id: 'kj_a' } });
    assert.deepEqual(ctx.log, [
      ['chess', 'c2n'], ['chess', 'x3'], ['chess', 'x3'], ['chess', 'chess:kj:3:'], ['funds', 1],
    ], '指定的干员发普通版；人数最多的是【谢拉格】（4 名）；本干员是【谢拉格】干员时“不会是本干员”的那条没有发放');
  }));

test('备战解释器：随机干员不高于调度中心等级、没有时任意等阶；不低于某个等阶；获得精锐；累计花费后整局一次', () =>
  bothPrep(({ handler }) => {
    const chess = { lo_a: { tier: 3 }, hi_a: { tier: 5 } };
    const h = handler({
      prep: flatRules(
        BAND,
        { id: 'any', when: { t: 'roundStart' }, if: [{ t: 'round', mode: 'every', n: 2, from: 4 }], do: [{ t: 'chess', source: 'random', bond: 'vic', tier: 'shopAny', count: { n: 1 } }] },
        { id: 'min', when: { t: 'spend', n: 55 }, if: [{ t: 'first', per: 'match' }], do: [{ t: 'chess', source: 'random', bond: 'lat', tier: 'min', minTier: 4, elite: 'yes', count: { n: 1 } }] },
      ),
    });
    const run = (round) => {
      const ctx = fakePrep(prepPlayer({ round }), chess);
      const asked = [];
      // 调度中心等级 3 以下没有【维多利亚】干员；【拉特兰】按 filter 依次试 3 阶和 5 阶的
      ctx.rollChess = (o) => {
        asked.push([o.bond, o.maxTier ?? null]);
        if (o.bond === 'vic') return o.maxTier > 3 ? 'vic_a' : null;
        return ['lo_a', 'hi_a'].find((id) => !o.filter || o.filter(id)) ?? null;
      };
      ctx.gd = { goldenIdOf: (id) => id.replace(/_a$/, '_b') };
      return { ctx, asked };
    };
    const r3 = run(3);
    h.onRoundStart(r3.ctx, {});
    assert.deepEqual(r3.ctx.log, [], '第3回合不获得');
    const r6 = run(6);
    h.onRoundStart(r6.ctx, {});
    assert.deepEqual(r6.asked, [['vic', 3], ['vic', 6]], '先不高于调度中心等级，没有时任意等阶');
    assert.deepEqual(r6.ctx.log, [['chess', 'vic_a']]);
    const sp = run(2);
    for (const amount of [30, 30, 60]) h.onSpend(sp.ctx, { amount });
    assert.deepEqual(sp.ctx.log, [['chess', 'hi_b']], '累计到55后获得一次，之后不再获得；4阶及以上，发精锐');
  }));

test('备战解释器：从几件装备中随机；从几件（几名）中随机、有一定概率改为另外几件（几名），每件分别计算', () =>
  bothPrep(({ handler }) => {
    const chess = { c1_a: { charId: 'c1' }, c2n: { charId: 'c2' }, x3: { charId: 'c3' } };
    const on = (id, a) => ({ id, when: { t: 'gain', who: 'self' }, do: [a] });
    const h = handler({
      prep: flatRules(
        { kind: 'trait', char: 'c1' },
        on('list', { t: 'item', source: 'list', pool: ['i1', 'i2'], count: { n: 2 } }),
        on('odds', { t: 'item', source: 'odds', pool: ['i1', 'i2'], rare: ['r1'], chance: { n: 0.1 }, count: { n: 3 } }),
        on('op', { t: 'chess', source: 'odds', pool: ['c2'], rare: ['c3'], chance: { n: 0.25 }, count: { n: 2 } }),
      ),
    });
    const rolls = [0.5, 0.05, 0.1, 0.3, 0.2];
    const ctx = fakePrep(prepPlayer({ rng: () => rolls.shift() }), chess);
    h.onGain(ctx, { piece: { uid: 1, id: 'c1_a' } });
    assert.deepEqual(ctx.log, [
      ['item', 'i1'], ['item', 'i1'],
      ['item', 'i1'], ['item', 'r1'], ['item', 'i1'],
      ['chess', 'c2n'], ['chess', 'x3'],
    ], '0.05 小于 10%，改为“r1”；0.1 不小于 10%；0.2 小于 25%，改为 c3');
    assert.equal(rolls.length, 0, '“从几件中随机”不掷概率，其余每件掷一次');
  }));

test('备战解释器：每花费N资金、每叠加N层、首次达到N层、每回合次数、特质在整备区也有效', () =>
  bothPrep(({ handler }) => {
    const h = handler({
      prep: flatRules(
        BAND,
        { id: 's', when: { t: 'spend', n: 5 }, do: [{ t: 'funds', value: { n: 1 } }] },
        { id: 'e', when: { t: 'layersEvery', bond: 'yan', n: 10 }, do: [{ t: 'funds', value: { n: 2 } }] },
        { id: 'r', when: { t: 'layersReach', bond: 'yan', n: 50 }, do: [{ t: 'funds', value: { n: 3 } }] },
        { id: 'l', when: { t: 'refresh' }, do: [{ t: 'funds', value: { n: 4 } }], limit: { perRound: 2 } },
      ),
    });
    const ctx = fakePrep(prepPlayer());
    h.onSpend(ctx, { amount: 3 });
    h.onSpend(ctx, { amount: 8 });
    h.onLayers(ctx, { bondId: 'yan', from: 5, to: 32 });
    h.onLayers(ctx, { bondId: 'yan', from: 45, to: 55 });
    h.onLayers(ctx, { bondId: 'yan', from: 55, to: 60 });
    h.onLayers(ctx, { bondId: 'kj', from: 0, to: 100 });
    for (let i = 0; i < 3; i++) h.onRefresh(ctx, {});
    assert.deepEqual(ctx.log.map((x) => x[1]), [1, 1, 2, 2, 2, 2, 3, 2, 4, 4]);

    const trait = { kind: 'trait', char: 'c1' };
    const t = handler({ prep: flatRules(trait, { when: { t: 'prepEnd' }, if: [{ t: 'inBench' }], do: [{ t: 'funds', value: { n: 1 } }] }, { when: { t: 'prepStart' }, do: [{ t: 'funds', value: { n: 9 } }] }) });
    const pc = fakePrep(prepPlayer({ board: [{ uid: 1, id: 'a', row: 0, col: 0 }], hand: [{ uid: 2, id: 'a' }, { uid: 3, id: 'b' }] }), { a: { charId: 'c1' }, b: { charId: 'c2' } });
    t.onPrepEnd(pc, {});
    t.onPrepStart(pc, {});
    assert.deepEqual(pc.log, [['funds', 1], ['funds', 1], ['funds', 9]], '整备区的也算；没有“整备区也有效”时只算场上的');
  }));

test('备战解释器：购买价格只读不改计数，按对象和条件改价或定价', () =>
  bothPrep(({ handler }) => {
    const owner = { kind: 'bond', bond: 'yan', tier: 1 };
    // 旧工程的写法（接在“获得本干员时”）规整后换成“调度中心计算购买价格时”
    const h = handler({
      prep: flatRules(
        owner,
        { id: 'm', when: { t: 'gain', who: 'self' }, do: [{ t: 'price', who: 'members', value: { n: -1 }, set: 'add' }] },
        { id: 'f', when: { t: 'gain', who: 'self' }, if: [{ t: 'first', per: 'round' }], do: [{ t: 'price', who: 'elite', value: { n: 1 }, set: 'set' }] },
      ),
    });
    assert.ok(h.onPrice);
    const ctx = fakePrep(prepPlayer(), { a: { bonds: ['yan'], isGolden: true }, b: { bonds: [] } });
    h.onGain?.(ctx, { piece: { uid: 1, id: 'a' } });
    assert.deepEqual(ctx.log, [], '价格只在 onPrice 中计算');
    h.onPrice(ctx, { kind: 'chess', id: 'a' });
    h.onPrice(ctx, { kind: 'chess', id: 'a' });
    h.onPrice(ctx, { kind: 'chess', id: 'b' });
    h.onPrice(ctx, { kind: 'item', id: 'a' });
    assert.deepEqual(ctx.log, [['setPrice', 1], ['price', -1], ['setPrice', 1], ['price', -1]], '先改为再加减');
  }));

test('词表与战斗处理器表一致：run 含 script 的战斗积木都有处理器，处理器都对应词表中的积木', async () => {
  const { ACTIONS, TRIGGERS, CONDITIONS, WHO, VALUE_PER, LAYER_BONDS, optionSide } = await import('../src/core/rules/vocab.js');
  const { BATTLE_HANDLERS } = await import('../src/core/rules/battle/index.js');
  const H = BATTLE_HANDLERS;
  const script = (def) => def.run.includes('script');
  const battleSide = (def) => def.side === 'battle' || def.side === 'both';
  for (const [k, def] of Object.entries(ACTIONS)) if (def.side === 'battle') assert.equal(k in H.act, script(def), `动作 ${k}`);
  for (const [k, def] of Object.entries(ACTIONS)) if (def.side === 'both' && script(def)) assert.ok(k in H.act, `两边都能用的动作 ${k}`);
  for (const [k, o] of Object.entries(LAYER_BONDS)) assert.equal(!!H.layerBonds[k], optionSide(o) !== 'prep', `加层数的盟约 ${k}`);
  for (const [k, def] of Object.entries(TRIGGERS)) if (def.side === 'battle') assert.equal(k in H.trig, script(def), `触发 ${k}`);
  for (const [k, def] of Object.entries(CONDITIONS)) if (battleSide(def) && script(def)) assert.ok(k in H.cond, `条件 ${k}`);
  for (const [k, def] of Object.entries(WHO)) if (battleSide(def)) assert.ok(H.who[k]?.pick, `对象 ${k}`);
  // 能当触发者：我方触发者要有 match，敌人触发者要有 anchor 或 match，两方都可以的要有 anchor；不能当触发者的没有这两项
  for (const [k, def] of Object.entries(WHO)) {
    if (!battleSide(def)) continue;
    const w = H.who[k];
    const subject = (def.subjectSide ?? def.side) === 'prep' ? undefined : def.subject;
    const ok = { ally: !!w.match && !w.anchor, enemy: !!(w.anchor || w.match), both: !!w.anchor && !w.match }[subject] ?? (!w.match && !w.anchor);
    assert.equal(ok, true, `对象 ${k} 能否当触发者`);
  }
  for (const k of Object.keys(H.act)) assert.ok(ACTIONS[k], `动作 ${k}`);
  for (const k of Object.keys(H.trig)) assert.ok(TRIGGERS[k], `触发 ${k}`);
  for (const k of Object.keys(H.cond)) assert.ok(CONDITIONS[k], `条件 ${k}`);
  for (const k of Object.keys(H.who)) assert.ok(WHO[k], `对象 ${k}`);
  for (const k of Object.keys(H.per)) assert.ok(VALUE_PER[k], `数量 ${k}`);
});

test('词表与备战处理器表一致：run 含 script 的备战积木都有处理器，处理器都对应词表中的积木', async () => {
  const { ACTIONS, TRIGGERS, CONDITIONS, WHO, VALUE_PER, LAYER_BONDS, optionSide } = await import('../src/core/rules/vocab.js');
  const { PREP_HANDLERS } = await import('../src/core/rules/prep/index.js');
  const H = PREP_HANDLERS;
  const script = (def) => def.run.includes('script');
  const prepSide = (def) => def.side === 'prep' || def.side === 'both';
  for (const [k, def] of Object.entries(ACTIONS)) if (def.side === 'prep') assert.equal(k in H.act, script(def), `动作 ${k}`);
  for (const [k, def] of Object.entries(TRIGGERS)) if (def.side === 'prep') assert.equal(k in H.trig, script(def), `触发 ${k}`);
  for (const [k, def] of Object.entries(CONDITIONS)) if (prepSide(def) && script(def)) assert.ok(k in H.cond, `条件 ${k}`);
  for (const [k, def] of Object.entries(ACTIONS)) if (def.side === 'both' && script(def)) assert.ok(k in H.act, `两边都能用的动作 ${k}`);
  for (const [k, o] of Object.entries(LAYER_BONDS)) assert.equal(!!H.layerBonds[k], optionSide(o) !== 'battle', `加层数的盟约 ${k}`);
  // 备战中能当触发者的对象都能判断
  for (const [k, def] of Object.entries(WHO)) if (def.subject && prepSide({ side: def.subjectSide ?? def.side })) assert.ok(H.who[k], `对象 ${k}`);
  for (const k of Object.keys(H.act)) assert.ok(ACTIONS[k], `动作 ${k}`);
  for (const k of Object.keys(H.trig)) assert.ok(TRIGGERS[k], `触发 ${k}`);
  for (const k of Object.keys(H.cond)) assert.ok(CONDITIONS[k], `条件 ${k}`);
  for (const k of Object.keys(H.who)) assert.ok(WHO[k], `对象 ${k}`);
  for (const k of Object.keys(H.per)) assert.ok(VALUE_PER[k], `数量 ${k}`);
  // 每种数量至少有一边能算
  const { BATTLE_HANDLERS } = await import('../src/core/rules/battle/index.js');
  for (const k of Object.keys(VALUE_PER)) assert.ok(H.per[k] || BATTLE_HANDLERS.per[k], `数量 ${k}`);
});

test('战斗解释器：敌人作为触发者时看本干员的攻击范围和周围；身前一格、周围、攻击范围内的我方干员也能作为触发者；对每名目标只生效一次', () =>
  both(({ setup }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const dp = (n, when, more = {}) => ({ id: `d${n}`, when, do: [{ t: 'dp', value: { n } }], ...more });
    const rules = flatRules(
      trait,
      dp(1, { t: 'death', who: 'enemiesInRange' }),
      dp(2, { t: 'elementBurst', who: 'enemiesAround' }),
      dp(3, { t: 'ammoUsed', who: 'front' }),
      dp(4, { t: 'deploy', who: 'alliesInRange' }),
      dp(5, { t: 'skillStart', who: 'around8' }),
      dp(6, { t: 'hitDealt', who: 'self' }, { if: [{ t: 'firstOnTarget' }] }),
    );
    // 本干员在 (1,1)，面朝右，攻击范围只有 (1,3)
    const me = op({ charId: 'c1', r: 1, c: 1, range: [1 * 21 + 3] });
    const front = op({ r: 1, c: 2 });
    const inRange = op({ r: 1, c: 3 });
    const far = op({ r: 3, c: 3 });
    const e1 = enemy({ x: 3, y: 1 }); // 在攻击范围内，不在周围
    const e2 = enemy({ x: 2, y: 2 }); // 在周围8格，不在攻击范围内
    const battle = setup(rules, { units: [me, front, inRange, far], enemies: [e1, e2] });
    battle.emit('death', { unit: e1, reason: 'killed', killer: front });
    battle.emit('death', { unit: e2, reason: 'killed', killer: me });
    battle.emit('death', { unit: enemy({ x: 3, y: 1 }), reason: 'leak', killer: null });
    battle.emit('death', { unit: front, reason: 'killed', killer: e1 });
    battle.emit('elementBurst', { source: me, target: e2 });
    battle.emit('elementBurst', { source: me, target: e1 });
    for (const u of [front, far, me]) battle.emit('ammoUsed', { unit: u, skill: {} });
    for (const u of [inRange, far]) battle.emit('deploy', { unit: u });
    for (const u of [front, far]) battle.emit('skillStart', { unit: u, skill: {} });
    for (const [source, target] of [[me, e1], [me, e1], [me, e2], [front, e1]]) battle.emit('damaged', { source, target, amount: 5 });
    assert.deepEqual(calls(battle.log, 'dp').map((x) => x[1]), [1, 2, 3, 4, 5, 6, 6]);
  }));

test('战斗解释器：相对位置的对象没有触发者时以主人为准；常驻效果只补给新上场且符合的单位；“本干员”总是特质的主人', () =>
  both(({ setup }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const shield = (id, when, who) => ({ id, when, do: [{ t: 'shield', who, value: { n: 1 } }] });
    const rules = flatRules(
      trait,
      shield('b', { t: 'battleStart' }, 'front'),
      shield('a', { t: 'always' }, 'behind'),
      shield('s', { t: 'ammoUsed', who: 'front' }, 'self'),
    );
    const me = op({ charId: 'c1', r: 1, c: 1 });
    const front = op({ r: 1, c: 2 });
    const back = op({ r: 1, c: 0, alive: false });
    const other = op({ r: 3, c: 3, alive: false });
    const battle = setup(rules, { units: [me, front, back, other] });
    battle.emit('battleStart');
    for (const u of [back, other]) {
      u.alive = true;
      battle.emit('deploy', { unit: u });
    }
    battle.emit('ammoUsed', { unit: front, skill: {} });
    const keys = (u) => u.buffs.map((b) => b.key.split(':').pop()).sort();
    assert.deepEqual(keys(me), ['s']);
    assert.deepEqual(keys(front), ['b']);
    assert.deepEqual(keys(back), ['a']);
    assert.deepEqual(keys(other), []);
  }));

test('战斗解释器：特质只对场上有这名干员的玩家生效（自身被击倒时也算）；攻击范围内的我方干员不含自身；别的玩家的单位不作为触发者', () =>
  both(({ setup }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const dp = (n, when, more = {}) => ({ id: `d${n}`, when, do: [{ t: 'dp', value: { n } }], ...more });
    const rules = flatRules(
      trait,
      dp(1, { t: 'battleStart' }),
      dp(2, { t: 'enemyStatus', who: 'enemies', status: 'freeze' }),
      dp(3, { t: 'death', who: 'self' }),
      dp(4, { t: 'deploy', who: 'alliesInRange' }),
    );
    rules.push(...flatRules(trait, { id: 'sh', when: { t: 'enemyStatus', who: 'enemies', status: 'stun' }, do: [{ t: 'shield', who: 'around4', value: { n: 1 } }] }));
    // 本干员的攻击范围包括自身所在的格子 (1,1) 和 (1,2)
    const me = op({ charId: 'c1', r: 1, c: 1, range: [1 * 21 + 1, 1 * 21 + 2] });
    const near = op({ r: 0, c: 1 });
    const theirs = op({ owner: 'p2', r: 1, c: 2 });
    const battle = setup(rules, { units: [me, near, theirs] });
    battle.emit('battleStart');
    battle.emit('statusApplied', { entered: true, target: enemy(), status: 'freeze', source: theirs });
    battle.emit('deploy', { unit: me });
    battle.emit('deploy', { unit: theirs });
    battle.emit('statusApplied', { entered: true, target: enemy(), status: 'stun', source: theirs });
    assert.deepEqual(near.buffs.length, 1, '别的玩家的单位引起时，周围4格以本干员为准');
    assert.deepEqual(theirs.buffs.length, 0);
    me.alive = false;
    battle.emit('death', { unit: me, reason: 'killed', killer: enemy() });
    battle.emit('statusApplied', { entered: true, target: enemy(), status: 'freeze', source: null });
    assert.deepEqual(calls(battle.log, 'dp'), [['p1', 1], ['p1', 2], ['p1', 3]]);
  }));

test('战斗解释器：击倒敌人或单位；被击倒或与替身切换；范围内的敌人和干员陷入几种状态之一；即将造成伤害时按敌人种类、状态提升这次伤害', () =>
  both(({ setup }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const dp = (n, when) => ({ id: `d${n}`, when, do: [{ t: 'dp', value: { n } }] });
    const rules = flatRules(
      trait,
      dp(1, { t: 'kill', who: 'self' }),
      dp(2, { t: 'kill', who: 'self', victim: 'unit' }),
      dp(3, { t: 'death', who: 'self', swap: 'yes' }),
      dp(4, { t: 'death', who: 'self' }),
      dp(5, { t: 'enemyStatus', who: 'unitsInRange', status: ['sleep', 'stun'] }),
      dp(6, { t: 'enemyStatus', who: 'enemiesInRange', status: ['sleep', 'stun'] }),
      { id: 'sea', when: { t: 'beforeHit', who: 'self' }, if: [{ t: 'enemyKind', who: 'target', kind: 'seamonster' }], do: [{ t: 'hitScale', mode: 'atk', value: { n: 1.5 } }] },
      // 【炎】10 层，每 2 层 +1%：+5%
      { id: 'bind', when: { t: 'beforeHit', who: 'self' }, if: [{ t: 'has', who: 'target', status: ['bind', 'sluggish'] }], do: [{ t: 'hitScale', mode: 'add', value: { n: 0, layer: { add: 0.01, every: 2, bond: 'yan' } } }] },
    );
    // 本干员的攻击范围：自身所在的 (1,1) 和身前的 (1,2)
    const me = op({ charId: 'c1', r: 1, c: 1, range: [1 * 21 + 1, 1 * 21 + 2] });
    const mate = op({ r: 1, c: 2 });
    const far = op({ r: 3, c: 6 });
    const e = enemy({ x: 2, y: 1 });
    const battle = setup(rules, { units: [me, mate, far], enemies: [e] });
    battle.emit('battleStart');
    const log = () => calls(battle.log, 'dp').map((c) => c[1]);
    battle.emit('kill', { killer: me, victim: e });
    battle.emit('kill', { killer: me, victim: mate });
    assert.deepEqual(log(), [1, 2, 2], '击倒敌人两条都算，击倒我方干员只有“单位”算');
    battle.emit('dollSwap', { unit: me, form: 'doll' });
    battle.emit('dollSwap', { unit: mate, form: 'doll' });
    assert.deepEqual(log().slice(3), [3], '与替身切换只给选了的规则，且是本干员');
    battle.emit('statusApplied', { entered: true, target: mate, status: 'sleep' });
    battle.emit('statusApplied', { entered: true, target: e, status: 'stun' });
    battle.emit('statusApplied', { entered: true, target: e, status: 'freeze' });
    battle.emit('statusApplied', { entered: true, target: far, status: 'sleep' });
    assert.deepEqual(log().slice(4), [5, 5, 6], '范围内的干员陷入只有“敌人和干员”算；没选的状态、范围外的不算');
    const hit = (target, dmg, source = me) => {
      battle.emit('hit', { source, target, dmg });
      return dmg;
    };
    const sea = enemy({ x: 2, y: 1, tags: ['seamonster'] });
    assert.equal(hit(sea, { amount: 100, type: 'phys' }).amount, 150, '攻击海怪敌人：提升至 150%');
    assert.equal(hit(sea, { amount: 100, type: 'phys', tags: ['dot'] }).amount, 100, '持续伤害不算');
    assert.equal(hit(sea, { amount: 100, type: 'phys' }, mate).amount, 100, '不是本干员造成的不算');
    assert.equal(hit(e, { amount: 100, type: 'phys' }).amount, 100, '不是海怪');
    const bound = hit(enemy({ statuses: ['sluggish'] }), { amount: 100, type: 'arts' });
    assert.ok(bound.amount === 100 && near(bound.mul, 1.05), '处于停顿：伤害加算提升 5%：' + JSON.stringify(bound));
    me.alive = false;
    battle.emit('death', { unit: me, reason: 'killed', killer: e });
    assert.deepEqual(log().slice(7), [3, 4], '被击倒时两条都算');
  }));

test('战斗解释器：对象只算某几个盟约的干员（动作、条件、触发者，以及常驻效果之后上场的单位）', () =>
  both(({ setup }) => {
    const rules = flatRules(
      BAND,
      { id: 'sp', when: { t: 'battleStart' }, do: [{ t: 'sp', who: 'allies', whoBond: ['egir', 'kj'], value: { n: 5 } }] },
      { id: 'n', when: { t: 'battleStart' }, if: [{ t: 'onBoard', cmp: 'least', n: 2, who: 'allies', whoBond: ['egir'] }], do: [{ t: 'dp', value: { n: 1 } }] },
      { id: 'k', when: { t: 'kill', who: 'allies', whoBond: ['syr'] }, do: [{ t: 'dp', value: { n: 2 } }] },
      { id: 'a', when: { t: 'always' }, do: [{ t: 'buff', who: 'allies', whoBond: ['egir'], stat: 'atkFlat', value: { n: 10 }, dur: 'battle' }] },
    );
    const egir = op({ bonds: ['egir'], skill: skill() });
    const kj = op({ bonds: ['kj', 'x'], skill: skill() });
    const syr = op({ bonds: ['syr'], skill: skill() });
    const battle = setup(rules, { units: [egir, kj, syr] });
    battle.emit('battleStart');
    assert.deepEqual([egir, kj, syr].map((u) => u.skill.sp), [5, 5, 0], '属于其中任意一个盟约就算');
    assert.deepEqual(calls(battle.log, 'dp'), [], '场上只有 1 名【egir】干员');
    battle.emit('kill', { killer: egir, victim: enemy() });
    battle.emit('kill', { killer: syr, victim: enemy() });
    assert.deepEqual(calls(battle.log, 'dp'), [['p1', 2]], '只有【syr】干员击倒时');
    const late = op({ bonds: ['egir'] });
    const other = op({ bonds: ['kj'] });
    battle.allyUnits.push(late, other);
    battle.emit('deploy', { unit: late });
    battle.emit('deploy', { unit: other });
    assert.deepEqual([egir, kj, late, other].map((u) => u.buffs.length), [1, 0, 1, 0], '之后上场的单位也按盟约筛选');
  }));

test('战斗解释器：授予特质，被授予的干员作为“本干员”（身前一格、同一行最右边、按盟约筛选的所有干员），原本的主人不再算', () =>
  both(({ setup }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const rules = flatRules(
      trait,
      { id: 'f', when: { t: 'skillStart', who: 'self' }, do: [{ t: 'layers', which: 'pick', bond: ['yan'], value: { n: 1 } }], grant: { who: 'front' } },
      { id: 'row', when: { t: 'battleStart' }, do: [{ t: 'sp', who: 'self', value: { n: 5 } }], grant: { who: 'rowEnd' } },
      { id: 'kj', when: { t: 'always' }, do: [{ t: 'buff', who: 'self', stat: 'atkFlat', value: { n: 10 }, dur: 'battle' }], grant: { who: 'allies', whoBond: ['kj'] } },
    );
    const a = op({ charId: 'c1', r: 0, c: 0, skill: skill() });
    const b = op({ r: 0, c: 1, skill: skill() });
    const far = op({ r: 0, c: 3, skill: skill(), bonds: ['kj'] });
    const other = op({ r: 1, c: 5, skill: skill() });
    const battle = setup(rules, { units: [a, b, far, other] });
    battle.emit('battleStart');
    assert.deepEqual([a, b, far, other].map((u) => u.skill.sp), [0, 0, 5, 0], '主人所在的一行最右边的干员');
    assert.deepEqual([a, b, far, other].map((u) => u.buffs.length), [0, 0, 1, 0], '只授予【kj】干员');
    battle.emit('skillStart', { unit: a, skill: a.skill });
    battle.emit('skillStart', { unit: other, skill: other.skill });
    assert.deepEqual(calls(battle.log, 'layers'), [], '原本的主人和其他干员开启技能时不算');
    battle.emit('skillStart', { unit: b, skill: b.skill });
    assert.deepEqual(calls(battle.log, 'layers'), [['p1', 'yan', 1]], '身前一格的干员开启技能时');
  }));

test('战斗解释器：概率、持续秒数、叠加上限随层数变化；不处于某种状态；伤害提升至（最终伤害）；写了上限的增益叠加；自身和周围8格', () =>
  both(({ setup }) => {
    const yan = (add) => ({ n: 0, layer: { add, every: 1, bond: 'yan' } });
    const rules = flatRules(
      BAND,
      // 【炎】10 层：概率 0.05 × 10 = 50%（假随机数为 0，大于 0 就成立）；第二条为 0%
      { id: 'c1', when: { t: 'battleStart' }, if: [{ t: 'chance', p: yan(0.05) }], do: [{ t: 'dp', value: { n: 1 } }] },
      { id: 'c0', when: { t: 'battleStart' }, if: [{ t: 'chance', p: yan(0) }], do: [{ t: 'dp', value: { n: 5 } }] },
      { id: 'sec', when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'allies', stat: 'aspd', value: { n: 1 }, dur: 'sec', sec: { n: 2, layer: { add: 0.5, every: 1, bond: 'yan' } } }] },
      { id: 'cap', when: { t: 'deploy', who: 'allies' }, do: [{ t: 'buff', who: 'allies', stat: 'atkPct', value: { n: 0.2 }, max: { n: 0, layer: { add: 0.05, every: 1, bond: 'yan' } } }] },
      { id: 'cold', when: { t: 'beforeHit', who: 'allies' }, if: [{ t: 'has', who: 'target', status: ['cold', 'freeze'], neg: 'yes' }], do: [{ t: 'hitScale', mode: 'to', value: { n: 1.2 } }] },
    );
    const a = op({ r: 1, c: 1 });
    const battle = setup(rules, { units: [a] });
    battle.emit('battleStart');
    assert.deepEqual(calls(battle.log, 'dp'), [['p1', 1]], '50% 成立，0% 不成立');
    assert.equal(battle.log.find((x) => x[0] === 'buff' && x[2].includes(':r:sec'))[4], 7, '持续 2 + 0.5 × 10 秒');
    // 上限 0.05 × 10 = 50%：每次 +20%，叠 2 层
    for (let i = 0; i < 3; i++) battle.emit('deploy', { unit: a });
    assert.equal(a.findBuff(a.buffs.find((b) => b.key.includes(':r:cap')).key).stacks, 2);
    const hit = (target) => {
      const dmg = { amount: 100, type: 'phys' };
      battle.emit('hit', { source: a, target, dmg });
      return dmg;
    };
    assert.deepEqual([hit(enemy()).mul, hit(enemy({ statuses: ['freeze'] })).mul], [1.2, undefined], '不处于寒冷或冻结的敌人：最终伤害 ×1.2');
    assert.equal(hit(enemy()).amount, 100, '伤害提升至不改攻击力部分');

    const trait = { kind: 'trait', char: 'c1' };
    const me = op({ charId: 'c1', r: 1, c: 1 });
    const diag = op({ r: 0, c: 0 });
    const far = op({ r: 1, c: 3 });
    const b2 = setup(flatRules(trait, { when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'selfAround8', stat: 'atkFlat', value: { n: 5 } }] }), { units: [me, diag, far] });
    b2.emit('battleStart');
    assert.deepEqual([me, diag, far].map((u) => u.buffs.length), [1, 1, 0], '自身和周围8格（斜向也算）');
  }));

test('战斗解释器：每 N 次生效一次按触发者分别计数，先计数再判断条件；同一行的条件看触发者所在的行', () =>
  both(({ setup }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const rules = flatRules(
      trait,
      { id: 'n', when: { t: 'ammoUsed', who: 'self' }, do: [{ t: 'dp', value: { n: 1 } }], limit: { every: 3 } },
      { id: 'row', when: { t: 'ammoUsed', who: 'self' }, if: [{ t: 'sameRow', n: 3 }], do: [{ t: 'dp', value: { n: 9 } }], limit: { every: 2 } },
    );
    const a = op({ charId: 'c1', r: 1, c: 0 });
    const b = op({ charId: 'c1', r: 2, c: 0 });
    const battle = setup(rules, { units: [a, b, op({ r: 1, c: 1 }), op({ r: 1, c: 2 })] });
    for (let i = 0; i < 6; i++) battle.emit('ammoUsed', { unit: a, skill: {} });
    for (let i = 0; i < 2; i++) battle.emit('ammoUsed', { unit: b, skill: {} });
    // a：第 3、6 次各加 1；第 2、4、6 次同一行有 3 名干员，各加 9（同一次按规则的顺序）；b：第 2 次所在行只有自己，不加
    assert.deepEqual(calls(battle.log, 'dp').map((x) => x[1]), [9, 1, 9, 1, 9]);
  }));

test('备战解释器：每 N 次生效一次按规则计数', () =>
  bothPrep(({ handler }) => {
    const h = handler({ prep: flatRules(BAND, { when: { t: 'refresh' }, do: [{ t: 'funds', value: { n: 1 } }], limit: { every: 2 } }) });
    const ctx = fakePrep(prepPlayer());
    for (let i = 0; i < 5; i++) h.onRefresh(ctx, {});
    assert.deepEqual(ctx.log, [['funds', 1], ['funds', 1]]);
  }));

test('战斗解释器：弱点伤害按敌人的防御力和法术抗性改为伤害更高的一种（计入无视防御），相同时不变；只作用于带标记的干员，直到被击倒时随之移除', () =>
  both(({ setup }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const me = op({ charId: 'c1', r: 1, c: 1 });
    const other = op({ r: 2, c: 1 });
    const battle = setup(flatRules(trait, { when: { t: 'battleStart' }, do: [{ t: 'weakness', who: 'self', dur: 'death' }] }), { units: [me, other] });
    battle.emit('battleStart');
    const typeOf = (source, type, def, res) => {
      const t = enemy();
      Object.assign(t.s, { def, res });
      const dmg = { amount: 100, type };
      battle.emit('damageCalculate', { source, target: t, dmg });
      return dmg.type;
    };
    assert.equal(typeOf(me, 'phys', 80, 0), 'arts', '高防御：物理改为法术');
    assert.equal(typeOf(me, 'arts', 0, 50), 'phys', '高法抗：法术改为物理');
    assert.equal(typeOf(me, 'phys', 50, 50), 'phys', '相同时不变');
    assert.equal(typeOf(me, 'true', 80, 0), 'true', '真实伤害不变');
    assert.equal(typeOf(other, 'phys', 80, 0), 'phys', '没有标记的干员不变');
    me.s = { defIgnorePct: 1 };
    assert.equal(typeOf(me, 'phys', 80, 10), 'phys', '无视全部防御时物理更高');
    battle.emit('death', { unit: me });
    me.s = {};
    assert.equal(typeOf(me, 'phys', 80, 0), 'phys', '被击倒后移除');
  }));

test('备战解释器：“这名干员属于某盟约”在计“每 N 次”之前判断；每回合的次数上限；触发者的等阶', () =>
  bothPrep(({ handler }) => {
    const chess = { vic_a: { bonds: ['vic'], tier: 4 }, kz_a: { bonds: ['kz'], tier: 2 }, mani_a: { bonds: ['maniShip'], tier: 3 } };
    const h = handler({ prep: flatRules(BAND,
      { id: 'b3', when: { t: 'buy', who: 'allies' }, if: [{ t: 'memberOf', bond: ['vic'] }], do: [{ t: 'item', source: 'random', count: { n: 1 }, tier: 'shop' }], limit: { every: 3 } },
      { id: 'kz', when: { t: 'buy', who: 'allies' }, if: [{ t: 'memberOf', bond: ['kz'] }], do: [{ t: 'nextFunds', value: { n: 1 } }], limit: { perRound: 2 } },
      { id: 'tier', when: { t: 'buy', who: 'allies' }, if: [{ t: 'memberOf', bond: ['core1'] }], do: [{ t: 'layers', which: 'pick', bond: ['core1'], value: { n: 0, per: { what: 'subjectTier', add: 1 } }, needActive: 'no' }] },
    ) });
    const ctx = fakePrep(prepPlayer({ bonds: { core1: { active: true, tier: 1 }, maniShip: { active: true, tier: 1 } }, core: ['core1'] }), chess);
    const buy = (id) => h.onBuy(ctx, { piece: { uid: id + Math.random(), id } });
    // 中间买别的盟约的干员不算：第 3 名【维多利亚】干员时才获得装备
    for (const id of ['vic_a', 'kz_a', 'kz_a', 'vic_a', 'kz_a', 'vic_a']) buy(id);
    assert.equal(ctx.log.filter((x) => x[0] === 'item').length, 1);
    assert.equal(ctx.log.filter((x) => x[0] === 'nextFunds').length, 2, '每回合至多 2 次');
    // 已激活的【调和】干员算核心盟约：加等同于它等阶的层数
    buy('mani_a');
    assert.deepEqual(ctx.log.filter((x) => x[0] === 'layers'), [['layers', 'core1', 3, false]]);
  }));

test('战斗解释器：造成伤害时额外造成的伤害不再触发“造成伤害时”；被击倒时按触发者的等阶加层数', () =>
  both(({ setup }) => {
    const a = op({ r: 1, c: 1, tier: 5 });
    const e = enemy();
    const battle = setup(flatRules(BAND,
      { when: { t: 'hitDealt', who: 'allies' }, do: [{ t: 'damage', who: 'target', dmg: 'arts', value: { n: 0.2 }, flat: 'atk' }] },
      { when: { t: 'death', who: 'allies' }, do: [{ t: 'layers', which: 'pick', bond: ['yan'], value: { n: 0, per: { what: 'subjectTier', add: 1 } }, temp: 'no' }] },
    ), { units: [a], enemies: [e] });
    battle.emit('battleStart');
    // 假战斗的 dealDamage 不发事件；这里模拟原版：额外的伤害也会发出 damaged
    const deal = battle.dealDamage;
    battle.dealDamage = (o) => {
      deal(o);
      battle.emit('damaged', { source: o.source, target: o.target, amount: o.amount });
    };
    battle.emit('damaged', { source: a, target: e, amount: 10 });
    assert.equal(calls(battle.log, 'damage').length, 1, '只额外造成一次');
    battle.emit('death', { unit: a });
    assert.deepEqual(calls(battle.log, 'layers'), [['p1', 'yan', 5]]);
  }));

test('备战解释器：触发身前一格、身后一格、身前两格干员的某种时机的特质；“身前”沿棋子的朝向', () =>
  bothPrep(({ handler }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const chess = { a: { charId: 'c1' }, b: {}, c: {} };
    const h = handler({ prep: flatRules(trait,
      { when: { t: 'prepStart' }, do: [{ t: 'triggerTrait', dir: 'front2', kind: 'gain' }] },
      { when: { t: 'prepEnd' }, do: [{ t: 'triggerTrait', dir: 'behind', kind: 'prepEnd' }] },
      { when: { t: 'roundStart' }, do: [{ t: 'triggerTrait', dir: 'front', kind: 'prepStart' }] },
    ) });
    // 本干员朝上（原版 DIR_VEC：UP 为 row + 1）：身前是 (2, 1)、(3, 1)，身后是 (0, 1)；右边的 (1, 2) 不算
    const board = [{ uid: 1, id: 'a', row: 1, col: 1, dir: 'UP' }, { uid: 2, id: 'b', row: 2, col: 1 }, { uid: 3, id: 'c', row: 3, col: 1 }, { uid: 4, id: 'b', row: 0, col: 1 }, { uid: 5, id: 'c', row: 1, col: 2 }];
    const ctx = fakePrep(prepPlayer({ board }), chess);
    h.onPrepStart(ctx, {});
    h.onPrepEnd(ctx, {});
    h.onRoundStart(ctx, {});
    assert.deepEqual(ctx.log, [['trigger', 2, 'SERVER_GAIN'], ['trigger', 3, 'SERVER_GAIN'], ['trigger', 4, 'SERVER_PREP_FIN'], ['trigger', 2, 'SERVER_PREP_START']]);
    // 旧工程的“触发身后一格干员的获得时特质”打开时换成新积木
    assert.deepEqual(flatRules(trait, { when: { t: 'gain', who: 'self' }, do: [{ t: 'triggerGain', who: 'behind' }] })[0].act, { t: 'triggerTrait', dir: 'behind', kind: 'gain' });
  }));

test('备战解释器：随机装备可以选不高于或等于调度中心等级', () =>
  bothPrep(({ handler }) => {
    const h = handler({ prep: flatRules(BAND,
      { when: { t: 'roundStart' }, do: [{ t: 'item', source: 'random', count: { n: 1 } }] },
      { when: { t: 'roundStart' }, do: [{ t: 'item', source: 'random', tier: 'exact', count: { n: 1 } }] },
    ) });
    const ctx = fakePrep(prepPlayer({ shopLevel: 4 }));
    h.onRoundStart(ctx, {});
    assert.deepEqual(ctx.log, [['item', 'item@4'], ['item', 'item=4']]);
  }));

test('备战解释器：已激活的盟约至少 / 只有几种', () =>
  bothPrep(({ handler }) => {
    const h = handler({ prep: flatRules(BAND,
      { when: { t: 'roundStart' }, if: [{ t: 'activeBonds', cmp: 'only', n: 1 }], do: [{ t: 'funds', value: { n: 1 } }] },
      { when: { t: 'roundStart' }, if: [{ t: 'activeBonds', cmp: 'least', n: 2 }], do: [{ t: 'funds', value: { n: 2 } }] },
      { when: { t: 'roundStart' }, if: [{ t: 'activeBonds', n: 1 }], do: [{ t: 'funds', value: { n: 4 } }] },
    ) });
    const one = fakePrep(prepPlayer({ bonds: { yan: { active: true, tier: 1, layers: 3 } } }));
    h.onRoundStart(one, {});
    const two = fakePrep(prepPlayer({ bonds: { yan: { active: true, tier: 1, layers: 3 }, kj: { active: true, tier: 1, layers: 1 } } }));
    h.onRoundStart(two, {});
    assert.deepEqual([one.log, two.log], [[['funds', 1], ['funds', 4]], [['funds', 2], ['funds', 4]]]);
  }));

test('备战解释器：临时层数转为固定层数（按某盟约的干员人数）、每次触发后升级、已激活某盟约时整备区也有效', () =>
  bothPrep(({ handler }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const chess = { a: { charId: 'c1', bonds: ['ursus'] }, b: { charId: 'c2', bonds: ['ursus'] }, c: { charId: 'c3', bonds: ['yan'] } };
    const board = [{ uid: 1, id: 'a', row: 0, col: 0 }, { uid: 2, id: 'b', row: 0, col: 1 }, { uid: 3, id: 'c', row: 1, col: 0 }];
    // 场上每有一名【乌萨斯】干员转化1层（2名，要2层）；临时层数只有1层时转1层，转出的层数不要求已激活；没有了就不再加
    const conv = handler({ prep: flatRules(trait, { when: { t: 'prepStart' }, do: [{ t: 'convertTemp', bond: 'ursus', value: { n: 0, per: { add: 1, what: 'members', bond: 'ursus' } } }] }) });
    const pc = fakePrep(prepPlayer({ temp: { ursus: 1 }, board }), chess);
    conv.onPrepStart(pc, {});
    conv.onPrepStart(pc, {});
    assert.deepEqual(pc.log, [['convert', 'ursus', 2, 1], ['layers', 'ursus', 1, false], ['convert', 'ursus', 2, 0]]);

    // 每次触发后升级：+1、+2、+3、+3（至多3）；每触发2次再升级：1、1、2、2、3
    const grow = handler({
      prep: flatRules(
        trait,
        { id: 'g1', when: { t: 'gain', who: 'self' }, do: [{ t: 'layers', which: 'pick', bond: ['kj'], needActive: 'no', value: { n: 1, grow: { add: 1, every: 1 }, max: 3 } }] },
        { id: 'g2', when: { t: 'gain', who: 'self' }, do: [{ t: 'freeRefresh', value: { n: 1, grow: { add: 1, every: 2 }, max: 3 } }] },
      ),
    });
    const gc = fakePrep(prepPlayer(), chess);
    for (let i = 0; i < 5; i++) grow.onGain(gc, { piece: { uid: 9, id: 'a' } });
    assert.deepEqual(gc.log.filter((x) => x[0] === 'layers').map((x) => x[2]), [1, 2, 3, 3, 3]);
    assert.deepEqual(gc.log.filter((x) => x[0] === 'freeRefresh').map((x) => x[1]), [1, 1, 2, 2, 3]);
    // 其他干员获得时不触发，也不计次数
    grow.onGain(gc, { piece: { uid: 8, id: 'b' } });
    assert.equal(gc.log.length, 10);

    // 已激活【炎】或【乌萨斯】时整备区的也算：yan 已激活 → 整备区的也算；都没激活 → 只算场上的
    const bench = handler({ prep: flatRules(trait, { when: { t: 'prepEnd' }, if: [{ t: 'inBench', need: 'active', bond: ['yan', 'kj'] }], do: [{ t: 'nextFunds', value: { n: 1 } }] }) });
    const hand = [{ uid: 5, id: 'a' }];
    const on = fakePrep(prepPlayer({ board: [board[0]], hand }), chess);
    bench.onPrepEnd(on, {});
    assert.deepEqual(on.log, [['nextFunds', 1], ['nextFunds', 1]]);
    const off = fakePrep(prepPlayer({ board: [board[0]], hand, bonds: { yan: { active: false, tier: 0, layers: 0 } } }), chess);
    bench.onPrepEnd(off, {});
    assert.deepEqual(off.log, [['nextFunds', 1]]);
  }));

test('备战解释器：触发场上一名有这种特质的干员（两种顺序）、把身前一格干员的特质当作本干员的特质触发（同样写法的接着往前找）', () =>
  bothPrep(({ handler }) => {
    const trait = { kind: 'trait', char: 'c1' };
    const chess = { a: { charId: 'c1' }, b: { charId: 'c2' } };
    const FIN = [{ eventType: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND' }];
    const COPY = [{ eventType: 'SERVER_PREP_FIN', effectKey: 'SERVER_FRONT_SAME_EFFECT_PREP_FIN' }];
    // 本干员在 (0,0)；(1,0)、(1,2)、(0,3) 有“休整期结束时”特质，(2,0) 没有
    const board = [{ uid: 1, id: 'a', row: 0, col: 0 }, { uid: 2, id: 'b', row: 1, col: 0 }, { uid: 3, id: 'b', row: 1, col: 2 }, { uid: 4, id: 'b', row: 0, col: 3 }, { uid: 5, id: 'b', row: 2, col: 0 }];
    const garrisons = { 1: FIN, 2: FIN, 3: FIN, 4: FIN };
    const sold = (dir) => handler({ prep: flatRules(trait, { when: { t: 'sold', who: 'self' }, do: [{ t: 'triggerTrait', dir, kind: 'prepEnd' }] }) });
    const top = fakePrep(prepPlayer({ board, garrisons }), chess);
    sold('topRight').onSold(top, { piece: board[0], gain: 1 });
    assert.deepEqual(top.log, [['trigger', 3, 'SERVER_PREP_FIN']], '靠上再靠右；没有这种特质的和本干员不算');
    const right = fakePrep(prepPlayer({ board, garrisons }), chess);
    sold('rightBottom').onSold(right, { piece: board[0], gain: 1 });
    assert.deepEqual(right.log, [['trigger', 4, 'SERVER_PREP_FIN']], '靠右再靠下');

    // 当作本干员的特质：身前一格 (0,1) 也是同样写法 → 接着看 (0,2)；(0,2) 的特质以本干员运行
    const copy = handler({ prep: flatRules(trait, { when: { t: 'prepEnd' }, do: [{ t: 'triggerTrait', dir: 'front', kind: 'prepEnd', as: 'self' }] }) });
    const row = [{ uid: 1, id: 'a', row: 0, col: 0 }, { uid: 6, id: 'b', row: 0, col: 1 }, { uid: 7, id: 'b', row: 0, col: 2 }];
    const chain = fakePrep(prepPlayer({ board: row, garrisons: { 6: COPY, 7: FIN } }), chess);
    copy.onPrepEnd(chain, {});
    assert.deepEqual(chain.log, [['trigger', 7, 'SERVER_PREP_FIN', { asUid: 1 }]]);
    // 身前一格没有这种特质：什么也不做
    const none = fakePrep(prepPlayer({ board: row, garrisons: { 6: [] } }), chess);
    copy.onPrepEnd(none, {});
    assert.deepEqual(none.log, []);
  }));

test('备战解释器：调度中心的积木（改写调度中心、复制并冻结、拿走、交换、特殊刷新、免费特殊招募、晋升奖励、装备三选一、装备价格）', () =>
  bothPrep(({ handler }) => {
    const chess = { k1: { bonds: ['kj'], tier: 2 }, k2: { bonds: ['kj'], tier: 3 }, y1: { bonds: ['yan'], tier: 1 } };
    const shop = () => [{ kind: 'chess', id: 'k1' }, { kind: 'chess', id: 'k2' }, { kind: 'item', id: 'i1' }];
    const run = (rule, fire) => {
      const h = handler({ prep: flatRules(BAND, rule) });
      const ctx = fakePrep(prepPlayer({ shop: shop() }), chess);
      fire(h, ctx);
      return ctx.log;
    };
    // 至少出现 1 名【炎】：换掉第一格；已有等同于调度中心等级（3）的干员时不换
    assert.deepEqual(run({ when: { t: 'refresh' }, do: [{ t: 'shopChess', kind: 'bond', bond: 'yan', count: 1 }] }, (h, c) => h.onRefresh(c, {})), [['slot', 0, { kind: 'chess', id: 'chess:yan:3:' }]]);
    assert.deepEqual(run({ when: { t: 'refresh' }, do: [{ t: 'shopChess', kind: 'tier', count: 1 }] }, (h, c) => h.onRefresh(c, {})), []);
    // 复制等阶最高的 k2 到另一格并冻结
    assert.deepEqual(run({ when: { t: 'refresh' }, do: [{ t: 'shopCopy' }] }, (h, c) => h.onRefresh(c, {})), [['slot', 0, { kind: 'chess', id: 'k2', frozen: true }]]);
    assert.deepEqual(run({ when: { t: 'prepStart' }, do: [{ t: 'takeShop', count: 1 }] }, (h, c) => h.onPrepStart(c, {})), [['chess', 'k1'], ['slot', 0, null]]);
    // 交换：换回调度中心的干员，售出的放进那一格，这次不获得资金
    const ev = { piece: { uid: 5, id: 'y1', kind: 'chess' }, gain: 2 };
    assert.deepEqual(run({ when: { t: 'sold', who: 'allies' }, do: [{ t: 'swapShop' }] }, (h, c) => h.onSold(c, ev)), [['chess', 'k1'], ['slot', 0, { kind: 'chess', id: 'y1' }]]);
    assert.equal(ev.gain, 0);
    assert.deepEqual(run({ when: { t: 'levelUp' }, do: [{ t: 'specialRefresh', on: 'next', bond: 'yan', count: 2 }] }, (h, c) => h.onLevelUp(c, {})), [['bondRefresh', 'yan', 2]]);
    // 下次主动刷新：升级时记下，刷新时用掉一次，之后的刷新不再改写
    const manual = run({ when: { t: 'levelUp' }, do: [{ t: 'specialRefresh', on: 'manual', bond: 'yan', count: 6 }] }, (h, c) => {
      h.onLevelUp(c, {});
      h.onRefresh(c, {});
      h.onRefresh(c, {});
    });
    assert.deepEqual(manual, [['arm'], ['mark'], ['slot', 0, { kind: 'chess', id: 'chess:yan:3:' }], ['slot', 1, { kind: 'chess', id: 'chess:yan:3:' }]]);
    assert.deepEqual(run({ when: { t: 'sold', who: 'self' }, do: [{ t: 'recruit', tier: '5' }] }, (h, c) => h.onSold(c, { piece: { uid: 1, id: 'k1' }, gain: 1 })), [['offerChess', ['chess:::5'], { tier: 5 }]]);
    assert.deepEqual(run({ when: { t: 'merge' }, do: [{ t: 'recruit', tier: 'reward' }] }, (h, c) => h.onMerge(c, { kind: 'chess', piece: { uid: 1, id: 'k1' }, consumed: [] })), [['offerChess', null, {}]]);
    // 装备合并进阶时：合成精锐干员不算；可能高一阶即不高于调度中心等级 + 1
    const items = run({ when: { t: 'itemMerge' }, do: [{ t: 'offerItems', count: 3, tier: 'up' }] }, (h, c) => {
      h.onMerge(c, { kind: 'chess', piece: { uid: 1, id: 'k1' }, consumed: [] });
      h.onMerge(c, { kind: 'item', piece: { uid: 2, id: 'i1' }, consumed: [] });
    });
    assert.deepEqual(items, [['offerItems', ['item@4']]]);
    assert.deepEqual(run({ when: { t: 'refresh' }, do: [{ t: 'slotPrice', count: 1, value: 1 }] }, (h, c) => h.onRefresh(c, {})), [['slot', 2, { kind: 'item', id: 'i1', frozen: undefined, price: 1 }]]);
  }));

test('备战解释器：本回合尚未购买过某盟约的干员（买过之后的价格照常，下回合重新计算）', () =>
  bothPrep(({ handler }) => {
    const chess = { y1: { bonds: ['yan'] }, o1: { bonds: ['kj'] } };
    const h = handler({ prep: flatRules(BAND, { when: { t: 'pricing' }, if: [{ t: 'memberOf', bond: ['yan'] }, { t: 'firstBuy', bond: 'yan' }], do: [{ t: 'price', who: 'allies', value: 1, set: 'set' }] }) });
    const ctx = fakePrep(prepPlayer(), chess);
    h.onPrice(ctx, { kind: 'chess', id: 'y1' });
    h.onPrice(ctx, { kind: 'chess', id: 'o1' });
    h.onBuy(ctx, { kind: 'chess', slot: { id: 'y1' }, price: 1 });
    h.onPrice(ctx, { kind: 'chess', id: 'y1' });
    ctx.round = 2;
    h.onPrice(ctx, { kind: 'chess', id: 'y1' });
    assert.deepEqual(ctx.log, [['setPrice', 1], ['setPrice', 1]]);
  }));

test('战斗解释器：“不是精锐”指对象中没有一名是精锐', () =>
  both(({ setup }) => {
    const rule = (id, who) => ({ id, when: { t: 'battleStart' }, if: [{ t: 'state', who, state: 'elite', neg: 'yes' }], do: [{ t: 'dp', value: { n: id === 'all' ? 1 : 2 } }] });
    const rules = flatRules(BAND, rule('all', 'allies'));
    const mixed = setup(rules, { units: [op(), op({ golden: true })] });
    mixed.emit('battleStart');
    const normal = setup(rules, { units: [op(), op()] });
    normal.emit('battleStart');
    assert.deepEqual([calls(mixed.log, 'dp').length, calls(normal.log, 'dp').map((x) => x[1])], [0, [1]]);
  }));

test('战斗解释器：最右边一列按开战时记下（镜像的一方为最左边，召唤物不算）、同名干员、周围4格随机一名有技能的干员、所有单位；每次触发叠加一层；模式；被击倒而结束的技能不算', () =>
  both(({ setup }) => {
    const shield = flatRules(BAND, { when: { t: 'attack', who: 'rightCol' }, do: [{ t: 'shield', who: 'self', value: { n: 1 } }] });
    const shielded = (mirror) => {
      const a = op({ r: 0, c: 2 }), b = op({ r: 1, c: 2 }), c = op({ r: 0, c: 1 }), t = op({ kind: 'token', r: 2, c: 2 });
      const ps = players();
      ps[0].mirror = mirror;
      const battle = setup(shield, { players: ps, units: [a, b, c, t] });
      battle.emit('battleStart');
      // 最右边一列的干员都被击倒后，左边一列也不算
      a.alive = false;
      for (const u of [b, c, t]) battle.emit('attack', { attacker: u, targets: [] });
      return calls(battle.log, 'buff').map((x) => [b, c, t].indexOf([b, c, t].find((u) => u.id === x[0])));
    };
    assert.deepEqual([shielded(false), shielded(true)], [[0], [1]]);

    const x1 = op({ charId: 'A' }), x2 = op({ charId: 'A', golden: true }), y = op({ charId: 'B' });
    const same = setup(flatRules(BAND, { when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'sameName', stat: 'atkPct', value: { n: 0.3 } }] }), { units: [x1, x2, y] });
    same.emit('battleStart');
    assert.deepEqual(calls(same.log, 'buff').map((x) => x[0]), [x1.id, x2.id]);

    const s = op({ r: 1, c: 1, skill: skill() }), passive = op({ r: 0, c: 1, skill: skill({ kind: 'passive' }) }), n = op({ r: 1, c: 2, skill: skill() }), diag = op({ r: 2, c: 2, skill: skill() });
    const sp = setup(flatRules(BAND, { when: { t: 'skillEnd', who: 'ground' }, do: [{ t: 'sp', who: 'around4One', value: { n: 3 } }] }), { units: [s, passive, n, diag] });
    sp.emit('skillEnd', { unit: s, reason: 'end' });
    sp.emit('skillEnd', { unit: s, reason: 'death' });
    assert.deepEqual([passive, n, diag].map((u) => u.skill.sp), [0, 3, 0]);

    const o1 = op(), o2 = op(), tok = op({ kind: 'token' });
    const moth = setup(flatRules(BAND, { when: { t: 'death', who: 'allies' }, do: [{ t: 'buff', who: 'units', stat: 'atkPct', value: { n: 0.2 }, max: { n: 2 }, dur: 'death' }] }), { units: [o1, o2, tok] });
    o1.alive = false;
    moth.emit('death', { unit: o1 });
    assert.deepEqual(calls(moth.log, 'buff').map((x) => x[0]), [o2.id, tok.id]);

    const d = op();
    const rush = setup(flatRules(BAND, { when: { t: 'deploy', who: 'allies' }, do: [{ t: 'buff', who: 'self', stat: 'respawnPct', value: { n: -0.5 }, stack: 'yes' }] }), { units: [d] });
    rush.emit('deploy', { unit: d });
    rush.emit('deploy', { unit: d });
    assert.deepEqual([d.buffs.length, d.buffs[0].stacks, d.buffs[0].mods], [1, 2, { redeployMul: 0.5 }]);

    const mode = (difficulty) => {
      const battle = setup(flatRules(BAND, { when: { t: 'battleStart' }, if: [{ t: 'difficulty', level: 'FUNNY' }], do: [{ t: 'dp', value: { n: 1 } }] }));
      battle.data.raw = { config: { modes: { m: { difficulty } } } };
      battle.opts = { modeId: 'm' };
      battle.emit('battleStart');
      return calls(battle.log, 'dp').length;
    };
    assert.deepEqual([mode('FUNNY'), mode('HARD')], [1, 0]);
  }));

test('备战解释器：场上每个等阶随机1名干员各自所属的盟约（从低阶到高阶，可选无需激活）', () =>
  bothPrep(({ handler }) => {
    const chess = { a: { bonds: ['yan'], tier: 2 }, b: { bonds: ['kj', 'yan'], tier: 2 }, c: { bonds: ['kj'], tier: 1 } };
    const h = handler({ prep: flatRules(BAND, { when: { t: 'prepEnd' }, do: [{ t: 'layers', which: 'tierPick', value: { n: 2 }, needActive: 'no' }] }) });
    const ctx = fakePrep(prepPlayer({ board: [{ uid: 1, id: 'a', row: 0, col: 0 }, { uid: 2, id: 'b', row: 0, col: 1 }, { uid: 3, id: 'c', row: 1, col: 0 }] }), chess);
    h.onPrepEnd(ctx, {});
    assert.deepEqual(ctx.log, [['layers', 'kj', 2, false], ['layers', 'yan', 2, false]]);
  }));

test('战斗解释器：每秒回复的生命值、部署所需费用交给原版的 hpRegen、costMul', () =>
  both(({ setup }) => {
    const u = op();
    const battle = setup(flatRules(BAND,
      { when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'allies', stat: 'hpRegen', value: { n: 50 } }] },
      { when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'allies', stat: 'costPct', value: { n: -0.5 } }] },
    ), { units: [u] });
    battle.emit('battleStart');
    assert.deepEqual(calls(battle.log, 'buff').map((x) => x[2]), [{ hpRegen: 50 }, { costMul: 0.5 }]);
  }));

test('战斗解释器：官方特质的叠层上限按层数或比例改（只改有上限的），常驻效果不重复加；场上其他有相同盟约的干员', () =>
  both(({ setup }) => {
    const self = op({ bonds: ['yan'] }), mate = op({ bonds: ['yan', 'kj'] }), other = op({ bonds: ['kj'] });
    const rules = flatRules(BAND,
      { when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'allies', stat: 'layerCap', value: { n: 7 } }] },
      { when: { t: 'always' }, do: [{ t: 'buff', who: 'allies', stat: 'layerCapPct', value: { n: 0.5 } }] },
    );
    const battle = setup(rules, { units: [self, mate, other] });
    battle._garInstances = [{ unit: self, cap: 10 }, { unit: mate, cap: Infinity }, { unit: other, cap: 4 }];
    battle.emit('battleStart');
    battle.emit('deploy', { unit: self, initial: false });
    assert.deepEqual(battle._garInstances.map((x) => x.cap), [25, Infinity, 16]);

    const owner = { kind: 'trait', char: 'c1' };
    const t = op({ charId: 'c1', bonds: ['yan'] });
    const near = setup(flatRules(owner, { when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'sameBond', stat: 'layerCap', value: { n: 1 } }] }), { units: [t, mate, other] });
    near._garInstances = [{ unit: t, cap: 1 }, { unit: mate, cap: 1 }, { unit: other, cap: 1 }];
    near.emit('battleStart');
    assert.deepEqual(near._garInstances.map((x) => x.cap), [1, 2, 1]);
  }));

test('战斗解释器：身前一格的干员因特质（或装备）提升盟约层数时，这次提升的层数增加；特质加层数时与官方特质相同（来源为主人）', () =>
  both(({ setup }) => {
    const owner = { kind: 'trait', char: 'c1' };
    const me = op({ charId: 'c1', r: 0, c: 0 }), ahead = op({ r: 0, c: 1 }), far = op({ r: 1, c: 0 });
    const battle = setup(flatRules(owner,
      { when: { t: 'layerGain', who: 'front', from: 'trait' }, do: [{ t: 'layerBonus', value: { n: 1 } }] },
      { when: { t: 'layerGain', who: 'front', from: 'traitItem' }, do: [{ t: 'layerBonus', value: { n: 2 } }] },
    ), { units: [me, ahead, far] });
    const gain = (source, reason) => {
      const d = { playerId: 'p1', bondId: 'yan', n: 1, reason, source };
      battle.emit('layerGain', d);
      return d.n;
    };
    assert.deepEqual([gain(ahead, 'garrison'), gain(ahead, 'item'), gain(ahead, 'plugin'), gain(far, 'garrison')], [4, 3, 1, 1]);

    const seen = [];
    const add = setup(flatRules(owner, { when: { t: 'battleStart' }, do: [{ t: 'layers', which: 'pick', bond: ['yan'], value: { n: 2 } }] }), { units: [me] });
    add.addLayers = (pid, bond, n, reason, o) => seen.push([bond, n, reason, o.source === me]);
    add.emit('battleStart');
    assert.deepEqual(seen, [['yan', 2, 'garrison', true]]);
  }));

test('战斗解释器：被击倒时从整备区召唤最右侧、同时属于这些盟约的干员在倒下的位置上场；本干员和被召唤的干员已激活的盟约加层数，按干员和盟约分别计上限', () =>
  both(({ setup }) => {
    const owner = { kind: 'trait', char: 'c1' };
    const me = op({ charId: 'c1', bonds: ['yan', 'kj'], r: 1, c: 1 });
    const rules = flatRules(owner, { when: { t: 'death', who: 'self' }, do: [{ t: 'benchSummon', bond: ['yan'], withLayers: 'yes', layers: 6, cap: 8 }] });
    const battle = setup(rules, { units: [me] });
    const ps = battle.players[0];
    ps.input = { bench: [
      { kind: 'chess', uid: 'b1', idx: 0, chessId: 'x', bonds: ['yan'] },
      { kind: 'chess', uid: 'b2', idx: 3, chessId: 'y', bonds: ['yan', 'kj'] },
      { kind: 'chess', uid: 'b3', idx: 5, chessId: 'z', bonds: ['kj'] },
    ] };
    battle.getPlayer = (pid) => battle.players.find((p) => p.playerId === pid);
    battle._createAllyFromInput = (p, e) => {
      const u = op({ uid: e.uid, bonds: e.bonds, r: e.row, c: e.col, alive: false });
      u.uid = e.uid;
      battle.allyUnits.push(u);
      return u;
    };
    // 原版的 redeploy 返回是否上场成功
    battle.redeploy = (u) => ((u.alive = true), true);
    const layers = [];
    battle.addLayers = (pid, bond, n, reason) => layers.push([bond, n, reason]);
    me.alive = false;
    // 与原版相同，其他原因离场不召唤
    battle.emit('death', { unit: me, reason: 'retreat' });
    assert.deepEqual([!!me.removed, layers], [false, []]);
    battle.emit('death', { unit: me, reason: 'killed' });
    const summoned = battle.allyUnits.find((u) => u.uid === 'b2');
    assert.deepEqual([summoned.alive, summoned.tileR, summoned.tileC, me.removed], [true, 1, 1, true]);
    // 【炎】已激活、【谢拉格】未激活：本干员和被召唤的干员各加一次
    assert.deepEqual(layers, [['yan', 6, 'garrison'], ['yan', 6, 'garrison']]);
    // 本干员再次被击倒：上限 8，只再加 2；整备区没有可召唤的【炎】干员
    me.removed = false;
    battle.emit('death', { unit: me });
    assert.deepEqual(layers.slice(2), [['yan', 2, 'garrison']]);
  }));

test('备战解释器：自身及身前一格干员已激活的盟约叠加等同于各自售出价格（几倍）的层数；这一格没有干员时只加本干员的', () =>
  bothPrep(({ handler }) => {
    const chess = { a: { charId: 'c1', bonds: ['yan', 'kj'] }, b: { charId: 'c2', bonds: ['zz'] } };
    const h = handler({ prep: flatRules({ kind: 'trait', char: 'c1' }, { when: { t: 'prepEnd' }, do: [{ t: 'sellLayers', dir: 'front', multi: 2 }] }) });
    const bonds = { yan: { active: true, layers: 10 }, zz: { active: true, layers: 20 }, kj: { active: false } };
    const ctx = fakePrep(prepPlayer({ bonds, sell: { 1: 2, 2: 3 }, board: [{ uid: 1, id: 'a', row: 0, col: 0 }, { uid: 2, id: 'b', row: 0, col: 1 }] }), chess);
    h.onPrepEnd(ctx, {});
    assert.deepEqual(ctx.log, [['layers', 'yan', 4, true], ['layers', 'zz', 6, true]]);
    const alone = fakePrep(prepPlayer({ bonds, sell: { 1: 2 }, board: [{ uid: 1, id: 'a', row: 0, col: 0 }] }), chess);
    h.onPrepEnd(alone, {});
    assert.deepEqual(alone.log, [['layers', 'yan', 4, true]]);
  }));

test('战斗解释器：攻击范围内及整备区中的干员再部署时间-N秒（倒下的立即缩短，在场上的和整备区中的在下次被击倒时缩短）', () =>
  both(({ setup }) => {
    const key = (r, c) => r * 21 + c;
    const owner = { kind: 'trait', char: 'c1' };
    const me = op({ charId: 'c1', r: 1, c: 1, range: [key(1, 2), key(1, 3), key(1, 4)] });
    const mate = op({ r: 1, c: 2 });
    const down = op({ r: 1, c: 3, alive: false, respawnAt: 20 });
    const far = op({ r: 3, c: 3, alive: false, respawnAt: 20 });
    const benched = op({ r: 2, c: 0, alive: false, respawnAt: 30 });
    benched.uid = 'b2';
    const foe = enemy({ x: 4, y: 1 });
    const rules = flatRules(owner, { when: { t: 'death', who: 'enemiesInRange' }, do: [{ t: 'respawnCut', scope: 'rangeBench', value: { n: 3 } }] });
    const battle = setup(rules, { units: [me, mate, down, far, benched], enemies: [foe] });
    battle.players[0].input = { bench: [{ kind: 'chess', uid: 'b1' }, { kind: 'chess', uid: 'b2' }] };
    battle.getPlayer = (pid) => battle.players.find((p) => p.playerId === pid);
    battle.time = 5;
    foe.alive = false;
    battle.emit('death', { unit: foe, reason: 'killed' });
    assert.deepEqual([down.respawnAt, far.respawnAt, benched.respawnAt, me.mem?.respawnCut], [17, 20, 27, undefined]);
    assert.deepEqual([mate.mem.respawnCut.length, battle._benchCuts.b1.length], [1, 1]);
    // 在场上的干员下次被击倒时缩短，只缩短一次
    mate.alive = false;
    mate.respawnAt = 25;
    battle.emit('death', { unit: mate, reason: 'killed' });
    assert.deepEqual([mate.respawnAt, mate.mem.respawnCut], [22, []]);
  }));

test('战斗解释器：自身和周围4格的干员造成伤害时使目标移动速度随盟约层数降低，再次触发时替换（不叠加）', () =>
  both(({ setup }) => {
    const owner = { kind: 'trait', char: 'c1' };
    const me = op({ charId: 'c1', r: 1, c: 1 }), side = op({ r: 2, c: 1 }), far = op({ r: 3, c: 3 });
    const foe = enemy();
    foe.findBuff = (key) => foe.buffs.find((b) => b.key === key) ?? null;
    const rules = flatRules(owner, { when: { t: 'hitDealt', who: 'selfAround4' }, do: [{ t: 'buff', who: 'target', stat: 'moveSpeedPct', value: { n: 0, layer: { add: -0.01, every: 5, bond: 'yan' } }, dur: 'sec', sec: { n: 3 }, stack: 'no' }] });
    const battle = setup(rules, { units: [me, side, far], enemies: [foe] });
    battle.emit('damaged', { source: me, target: foe, amount: 10 });
    battle.emit('damaged', { source: side, target: foe, amount: 10 });
    battle.emit('damaged', { source: far, target: foe, amount: 10 });
    // 【炎】10 层：每 5 层 -1%，即 -2%；两次都替换为一个增益，重新计时
    assert.deepEqual(calls(battle.log, 'buff').map((x) => [x[0], x[2], x[3]]), [[foe.id, { moveMul: 0.98 }, 3], [foe.id, { moveMul: 0.98 }, 3]]);
    assert.equal(foe.buffs.length, 1);
  }));

test('战斗解释器：场上所有敌人某种元素损伤爆发后的冷却按层数加快恢复（只装一次）', () =>
  both(({ setup }) => {
    const foe = enemy();
    foe.buffs.push({ key: 'erosionBurst', timeLeft: 10 }, { key: 'burnBurst', timeLeft: 10 });
    foe.findBuff = (key) => foe.buffs.find((b) => b.key === key) ?? null;
    const rules = flatRules(BAND, { when: { t: 'battleStart' }, do: [{ t: 'burstRecover', element: 'erosion', value: { n: 0, layer: { add: 0.1, every: 5, bond: 'yan' } } }] });
    const battle = setup(rules, { enemies: [foe] });
    battle.emit('battleStart');
    battle.emit('battleStart');
    // 【炎】10 层：每 5 层 +10%，即每秒多恢复 0.2 秒
    battle.emit('tick', { dt: 1 });
    assert.deepEqual(foe.buffs.map((b) => b.timeLeft), [9.8, 10]);
  }));

test('战斗解释器：回复最大生命值可以分几次（立即一次，之后每秒一次，离场后不再回复）', () =>
  both(({ setup }) => {
    const owner = { kind: 'trait', char: 'c1' };
    const me = op({ charId: 'c1', maxHp: 1000, range: [0 * 21 + 5] });
    const foe = enemy({ x: 5, y: 0 });
    const rules = flatRules(owner, { when: { t: 'enemyStatus', status: 'freeze', who: 'enemiesInRange' }, do: [{ t: 'heal', who: 'self', value: { n: 0.015 }, times: 3 }] });
    const battle = setup(rules, { units: [me], enemies: [foe] });
    battle.emit('statusApplied', { target: foe, status: 'freeze', entered: true });
    battle.tick(1);
    me.alive = false;
    battle.tick(1);
    assert.deepEqual(calls(battle.log, 'heal'), [[me.id, 15], [me.id, 15]]);
  }));

test('备战解释器：售出时变为某干员（从补给池中取，池中没有时不获得）', () =>
  bothPrep(({ handler }) => {
    const chess = { a: { charId: 'c1', bonds: ['yan'] } };
    const h = handler({ prep: flatRules({ kind: 'trait', char: 'c1' }, { when: { t: 'sold', who: 'self' }, do: [{ t: 'chess', source: 'pick', chess: 'c9', fromPool: 'yes', count: { n: 2 } }] }) });
    const piece = { uid: 1, id: 'a' };
    const ctx = fakePrep(prepPlayer({ board: [] }), chess);
    h.onSold(ctx, { piece, gain: 3 });
    assert.equal(ctx.log.length, 2);
    assert.deepEqual(ctx.log.map((x) => x[2]), ['pool', 'pool']);
  }));

test('战斗解释器：非精锐干员、受到的物理和法术伤害（不含真实伤害）、造成的伤害', () =>
  both(({ setup }) => {
    const plain = op({ bonds: ['yan'] }), gold = op({ bonds: ['yan'], golden: true }), other = op({ bonds: ['kj'] });
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'always' }, do: [{ t: 'buff', who: 'allies', stat: 'physArtsTakenPct', value: { n: -0.2 } }] },
      { when: { t: 'always' }, do: [{ t: 'buff', who: 'nonElite', whoBond: ['this'], stat: 'dmgPct', value: { n: 0.2 } }] },
      { when: { t: 'always' }, do: [{ t: 'buff', who: 'elite', whoBond: ['this'], stat: 'dmgPct', value: { n: 0.4 } }] },
    );
    const battle = setup(rules, { units: [plain, gold, other] });
    battle.emit('battleStart');
    const got = calls(battle.log, 'buff').map((x) => [x[0], x[2]]);
    assert.deepEqual(got.filter(([, m]) => m.physTakenMul).length, 3);
    assert.deepEqual(got.find(([id, m]) => id === other.id && m.physTakenMul)[1], { physTakenMul: 0.8, artsTakenMul: 0.8 });
    assert.deepEqual(got.filter(([, m]) => m.dmgDealtMul), [[plain.id, { dmgDealtMul: 1.2 }], [gold.id, { dmgDealtMul: 1.4 }]]);
  }));

test('战斗解释器：攻击时对这次攻击的所有目标生效（同时攻击几个敌人）', () =>
  both(({ setup }) => {
    const sniper = op({ bonds: ['yan'], position: 'RANGED' });
    const a = enemy(), b = enemy(), dead = enemy();
    dead.alive = false;
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 }, { when: { t: 'attack', who: 'ranged' }, do: [{ t: 'status', who: 'targets', status: 'silence', sec: { n: 2 } }] });
    const battle = setup(rules, { units: [sniper], enemies: [a, b, dead] });
    battle.emit('attack', { attacker: sniper, targets: [a, b, dead] });
    assert.deepEqual(calls(battle.log, 'status').map((x) => [x[0], x[1], x[2]]), [[a.id, 'silence', 2], [b.id, 'silence', 2]]);
  }));

test('战斗解释器：每名对象按自己携带的装备（和进阶装备）提升属性', () =>
  both(({ setup }) => {
    const none = op({ bonds: ['yan'] }), one = op({ bonds: ['yan'], items: ['i1_a'] }), two = op({ bonds: ['yan'], items: ['i1_a', 'i2_b'] });
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'always' }, do: [
        { t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0, per: { what: 'items', add: 0.5 } } },
        { t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0, per: { what: 'advItems', add: 0.3 } } },
      ] },
    );
    const battle = setup(rules, { units: [none, one, two] });
    battle.emit('battleStart');
    const got = calls(battle.log, 'buff').map((x) => [x[0], x[2].atkPct]).filter(([, v]) => v);
    assert.deepEqual(got.sort(), [[one.id, 0.5], [two.id, 0.3], [two.id, 1]].sort(), '一件普通装备 +50%；一件普通、一件进阶 +50%+80%，不带装备的不提升');
  }));

test('战斗解释器：伤害分摊（其他干员受到的伤害按比例由几名干员平均承担）和反伤（每名干员分别冷却）', () =>
  both(({ setup }) => {
    const m1 = op({ bonds: ['yan'] }), m2 = op({ bonds: ['yan'] }), other = op({ bonds: ['kj'] });
    const foe = enemy();
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'battleStart' }, do: [{ t: 'shareDamage', who: 'members', p: { n: 0.4 } }] },
      { when: { t: 'battleStart' }, do: [{ t: 'thorns', who: 'members', value: { n: 850 }, dmg: 'arts', cd: { n: 0.2 }, fragile: { n: 0.4 }, fragileSec: { n: 5 } }] },
    );
    const battle = setup(rules, { units: [m1, m2, other], enemies: [foe] });
    const hits = [];
    battle.makeDamage = (d) => ({ ...d });
    battle.dealDamage = (...args) => (args.length === 1 ? battle.log.push(['damage', args[0].target.id, args[0].type, args[0].amount, args[0].tags]) : hits.push([args[0].id, args[1].id, args[2].amount, args[2].type, args[2].sourceless]));
    battle.emit('battleStart');
    battle.emit('battleStart');

    // 分摊：其他干员受到 100 点，40 点平均分给两名本盟约干员；本盟约干员自己受伤不分摊；分摊来的伤害不再分摊
    const c = { target: other, dmg: { tags: [] }, amount: 100 };
    battle.emit('hpDamage', c);
    assert.equal(c.amount, 60);
    assert.equal(c.transfers.entries.length, 1, '同一条效果只装一次');
    c.transfers.entries[0].apply(c.transfers.entries[0].amount, ['t']);
    assert.deepEqual(calls(battle.log, 'damage').map((x) => [x[0], x[1], x[2]]), [[m1.id, 'true', 20], [m2.id, 'true', 20]]);
    const own = { target: m1, dmg: { tags: [] }, amount: 100 };
    battle.emit('hpDamage', own);
    assert.equal(own.amount, 100);

    // 反伤：每名干员每 0.2 秒至多一次；元素损伤、生命流失、分摊来的伤害不触发；其他干员受伤不触发
    const hit = (target, o = {}) => battle.emit('damaged', { target, source: foe, amount: 10, type: 'phys', dmg: { tags: [] }, ...o });
    hit(m1);
    hit(m1);
    hit(m2);
    hit(other);
    hit(m2, { type: 'element' });
    battle.time = 0.3;
    hit(m1, { dmg: { tags: ['hpLoss'] } });
    hit(m1, { dmg: { tags: ['sp-editor:share:r1'] } });
    hit(m1);
    assert.deepEqual(hits, [[m1.id, foe.id, 850, 'arts', true], [m2.id, foe.id, 850, 'arts', true], [m1.id, foe.id, 850, 'arts', true]]);
    assert.deepEqual(calls(battle.log, 'status').map((x) => [x[0], x[1], x[2], x[3]]), [[foe.id, 'fragile', 5, 0.4], [foe.id, 'fragile', 5, 0.4], [foe.id, 'fragile', 5, 0.4]]);
  }));

test('战斗解释器：每次造成伤害时额外造成随机元素损伤（附加伤害不触发），所有元素的爆发冷却每0.5秒缩短', () =>
  both(({ setup }) => {
    const m = op({ bonds: ['yan'], atk: 200 }), other = op({ bonds: ['kj'] });
    const foe = enemy();
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'battleStart' }, do: [{ t: 'elementRider', who: 'members', value: { n: 0.06 }, element: 'random' }] },
      { when: { t: 'always' }, do: [{ t: 'burstRecover', element: 'all', value: { n: 0.4 } }] },
    );
    const battle = setup(rules, { units: [m, other], enemies: [foe], rng: () => 0.45 });
    battle.emit('battleStart');
    battle.emit('battleStart');
    const dmg = (source, o = {}) => battle.emit('damaged', { source, target: foe, amount: 10, type: 'phys', dmg: { tags: [], ...o } });
    dmg(m);
    dmg(other);
    dmg(m, { type: 'element' });
    dmg(m, { attackType: 'ADDITION' });
    dmg(m, { tags: ['dot'] });
    dmg(m, { tags: ['hpLoss'] });
    assert.deepEqual(calls(battle.log, 'element').map((x) => [x[0], x[1], x[2]]), [[foe.id, 'burn', 12]], 'rng 0.45 → 第3种（灼燃），200×6%');
    foe.buffs = [{ key: 'burnBurst', flags: { burstLock: true }, timeLeft: 10 }, { key: 'x', timeLeft: 10 }];
    battle.tick(1);
    assert.deepEqual(foe.buffs.map((b) => Math.round(b.timeLeft * 100) / 100), [9.6, 10], '1秒内两次，每次 0.5×40%');
  }));

test('战斗解释器：攻击范围内的我方单位每秒回复生命值和元素损伤、获得庇护（几名覆盖时取最高，离开范围后失去）', () =>
  both(({ setup }) => {
    const doc = op({ bonds: ['yan'], atk: 100, r: 0, c: 0, range: [0 * 21 + 1] });
    const near = op({ bonds: ['kj'], r: 0, c: 1 }), far = op({ bonds: ['kj'], r: 2, c: 5 });
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'always' }, do: [{ t: 'rangeRegen', who: 'members', value: { n: 0.16 }, ep: { n: 0.08 } }] },
      { when: { t: 'always' }, do: [{ t: 'rangeShelter', who: 'members', value: { n: 0.15 } }] },
    );
    const battle = setup(rules, { units: [doc, near, far] });
    const ep = [];
    battle.healElement = (o) => ep.push([o.target.id, o.amount]);
    battle.emit('battleStart');
    battle.emit('deploy', { unit: far });
    battle.tick(1);
    const regen = calls(battle.log, 'buff').filter((x) => x[2] && x[2].hpRegen);
    assert.deepEqual([...new Set(regen.map((x) => x[0]))], [near.id], '只给攻击范围内的');
    assert.equal(regen.length, 4, '每0.25秒一次');
    assert.equal(regen[0][2].hpRegen, 16);
    assert.deepEqual(ep, [[near.id, 8]]);
    assert.deepEqual(calls(battle.log, 'buff').filter((x) => x[2] && x[2].dmgTakenMul).map((x) => [x[0], x[2].dmgTakenMul]), [[near.id, 0.85]]);
    doc.rangeKeySet = new Set();
    battle.tick(1);
    assert.ok(calls(battle.log, 'unbuff').some((x) => x[0] === near.id && /shelter/.test(x[1])), '离开范围后失去庇护');
  }));

test('战斗解释器：造成伤害时随机附加异常状态（成功后0.2秒内不再触发），有两种以上异常状态的敌人每秒对周围造成真实伤害', () =>
  both(({ setup }) => {
    const m = op({ bonds: ['yan'] });
    const a = enemy({ x: 5, y: 0 }), b = enemy({ x: 5.5, y: 0.5 }), c = enemy({ x: 9, y: 0 });
    const rolls = [0.1, 0.5, 0.1, 0.9];
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'battleStart' }, do: [{ t: 'randomStatus', who: 'members', p: { n: 0.3 }, sec: { n: 2 } }] },
      { when: { t: 'battleStart' }, do: [{ t: 'abnormalBurst', who: 'members', n: 2, value: { n: 800 } }] },
    );
    const battle = setup(rules, { units: [m], enemies: [a, b, c], rng: () => rolls.shift() ?? 0.99 });
    battle.emit('battleStart');
    const hit = (o = {}) => battle.emit('damaged', { source: m, target: a, amount: 10, type: 'phys', dmg: { tags: [], ...o } });
    hit();
    hit();
    hit({ type: 'element' });
    battle.time = 0.3;
    hit();
    assert.deepEqual(calls(battle.log, 'status').map((x) => [x[0], x[1], x[2]]), [[a.id, 'cold', 2], [a.id, 'groundbind', 2]], '0.5→第4种（寒冷），0.2秒后 0.9→第6种（束缚）');
    a.s.flags = { stun: true, cold: true };
    battle.tick(1);
    assert.deepEqual(calls(battle.log, 'damage').map((x) => [x[0], x[1], x[2]]), [[a.id, 'true', 800], [b.id, 'true', 800]], '半径 1.1 格内的敌人');
  }));

test('战斗解释器：造成法术伤害时使目标受到的法术伤害提升（同一目标取最高）；敌人受伤后法术抗性降低到下限，攻击范围内的敌人隐匿失效', () =>
  both(({ setup }) => {
    const m = op({ bonds: ['yan'], range: [5] });
    const other = op({});
    const token = op({ bonds: ['yan'], kind: 'summon' });
    const a = enemy({ x: 5, y: 0 }), b = enemy({ x: 9, y: 0 });
    a.base = { res: 5 };
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'always' }, do: [{ t: 'artsVuln', who: 'members', value: { n: 0.2, layer: { add: 0.01, every: 1, bond: 'this' } }, sec: { n: 3 } }] },
      { when: { t: 'battleStart' }, do: [{ t: 'resShred', step: 3, floor: { n: -3, layer: { add: -0.5, every: 1, bond: 'this' } } }] },
      { when: { t: 'always' }, do: [{ t: 'revealStealth', who: 'members' }] },
    );
    const battle = setup(rules, { units: [m, other, token], enemies: [a, b] });
    const strong = [];
    battle.applyStrongest = (t, key, o) => strong.push([t.id, o.duration, o.value, o.mods(o.value), o.source.id]);
    battle.emit('battleStart');
    const hit = (source, type, o = {}) => battle.emit('damaged', { source, target: a, amount: 10, type, dmg: { type, tags: [], ...o } });
    hit(m, 'phys');
    hit(m, 'arts');
    hit(other, 'arts');
    hit(token, 'arts');
    hit(m, 'element');
    hit(m, 'true', { tags: ['hpLoss'] });
    hit(m, 'phys');
    assert.equal(strong.length, 1, '只算本盟约干员本人造成的法术伤害');
    assert.ok(near(strong[0][2], 1.3) && near(strong[0][3].artsTakenMul, 1.3) && strong[0][1] === 3 && strong[0][4] === m.id, '1 + 20% + 10层×1%');
    const shred = calls(battle.log, 'buff').filter((x) => /resShred/.test(x[1])).map((x) => x[2]);
    assert.deepEqual(shred.map((x) => x.resFlat), [-3, -6, -8], '每次 -3（任何来源），下限 -3 - 10层×0.5 = -8，到下限后不再变');
    assert.ok(!shred[0].artsTakenMul && near(shred[2].artsTakenMul, 1.03), '法术抗性 5 - 3 = 2 时不变；5 - 8 = -3：受到的法术伤害 ×1.03');
    a.s.flags.stealth = true;
    b.s.flags.stealth = true;
    battle.tick(0.2);
    assert.deepEqual(calls(battle.log, 'buff').filter((x) => /reveal/.test(x[1])).map((x) => x[0]), [a.id], '只有攻击范围内的隐匿敌人');
    assert.equal(a.buffs.find((x) => /reveal/.test(x.key)).flags.reveal, true);
    a.x = 9;
    battle.tick(0.2);
    assert.deepEqual(calls(battle.log, 'unbuff').map((x) => x[0]), [a.id], '离开范围后恢复隐匿');
  }));

test('战斗解释器：阻挡敌人时每隔几秒对周围敌人造成真实伤害和晕眩，未阻挡时普通伤害附带无来源的真实伤害', () =>
  both(({ setup }) => {
    const blocker = op({ bonds: ['yan'], atk: 200, blocking: ['x'] });
    const free = op({ bonds: ['yan'], atk: 100 });
    const a = enemy({ x: 5, y: 0 }), b = enemy({ x: 6, y: 0 });
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'always' }, do: [{ t: 'blockPulse', who: 'members', every: 2, value: { n: 1.2 }, stun: { n: 0.1 }, radius: 0.8 }] },
      { when: { t: 'always' }, do: [{ t: 'unblockedRider', who: 'members', value: { n: 0.3, layer: { add: 0.01, every: 1, bond: 'this' } } }] },
    );
    const battle = setup(rules, { units: [blocker, free], enemies: [a, b] });
    const dealt = [];
    battle.dealDamage = (o) => dealt.push(o);
    battle.foesInRadius = (x, y, r) => [a, b].filter((e) => Math.hypot(e.x - x, e.y - y) <= r);
    blocker.x = 5;
    blocker.y = 0.5;
    battle.emit('battleStart');
    battle.tick(1);
    assert.equal(dealt.length, 0, '每 2 秒一次');
    battle.tick(1);
    assert.deepEqual(dealt.map((o) => [o.source.id, o.target.id, o.type, o.amount, o.attackType, o.isSplash]), [[blocker.id, a.id, 'true', 240, 'NORMAL', true]], '半径 0.8 内、攻击力 200 × 120%');
    assert.deepEqual(calls(battle.log, 'status').map((x) => [x[0], x[1], x[2]]), [[a.id, 'stun', 0.1]]);
    dealt.length = 0;
    const hit = (source, o = {}) => battle.emit('damaged', { source, target: a, amount: 10, type: o.type ?? 'phys', dmg: { type: 'phys', tags: [], ...o } });
    hit(free);
    hit(blocker);
    hit(free, { isSplash: true });
    hit(free, { attackType: 'ADDITION' });
    hit(free, { type: 'element' });
    hit(free, { tags: ['sp-editor:kaz'] });
    assert.deepEqual(dealt.map((o) => [o.source, o.credit.id, o.target.id, o.type, o.amount, o.attackType]), [[null, free.id, a.id, 'true', 40, 'ADDITION']], '只有未阻挡时的普通伤害：攻击力 100 × (30% + 10层×1%)');
  }));

test('战斗解释器：部署后隐匿，隐匿中和脱离隐匿几秒内造成伤害时按伪随机概率追加真实伤害并恐惧', () =>
  both(({ setup }) => {
    const m = op({ bonds: ['yan'] });
    const other = op({});
    const a = enemy({ x: 5, y: 0 });
    const rolls = [0.35, 0.35, 0.35, 0.35];
    const rules = flatRules({ kind: 'bond', bond: 'yan', tier: 1 },
      { when: { t: 'battleStart' }, do: [{ t: 'stealthAmbush', who: 'members', sec: { n: 32, layer: { add: 0.4, every: 1, bond: 'this' } }, end: { n: 10 }, p: { n: 0.5 }, value: { n: 5000, layer: { add: 50, every: 1, bond: 'this' } }, fear: { n: 3 } }] },
    );
    const battle = setup(rules, { units: [m, other], enemies: [a], rng: () => rolls.shift() ?? 0.99 });
    battle.emit('battleStart');
    const hidden = calls(battle.log, 'buff').filter((x) => /ambush/.test(x[1]));
    assert.deepEqual(hidden.map((x) => [x[0], x[3]]), [[m.id, 36]], '开场在场的本盟约干员隐匿 32 + 10层×0.4 秒');
    assert.equal(m.buffs.find((x) => /ambush/.test(x.key)).flags.stealth, true);
    battle.emit('deploy', { unit: other });
    assert.equal(calls(battle.log, 'buff').filter((x) => /ambush/.test(x[1])).length, 1, '其他干员部署不隐匿');
    const hit = (o = {}, source = m) => battle.emit('damaged', { source, target: a, amount: 10, type: 'phys', dmg: { type: 'phys', tags: [], ...o } });
    hit();
    hit({ isSplash: true });
    hit({ tags: ['addition'] });
    hit({ tags: ['sp-editor:kaz'] });
    hit({}, other);
    assert.equal(calls(battle.log, 'damage').length, 0, '第 1 次尝试：0.35 ≥ c（50% 的伪随机常数约 0.302）');
    hit();
    assert.deepEqual(calls(battle.log, 'damage').map((x) => [x[0], x[1], x[2]]), [[a.id, 'true', 5500]], '第 2 次尝试：0.35 < 2c');
    assert.deepEqual(calls(battle.log, 'status').map((x) => [x[0], x[1], x[2]]), [[a.id, 'fear', 3]]);
    // 隐匿结束：之后 10 秒内仍算
    battle.time = 20;
    m.buffs.find((x) => /ambush/.test(x.key)).onExpire();
    battle.time = 31;
    hit();
    hit();
    assert.equal(rolls.length, 2, '脱离隐匿 10 秒后不再尝试');
    battle.time = 29;
    hit();
    assert.equal(rolls.length, 1, '10 秒内仍尝试（触发后计数从 1 开始）');
  }));
