#!/usr/bin/env node
// 测试关卡。dev 的 PR 检查一通过就自动合并（见 CONTRIBUTING.md 的“自动合并”），所以测试本身要拦得住：
//
//   node scripts/test-guard.mjs run [--coverage]   跑全部测试。一个都不许失败；不许跳过（外部服务偶尔不给的除外）；
//                                                   --coverage 时覆盖率不许低于下限（COVERAGE）
//   node scripts/test-guard.mjs diff                PR 用：不许删掉已有的测试、不许新加 .only / 跳过；
//                                                   改了测试规则本身（PROTECTED）要维护者加标签点头
//
// 这个文件自己也在 PROTECTED 里：放宽规则的改动不会被自动合并。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 覆盖率下限（%），只算在 Node 里跑的代码（服务端、core）。只往上调，见 CONTRIBUTING.md。 */
export const COVERAGE = { lines: 90, branches: 80, functions: 85 };

/** 允许跳过的测试：外部服务这次没给（不是编辑器的问题）。按跳过原因的开头认。 */
export const ALLOWED_SKIPS = [/^Cloudflare 这次没给隧道/];

/** 测试规则本身：改了要维护者加标签 LABELS.rules 才能合并。以 / 结尾的是整个目录。 */
export const PROTECTED = [
  '.github/workflows/',
  '.github/CODEOWNERS',
  'scripts/test-guard.mjs',
  'scripts/test-report.mjs',
  'scripts/github-settings.mjs',
  'scripts/release.mjs',
  'eslint.config.js',
];

export const LABELS = { rules: '允许改测试规则', remove: '允许删测试' };

/** 测试文件里的测试标题（test('…', …)）。 */
export function testTitles(src) {
  const out = [];
  const re = /^\s*test\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gm;
  for (const m of String(src).matchAll(re)) out.push(m[2]);
  return out;
}

