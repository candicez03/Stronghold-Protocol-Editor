// 原版游戏服务器：作为子进程启动和停止（开启沙箱脚本，以后的召唤物插件要用）。
// 端口上已经有一个原版在运行时（例如用户自己用原版的启动脚本开的），直接使用它，不另起一个。
import { spawn } from 'node:child_process';

/** @typedef {'stopped'|'starting'|'running'|'external'|'error'} GameStatus */

const HEALTH_TIMEOUT_MS = 1500;
const START_TIMEOUT_MS = 90_000;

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
      if (!line.trim()) continue;
      this.lines.push(line);
      this.log(`[game] ${line}`);
    }
    if (this.lines.length > 400) this.lines.splice(0, this.lines.length - 400);
  }

  /** 刷新状态：子进程不在时，看看端口上是不是有别人开的原版。 */
  async refresh() {
    if (this.child) return this.info();
    this.status = (await probeGame(this.port)) ? 'external' : this.status === 'error' ? 'error' : 'stopped';
    return this.info();
  }

  /**
   * 启动。已经在运行（自己的或别人的）时什么也不做。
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
    const child = spawn(process.execPath, ['server/index.js'], {
      cwd: root,
      env: {
        ...process.env,
        ...this.extraEnv,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: String(this.port),
        SP_NO_BROWSER: '1',
        SP_PLUGIN_SCRIPTS: 'sandbox',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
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
      this.status = 'error';
      this.error = `无法启动原版游戏服务器：${err.message}`;
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (this.child === child && Date.now() < deadline) {
      if (await probeGame(this.port)) {
        this.status = 'running';
        return this.info();
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (this.child === child) {
      this.error = '原版游戏服务器启动超时。';
      await this.stop();
      this.status = 'error';
    }
    return this.info();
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
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
    return this.info();
  }
}
