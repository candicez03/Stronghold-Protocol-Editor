// 调用原版检查器（validate-child.mjs）检查导出的插件。
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 打包后这个脚本在 app.asar.unpacked 里（package.json 的 asarUnpack），子进程从那里读取
const CHILD = fileURLToPath(new URL('./validate-child.mjs', import.meta.url)).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

/**
 * @typedef {{ code: string, level: string, where: string, message: string, fix: string, detail: string }} Issue
 * @typedef {{ ok: boolean, problems: Issue[], warnings: Issue[], crashed?: boolean }} ValidationResult
 */

/**
 * @param {string} gameDir @param {string} pluginDir
 * @param {{ timeoutMs?: number }} [o]
 * @returns {Promise<ValidationResult>}
 */
export function validatePlugin(gameDir, pluginDir, { timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CHILD, gameDir, pluginDir],
      // 在 Electron 里 process.execPath 是 Electron 本身，这个变量让它按 Node 运行
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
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
