// 用真实的原版检查导出的插件。需要环境变量 SP_GAME_DIR 指向一份装好依赖的原版（CI 会自动准备），没有时跳过。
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
import { addBond, updateBond } from '../src/core/bonds.js';
import { addSummon, updateSummon, summonRecordId } from '../src/core/summons.js';
import { execFileSync } from 'node:child_process';
import { literalMentions } from '../src/core/desc.js';

const GAME = process.env.SP_GAME_DIR;
const skip = GAME ? false : '没有设置 SP_GAME_DIR';

function writeTo(dir, files) {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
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
    // 作者、许可证、反馈地址也要过原版的清单检查
    p = { ...p, authors: ['小明', 'xiaohong'], license: 'CC-BY-NC-4.0', homepage: 'https://example.com/me' };
    const built = buildPlugin(p, inst);
    assert.deepEqual(built.problems, [], version);
    assert.ok(built.ops.length >= 6, `${version}：${built.ops.length} 条操作`);
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-it-')), p.pluginId);
    writeTo(dir, built.files);
    const result = await validatePlugin(inst.root, dir);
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
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, `${version}：${JSON.stringify(result.problems, null, 2)}`);
  }
});

test('新召唤物：6 档时战斗开始出现、刮寒风（原版检查通过，并在原版的战斗引擎里实际跑一场）', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  // 原版的 `tools/plugin.mjs test` 用根目录 data/ 的游戏版本跑战斗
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
  // 放进原版的 plugins/，加一个只在这里用的战斗测试（导出的插件里没有它）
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

test('启动和停止原版游戏服务器（开启沙箱脚本）', { skip, timeout: 150_000 }, async () => {
  const { GameServer, probeGame } = await import('../src/server/gameServer.js');
  const port = 3900 + Math.floor(Math.random() * 90);
  // 启动游戏不跑原版的准备步骤（CI 里的原版是源码，没有素材也能启动）
  const game = new GameServer({ port });
  assert.equal((await game.start(GAME)).status, 'starting');
  await game.settled;
  const info = game.info();
  try {
    assert.equal(info.status, 'running', `${info.error}\n${info.log.join('\n')}`);
    const health = await probeGame(port);
    assert.ok(health?.app);
    // 第二个编辑器看到端口上已有原版时，不再另起一个
    const other = new GameServer({ port });
    assert.equal((await other.start(GAME)).status, 'external');
    assert.equal(other.child, null);
  } finally {
    await game.stop();
  }
  assert.equal(game.status, 'stopped');
  assert.equal(await probeGame(port), null);
});
