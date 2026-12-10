// node --test 的自定义报告：把结果写成一份 JSON，给 scripts/test-guard.mjs 检查（有没有失败、跳过，覆盖率多少）。
//   node --test --test-reporter=./scripts/test-report.mjs --test-reporter-destination=<文件> …
// 只统计测试本身（不算 describe 这类分组）。

export default async function* testReport(source) {
  const out = { tests: 0, pass: 0, fail: 0, failed: [], skipped: [], todo: [], coverage: null };
  const where = (data) => ({ name: data.name, file: data.file ?? null });
  for await (const event of source) {
    const { type, data } = event;
    if (type === 'test:coverage') {
      const t = data.summary?.totals ?? {};
      out.coverage = { lines: t.coveredLinePercent ?? null, branches: t.coveredBranchPercent ?? null, functions: t.coveredFunctionPercent ?? null };
      continue;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (data.details?.type === 'suite') continue;
    out.tests += 1;
    if (data.skip !== undefined && data.skip !== false) out.skipped.push({ ...where(data), reason: typeof data.skip === 'string' ? data.skip : '' });
    else if (data.todo !== undefined && data.todo !== false) out.todo.push({ ...where(data), reason: typeof data.todo === 'string' ? data.todo : '' });
    else if (type === 'test:pass') out.pass += 1;
    else {
      out.fail += 1;
      out.failed.push(where(data));
    }
  }
  yield `${JSON.stringify(out, null, 2)}\n`;
}
