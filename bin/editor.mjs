#!/usr/bin/env node
// 不打开桌面窗口，只启动编辑器服务（用于开发和调试）。
//
//   node bin/editor.mjs [--game <原版目录>] [--port 3100] [--data <数据目录>]
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createEditor } from '../src/server/app.js';

const { values } = parseArgs({
  options: {
    game: { type: 'string' },
    port: { type: 'string', default: '3100' },
    data: { type: 'string', default: path.join(os.homedir(), '.stronghold-protocol-editor') },
  },
});

const editor = await createEditor({
  dataDir: path.resolve(values.data),
  gameDir: values.game ? path.resolve(values.game) : undefined,
  port: Number(values.port),
  log: (msg) => console.log(msg),
});
console.log(`编辑器已启动：${editor.url}`);
if (!editor.install) console.log('尚未选择原版目录。请打开上面的地址并在页面中填写，或者使用 --game 指定。');
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => editor.close().then(() => process.exit(0)));
