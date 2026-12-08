#!/usr/bin/env node
// 版本号与发版流程的小工具。CI 和 npm scripts 都调用它，也可以在本地直接运行。
//
//   node scripts/release.mjs prepare X.Y.Z     发版准备：package.json 改成 X.Y.Z，CHANGELOG 的 [Unreleased] 归入 [X.Y.Z]
//   node scripts/release.mjs notes X.Y.Z       输出 CHANGELOG 里 X.Y.Z 那一节，用作 GitHub Release 的说明
//   node scripts/release.mjs check-pr          CI 用：检查 PR 标题和发版规则（输入来自环境变量，见 main()）
//   node scripts/release.mjs release-info      CI 用：main 上的版本是否还没发布（输出写进 $GITHUB_OUTPUT）
//
// 规则见 CONTRIBUTING.md。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const COMMIT_TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'];
/** 用户能感知的改动类型：PR 必须同时更新 CHANGELOG.md。 */
export const CHANGELOG_TYPES = ['feat', 'fix'];

const TITLE_RE = new RegExp(`^(${COMMIT_TYPES.join('|')})(?:\\(([a-z0-9._/-]+)\\))?(!)?: \\S.*$`);
const RELEASE_TITLE_RE = /^Release v(\d+\.\d+\.\d+)$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

/** @returns {{major:number, minor:number, patch:number, pre:string|null} | null} */
export function parseVersion(v) {
  const m = SEMVER_RE.exec(String(v ?? ''));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? null };
}

/** 发版用的版本号：X.Y.Z，不带 -dev 之类的后缀。 */
export function isPlainVersion(v) {
  const p = parseVersion(v);
  return p !== null && p.pre === null;
}

/** 只比较 X.Y.Z 三段。 */
export function compareCore(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`不是合法的版本号：${x ? b : a}`);
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch;
}

