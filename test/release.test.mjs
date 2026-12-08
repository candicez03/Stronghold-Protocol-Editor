import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTitle,
  parseVersion,
  compareCore,
  changelogSection,
  prepareChangelog,
  checkPr,
  releaseInfo,
} from '../scripts/release.mjs';

const CHANGELOG = `# 更新日志

## [Unreleased]

### 新增
- 召唤物页

## [1.0.0] - 2026-12-01

### 新增
- 第一个正式版
`;

test('parseTitle：Conventional Commits 标题', () => {
  assert.deepEqual(parseTitle('feat(bonds): 盟约档位支持召唤物'), { type: 'feat', scope: 'bonds', breaking: false });
  assert.deepEqual(parseTitle('fix!: 修复存档格式'), { type: 'fix', scope: null, breaking: true });
  assert.equal(parseTitle('Add summons'), null);
  assert.equal(parseTitle('feat:没有空格'), null);
  assert.equal(parseTitle('feature: 不认识的类型'), null);
});

test('parseVersion / compareCore', () => {
  assert.deepEqual(parseVersion('1.0.0-dev'), { major: 1, minor: 0, patch: 0, pre: 'dev' });
  assert.equal(parseVersion('1.0'), null);
  assert.equal(parseVersion('01.0.0'), null);
  assert.ok(compareCore('1.10.0', '1.9.9') > 0);
  assert.equal(compareCore('1.0.0', '1.0.0'), 0);
});

test('changelogSection 取出一节正文', () => {
  assert.equal(changelogSection(CHANGELOG, '1.0.0'), '### 新增\n- 第一个正式版');
  assert.equal(changelogSection(CHANGELOG, '2.0.0'), null);
});

test('prepareChangelog 把 [Unreleased] 归入新版本', () => {
  const out = prepareChangelog(CHANGELOG, '1.1.0', '2026-12-08');
  assert.match(out, /## \[Unreleased\]\n\n## \[1\.1\.0\] - 2026-12-08\n\n### 新增\n- 召唤物页\n\n## \[1\.0\.0\]/);
  assert.equal(changelogSection(out, '1.1.0'), '### 新增\n- 召唤物页');
  assert.throws(() => prepareChangelog(out, '1.2.0', '2026-12-09'), /空的/);
  assert.throws(() => prepareChangelog(CHANGELOG, '1.0.0', '2026-12-09'), /已经有/);
});

const devPr = { baseRef: 'dev', headRef: 'feat/summons', headRepo: 'o/r', baseRepo: 'o/r' };

test('checkPr → dev：标题和 CHANGELOG', () => {
  assert.deepEqual(checkPr({ ...devPr, title: 'feat: 召唤物页', changedFiles: ['src/a.js', 'CHANGELOG.md'] }), []);
  assert.deepEqual(checkPr({ ...devPr, title: 'chore: 整理脚本', changedFiles: ['scripts/a.mjs'] }), []);
  assert.equal(checkPr({ ...devPr, title: 'feat: 召唤物页', changedFiles: ['src/a.js'] }).length, 1);
  assert.equal(checkPr({ ...devPr, title: '加了召唤物页' }).length, 1);
  assert.equal(checkPr({ ...devPr, headRef: 'main', title: 'chore: 同步' }).length, 1);
});

test('checkPr → 叠在功能分支上的 PR 按 dev 的规则检查', () => {
  const stacked = { ...devPr, baseRef: 'feat/bonds', headRef: 'feat/summons' };
  assert.deepEqual(checkPr({ ...stacked, title: 'feat: 召唤物页', changedFiles: ['CHANGELOG.md'] }), []);
  assert.equal(checkPr({ ...stacked, title: 'feat: 召唤物页', changedFiles: ['src/a.js'] }).length, 1);
  assert.equal(checkPr({ ...stacked, title: '召唤物页' }).length, 1);
});

const releasePr = {
  baseRef: 'main',
  headRef: 'dev',
  headRepo: 'o/r',
  baseRepo: 'o/r',
  title: 'Release v1.1.0',
  headVersion: '1.1.0',
  baseVersion: '1.0.0',
  tags: ['v1.0.0'],
  changelog: prepareChangelog(CHANGELOG, '1.1.0', '2026-12-08'),
};

test('checkPr → main：合法的发版 PR', () => {
  assert.deepEqual(checkPr(releasePr), []);
  assert.deepEqual(checkPr({ ...releasePr, baseVersion: null, tags: [] }), []);
});

test('checkPr → main：各种不合规', () => {
  assert.equal(checkPr({ ...releasePr, headRef: 'feat/x' }).length, 1);
  assert.equal(checkPr({ ...releasePr, headRepo: 'fork/r' }).length, 1);
  assert.equal(checkPr({ ...releasePr, title: 'feat: 直接进 main' }).length, 1);
  assert.equal(checkPr({ ...releasePr, headVersion: '1.1.0-dev' }).length, 1);
  assert.equal(checkPr({ ...releasePr, baseVersion: '1.1.0' }).length, 1);
  assert.equal(checkPr({ ...releasePr, tags: ['v1.0.0', 'v1.1.0'] }).length, 1);
  assert.equal(checkPr({ ...releasePr, changelog: CHANGELOG }).length, 1);
});

test('releaseInfo：只有新的正式版本才发布', () => {
  assert.deepEqual(releaseInfo({ version: '1.1.0', tags: ['v1.0.0'] }), { version: '1.1.0', release: true });
  assert.equal(releaseInfo({ version: '1.0.0', tags: ['v1.0.0'] }).release, false);
  assert.equal(releaseInfo({ version: '1.1.0-dev', tags: [] }).release, false);
  assert.equal(releaseInfo({ version: '0.0.0', tags: [] }).release, false);
  assert.equal(releaseInfo({ version: undefined }).release, false);
});
