// 内容目录：某个游戏版本里每类内容的列表和详情（官方值）。项目里的改动由 api 层叠加。
import { KINDS } from '../core/kinds.js';
import { numericFields } from '../core/fields.js';
import { stripRich, mainDescription } from '../core/desc.js';

const RANK = { NORMAL: '普通', ELITE: '精英', BOSS: '领袖' };

export class Catalog {
  /** @param {import('./install.js').GameInstall} install @param {string} versionId */
  constructor(install, versionId) {
    this.install = install;
    this.versionId = versionId;
    /** @type {Map<string, string> | null} */
    this._chessNames = null;
  }

  /** @param {string} name */
  table(name) {
    return this.install.table(this.versionId, name);
  }

  /** chessId → 干员名。 */
  chessName(chessId) {
    if (!this._chessNames) {
      this._chessNames = new Map(Object.entries(this.table('chess')).map(([id, c]) => [id, c.name]));
    }
    return this._chessNames.get(chessId) ?? chessId;
  }

  /** @param {string} kind @param {string} id */
  record(kind, id) {
    const def = KINDS[kind];
    if (!def) return null;
    return this.table(def.table)[id] ?? null;
  }

  /** 列表里一行的名字和副标题。 */
  heading(kind, id, r) {
    switch (kind) {
      case 'bond':
        return { name: r.name, sub: `${r.isCore ? '核心盟约' : '附加盟约'} · ${(r.thresholds ?? []).join(' / ')} 人` };
      case 'band':
        return { name: r.name, sub: r.effectName ?? '' };
      case 'enemy':
        return { name: r.name, sub: [RANK[r.rank] ?? r.rank, id.replace(/^enemy_/, '')].filter(Boolean).join(' · ') };
      case 'item':
        return { name: r.isGolden ? `${r.name}（进阶）` : r.name, sub: [`${r.tier ?? '?'} 阶`, r.price != null ? `价格 ${r.price}` : ''].filter(Boolean).join(' · ') };
      case 'garrison': {
        const owners = [...new Set((r.owners ?? []).map((c) => this.chessName(c)))];
        return { name: owners.length ? `${owners.join('、')}的特质` : id, sub: stripRich(r.desc).slice(0, 40) };
      }
      case 'token': {
        const owners = [...new Set((r.owners ?? []).map((c) => this.chessName(c)))];
        return { name: r.name, sub: owners.length ? `来自 ${owners.join('、')}` : '' };
      }
      default:
        return { name: r.name ?? id, sub: '' };
    }
  }

  /**
   * 某类内容的列表。
   * @param {string} kind @param {string} [query]
   */
  list(kind, query = '') {
    const def = KINDS[kind];
    if (!def) return [];
    const q = query.trim().toLowerCase();
    const rows = [];
    for (const [id, r] of Object.entries(this.table(def.table))) {
      const { name, sub } = this.heading(kind, id, r);
      if (q) {
        const desc = mainDescription(r)?.text ?? '';
        const hay = `${name} ${sub} ${id} ${stripRich(desc)}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      rows.push({ id, name, sub });
    }
    return rows;
  }

  /**
   * 详情：官方记录的摘要、描述和数值字段。
   * @param {string} kind @param {string} id
   */
  detail(kind, id) {
    const r = this.record(kind, id);
    if (!r) return null;
    const def = KINDS[kind];
    const { name, sub } = this.heading(kind, id, r);
    const out = {
      kind,
      file: def.table,
      id,
      name,
      sub,
      fields: numericFields(r, kind),
      descriptions: describe(kind, r),
    };
    if (kind === 'bond') {
      out.bond = {
        thresholds: r.thresholds ?? [],
        isCore: !!r.isCore,
        countMode: r.countMode,
        members: (r.visibleMembers ?? r.members ?? []).map((c) => ({ id: c, name: this.chessName(c) })),
        effectDescParams: r.effectDescParams ?? [],
        template: r.effectDesc ?? null,
      };
    }
    return out;
  }
}

/** 详情页显示的描述：名字 + 纯文本。 */
function describe(kind, r) {
  const out = [];
  if (kind === 'bond') {
    if (r.desc) out.push({ title: '盟约说明', text: stripRich(r.desc) });
  } else if (kind === 'band') {
    if (r.desc) out.push({ title: r.effectName ?? '效果', text: stripRich(r.desc) });
  } else if (kind === 'enemy') {
    if (r.desc) out.push({ title: '敌人说明', text: stripRich(r.desc) });
    for (const a of r.abilities ?? []) if (a?.text || a?.desc) out.push({ title: '能力', text: stripRich(a.text ?? a.desc) });
  } else if (r.desc) {
    out.push({ title: '效果', text: stripRich(r.desc) });
  }
  return out;
}
