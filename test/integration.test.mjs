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
    const built = buildPlugin(p, inst);
    assert.deepEqual(built.problems, [], version);
    assert.ok(built.ops.length >= 6, `${version}：${built.ops.length} 条操作`);
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-it-')), p.pluginId);
    writeTo(dir, built.files);
    const result = await validatePlugin(inst.root, dir);
    assert.equal(result.ok, true, `${version}：${JSON.stringify(result.problems, null, 2)}`);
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
  // setup=false：不跑原版的准备步骤（CI 里的原版是源码，不去下载几百 MB 的素材）
  const game = new GameServer({ port, setup: false });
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
