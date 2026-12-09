// 工程文件的保存和读取：<数据目录>/projects/<id>.json，写入时先写临时文件再改名，避免写坏。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newProject, PROJECT_FORMAT, changeCount, freePluginId } from '../core/project.js';

export class ProjectStore {
  /** @param {string} dataDir */
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'projects');
    /** 这次打开编辑器时挪走的旧工程（名字），首页提示一次 */
    this.retired = [];
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** @param {string} id */
  file(id) {
    if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new Error(`工程 id 不合法：${id}`);
    return path.join(this.dir, `${id}.json`);
  }

  /** 所有工程的摘要，最近修改的在前。 */
  list() {
    return this.scan().projects;
  }

  /**
   * 工程摘要，以及读不了的工程文件（被改坏、格式更新等）。读不了的文件不删，留给用户自己处理。
   * 比这个版本旧的工程（1.0.0 以前的写法）不迁移：挪到 projects/_old/，记在 retired 里告诉用户。
   * @returns {{ projects: any[], broken: { file: string, reason: string }[], retired: string[] }}
   */
  scan() {
    const projects = [];
    const broken = [];
    const retired = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const p = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
        if (Number.isInteger(p.format) && p.format < PROJECT_FORMAT) {
          const old = path.join(this.dir, '_old');
          fs.mkdirSync(old, { recursive: true });
          let dest = path.join(old, name);
          for (let i = 2; fs.existsSync(dest); i++) dest = path.join(old, name.replace(/\.json$/, `-${i}.json`));
          fs.renameSync(path.join(this.dir, name), dest);
          retired.push(String(p.name || name));
          this.retired.push(String(p.name || name));
          continue;
        }
        if (p.format !== PROJECT_FORMAT) {
          broken.push({ file: name, reason: `工程格式 ${p.format} 不是这个版本的编辑器认识的（${PROJECT_FORMAT}），可能是更新或更旧的编辑器做的` });
          continue;
        }
        if (!Array.isArray(p.changes) || typeof p.id !== 'string') throw new Error('缺少必要的内容');
        projects.push({ id: p.id, name: p.name, pluginId: p.pluginId, gameVersion: p.gameVersion, changes: changeCount(p), updatedAt: p.updatedAt });
      } catch (err) {
        broken.push({ file: name, reason: err instanceof SyntaxError ? '文件内容不是完整的 JSON（可能被改坏了或没写完）' : err instanceof Error ? err.message : String(err) });
      }
    }
    projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return { projects, broken, retired };
  }

  /** @param {string} id @returns {import('../core/project.js').Project} */
  get(id) {
    const p = JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
    if (p.format !== PROJECT_FORMAT) throw new Error(`工程格式 ${p.format} 不受支持`);
    return p;
  }

  /** @param {import('../core/project.js').Project} project */
  save(project) {
    // 每存一次加一：界面用它判断导出检查的结果是不是旧的
    project.rev = (Number(project.rev) || 0) + 1;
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

  /**
   * 拷贝一个工程：内容原样照搬，换新的工程 id、名字、插件 id（freePluginId）和游戏版本，两份以后各改各的。
   * @param {import('../core/project.js').Project} project
   * @param {{ name: string, gameVersion: string, now?: string }} o
   */
  copy(project, { name, gameVersion, now = new Date().toISOString() }) {
    const id = crypto.randomBytes(4).toString('hex');
    const pluginId = freePluginId(project.pluginId, id, this.scan().projects.map((p) => p.pluginId));
    const copy = { ...structuredClone(project), id, name, pluginId, gameVersion, createdAt: now, updatedAt: now };
    delete copy.rev;
    return this.save(copy);
  }

  /** @param {string} id */
  remove(id) {
    fs.rmSync(this.file(id), { force: true });
  }
}
