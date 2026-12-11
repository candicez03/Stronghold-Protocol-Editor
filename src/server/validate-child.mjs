// 在子进程中用原版自身的检查器检查一个插件文件夹（与原版 `tools/plugin.mjs check` 加内容组合检查相同），
// 结果以 JSON 写入标准输出。放在子进程中，是因为原版模块有进程级的状态（数据单例、数值界限）。
//
// 脚本插件还要再经过原版进入房间时的检查（buildContentSet：在沙箱子进程中试运行脚本），因此该子进程需要与游戏服务器
// 使用同一个真正的 Node 运行（runtime.js）。
//
//   node validate-child.mjs <原版目录> <插件文件夹> [游戏版本]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [gameDir, pluginDir, version] = process.argv.slice(2);
const load = (rel) => import(pathToFileURL(path.join(gameDir, rel)).href);

try {
  process.chdir(gameDir);
  const { checkGameplayFolder } = await load('server/studio/gameplayCheck.js');
  const { describeIssue } = await load('shared/plugins/errors.js');
  // 脚本插件需要 plugin.lock.json（每个文件的 SHA-256），原版才会运行：用原版自身的打包工具写入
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
  // 进入房间时的检查：与朋友在房间中选择该插件时原版执行的检查相同（静态检查通过后才执行）
  if (manifest.class === 'script' && problems.length === 0) {
    for (const p of await roomCheck(manifest.id)) {
      const w = words(p, 'problem');
      problems.push({ ...w, message: `进房间时的检查没通过：${w.message}`, fix: p.code === 'PLUGIN_SCRIPT_CHECK' && /exceeded|terminated/.test(p.message ?? '') ? '脚本试运行超时。确认游戏用的是真正的 Node.js（游戏面板上会写），电脑很忙时再试一次。' : w.fix });
    }
  }
  const warnings = (result.warnings ?? []).map((w) => words(typeof w === 'string' ? { message: w } : w, 'warning'));
  process.stdout.write(JSON.stringify({ ok: problems.length === 0, problems, warnings }));
} catch (err) {
  crashed(err);
}

/** 原版进入房间时组合内容的步骤，只放入这一个插件。 */
async function roomCheck(id) {
  const { createPluginRegistry } = await load('server/plugins/registry.js');
  const { buildContentSet } = await load('server/plugins/contentSet.js');
  const registry = createPluginRegistry(
    { publicDir: path.join(gameDir, 'public'), dataDir: path.join(gameDir, 'data'), packsDir: path.join(gameDir, 'packs'), pluginsDir: path.dirname(path.resolve(pluginDir)) },
    { scriptMode: 'sandbox', scriptHost: '127.0.0.1' },
  );
  const set = buildContentSet({ registry, ids: [{ id, settings: {} }], ...(version ? { version } : {}) });
  return (set?.problems ?? []).map((p) => ({ code: p.code, message: p.message ?? p.text ?? '', path: p.path ?? p.file ?? '', params: p.params }));
}

function crashed(err) {
  process.stdout.write(JSON.stringify({
    ok: false,
    crashed: true,
    problems: [{ code: 'EDITOR_VALIDATOR', level: 'problem', where: '', message: '调用原版检查器失败', fix: '确认原版能正常启动；如果一直这样，请把下面的信息报给编辑器。', detail: String(err?.stack ?? err) }],
    warnings: [],
  }));
}
