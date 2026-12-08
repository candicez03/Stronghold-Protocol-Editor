// 原版游戏服务器：作为子进程启动和停止（开启沙箱脚本，以后的召唤物插件要用）。
// 端口上已经有一个原版在运行时（例如用户自己用原版的启动脚本开的），直接使用它，不另起一个。
//
// 走原版自己的启动器 scripts/launch.mjs：它先应用解压过的更新包，再启动 server/index.js。配置都用环境变量传。
// 原版的准备步骤（tools/setup.mjs）只在还没准备过的安装上跑（没有 public/assets，例如刚解压的精简包：
// 第一次会下载美术和音频，可能要几分钟；没有终端时它不会提问）。准备过的安装每次都跑会去重试下载
// 缺的文件，网络不好时要等很久；补素材请用原版自己的启动脚本。没有启动器的安装直接运行 server/index.js。
//
// 子进程用编辑器自己的运行时（process.execPath + ELECTRON_RUN_AS_NODE），用户不需要另装 Node.js。
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** @typedef {'stopped'|'starting'|'running'|'external'|'error'} GameStatus */

const HEALTH_TIMEOUT_MS = 1500;
/** 既没有新的输出、又迟迟连不上，就算启动失败（下载素材时会一直有输出，不会误判）。 */
const STALL_MS = 180_000;
const IS_WIN = process.platform === 'win32';

/**
 * 端口上的服务是不是原版游戏服务器。
 * @param {number} port
 * @returns {Promise<{ app: string } | null>}
 */
export async function probeGame(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.ok === true && typeof body.app === 'string' && body.content ? { app: body.app } : null;
  } catch {
    return null;
  }
}

/** 一个进程组里还有没有活着的进程（只用于非 Windows）。 */
function groupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 只用来和别的 Promise 赛跑的计时器：不拖住进程退出。 */
const deadline = (ms) => new Promise((r) => setTimeout(r, ms).unref());

export class GameServer {
  /**
   * @param {{ port?: number, log?: (line: string) => void, env?: Record<string, string>, setup?: 'auto' | boolean }} [o]
   *   setup：原版的准备步骤。auto = 没准备过才跑；false = 不跑（测试用）
   */
  constructor({ port = 3000, log = () => {}, env = {}, setup = 'auto' } = {}) {
    this.port = port;
    this.log = log;
    this.extraEnv = env;
    this.setup = setup;
    /** @type {GameStatus} */
    this.status = 'stopped';
    this.error = null;
    /** @type {import('node:child_process').ChildProcess | null} */
    this.child = null;
    /** @type {string[]} */
    this.lines = [];
    this.root = null;
    this.lastOutput = 0;
    /** @type {Promise<void>} */
    this.settled = Promise.resolve();
  }

  get url() {
    return `http://localhost:${this.port}/`;
  }

  /** 给界面看的状态。 */
  info() {
    return { status: this.status, url: this.url, port: this.port, error: this.error, log: this.lines.slice(-40) };
  }

  remember(text) {
    for (const line of String(text).split(/\r?\n/)) {
      // 去掉终端颜色
      const clean = line.replace(/\x1b\[[0-9;]*m/g, '');
      if (!clean.trim()) continue;
      this.lines.push(clean);
      this.log(`[game] ${clean}`);
    }
    if (this.lines.length > 400) this.lines.splice(0, this.lines.length - 400);
    this.lastOutput = Date.now();
  }

  /** 刷新状态：子进程不在时，看看端口上是不是有别人开的原版。 */
  async refresh() {
    if (this.child) return this.info();
    this.status = (await probeGame(this.port)) ? 'external' : this.status === 'error' ? 'error' : 'stopped';
    return this.info();
  }

  /**
   * 开始启动，马上返回（状态是 starting）；界面轮询 info()。`settled` 在连上或失败时完成。
   * 已经在运行（自己的或别人的）时什么也不做。
   * @param {string} root 原版目录
   */
  async start(root) {
    if (this.child && this.root === root) return this.info();
    if (this.child) await this.stop();
    if (await probeGame(this.port)) {
      this.status = 'external';
      return this.info();
    }
    this.root = root;
    this.error = null;
    this.status = 'starting';
    this.lines = [];
    const launcher = path.join(root, 'scripts', 'launch.mjs');
    const setup = this.setup === 'auto' ? !fs.existsSync(path.join(root, 'public', 'assets')) : this.setup;
    if (setup) this.remember('第一次启动：原版正在准备（下载美术和音频，可能要几分钟）…');
    const args = fs.existsSync(launcher) ? [launcher, ...(setup ? [] : ['--no-setup'])] : [path.join(root, 'server', 'index.js')];
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: {
        ...process.env,
        ...this.extraEnv,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: String(this.port),
        SP_NO_BROWSER: '1',
        SP_PLUGIN_SCRIPTS: 'sandbox',
        NO_COLOR: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      // 自己一个进程组，停止时连同启动器带起来的准备步骤和服务器一起停
      detached: !IS_WIN,
      windowsHide: true,
    });
    this.child = child;
    this.lastOutput = Date.now();
    child.stdout.on('data', (d) => this.remember(d));
    child.stderr.on('data', (d) => this.remember(d));
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.status === 'starting' || this.status === 'running') {
        this.status = 'error';
        this.error = `原版游戏服务器意外退出（${signal ?? `退出码 ${code}`}）。下面是它最后的输出。`;
      } else {
        this.status = 'stopped';
      }
    });
    child.on('error', (err) => {
      if (this.child !== child) return;
      this.child = null;
      this.status = 'error';
      this.error = `无法启动原版游戏服务器：${err.message}`;
    });
    this.settled = this.watch(child);
    return this.info();
  }

  /** 等它连上；太久没动静就停掉。 */
  async watch(child) {
    while (this.child === child) {
      if (await probeGame(this.port)) {
        if (this.child === child) this.status = 'running';
        return;
      }
      if (Date.now() - this.lastOutput > STALL_MS) {
        this.error = '原版游戏服务器启动超时（几分钟没有任何输出）。';
        await this.stop();
        this.status = 'error';
        return;
      }
      await sleep(500);
    }
  }

  /** 停止自己启动的服务器（别人开的不管）。 */
  async stop() {
    const child = this.child;
    if (!child) {
      if (this.status !== 'external') this.status = 'stopped';
      return this.info();
    }
    this.status = 'stopped';
    this.child = null;
    const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((r) => child.once('exit', r));
    if (IS_WIN) {
      // Windows 没有信号：结束整棵进程树
      await new Promise((r) => execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => r()));
      await Promise.race([exited, deadline(5000)]);
      return this.info();
    }
    // 先只通知启动器（它会转告服务器，服务器正常收尾）；启动器退出后组里还有进程（例如准备步骤），再通知整个组
    try {
      child.kill('SIGTERM');
    } catch {
      /* 已经退出 */
    }
    await Promise.race([exited, deadline(8000)]);
    const pid = child.pid;
    if (pid && groupAlive(pid)) {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        /* 已经退出 */
      }
      for (let i = 0; i < 20 && groupAlive(pid); i++) await sleep(150);
      if (groupAlive(pid)) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          /* 已经退出 */
        }
      }
    }
    return this.info();
  }
}
