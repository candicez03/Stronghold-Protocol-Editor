// 官方盟约的新效果（添加效果、去掉高档位、重写说明）和召唤物的技能：拉特兰 6 人档换成“信仰和面机”的测试用例。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  setAddon, normalizeAddon, droppableTiers, officialTierLines, addonTexts, checkAddon, buildBonds, spawnedSummons, summonUsers, editedRecord, DROP_COUNT,
} from '../src/core/bonds.js';
import { addSummon, normalizeSummon, normalizeSummonSkill, summonKit, summonDesc, buildSummons, checkSummon, summonRecordId } from '../src/core/summons.js';
import { simScript } from '../src/core/script.js';
import { newProject, setText } from '../src/core/project.js';
import { openInstall } from '../src/server/install.js';
import { buildPlugin } from '../src/server/exporter.js';
import { createEditor } from '../src/server/app.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));

/** 与原版第二期数据相同的拉特兰（两档，6 人档由 power_bond_char_cnt 判断）。 */
const BB = { base_ammo_percent: 0.05, ammo_percent_per_stack: 0.015, power_bond_char_cnt: 6, atk_per_consume: 0.04, max_atk_for_consume: 2 };
const LATERANO = {
  bondId: 'lateranoShip',
  name: '拉特兰',
  isCore: true,
  thresholds: [3, 6],
  countMode: 'BOARD',
  desc: '【拉特兰】干员开启技能获得的弹药量提升（受层数影响）\n<在场6名不同【拉特兰】干员>【拉特兰】干员每消耗1发弹药，所有【拉特兰】干员攻击力提升（有上限）',
  descRaw:
    '【拉特兰】干员开启技能获得的<@ba.vup>弹药量</>提升<@autochess.gray>（受层数影响）</>\n<在场<@autochess.dgreen>6</>名不同【拉特兰】干员>【拉特兰】干员每消耗1发弹药，所有【拉特兰】干员<@ba.vup>攻击力</>提升（有上限）',
  effectDesc: '【拉特兰】干员开启技能时获得的弹药量+{0:0%}（受层数影响）\n<在场6名不同【拉特兰】干员>任意【拉特兰】干员每消耗1发弹药，全体【拉特兰】干员攻击力+4%，至多+200%',
  effectDescRaw:
    '【拉特兰】干员开启技能时获得的弹药量<@ba.vup>+{0:0%}</><@ba.acrem>（受层数影响）</>\n<在场<@ba.vup>6</>名不同【拉特兰】干员>任意【拉特兰】干员每消耗1发弹药，全体【拉特兰】干员攻击力+4%，至多<@ba.vup>+200%</>',
  effectDescParams: [{ index: 0, format: '0%', base: 'base_ammo_percent', perStack: 'ammo_percent_per_stack' }],
  bb: { ...BB },
  buffs: [{ key: 'env_gbuff_new', bb: { ...BB } }],
};

/** 朋友提供的测试用例：信仰和面机 + 拉特兰 6 人档的三条新效果。 */
const MIXER = {
  name: '信仰和面机',
  style: 'line',
  stats: { atk: 500, bat: 0.5 },
  atkScale: 2,
  skill: { name: '打发', kind: 'ammo', spCost: 50, spPerSec: 1, ammo: 5, perAttack: 5, atkPct: 1.5, bat: 0.8, attack: 'pierce', scale: 5, trigger: 'members' },
};
const SIX = (key) => [
  { tier: 2, kind: 'summon', summon: key, count: 2, place: 'left', atkPerLayer: 0.02, aspdPerLayer: 1 },
  { tier: 2, kind: 'ammoSummon', summon: key, ammo: 5, sp: 1 },
  { tier: 2, kind: 'ammoAtk', value: 0.03, cap: 0 },
];

function tables() {
  return {
    chess: {
      a1: { chessId: 'a1', charId: 'char_a', isDiy: false, bonds: ['lateranoShip'] },
      a2: { chessId: 'a2', charId: 'char_a', isDiy: false, isGolden: true, bonds: ['lateranoShip'] },
    },
    backups: {},
    items: {},
    bonds: { lateranoShip: LATERANO },
  };
}

