// 工程文件的保存和读取：<数据目录>/projects/<id>.json，写入时先写临时文件再改名，避免写坏。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newProject, PROJECT_FORMAT } from '../core/project.js';

export class ProjectStore {
  /** @param {string} dataDir */
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'projects');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** @param {string} id */
  file(id) {
    if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new Error(`工程 id 不合法：${id}`);
    return path.join(this.dir, `${id}.json`);
  }

  /** 所有工程的摘要，最近修改的在前。 */
  list() {
    const out = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const p = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
        if (p.format !== PROJECT_FORMAT) continue;
        out.push({ id: p.id, name: p.name, pluginId: p.pluginId, gameVersion: p.gameVersion, changes: p.changes.length + (p.bonds?.length ?? 0) + (p.summons?.length ?? 0), updatedAt: p.updatedAt });
      } catch {
        // 读不了的文件跳过，不影响其他工程
      }
    }
    return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  /** @param {string} id @returns {import('../core/project.js').Project} */
  get(id) {
    const p = JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
    if (p.format !== PROJECT_FORMAT) throw new Error(`工程格式 ${p.format} 不受支持`);
    return p;
  }

  /** @param {import('../core/project.js').Project} project */
  save(project) {
    const file = this.file(project.id);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(project, null, 2)}\n`);
    fs.renameSync(tmp, file);
    return project;
  }

  /**
   * 新建并保存一个工程。
   * @param {{ name: string, gameVersion: string, pluginId?: string }} o
   */
  create({ name, gameVersion, pluginId }) {
    const id = crypto.randomBytes(4).toString('hex');
    const project = newProject({ id, name, gameVersion, pluginId: pluginId || `edit-${id}` });
    return this.save(project);
  }

  /** @param {string} id */
  remove(id) {
    fs.rmSync(this.file(id), { force: true });
  }
}
