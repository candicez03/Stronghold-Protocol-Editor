#!/usr/bin/env node
// 开发时启动桌面应用：npm start -- [--game <原版目录>]
// 去掉 ELECTRON_RUN_AS_NODE：有些终端环境（例如本身跑在 Electron 里的工具）会设置它，Electron 就会当成 Node 运行。
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const electron = createRequire(import.meta.url)('electron');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [root, ...process.argv.slice(2)], { stdio: 'inherit', env });
child.on('exit', (code) => process.exit(code ?? 0));
