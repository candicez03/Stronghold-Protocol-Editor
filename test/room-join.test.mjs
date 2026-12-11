// 模拟玩家进入房间：用编辑器的 GameServer 启动原版，创建一个测试房间，加入导出的脚本插件。
// 原版加入脚本插件时会在沙箱子进程中试运行脚本（server/plugins/scriptPreflight.js）；编辑器早期用 Electron 代替 Node
// 启动游戏时，这一步每次都超时（PLUGIN_SCRIPT_CHECK），而导出时的检查没有发现。此处测试的就是这一步。
// 需要 SP_GAME_DIR（见 integration.test.mjs），未设置时跳过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { openInstall } from '../src/server/install.js';
import { buildPlugin, writePlugin } from '../src/server/exporter.js';
import { validatePlugin } from '../src/server/validate.js';
import { GameServer } from '../src/server/gameServer.js';
import { findNode } from '../src/server/runtime.js';
import { newProject } from '../src/core/project.js';
import { addBond, updateBond } from '../src/core/bonds.js';
import { addSummon, updateSummon } from '../src/core/summons.js';
import { lateranoCase } from './laterano-case.mjs';

const GAME = process.env.SP_GAME_DIR;
const skip = GAME ? false : '没有设置 SP_GAME_DIR';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {net.AddressInfo} */ (srv.address());
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

/**
 * 连接游戏，创建一个单人测试房间并加入插件。返回房间中生效的插件，或原版报告的错误。
 * @returns {Promise<{ plugins?: any[], error?: { code: string, detail?: string } }>}
 */
async function joinWithPlugin(port, pluginId, version) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const frames = [];
  let wake = () => {};
  ws.onmessage = (m) => {
    frames.push(JSON.parse(String(m.data)));
    wake();
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('连不上游戏的 WebSocket'));
  });
  const until = async (pick, ms) => {
    const t0 = Date.now();
    for (;;) {
      for (const f of frames) {
        const hit = pick(f);
        if (hit) return hit;
      }
      if (Date.now() - t0 > ms) return null;
      await new Promise((r) => {
        wake = r;
        setTimeout(r, 200);
      });
    }
  };
  try {
    const send = (o) => ws.send(JSON.stringify(o));
    send({ t: 'hello', name: 'EditorTest' });
    send({ t: 'room.create', mode: 'solo', test: true, version });
    assert.ok(await until((f) => f.t === 'room.state', 15_000), '没能建房间');
    send({ t: 'room.setPlugins', plugins: [{ id: pluginId }] });
    // 试运行最长 5 秒（原版的默认值），多预留一些时间
    const out = await until((f) => {
      if (f.t === 'error') return { error: f };
      if (f.t === 'room.state' && f.content?.plugins?.some((p) => p.id === pluginId)) return { plugins: f.content.plugins };
      return null;
    }, 30_000);
    assert.ok(out, '加插件以后游戏一直没有回应');
    return out;
  } finally {
    // 离开房间：房间关闭后插件组合才会释放（原版同时最多 4 个）
    try {
      ws.send(JSON.stringify({ t: 'room.leave' }));
      await new Promise((r) => setTimeout(r, 300));
    } catch {}
    ws.close();
  }
}

