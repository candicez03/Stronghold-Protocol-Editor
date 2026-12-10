// 原版游戏服务器：作为子进程启动和停止（开启沙箱脚本，召唤物等脚本插件需要）。
// 端口上已有原版在运行时（例如用户用原版的启动脚本自行启动），直接使用，不另行启动。
//
// 使用原版自带的启动器 scripts/launch.mjs（会先应用已解压的更新包），但始终跳过其准备步骤（--no-setup）：
// 准备步骤每次都会重试下载素材来源中本就不存在的文件，网络较差时需要等待很久。美术和音频由 assets.js
// 单独下载，用户可以看到进度、可以取消，结果会被记录。没有启动器的旧版安装直接运行 server/index.js。
//
// 只监听本机（HOST=127.0.0.1）：朋友一律通过开房的网关（gateway.js）进入，网关会屏蔽原版的插件工作室。
//
// 子进程使用真正的 Node（runtime.js：安装包自带一份，用户无需另行安装）。不能用 Electron 代替：原版的沙箱子进程会丢弃
// ELECTRON_RUN_AS_NODE，导致脚本插件无法进入房间。
import fs from 'node:fs';
import path from 'node:path';
import { readLines, spawnScript, stopTree } from './proc.js';
import { describeRuntime, findNode, requiredMajor } from './runtime.js';

/** @typedef {'stopped'|'starting'|'running'|'external'|'error'} GameStatus */

const HEALTH_TIMEOUT_MS = 1500;
/** 既没有新的输出、又长时间无法连接时，判定为启动失败。 */
const STALL_MS = 90_000;

/**
 * 判断端口上的服务是否为原版游戏服务器。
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class GameServer {
  /**
   * @param {{ port?: number, log?: (line: string) => void, env?: Record<string, string> }} [o]
   */
  constructor({ port = 3000, log = () => {}, env = {} } = {}) {
    this.port = port;
    this.log = log;
    this.extraEnv = env;
    /** @type {GameStatus} */
    this.status = 'stopped';
    this.error = null;
    /** @type {import('node:child_process').ChildProcess | null} */
    this.child = null;
    /** @type {string[]} */
    this.lines = [];
    this.root = null;
    /** @type {import('./runtime.js').NodeRuntime | null} 自行启动时使用的 Node */
    this.runtime = null;
    this.lastOutput = 0;
    /** @type {Promise<void>} */
    this.settled = Promise.resolve();
  }

  get url() {
    return `http://localhost:${this.port}/`;
  }

  /** 编辑器自行启动的服务器是否正在运行或启动中。 */
  get busy() {
    return this.child !== null;
  }

  /** 供界面显示的状态。 */
  info() {
    const rt = this.child || this.status === 'running' ? this.runtime : null;
    return {
      status: this.status,
      url: this.url,
      port: this.port,
      error: this.error,
      log: this.lines.slice(-40),
      runtime: rt ? describeRuntime(rt) : null,
      // 找不到真正的 Node，退回使用 Electron：脚本插件无法进入房间
      runtimeWarning: rt && !rt.ok ? '没有找到 Node.js（22 或以上），游戏正在使用编辑器内置的运行时，带脚本的插件（召唤物、修改官方盟约效果等）无法进入房间。请安装 Node.js 后重启游戏，或者使用安装包版的编辑器（自带 Node）。' : null,
    };
  }

  remember(line) {
    this.lines.push(line);
    this.log(`[game] ${line}`);
    if (this.lines.length > 400) this.lines.splice(0, this.lines.length - 400);
    this.lastOutput = Date.now();
  }

  /** 刷新状态：子进程不存在时，检查端口上是否有其他方式启动的原版。 */
  async refresh() {
    if (this.child) return this.info();
    this.status = (await probeGame(this.port)) ? 'external' : this.status === 'error' ? 'error' : 'stopped';
    return this.info();
  }

  /**
   * 开始启动并立即返回（状态为 starting）；界面轮询 info()。`settled` 在连接成功或失败时完成。
   * 已在运行（自行启动或其他方式启动）时不做任何操作。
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
    const args = fs.existsSync(launcher) ? [launcher, '--no-setup'] : [path.join(root, 'server', 'index.js')];
    this.runtime = findNode({ minMajor: requiredMajor(root) });
    this.remember(`用${describeRuntime(this.runtime)}启动原版`);
    const child = spawnScript(args, {
      cwd: root,
      runtime: this.runtime,
      // 测试模式：可以创建测试房间（对局中按 ` 打开测试面板，获取干员、叠加层数），用于测试插件。原版只在仅监听本机时允许
      env: { HOST: '127.0.0.1', SP_TEST_MODE: '1', ...this.extraEnv, PORT: String(this.port), SP_NO_BROWSER: '1', SP_PLUGIN_SCRIPTS: 'sandbox' },
    });
    this.child = child;
    this.lastOutput = Date.now();
    readLines(child, (line) => this.remember(line));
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

  /** 等待连接成功；长时间无响应时停止。 */
  async watch(child) {
    while (this.child === child) {
      if (await probeGame(this.port)) {
        if (this.child === child) this.status = 'running';
        return;
      }
      if (Date.now() - this.lastOutput > STALL_MS) {
        this.error = '原版游戏服务器启动超时（一分多钟没有任何输出）。';
        await this.stop();
        this.status = 'error';
        return;
      }
      await sleep(500);
    }
  }

  /** 停止自行启动的服务器（不处理其他方式启动的服务器）。 */
  async stop() {
    const child = this.child;
    if (!child) {
      if (this.status !== 'external') this.status = 'stopped';
      return this.info();
    }
    this.status = 'stopped';
    this.child = null;
    await stopTree(child);
    return this.info();
  }
}
