// 测试关卡（scripts/test-guard.mjs）和测试报告（scripts/test-report.mjs）：dev 的 PR 会自动合并，依靠它们拦截被悄悄削弱的测试。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testTitles, checkDiff, checkSummary, COVERAGE, LABELS } from '../scripts/test-guard.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-guard-test-'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('关卡：读测试标题（单引号、双引号、反引号、带转义）', () => {
  const src = [
    "test('一', () => {});",
    '  test("二：带\\"引号\\"", { skip }, async () => {});',
    'test(`三 ${x}`, () => {});',
    "// test('注释里的不算吗', ...) 也算：行首有 // 就不算",
    "const t = test; t('不是这种写法');",
  ].join('\n');
  assert.deepEqual(testTitles(src), ['一', '二：带\\"引号\\"', '三 ${x}']);
});

// 需要拦截的写法以拼接方式生成：该文件自身不能出现这些写法，否则改动检查会拦截它
const T = 'test';
const SKIP = 'skip';
const TODO = 'todo';
const ONLY = 'only';

const clean = { changed: ['src/a.js', 'test/a.test.mjs'], baseTitles: ['甲', '乙'], headTitles: ['甲', '乙', '丙'], addedTestLines: [], labels: [] };

test('关卡：正常的改动（加测试、改代码）通过', () => {
  assert.deepEqual(checkDiff(clean).problems, []);
  assert.deepEqual(checkDiff({ ...clean, addedTestLines: [{ file: 'test/a.test.mjs', line: "test('新的', { skip }, async () => {});" }] }).problems, [], '用变量 skip（按环境决定）不算偷偷跳过');
});

test('关卡：删掉或改名的测试要维护者加标签', () => {
  const r = checkDiff({ ...clean, headTitles: ['甲', '丙'] });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /乙/);
  assert.match(r.problems[0], new RegExp(LABELS.remove));
  const ok = checkDiff({ ...clean, headTitles: ['甲', '丙'], labels: [LABELS.remove] });
  assert.deepEqual(ok.problems, []);
  assert.match(ok.notes[0], /乙/);
});

test('关卡：新加的 .only 永远不行；写死的跳过要标签', () => {
  const only = checkDiff({ ...clean, addedTestLines: [{ file: 'test/a.test.mjs', line: `${T}.${ONLY}('x', () => {});` }], labels: [LABELS.remove, LABELS.rules] });
  assert.match(only.problems.join(), /\.only/);
  for (const line of [`${T}.${SKIP}('x', () => {});`, `${T}('x', { ${SKIP}: true }, () => {});`, `${T}('x', { ${TODO}: '以后' }, () => {});`, `  t.${SKIP}('先不跑');`]) {
    const r = checkDiff({ ...clean, addedTestLines: [{ file: 'test/a.test.mjs', line }] });
    assert.equal(r.problems.length, 1, line);
    assert.deepEqual(checkDiff({ ...clean, addedTestLines: [{ file: 'test/a.test.mjs', line }], labels: [LABELS.remove] }).problems, [], line);
  }
});

test('关卡：改测试规则（workflow、关卡脚本、ESLint 配置、package.json 的 scripts）要维护者加标签', () => {
  for (const f of ['.github/workflows/ci.yml', 'scripts/test-guard.mjs', 'scripts/test-report.mjs', 'eslint.config.js', '.github/CODEOWNERS']) {
    const r = checkDiff({ ...clean, changed: [...clean.changed, f] });
    assert.equal(r.problems.length, 1, f);
    assert.match(r.problems[0], new RegExp(LABELS.rules));
  }
  const scripts = checkDiff({ ...clean, baseScripts: { test: 'node --test' }, headScripts: { test: 'echo ok' } });
  assert.match(scripts.problems.join(), /package\.json 的 scripts/);
  assert.deepEqual(checkDiff({ ...clean, changed: ['.github/workflows/ci.yml'], labels: [LABELS.rules] }).problems, []);
  assert.deepEqual(checkDiff({ ...clean, changed: ['package.json'] }).problems, [], '只改依赖不算');
});

const summary = (over = {}) => ({ tests: 3, pass: 3, fail: 0, failed: [], skipped: [], todo: [], coverage: null, ...over });

test('关卡：测试结果：失败、跳过、todo、一个都没跑都不行；外部服务没给的跳过可以', () => {
  assert.deepEqual(checkSummary(summary()), []);
  assert.match(checkSummary(null).join(), /没有读到/);
  assert.match(checkSummary(summary({ tests: 0 })).join(), /一个测试都没有跑/);
  assert.match(checkSummary(summary({ fail: 1, failed: [{ name: '坏了', file: 'x' }] })).join(), /失败：坏了/);
  assert.match(checkSummary(summary({ skipped: [{ name: '界面', reason: '没有可用的 Chrome' }] })).join(), /跳过了：界面（没有可用的 Chrome）/);
  assert.deepEqual(checkSummary(summary({ skipped: [{ name: '隧道', reason: 'Cloudflare 这次没给隧道：429' }] })), []);
  assert.match(checkSummary(summary({ todo: [{ name: '以后写' }] })).join(), /todo/);
});

test('关卡：覆盖率不许低于下限', () => {
  const at = (d) => ({ lines: COVERAGE.lines + d, branches: COVERAGE.branches + d, functions: COVERAGE.functions + d });
  assert.deepEqual(checkSummary(summary({ coverage: at(1) }), { coverage: true }), []);
  const low = checkSummary(summary({ coverage: { ...at(1), branches: COVERAGE.branches - 0.5 } }), { coverage: true });
  assert.equal(low.length, 1);
  assert.match(low[0], /branches/);
  assert.match(checkSummary(summary(), { coverage: true }).join(), /没有读到覆盖率/);
});

test('测试报告：真跑一次 node --test，通过、失败、跳过、todo 都记下来，分组不算', () => {
  const file = path.join(tmp, 'demo.test.mjs');
  fs.writeFileSync(file, `import { test, describe } from 'node:test';
describe('一组', () => {
  test('过', () => {});
  test('跳', { ${SKIP}: '原因甲' }, () => {});
});
test('坏', () => { throw new Error('x'); });
test('待', { ${TODO}: '以后' }, () => {});
`);
  const out = path.join(tmp, 'summary.json');
  // 外层 node --test 设置的环境变量会使内层运行把结果交给外层，需要去掉
  const { NODE_TEST_CONTEXT, ...childEnv } = process.env;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=./scripts/test-report.mjs', `--test-reporter-destination=${out}`, file], { cwd: ROOT, encoding: 'utf8', env: childEnv });
  assert.notEqual(r.status, 0, '有失败的测试，退出码不是 0');
  const s = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(s.tests, 4);
  assert.equal(s.pass, 1);
  assert.equal(s.fail, 1);
  assert.deepEqual(s.failed.map((f) => f.name), ['坏']);
  assert.deepEqual(s.skipped.map((k) => [k.name, k.reason]), [['跳', '原因甲']]);
  assert.deepEqual(s.todo.map((k) => [k.name, k.reason]), [['待', '以后']]);
});
