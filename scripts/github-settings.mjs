#!/usr/bin/env node
// 仓库设置即代码：合并方式和 dev / main 的分支规则（GitHub rulesets）。规则说明见 CONTRIBUTING.md。
//
//   node scripts/github-settings.mjs           只打印将要应用的设置
//   node scripts/github-settings.mjs --apply   用 gh api 应用（需要 gh auth login，账号要有仓库管理员权限）
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** GitHub Actions 的 app id：required status checks 只认这个来源的检查结果。 */
const GITHUB_ACTIONS_APP = 15368;
/** 与 .github/workflows/ci.yml 的 job name 一致。 */
export const REQUIRED_CHECKS = ['PR rules', 'Checks'];

export const REPO_SETTINGS = {
  allow_squash_merge: true,
  allow_merge_commit: true,
  allow_rebase_merge: false,
  allow_auto_merge: true,
  allow_update_branch: true,
  delete_branch_on_merge: true,
  // squash 后的提交信息 = PR 标题（含 #编号），正文留空，保证 dev 的历史干净
  squash_merge_commit_title: 'PR_TITLE',
  squash_merge_commit_message: 'BLANK',
  merge_commit_title: 'PR_TITLE',
  merge_commit_message: 'BLANK',
};

function branchRuleset(name, branch, mergeMethod, { strict, linear }) {
  const rules = [
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    {
      type: 'pull_request',
      parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_review_thread_resolution: false,
        allowed_merge_methods: [mergeMethod],
      },
    },
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: strict,
        do_not_enforce_on_create: false,
        required_status_checks: REQUIRED_CHECKS.map((context) => ({ context, integration_id: GITHUB_ACTIONS_APP })),
      },
    },
  ];
  if (linear) rules.push({ type: 'required_linear_history' });
  return {
    name,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: [`refs/heads/${branch}`], exclude: [] } },
    bypass_actors: [],
    rules,
  };
}

export const RULESETS = [
  // dev：功能分支 squash 进来，历史保持线性
  branchRuleset('dev', 'dev', 'squash', { strict: false, linear: true }),
  // main：只接受 dev 的发版 PR，用 merge commit。
  // 不要求「和 main 同步」：发版合并会在 main 上留下一个 dev 没有的合并提交，
  // 要求同步的话下一次发版就得把 main 合回 dev，和 dev 的线性历史冲突。
  branchRuleset('main', 'main', 'merge', { strict: false, linear: false }),
];

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'inherit'] });
}

function api(method, route, body) {
  const args = ['api', '--method', method, route, '-H', 'Accept: application/vnd.github+json'];
  if (body === undefined) return JSON.parse(gh(args) || 'null');
  return JSON.parse(gh([...args, '--input', '-'], JSON.stringify(body)) || 'null');
}

function main(argv) {
  const apply = argv.includes('--apply');
  const repo = JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner;
  console.log(`仓库：${repo}`);
  console.log('仓库设置：', JSON.stringify(REPO_SETTINGS, null, 2));
  for (const r of RULESETS) console.log(`规则 ${r.name}：`, JSON.stringify(r, null, 2));
  if (!apply) {
    console.log('\n只是预览。加 --apply 才会写入。');
    return 0;
  }
  api('PATCH', `repos/${repo}`, REPO_SETTINGS);
  console.log('✓ 仓库设置');
  const existing = api('GET', `repos/${repo}/rulesets`) ?? [];
  for (const r of RULESETS) {
    const old = existing.find((e) => e.name === r.name && e.target === 'branch');
    if (old) api('PUT', `repos/${repo}/rulesets/${old.id}`, r);
    else api('POST', `repos/${repo}/rulesets`, r);
    console.log(`✓ 规则 ${r.name}${old ? '（更新）' : '（新建）'}`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