function laterano() {
  const p = newProject({ id: 'p', name: 't', pluginId: 'my-plugin', gameVersion: 'v' });
  const s = addSummon(p, MIXER);
  return { project: setAddon(s.project, 'lateranoShip', { dropTiers: [2], effects: SIX(s.summon.key) }), key: s.summon.key };
}

test('droppableTiers：按 *_bond_char_cnt 判断的高档位可以整档去掉（带 buffs 里的同名字段）', () => {
  assert.deepEqual(droppableTiers(LATERANO), [{ tier: 2, need: 6, paths: [['bb', 'power_bond_char_cnt'], ['buffs', 0, 'bb', 'power_bond_char_cnt']] }]);
  assert.deepEqual(droppableTiers({ thresholds: [3, 6], bb: { need_cnt: 6 } }), []);
});

test('officialTierLines：<在场N名…> 开头的行属于那一档，其余属于第一档（带富文本标记也认得）', () => {
  assert.deepEqual(officialTierLines(LATERANO.descRaw, [3, 6]).map((l) => l.tier), [1, 2]);
  assert.deepEqual(officialTierLines('只有一行', [3, 6]).map((l) => l.tier), [1]);
});

test('addonTexts：留下的官方档位照抄原文（含层数参数），去掉的档位换成新效果', () => {
  const { project, key } = laterano();
  const a = project.bondAddons[0];
  const out = addonTexts(LATERANO, a, (id) => id, (k) => (k === key ? '信仰和面机' : k));
  for (const f of ['desc', 'descRaw', 'effectDesc', 'effectDescRaw']) {
    const lines = out[f].split('\n');
    assert.equal(lines.length, 2, f);
    assert.equal(lines[0], LATERANO[f].split('\n')[0], `${f}：3 人档照抄`);
    assert.match(lines[1], /^<在场6名不同【拉特兰】干员>战斗开始时，场上出现2个“信仰和面机”（地图最左侧），【拉特兰】每有1层使其攻击力\+2%、攻击速度\+1；/);
    assert.match(lines[1], /为“信仰和面机”填充5发弹药并回复1点技力/);
    assert.match(lines[1], /其他【拉特兰】干员攻击力\+3%，持续至该干员技能结束$/);
    assert.doesNotMatch(lines[1], /至多/);
  }
  assert.match(out.effectDesc, /\{0:0%\}/);
  // 保留 6 人档：官方原文在前，新效果另起一行
  const kept = addonTexts(LATERANO, { ...a, dropTiers: [] });
  assert.equal(kept.desc.split('\n').length, 3);
  // 自行编写的说明：四处都使用它
  const own = addonTexts(LATERANO, { ...a, autoDesc: false, desc: '自己写的' });
  assert.deepEqual(own, { desc: '自己写的', descRaw: '自己写的', effectDesc: '自己写的', effectDescRaw: '自己写的' });
});

test('setAddon：全部恢复成官方时删掉这一条；normalizeAddon 丢掉不认识的效果和档位', () => {
  const { project } = laterano();
  assert.equal(project.bondAddons.length, 1);
  const back = setAddon(project, 'lateranoShip', { effects: [], dropTiers: [] });
  assert.deepEqual(back.bondAddons, []);
  const n = normalizeAddon({ bond: 'x', effects: [{ kind: 'nope' }, { kind: 'ammoAtk' }], dropTiers: [2, 2, 'a', 0] });
  assert.deepEqual(n.dropTiers, [2]);
  assert.deepEqual(n.effects.map((e) => [e.kind, e.value, e.cap]), [['ammoAtk', 0.03, 0]]);
});

