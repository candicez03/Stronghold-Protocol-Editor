import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findViolations, MAX_BYTES } from '../scripts/check-no-assets.mjs';

test('正常的源码和文档通过', () => {
  assert.deepEqual(findViolations([
    { path: 'src/main.js', size: 1200 },
    { path: 'docs/DESIGN.md', size: 20000 },
    { path: 'build/icon.png', size: 200000 },
  ]), []);
});

test('游戏素材格式被拦下（不分大小写）', () => {
  assert.equal(findViolations([{ path: 'x/char_002_amiya.SKEL', size: 10 }]).length, 1);
  assert.equal(findViolations([{ path: 'arts/maps/effect.ab', size: 10 }]).length, 1);
});

test('本地运行时和提取目录被拦下', () => {
  assert.equal(findViolations([{ path: '.runtime/server/index.js', size: 10 }]).length, 1);
  assert.equal(findViolations([{ path: 'public/assets/local/scene/a.png', size: 10 }]).length, 1);
});

test('过大的文件被拦下', () => {
  assert.equal(findViolations([{ path: 'video.mp4', size: MAX_BYTES + 1 }]).length, 1);
});
