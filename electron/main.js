// 桌面应用的主进程：启动编辑器服务，打开窗口。游戏服务器由编辑器服务按需启动，退出时一并关闭。
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditor } from '../src/server/app.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 命令行中的 --game <目录> 或 --game=<目录>（开发和冒烟测试时使用；另有 --data、--port）。 */
function argValue(name) {
  const argv = process.argv;
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  return argv[i].includes('=') ? argv[i].slice(argv[i].indexOf('=') + 1) : argv[i + 1];
}

/** @type {Awaited<ReturnType<typeof createEditor>> | null} */
let editor = null;
/** @type {BrowserWindow | null} */
let win = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(start).catch((err) => {
    dialog.showErrorBox('编辑器启动失败', String(err?.stack ?? err));
    app.exit(1);
  });
}

async function start() {
  editor = await createEditor({
    dataDir: argValue('data') ?? app.getPath('userData'),
    gameDir: argValue('game'),
    port: Number(argValue('port') ?? 0),
    log: (msg) => console.log(msg),
    // 开房使用的 frp 令牌先用系统钥匙串加密再保存（macOS 钥匙串、Windows DPAPI）
    secrets: safeStorage.isEncryptionAvailable()
      ? { encrypt: (text) => safeStorage.encryptString(text).toString('base64'), decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')) }
      : null,
    // 插件管理的“在文件夹中显示”：使用系统的访达 / 资源管理器
    reveal: (target) => shell.showItemInFolder(target),
  });
  ipcMain.handle('pick-folder', async () => {
    const result = await dialog.showOpenDialog(win, { title: '选择“卫戍协议”原版所在的文件夹', properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  createWindow();
  app.on('activate', () => {
    if (!win) createWindow();
  });
}

function createWindow() {
  const origin = new URL(editor.url).origin;
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    title: '卫戍协议编辑器',
    backgroundColor: '#f6f6f4',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  // 编辑器以外的链接（例如“打开游戏”）交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) {
      event.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
  win.on('closed', () => {
    win = null;
  });
  win.loadURL(editor.url);
}

app.on('window-all-closed', () => app.quit());

let quitting = false;
app.on('before-quit', (event) => {
  if (quitting || !editor) return;
  event.preventDefault();
  quitting = true;
  // 清理（关闭游戏服务器、隧道）最多等待 15 秒，卡住时也要能够退出
  const giveUp = new Promise((resolve) => setTimeout(resolve, 15_000));
  Promise.race([editor.close(), giveUp]).finally(() => app.quit());
});