test('checkAddon：去不掉的档位、没有出场的召唤物、没有技能的召唤物、超范围的数值', () => {
  const { project, key } = laterano();
  const ctx = { bonds: { lateranoShip: LATERANO }, items: {}, summons: project.summons, spawned: spawnedSummons(project) };
  const ok = checkAddon(project.bondAddons[0], ctx);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.warnings, []);
  const bad = normalizeAddon({
    bond: 'lateranoShip',
    dropTiers: [1],
    effects: [
      { tier: 2, kind: 'ammoSummon', summon: key, ammo: 0, sp: 0 },
      { tier: 2, kind: 'ammoAtk', value: 2, cap: 0 },
      { tier: 3, kind: 'ammoAtk', value: 0.1, cap: 0.05 },
    ],
  });
  const check = checkAddon(bad, { ...ctx, spawned: new Set() });
  const text = check.problems.map((p) => p.message).join('\n');
  assert.match(text, /第 1 档效果无法去掉/);
  assert.match(text, /弹药和技力都是 0/);
  assert.match(text, /0 到 100%/);
  assert.match(text, /不存在的第 3 档/);
  assert.match(text, /上限小于每发的提升/);
  assert.ok(check.warnings.some((w) => /没有盟约效果让“信仰和面机”出场/.test(w.message)));
  // 召唤物没有技能：填充不适用
  const plain = { ...project, summons: [normalizeSummon({ ...project.summons[0], skill: null })] };
  const w = checkAddon(plain.bondAddons[0], { ...ctx, summons: plain.summons });
  assert.ok(w.warnings.some((x) => /没有技能/.test(x.message)));
  assert.match(checkAddon(normalizeAddon({ bond: 'nope' }), ctx).problems[0].message, /没有盟约“nope”/);
});

test('buildBonds：去掉 6 人档（人数改成 64）、重写说明、脚本规则（左边中间、随层数成长、填充弹药、攻击力叠加）', () => {
  const { project } = laterano();
  const token = summonRecordId('my-plugin', project.summons[0].key);
  const out = buildBonds(project, tables());
  assert.deepEqual(out.problems, []);
  const sets = out.ops.filter((o) => o.id === 'lateranoShip');
  assert.deepEqual(
    sets.filter((o) => o.path.at(-1) === 'power_bond_char_cnt').map((o) => [o.path, o.value]),
    [[['bb', 'power_bond_char_cnt'], DROP_COUNT], [['buffs', 0, 'bb', 'power_bond_char_cnt'], DROP_COUNT]],
  );
  assert.deepEqual(sets.filter((o) => o.path.length === 1).map((o) => o.path[0]).sort(), ['desc', 'descRaw', 'effectDesc', 'effectDescRaw']);
  assert.deepEqual(out.script.summons, [{ bond: 'lateranoShip', tier: 2, core: true, token, count: 2, ranged: true, place: 'left', grow: { atk: 0.02, aspd: 1 } }]);
  assert.deepEqual(out.script.ammo, [
    { bond: 'lateranoShip', tier: 2, core: true, refill: { token, ammo: 5, sp: 1 } },
    { bond: 'lateranoShip', tier: 2, core: true, atk: { value: 0.03, maxStacks: 0 } },
  ]);
  // 上限：至多 +60% → 20 层
  const capped = setAddon(project, 'lateranoShip', { effects: [{ tier: 2, kind: 'ammoAtk', value: 0.03, cap: 0.6 }] });
  assert.equal(buildBonds(capped, tables()).script.ammo[0].atk.maxStacks, 20);
  // 有问题的改动不写入插件，问题标记为官方盟约的问题
  const broken = setAddon(project, 'lateranoShip', { dropTiers: [1] });
  const b = buildBonds(broken, tables());
  assert.ok(b.problems.length && b.problems.every((p) => p.official && p.bond === 'lateranoShip'));
  assert.equal(b.ops.filter((o) => o.id === 'lateranoShip').length, 0);
});

test('官方盟约加“成员属性提升”：特性挂在官方成员身上，用盟约的档位判断', () => {
  const p = setAddon(newProject({ id: 'p', name: 't', pluginId: 'my-plugin', gameVersion: 'v' }), 'lateranoShip', {
    effects: [{ tier: 1, kind: 'stat', stat: 'atkPct', value: 0.1 }],
  });
  const out = buildBonds(p, tables());
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.operators.map((o) => o.charId), ['char_a']);
  assert.deepEqual(out.operators[0].trait.dsl.talents[0].if, { bondActive: { id: 'lateranoShip', tier: 1 } });
  assert.equal(out.script, null);
});

