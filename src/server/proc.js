// 运行原版自身脚本（启动器、准备步骤）的子进程：使用查找到的 Node（runtime.js），单独一个进程组，停止时整组结束。
import { spawn, execFile } from 'node:child_process';
import { findNode, requiredMajor, runtimeEnv } from './runtime.js';

const IS_WIN = process.platform === 'win32';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 仅用于与其他 Promise 竞速的计时器：不阻止进程退出。 */
const deadline = (ms) => new Promise((r) => setTimeout(r, ms).unref());

/**
 * 用真正的 Node 运行原版的脚本（找不到时退回 Electron + ELECTRON_RUN_AS_NODE，见 runtime.js）。
 * @param {string[]} args 脚本路径和参数
 * @param {{ cwd: string, env?: Record<string, string>, runtime?: import('./runtime.js').NodeRuntime }} o cwd 为原版目录
 */
export function spawnScript(args, { cwd, env = {}, runtime = findNode({ minMajor: requiredMajor(cwd) }) }) {
  return spawn(runtime.path, args, {
    cwd,
    env: runtimeEnv(runtime, { ...process.env, ...env, NO_COLOR: '1' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    // 单独的进程组，停止时连同其启动的子进程一起停止
    detached: !IS_WIN,
    windowsHide: true,
  });
}

/** 把输出按行交给 onLine（去掉终端颜色和空行）。 */
export function readLines(child, onLine) {
  for (const stream of [child.stdout, child.stderr]) {
    let rest = '';
    stream.on('data', (d) => {
      const parts = (rest + d).split(/\r?\n|\r/);
      rest = parts.pop() ?? '';
      for (const line of parts) {
        // 去掉终端颜色码（以 ESC 开头，有意写在正则中）
        // eslint-disable-next-line no-control-regex
        const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
        if (clean.trim()) onLine(clean);
      }
    });
    stream.on('end', () => {
      // eslint-disable-next-line no-control-regex
      if (rest.trim()) onLine(rest.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''));
      rest = '';
    });
  }
}

/** 进程组中是否还有存活的进程（仅用于非 Windows 系统）。 */
function groupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 结束 spawnScript 启动的进程及其子进程。
 * 先只通知主进程（原版的启动器会转告服务器，服务器正常收尾）；主进程退出后组内仍有进程时，再通知整个组，最后强制结束。
 * Windows 没有信号，直接结束整棵进程树。
 * @param {import('node:child_process').ChildProcess} child
 */
export async function stopTree(child) {
  const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((r) => child.once('exit', r));
  if (IS_WIN) {
    await new Promise((r) => execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => r()));
    await Promise.race([exited, deadline(5000)]);
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    /* 已退出 */
  }
  await Promise.race([exited, deadline(8000)]);
  const pid = child.pid;
  if (!pid || !groupAlive(pid)) return;
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    /* 已退出 */
  }
  for (let i = 0; i < 20 && groupAlive(pid); i++) await sleep(150);
  if (groupAlive(pid)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* 已退出 */
    }
  }
}
