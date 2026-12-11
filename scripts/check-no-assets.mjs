#!/usr/bin/env node
// 防止游戏素材进入仓库：《明日方舟》的美术、模型、音频和数据版权归鹰角及其授权方（见 NOTICE.md），
// 编辑器只在运行时引用这些素材，仓库和发布包中不能包含任何一个。
// 检查 git 跟踪的所有文件：官方素材格式、本地提取目录、过大的文件。
import { statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 官方客户端和原版素材包中的格式：Unity AssetBundle、Spine 模型、CRI 音频和视频。 */
export const BLOCKED_EXTENSIONS = ['.ab', '.skel', '.atlas', '.unity3d', '.bundle', '.acb', '.awb', '.usm'];
/** 本地运行时和提取目录。 */
export const BLOCKED_DIRS = ['.runtime/', '.cache/', 'assets/local/'];
/** 单个文件的大小上限。编辑器自身的图标和截图都远小于该值。 */
export const MAX_BYTES = 3 * 1024 * 1024;

/** @param {{path: string, size: number}[]} files @returns {string[]} */
export function findViolations(files) {
  const problems = [];
  for (const { path: p, size } of files) {
    const lower = p.toLowerCase();
    const ext = path.posix.extname(lower);
    if (BLOCKED_EXTENSIONS.includes(ext)) problems.push(`${p}：${ext} 是游戏素材格式，不能提交`);
    const dir = BLOCKED_DIRS.find((d) => lower.startsWith(d) || lower.includes(`/${d}`));
    if (dir) problems.push(`${p}：${dir} 下是本地运行时或提取的素材，不能提交`);
    if (size > MAX_BYTES) problems.push(`${p}：${(size / 1024 / 1024).toFixed(1)} MB，超过 ${MAX_BYTES / 1024 / 1024} MB 上限`);
  }
  return problems;
}

function main() {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  const files = tracked.map((p) => {
    let size = 0;
    try {
      size = statSync(path.join(ROOT, p)).size;
    } catch {
      size = 0; // 已从工作区删除但仍在索引中的文件
    }
    return { path: p, size };
  });
  const problems = findViolations(files);
  for (const msg of problems) console.error(process.env.GITHUB_ACTIONS ? `::error::${msg}` : msg);
  if (problems.length) {
    console.error('游戏素材不能进仓库，见 NOTICE.md。');
    return 1;
  }
  console.log(`素材检查通过（${files.length} 个文件）。`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