test('编辑器启动的游戏里，导出的脚本插件（召唤物 + 寒风）能加进房间', { skip, timeout: 300_000 }, async () => {
  const inst = await openInstall(GAME);
  const version = inst.defaultVersion;
  const chess = inst.table(version, 'chess');
  const member = Object.values(chess).find((r) => !r.isDiy && !r.isGolden && r.tier === 1);
  let p = newProject({ id: 'room1', name: '进房间', pluginId: 'sp-editor-room-test', gameVersion: version });
  const s = addSummon(p, {});
  p = updateSummon(s.project, s.summon.key, { name: '进房机', style: 'melee', stats: { maxHp: 1000, atk: 100 } });
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '进房测试', thresholds: [1, 2], members: [member.charId],
    effects: [{ tier: 2, kind: 'summon', summon: s.summon.key, count: 1 }, { tier: 2, kind: 'coldWind', interval: 2, duration: 1 }],
  });
  const built = buildPlugin(p, inst);
  assert.deepEqual(built.problems, []);
  assert.equal(built.manifest.class, 'script');
  const dir = writePlugin(p, inst, built);
  const game = new GameServer({ port: await freePort() });
  try {
    // 导出时的检查（含进入房间时的检查）通过，并写好 plugin.lock.json
    const checked = await validatePlugin(inst.root, dir, { version });
    assert.equal(checked.ok, true, JSON.stringify(checked.problems, null, 2));

    await game.start(inst.root);
    await game.settled;
    assert.equal(game.status, 'running', `${game.error}\n${game.lines.join('\n')}`);
    assert.ok(game.runtime?.ok, `游戏应该用真正的 Node 运行，实际是 ${JSON.stringify(game.runtime)}`);
    const out = await joinWithPlugin(game.port, p.pluginId, version);
    assert.equal(out.error, undefined, `进房间时原版报错：${JSON.stringify(out.error)}`);
    assert.equal(out.plugins.find((x) => x.id === p.pluginId)?.class, 'script');
  } finally {
    await game.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('拉特兰测试用例在每一期都能导出、通过检查、加进那一期的房间（有拉特兰的改官方，没有的新建）', { skip, timeout: 900_000 }, async () => {
  const inst = await openInstall(GAME);
  const game = new GameServer({ port: await freePort() });
  const dirs = [];
  try {
    await game.start(inst.root);
    await game.settled;
    assert.equal(game.status, 'running', `${game.error}\n${game.lines.join('\n')}`);
    const seen = { official: 0, created: 0 };
    for (const v of inst.versions) {
      const { project, official } = lateranoCase(inst, v.id, 'sp-editor-lat-sweep');
      seen[official ? 'official' : 'created']++;
      const built = buildPlugin(project, inst);
      assert.deepEqual(built.problems, [], v.label);
      assert.equal(built.manifest.class, 'script', v.label);
      const dir = writePlugin(project, inst, built);
      dirs.push(dir);
      const checked = await validatePlugin(inst.root, dir, { version: v.id });
      assert.equal(checked.ok, true, `${v.label}：${JSON.stringify(checked.problems, null, 2)}`);
      const out = await joinWithPlugin(game.port, project.pluginId, v.id);
      assert.equal(out.error, undefined, `${v.label}：进房间时原版报错：${JSON.stringify(out.error)}`);
      assert.ok(out.plugins.some((x) => x.id === project.pluginId), v.label);
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // 这份原版中两种情况都有（第一、二期有拉特兰，第三期没有）
    assert.ok(seen.official > 0 && seen.created > 0, JSON.stringify(seen));
  } finally {
    await game.stop();
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('桌面版里也找得到真正的 Node（不会用 Electron 冒充）', () => {
  // 模拟 Electron 环境：没有自带的 Node 时，需要找到本机安装的 Node（测试本身即由它运行）
  const rt = findNode({ isElectron: true, resourcesPath: '', candidates: [process.execPath], env: {} });
  assert.equal(rt.ok, true);
  assert.equal(rt.source, 'system');
  assert.equal(rt.path, process.execPath);
  // 都找不到时退回 Electron，并标记出来（界面会提示）
  const none = findNode({ isElectron: true, resourcesPath: '', candidates: [path.join(GAME ?? '/', 'no-such-node')], env: {} });
  assert.equal(none.ok, false);
  assert.equal(none.source, 'electron');
  // 不使用版本过低的 Node
  const old = findNode({ minMajor: 999, isElectron: true, resourcesPath: '', candidates: [process.execPath], env: {} });
  assert.equal(old.ok, false);
});
