// 调用原版检查器（validate-child.mjs）检查导出的插件。
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findNode, requiredMajor, runtimeEnv } from './runtime.js';

// 打包后这个脚本在 app.asar.unpacked 里（package.json 的 asarUnpack），子进程从那里读取
const CHILD = fileURLToPath(new URL('./validate-child.mjs', import.meta.url)).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

/**
 * @typedef {{ code: string, level: string, where: string, message: string, fix: string, detail: string }} Issue
 * @typedef {{ ok: boolean, problems: Issue[], warnings: Issue[], crashed?: boolean }} ValidationResult
 */

/**
 * 和游戏服务器用同一个 Node（runtime.js）：脚本插件还要过一遍原版进房间时的检查（沙箱子进程里试运行），
 * 这一步在 Electron 冒充的 Node 下会失败，正好和进房间时的结果一致。
 * @param {string} gameDir @param {string} pluginDir
 * @param {{ timeoutMs?: number, version?: string | null, runtime?: import('./runtime.js').NodeRuntime }} [o] version：工程的游戏版本，进房间检查用
 * @returns {Promise<ValidationResult>}
 */
export function validatePlugin(gameDir, pluginDir, { timeoutMs = 120_000, version = null, runtime = findNode({ minMajor: requiredMajor(gameDir) }) } = {}) {
  return new Promise((resolve) => {
    execFile(
      runtime.path,
      [CHILD, gameDir, pluginDir, ...(version ? [version] : [])],
      { env: runtimeEnv(runtime, process.env), timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve({
            ok: false,
            crashed: true,
            problems: [{
              code: 'EDITOR_VALIDATOR',
              level: 'problem',
              where: '',
              message: err?.killed ? '原版检查器超时' : '原版检查器没有给出结果',
              fix: '确认原版能正常启动。',
              detail: String(stderr || err?.message || '').slice(0, 4000),
            }],
            warnings: [],
          });
        }
      },
    );
  });
}