test('说明在工程里对官方描述的修改之上生成', () => {
  let { project } = laterano();
  project = setText(project, { file: 'bonds', id: 'lateranoShip', replace: { from: '弹药量提升', to: '弹药量大大提升' } });
  const edited = editedRecord(project, 'lateranoShip', LATERANO);
  assert.match(edited.desc, /弹药量大大提升/);
  const desc = buildBonds(project, tables()).ops.find((o) => o.id === 'lateranoShip' && o.path[0] === 'desc');
  assert.match(desc.value, /^【拉特兰】干员开启技能获得的弹药量大大提升/);
});

test('召唤物的技能：整理、说明、交给引擎的 kit、检查', () => {
  const k = normalizeSummonSkill(MIXER.skill);
  assert.deepEqual(
    { ...k },
    { name: '打发', kind: 'ammo', trigger: 'members', attack: 'pierce', spCost: 50, initSp: 0, spPerSec: 1, ammo: 5, perAttack: 5, duration: 10, atkPct: 1.5, bat: 0.8, scale: 5 },
  );
  assert.equal(normalizeSummonSkill({ spCost: 9999, kind: 'x', trigger: 'y' }).spCost, 200);
  assert.equal(normalizeSummonSkill(null), null);
  const s = normalizeSummon({ key: 's1', ...MIXER });
  // 旧工程中的召唤物：普通攻击倍率 1，没有技能
  const old = normalizeSummon({ key: 's1', name: 'x', style: 'melee', stats: {} });
  assert.equal(old.atkScale, 1);
  assert.equal(old.skill, null);
  assert.equal(normalizeSummon({ ...s, style: 'wall' }).skill, null, '不攻击的召唤物没有技能');
  const desc = summonDesc(s, '拉特兰');
  assert.match(desc, /攻击造成攻击力200%的物理伤害/);
  assert.match(desc, /【打发】技力0\/50，每秒自动回复1点，任意【拉特兰】干员攻击范围内存在敌人时开启。攻击力\+150%，攻击间隔增大至0\.8秒，攻击穿透前方一整行的所有敌人，造成攻击力500%的物理伤害/);
  assert.match(desc, /每次开启装填5发弹药，每次攻击消耗5发/);
  const kit = summonKit(s);
  assert.equal(kit.atkScale, 2);
  assert.deepEqual(kit.skill.mods, { atkPct: 1.5, batPct: 0.6 });
  assert.deepEqual(kit.skill.attack, { atkScale: 5, dmgType: 'phys' });
  assert.equal(kit.skill.pierce, true);
  assert.equal(summonKit(old).skill, null);
  // 检查：初始技力高于上限、不自动回复、装填不足一次攻击、攻击间隔过短
  const w = checkSummon(normalizeSummon({ ...s, skill: { ...s.skill, initSp: 60, spPerSec: 0, ammo: 3, bat: 0.01 } }), { looks: {} });
  assert.ok(w.problems.some((p) => p.section === 'skill' && /十分之一/.test(p.message)));
  for (const re of [/初始技力/, /不会自动回复/, /不足一次攻击/]) assert.ok(w.warnings.some((x) => x.section === 'skill' && re.test(x.message)), String(re));
  assert.ok(checkSummon(normalizeSummon({ ...s, skill: { ...s.skill, name: ' ' } }), { looks: {} }).problems.some((p) => /技能尚未命名/.test(p.message)));
});

test('buildSummons：kit、技力回复、说明里写上用它的盟约名', () => {
  const { project, key } = laterano();
  const out = buildSummons(project, { looks: {}, bondOf: () => '拉特兰' });
  const id = summonRecordId('my-plugin', key);
  assert.equal(out.entries[0].value.stats.spRecovery, 1);
  assert.match(out.entries[0].value.desc, /任意【拉特兰】干员/);
  assert.equal(out.kits[id].skill.name, '打发');
  // 旧工程（没有 atkScale、skill 字段）照样可以导出
  const legacy = { ...project, summons: [{ key: 's9', name: '旧的', style: 'melee', stats: {}, look: null }] };
  assert.deepEqual(buildSummons(legacy, { looks: {} }).problems, []);
});