/** 解析 Conventional Commits 风格的 PR 标题。 */
export function parseTitle(title) {
  const m = TITLE_RE.exec(String(title ?? ''));
  if (!m) return null;
  return { type: m[1], scope: m[2] ?? null, breaking: Boolean(m[3]) };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sectionBounds(lines, headingRe) {
  const start = lines.findIndex((l) => headingRe.test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^## \[/.test(l));
  if (end < 0) end = lines.length;
  return { start, end };
}

/** CHANGELOG 里某个版本那一节的正文；没有这一节时返回 null。 */
export function changelogSection(text, version) {
  const lines = text.split('\n');
  const b = sectionBounds(lines, new RegExp(`^## \\[${escapeRe(version)}\\]`));
  if (!b) return null;
  return lines.slice(b.start + 1, b.end).join('\n').trim();
}

/** 把 [Unreleased] 下的内容移到新的 [version] - date 一节，留下空的 [Unreleased]。 */
export function prepareChangelog(text, version, date) {
  if (changelogSection(text, version) !== null) throw new Error(`CHANGELOG.md 里已经有 [${version}]`);
  const lines = text.split('\n');
  const b = sectionBounds(lines, /^## \[Unreleased\]/);
  if (!b) throw new Error('CHANGELOG.md 里没有 "## [Unreleased]"');
  const body = lines.slice(b.start + 1, b.end).join('\n').trim();
  if (!body) throw new Error('[Unreleased] 是空的，没有可以发布的内容');
  const out = [...lines.slice(0, b.start + 1), '', `## [${version}] - ${date}`, '', body, '', ...lines.slice(b.end)];
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/**
 * PR 规则。返回错误列表，空数组表示通过。
 * - 进 dev：标题符合 Conventional Commits；feat/fix 必须更新 CHANGELOG.md。
 * - 进 main：只能是本仓库 dev 发来的发版 PR，标题 "Release vX.Y.Z"，版本号、CHANGELOG、tag 都对得上。
 */
export function checkPr({ baseRef, headRef, headRepo, baseRepo, title, changedFiles = [], headVersion, baseVersion, tags = [], changelog = '' }) {
  const errors = [];
  // 目标不是 main 的都按进 dev 的规则：包括叠在别的功能分支上的 PR，它最终也会 squash 进 dev
  if (baseRef !== 'main') {
    const t = parseTitle(title);
    if (!t) {
      errors.push(
        `PR 标题要写成 "类型: 说明" 或 "类型(范围): 说明"，类型是 ${COMMIT_TYPES.join(' / ')} 之一。` +
          `例如 "feat(bonds): 盟约档位支持召唤物"。现在是："${title}"`,
      );
    } else if (CHANGELOG_TYPES.includes(t.type) && !changedFiles.includes('CHANGELOG.md')) {
      errors.push(`${t.type} 是用户能感知的改动，请在 CHANGELOG.md 的 [Unreleased] 里写一条。`);
    }
    if (headRef === 'main') errors.push('dev 不接受来自 main 的 PR。');
  } else if (baseRef === 'main') {
    if (headRef !== 'dev' || headRepo !== baseRepo) {
      errors.push(`main 只接受本仓库 dev 分支发来的发版 PR，现在是 ${headRepo}:${headRef}。功能 PR 请改为合并进 dev。`);
    }
    const m = RELEASE_TITLE_RE.exec(String(title ?? ''));
    if (!m) {
      errors.push(`发版 PR 的标题要写成 "Release vX.Y.Z"，现在是："${title}"`);
      return errors;
    }
    const version = m[1];
    if (headVersion !== version) {
      errors.push(`package.json 的版本是 ${headVersion ?? '（没有）'}，和标题里的 ${version} 不一致。先开一个 chore(release) PR 运行 npm run release:prepare -- ${version}。`);
    }
    if (baseVersion && isPlainVersion(baseVersion) && compareCore(version, baseVersion) <= 0) {
      errors.push(`新版本 ${version} 必须大于 main 上现在的 ${baseVersion}。`);
    }
    if (tags.includes(`v${version}`)) errors.push(`tag v${version} 已经存在。`);
    const section = changelogSection(changelog, version);
    if (!section) errors.push(`CHANGELOG.md 里没有 [${version}] 这一节，或者这一节是空的。`);
  }
  return errors;
}

/** main 上的版本是否需要发布：版本合法、不是 0.0.0、对应的 tag 还不存在。 */
export function releaseInfo({ version, tags = [] }) {
  if (!version || !isPlainVersion(version) || version === '0.0.0') return { version: version ?? '', release: false };
  return { version, release: !tags.includes(`v${version}`) };
}

// ---------------------------------------------------------------------------------------------------------------------

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

function readJson(file) {
  return JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'));
}

function writeJson(file, data) {
  writeFileSync(path.join(ROOT, file), `${JSON.stringify(data, null, 2)}\n`);
}

function readPackageVersion() {
  return existsSync(path.join(ROOT, 'package.json')) ? readJson('package.json').version : undefined;
}

function setVersion(version) {
  const pkg = readJson('package.json');
  pkg.version = version;
  writeJson('package.json', pkg);
  if (existsSync(path.join(ROOT, 'package-lock.json'))) {
    const lock = readJson('package-lock.json');
    lock.version = version;
    if (lock.packages?.['']) lock.packages[''].version = version;
    writeJson('package-lock.json', lock);
  }
}

function requirePlain(v) {
  if (!isPlainVersion(v)) throw new Error(`需要 X.Y.Z 形式的版本号，收到："${v ?? ''}"`);
  return v;
}

function main(argv) {
  const [cmd, arg] = argv;
  switch (cmd) {
    case 'prepare': {
      const version = requirePlain(arg);
      const date = new Date().toISOString().slice(0, 10);
      const file = path.join(ROOT, 'CHANGELOG.md');
      writeFileSync(file, prepareChangelog(readFileSync(file, 'utf8'), version, date));
      setVersion(version);
      console.log(`版本已改为 ${version}，CHANGELOG 已归入 [${version}] - ${date}。`);
      return 0;
    }
    case 'notes': {
      const version = requirePlain(arg);
      const section = changelogSection(readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), version);
      if (!section) throw new Error(`CHANGELOG.md 里没有 [${version}]`);
      console.log(section);
      return 0;
    }
    case 'check-pr': {
      const env = process.env;
      const baseRef = env.BASE_REF;
      let baseVersion = null;
      try {
        baseVersion = JSON.parse(git('show', `origin/${baseRef}:package.json`)).version ?? null;
      } catch {
        baseVersion = null; // 目标分支上还没有 package.json
      }
      const errors = checkPr({
        baseRef,
        headRef: env.HEAD_REF,
        headRepo: env.HEAD_REPO,
        baseRepo: env.BASE_REPO,
        title: env.PR_TITLE,
        changedFiles: git('diff', '--name-only', `origin/${baseRef}...HEAD`).split('\n').filter(Boolean),
        headVersion: readPackageVersion(),
        baseVersion,
        tags: git('tag', '--list').split('\n').filter(Boolean),
        changelog: existsSync(path.join(ROOT, 'CHANGELOG.md')) ? readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8') : '',
      });
      for (const e of errors) console.error(env.GITHUB_ACTIONS ? `::error::${e}` : e);
      if (!errors.length) console.log(`PR 规则检查通过（${env.HEAD_REF} → ${baseRef}）。`);
      return errors.length ? 1 : 0;
    }
    case 'release-info': {
      const info = releaseInfo({ version: readPackageVersion(), tags: git('tag', '--list').split('\n').filter(Boolean) });
      console.log(`version=${info.version}`);
      console.log(`release=${info.release}`);
      return 0;
    }
    default:
      console.error('用法：node scripts/release.mjs <prepare|notes> X.Y.Z | check-pr | release-info');
      return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
