// 用真实的原版检查导出的插件。需要环境变量 SP_GAME_DIR 指向一份已安装依赖的原版（CI 会自动准备），未设置时跳过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openInstall } from '../src/server/install.js';
import { Catalog } from '../src/server/catalog.js';
import { buildPlugin } from '../src/server/exporter.js';
import { validatePlugin } from '../src/server/validate.js';
import { boundsFor } from '../src/server/bounds.js';
import { newProject, setNumber, setText } from '../src/core/project.js';
import { addBond, updateBond, setAddon } from '../src/core/bonds.js';
import { addSummon, updateSummon, summonRecordId } from '../src/core/summons.js';
import { setJoin, setTrait, newTraitEffect, traitGarrisonId } from '../src/core/traits.js';
import { setRoster, isShopRecord, rosterChessIds } from '../src/core/roster.js';
import { setBandAddon } from '../src/core/bands.js';
import { projectTables } from '../src/server/exporter.js';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { literalMentions } from '../src/core/desc.js';

const GAME = process.env.SP_GAME_DIR;
const skip = GAME ? false : '没有设置 SP_GAME_DIR';

/** 单人模式：默认为险境模拟；没有时（第三期）使用第一个 NORMAL 难度的单人模式 */
function soloMode(inst, version) {
  const modes = Object.values(inst.table(version, 'config').modes ?? {});
  if (modes.some((m) => m.modeId === 'mode_single_normal')) return 'mode_single_normal';
  return (modes.find((m) => m.type === 'SINGLE' && m.difficulty === 'NORMAL') ?? modes.find((m) => m.type === 'SINGLE'))?.modeId;
}

