// 美术和音频：进度解析、状态、用模拟的 tools/setup.mjs 运行完整流程（不访问网络）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AssetTask, assetStatus, parseProgress, readReport } from '../src/server/assets.js';

function fakeGame(setupSource) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-assets-'));
  fs.mkdirSync(path.join(root, 'tools'));
  if (setupSource) fs.writeFileSync(path.join(root, 'tools', 'setup.mjs'), setupSource);
  return root;
}

test('读原版准备步骤的进度行', () => {
  assert.deepEqual(parseProgress('[files] 1254/19358 ok=1254 skip=0 miss=0 err=0 98.7 MB 9.62 MB/s'), {
    phase: 'files',
    label: '图片和音频',
    done: 1254,
    total: 19358,
    ok: 1254,
    skip: 0,
    miss: 0,
    err: 0,
    mb: 98.7,
    speed: 9.62,
  });
  assert.equal(parseProgress('[spine] 1701/2820 ok=0 skip=1650 miss=50 err=1 0.0 MB 0.00 MB/s').miss, 50);
  assert.equal(parseProgress('[network] GitHub 下载失败'), null);
});

test('状态：有没有素材、上次的报告', () => {
  const root = fakeGame();
  assert.deepEqual(assetStatus(root), { hasAssets: false, report: null });
  fs.mkdirSync(path.join(root, 'public', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'public', 'assets', 'a.png'), '');
  fs.mkdirSync(path.join(root, '.cache'));
  fs.writeFileSync(path.join(root, '.cache', 'assets-report.json'), JSON.stringify({ misses: ['a', 'b'], requiredMisses: [], downloadErrors: ['c'] }));
  const s = assetStatus(root);
  assert.equal(s.hasAssets, true);
  assert.equal(s.report.misses, 2);
  assert.equal(s.report.requiredMisses, 0);
  assert.equal(s.report.downloadErrors, 1);
  assert.equal(readReport(fakeGame()), null);
});

const FAKE_SETUP = `
import fs from 'node:fs';
console.log('[files] 1/3 ok=1 skip=0 miss=0 err=0 1.0 MB 1.00 MB/s');
console.log('[files] 3/3 ok=2 skip=0 miss=1 err=0 2.0 MB 1.00 MB/s');
console.log('source=' + (process.env.SP_ASSET_SOURCE ?? 'direct'));
fs.mkdirSync('public/assets', { recursive: true });
fs.writeFileSync('public/assets/x.png', '');
fs.mkdirSync('.cache', { recursive: true });
fs.writeFileSync('.cache/assets-report.json', JSON.stringify({ misses: ['m'], requiredMisses: [], downloadErrors: [] }));
`;

test('下载：跑原版的准备步骤，记下结果', async () => {
  const root = fakeGame(FAKE_SETUP);
  const finished = [];
  const task = new AssetTask({ onFinished: (r, result) => finished.push([r, result]) });
  assert.equal(task.start(root, { mirror: true }).state, 'running');
  await task.job;
  assert.equal(task.state, 'done', task.error);
  assert.equal(task.progress.done, 3);
  assert.ok(task.lines.includes('source=mirror'), '国内加速传给原版');
  assert.equal(finished.length, 1);
  assert.equal(finished[0][0], root);
  assert.equal(finished[0][1].misses, 1);
  assert.equal(assetStatus(root).hasAssets, true);
});

test('准备步骤失败时报错并带上输出', async () => {
  const root = fakeGame("console.log('坏了'); process.exit(3);");
  const task = new AssetTask();
  task.start(root);
  await task.job;
  assert.equal(task.state, 'error');
  assert.match(task.error, /退出码 3/);
  assert.deepEqual(task.info().log, ['坏了']);
});

test('取消时结束准备步骤', async () => {
  const root = fakeGame("console.log('[files] 1/9 ok=1 skip=0 miss=0 err=0 0.1 MB 0.10 MB/s'); setInterval(() => {}, 1000);");
  const task = new AssetTask();
  task.start(root);
  while (!task.progress) await new Promise((r) => setTimeout(r, 20));
  const child = task.child;
  await task.cancel();
  assert.equal(task.state, 'cancelled');
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});

test('没有 tools/setup.mjs 的原版', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-assets-'));
  const task = new AssetTask();
  assert.equal(task.start(root).state, 'error');
});