const SNEAKY = [
  { re: /\.only\s*\(/, why: '`.only`（只跑这一个，其他的都不跑了）', always: true },
  { re: /\b(?:test|it|describe)\.(?:skip|todo)\s*\(/, why: '`test.skip` / `test.todo`' },
  { re: /\{[^{}]*\b(?:skip|todo)\s*:\s*(?:true|['"`])/, why: '写死的 `skip` / `todo`' },
  { re: /\bt\.(?:skip|todo)\s*\(/, why: '`t.skip()` / `t.todo()`' },
];

/**
 * 检查 PR 的改动。
 * @param {{ changed: string[], baseTitles: string[], headTitles: string[], addedTestLines: { file: string, line: string }[],
 *   baseScripts?: any, headScripts?: any, labels: string[] }} o labels：维护者本人加上的标签
 * @returns {{ problems: string[], notes: string[] }}
 */
export function checkDiff({ changed, baseTitles, headTitles, addedTestLines, baseScripts = {}, headScripts = {}, labels }) {
  const problems = [];
  const notes = [];
  const has = (l) => labels.includes(l);
  // 删掉（或改名）的测试
  const head = new Set(headTitles);
  const removed = [...new Set(baseTitles)].filter((t) => !head.has(t));
  if (removed.length) {
    const list = removed.map((t) => `  - ${t}`).join('\n');
    if (has(LABELS.remove)) notes.push(`维护者同意删掉 / 改名这些测试：\n${list}`);
    else problems.push(`这些测试不见了（删掉或改了标题）：\n${list}\n确实要删的话，请维护者加上标签“${LABELS.remove}”。`);
  }
  // 新加的 .only / 跳过
  for (const { file, line } of addedTestLines) {
    for (const s of SNEAKY) {
      if (!s.re.test(line)) continue;
      if (s.always) problems.push(`${file} 新加了 ${s.why}：${line.trim()}`);
      else if (has(LABELS.remove)) notes.push(`维护者同意的跳过：${file}：${line.trim()}`);
      else problems.push(`${file} 新加了 ${s.why}：${line.trim()}\n跳过的测试在 CI 里会算失败；确实要跳过，请维护者加上标签“${LABELS.remove}”。`);
    }
  }
  // 测试规则本身
  const touched = changed.filter((f) => PROTECTED.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p)));
  if (JSON.stringify(baseScripts) !== JSON.stringify(headScripts)) touched.push('package.json 的 scripts');
  if (touched.length) {
    const list = touched.map((f) => `  - ${f}`).join('\n');
    if (has(LABELS.rules)) notes.push(`维护者同意改测试规则：\n${list}`);
    else problems.push(`改到了测试规则本身：\n${list}\n这类改动要维护者看过：请维护者加上标签“${LABELS.rules}”。`);
  }
  return { problems, notes };
}

/** 测试结果（scripts/test-report.mjs 写的）有没有问题。 */
export function checkSummary(s, { coverage = false } = {}) {
  const problems = [];
  if (!s || typeof s.tests !== 'number') return ['没有读到测试结果。'];
  if (s.tests === 0) problems.push('一个测试都没有跑。');
  for (const f of s.failed ?? []) problems.push(`失败：${f.name}（${f.file ?? '?'}）`);
  for (const k of s.skipped ?? []) {
    if (ALLOWED_SKIPS.some((re) => re.test(k.reason))) continue;
    problems.push(`跳过了：${k.name}（${k.reason || '没写原因'}）。CI 里每个测试都要真的跑。`);
  }
  for (const k of s.todo ?? []) problems.push(`还没写完（todo）：${k.name}`);
  if (coverage) {
    if (!s.coverage) problems.push('没有读到覆盖率。');
    else {
      for (const [k, min] of Object.entries(COVERAGE)) {
        const v = s.coverage[k];
        if (!(typeof v === 'number' && v >= min)) problems.push(`覆盖率（${k}）${typeof v === 'number' ? v.toFixed(2) : '?'}% 低于下限 ${min}%。新代码请补上测试。`);
      }
    }
  }
  return problems;
}

// ---- 命令 ----

function run(argv) {
  const coverage = argv.includes('--coverage');
  const files = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => path.join('test', f));
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'sp-test-'));
  const summaryFile = path.join(dir, 'summary.json');
  const args = [
    // 一个文件跑完再跑下一个：集成测试、界面测试都用同一份原版和本机端口，一起跑会互相抢（结果也不稳定）
    '--test', '--test-concurrency=1', '--test-timeout=300000',
    '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=./scripts/test-report.mjs', `--test-reporter-destination=${summaryFile}`,
    ...(coverage ? ['--experimental-test-coverage', '--test-coverage-include=src/**'] : []),
    ...files,
  ];
  const child = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  let summary = null;
  try {
    summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
  } catch {
    summary = null;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const problems = checkSummary(summary, { coverage });
  if (child.status !== 0 && !problems.length) problems.push(`node --test 退出码 ${child.status ?? child.signal}。`);
  console.log('\n---- 测试关卡 ----');
  if (summary) {
    console.log(`测试 ${summary.tests} 个：通过 ${summary.pass}，失败 ${summary.fail}，跳过 ${summary.skipped.length}，todo ${summary.todo.length}`);
    if (summary.coverage) console.log(`覆盖率：行 ${summary.coverage.lines?.toFixed(2)}%，分支 ${summary.coverage.branches?.toFixed(2)}%，函数 ${summary.coverage.functions?.toFixed(2)}%（下限 ${COVERAGE.lines} / ${COVERAGE.branches} / ${COVERAGE.functions}）`);
    for (const k of summary.skipped) if (ALLOWED_SKIPS.some((re) => re.test(k.reason))) console.log(`允许的跳过：${k.name}（${k.reason}）`);
  }
  if (problems.length) {
    console.error(`✗ 没通过：\n${problems.map((p) => `- ${p}`).join('\n')}`);
    return 1;
  }
  console.log('✓ 通过');
  return 0;
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** 维护者本人加上的标签：看 PR 的事件记录，最后一次是这个人加上的、之后没被去掉。 */
function maintainerLabels({ repo, pr, owner }) {
  if (!repo || !pr || !owner) return [];
  const raw = execFileSync('gh', ['api', '--paginate', `repos/${repo}/issues/${pr}/events`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  // --paginate 把每一页的数组首尾相接
  const events = JSON.parse(`[${raw.trim().replace(/\]\s*\[/g, '],[')}]`).flat();
  const state = new Map();
  for (const e of events) {
    if (e.event !== 'labeled' && e.event !== 'unlabeled') continue;
    const name = e.label?.name;
    if (e.event === 'unlabeled') state.delete(name);
    else if (e.actor?.login === owner) state.set(name, true);
    else state.delete(name);
  }
  return [...state.keys()];
}

function diff() {
  const base = `origin/${process.env.BASE_REF || 'dev'}`;
  const mergeBase = git('merge-base', base, 'HEAD').trim();
  const changed = git('diff', '--name-only', `${mergeBase}...HEAD`).split('\n').filter(Boolean);
  const titlesAt = (ref) => {
    const names = git('ls-tree', '--name-only', `${ref}:test`).split('\n').filter((f) => f.endsWith('.test.mjs'));
    return names.flatMap((f) => testTitles(git('show', `${ref}:test/${f}`)));
  };
  const addedTestLines = [];
  let file = null;
  for (const line of git('diff', '-U0', `${mergeBase}...HEAD`, '--', 'test').split('\n')) {
    if (line.startsWith('+++ ')) file = line.slice(4).replace(/^b\//, '');
    else if (line.startsWith('+') && file?.endsWith('.mjs')) addedTestLines.push({ file, line: line.slice(1) });
  }
  const scriptsAt = (ref) => {
    try {
      return JSON.parse(git('show', `${ref}:package.json`)).scripts ?? {};
    } catch {
      return {};
    }
  };
  const labels = maintainerLabels({ repo: process.env.REPO, pr: process.env.PR_NUMBER, owner: process.env.OWNER });
  const { problems, notes } = checkDiff({
    changed, baseTitles: titlesAt(mergeBase), headTitles: titlesAt('HEAD'), addedTestLines,
    baseScripts: scriptsAt(mergeBase), headScripts: scriptsAt('HEAD'), labels,
  });
  for (const n of notes) console.log(`· ${n}`);
  if (problems.length) {
    console.error(`✗ 没通过：\n${problems.map((p) => `- ${p}`).join('\n')}`);
    return 1;
  }
  console.log('✓ 测试没有被删掉或跳过，测试规则没变（或维护者同意了）');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    process.exitCode = cmd === 'run' ? run(rest) : cmd === 'diff' ? diff() : (console.error('用法：node scripts/test-guard.mjs run [--coverage] | diff'), 2);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