test('simScript：只带出场的召唤物的 kit；有穿透时带穿透范围；沙箱拒绝的写法一个都没有', () => {
  const { project, key } = laterano();
  const b = buildBonds(project, tables());
  const s = buildSummons(project, { looks: {} });
  const src = simScript({ ...b.script, kits: { ...s.kits, token_x_unused: { atkScale: 3, skill: null } } });
  assert.match(src, new RegExp(`"${summonRecordId('my-plugin', key)}": \\{`));
  assert.doesNotMatch(src, /token_x_unused/);
  assert.match(src, /"pierce": \[/);
  assert.match(src, /battle\.on\('ammoUsed'/);
  assert.match(src, /battle\.on\('skillEnd'/);
  assert.match(src, /battle\.on\('bondLayersChanged'/);
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const bad of [/\bDate\b/, /Math\.random/, /localeCompare/, /\*\*/, /\beval\b/, /\bimport\(/, /\brequire\b/, /globalThis/, /\bprocess\b/]) assert.doesNotMatch(code, bad);
});

test('spawnedSummons / summonUsers：新盟约和官方盟约都算', () => {
  const { project, key } = laterano();
  assert.deepEqual([...spawnedSummons(project)], [key]);
  assert.deepEqual(summonUsers(project, key, () => '拉特兰'), [{ key: 'lateranoShip', name: '拉特兰', official: true }]);
  assert.deepEqual(summonUsers(project, 'nope'), []);
});

// ---- 编辑器接口和导出（测试数据中的“测试盟约”改成拉特兰的形式） ----

let tmp;
let game;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-addon-'));
  game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
  for (const rel of ['data/bonds.json', 'data/versions/demo-b/bonds.json']) {
    const file = path.join(game, rel);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.lateranoShip = { ...LATERANO, members: data.testShip.members, visibleMembers: data.testShip.visibleMembers };
    fs.writeFileSync(file, JSON.stringify(data, null, 1));
  }
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('导出：官方盟约的新效果和描述修改改同一处时以新效果为准，插件是 script 类型', async () => {
  const inst = await openInstall(game);
  let { project } = laterano();
  project = { ...project, gameVersion: 'demo@B' };
  project = setText(project, { file: 'bonds', id: 'lateranoShip', replace: { from: '弹药量提升', to: '弹药量大大提升' } });
  const built = buildPlugin(project, inst);
  assert.deepEqual(built.problems, []);
  assert.equal(built.manifest.class, 'script');
  // 插件的使用者需要知道原版默认不运行脚本插件，以及如何开启
  assert.match(built.files['README.md'], /## 安装/);
  assert.match(built.files['README.md'], /scripts\\start-windows-sandbox\.bat/);
  assert.match(built.files['README.md'], /scripts\/start\.sh --scripts sandbox/);
  const ops = JSON.parse(built.files['data/patch.json']).ops.filter((o) => o.id === 'lateranoShip');
  const descs = ops.filter((o) => o.path.length === 1 && o.path[0] === 'desc');
  assert.equal(descs.length, 1, '同一处只改一次');
  assert.match(descs[0].value, /弹药量大大提升[^]*信仰和面机/);
  assert.match(built.files['sim/index.js'], /"place": "left"/);
});

test('接口：官方盟约的新效果（读取、修改、恢复）、召唤物被官方盟约用着时不能删、改动清单、检查结果的位置', async () => {
  const editor = await createEditor({ dataDir: path.join(tmp, 'data-api'), gameDir: game, port: 0 });
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  try {
    await call('POST', 'projects', { name: '拉特兰', gameVersion: 'demo@B' });
    let view = await call('GET', 'bond-addon?bond=lateranoShip');
    assert.equal(view.saved, false);
    assert.deepEqual(view.tiers.map((t) => [t.need, t.droppable, t.official.length]), [[3, false, 1], [6, true, 1]]);
    assert.equal(view.generatedDesc, view.officialDesc);
    await assert.rejects(call('GET', 'bond-addon?bond=nope'), (e) => e.status === 404);

    const opts = await call('GET', 'newsummon/options');
    assert.ok(opts.skillFields.ammo && opts.skillTriggers.length === 2 && opts.skillAttacks.length === 2 && opts.atkScale.max === 20);
    const created = await call('POST', 'newsummon', {});
    const key = created.view.summon.key;
    let s = await call('POST', 'newsummon/update', { key, patch: { ...MIXER, skill: {} } });
    assert.equal(s.view.summon.skill.name, '新技能', '加一个技能：默认值');
    s = await call('POST', 'newsummon/update', { key, patch: { skill: MIXER.skill } });
    assert.equal(s.view.summon.skill.scale, 5);
    assert.equal(s.view.spawned, false);

    let out = await call('POST', 'bond-addon/update', { bond: 'lateranoShip', patch: { dropTiers: [2], effects: SIX(key) } });
    view = out.view;
    assert.equal(view.saved, true);
    assert.deepEqual(view.problems, []);
    assert.match(view.generatedDesc, /^【拉特兰】干员开启技能获得的弹药量提升（受层数影响）\n<在场6名不同【拉特兰】干员>战斗开始时，场上出现2个“信仰和面机”/);
    assert.equal(out.state.project.changes, 2, '一个召唤物 + 一个官方盟约的新效果');

    s = await call('GET', `newsummon?key=${key}`);
    assert.deepEqual(s.usedBy, [{ name: '拉特兰', note: '官方', target: { kind: 'bond', id: 'lateranoShip', focusKey: 'addon' } }]);
    assert.equal(s.spawned, true);
    assert.match(s.desc, /任意【拉特兰】干员攻击范围内存在敌人时开启/);
    await assert.rejects(call('POST', 'newsummon/remove', { key }), (e) => e.status === 409 && /“拉特兰”（官方）/.test(e.message));

    const changes = await call('GET', 'changes');
    const row = changes.rows.find((r) => r.key === 'addon|lateranoShip');
    assert.equal(row.kindLabel, '官方盟约的新效果');
    assert.match(row.label, /3 个新效果 · 去掉官方 6 人效果/);

    // 导出时的问题指向官方盟约
    await call('POST', 'bond-addon/update', { bond: 'lateranoShip', patch: { autoDesc: false, desc: ' ' } });
    const exp = await call('POST', 'export');
    assert.equal(exp.ok, false);
    assert.ok(exp.problems.some((p) => p.code === 'EDITOR_ADDON' && p.where === 'addon.lateranoShip.desc'));

    // 朋友建议页：可以看到改了效果的官方盟约（游戏中显示的说明），并可以对其提交建议
    await call('POST', 'bond-addon/update', { bond: 'lateranoShip', patch: { autoDesc: true } });
    await call('POST', 'room/guests', { on: true });
    const port = await editor.room.gateway.listen('cloudflare', { host: '127.0.0.1' });
    const guest = await (await fetch(`http://127.0.0.1:${port}/editor/api/view`)).json();
    const card = guest.project.bonds.find((b) => b.key === 'official:lateranoShip');
    assert.equal(card.kind, '官方盟约 · 已修改效果');
    assert.match(card.desc, /<在场6名不同【拉特兰】干员>战斗开始时，场上出现2个“信仰和面机”/);
    assert.doesNotMatch(card.desc, /所有【拉特兰】干员攻击力提升/);
    const sent = await fetch(`http://127.0.0.1:${port}/editor/api/suggest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: guest.project.id, name: '小红', text: '和面机再多一架', target: { kind: 'bond', key: 'official:lateranoShip' } }),
    });
    assert.equal(sent.status, 200);
    const proposals = await call('GET', 'proposals');
    assert.equal((proposals.rows ?? proposals.proposals ?? proposals).find((x) => x.text === '和面机再多一架')?.target.label, '官方盟约“拉特兰”的新效果');
    await call('POST', 'room/guests', { on: false });

    out = await call('POST', 'bond-addon/update', { bond: 'lateranoShip', reset: true });
    assert.equal(out.view.saved, false);
    assert.equal(out.state.project.changes, 1);
    await call('POST', 'newsummon/remove', { key });
  } finally {
    await editor.close();
  }
});
