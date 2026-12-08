// 在子进程里用原版自己的检查器检查一个插件文件夹（和原版 `tools/plugin.mjs check` 加内容组合检查相同），
// 结果以 JSON 写到标准输出。放在子进程里，是因为原版模块有进程级的状态（数据单例、数值界限）。
//
//   node validate-child.mjs <原版目录> <插件文件夹>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [gameDir, pluginDir] = process.argv.slice(2);
const load = (rel) => import(pathToFileURL(path.join(gameDir, rel)).href);

try {
  process.chdir(gameDir);
  const { checkGameplayFolder } = await load('server/studio/gameplayCheck.js');
  const { describeIssue } = await load('shared/plugins/errors.js');
  // 脚本插件要有 plugin.lock.json（每个文件的 SHA-256），原版才会运行它：用原版自己的打包工具写
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
  if (manifest.class === 'script') {
    const { packPlugin } = await load('server/plugins/pack.js');
    packPlugin(path.resolve(pluginDir));
  }
  const result = checkGameplayFolder(path.resolve(pluginDir), { strict: false, updateLock: false });
  const words = (p, level) => {
    const d = describeIssue({ code: p.code, level, text: p.message, params: p.params, file: p.path }, 'zh');
    return { code: p.code, level, where: p.path || '', message: d.message, fix: d.fix, detail: p.message || '' };
  };
  const problems = (result.problems ?? []).map((p) => words(p, 'problem'));
  const warnings = (result.warnings ?? []).map((w) => words(typeof w === 'string' ? { message: w } : w, 'warning'));
  process.stdout.write(JSON.stringify({ ok: problems.length === 0, problems, warnings }));
} catch (err) {
  process.stdout.write(JSON.stringify({
    ok: false,
    crashed: true,
    problems: [{ code: 'EDITOR_VALIDATOR', level: 'problem', where: '', message: '调用原版检查器失败', fix: '确认原版能正常启动；如果一直这样，请把下面的信息报给编辑器。', detail: String(err?.stack ?? err) }],
    warnings: [],
  }));
}