function writeTo(dir, files) {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

/**
 * 在原版中组合“原版 + 该插件”，用组合后的数据运行测试（与原版的 `tools/plugin.mjs test` 相同，
 * 但测试文件不放入插件：content 插件不能包含 .js）。测试中用 HARNESS 指向原版的 test/match/harness.js。
 */
function runWithPlugin(root, pluginId, testSource, version = null) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-set-'));
  try {
    const url = (rel) => pathToFileURL(path.join(root, rel)).href;
    const setFile = path.join(tmp, 'set.json');
    fs.writeFileSync(
      path.join(tmp, 'compose.mjs'),
      `import fs from 'node:fs';
const { pluginDirs } = await import(${JSON.stringify(url('tools/plugin.mjs'))});
const { createPluginRegistry } = await import(${JSON.stringify(url('server/plugins/registry.js'))});
const { buildContentSet } = await import(${JSON.stringify(url('server/plugins/contentSet.js'))});
// 与原版的 \`tools/plugin.mjs test\` 相同：本机测试时脚本直接运行（不进入沙箱）
const official = createPluginRegistry(pluginDirs(${JSON.stringify(root)}));
const registry = { ...official, plugin: (key) => { const p = official.plugin(key); return p ? { ...p, status: 'loaded', ...(p.script ? { script: { ...p.script, execution: 'trusted' } } : {}) } : null; } };
const set = buildContentSet({ registry, ids: [${JSON.stringify(pluginId)}]${version ? `, version: ${JSON.stringify(version)}` : ''} });
if (!set.cs) { console.error(JSON.stringify(set.problems)); process.exit(1); }
// 原版的测试预加载（scriptTestSetup.js）只识别脚本插件：content 插件的组合结果没有 scripts，补一个空列表
fs.writeFileSync(${JSON.stringify(setFile)}, JSON.stringify({ ...set, scripts: set.scripts ?? [] }));
`,
    );
    execFileSync(process.execPath, [path.join(tmp, 'compose.mjs')], { cwd: root, encoding: 'utf8', timeout: 120_000 });
    const testFile = path.join(tmp, 'editor.test.mjs');
    fs.writeFileSync(testFile, testSource.replaceAll('HARNESS', JSON.stringify(url('test/match/harness.js'))));
    const env = { ...process.env, SP_PLUGIN_TEST_SET: setFile };
    delete env.NODE_TEST_CONTEXT;
    return execFileSync(process.execPath, ['--import', url('server/plugins/scriptTestSetup.js'), '--test-reporter=spec', '--test', testFile], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 180_000,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('每类内容各改一个数值，原版检查通过', { skip, timeout: 180_000 }, async () => {
  const inst = await openInstall(GAME);
  for (const version of inst.versions.map((v) => v.id)) {
    const cat = new Catalog(inst, version);
    let p = newProject({ id: 'it', name: '集成测试', pluginId: 'sp-editor-it', gameVersion: version });
    for (const kind of ['bond', 'band', 'enemy', 'item', 'garrison', 'token']) {
      const row = cat.list(kind).find((r) => cat.detail(kind, r.id).fields.some((f) => f.value > 0));
      if (!row) continue;
      const detail = cat.detail(kind, row.id);
      const field = detail.fields.find((f) => f.value > 0);
      p = setNumber(p, { file: detail.file, id: row.id, path: field.path, value: Number((field.value * 1.5).toPrecision(6)) }, field.value);
      const record = inst.table(version, detail.file)[row.id];
      const form = typeof record.desc === 'string' ? literalMentions(record.desc, field.value)[0] : null;
      if (form) p = setText(p, { file: detail.file, id: row.id, replace: { from: form, to: `${form}（改）` } });
    }
    // 作者、许可证、反馈地址也要通过原版的清单检查
    p = { ...p, authors: ['小明', 'xiaohong'], license: 'CC-BY-NC-4.0', homepage: 'https://example.com/me' };
    const built = buildPlugin(p, inst);
    assert.deepEqual(built.problems, [], version);
    assert.ok(built.ops.length >= 6, `${version}：${built.ops.length} 条操作`);
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-it-')), p.pluginId);
    writeTo(dir, built.files);
    const result = await validatePlugin(inst.root, dir, { version });
    assert.equal(result.ok, true, `${version}：${JSON.stringify(result.problems, null, 2)}`);
  }
});

test('新盟约（商店和自选成员、每档效果、借用官方图标和上传图标）原版检查通过', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const icon = fs.readFileSync(new URL('./fixtures/icon.png', import.meta.url)).toString('base64');
  for (const version of inst.versions.map((v) => v.id)) {
    const chess = inst.table(version, 'chess');
    const backups = inst.table(version, 'backups');
    const diy = backups.diy?.operators ?? {};
    // 成员最多的势力：商店干员 + 自选干员
    const count = new Map();
    for (const r of Object.values(chess)) if (!r.isDiy && r.nationId) count.set(r.nationId, (count.get(r.nationId) ?? 0) + 1);
    const nation = [...count].sort((a, b) => b[1] - a[1])[0][0];
    const members = [...new Set(Object.values(chess).filter((r) => !r.isDiy && r.nationId === nation).map((r) => r.charId))];
    const diyMembers = Object.keys(diy).filter((c) => (diy[c].powers ?? []).includes(nation)).slice(0, 4);
    const item = Object.keys(inst.table(version, 'items'))[0];
    let p = newProject({ id: 'it3', name: '新盟约', pluginId: 'sp-editor-bond', gameVersion: version });
    for (const [i, extra] of [{ icon: { ref: Object.keys(inst.bondIcons())[0] } }, { icon: { png: icon } }].entries()) {
      const added = addBond(p, {});
      p = updateBond(added.project, added.bond.key, {
        name: `编辑器测试${i + 1}`,
        thresholds: [2, 4],
        members,
        diyMembers,
        effects: [
          { tier: 1, kind: 'stat', stat: 'atkPct', value: 0.2 },
          { tier: 2, kind: 'stat', stat: 'aspd', value: 20 },
          { tier: 1, kind: 'layers', value: 1 },
          { tier: 2, kind: 'funds', value: 2 },
          { tier: 2, kind: 'income', value: 1 },
          { tier: 2, kind: 'item', item, round: 4 },
        ],
        ...extra,
      });
    }
    const built = buildPlugin(p, inst);
    assert.deepEqual(built.problems, [], version);
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-it-')), p.pluginId);
    writeTo(dir, built.files);
    const result = await validatePlugin(inst.root, dir, { version });
    assert.equal(result.ok, true, `${version}：${JSON.stringify(result.problems, null, 2)}`);
  }
});

test('新召唤物：6 档时战斗开始出现、刮寒风（原版检查通过，并在原版的战斗引擎里实际跑一场）', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  // 原版的 `tools/plugin.mjs test` 用根目录 data/ 的游戏版本运行战斗
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const member = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1);
  let p = newProject({ id: 'it4', name: '召唤物', pluginId: 'sp-editor-summon', gameVersion: version });
  const icon = fs.readFileSync(new URL('./fixtures/icon.png', import.meta.url)).toString('base64');
  const s = addSummon(p, {});
  p = updateSummon(s.project, s.summon.key, { name: '冰淇淋机', style: 'melee', stats: { maxHp: 3456, atk: 321 }, look: { png: icon } });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '编辑器测试', thresholds: [1, 2], members: [member.charId],
    effects: [{ tier: 2, kind: 'summon', summon: s.summon.key, count: 1 }, { tier: 2, kind: 'coldWind', interval: 2, duration: 1 }],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  assert.equal(built.manifest.class, 'script');
  const bondId = 'bond_x_sp_editor_summon_b1';
  const token = summonRecordId(p.pluginId, s.summon.key);
  // 放入原版的 plugins/，并添加一个仅在此使用的战斗测试（导出的插件中不含）
  const dir = path.join(inst.pluginsDir, p.pluginId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
const run = process.env.SP_PLUGIN_TEST_SET ? {} : { skip: 'plugin.mjs test only' };
test('召唤物和寒风', run, async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  for (const [tier, want] of [[2, 1], [1, 0]]) {
    const h = makeBattle({ units: [{ chessId: ${JSON.stringify(member.chessId)}, row: 10, col: 5 }], bonds: { ${JSON.stringify(bondId)}: { active: true, tier } }, enemies: [{ key: 'enemy_1007_slime', time: 0.5, count: 3, interval: 1 }] });
    h.run(4);
    const toks = h.b.allyUnits.filter((u) => u.kind === 'token' && u.defId === ${JSON.stringify(token)});
    assert.equal(toks.length, want, 'tier ' + tier);
    const winds = h.eventsOf('fx').filter((e) => JSON.stringify(e).includes('coldWind')).length;
    if (want) { assert.equal(toks[0].s.maxHp, 3456); assert.equal(toks[0].s.atk, 321); assert.ok(winds >= 1, 'cold wind'); }
    else assert.equal(winds, 0);
  }
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    assert.ok(fs.existsSync(path.join(dir, 'plugin.lock.json')));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('官方盟约的新效果：拉特兰 6 人档换成两架“信仰和面机”（技能、填充弹药、攻击力叠加），在原版的战斗引擎里实际跑一场', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  // 原版的 `tools/plugin.mjs test` 用根目录 data/ 的游戏版本运行战斗（第二期，有拉特兰）
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  assert.ok(inst.table(version, 'bonds').lateranoShip, '根目录的游戏版本里没有拉特兰');
  // 六名不同的拉特兰干员：新约能天使开启技能最早、消耗弹药最快；蕾缪安的技能只有几发，很快结束
  const first = ['chess_char_6_13_a', 'chess_char_6_01_a'];
  const rank = (r) => (first.includes(r.chessId) ? first.indexOf(r.chessId) : first.length);
  const members = Object.values(chess)
    .filter((r) => !r.isDiy && !r.isGolden && r.visible && (r.bonds ?? []).includes('lateranoShip'))
    .sort((a, b) => rank(a) - rank(b) || a.chessId.localeCompare(b.chessId))
    .filter((r, i, all) => all.findIndex((x) => x.charId === r.charId) === i)
    .slice(0, 6)
    .map((r) => r.chessId);
  assert.equal(members.length, 6);
  let p = newProject({ id: 'it6', name: '拉特兰', pluginId: 'sp-editor-laterano', gameVersion: version });
  const s = addSummon(p, {});
  p = updateSummon(s.project, s.summon.key, {
    name: '信仰和面机', style: 'line', stats: { atk: 500, bat: 0.5 }, atkScale: 2,
    skill: { name: '打发', kind: 'ammo', spCost: 50, spPerSec: 1, ammo: 5, perAttack: 5, atkPct: 1.5, bat: 0.8, attack: 'pierce', scale: 5, trigger: 'members' },
    // 自定义范围：前方整行，延伸到地图尽头
    range: { cells: Array.from({ length: 10 }, (_, c) => [0, c]), far: [0] },
  });
  p = setAddon(p, 'lateranoShip', {
    dropTiers: [2],
    effects: [
      { tier: 2, kind: 'summon', summon: s.summon.key, count: 2, place: 'left', atkPerLayer: 0.02, aspdPerLayer: 1 },
      { tier: 2, kind: 'ammoSummon', summon: s.summon.key, ammo: 5, sp: 1 },
      { tier: 2, kind: 'ammoAtk', value: 0.03, cap: 0 },
    ],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  assert.equal(built.manifest.class, 'script');
  const token = summonRecordId(p.pluginId, s.summon.key);
  const dir = path.join(inst.pluginsDir, p.pluginId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
const run = process.env.SP_PLUGIN_TEST_SET ? {} : { skip: 'plugin.mjs test only' };
const TOKEN = ${JSON.stringify(token)};
const MEMBERS = ${JSON.stringify(members)};
test('拉特兰 6 人档：信仰和面机', run, async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const battle = (tier) => makeBattle({
    units: MEMBERS.map((c, i) => ({ chessId: c, row: 9 + (i % 3), col: 5 + Math.floor(i / 3) })),
    bonds: { lateranoShip: { active: true, tier, layers: 10 } },
    autoFinish: false, timeLimit: 200,
    // 一路敌人走默认路线；另一路走第 10 行（左侧中间召唤物所在的一行），血量高、速度慢，会聚集在一起（用于检查子弹穿透）
    enemies: [
      { key: 'enemy_1007_slime', time: 0.5, count: 150, interval: 0.6 },
      { key: 'enemy_1007_slime', time: 0.7, count: 150, interval: 0.6, mods: { hpMul: 30, speedMul: 0.5 }, route: { motion: 'WALK', start: [10, 10], end: [9, 2], checkpoints: [] } },
    ],
  });
  // 只到 3 人档：没有召唤物，官方的弹药量提升照常生效
  const low = battle(1);
  low.run(1);
  assert.equal(low.b.allyUnits.filter((u) => u.defId === TOKEN).length, 0);

  const h = battle(2);
  const starts = [];
  const ends = [];
  const tokenAmmo = [];
  /** 每次命中的伤害为攻击力的倍数：普通攻击 2 倍，打发 5 倍 */
  const ratios = [];
  const skillHits = new Map();
  h.b.on('skillStart', ({ unit }) => starts.push([unit.defId, unit.skill.ammoLeft]));
  h.b.on('skillEnd', ({ unit }) => ends.push(unit.defId));
  h.b.on('ammoUsed', ({ unit }) => { if (unit.defId === TOKEN) tokenAmmo.push(unit.skill.ammoLeft); });
  h.b.on('hit', (c) => {
    if (c.source?.defId !== TOKEN || !c.dmg) return;
    const atk = c.source.s.atk;
    ratios.push(Math.round((c.dmg.amount / atk) * 1000) / 1000);
    if (c.source.skill?.active) {
      const k = h.b.time.toFixed(3) + ':' + c.source.id;
      skillHits.set(k, (skillHits.get(k) ?? 0) + 1);
    }
  });
  h.run(0.2);
  const toks = h.b.allyUnits.filter((u) => u.defId === TOKEN);
  // 两架，位于地图最左侧（棋盘最左格 col 2 再向左一格）的中间两排：不在棋盘上、不阻挡路线、敌人无法攻击
  assert.deepEqual(toks.map((u) => [u.tileR, u.tileC]).sort(), [[10, 1], [11, 1]]);
  const ps = h.b.players[0];
  for (const u of toks) {
    assert.equal(h.b.onOwnBoard(ps, u.tileR, u.tileC), false, '不占部署格');
    assert.equal(h.b.grid.walkable(u.tileR, u.tileC), false, '不在敌人的路上');
    assert.ok((u.buffs ?? []).some((b) => b.key === 'trait:untargetable'), '敌人打不到');
    const grid = u.def.rangeGrid.map((x) => x.join(','));
    assert.ok(grid.includes('0,20') && grid.includes('0,1') && !grid.includes('1,1'), '前方整行一直到地图尽头：' + grid.join(' '));
  }
  const L = h.b.effectiveBondLayers('p1', 'lateranoShip');
  assert.ok(L >= 10);
  for (const u of toks) {
    assert.ok(Math.abs(u.s.atk - 500 * (1 + 0.02 * L)) < 1e-6, 'atk ' + u.s.atk);
    assert.ok(Math.abs(u.s.aspd - (100 + L)) < 1e-6, 'aspd ' + u.s.aspd);
  }
  // 攻击力叠加：增益的 key 带有消耗弹药的干员；该干员的技能结束后，所有人身上由它带来的叠加都被移除
  const KEY = /^sp-editor:ammoAtk:[0-9]+:(.+)$/;
  const boostedBy = new Set();
  let maxStacks = 0;
  let cleared = 0;
  let official = false;
  for (let i = 0; i < 1000; i++) {
    h.run(0.1);
    for (const u of h.b.allyUnits) {
      for (const b of u.buffs ?? []) {
        const m = KEY.exec(String(b.key));
        if (!m) continue;
        assert.notEqual(String(u.id), m[1], '叠加的攻击力只给其他干员');
        boostedBy.add(m[1]);
        maxStacks = Math.max(maxStacks, b.stacks);
      }
    }
    for (const id of [...boostedBy]) {
      const src = h.b.allyUnits.find((u) => String(u.id) === id);
      if (!src || src.skill?.active) continue;
      const left = h.b.allyUnits.some((u) => (u.buffs ?? []).some((b) => String(b.key).startsWith('sp-editor:ammoAtk:') && String(b.key).endsWith(':' + id)));
      assert.equal(left, false, '技能结束后去掉');
      boostedBy.delete(id);
      cleared++;
    }
    if (h.b.allyUnits.some((u) => u.findBuff?.('bond:laterano:ammo'))) official = true;
  }
  assert.equal(official, false, '官方的 6 人档（每消耗1发全体攻击力+4%）去掉了');
  assert.ok(maxStacks >= 3, '其他拉特兰干员的攻击力叠加：' + maxStacks);
  assert.ok(cleared >= 1, '消耗弹药的干员技能结束后，叠加的攻击力去掉');
  // 普通攻击造成攻击力 200% 的伤害，打发 500%（技能最后一发子弹可能在技能结束后才命中，因此按倍数统计）
  assert.ok(ratios.filter((x) => x === 2).length >= 5, 'normal ' + ratios.slice(0, 10));
  assert.ok(ratios.filter((x) => x === 5).length >= 5, 'skill ' + ratios.slice(0, 10));
  // 打发：成员攻击范围内有敌人时开启；填充的弹药使其可以攻击多次；每次攻击消耗 5 发（ammoLeft 每次减 1）
  const tokStart = starts.find(([d]) => d === TOKEN);
  assert.ok(tokStart && tokStart[1] >= 2, 'token skill ' + JSON.stringify(tokStart));
  assert.ok(tokenAmmo.length >= 5, 'token attacks ' + tokenAmmo.length);
  assert.ok(ends.includes(TOKEN), '弹药打完时技能结束');
  // 子弹穿透：至少有一次攻击命中两个以上的敌人
  assert.ok(Math.max(...skillHits.values()) >= 2, 'pierce ' + [...skillHits.values()].slice(0, 10));
  h.invariants();
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('加入官方盟约、干员特质（休整期结束时、获得时、自定义效果）：每一期都原版检查通过，并在原版的对局里实际跑备战', { skip, timeout: 900_000 }, async () => {
  const inst = await openInstall(GAME);
  // 每个版本各运行一次：第一期没有“休整期结束时·盟约层数”这类官方特质，需要从其他版本借用
  for (const version of inst.versions.map((v) => v.id)) {
  const chess = inst.table(version, 'chess');
  const garrisons = inst.table(version, 'garrisons');
  const bonds = inst.table(version, 'bonds');
  const diy = inst.table(version, 'backups').diy?.operators ?? {};
  // 拉特兰这类官方盟约：选一个两档、成员最多的盟约
  const BOND = bonds.lateranoShip ? 'lateranoShip' : Object.keys(bonds).find((id) => (bonds[id].members ?? []).length >= 3);
  const normals = Object.values(chess).filter((r) => !r.isDiy && !r.isGolden && r.visible && r.charId);
  const pairOf = (r) => Object.values(chess).find((x) => x.charId === r.charId && x.isGolden);
  const battleOnly = (r) => (r.garrisonIds ?? []).every((g) => garrisons[g]?.eventType === 'IN_BATTLE');
  // 加入盟约的商店干员：原本不在该盟约中，只有战斗特质（休整期结束时只会有新增的效果）
  const joiner = normals.find((r) => r.tier === 1 && !(r.bonds ?? []).includes(BOND) && battleOnly(r) && pairOf(r));
  // 盟约原有成员：一名只有战斗特质（用于凑人数），一名用于添加“获得时”
  const olds = normals.filter((r) => (r.bonds ?? []).includes(BOND));
  const filler = olds.filter(battleOnly);
  // “获得时”需要单独测量：使用一名原本没有获得时特质的成员
  const noGain = (r) => (r.garrisonIds ?? []).every((g) => garrisons[g]?.eventType !== 'SERVER_GAIN');
  const gainer = olds.find((r) => !filler.slice(0, 2).includes(r) && noGain(r));
  const diyJoiner = Object.keys(diy).find((c) => !(diy[c].bonds ?? []).includes(BOND));
  assert.ok(joiner && filler.length >= 2 && gainer && diyJoiner, `${version}：这份原版里找不到合适的干员`);
  let p = newProject({ id: 'it5', name: '特质', pluginId: 'sp-editor-trait', gameVersion: version });
  p = setJoin(p, BOND, { members: [joiner.charId], diyMembers: [diyJoiner] });
  const prepEnd = { ...newTraitEffect('prepEnd.bond', [], { bond: BOND }), normal: { count: 5 }, elite: { count: 9 } };
  const gainFunds = { ...newTraitEffect('gain.funds', [prepEnd]), normal: { amount: 7 }, elite: { amount: 8 } };
  p = setTrait(p, joiner.charId, { keepOfficial: false, effects: [prepEnd, gainFunds] });
  const gainBond = { ...newTraitEffect('gain.bond', [], { bond: BOND }), normal: { count: 3 }, elite: { count: 6 } };
  p = setTrait(p, gainer.charId, { effects: [gainBond] });
  p = setTrait(p, diyJoiner, { effects: [{ ...newTraitEffect('roundStart.layers', [], { bond: BOND }), cond: { bond: BOND, tier: 1 } }] });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, [], version);
  const ours = (c, e, which) => traitGarrisonId(p.pluginId, c, e, which);
  const dir = path.join(inst.pluginsDir, p.pluginId);
  // content 插件不能包含 .js：先用原版检查导出的文件，再添加一个仅在此使用的备战测试
  writeTo(dir, built.files);
  const editorTest = `import { test } from 'node:test';
import assert from 'node:assert/strict';
const run = process.env.SP_PLUGIN_TEST_SET ? {} : { skip: 'plugin.mjs test only' };
test('加入盟约和干员特质', run, async () => {
  const { makeMatch, give, legalTileFor } = await import(HARNESS);
  const BOND = ${JSON.stringify(BOND)};
  const J = ${JSON.stringify(joiner.chessId)}, JB = ${JSON.stringify(pairOf(joiner).chessId)};
  const F = ${JSON.stringify(filler.slice(0, 2).map((r) => r.chessId))};
  const G = ${JSON.stringify(gainer.chessId)};
  // 第三期的单人规程每局随机关闭一些盟约，被关闭盟约的干员该局无法获得：更换种子，直到用到的干员都可用
  let h = null;
  for (let seed = 1; seed <= 300 && !h; seed++) {
    const t = makeMatch({ mode: 'solo', fake: true, seed, modeId: ${JSON.stringify(soloMode(inst, version))} }).start();
    if ([J, JB, ...F, G].some((id) => t.m.chessExcluded(t.m.gd.chess(id)))) t.m.dispose();
    else h = t;
  }
  assert.ok(h, '找不到这些干员都能用的一局');
  try {
    // 第三期开局先选择策略：选该版本的第一个策略
    h.toPrep(1, { band: h.m.gd.bandIds()[0] });
    const ps = h.ps('p_0'), gd = h.m.gd;
    // 策略也会给盟约加层：关闭，只看新增的效果
    ps.bandId = null;
    // 组合后的数据：加入了盟约、出现在成员表中；官方特质已替换为新的特质
    assert.ok(gd.chess(J).bonds.includes(BOND));
    assert.ok(gd.chess(JB).bonds.includes(BOND));
    assert.ok(gd.bond(BOND).members.includes(J));
    assert.ok(gd.chess(J).garrisonIds.includes(${JSON.stringify(ours(joiner.charId, prepEnd.id, 'normal'))}));
    assert.ok(gd.chess(JB).garrisonIds.includes(${JSON.stringify(ours(joiner.charId, prepEnd.id, 'elite'))}));
    assert.deepEqual(gd.chess(J).garrisonIds.filter((g) => !g.startsWith('garrison_x_')), []);
    assert.equal(gd.garrison(${JSON.stringify(ours(joiner.charId, prepEnd.id, 'elite'))}).bb.count, 9);
    assert.ok(gd.chess(G).garrisonIds.length >= 2, '原有特质保留');
    assert.ok(gd.raw.backups.diy.operators[${JSON.stringify(diyJoiner)}].bonds.includes(BOND));
    // 自选干员的自定义效果：原版组合为一条按干员 id 触发的特质
    assert.ok(Object.values(gd.raw.garrisons).some((g) => g.operatorTrait?.charId === ${JSON.stringify(diyJoiner)}));
    // 获得时（自定义效果）：立即获得 7 资金
    ps.funds = 50;
    ps.acquireChess(J, { source: 'grant' });
    assert.equal(ps.funds, 57, '获得时 +7 资金');
    // 获得时（参照官方）：盟约层数 +3，不需要激活
    // 部分版本获得盟约成员本身就会加层（第三期）：先用一名没有新增特质的成员测出基准
    const lb = ps.bondsView()[BOND]?.layers ?? 0;
    ps.acquireChess(F[0], { source: 'grant' });
    const base = (ps.bondsView()[BOND]?.layers ?? 0) - lb;
    const l0 = ps.bondsView()[BOND]?.layers ?? 0;
    ps.acquireChess(G, { source: 'grant' });
    assert.equal((ps.bondsView()[BOND]?.layers ?? 0) - l0 - base, 3, '获得时 层数 +3（另外 ' + base + ' 层是这一期本来就有的）');
    // 三名成员在场：盟约激活；休整期结束时 +5 层
    ps.hand.fill(null); ps.temp.fill(null); ps.board.clear();
    for (const id of [J, ...F]) give(h.m, ps, id, 'board', legalTileFor(h.m, ps, id));
    assert.equal(ps.bonds[BOND].count, 3);
    assert.equal(ps.bonds[BOND].active, true);
    // 默认策略在休整期结束时也会给在场干员的盟约加层：关闭，只看新增的效果
    ps.bandId = null;
    const l1 = ps.bondsView()[BOND].layers;
    h.m.dispatch(ps, 'onPrepEnd', { round: 1 });
    assert.equal(ps.bondsView()[BOND].layers - l1, 5, '休整期结束时 +5 层');
  } finally { h.m.dispose(); }
});
`;
  try {
    const result = await validatePlugin(inst.root, dir, { version });
    assert.equal(result.ok, true, `${version}：${JSON.stringify(result.problems, null, 2)}`);
    const out = runWithPlugin(inst.root, p.pluginId, editorTest, version);
    assert.match(out, /pass 1/, `${version}：${out}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  }
});

test('超出原版界限的数值被检查器拦下，编辑器给出的范围与之一致', { skip, timeout: 120_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.defaultVersion;
  const cat = new Catalog(inst, version);
  const bond = cat.list('bond')[0];
  const field = cat.detail('bond', bond.id).fields.find((f) => f.family === 'bb' && f.value > 0);
  const range = (await boundsFor(inst, version))(field.key);
  assert.ok(range && range.max >= 64);
  for (const [value, ok] of [[range.max, true], [range.max * 2, false]]) {
    const p = setNumber(newProject({ id: 'it2', name: '界限', pluginId: 'sp-editor-bound', gameVersion: version }), { file: 'bonds', id: bond.id, path: field.path, value }, field.value);
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-it-')), p.pluginId);
    writeTo(dir, buildPlugin(p, inst).files);
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, ok, `${value}：${JSON.stringify(result.problems)}`);
    if (!ok) assert.ok(result.problems.every((x) => x.code === 'PLUGIN_DATA_BOUND' && x.message));
  }
});

test('积木写的效果走通用解释器：战斗（攻击力、寒冷、部署费用）和备战（按调度中心等级给资金、休整期结束时加层），在原版里实际跑', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const member = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible);
  let p = newProject({ id: 'it9', name: '积木', pluginId: 'sp-editor-rules', gameVersion: version });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '积木测试', thresholds: [1, 2], members: [member.charId],
    rules: [
      // 只算本盟约的干员（按盟约筛选：原版里读干员的盟约）
      { id: 'atk', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'allies', whoBond: ['bond_x_sp_editor_rules_b1'], stat: 'atkFlat', value: { n: 100 }, dur: 'battle' }] },
      { id: 'cold', tier: 1, when: { t: 'hitDealt', who: 'members' }, if: [{ t: 'chance', p: 1 }], do: [{ t: 'status', who: 'target', status: 'cold', sec: { n: 1 } }] },
      { id: 'dp', tier: 1, when: { t: 'kill', who: 'members' }, do: [{ t: 'dp', value: { n: 2 } }] },
      // 授予特质：同一行最右边的干员（只有一名干员时就是它自己，原版里读站位）
      { id: 'gr', tier: 1, when: { t: 'always' }, do: [{ t: 'buff', who: 'self', stat: 'resFlat', value: { n: 10 }, dur: 'battle' }], grant: { who: 'rowEnd' } },
      // 伤害结算之前（原版的 hit 钩子）：这次伤害提升 50%（加算）。放在第 2 档单独比较：敌人死得快，战斗提前结束，会影响第 1 档的费用对比
      { id: 'hit', tier: 2, when: { t: 'beforeHit', who: 'members' }, do: [{ t: 'hitScale', mode: 'add', value: { n: 0.5 } }] },
      { id: 'cash', tier: 1, when: { t: 'roundStart' }, if: [{ t: 'roundFrom', n: 1 }], do: [{ t: 'funds', value: { n: 0, per: { add: 1, what: 'shopLevel' } } }] },
      { id: 'lay', tier: 1, when: { t: 'prepEnd' }, do: [{ t: 'layers', which: 'this', value: { n: 4 }, needActive: 'yes' }] },
      // 原版运行时读的数据：附加盟约（原版数据的 isCore）、场上干员的售出价格
      { id: 'extra', tier: 1, when: { t: 'prepEnd' }, do: [{ t: 'layers', which: 'extra', value: { n: 2 }, needActive: 'yes' }] },
      { id: 'sell', tier: 1, when: { t: 'prepEnd' }, do: [{ t: 'funds', value: { n: 0, per: { add: 1, what: 'boardSell' } } }] },
      // 积木存的是干员 id，原版发放要棋子 id
      { id: 'ch', tier: 1, when: { t: 'levelUp' }, do: [{ t: 'chess', chess: member.charId }] },
      // 其他时机下的购买价格：首次达到 5 层后永久 -1（原版的 onPrice 读计数）
      { id: 'px', tier: 1, when: { t: 'layersReach', bond: 'this', n: 5 }, do: [{ t: 'price', who: 'members', value: { n: -1 } }] },
    ],
  });
  // 该干员的特质也用积木编写：造成伤害时使目标减速（与盟约无关，盟约未激活时也生效）
  // 另有一条随多个盟约层数变化的属性：只计已激活的盟约，层数合计（与官方“【A】【B】每叠加3层”相同）
  const otherBond = Object.keys(inst.table(version, 'bonds'))[0];
  p = setTrait(p, member.charId, { rules: [
    { id: 't1', when: { t: 'hitDealt', who: 'self' }, do: [{ t: 'status', who: 'target', status: 'slow', sec: { n: 1 }, value: { n: 0.2 } }] },
    { id: 't2', when: { t: 'always' }, do: [{ t: 'buff', who: 'self', stat: 'hpFlat', value: { n: 0, layer: { add: 10, every: 3, bond: ['bond_x_sp_editor_rules_b1', otherBond] } } }] },
    { id: 't3', when: { t: 'pricing' }, do: [{ t: 'price', who: 'self', value: { n: 1 } }] },
  ] });
  const outsider = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible && r.charId !== member.charId);
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  assert.equal(built.manifest.class, 'script');
  assert.deepEqual(built.manifest.entry, { sim: 'sim/index.js', meta: 'meta/index.js' });
  assert.ok(built.manifest.permissions.includes('meta.code'));
  const bondId = 'bond_x_sp_editor_rules_b1';
  const dir = path.join(inst.pluginsDir, p.pluginId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
const run = process.env.SP_PLUGIN_TEST_SET ? {} : { skip: 'plugin.mjs test only' };
test('积木的战斗效果', run, async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const out = {};
  for (const tier of [2, 1, 0]) {
    const h = makeBattle({ units: [{ chessId: ${JSON.stringify(member.chessId)}, row: 10, col: 5 }], bonds: { ${JSON.stringify(bondId)}: { active: tier > 0, tier, layers: 9 }, ${JSON.stringify(otherBond)}: { active: false, tier: 0, layers: 30 } }, enemies: [{ key: 'enemy_1007_slime', time: 0.5, count: 3, interval: 1 }] });
    let cold = 0;
    let slow = 0;
    let mul = 0;
    h.b.on('statusApplied', ({ status }) => { if (status === 'cold') cold++; if (status === 'slow') slow++; });
    // 插件的钩子先注册，这里看到的是改过的伤害
    h.b.on('hit', ({ source, dmg }) => { if (source && source.kind === 'op' && dmg.type !== 'element') mul = Math.max(mul, Number(dmg.mul) || 1); });
    const dp0 = h.b.players[0].dp;
    h.run(1);
    const op = h.b.allyUnits.find((u) => u.kind === 'op');
    const atk = op.s.atk;
    const hp = op.s.maxHp;
    const res = op.s.res;
    h.run(20);
    out[tier] = { atk, hp, res, cold, slow, mul, kills: h.b.killed, dp: h.b.players[0].dp - dp0 };
  }
  assert.equal(Math.round(out[1].atk - out[0].atk), 100, '攻击力 +100：' + JSON.stringify(out));
  assert.equal(Math.round(out[1].res - out[0].res), 10, '授予同一行最右边的干员：法术抗性 +10：' + JSON.stringify(out));
  assert.ok(out[1].cold > 0 && out[0].cold === 0, '造成伤害时寒冷：' + JSON.stringify(out));
  assert.ok(out[1].kills > 0, JSON.stringify(out));
  assert.ok(out[0].mul > 0 && out[1].mul === out[0].mul && Math.abs(out[2].mul / out[0].mul - 1.5) < 1e-6, '第 2 档：即将造成伤害时，这次伤害提升 50%：' + JSON.stringify(out));
  assert.ok(out[1].dp - out[0].dp >= 2 * out[1].kills - 1, '击倒敌人 +2 费用：' + JSON.stringify(out));
  assert.ok(out[0].slow > 0 && out[1].slow > 0, '特质：造成伤害时减速（盟约没激活也有）：' + JSON.stringify(out));
  assert.equal(Math.round(out[1].hp - out[0].hp), 30, '特质：已激活盟约 9 层 / 3 × 10，没激活的 30 层不算：' + JSON.stringify(out));
});
test('积木的备战效果', run, async () => {
  const { makeMatch, give, legalTileFor } = await import('../../../test/match/harness.js');
  const h = makeMatch({ mode: 'solo', fake: true, seed: 3 }).start();
  try {
    h.toPrep(1, { band: h.m.gd.bandIds()[0] });
    const ps = h.ps('p_0');
    ps.bandId = null;
    ps.hand.fill(null); ps.temp.fill(null); ps.board.clear();
    give(h.m, ps, ${JSON.stringify(member.chessId)}, 'board', legalTileFor(h.m, ps, ${JSON.stringify(member.chessId)}));
    assert.equal(ps.bonds[${JSON.stringify(bondId)}].active, true);
    const f0 = ps.funds;
    h.m.dispatch(ps, 'onRoundStart', { round: 2 });
    assert.equal(ps.funds - f0, ps.shop.level, '调度中心每 1 级 +1 资金');
    const l0 = ps.bondsView()[${JSON.stringify(bondId)}].layers;
    const piece = [...ps.board.values()].find(Boolean);
    const f1 = ps.funds;
    const price = (id) => ps.priceOf({ kind: 'chess', id, basePrice: 3 });
    const gap0 = price(${JSON.stringify(member.chessId)}) - price(${JSON.stringify(outsider.chessId)});
    h.m.dispatch(ps, 'onPrepEnd', { round: 2 });
    const gap1 = price(${JSON.stringify(member.chessId)}) - price(${JSON.stringify(outsider.chessId)});
    assert.deepEqual([gap0, gap1], [1, 0], '计算购买价格时 +1；首次达到 5 层后永久 -1');
    assert.equal(ps.bondsView()[${JSON.stringify(bondId)}].layers - l0, 6, '休整期结束时 +4 层，新盟约不是核心盟约，附加盟约再 +2');
    assert.equal(ps.funds - f1, ps.sellPriceOf(piece), '场上所有干员的售出价格每 1 资金 +1 资金');
    assert.ok(ps.sellPriceOf(piece) > 0);
    const owned = () => [...ps.hand, ...ps.temp, ...ps.board.values()].filter((x) => x && x.id === ${JSON.stringify(member.chessId)}).length;
    const n0 = owned();
    h.m.dispatch(ps, 'onLevelUp', { round: 2 });
    assert.equal(owned() - n0, 1, '调度中心升级时获得 1 名指定的干员（普通版）');
  } finally { h.m.dispose(); }
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 2/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('积木的伤害分摊、反伤和按携带的装备提升攻击力，在原版的战斗引擎里实际跑', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const ones = Object.values(chess).filter((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible);
  const [member, outsider] = ones;
  const itemIds = Object.keys(inst.table(version, 'items'));
  const normalItem = itemIds.find((i) => /_a$/.test(i));
  const advItem = itemIds.find((i) => /_b$/.test(i));
  assert.ok(member && outsider && normalItem && advItem);
  let p = newProject({ id: 'it12', name: '分摊', pluginId: 'sp-editor-share', gameVersion: version });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '分摊测试', thresholds: [1], members: [member.charId],
    rules: [
      { id: 'share', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'shareDamage', who: 'members', p: { n: 0.4 } }] },
      { id: 'thorns', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'thorns', who: 'members', value: { n: 50 }, dmg: 'arts', cd: { n: 0.2 }, fragile: { n: 0.4 }, fragileSec: { n: 5 } }] },
      { id: 'rider', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'elementRider', who: 'members', value: { n: 0.06 }, element: 'burn' }] },
      { id: 'items', tier: 1, when: { t: 'always' }, do: [
        { t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0, per: { what: 'items', add: 0.5 } }, dur: 'battle' },
        { t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0, per: { what: 'advItems', add: 0.3 } }, dur: 'battle' },
      ] },
    ],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  const bondId = 'bond_x_sp_editor_share_b1';
  const dir = path.join(inst.pluginsDir, p.pluginId);
  const M = JSON.stringify(member.chessId);
  const O = JSON.stringify(outsider.chessId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
// 这个文件只在插件测试（tools/plugin.mjs test）时存在，测完连同插件一起删掉
test('伤害分摊、反伤、按携带的装备提升', async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const bonds = (tier) => ({ ${JSON.stringify(bondId)}: { active: tier > 0, tier, layers: 0 } });
  const atkOf = (tier, items) => {
    const h = makeBattle({ units: [{ chessId: ${M}, row: 10, col: 5, items }], bonds: bonds(tier) });
    h.run(0.2);
    return h.unit(${M}).s.atk;
  };
  const base = atkOf(0, []);
  assert.ok(Math.abs(atkOf(1, []) - base) < 0.01, '不带装备不提升');
  const items = [${JSON.stringify(normalItem)}, ${JSON.stringify(advItem)}];
  const gain = (atkOf(1, items) - atkOf(0, items)) / base;
  assert.ok(Math.abs(gain - 1.3) < 0.01, '一件普通、一件进阶：+50%×2 再 +30%：' + gain);

  const h = makeBattle({ units: [{ chessId: ${M}, row: 10, col: 5 }, { chessId: ${O}, row: 11, col: 5 }], bonds: bonds(1), enemies: [{ key: 'enemy_1007_slime', time: 0 }], autoFinish: false });
  h.run(0.5);
  const mem = h.unit(${M});
  const out = h.unit(${O});
  const foe = h.enemies()[0];
  assert.ok(mem && out && foe);
  let fragile = 0;
  h.b.on('statusApplied', ({ status }) => { if (status === 'fragile') fragile++; });
  const m0 = mem.hp;
  const o0 = out.hp;
  h.b.dealDamage({ source: foe, target: out, amount: 100, type: 'true' });
  assert.ok(Math.abs(o0 - out.hp - 60) < 0.01 && Math.abs(m0 - mem.hp - 40) < 0.01, '其他干员受到的 40% 由本盟约干员承担：' + [o0 - out.hp, m0 - mem.hp]);
  assert.equal(fragile, 0, '分摊来的伤害不反伤');
  const e0 = foe.hp;
  h.b.dealDamage({ source: foe, target: mem, amount: 10, type: 'true' });
  h.b.dealDamage({ source: foe, target: mem, amount: 10, type: 'true' });
  assert.ok(foe.hp < e0, '伤害来源受到法术伤害');
  assert.equal(fragile, 1, '0.2 秒内只反伤一次，并附加脆弱');
  h.run(0.3);
  h.b.dealDamage({ source: foe, target: mem, amount: 10, type: 'true' });
  assert.equal(fragile, 2, '冷却结束后再次反伤');
  const burns = [];
  h.b.on('damaged', (c) => { if (c.type === 'element' && c.source === mem) burns.push(c.dmg && c.dmg.element); });
  h.b.dealDamage({ source: mem, target: foe, amount: 10, type: 'phys' });
  h.b.dealDamage({ source: out, target: foe, amount: 10, type: 'phys' });
  assert.equal(burns.length, 1, '本盟约干员造成伤害后额外造成元素损伤，其他干员不触发：' + JSON.stringify(burns));
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('积木的攻击范围内回复和庇护、随机异常状态和每秒伤害，在原版的战斗引擎里实际跑', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const [member, outsider] = Object.values(chess).filter((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible);
  let p = newProject({ id: 'it13', name: '范围', pluginId: 'sp-editor-aura', gameVersion: version });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '范围测试', thresholds: [1], members: [member.charId],
    rules: [
      { id: 'regen', tier: 1, when: { t: 'always' }, do: [{ t: 'rangeRegen', who: 'members', value: { n: 0.16 }, ep: { n: 0.08 } }] },
      { id: 'shelter', tier: 1, when: { t: 'always' }, do: [{ t: 'rangeShelter', who: 'members', value: { n: 0.15 } }] },
      { id: 'abn', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'randomStatus', who: 'members', p: { n: 1 }, sec: { n: 3 } }] },
      { id: 'burst', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'abnormalBurst', who: 'members', n: 2, value: { n: 30 } }] },
    ],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  const bondId = 'bond_x_sp_editor_aura_b1';
  const dir = path.join(inst.pluginsDir, p.pluginId);
  const M = JSON.stringify(member.chessId);
  const O = JSON.stringify(outsider.chessId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
// 这个文件只在插件测试（tools/plugin.mjs test）时存在，测完连同插件一起删掉
test('攻击范围内回复和庇护、随机异常状态和每秒伤害', async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const h = makeBattle({ units: [{ chessId: ${M}, row: 10, col: 5 }, { chessId: ${O}, row: 11, col: 5 }], bonds: { ${JSON.stringify(bondId)}: { active: true, tier: 1, layers: 0 } }, enemies: [{ key: 'enemy_1007_slime', time: 0 }], autoFinish: false });
  h.run(0.1);
  const mem = h.unit(${M});
  const out = h.unit(${O});
  const foe = h.enemies()[0];
  assert.ok(mem && out && foe);
  // 把另一名干员放进本盟约干员的攻击范围（原版的格子编号：行 × 21 + 列）
  mem.rangeKeySet = new Set([...(mem.rangeKeySet || []), out.tileR * 21 + out.tileC]);
  h.run(1.1);
  const regen = out.buffs.filter((x) => String(x.key).startsWith('sp-editor:regen:'));
  assert.equal(regen.length, 1, JSON.stringify(out.buffs.map((x) => x.key)));
  assert.ok(Math.abs(regen[0].mods.hpRegen - 0.16 * mem.s.atk) < 0.01, '生命回复速度 = 攻击力 × 16%');
  const shelter = out.buffs.find((x) => String(x.key).startsWith('sp-editor:shelter:'));
  assert.ok(shelter && Math.abs(shelter.mods.dmgTakenMul - 0.85) < 1e-9, '庇护 15%');
  const got = [];
  h.b.on('statusApplied', ({ unit, target, status }) => { if ((unit || target) === foe) got.push(status); });
  h.b.dealDamage({ source: mem, target: foe, amount: 1, type: 'phys' });
  assert.equal(got.length, 1, '造成伤害后随机附加一种异常状态：' + JSON.stringify(got));
  assert.ok(['stun', 'fear', 'attract', 'cold', 'palsy', 'groundbind'].includes(got[0]));
  h.b.applyStatus(foe, 'stun', { duration: 5 });
  h.b.applyStatus(foe, 'cold', { duration: 5 });
  const e0 = foe.hp;
  h.run(1.05);
  assert.ok(e0 - foe.hp >= 30 - 0.01, '两种以上异常状态时每秒受到真实伤害：' + (e0 - foe.hp));
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('积木的法术伤害提升（同一目标取最高）、法术抗性降低和隐匿失效，在原版的战斗引擎里实际跑', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const member = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible);
  let p = newProject({ id: 'it14', name: '奥术', pluginId: 'sp-editor-arcane', gameVersion: version });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '奥术测试', thresholds: [1], members: [member.charId],
    rules: [
      { id: 'vuln', tier: 1, when: { t: 'always' }, do: [{ t: 'artsVuln', who: 'members', value: { n: 0.2 }, sec: { n: 3 } }] },
      { id: 'shred', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'resShred', step: 1, floor: { n: -2 } }] },
      { id: 'reveal', tier: 1, when: { t: 'always' }, do: [{ t: 'revealStealth', who: 'members' }] },
    ],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  const bondId = 'bond_x_sp_editor_arcane_b1';
  const dir = path.join(inst.pluginsDir, p.pluginId);
  const M = JSON.stringify(member.chessId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
// 这个文件只在插件测试（tools/plugin.mjs test）时存在，测完连同插件一起删掉
test('法术伤害提升、法术抗性降低和隐匿失效', async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const h = makeBattle({ units: [{ chessId: ${M}, row: 10, col: 5 }], bonds: { ${JSON.stringify(bondId)}: { active: true, tier: 1, layers: 0 } }, enemies: [{ key: 'enemy_1007_slime', time: 0 }], autoFinish: false });
  h.run(0.1);
  const mem = h.unit(${M});
  const foe = h.enemies()[0];
  assert.ok(mem && foe);
  const find = (pre) => foe.buffs.find((x) => String(x.key).startsWith(pre));
  h.b.dealDamage({ source: mem, target: foe, amount: 1, type: 'phys' });
  assert.ok(!find('sp-editor:artsVuln:'), '物理伤害不提升');
  h.b.dealDamage({ source: mem, target: foe, amount: 1, type: 'arts' });
  const vuln = find('sp-editor:artsVuln:');
  assert.ok(vuln && Math.abs(vuln.mods.artsTakenMul - 1.2) < 1e-9 && Math.abs(vuln.timeLeft - 3) < 0.01, JSON.stringify(foe.buffs.map((x) => x.key)));
  h.b.dealDamage({ source: mem, target: foe, amount: 1, type: 'phys' });
  const shred = find('sp-editor:resShred:');
  assert.ok(shred && shred.mods.resFlat === -2, '三次伤害后降到下限 -2：' + JSON.stringify(shred && shred.mods));
  // 让本盟约干员的攻击范围覆盖整张地图，敌人获得隐匿时立即失效
  mem.rangeKeySet = new Set(Array.from({ length: 21 * 21 }, (_, i) => i));
  h.b.applyStatus(foe, 'stealth', { duration: 5 });
  h.run(0.25);
  assert.ok(find('sp-editor:reveal:') && find('sp-editor:reveal:').flags.reveal, '攻击范围内的敌人隐匿失效：' + JSON.stringify(foe.buffs.map((x) => x.key)));
  mem.rangeKeySet = new Set();
  h.run(0.25);
  assert.ok(!find('sp-editor:reveal:'), '离开范围后恢复');
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('积木的阻挡时范围真实伤害和晕眩、未阻挡时附带真实伤害，在原版的战斗引擎里实际跑', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const member = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible);
  let p = newProject({ id: 'it15', name: '阻挡', pluginId: 'sp-editor-block', gameVersion: version });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '阻挡测试', thresholds: [1], members: [member.charId],
    rules: [
      { id: 'pulse', tier: 1, when: { t: 'always' }, do: [{ t: 'blockPulse', who: 'members', every: 2, value: { n: 1.2 }, stun: { n: 0.1 }, radius: 0.8 }] },
      { id: 'rider', tier: 1, when: { t: 'always' }, do: [{ t: 'unblockedRider', who: 'members', value: { n: 0.3 } }] },
    ],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  const bondId = 'bond_x_sp_editor_block_b1';
  const dir = path.join(inst.pluginsDir, p.pluginId);
  const M = JSON.stringify(member.chessId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
// 这个文件只在插件测试（tools/plugin.mjs test）时存在，测完连同插件一起删掉
test('阻挡时范围真实伤害和晕眩、未阻挡时附带真实伤害', async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const h = makeBattle({ units: [{ chessId: ${M}, row: 10, col: 5 }], bonds: { ${JSON.stringify(bondId)}: { active: true, tier: 1, layers: 0 } }, enemies: [{ key: 'enemy_1007_slime', time: 0 }], autoFinish: false });
  h.run(0.1);
  const mem = h.unit(${M});
  const foe = h.enemies()[0];
  assert.ok(mem && foe);
  const seen = [];
  h.b.on('damaged', (c) => { if (c.target === foe && c.dmg && (c.dmg.tags || []).includes('sp-editor:kaz')) seen.push([c.source === mem, c.dmg.credit === mem || c.credit === mem, c.type, c.dmg.attackType, Math.round(c.amount)]); });
  h.b.dealDamage({ source: mem, target: foe, amount: 1, type: 'phys' });
  assert.deepEqual(seen, [[false, true, 'true', 'ADDITION', Math.round(0.3 * mem.s.atk)]], '未阻挡时普通伤害附带攻击力 30% 的无来源真实伤害：' + JSON.stringify(seen));
  seen.length = 0;
  // 让干员阻挡这名敌人，并把敌人留在干员身边
  Object.defineProperty(mem, 'blocking', { get: () => [foe], configurable: true });
  const stuns = [];
  h.b.on('statusApplied', ({ unit, target, status }) => { if ((unit || target) === foe && status === 'stun') stuns.push(status); });
  for (let i = 0; i < 21; i++) { foe.x = mem.x; foe.y = mem.y; foe.hp = 1e9; h.run(0.1); }
  assert.ok(seen.length >= 1 && seen[0][0] && seen[0][2] === 'true' && seen[0][3] === 'NORMAL', '阻挡时每 2 秒对周围造成真实伤害：' + JSON.stringify({ seen, t: h.b.time, foe: [foe.x, foe.y, foe.alive, foe.s.flags], mem: [mem.x, mem.y, mem.alive, mem.blocking.length], near: h.b.foesInRadius(mem.x, mem.y, 0.8).length }));
  assert.ok(stuns.length >= 1, '并晕眩');
  h.b.dealDamage({ source: mem, target: foe, amount: 1, type: 'phys' });
  assert.ok(!seen.some((x) => x[3] === 'ADDITION'), '阻挡时不附带');
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('积木的部署后隐匿、隐匿期间追加真实伤害和恐惧，在原版的战斗引擎里实际跑', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const member = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible);
  let p = newProject({ id: 'it16', name: '隐匿', pluginId: 'sp-editor-ambush', gameVersion: version });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '隐匿测试', thresholds: [1], members: [member.charId],
    rules: [{ id: 'ambush', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'stealthAmbush', who: 'members', sec: { n: 5 }, end: { n: 10 }, p: { n: 1 }, value: { n: 77 }, fear: { n: 3 } }] }],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  const bondId = 'bond_x_sp_editor_ambush_b1';
  const dir = path.join(inst.pluginsDir, p.pluginId);
  const M = JSON.stringify(member.chessId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
// 这个文件只在插件测试（tools/plugin.mjs test）时存在，测完连同插件一起删掉
test('部署后隐匿、隐匿期间追加真实伤害和恐惧', async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const h = makeBattle({ units: [{ chessId: ${M}, row: 10, col: 5 }], bonds: { ${JSON.stringify(bondId)}: { active: true, tier: 1, layers: 0 } }, enemies: [{ key: 'enemy_1007_slime', time: 0 }], autoFinish: false });
  h.run(0.1);
  const mem = h.unit(${M});
  const foe = h.enemies()[0];
  assert.ok(mem && foe);
  const st = mem.buffs.find((x) => String(x.key).startsWith('sp-editor:ambush:'));
  assert.ok(st && st.flags.stealth && mem.s.flags.stealth, '开场隐匿：' + JSON.stringify(mem.buffs.map((x) => x.key)));
  const seen = [];
  h.b.on('damaged', (c) => { if (c.target === foe && (c.dmg?.tags || []).includes('sp-editor:ambush')) seen.push([c.source === mem, c.type, Math.round(c.amount)]); });
  const fears = [];
  h.b.on('statusApplied', ({ unit, target, status }) => { if ((unit || target) === foe && status === 'fear') fears.push(status); });
  foe.hp = 1e9;
  h.b.dealDamage({ source: mem, target: foe, amount: 1, type: 'phys' });
  assert.deepEqual(seen, [[true, 'true', 77]], '隐匿中造成伤害后追加真实伤害：' + JSON.stringify(seen));
  assert.equal(fears.length, 1, '并恐惧');
  h.run(5.2);
  assert.ok(!mem.s.flags.stealth, '5 秒后隐匿结束');
  foe.hp = 1e9;
  h.b.dealDamage({ source: mem, target: foe, amount: 1, type: 'phys' });
  assert.equal(seen.length, 2, '脱离隐匿 10 秒内仍算');
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('官方策略加积木：选了这个策略才生效（战斗里法术抗性、每回合开始给某盟约加层），说明接上新效果，在原版里实际跑', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const member = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible);
  // 选择一个官方效果与法术抗性、层数都无关的策略，避免与新效果混淆
  const bands = inst.table(version, 'bands');
  const band = Object.keys(bands).find((id) => !/法术抗性|层/.test(String(bands[id].desc ?? '')));
  assert.ok(band, '没有合适的策略');
  const layerBond = Object.keys(inst.table(version, 'bonds'))[0];
  // 每购买 2 名某盟约的干员 +5 资金：中间买的别的盟约的干员不算（原版的购买事件里读棋子的盟约）
  const buyBond = member.bonds[0];
  const outsider = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.visible && !r.bonds.includes(buyBond));
  let p = newProject({ id: 'it10', name: '策略积木', pluginId: 'sp-editor-band', gameVersion: version });
  p = setBandAddon(p, band, { rules: [
    { id: 'res', when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'allies', stat: 'resFlat', value: { n: 17 }, dur: 'battle' }] },
    { id: 'lay', when: { t: 'roundStart' }, do: [{ t: 'layers', which: 'pick', bond: [layerBond], value: { n: 7 }, needActive: 'no' }] },
    // 弱点伤害：原版的 damageCalculate 钩子里按敌人的防御力和法术抗性改伤害类型
    { id: 'wk', when: { t: 'always' }, do: [{ t: 'weakness', who: 'allies', dur: 'battle' }] },
    { id: 'buy', when: { t: 'buy', who: 'allies' }, if: [{ t: 'memberOf', bond: [buyBond] }], do: [{ t: 'funds', value: { n: 5 } }], limit: { every: 2 } },
    // 调度中心：每回合购买的首名该盟约干员价格为 1；升级时拿走一名、下次主动刷新全换成该盟约；每回合首次售出普通干员时交换
    { id: 'first', when: { t: 'pricing' }, if: [{ t: 'memberOf', bond: [buyBond] }, { t: 'firstBuy', bond: buyBond }], do: [{ t: 'price', who: 'allies', value: { n: 1 }, set: 'set' }] },
    { id: 'take', when: { t: 'levelUp' }, do: [{ t: 'takeShop', count: 1 }] },
    { id: 'arm', when: { t: 'levelUp' }, do: [{ t: 'specialRefresh', on: 'manual', bond: buyBond, count: 6 }] },
    { id: 'swap', when: { t: 'sold', who: 'allies' }, if: [{ t: 'state', who: 'self', state: 'elite', neg: 'yes' }, { t: 'first', per: 'round' }], do: [{ t: 'swapShop' }] },
  ] });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  assert.deepEqual(built.manifest.entry, { sim: 'sim/index.js', meta: 'meta/index.js' });
  const desc = built.ops.find((o) => o.file === 'bands' && o.id === band && o.path[0] === 'desc');
  assert.ok(desc.value.startsWith(String(bands[band].desc)), desc.value);
  assert.match(desc.value, /战斗开始时，所有我方干员法术抗性\+17/);
  const dir = path.join(inst.pluginsDir, p.pluginId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
const run = process.env.SP_PLUGIN_TEST_SET ? {} : { skip: 'plugin.mjs test only' };
const BAND = ${JSON.stringify(band)};
test('策略的战斗效果', run, async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const res = {};
  const types = {};
  for (const bandId of [BAND, null]) {
    const h = makeBattle({ units: [{ chessId: ${JSON.stringify(member.chessId)}, row: 10, col: 5 }], bandId, enemies: [{ key: 'enemy_1007_slime', time: 0.2, count: 1 }] });
    h.run(1);
    const op = h.b.allyUnits.find((u) => u.kind === 'op');
    res[bandId ?? 'none'] = op.s.res;
    // 防御力很高、没有法术抗性的敌人：物理伤害改为法术伤害（在弱点伤害之后看最终的类型）
    const e = h.b.aliveEnemies()[0];
    let seen = null;
    h.b.on('damageCalculate', ({ source, dmg }) => { if (source === op) seen = dmg.type; }, { priority: -20 });
    e.s.def = 5000;
    e.s.res = 0;
    h.b.dealDamage({ source: op, target: e, amount: 100, type: 'phys' });
    types[bandId ?? 'none'] = seen;
  }
  assert.equal(Math.round(res[BAND] - res.none), 17, JSON.stringify(res));
  assert.deepEqual(types, { [BAND]: 'arts', none: 'phys' }, '弱点伤害：' + JSON.stringify(types));
});
test('策略的备战效果', run, async () => {
  const { makeMatch, give } = await import('../../../test/match/harness.js');
  const h = makeMatch({ mode: 'solo', fake: true, seed: 3 }).start();
  try {
    h.toPrep(1, { band: BAND });
    const ps = h.ps('p_0');
    const layers = () => ps.bondsView()[${JSON.stringify(layerBond)}]?.layers ?? 0;
    const gain = {};
    for (const bandId of [BAND, null]) {
      ps.bandId = bandId;
      const l0 = layers();
      h.m.dispatch(ps, 'onRoundStart', { round: 2 });
      gain[bandId ?? 'none'] = layers() - l0;
    }
    assert.equal(gain[BAND] - gain.none, 7, '选了策略才 +7 层：' + JSON.stringify(gain));
    ps.bandId = BAND;
    const price = (id) => ps.priceOf({ kind: 'chess', id, basePrice: 3 });
    assert.deepEqual([price(${JSON.stringify(member.chessId)}), price(${JSON.stringify(outsider.chessId)})], [1, 3], '本回合第一名该盟约干员的价格为 1');
    const f0 = ps.funds;
    ps.hand.fill(null);
    for (const id of [${JSON.stringify(member.chessId)}, ${JSON.stringify(outsider.chessId)}, ${JSON.stringify(member.chessId)}]) {
      const piece = give(h.m, ps, id, 'hand');
      h.m.dispatch(ps, 'onBuy', { piece, price: 0, kind: 'chess' });
    }
    assert.equal(ps.funds - f0, 5, '第 2 名该盟约的干员时 +5 资金，中间的不算');
    assert.equal(price(${JSON.stringify(member.chessId)}), 3, '买过之后照常');
    // 升级：拿走调度中心的一名干员（那一格空出），记下一次特殊刷新
    const inHand = () => ps.hand.filter(Boolean).length;
    const h0 = inHand();
    h.m.dispatch(ps, 'onLevelUp', { level: 2 });
    assert.equal(inHand() - h0, 1, '拿走一名');
    assert.ok(ps.shop.specialRefreshCharges >= 1, '刷新按钮显示特殊刷新');
    ps.funds = 99;
    ps.refresh();
    const bondsOf = (id) => ps.gd.chess(id)?.bonds ?? [];
    const shown = ps.shop.slots.filter((s) => s && s.kind === 'chess' && !s.sold);
    assert.ok(shown.length && shown.every((s) => bondsOf(s.id).includes(${JSON.stringify(buyBond)})), JSON.stringify(shown));
    assert.equal(ps.shop.specialRefresh, true);
    // 售出普通干员：与调度中心随机一名交换，不获得资金；同一回合第二次照常
    const sold = give(h.m, ps, ${JSON.stringify(member.chessId)}, 'hand');
    const ev = { piece: sold, gain: 1 };
    h.m.dispatch(ps, 'onSold', ev);
    assert.equal(ev.gain, 0);
    assert.ok(ps.shop.slots.some((s) => s && s.id === ${JSON.stringify(member.chessId)} && !s.sold), '售出的干员进了调度中心');
    const ev2 = { piece: give(h.m, ps, ${JSON.stringify(member.chessId)}, 'hand'), gain: 1 };
    h.m.dispatch(ps, 'onSold', ev2);
    assert.equal(ev2.gain, 1);
  } finally { h.m.dispose(); }
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 2/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('积木放的召唤物和盟约放的一样：带技能、攻击倍率、自己的弹药条（策略），随层数成长（盟约积木），在原版里实际跑', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !v.dir.replace(/\/$/, ''))?.id ?? inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const member = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1 && r.visible);
  const bands = inst.table(version, 'bands');
  const band = Object.keys(bands).find((id) => !/召唤/.test(String(bands[id].desc ?? '')));
  const bond = Object.keys(inst.table(version, 'bonds'))[0];
  let p = newProject({ id: 'it11', name: '积木召唤物', pluginId: 'sp-editor-kit', gameVersion: version });
  const s = addSummon(p, {});
  p = updateSummon(s.project, s.summon.key, {
    name: '和面机', style: 'line', stats: { atk: 500, bat: 0.5 }, atkScale: 2,
    skill: { name: '打发', kind: 'ammo', spCost: 5, spPerSec: 1, ammo: 5, perAttack: 5, atkPct: 0, bat: 0.8, attack: 'normal', scale: 5, trigger: 'self' },
  });
  const key = s.summon.key;
  // 策略：战斗开始时出现 1 台；每 2 秒为其补充 10 发（进入其自身的弹药条）
  p = setBandAddon(p, band, { rules: [
    { id: 'a', when: { t: 'battleStart' }, do: [{ t: 'summon', token: key, count: 1, place: 'near' }] },
    { id: 'b', when: { t: 'every', sec: 2 }, do: [{ t: 'refill', who: 'summons', token: key, value: { n: 10 } }] },
  ] });
  // 官方盟约第 1 档：“周围出现”由通用解释器执行，每层攻击力 +2%
  p = setAddon(p, bond, { dropTiers: [], rules: [{ id: 'c', tier: 1, when: { t: 'battleStart' }, do: [{ t: 'summon', token: key, count: 1, place: 'around', atkPerLayer: 0.02 }] }] });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  const sim = built.files['sim/index.js'];
  const token = summonRecordId(p.pluginId, key);
  assert.match(sim, new RegExp(`"${token}": \\{`), '积木放的召唤物的 kit 带进了脚本');
  const dir = path.join(inst.pluginsDir, p.pluginId);
  writeTo(dir, {
    ...built.files,
    'test/editor.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
const run = process.env.SP_PLUGIN_TEST_SET ? {} : { skip: 'plugin.mjs test only' };
const TOKEN = ${JSON.stringify(token)};
const BAND = ${JSON.stringify(band)};
const BOND = ${JSON.stringify(bond)};
// 两路敌人沿第 10、11 行从右向左移动（召唤物出现在半场中间附近），血量高、速度慢
const lane = (r, t) => ({ key: 'enemy_1007_slime', time: t, count: 150, interval: 0.6, mods: { hpMul: 20, speedMul: 0.5 }, route: { motion: 'WALK', start: [r, 10], end: [r, 2], checkpoints: [] } });
const enemies = [lane(10, 0.5), lane(11, 0.7)];
test('策略放的召唤物：技能、攻击倍率、弹药条', run, async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const h = makeBattle({ units: [{ chessId: ${JSON.stringify(member.chessId)}, row: 10, col: 5 }], bandId: BAND, enemies, autoFinish: false, timeLimit: 200 });
  const ratios = [];
  const starts = [];
  h.b.on('skillStart', ({ unit, skill }) => { if (unit.defId === TOKEN) starts.push(skill.ammoLeft); });
  h.b.on('hit', (c) => { if (c.source?.defId === TOKEN && c.dmg) ratios.push(Math.round((c.dmg.amount / c.source.s.atk) * 1000) / 1000); });
  h.run(0.2);
  assert.equal(h.b.allyUnits.filter((u) => u.defId === TOKEN).length, 1);
  h.run(60);
  const tk = h.b.allyUnits.find((u) => u.defId === TOKEN);
  const dbg = JSON.stringify({ t: h.b.time, fin: h.b.finished, tok: tk && [tk.tileR, tk.tileC, tk.alive, tk.s.atk, !!tk.skill], en: h.b.enemies.length, alive: h.b.enemies.filter((e) => e.alive).length, starts });
  assert.ok(ratios.filter((x) => x === 2).length >= 3, '普通攻击 200%：' + ratios.slice(0, 12) + ' ' + dbg);
  assert.ok(ratios.filter((x) => x === 5).length >= 3, '技能 500%：' + ratios.slice(0, 12));
  // 每次开启装填 5 发 = 攻击 1 次；补入弹药条的弹药使其一次可以攻击多次
  assert.ok(starts.some((n) => n >= 2), '弹药条：' + JSON.stringify(starts));
});
test('盟约积木放的召唤物：随层数成长', run, async () => {
  const { makeBattle } = await import('../../../test/helpers/battleHarness.js');
  const h = makeBattle({ units: [{ chessId: ${JSON.stringify(member.chessId)}, row: 10, col: 5 }], bonds: { [BOND]: { active: true, tier: 1, layers: 10 } }, enemies, autoFinish: false, timeLimit: 200 });
  h.run(0.2);
  const tok = h.b.allyUnits.find((u) => u.defId === TOKEN);
  assert.ok(tok, '出场了');
  const L = h.b.effectiveBondLayers('p1', BOND);
  assert.ok(L >= 10);
  assert.ok(Math.abs(tok.s.atk - 500 * (1 + 0.02 * L)) < 1e-6, 'atk ' + tok.s.atk + ' L ' + L);
});
`,
  });
  try {
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = execFileSync(process.execPath, ['tools/plugin.mjs', 'test', p.pluginId], { cwd: inst.root, encoding: 'utf8', timeout: 180_000 });
    assert.match(out, /pass 2/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('自动试一下：拉特兰（第三期下半）每一档、策略的新效果、积木写的特质，在原版里各打几场，结果写成白话，试完不留插件', { skip, timeout: 600_000 }, async () => {
  const { Trial, TRIAL_ID } = await import('../src/server/trial.js');
  const { lateranoCase } = await import('./laterano-case.mjs');
  const inst = await openInstall(GAME);
  const version = 'act3autochess@V3_1_1';
  if (!inst.versions.some((v) => v.id === version)) return;
  const c = lateranoCase(inst, version, 'sp-editor-x');
  let p = c.project;
  const band = Object.keys(inst.table(version, 'bands'))[0];
  p = setBandAddon(p, band, { rules: [
    { id: 'r', when: { t: 'battleStart' }, do: [{ t: 'buff', who: 'allies', stat: 'resFlat', value: { n: 17 } }] },
    { id: 'f', when: { t: 'roundStart' }, do: [{ t: 'funds', value: { n: 3 } }] },
    { id: 's', when: { t: 'battleStart' }, do: [{ t: 'summon', token: p.summons.find((x) => x.name === '冰淇淋机').key, count: 1, place: 'near' }] },
  ] });
  const op = Object.values(inst.table(version, 'chess')).find((r) => isShopRecord(r) && r.tier === 2);
  p = setTrait(p, op.charId, { rules: [{ id: 'g', when: { t: 'gain', who: 'self' }, do: [{ t: 'funds', value: { n: 5 } }] }] });
  const t = new Trial({ install: () => inst });
  t.start(p);
  while (t.info().status === 'running') await new Promise((r) => setTimeout(r, 200));
  const info = t.info();
  assert.equal(info.status, 'done', info.error);
  assert.match(info.steps.find((s) => s.key === 'battle').note, /^\d+ 场$/);
  assert.match(info.steps.find((s) => s.key === 'prep').note, /^\d+ 次$/);
  assert.deepEqual(info.steps.map((s) => s.state), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
  const text = (title) => info.results.find((r) => r.title.includes(title))?.parts.flatMap((x) => x.lines.map((l) => `${x.side}|${x.label}|${l.level}|${l.text}`)).join('\n') ?? '';
  const lat = text('拉特兰');
  assert.match(lat, /battle\|第 1 档（3 人）\|ok\|召唤物“冰淇淋机”出场 1 个/, lat);
  assert.match(lat, /battle\|第 2 档（6 人）\|ok\|召唤物“信仰和面机”出场 2 个/, lat);
  assert.match(lat, /battle\|第 1 档（3 人）\|ok\|弹药型技能开启时的弹药平均/, lat);
  const bandText = text('策略');
  assert.match(bandText, /battle\|选了这个策略\|ok\|上场干员的法术抗性平均 0 → 17/, bandText);
  assert.match(bandText, /prep\|选了这个策略\|ok\|回合开始时资金 \+3/, bandText);
  assert.match(bandText, /battle\|选了这个策略\|ok\|召唤物“冰淇淋机”出场 1 个/, bandText);
  assert.match(text(op.name), /prep\|获得这名干员、放上场\|ok\|获得这名干员时资金 \+5/, text(op.name));
  assert.equal(fs.existsSync(path.join(inst.pluginsDir, TRIAL_ID)), false, '试用插件删掉了');
});

test('启动和停止原版游戏服务器（开启沙箱脚本）', { skip, timeout: 150_000 }, async () => {
  const { GameServer, probeGame } = await import('../src/server/gameServer.js');
  const port = 3900 + Math.floor(Math.random() * 90);
  // 启动游戏时不运行原版的准备步骤（CI 中的原版为源码，没有素材也可以启动）
  const game = new GameServer({ port });
  assert.equal((await game.start(GAME)).status, 'starting');
  await game.settled;
  const info = game.info();
  try {
    assert.equal(info.status, 'running', `${info.error}\n${info.log.join('\n')}`);
    const health = await probeGame(port);
    assert.ok(health?.app);
    // 第二个编辑器发现端口上已有原版运行时，不再另行启动
    const other = new GameServer({ port });
    assert.equal((await other.start(GAME)).status, 'external');
    assert.equal(other.child, null);
  } finally {
    await game.stop();
  }
  assert.equal(game.status, 'stopped');
  assert.equal(await probeGame(port), null);
});

test('拉特兰测试用例在没有拉特兰的一期（第三期下半）：拉特兰干员加进商店，新建拉特兰盟约（开技能弹药 +5%、每层 +1.5%；6 人档信仰和面机），原版检查和战斗', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.versions.find((v) => !inst.table(v.id, 'bonds').lateranoShip && v.id.startsWith('act3'))?.id;
  assert.ok(version, '这份原版里没有不带拉特兰的第三期');
  const chess = inst.table(version, 'chess');
  // 其他版本商店中属于拉特兰的干员
  const latIds = new Set();
  for (const v of inst.versions) for (const r of Object.values(inst.table(v.id, 'chess'))) if (isShopRecord(r) && (r.bonds ?? []).includes('lateranoShip')) latIds.add(r.charId);
  const inShop = (c) => Object.values(chess).some((r) => isShopRecord(r) && r.charId === c);
  const pool = new Set(inst.table(version, 'backups').diy.ownedPool);
  const toAdd = [...latIds].filter((c) => !inShop(c));
  assert.ok(toAdd.length >= 4, '第三期商店里缺的拉特兰干员：' + toAdd.length);
  let p = newProject({ id: 'it7', name: '拉特兰（第三期）', pluginId: 'sp-editor-lat3', gameVersion: version });
  const official = { inShop, inPool: (c) => pool.has(c) };
  // 加入商店，同时从自选中移除；再撤下一名商店干员、关闭一名自选干员（只验证能否导出）
  const someShop = Object.values(chess).find((r) => isShopRecord(r) && !latIds.has(r.charId)).charId;
  const someDiy = [...pool].find((c) => !latIds.has(c));
  p = setRoster(p, { shop: { ...Object.fromEntries(toAdd.map((c) => [c, true])), [someShop]: false }, diy: { ...Object.fromEntries(toAdd.filter((c) => pool.has(c)).map((c) => [c, false])), [someDiy]: false } }, official);
  const { tableOf, roster } = projectTables(p, inst);
  assert.deepEqual(roster.problems, []);
  const eff = tableOf('chess');
  const members = [...latIds].filter((c) => Object.values(eff).some((r) => isShopRecord(r) && r.charId === c));
  assert.ok(members.length >= 6, '商店里的拉特兰干员：' + members.length);
  const s = addSummon(p, {});
  p = updateSummon(s.project, s.summon.key, {
    name: '信仰和面机', style: 'line', stats: { atk: 500, bat: 0.5 }, atkScale: 2, look: { ref: 'token_10009_weedy_cannon' },
    skill: { name: '打发', kind: 'ammo', spCost: 50, spPerSec: 1, ammo: 5, perAttack: 5, atkPct: 1.5, bat: 0.8, attack: 'pierce', scale: 5, trigger: 'members' },
  });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '拉特兰', thresholds: [3, 6], members, icon: { ref: 'lateranoShip' },
    effects: [
      { tier: 1, kind: 'ammoGain', base: 0.05, perLayer: 0.015 },
      { tier: 2, kind: 'summon', summon: s.summon.key, count: 2, place: 'left', atkPerLayer: 0.02, aspdPerLayer: 1 },
      { tier: 2, kind: 'ammoSummon', summon: s.summon.key, ammo: 5, sp: 1 },
      { tier: 2, kind: 'ammoAtk', value: 0.03, cap: 0 },
    ],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  assert.equal(built.manifest.class, 'script');
  assert.ok(built.manifest.permissions.includes('data.add'));
  const bondId = 'bond_x_sp_editor_lat3_' + b.bond.key;
  const token = summonRecordId(p.pluginId, s.summon.key);
  // 战斗中使用 6 名：新加入商店的棋子 id
  const six = members.slice(0, 6).map((c) => (toAdd.includes(c) ? rosterChessIds(p.pluginId, c).normal : Object.values(chess).find((r) => isShopRecord(r) && r.charId === c).chessId));
  const dir = path.join(inst.pluginsDir, p.pluginId);
  writeTo(dir, built.files);
  const editorTest = `import { test } from 'node:test';
import assert from 'node:assert/strict';
const BOND = ${JSON.stringify(bondId)};
const TOKEN = ${JSON.stringify(token)};
const SIX = ${JSON.stringify(six)};
test('第三期的拉特兰', async () => {
  const { makeBattle } = await import(${JSON.stringify(pathToFileURL(path.join(inst.root, 'test/helpers/battleHarness.js')).href)});
  const battle = (tier) => makeBattle({
    units: SIX.map((c, i) => ({ chessId: c, row: 9 + (i % 3), col: 5 + Math.floor(i / 3) })),
    bonds: tier ? { [BOND]: { active: true, tier, layers: 10 } } : {},
    autoFinish: false, timeLimit: 200,
    enemies: [{ key: 'enemy_1007_slime', time: 0.5, count: 150, interval: 0.6 }],
  });
  /** 每名干员第一次开启弹药型技能时的弹药（在所有开启技能的效果之后统计） */
  const firstAmmo = (h) => {
    const seen = new Map();
    h.b.on('skillStart', ({ unit, skill }) => { if (unit.kind === 'op' && skill?.kind === 'ammo' && !seen.has(unit.defId)) seen.set(unit.defId, skill.ammoLeft); }, { priority: -100 });
    return seen;
  };
  const off = battle(0);
  const base = firstAmmo(off);
  off.run(60);
  const on = battle(1);
  const more = firstAmmo(on);
  on.run(60);
  const L = on.b.effectiveBondLayers('p1', BOND);
  assert.ok(L >= 10, 'layers ' + L);
  const both = [...base.keys()].filter((k) => more.has(k));
  assert.ok(both.length >= 1, '有弹药型技能的拉特兰干员开了技能：' + JSON.stringify([...base]));
  for (const k of both) assert.equal(more.get(k), Math.max(base.get(k), Math.floor(base.get(k) * (1 + 0.05 + 0.015 * L) + 1e-9)), k + ' 的弹药');
  assert.ok(both.some((k) => more.get(k) > base.get(k)), '弹药量提升了');
  assert.equal(on.b.allyUnits.filter((u) => u.defId === TOKEN).length, 0, '3 人档没有召唤物');
  const six = battle(2);
  six.run(0.2);
  assert.deepEqual(six.b.allyUnits.filter((u) => u.defId === TOKEN).map((u) => [u.tileR, u.tileC]).sort(), [[10, 1], [11, 1]]);
  six.run(60);
  six.invariants();
});
`;
  try {
    const result = await validatePlugin(inst.root, dir, { version });
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = runWithPlugin(inst.root, p.pluginId, editorTest, version);
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('拉特兰测试用例在每一期实际打几个回合：商店里买到放回的干员，特质生效，盟约第一档、第二档解锁，召唤物出场、开技能弹药量提升', { skip, timeout: 1_500_000 }, async () => {
  const { lateranoCase } = await import('./laterano-case.mjs');
  const inst = await openInstall(GAME);
  for (const v of inst.versions) {
    const c = lateranoCase(inst, v.id, 'sp-editor-lat-play');
    const built = buildPlugin(c.project, inst);
    assert.deepEqual(built.problems, [], v.label);
    const dir = path.join(inst.pluginsDir, c.project.pluginId);
    writeTo(dir, built.files);
    const play = `import { test } from 'node:test';
import assert from 'node:assert/strict';
const C = ${JSON.stringify({ bond: c.bondId, pieces: c.pieces, added: c.added, tokens: c.tokens, ammo: c.ammo, official: c.official, tiers: c.tiers, mode: soloMode(inst, v.id), label: v.label })};
test('打几个回合', async () => {
  const { makeMatch, legalTileFor } = await import(HARNESS);
  const P = C.pieces.slice(0, 6);
  // 第三期的单人规程每局随机关闭一些盟约：更换种子，直到用到的干员都可用
  let h = null;
  for (let seed = 1; seed <= 300 && !h; seed++) {
    const t = makeMatch({ mode: 'solo', seed, modeId: C.mode }).start();
    if (C.pieces.some((id) => t.m.chessExcluded(t.m.gd.chess(id)))) t.m.dispose();
    else h = t;
  }
  assert.ok(h, '找不到这些干员都能用的一局');
  const m = h.m;
  try {
    h.toPrep(1, { band: m.gd.bandIds()[0] });
    const ps = h.ps('p_0');
    const gd = m.gd;
    const fullLp = ps.lp;
    ps.bandId = null; // 策略也会加层、修改弹药：关闭，只看插件的效果
    ps.deployCapMin = 9;
    // 每场实际战斗：记录召唤物，以及开启弹药型技能前后的弹药
    const battles = [];
    const newBattle = m.newBattle;
    m.newBattle = function (opts, o = {}) {
      const b = newBattle.call(this, opts, o);
      if (o.preview || typeof b?.on !== 'function') return b;
      const rec = { round: m.round, tokens: {}, firstTiles: {}, ammo: [], tokenSkills: 0 };
      Object.defineProperty(rec, 'b', { value: b, enumerable: false });
      battles.push(rec);
      const before = new Map();
      const look = () => {
        const n = {};
        for (const u of b.allyUnits ?? []) if (u.kind === 'token') {
          n[u.defId] = (n[u.defId] ?? 0) + 1;
          (rec.firstTiles[u.defId] ??= new Set()).add(u.tileR + ',' + u.tileC);
        }
        for (const [k, x] of Object.entries(n)) rec.tokens[k] = Math.max(rec.tokens[k] ?? 0, x);
      };
      rec.done = look; // 战斗结束后再检查一次场上（召唤物不会移动）
      b.on('skillStart', ({ unit, skill }) => { look(); if (skill?.kind === 'ammo') before.set(unit, skill.ammoLeft); }, { priority: 1000 });
      b.on('skillStart', ({ unit, skill }) => {
        if (unit.kind === 'token' && unit.defId === C.tokens.mixer) rec.tokenSkills++;
        if (unit.kind !== 'op' || skill?.kind !== 'ammo' || !before.has(unit)) return;
        rec.ammo.push({ id: unit.defId, before: before.get(unit), after: skill.ammoLeft, L: b.effectiveBondLayers(unit.ownerId, C.bond) });
      }, { priority: -1000 });
      return b;
    };
    const layers = () => ps.bondsView()[C.bond]?.layers ?? 0;
    const place = (piece) => {
      const at = legalTileFor(m, ps, piece.id);
      assert.ok(at, '棋盘上没有地方放 ' + piece.id);
      const r = ps.move(piece.uid, { area: 'board', row: at[0], col: at[1] });
      assert.notEqual(r?.ok, false, '放不上场：' + JSON.stringify(r));
    };
    const toBattle = (round) => {
      // 只看插件的效果，不看胜负：每回合把生命值补满（召唤物在地图外，不再替干员阻挡敌人，单人局可能几回合就失败）
      ps.lp = Math.max(ps.lp, fullLp);
      h.toPrep(round + 1, { band: m.gd.bandIds()[0] });
      ps.bandId = null;
      for (const b of battles) b.done();
    };

    // 改了商店阶级的干员：游戏按新阶级计算——普通和精锐都是该阶，卡池中排在该阶，售价与同阶的官方干员相同
    assert.ok(C.tiers.length >= 1, '测试用例里没有改商店阶级');
    for (const t of C.tiers) {
      assert.equal(gd.tierOf(t.normal), t.tier, t.normal + ' 的阶级');
      assert.equal(gd.tierOf(t.elite), t.tier, t.elite + ' 的阶级');
      if (m.pool.has(t.normal)) assert.equal(m.pool.entries.get(t.normal).tier, t.tier, '卡池里的阶级');
      const peers = gd.visibleChess.filter((id) => gd.tierOf(id) === t.tier && !C.tiers.some((x) => x.normal === id));
      assert.ok(peers.length, '这一期没有 ' + t.tier + ' 阶干员');
      const prices = new Set(peers.map((id) => gd.chessPrice(id)));
      assert.ok(prices.has(gd.chessPrice(t.normal)), t.normal + ' 售价 ' + gd.chessPrice(t.normal) + '，同阶的是 ' + [...prices]);
      const sells = new Set(peers.map((id) => gd.sellPrice(gd.goldenIdOf(id))));
      assert.ok(sells.has(gd.sellPrice(t.elite)), t.elite + ' 出售价 ' + gd.sellPrice(t.elite) + '，同阶的是 ' + [...sells]);
    }

    // ---- 第 1 回合 ----
    ps.funds = 9999;
    for (let i = 0; i < 10; i++) ps.levelUp?.();
    // 放回商店的干员：可以在商店中刷出并购买
    if (C.added.length) {
      let bought = null;
      for (let i = 0; i < 400 && !bought; i++) {
        const idx = ps.shop.slots.findIndex((s) => s && !s.sold && C.added.includes(s.id));
        if (idx >= 0) {
          const r = ps.buy(idx);
          assert.notEqual(r?.ok, false, '买不到：' + JSON.stringify(r));
          bought = ps.shop.slots[idx].id;
        } else {
          ps.funds = 9999;
          ps.refresh();
        }
      }
      assert.ok(bought, '刷了 400 次商店也没刷出放回商店的拉特兰干员');
      ps.funds = 9999;
    }
    // 获得时（自定义）：+7 资金；获得时（参照官方）：盟约层数 +3
    const owned = (id) => ps.allChess().find((x) => x.kind === 'chess' && gd.baseIdOf(x.id) === gd.baseIdOf(id));
    let f0 = ps.funds;
    if (!owned(P[0])) ps.acquireChess(P[0], { source: 'grant' });
    else ps.acquireChess(P[0], { source: 'grant' }); // 第一名就是刚购买的干员：再获得一份也会触发
    assert.equal(ps.funds - f0, 7, '获得时 +7 资金');
    const l0 = layers();
    ps.acquireChess(P[1], { source: 'grant' });
    assert.ok(layers() - l0 >= 3, '获得时 层数 +3：' + (layers() - l0));
    for (const id of P.slice(2)) if (!owned(id)) ps.acquireChess(id, { source: 'grant' });
    // 三名上场：第一档
    for (const id of P.slice(0, 3)) place(owned(id));
    assert.equal(ps.bonds[C.bond]?.active, true, '三名成员上场后盟约激活');
    assert.equal(ps.bonds[C.bond]?.tier, 1);
    const beforeEnd = layers();
    toBattle(1);

    // ---- 第 2 回合 ----
    const r1 = battles.find((b) => b.round === 1);
    assert.ok(r1, '第 1 回合没有打仗');
    assert.ok((r1.tokens[C.tokens.ice] ?? 0) >= 1, '第一档：冰淇淋机出场 ' + JSON.stringify(r1.tokens));
    assert.equal(r1.tokens[C.tokens.mixer] ?? 0, 0, '第一档没有信仰和面机');
    // 休整期结束时（参照官方）：在场且盟约已激活，+5 层
    assert.ok(layers() - beforeEnd >= 5, '休整期结束时 +5 层：' + (layers() - beforeEnd));
    ps.funds = 9999;
    for (const id of P.slice(3)) place(owned(id));
    assert.equal(ps.bonds[C.bond]?.tier, 2, '六名成员上场：第二档');
    toBattle(2);

    // ---- 第 3 回合 ----
    const r2 = battles.find((b) => b.round === 2);
    assert.equal(r2.tokens[C.tokens.mixer], 2, '第二档：两架信仰和面机 ' + JSON.stringify(r2.tokens));
    // “最左侧一列的中间几排”：远程召唤物只能站在高台上，实际地图最左侧一列常常没有高台，此时使用最左侧可站立的高台
    const R = r2.b.rect;
    for (const t of r2.firstTiles[C.tokens.mixer]) assert.ok(Number(t.split(',')[1]) <= (R.c0 + R.c1) / 2, '信仰和面机在左半边：' + t);
    toBattle(3);
    // 继续运行几回合，直到拉特兰干员开启过弹药型技能、信仰和面机开启过“打发”（最多到第 8 回合）
    const enough = () => battles.some((b) => b.ammo.length) && battles.some((b) => b.tokenSkills > 0);
    for (let r = 4; r <= 8 && !enough() && ps.alive; r++) toBattle(r);
    assert.ok(battles.some((b) => b.round >= 2 && b.tokenSkills > 0), '信仰和面机开了技能“打发” ' + JSON.stringify(battles.map((b) => [b.round, b.tokens, b.tokenSkills, b.ammo.length])));
    for (const b of battles.filter((x) => x.round >= 2)) assert.equal(b.tokens[C.tokens.mixer], 2, '第 ' + b.round + ' 回合也有两架信仰和面机');

    // 开启弹药型技能：弹药量按盟约层数提升（所有开启技能的记录）
    const ammo = battles.flatMap((b) => b.ammo);
    assert.ok(ammo.length >= 1, '八个回合里没有拉特兰干员开弹药型技能');
    for (const a of ammo) assert.equal(a.after, Math.max(a.before, Math.floor(a.before * (1 + C.ammo.base + C.ammo.perLayer * a.L) + 1e-9)), JSON.stringify(a));
    assert.ok(ammo.some((a) => a.after > a.before), '弹药量提升了 ' + JSON.stringify(ammo));
    assert.equal(ps.alive, true);
    assert.deepEqual(h.logs.error, [], '对局里有报错');
    h.invariants();
  } finally { m.dispose(); }
});
`;
    try {
      const result = await validatePlugin(inst.root, dir, { version: v.id });
      assert.equal(result.ok, true, `${v.label}：${JSON.stringify(result.problems, null, 2)}`);
      const out = runWithPlugin(inst.root, c.project.pluginId, play, v.id);
      assert.match(out, /pass 1/, `${v.label}：${out}`);
    } catch (err) {
      err.message = `${v.label}：${err.message}`;
      throw err;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('全干员：第三期里把只有别的期才有的干员放进自选（补自选资料）、把只有自选资料的干员加进商店，原版检查，对局里真的上场', { skip, timeout: 300_000 }, async () => {
  const { shopSource, diyAliases } = await import('../src/server/exporter.js');
  const inst = await openInstall(GAME);
  const version = inst.versions.map((v) => v.id).find((id) => inst.table(id, 'config').version?.family === 'regulation') ?? inst.versions.at(-1).id;
  const chess = inst.table(version, 'chess');
  const backups = inst.table(version, 'backups');
  const inShop = (c) => Object.values(chess).some((r) => isShopRecord(r) && r.charId === c);
  const pool = new Set(backups.diy.ownedPool);
  const sourceOf = shopSource(inst, version);
  const summons = (f) => (f?.tokens?.length ?? 0) > 0 || (f?.skills ?? []).some((s) => s.overrideTokenKey) || (f?.talents ?? []).some((t) => t?.tokenKey);
  // 放入自选：该版本既不在商店中，也没有自选资料；其他版本的商店中有，且不召唤单位（例如隐现）
  const toDiy = ['char_498_inside', ...inst.versions.flatMap((v) => Object.values(inst.table(v.id, 'chess')).filter(isShopRecord).map((r) => r.charId))]
    .find((c) => !inShop(c) && !backups.units[c] && sourceOf(c) && !summons(sourceOf(c).normal) && !(sourceOf(c).normal.tokens ?? []).length);
  // 加入商店：所有版本的商店中都没有，只有该版本的自选资料，且不召唤单位
  const toShop = [...pool].find((c) => !inShop(c) && !sourceOf(c) && Object.values(backups.units[c].forms).every((f) => !summons(f)));
  assert.ok(toDiy && toShop, `找不到合适的干员：${toDiy} ${toShop}`);
  let p = newProject({ id: 'it9', name: '全干员', pluginId: 'sp-editor-all', gameVersion: version });
  p = setRoster(p, { diy: { [toDiy]: true }, shop: { [toShop]: true } }, { inShop, inPool: (c) => pool.has(c) });
  // 这名自选干员也加入一个新盟约（导出时成员名单中替换为插件中的 id）
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, { name: '全干员', thresholds: [1], diyMembers: [toDiy], effects: [{ tier: 1, kind: 'stat', stat: 'atk', value: 0.1 }] });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  const alias = diyAliases(p, inst)[toDiy];
  assert.match(alias, /^char_x_sp_editor_all_/);
  const ops = JSON.parse(built.files['data/patch.json']).ops;
  // 该干员在新盟约中，需要挂上盟约效果：先写一条最简的新干员记录（带特质），再整份替换为补全的资料
  assert.ok(ops.some((o) => o.op === 'set' && o.path.join('.') === `units.${alias}` && o.value.charId === alias), '补的自选资料用插件里的 id');
  assert.ok(JSON.parse(built.files['data/records.json']).entries.some((r) => r.op === 1 && r.charId === alias && r.as === 'diy'), '带特质的最简记录');
  assert.ok(ops.some((o) => o.op === 'append' && o.path.join('.') === `diy.operators.${alias}.bonds`), '新盟约的自选成员用插件里的 id');
  const ids = rosterChessIds(p.pluginId, toShop);
  const bondId = 'bond_x_sp_editor_all_' + b.bond.key;
  const name = sourceOf(toDiy).normal.name;
  const dir = path.join(inst.pluginsDir, p.pluginId);
  writeTo(dir, built.files);
  const play = `import { test } from 'node:test';
import assert from 'node:assert/strict';
const ALIAS = ${JSON.stringify(alias)};
const NAME = ${JSON.stringify(name)};
const SHOP = ${JSON.stringify(ids.normal)};
const BOND = ${JSON.stringify(bondId)};
test('自选和商店', async () => {
  const { makeMatch, legalTileFor } = await import(HARNESS);
  const h = makeMatch({ mode: 'solo', seed: 3, modeId: ${JSON.stringify(soloMode(inst, version))} }).start();
  const m = h.m;
  try {
    h.toPrep(1, { band: m.gd.bandIds()[0] });
    const ps = h.ps('p_0');
    ps.funds = 9999;
    for (let i = 0; i < 10; i++) ps.levelUp?.();
    const slot = Object.keys(m.gd.raw.backups.diy.slots)[0];
    assert.ok(m.gd.raw.backups.diy.ownedPool.includes(ALIAS), '自选池里有');
    assert.equal(ps.setDiy({ [slot]: { charId: ALIAS, skillIndex: 0, uniEquipId: null } }, { kitted: [ALIAS] }), true);
    ps.initDiyStock(new Set());
    ps.recompute();
    const rec = ps.gd.chess(slot);
    assert.deepEqual([rec.charId, rec.name], [ALIAS, NAME]);
    assert.ok(rec.bonds.includes(BOND), '自选的这名在新盟约里：' + rec.bonds);
    const place = (id) => {
      const p = ps.acquireChess(id, { source: 'buy' });
      assert.ok(p, '拿不到 ' + id);
      const t = legalTileFor(m, ps, p.id);
      assert.ok(t, '没地方放 ' + id);
      assert.deepEqual(m.handle(ps.playerId, { t: 'g.move', uid: p.uid, to: { area: 'board', row: t[0], col: t[1] } }), { ok: true });
      return p;
    };
    place(slot);
    // 该局随机禁用的盟约可能正好是它的核心盟约（原版规则），测试中不禁用
    m.chessExcluded = () => false;
    place(SHOP);
    assert.ok(ps.bonds[BOND]?.active, '新盟约激活了');
    h.toPrep(2, { band: m.gd.bandIds()[0] });
    assert.deepEqual(h.logs.error, [], '对局里有报错');
    h.invariants();
  } finally { m.dispose(); }
});
`;
  try {
    const result = await validatePlugin(inst.root, dir, { version });
    assert.equal(result.ok, true, JSON.stringify(result.problems, null, 2));
    const out = runWithPlugin(inst.root, p.pluginId, play, version);
    assert.match(out, /pass 1/, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
