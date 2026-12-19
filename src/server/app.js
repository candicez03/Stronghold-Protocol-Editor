// 编辑器服务：本机 HTTP 服务器，提供网页界面和 JSON 接口。桌面窗口和朋友的浏览器使用同一套网页。
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { openInstall, InstallError } from './install.js';
import { Catalog } from './catalog.js';
import { ProjectStore } from './projects.js';
import { buildPlugin, writePlugin, ExportError, traitContext, projectTables, shopSource, unitSource } from './exporter.js';
import { setRoster, normalizeRoster, isShopRecord, rosterUsed, moveMemberSide, SIDE_BLOCK } from '../core/roster.js';
import { validatePlugin } from './validate.js';
import { boundsFor } from './bounds.js';
import { GameServer } from './gameServer.js';
import { AssetTask, assetStatus } from './assets.js';
import { OriginalDownloader, DownloadError } from './download.js';
import { ORIGINAL } from './original.js';
import { Room, RoomError } from './room.js';
import { GuestDesk, GuestError } from './guest.js';
import { PluginShelf, PluginError } from './plugins.js';
import { chatComplete, checkBaseUrl, AiError } from './ai.js';
import { rulesDoc, bondTask, taskPackage, parseReply, checkReply, applyProposal, proposalLines, AI_PRESETS,
  THREAD_LIMITS, replyProse, cleanThread, extendThread, threadView, threadMessages, followupPackage } from '../core/ai.js';
import { Trial } from './trial.js';
import { draftPlan, applyPlan, mergeTodos, todoStatus, PLAN_LIMITS, normalizeSwitches, moveInItems } from '../core/plan.js';
import { normalizeBandAddon, setBandAddon, checkBandAddon, bandRuleLines, editedBand } from '../core/bands.js';
import { blocksDoc, blocksTask, checkBlocksReply, BLOCK_AI_LIMITS } from '../core/rules/aiBlocks.js';
import { poolList } from '../core/rules/pools.js';
import { KINDS, SIDEBAR_KINDS, KIND_OF_TABLE } from '../core/kinds.js';
import { setNumber, setText, removeChange, changesOf, changeKey, toPatchOps, PLUGIN_ID_RE, DEFAULT_LICENSE, HOMEPAGE_RE, pluginMeta, parseAuthors, changeCount } from '../core/project.js';
import { pathKey, getAt } from '../core/fields.js';
import { literalMentions, stripRich } from '../core/desc.js';
import { friendlyNumber } from '../core/labels.js';
import {
  addBond, updateBond, removeBond, checkBond, describeBond, bondRecordId, pngProblem, FACTIONS, COUNT_MODES, DIY_SLOTS,
  normalizeAddon, setAddon, checkAddon, addonUsed, addonTexts, droppableTiers, officialTierLines, editedRecord, spawnedSummons, summonUsers, summonOtherUsers, SUMMON_PLACES, tierNumberKeys, placeSummon,
} from '../core/bonds.js';
import { operatorOf, checkTrait, checkJoin, normalizeTrait, normalizeJoin, traitEffectText, traitParts, triggeredParts, officialTraitText, setTrait, removeTrait, setJoin, TRAIT_KINDS } from '../core/traits.js';
import { ruleText } from '../core/rules/ir.js';
import { addSummon, updateSummon, removeSummon, checkSummon, summonRecordId, summonDesc, ATTACK_STYLES, SUMMON_STATS, ATK_SCALE, SKILL_FIELDS, SKILL_TRIGGERS, SKILL_ATTACKS, RANGE_VIEW, RANGE_FAR, RANGE_PRESETS, summonFromToken, summonName } from '../core/summons.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** 编辑器的版本号（测试版安装包为 x.y.z-dev.N），反馈问题时需要注明。 */
const EDITOR_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version ?? '?';
  } catch {
    return '?';
  }
})();
const UI_DIR = path.join(ROOT, 'src', 'ui');
const CORE_DIR = path.join(ROOT, 'src', 'core');

/** 浏览器端使用的第三方模块：URL → node_modules 中的文件。 */
const VENDOR = {
  'preact.mjs': 'preact/dist/preact.mjs',
  'preact-hooks.mjs': 'preact/hooks/dist/hooks.mjs',
  'htm.mjs': 'htm/dist/htm.module.js',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/**
 * @param {{ dataDir: string, gameDir?: string, host?: string, port?: number, gamePort?: number, log?: (msg: string) => void,
 *   downloader?: ConstructorParameters<typeof OriginalDownloader>[0],
 *   secrets?: ConstructorParameters<typeof Room>[0]['secrets'], room?: Partial<ConstructorParameters<typeof Room>[0]>,
 *   reveal?: (target: string) => Promise<void> | void }} o
 *   downloader：测试时替换下载地址和包信息；secrets：桌面版用系统钥匙串加密开房令牌；room：测试时替换开房工具和端口；
 *   reveal：桌面版调用系统的“在访达 / 资源管理器中显示”
 */
export async function createEditor({ dataDir, gameDir, host = '127.0.0.1', port = 3100, gamePort = 3000, log = () => {}, downloader: downloaderOptions = {}, secrets = null, room: roomOptions = {}, reveal = undefined }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const configFile = path.join(dataDir, 'config.json');
  /** @type {{ gameDir?: string, currentProject?: string, mirror?: boolean, assets?: Record<string, object> }} */
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch {
    config = {};
  }
  const saveConfig = () => fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  const store = new ProjectStore(dataDir);
  const game = new GameServer({ port: gamePort, log });
  // “自动试一下”：同一时间只运行一次
  const trial = new Trial({ install: () => install });
  // 美术和音频单独下载。每份原版上次的结果记录在 config.assets 中
  const assets = new AssetTask({
    log,
    onFinished: (root, result) => {
      config.assets = { ...(config.assets ?? {}), [root]: result };
      saveConfig();
    },
  });

  // 房客页：朋友从开房链接的 /editor/ 进入，查看工程并提交建议（房主在开房面板中开启）
  const guests = new GuestDesk({
    log,
    enabled: () => !!config.room?.guests,
    view: () => guestView(),
    suggest: (input) => guestSuggest(input),
    statuses: (ids) => guestStatuses(ids),
    image: (key) => {
      const look = currentProject()?.summons?.find((x) => x.key === key)?.look;
      if (look?.png) return Buffer.from(look.png, 'base64');
      // 借用官方外观：向朋友显示原版中的头像（朋友的游戏本就从这份原版加载美术）
      const file = look?.ref && install ? install.summonLookFile(look.ref) : null;
      return file ? fs.readFileSync(file) : null;
    },
    pendingCount: () => (currentProject()?.proposals ?? []).filter((x) => x.source === 'guest' && x.status === 'pending').length,
  });

  // 插件管理：原版 plugins/ 中的插件，删除时移到 plugins/_removed/
  const shelf = new PluginShelf({
    log,
    pluginsDir: () => (install ? install.pluginsDir : null),
    gameInfo: () => game.refresh(),
    versionLabel: (id) => install?.versions.find((v) => v.id === id)?.label ?? null,
    projectName: (id) => {
      try {
        return store.get(id).name;
      } catch {
        return null;
      }
    },
    ...(reveal ? { reveal } : {}),
  });
  const shelfCall = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PluginError) throw new HttpError(err.status, err.message);
      throw err;
    }
  };

  // 开房：入口设置保存在 config.room 中。GitHub 加速和下载原版共用 config.mirror
  const room = new Room({
    route: (req, res, entrance, ip) => guests.route(req, res, entrance, ip),
    dataDir,
    gamePort,
    log,
    secrets,
    settings: {
      get: () => ({ ...(config.room ?? {}), mirror: !!config.mirror }),
      set: (next) => {
        const { mirror, ...rest } = next;
        config.room = rest;
        config.mirror = !!mirror;
        saveConfig();
      },
    },
    ...roomOptions,
  });

  /** @type {import('./install.js').GameInstall | null} */
  let install = null;
  let installError = null;
  /** @type {Map<string, Catalog>} */
  const catalogs = new Map();

  async function useInstall(dir) {
    try {
      install = await openInstall(dir);
      installError = null;
      catalogs.clear();
      config.gameDir = install.root;
      saveConfig();
    } catch (err) {
      install = null;
      installError = err instanceof InstallError ? { code: err.code, message: err.message } : { code: 'INSTALL_ERROR', message: String(err) };
      throw err;
    }
  }
  const downloader = new OriginalDownloader({ log, ...downloaderOptions, onInstalled: (dir) => useInstall(dir) });
  const initialDir = gameDir || config.gameDir;
  if (initialDir) {
    try {
      await useInstall(initialDir);
    } catch {
      // 界面显示 installError，由用户重新选择
    }
  }

  const catalog = (versionId) => {
    if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
    if (!catalogs.has(versionId)) catalogs.set(versionId, new Catalog(install, versionId));
    return catalogs.get(versionId);
  };

  function currentProject() {
    if (!config.currentProject) return null;
    try {
      return store.get(config.currentProject);
    } catch {
      return null;
    }
  }
  /** 检查原版文件夹是否仍然存在（编辑器运行期间可能被移动或删除）。 */
  function requireOriginalOnDisk() {
    if (!fs.existsSync(path.join(install.root, 'package.json'))) {
      throw new HttpError(409, `找不到原版（${install.root}），可能已被移动或删除。请在“切换工程”页面点击“换一个原版…”重新选择。`);
    }
  }

  function requireProject() {
    const p = currentProject();
    if (!p) throw new HttpError(409, '请先新建或打开一个工程。');
    if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
    return p;
  }

  /** 把工程中一条记录的改动应用到官方记录的副本上，用于预览。 */
  function patchedRecord(project, file, id) {
    const record = install.table(project.gameVersion, file)[id];
    const mine = { ...project, changes: changesOf(project, file, id) };
    const { ops } = toPatchOps(mine, (f) => install.table(project.gameVersion, f));
    const copy = structuredClone(record);
    for (const op of ops) {
      let node = copy;
      for (const k of op.path.slice(0, -1)) node = node[k];
      node[op.path[op.path.length - 1]] = op.value;
    }
    return copy;
  }

  async function recordView(project, kind, id) {
    const cat = catalog(project.gameVersion);
    const detail = cat.detail(kind, id);
    if (!detail) throw new HttpError(404, `找不到 ${KINDS[kind]?.label ?? kind}：${id}`);
    const bound = await boundsFor(install, project.gameVersion);
    const mine = changesOf(project, detail.file, id);
    const byPath = new Map(mine.filter((c) => 'path' in c).map((c) => [pathKey(c.path), c]));
    const texts = mine.filter((c) => 'replace' in c).map((c) => ({ key: changeKey(c), ...c.replace }));
    const patched = patchedRecord(project, detail.file, id);
    const currentDescs = [patched.desc, patched.effectDesc, ...(patched.skills ?? []).map((s) => s?.desc)].filter((x) => typeof x === 'string');
    const fields = detail.fields.map((f) => {
      const change = byPath.get(pathKey(f.path));
      const value = change ? change.value : f.value;
      const range = f.family === 'bb' ? bound(f.key) : null;
      // 改过的数值：当前描述中仍是旧值时，提示同步
      const mentions = change ? [...new Set(currentDescs.flatMap((t) => literalMentions(t, f.value)))] : [];
      return {
        key: pathKey(f.path),
        path: f.path,
        bbKey: f.key,
        label: f.label,
        family: f.family,
        official: f.value,
        value,
        friendly: friendlyNumber(value),
        changed: !!change,
        changeKey: change ? changeKey(change) : null,
        mirrors: f.mirrors.length,
        where: whereOf(cat, f.path),
        range,
        mentions,
      };
    });
    const view = {
      kind,
      file: detail.file,
      id,
      name: detail.name,
      sub: detail.sub,
      fields,
      texts,
      descriptions: describeCurrent(kind, patched, detail),
    };
    if (detail.bond) {
      view.bond = {
        ...detail.bond,
      };
    }
    return view;
  }

  function changeList(project) {
    const rows = [];
    for (const c of project.changes) {
      const kind = KIND_OF_TABLE[c.file];
      const cat = catalog(project.gameVersion);
      const r = cat.record(kind, c.id);
      const name = r ? cat.heading(kind, c.id, r).name : c.id;
      if ('replace' in c) {
        rows.push({ key: changeKey(c), kind, kindLabel: KINDS[kind]?.label, id: c.id, name, label: '描述文字', official: c.replace.from, value: c.replace.to });
      } else {
        const official = r ? getAt(r, c.path) : null;
        const field = r ? cat.detail(kind, c.id)?.fields.find((f) => pathKey(f.path) === pathKey(c.path)) : null;
        rows.push({
          key: changeKey(c),
          kind,
          kindLabel: KINDS[kind]?.label,
          id: c.id,
          name,
          label: field?.label ?? c.path.join('.'),
          official,
          value: c.value,
          missing: !field,
        });
      }
    }
    return rows;
  }

  // ---- 切换游戏版本 ----

  /** 切换版本的工程：未提供 id 时为正在编辑的工程。工程列表中也可以直接切换（原版中没有该版本、工程无法打开时）。 */
  function projectFor(id) {
    if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
    if (!id) return requireProject();
    try {
      return store.get(String(id));
    } catch {
      throw new HttpError(404, '找不到这个工程。');
    }
  }

  function targetVersion(to) {
    const v = install.versions.find((x) => x.id === to);
    if (!v) throw new HttpError(400, `这份原版中没有游戏版本“${to}”。`);
    return v;
  }

  /** 导出检查的问题和提醒。导出出错时也作为一条问题，不使预览本身失败。 */
  function checkOn(project) {
    try {
      const { problems, warnings } = buildPlugin(project, install);
      return { problems, warnings };
    } catch (err) {
      return { problems: [{ key: 'build', message: `导出时出错：${err instanceof Error ? err.message : String(err)}` }], warnings: [] };
    }
  }

  /**
   * 切换到另一版本前预览，不做任何修改：
   * 切换后新出现的问题（目标版本没有的盟约、干员、记录等）和提醒、切换后消失的问题，
   * 以及改过的数值中两个版本官方值不同的项（改动的值原样保留，不随官方值变化）。
   */
  function versionPreview(project, to) {
    const target = targetVersion(to);
    const fromKnown = install.versions.some((v) => v.id === project.gameVersion);
    const moved = { ...project, gameVersion: to };
    const sig = (x) => `${x.key}|${x.message}`;
    const before = fromKnown ? checkOn(project) : { problems: [], warnings: [] };
    const after = checkOn(moved);
    const had = new Set([...before.problems, ...before.warnings].map(sig));
    const still = new Set(after.problems.map(sig));
    const officialDiffs = [];
    if (fromKnown) {
      const old = new Map(changeList(project).map((r) => [r.key, r]));
      for (const r of changeList(moved)) {
        const o = old.get(r.key);
        if (!o || typeof o.official !== 'number' || typeof r.official !== 'number' || o.official === r.official) continue;
        officialDiffs.push({ key: r.key, kindLabel: r.kindLabel, name: r.name, label: r.label, from: o.official, to: r.official, value: r.value });
      }
    }
    return {
      id: project.id,
      name: project.name,
      from: { id: project.gameVersion, label: install.versions.find((v) => v.id === project.gameVersion)?.label ?? project.gameVersion, known: fromKnown },
      to: { id: target.id, label: target.label },
      changes: changeCount(project),
      problems: after.problems.filter((x) => !had.has(sig(x))),
      warnings: after.warnings.filter((x) => !had.has(sig(x))),
      fixed: before.problems.filter((x) => !still.has(sig(x))),
      officialDiffs,
    };
  }

  // ---- 新建向导和待办 ----

  /** 向导识别名字用的资料：该版本的官方盟约、策略、商店和自选干员。 */
  function planCtx(project) {
    const o = bondOptions(project);
    const bands = install.table(project.gameVersion, 'bands');
    return {
      bonds: o.bonds.filter((b) => !b.isNew).map((b) => ({ id: b.id, name: b.name, thresholds: b.thresholds })),
      bands: Object.entries(bands).map(([id, r]) => ({ id, name: r.name ?? id })),
      shop: o.shop.map((x) => ({ charId: x.charId, name: x.name, faction: x.faction })),
      diy: o.diy.map((x) => ({ charId: x.charId, name: x.name, factions: x.factions })),
      others: otherChoices(project, o),
    };
  }

  /** 其他一期才有、尚未加入这一期的干员（例如第三期中的隐现）：提到或选择后加入这一期的商店或自选。 */
  function otherChoices(project, { shop, diy }) {
    const reach = rosterReach(project);
    const here = new Set([...shop, ...diy].map((x) => x.charId));
    return [...otherVersionOps(project).values()]
      .filter((x) => !here.has(x.charId))
      .map((x) => ({ charId: x.charId, name: x.name, from: x.from, faction: x.faction, canShop: reach.canShop(x.charId), canDiy: reach.canDiy(x.charId) }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
  }

  /** 顶栏、步骤条和待办面板所需：是否弹出向导、待办和未完成的数量。 */
  function planSummary(project) {
    if (!project.plan) return null;
    const todos = project.plan.todos ? todoStatus(project, { rosterUsed, addonUsed }) : [];
    return { stage: project.plan.stage, open: todos.filter((t) => !t.finished && !t.gone).length, total: todos.length, todos };
  }

  function planView(project) {
    const ctx = planCtx(project);
    const o = bondOptions(project);
    return {
      stage: project.plan?.stage ?? null,
      text: project.plan?.text ?? '',
      todos: project.plan?.todos ? todoStatus(project, { rosterUsed, addonUsed }) : [],
      limits: PLAN_LIMITS,
      // 预览中显示名字、供挑选
      bonds: ctx.bonds,
      bands: ctx.bands,
      shop: o.shop,
      diy: o.diy,
      others: ctx.others,
    };
  }

  // ---- 新盟约 ----

  function bondTables(project) {
    // chess 和 backups 使用工程的商店和自选设置
    const t = projectTables(project, install).tableOf;
    const backups = t('backups');
    return { chess: t('chess'), diy: backups.diy?.operators ?? {}, units: backups.units ?? {}, pool: new Set(backups.diy?.ownedPool ?? []), items: t('items'), bonds: t('bonds') };
  }

  /** 新建盟约时的可选项：商店干员、自选干员、势力、装备、官方图标；积木“从说明文字读”使用的原版随机池。 */
  function bondOptions(project) {
    const { chess, diy, units, items, pool } = bondTables(project);
    const reach = rosterReach(project);
    const shop = new Map();
    for (const r of Object.values(chess)) {
      if (!isShopRecord(r)) continue;
      if (!shop.has(r.charId)) shop.set(r.charId, { charId: r.charId, name: r.name, tier: r.tier, rarity: r.rarity, faction: r.nationId ?? null, bonds: r.bonds ?? [], canDiy: reach.canDiy(r.charId) });
    }
    const diyList = Object.entries(diy).map(([charId, o]) => ({
      charId,
      name: o.name ?? charId,
      rarity: o.rarity,
      factions: o.powers ?? [],
      // 在自选池中（玩家可选）。工程的“商店和自选”可以修改
      obtainable: pool.has(charId),
      hasTraitData: !!units[charId],
      // canShop / canDiy：能否换到另一边，与换边接口的检查一致
      canShop: reach.canShop(charId),
    }));
    const factions = new Map();
    const touch = (id) => {
      if (!factions.has(id)) factions.set(id, { id, label: FACTIONS[id] ?? null, shop: [], diy: [] });
      return factions.get(id);
    };
    for (const o of shop.values()) if (o.faction) touch(o.faction).shop.push(o.charId);
    for (const o of diyList) for (const f of o.factions) touch(f).diy.push(o.charId);
    const icons = install.bondIcons();
    const officialBonds = install.table(project.gameVersion, 'bonds');
    return {
      shop: [...shop.values()].sort((a, b) => a.tier - b.tier || String(a.name).localeCompare(String(b.name), 'zh')),
      diy: diyList.sort((a, b) => (b.rarity ?? 0) - (a.rarity ?? 0) || String(a.name).localeCompare(String(b.name), 'zh')),
      factions: [...factions.values()].sort((a, b) => b.shop.length + b.diy.length - (a.shop.length + a.diy.length)),
      // 进阶装备（isGolden）排在普通装备之后，名字前加“进阶”（与官方说明的“进阶<博士投影>”相同）
      items: Object.entries(items)
        .map(([id, r]) => ({ id, name: r.isGolden ? `进阶${r.name}` : r.name, tier: r.tier, type: r.itemType, golden: !!r.isGolden }))
        .sort((a, b) => a.golden - b.golden || (a.tier ?? 0) - (b.tier ?? 0))
        .map(({ golden, ...x }) => x),
      icons: Object.keys(icons).map((key) => ({ key, name: officialBonds[key]?.name ?? null, url: `/api/bond-icon?key=${encodeURIComponent(key)}` })),
      pools: poolList(install.table(project.gameVersion, 'choices').pools, (id) => chess[id]?.charId),
      countModes: COUNT_MODES.map(({ id, label }) => ({ id, label })),
      // 特质效果中可选的盟约：官方盟约和工程中的新盟约
      bonds: [
        ...Object.entries(officialBonds).map(([id, r]) => ({ id, name: r.name ?? id, thresholds: r.thresholds ?? [], isNew: false })),
        ...(project.bonds ?? []).map((b) => ({ id: bondRecordId(project.pluginId, b.key), key: b.key, name: b.name || b.key, thresholds: b.thresholds, isNew: true })),
      ],
    };
  }

  function bondView(project, key) {
    const b = (project.bonds ?? []).find((x) => x.key === key);
    if (!b) throw new HttpError(404, '找不到这个新盟约，可能已经删除了。');
    const t = bondTables(project);
    const itemName = (id) => t.items[id]?.name ?? id;
    const summons = project.summons ?? [];
    const summonName = (k) => summons.find((x) => x.key === k)?.name ?? k;
    const check = checkBond(b, { ...t, officialNames: new Set(Object.values(t.bonds).map((r) => r.name)), summons, spawned: spawnedSummons(project) });
    return {
      bond: b,
      recordId: bondRecordId(project.pluginId, b.key),
      generatedDesc: describeBond(b, itemName, summonName),
      summons: summonChoices(project),
      places: Object.entries(SUMMON_PLACES).map(([id, x]) => ({ id, label: x.label })),
      // 改过特质的干员（在成员名单中标出）
      traits: (project.traits ?? []).map((x) => x.charId),
      ...check,
    };
  }

  /** 盟约效果中可选的召唤物（带技能类型：填充弹药只对弹药型技能有效）。 */
  function summonChoices(project) {
    // thumb：外观缩略图（借用官方外观时为官方头像；上传的图片按内容生成地址，图片更换后地址随之变化）
    return (project.summons ?? []).map((x) => ({
      key: x.key,
      name: x.name,
      skill: x.skill?.kind ?? null,
      thumb: x.look?.ref
        ? `/api/summon-look?key=${encodeURIComponent(x.look.ref)}`
        : x.look?.png
          ? `/api/newsummon/image?key=${encodeURIComponent(x.key)}&h=${crypto.createHash('sha1').update(x.look.png).digest('hex').slice(0, 10)}`
          : null,
    }));
  }

  // ---- 官方盟约的新效果 ----

  /**
   * 官方盟约在插件中的改动：每档的官方效果（能否去掉）、新增的效果、游戏中显示的说明。
   * @param {any} project @param {string} bondId
   */
  function addonView(project, bondId) {
    const t = bondTables(project);
    const record = t.bonds[bondId];
    if (!record) throw new HttpError(404, `这个游戏版本没有盟约“${bondId}”。`);
    const saved = (project.bondAddons ?? []).find((a) => a.bond === bondId);
    const addon = saved ?? normalizeAddon({ bond: bondId });
    const summons = project.summons ?? [];
    const itemName = (id) => t.items[id]?.name ?? id;
    const summonName = (k) => summons.find((x) => x.key === k)?.name ?? k;
    const edited = editedRecord(project, bondId, record);
    const th = record.thresholds ?? [];
    const lines = officialTierLines(edited.desc ?? edited.effectDesc ?? '', th);
    const drop = droppableTiers(record);
    const texts = addonTexts(edited, addon, itemName, summonName);
    const numberKeys = tierNumberKeys(record);
    return {
      bond: { id: bondId, name: record.name ?? bondId, thresholds: th, countMode: record.countMode ?? 'BOARD', isCore: !!record.isCore },
      addon,
      saved: !!saved,
      tiers: th.map((need, i) => ({
        tier: i + 1,
        need,
        official: lines.filter((l) => l.tier === i + 1).map((l) => stripRich(l.line)),
        droppable: drop.some((d) => d.tier === i + 1),
        // 该档用到的官方数值（bb 的键），在该档旁直接修改
        keys: numberKeys[i + 1] ?? [],
      })),
      officialDesc: stripRich(edited.desc ?? ''),
      generatedDesc: stripRich(texts.desc ?? ''),
      // 新建向导中为该盟约写的效果：页面上可以一键读成积木
      planText: (project.plan?.todos ?? []).find((x) => x.kind === 'addon' && x.ref === bondId && x.text)?.text ?? '',
      summons: summonChoices(project),
      places: Object.entries(SUMMON_PLACES).map(([id, x]) => ({ id, label: x.label })),
      ...checkAddon(addon, { bonds: t.bonds, items: t.items, summons, spawned: spawnedSummons(project) }),
    };
  }

  /** 官方策略的新效果：官方说明（含描述修改）、积木、检查、游戏中显示的说明。 */
  function bandAddonView(project, bandId) {
    const t = bondTables(project);
    const bands = install.table(project.gameVersion, 'bands');
    const record = bands[bandId];
    if (!record) throw new HttpError(404, `这个游戏版本没有策略“${bandId}”。`);
    const saved = (project.bandAddons ?? []).find((a) => a.band === bandId);
    const addon = saved ?? normalizeBandAddon({ band: bandId });
    const newBonds = new Map((project.bonds ?? []).map((b) => [bondRecordId(project.pluginId, b.key), b.name || b.key]));
    const names = { bond: (id) => t.bonds[id]?.name ?? newBonds.get(id) ?? id, item: (id) => t.items[id]?.name ?? id, token: summonName(project.summons) };
    const official = stripRich(editedBand(project, bandId, record).desc ?? '');
    const { problems, warnings } = checkBandAddon(addon, { bands, items: t.items, summons: project.summons ?? [], isBond: (id) => !!t.bonds[id] || newBonds.has(id) });
    return {
      band: { id: bandId, name: record.name ?? bandId },
      addon,
      saved: !!saved,
      summons: summonChoices(project),
      officialDesc: official,
      preview: [official, ...bandRuleLines(addon, names)].filter(Boolean).join('\n'),
      problems,
      warnings,
    };
  }

  // ---- 干员特质、加入官方盟约 ----

  // ---- 商店和自选 ----

  /** 该版本官方的商店和自选池。 */
  function rosterOfficial(project) {
    const chess = install.table(project.gameVersion, 'chess');
    const pool = new Set(install.table(project.gameVersion, 'backups').diy?.ownedPool ?? []);
    const tiers = new Map(Object.values(chess).filter(isShopRecord).map((r) => [r.charId, r.tier]));
    const sourceOf = shopSource(install, project.gameVersion);
    const unitOf = unitSource(install, project.gameVersion);
    const byRarity = (c) => { const n = Number(unitOf(c)?.unit?.rarity); return n ? Math.min(6, Math.max(1, n)) : null; };
    return { inShop: (c) => tiers.has(c), inPool: (c) => pool.has(c), tierOf: (c) => tiers.get(c) ?? sourceOf(c)?.normal.tier ?? byRarity(c) };
  }

  /**
   * 编辑器掌握的一名干员的资料（全干员，任一版本有即可）。
   * canShop：可以放进该版本的商店（该版本商店中有，或者任一版本有商店棋子或自选资料可供参照）；
   * canDiy：可以放进该版本的自选（该版本有完整的自选资料，或者任一版本有自选资料或商店棋子可供补全）。
   */
  function rosterReach(project) {
    const v = project.gameVersion;
    const backups = install.table(v, 'backups');
    const official = rosterOfficial(project);
    const sourceOf = shopSource(install, v);
    const unitOf = unitSource(install, v);
    return {
      sourceOf, unitOf,
      canShop: (c) => official.inShop(c) || !!sourceOf(c) || !!unitOf(c),
      canDiy: (c) => official.inPool(c) || !!(backups.diy?.operators?.[c] && backups.units?.[c]) || !!unitOf(c) || !!sourceOf(c),
    };
  }

  /**
   * 只在其他版本出现的干员（商店干员，或者只能自选的干员）：可以加入该版本的商店或自选（“商店和自选”页、新建向导共用）。
   * diy：该版本有其自选资料；diyOnly：哪一期的商店都没有，只有其他版本的自选资料。
   * @returns {Map<string, any>}
   */
  function otherVersionOps(project) {
    const v = project.gameVersion;
    const here = new Set(Object.values(install.table(v, 'chess')).filter(isShopRecord).map((rec) => rec.charId));
    const diy = install.table(v, 'backups').diy?.operators ?? {};
    const r = normalizeRoster(project.roster);
    const others = new Map();
    for (const ver of install.versions) {
      if (ver.id === v) continue;
      for (const rec of Object.values(install.table(ver.id, 'chess'))) {
        if (!isShopRecord(rec) || here.has(rec.charId) || others.has(rec.charId)) continue;
        others.set(rec.charId, { charId: rec.charId, name: rec.name, tier: rec.tier, rarity: rec.rarity, profession: rec.profession, faction: rec.nationId ?? null, official: false, inShop: r.shop[rec.charId] === true, from: ver.label, diy: !!diy[rec.charId] });
      }
    }
    for (const ver of install.versions) {
      if (ver.id === v) continue;
      const b = install.table(ver.id, 'backups');
      for (const [c, o] of Object.entries(b.diy?.operators ?? {})) {
        if (here.has(c) || others.has(c) || diy[c] || !b.units?.[c]?.forms) continue;
        const u = b.units[c];
        others.set(c, { charId: c, name: o.name ?? u.name ?? c, tier: null, rarity: o.rarity ?? u.rarity, profession: o.profession ?? u.profession, faction: u.nationId ?? o.powers?.[0] ?? null, official: false, inShop: r.shop[c] === true, from: `${ver.label}的自选`, diy: false, diyOnly: true });
      }
    }
    return others;
  }

  function rosterView(project) {
    const v = project.gameVersion;
    const chess = install.table(v, 'chess');
    const backups = install.table(v, 'backups');
    const diy = backups.diy?.operators ?? {};
    const pool = new Set(backups.diy?.ownedPool ?? []);
    const r = normalizeRoster(project.roster);
    const { roster, tableOf } = projectTables(project, install);
    const effPool = new Set(tableOf('backups').diy?.ownedPool ?? []);
    const reach = rosterReach(project);
    const faction = (rec) => rec?.nationId ?? null;
    const diyFailed = new Set(roster.problems.filter((p) => p.side === 'diy').map((p) => p.charId));
    /** 该版本官方商店中的干员 */
    const shop = new Map();
    for (const rec of Object.values(chess)) {
      if (!isShopRecord(rec) || shop.has(rec.charId)) continue;
      shop.set(rec.charId, { charId: rec.charId, name: rec.name, tier: rec.tier, rarity: rec.rarity, profession: rec.profession, faction: faction(rec), official: true, inShop: r.shop[rec.charId] !== false, from: null });
    }
    const others = otherVersionOps(project);
    const nameOf = (c) => shop.get(c)?.name ?? others.get(c)?.name ?? diy[c]?.name ?? c;
    const withTier = (o) => (r.tier[o.charId] ? { ...o, officialTier: o.tier, tier: r.tier[o.charId] } : o);
    const tierFor = (o) => o.tier ?? Math.min(6, Math.max(1, Number(o.rarity) || 1));
    const inShopNow = (c) => (shop.has(c) ? r.shop[c] !== false : r.shop[c] === true);
    const diyRow = (charId, o, extra = {}) => ({ charId, name: o.name ?? charId, rarity: o.rarity, factions: o.factions ?? o.powers ?? [], official: pool.has(charId), inPool: effPool.has(charId) || (r.diy[charId] === true && !diyFailed.has(charId)),
      hasData: reach.canDiy(charId), canShop: reach.canShop(charId), inShop: inShopNow(charId), ...extra });
    return {
      versionLabel: install.version(v).label,
      shop: [...shop.values(), ...[...others.values()].filter((o) => o.inShop).map((o) => ({ ...o, tier: tierFor(o), failed: !roster.added[o.charId] }))]
        .map(withTier)
        .sort((a, b) => a.tier - b.tier || String(a.name).localeCompare(String(b.name), 'zh')),
      candidates: [...others.values()].filter((o) => !o.inShop && (r.diy[o.charId] !== true || o.diy))
        .map((o) => ({ ...o, canShop: reach.canShop(o.charId), canDiy: reach.canDiy(o.charId) }))
        .sort((a, b) => Number(b.diy) - Number(a.diy) || tierFor(a) - tierFor(b) || String(a.name).localeCompare(String(b.name), 'zh')),
      diy: [
        ...Object.entries(diy).map(([charId, o]) => diyRow(charId, o)),
        // 该版本没有自选资料、从其他版本补入的干员
        ...[...others.values()].filter((o) => r.diy[o.charId] === true && !diy[o.charId])
          .map((o) => diyRow(o.charId, { name: o.name, rarity: o.rarity, factions: o.faction ? [o.faction] : [] }, { from: o.from.replace(/的自选$/, ''), failed: diyFailed.has(o.charId) })),
      ].sort((a, b) => (b.rarity ?? 0) - (a.rarity ?? 0) || String(a.name).localeCompare(String(b.name), 'zh')),
      factions: Object.fromEntries(Object.entries(FACTIONS)),
      changes: [
        ...Object.entries(r.shop).map(([c, on]) => ({ charId: c, side: 'shop', on, name: nameOf(c) })),
        ...Object.entries(r.diy).map(([c, on]) => ({ charId: c, side: 'diy', on, name: nameOf(c) })),
        ...Object.entries(r.tier).map(([c, tier]) => ({ charId: c, side: 'tier', on: true, tier, name: nameOf(c) })),
      ],
      added: roster.added,
      problems: roster.problems,
      warnings: roster.warnings,
    };
  }

  function traitCtx(project) {
    const { tableOf } = projectTables(project, install);
    return traitContext(project, tableOf, tableOf('backups'), install);
  }

  /**
   * 一名干员在整个工程中换成商店干员或自选干员，所有盟约的名单同步更新。无法更换时抛出原因。
   * @returns {{ project: any, moved: string[], name: string }} moved：同步更换了名单的盟约名
   */
  function switchSide(p, charId, to) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(charId)) throw new HttpError(400, '要更换的干员或方向不正确。');
    const official = rosterOfficial(p);
    const reach = rosterReach(p);
    const backups = install.table(p.gameVersion, 'backups');
    const name = backups.diy?.operators?.[charId]?.name ?? Object.values(install.table(p.gameVersion, 'chess')).find((r) => r.charId === charId)?.name
      ?? reach.sourceOf(charId)?.normal.name ?? reach.unitOf(charId)?.unit?.name ?? charId;
    if (to === 'diy' && !reach.canDiy(charId)) {
      throw new HttpError(400, `哪一期都没有“${name}”的完整资料（各练度的技能、模组），编辑器无法补全它的自选资料，只能留在商店中。`);
    }
    if (to === 'shop' && !reach.canShop(charId)) {
      throw new HttpError(400, `哪一期都没有“${name}”的商店棋子和自选资料，编辑器无法获取它的数据，只能留在自选中。`);
    }
    const roster = setRoster(p, { [to]: { [charId]: true } }, official);
    const { project, moved } = moveMemberSide(roster, charId, to);
    // 切换后有问题（例如该版本的商店没有这一阶）时不切换
    const bad = projectTables(project, install).roster.problems.find((x) => x.charId === charId);
    if (bad) throw new HttpError(400, bad.message);
    const names = moved.map((m) => (m.isNew ? (project.bonds.find((b) => b.key === m.bond)?.name || m.bond) : install.table(p.gameVersion, 'bonds')[m.bond]?.name ?? m.bond));
    return { project, moved: names, name };
  }

  /** 一名干员能否换到另一边（商店 ⇄ 自选）：可以时为 null，不可以时为原因。与 /api/roster/switch 的检查一致。 */
  function switchBlock(project, op) {
    const reach = rosterReach(project);
    const to = op.diy ? 'shop' : 'diy';
    return (to === 'shop' ? reach.canShop(op.charId) : reach.canDiy(op.charId)) ? null : SIDE_BLOCK[to];
  }

  /**
   * 使一名干员加入或退出一个盟约。bond：官方盟约的 id，或新盟约的 `new:<key>`。
   * 官方盟约：原本是成员的，退出记在 leave / diyLeave；原本不是成员的，加入记在 members / diyMembers。
   */
  function setOperatorBond(project, op, bond, member, ctx) {
    const c = op.charId;
    const toggle = (list, on) => (on ? [...new Set([...(list ?? []), c])] : (list ?? []).filter((x) => x !== c));
    if (bond.startsWith('new:')) {
      const key = bond.slice(4);
      if (!(project.bonds ?? []).some((b) => b.key === key)) throw new HttpError(404, '找不到这个新盟约，可能已经删除了。');
      const field = op.diy ? 'diyMembers' : 'members';
      return { ...project, bonds: project.bonds.map((b) => (b.key === key ? { ...b, [field]: toggle(b[field], member) } : b)), updatedAt: new Date().toISOString() };
    }
    if (!ctx.bonds[bond]) throw new HttpError(404, `这个游戏版本没有盟约“${bond}”。`);
    const join = (project.joins ?? []).find((j) => j.bond === bond) ?? normalizeJoin({ bond });
    const [add, leave] = op.diy ? ['diyMembers', 'diyLeave'] : ['members', 'leave'];
    const patch = op.bonds.includes(bond) ? { [leave]: toggle(join[leave], !member) } : { [add]: toggle(join[add], member) };
    return setJoin(project, bond, patch);
  }

  /** 干员在该工程中所属的盟约：官方盟约、插件中加入的官方盟约、新盟约。 */
  function operatorBonds(project, ctx, op, { withLeft = false } = {}) {
    const joinOf = (id) => (project.joins ?? []).find((j) => j.bond === id);
    const isLeft = (id) => ((op.diy ? joinOf(id)?.diyLeave : joinOf(id)?.leave) ?? []).includes(op.charId);
    const out = op.bonds.filter((id) => withLeft || !isLeft(id)).map((id) => ({ id, name: ctx.bonds[id]?.name ?? id, how: isLeft(id) ? 'left' : 'official' }));
    for (const j of project.joins ?? []) {
      if ((op.diy ? j.diyMembers : j.members).includes(op.charId) && !op.bonds.includes(j.bond)) out.push({ id: j.bond, name: ctx.bonds[j.bond]?.name ?? j.bond, how: 'joined' });
    }
    for (const b of project.bonds ?? []) {
      if ((op.diy ? b.diyMembers : b.members).includes(op.charId)) out.push({ id: bondRecordId(project.pluginId, b.key), key: b.key, name: b.name || b.key, how: 'new' });
    }
    return out;
  }

  /** 侧栏的“干员”：商店干员按费用排列，自选干员排在后面。 */
  function operatorRows(project, q) {
    const ctx = traitCtx(project);
    const traits = new Map((project.traits ?? []).map((t) => [t.charId, t]));
    // 有自选资料的干员也可能在商店中（例如被加入商店）：只列一次，按商店干员计
    const ids = [...new Set([...Object.values(ctx.chess).filter((r) => !r.isDiy && r.charId).map((r) => r.charId), ...Object.keys(ctx.diy)])];
    const edits = new Map();
    for (const c of project.changes) if (c.file === 'garrisons') edits.set(c.id, (edits.get(c.id) ?? 0) + 1);
    const rows = ids.map((c) => {
      const op = operatorOf(c, ctx);
      const bonds = operatorBonds(project, ctx, op).map((b) => b.name);
      const t = traits.get(c);
      const official = op.diy ? [] : [...new Set(op.pieces.flatMap((r) => r.garrisonIds ?? []))];
      return {
        id: c,
        name: op.name,
        sub: `${op.diy ? '自选' : `商店 · ${op.tier}阶`}${bonds.length ? ` · ${bonds.join('、')}` : ''}`,
        changes: (t ? Math.max(1, (t.rules ?? t.effects).length) : 0) + official.reduce((n, g) => n + (edits.get(g) ?? 0), 0),
        // 官方特质的说明：可以按“获得时”“资金”这类文字搜索干员
        traits: official.map((g) => stripRich(String(ctx.garrisons[g]?.desc ?? ''))).join(' '),
        order: op.diy ? 99 : op.tier ?? 0,
      };
    });
    const needle = String(q ?? '').trim().toLowerCase();
    return rows
      .filter((r) => !needle || `${r.name} ${r.id} ${r.sub} ${r.traits}`.toLowerCase().includes(needle))
      .sort((a, b) => a.order - b.order || String(a.name).localeCompare(String(b.name), 'zh'))
      .map(({ order: _order, traits: _traits, ...r }) => r);
  }

  /** 干员在商店中的设置：阶级（官方的和改过的）、该版本有哪些阶级、相关的问题和提示。 */
  function operatorShop(project, op) {
    const official = rosterOfficial(project);
    const r = normalizeRoster(project.roster);
    const { roster } = projectTables(project, install);
    const tiers = [...new Set(Object.values(install.table(project.gameVersion, 'chess')).filter(isShopRecord).map((x) => x.tier))].sort((a, b) => a - b);
    const mine = (list) => list.filter((x) => x.charId === op.charId && x.side === 'tier').map(({ message }) => ({ section: 'shop', message }));
    return {
      inShop: !op.diy && op.pieces.some(isShopRecord),
      officialTier: official.tierOf(op.charId),
      tier: r.tier[op.charId] ?? null,
      tiers,
      problems: mine(roster.problems),
      warnings: mine(roster.warnings),
    };
  }

  /** 一条官方特质，带上工程中对它的数值和文字的修改。 */
  function editedGarrison(project, id, ctx) {
    return project.changes.some((c) => c.file === 'garrisons' && c.id === id) && install.table(project.gameVersion, 'garrisons')[id]
      ? patchedRecord(project, 'garrisons', id)
      : ctx.garrisons[id];
  }

  function operatorView(project, charId) {
    const ctx = traitCtx(project);
    const op = operatorOf(charId, ctx);
    if (!op) throw new HttpError(404, `这个游戏版本中没有干员“${charId}”。`);
    const saved = (project.traits ?? []).find((t) => t.charId === charId);
    const trait = saved ?? normalizeTrait({ charId, effects: [] });
    const names = { bondName: (id) => ctx.bonds[id]?.name ?? ctx.newBonds.get(id) ?? id, itemName: (id) => ctx.items[id]?.name ?? id };
    const formOf = (golden) => op.pieces.find((r) => !!r.isGolden === golden);
    // parts：由另一行触发的部分（下标），显示但不单独读成积木
    const official = op.diy
      ? []
      : [false, true].map((golden) => {
          const ids = formOf(golden)?.garrisonIds ?? [];
          const parts = triggeredParts(ids, ctx.garrisons);
          const text = (g) => stripRich(ctx.garrisons[g] ? officialTraitText(editedGarrison(project, g, ctx)) : g);
          return {
            ids,
            which: golden ? 'elite' : 'normal',
            lines: ids.map(text),
            parts: ids.flatMap((g, i) => (parts.has(g) ? [i] : [])),
          };
        });
    // 积木写的效果：可以沿用官方 / 原版 DSL 的按官方写法，交给通用解释器的用积木的白话
    const parts = traitParts(trait, op);
    const rn = { bond: names.bondName, item: names.itemName, token: summonName(project.summons), thisBond: '本盟约' };
    const preview = ['normal', 'elite'].map((which) => ({
      which,
      lines: [
        ...parts.effects.map((e) => ({ id: e.id, official: !!TRAIT_KINDS[e.kind].official, ...traitEffectText(e, which, names) })),
        ...parts.generic.map((r) => ({ id: r.id, official: false, desc: ruleText(r, rn), raw: ruleText(r, rn) })),
      ],
    }));
    return {
      charId,
      name: op.name,
      diy: op.diy,
      tier: op.tier,
      shop: operatorShop(project, op),
      hasUnit: op.diy ? op.hasUnit : true,
      bonds: operatorBonds(project, ctx, op, { withLeft: true }),
      // 能否换到另一边（商店 ⇄ 自选）：不能时为原因
      switchTo: switchBlock(project, op),
      official,
      trait,
      saved: !!saved,
      summons: summonChoices(project),
      preview,
      newBonds: (project.bonds ?? []).map((b) => ({ id: bondRecordId(project.pluginId, b.key), name: b.name || b.key, thresholds: b.thresholds, isNew: true })),
      // 没有修改过的干员不检查：“还没有特质效果”只对开始改了的干员有意义
      ...(saved ? checkTrait(trait, ctx) : { problems: [], warnings: [] }),
    };
  }

  /** 官方盟约的成员和插件中加入的干员。 */
  function joinView(project, bondId) {
    const ctx = traitCtx(project);
    const b = ctx.bonds[bondId];
    if (!b) throw new HttpError(404, `这个游戏版本没有盟约“${bondId}”。`);
    const join = (project.joins ?? []).find((j) => j.bond === bondId) ?? normalizeJoin({ bond: bondId });
    const shop = [...new Map(Object.values(ctx.chess).filter((r) => !r.isDiy && r.charId && !r.isGolden && (r.bonds ?? []).includes(bondId)).map((r) => [r.charId, { charId: r.charId, name: r.name ?? r.charId, tier: r.tier }])).values()];
    // 该干员当前在商店中时，不计自选一侧的资料（一名干员不能同时在两边）
    const diy = Object.entries(ctx.diy).filter(([c, d]) => (d.bonds ?? []).includes(bondId) && operatorOf(c, ctx)?.diy !== false).map(([c, d]) => ({ charId: c, name: d.name ?? c }));
    const addedShop = join.members.filter((c) => !shop.some((o) => o.charId === c));
    const addedDiy = join.diyMembers.filter((c) => !diy.some((o) => o.charId === c));
    const leftShop = new Set(join.leave ?? []);
    const leftDiy = new Set(join.diyLeave ?? []);
    const reach = shop.filter((o) => !leftShop.has(o.charId)).length + addedShop.length + Math.min(DIY_SLOTS, diy.filter((o) => !leftDiy.has(o.charId)).length + addedDiy.length);
    return {
      bond: { id: bondId, name: b.name ?? bondId, thresholds: b.thresholds ?? [], countMode: b.countMode ?? 'BOARD' },
      official: { members: shop.sort((x, y) => (x.tier ?? 0) - (y.tier ?? 0)), diyMembers: diy },
      join,
      reach,
      traits: (project.traits ?? []).map((t) => t.charId),
      ...checkJoin(join, ctx),
    };
  }

  // ---- AI 和待批准区 ----

  /** 提供给 AI 的资料：成员、召唤物、装备、官方盟约参考、编辑器的检查。 */
  function aiTask(project, bond, text) {
    const t = bondTables(project);
    const options = bondOptions(project);
    const view = bondView(project, bond.key);
    return bondTask({
      bond,
      text,
      shop: options.shop.filter((o) => bond.members.includes(o.charId)),
      diy: options.diy.filter((o) => bond.diyMembers.includes(o.charId)),
      summons: project.summons ?? [],
      items: options.items,
      officialBonds: Object.values(t.bonds).map((r) => ({ name: r.name, thresholds: r.thresholds ?? [], desc: stripRich(String(r.desc ?? '')) })),
      warnings: [...view.problems, ...view.warnings].map((w) => w.message),
      itemName: (id) => t.items[id]?.name ?? id,
    });
  }

  function findBond(project, key) {
    const bond = (project.bonds ?? []).find((b) => b.key === key);
    if (!bond) throw new HttpError(404, '找不到这个新盟约，可能已经删除了。');
    return bond;
  }

  const proposalRows = (p) => (p.proposals ?? []).map((x) => proposalView(p, x)).reverse();

  /**
   * 检查 AI 的回答，通过后放入待批准区。回答中没有 JSON 时视为 AI 在对话（讨论继续）。
   * @param {{ thread?: any[]|null, feedback?: string, replaces?: string|null }} talk
   *   thread：之前的讨论；feedback：作者本次的话；replaces：接续的待批准方案（形成新方案时，旧方案标记为“已改成新方案”）
   */
  function addProposal(project, bond, reply, meta, { thread = null, feedback = '', replaces = null } = {}) {
    const nextThread = extendThread(thread, feedback, reply);
    const now = new Date().toISOString();
    // 未形成新方案：讨论记录在原方案上（如有），同时返回给浏览器，以便继续讨论
    const keepTalking = (extra) => {
      let p = project;
      if (replaces) {
        p = { ...project, proposals: project.proposals.map((x) => (x.id === replaces ? { ...x, thread: nextThread } : x)), updatedAt: now };
        store.save(p);
      }
      const rec = replaces ? p.proposals.find((x) => x.id === replaces) : null;
      return { ok: false, problems: [], ...extra, thread: nextThread, discussion: threadView(nextThread), ...(rec ? { proposal: proposalView(p, rec), rows: proposalRows(p) } : {}) };
    };
    const parsed = parseReply(reply);
    if ('error' in parsed) {
      return parsed.noJson ? keepTalking({ talk: replyProse(reply) || String(reply).trim().slice(0, THREAD_LIMITS.proseMax) }) : keepTalking({ problems: [parsed.error] });
    }
    const t = bondTables(project);
    // 其他盟约使哪些召唤物出场（该盟约的效果会被方案替换，不计入）
    const spawned = spawnedSummons({ ...project, bonds: (project.bonds ?? []).filter((b) => b.key !== bond.key) });
    const checkCtx = { ...t, officialNames: new Set(Object.values(t.bonds).map((r) => r.name)), spawned };
    const { problems, proposal } = checkReply(parsed.data, { bond, summons: project.summons ?? [], checkCtx });
    if (problems.length) return keepTalking({ problems, said: replyProse(reply) });
    const record = { id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, status: 'pending', createdAt: now, ...meta, ...proposal, thread: nextThread };
    let list = [...(project.proposals ?? []), record];
    if (replaces) list = list.map((x) => (x.id === replaces ? { ...x, status: 'replaced', decidedAt: now, replacedBy: record.id } : x));
    const next = { ...project, proposals: trimProposals(list), updatedAt: now };
    store.save(next);
    return { ok: true, proposal: proposalView(next, record), rows: proposalRows(next) };
  }

  /** 旧方案未保存讨论：把方案本身写回为 AI 的回答，以便继续讨论。 */
  function planAsReply(rec, bond) {
    const plan = {
      summary: rec.summary ?? '',
      effects: (rec.effects ?? []).map(({ id, tier, newSummon, ...e }) => ({ at: bond.thresholds[tier - 1], ...e, ...(newSummon ? { summon: newSummon } : {}) })),
      summons: (rec.summons ?? []).map(({ ref, ...s }) => ({ id: ref, ...s })),
      unsupported: rec.unsupported ?? [],
      balance: rec.balance ?? [],
    };
    return `\`\`\`json\n${JSON.stringify(plan)}\n\`\`\``;
  }

  /** 接续的讨论：待批准的方案（id），或浏览器持有的讨论（AI 的回答未形成方案时）。 */
  function talkBase(project, body) {
    const bond = findBond(project, String(body.key));
    const feedback = String(body.feedback ?? '').trim().slice(0, THREAD_LIMITS.feedbackMax);
    if (!feedback) throw new HttpError(400, '请先填写要发给 AI 的内容。');
    if (body.id) {
      const rec = (project.proposals ?? []).find((x) => x.id === body.id);
      if (!rec || rec.status !== 'pending' || rec.kind === 'note' || rec.bondKey !== bond.key) throw new HttpError(404, '找不到这条待批准的方案，可能已经处理过了。');
      return { bond, feedback, text: rec.text ?? bond.intent, thread: rec.thread?.length ? rec.thread : [{ role: 'assistant', content: planAsReply(rec, bond) }], replaces: rec.id };
    }
    const thread = cleanThread(body.thread);
    if (!thread) throw new HttpError(400, '没有可以继续的讨论。');
    return { bond, feedback, text: bond.intent, thread, replaces: null };
  }

  function proposalView(project, p) {
    if (p.kind === 'note') return noteView(project, p);
    const bond = (project.bonds ?? []).find((b) => b.key === p.bondKey) ?? null;
    const t = bondTables(project);
    const summons = project.summons ?? [];
    return {
      id: p.id,
      status: p.status,
      source: p.source,
      model: p.model ?? null,
      createdAt: p.createdAt,
      decidedAt: p.decidedAt ?? null,
      bondKey: p.bondKey,
      bondName: bond?.name ?? '（已删除的盟约）',
      missing: !bond,
      summary: p.summary,
      lines: proposalLines(p, bond, { itemName: (id) => t.items[id]?.name ?? id, summonName: (k) => summons.find((s) => s.key === k)?.name ?? k }),
      summons: p.summons.map((s) => ({ name: s.name, style: ATTACK_STYLES[s.style]?.label ?? s.style, stats: s.stats })),
      unsupported: p.unsupported,
      balance: p.balance,
      editorNotes: p.editorNotes,
      text: p.text ?? '',
      // 讨论记录：作者的话、AI 的话（第一条是给出第一版方案的回答）
      discussion: threadView(p.thread),
      replacedBy: p.replacedBy ?? null,
    };
  }

  // ---- 朋友的建议 ----

  /** 朋友在 /editor/ 看到的内容：只有名字和说明，不含任何官方文件。 */
  function guestView() {
    const p = currentProject();
    if (!p || !install) return null;
    const t = bondTables(p);
    const names = new Map();
    for (const r of Object.values(t.chess)) if (r.charId && r.name && !names.has(r.charId)) names.set(r.charId, r.name);
    for (const [id, o] of Object.entries(t.diy)) if (!names.has(id)) names.set(id, o.name ?? id);
    const summons = p.summons ?? [];
    const itemName = (id) => t.items[id]?.name ?? id;
    const summonName = (k) => summons.find((x) => x.key === k)?.name ?? k;
    const short = (v) => {
      const text = typeof v === 'number' ? friendlyNumber(v) : String(v ?? '');
      return text.length > 300 ? `${text.slice(0, 300)}…` : text;
    };
    return {
      id: p.id,
      name: p.name,
      version: install.versions.find((v) => v.id === p.gameVersion)?.label ?? p.gameVersion,
      bonds: [
        ...(p.bonds ?? []).map((b) => ({
          key: b.key,
          name: b.name || '（没有名字）',
          kind: b.isCore ? '核心盟约' : '附加盟约',
          thresholds: b.thresholds,
          members: b.members.map((id) => names.get(id) ?? id),
          diyMembers: b.diyMembers.map((id) => names.get(id) ?? id),
          desc: describeBond(b, itemName, summonName),
        })),
        // 改了效果的官方盟约：说明为游戏中显示的文字（官方原文 + 新效果）
        ...(p.bondAddons ?? []).filter((a) => t.bonds[a.bond]).map((a) => {
          const record = t.bonds[a.bond];
          const join = (p.joins ?? []).find((j) => j.bond === a.bond);
          const shop = [...new Set(Object.values(t.chess).filter((r) => !r.isDiy && r.charId && (r.bonds ?? []).includes(a.bond)).map((r) => r.charId))];
          return {
            key: `official:${a.bond}`,
            official: true,
            name: record.name ?? a.bond,
            kind: '官方盟约 · 已修改效果',
            thresholds: record.thresholds ?? [],
            members: [...new Set([...shop, ...(join?.members ?? [])])].filter((id) => !(join?.leave ?? []).includes(id)).map((id) => names.get(id) ?? id),
            diyMembers: (join?.diyMembers ?? []).map((id) => names.get(id) ?? id),
            desc: stripRich(addonTexts(editedRecord(p, a.bond, record), a, itemName, summonName).desc ?? record.desc ?? ''),
          };
        }),
      ],
      summons: summons.map((x) => ({
        key: x.key,
        name: x.name || '（没有名字）',
        desc: x.desc,
        style: ATTACK_STYLES[x.style]?.label ?? x.style,
        stats: Object.entries(SUMMON_STATS).map(([k, d]) => ({ label: d.label, value: x.stats[k] })),
        image: x.look?.png || (x.look?.ref && install?.summonLookFile(x.look.ref)) ? `/editor/img/summon/${x.key}.png` : null,
        borrowed: !!x.look?.ref,
      })),
      changes: changeList(p).map((r) => ({ key: guestChangeRef(r.key), kind: r.kindLabel ?? '', name: r.name, label: r.label, official: short(r.official), value: short(r.value) })),
    };
  }

  /** 官方内容改动的引用：改动的 key 中可能含描述文字，提供给朋友的只是一段摘要。 */
  function guestChangeRef(key) {
    return `c${crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
  }

  function guestSuggest({ projectId, name, target, text }) {
    const p = currentProject();
    if (!p || !install) throw new GuestError(409, '房主目前没有打开工程。');
    if (projectId !== p.id) throw new GuestError(409, '房主已切换工程，请刷新页面。');
    let label = '整体建议';
    if (target.kind === 'bond' && target.key.startsWith('official:')) {
      const id = target.key.slice('official:'.length);
      const record = install.table(p.gameVersion, 'bonds')[id];
      if (!record || !(p.bondAddons ?? []).some((a) => a.bond === id)) throw new GuestError(409, '房主已把这个盟约恢复成官方效果，请刷新页面。');
      label = `官方盟约“${record.name ?? id}”的新效果`;
    } else if (target.kind === 'bond') {
      const b = (p.bonds ?? []).find((x) => x.key === target.key);
      if (!b) throw new GuestError(409, '房主已删除这个盟约，请刷新页面。');
      label = `新盟约“${b.name || '（没有名字）'}”`;
    } else if (target.kind === 'summon') {
      const x = (p.summons ?? []).find((y) => y.key === target.key);
      if (!x) throw new GuestError(409, '房主已删除这个召唤物，请刷新页面。');
      label = `新召唤物“${x.name || '（没有名字）'}”`;
    } else if (target.kind === 'change') {
      const r = changeList(p).find((y) => guestChangeRef(y.key) === target.key);
      if (!r) throw new GuestError(409, '房主已恢复这一项，请刷新页面。');
      label = `${r.kindLabel ?? ''}“${r.name}”的${r.label}`;
    }
    const record = {
      id: `g${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
      kind: 'note',
      status: 'pending',
      source: 'guest',
      createdAt: new Date().toISOString(),
      from: name,
      target: { ...target, label },
      text,
    };
    store.save({ ...p, proposals: trimProposals([...(p.proposals ?? []), record]), updatedAt: new Date().toISOString() });
    log(`[guest] 收到 ${name} 的建议（${label}）`);
    return { id: record.id };
  }

  function guestStatuses(ids) {
    const all = currentProject()?.proposals ?? [];
    const out = {};
    for (const id of ids) {
      const r = all.find((x) => x.id === id && x.source === 'guest');
      out[id] = r ? r.status : 'unknown';
    }
    return out;
  }

  function noteView(project, p) {
    const bond = p.target?.kind === 'bond' ? (project.bonds ?? []).find((b) => b.key === p.target.key) ?? null : null;
    return {
      id: p.id,
      kind: 'note',
      status: p.status,
      source: p.source,
      createdAt: p.createdAt,
      decidedAt: p.decidedAt ?? null,
      from: p.from,
      target: p.target,
      text: p.text,
      bondKey: bond?.key ?? null,
      summonKey: p.target?.kind === 'summon' && (project.summons ?? []).some((x) => x.key === p.target.key) ? p.target.key : null,
      usedForAi: !!p.usedForAi,
    };
  }

  /** 保留全部待处理的建议，已处理的只保留最近 50 条。 */
  function trimProposals(list) {
    const decided = list.filter((x) => x.status !== 'pending');
    const drop = new Set(decided.slice(0, Math.max(0, decided.length - 50)));
    return list.filter((x) => !drop.has(x));
  }

  function decide(p, id, status) {
    const next = { ...p, proposals: p.proposals.map((x) => (x.id === id ? { ...x, status, decidedAt: new Date().toISOString() } : x)), updatedAt: new Date().toISOString() };
    store.save(next);
    return { state: state(), rows: next.proposals.map((x) => proposalView(next, x)).reverse() };
  }

  function aiSettings() {
    const a = config.ai ?? {};
    return { baseUrl: a.baseUrl ?? '', model: a.model ?? '', hasKey: !!a.apiKey?.value, presets: AI_PRESETS, secure: !!secrets };
  }

  /** 积木的 AI 兜底：浏览器传入要翻译的行和可引用的名字（与积木编辑器中的一致）。 */
  function blocksInput(body) {
    const rows = (v, k = 'id') => (Array.isArray(v) ? v : []).slice(0, BLOCK_AI_LIMITS.names)
      .filter((r) => r && typeof r[k] === 'string').map((r) => ({ [k]: r[k], name: String(r.name ?? r[k]) }));
    const attach = ['bond', 'addon', 'trait', 'band'].includes(body.attach) ? body.attach : 'bond';
    const lines = (Array.isArray(body.lines) ? body.lines : []).map((l) => String(l ?? '').trim()).filter(Boolean).slice(0, BLOCK_AI_LIMITS.lines);
    if (!lines.length) throw new HttpError(400, '没有要交给 AI 的行。');
    const o = {
      attach, lines, thisBond: String(body.thisBond ?? ''), thresholds: (Array.isArray(body.thresholds) ? body.thresholds : []).map(Number).filter(Number.isFinite),
      bonds: rows(body.bonds), items: rows(body.items), chess: rows(body.chess), summons: rows(body.summons, 'key'),
    };
    const ids = (r, k = 'id') => new Set(r.map((x) => x[k]));
    const bondIds = ids(o.bonds);
    const chessIds = ids(o.chess);
    const check = {
      attach, lines, tiers: o.thresholds.length || undefined, diy: !!body.diy,
      bonds: (id) => bondIds.has(id), chess: (id) => chessIds.has(id), tokens: ids(o.summons, 'key'),
      items: Object.fromEntries(o.items.map((x) => [x.id, x])),
    };
    // 继续讨论：之前的讨论（浏览器持有）和作者本次的话
    let talk = null;
    if (body.feedback != null) {
      const feedback = String(body.feedback).trim().slice(0, THREAD_LIMITS.feedbackMax);
      const thread = cleanThread(body.thread);
      if (!feedback) throw new HttpError(400, '请先填写要发给 AI 的内容。');
      if (!thread) throw new HttpError(400, '没有可以继续的讨论。');
      talk = { feedback, thread };
    }
    return { task: blocksTask(o), check, talk };
  }

  /** AI 的回答：没有 JSON 时为对话，有 JSON 时逐条检查。结果都带上接好的讨论，浏览器继续讨论时传回。 */
  function blocksAnswer(reply, check, talk = null) {
    const thread = extendThread(talk?.thread, talk?.feedback, reply);
    const more = { thread, discussion: threadView(thread), said: replyProse(reply) };
    const got = parseReply(reply);
    if ('error' in got) return got.noJson ? { ok: false, talk: more.said || String(reply).trim().slice(0, THREAD_LIMITS.proseMax), ...more } : { ok: false, error: got.error, ...more };
    return { ok: true, ...checkBlocksReply(got.data, check), ...more };
  }

  function aiKey() {
    const k = config.ai?.apiKey;
    if (!k?.value) return '';
    if (k.enc === 'os') {
      if (!secrets) throw new HttpError(400, 'key 由桌面版通过系统钥匙串加密保存，此处无法读取。请重新填写 key。');
      return secrets.decrypt(k.value);
    }
    return String(k.value);
  }

  // ---- 新召唤物 ----

  /**
   * 可借用的官方召唤物外观：原版美术清单中的 tokens，名字取任一游戏版本中的召唤物记录（优先工程的版本）。
   * from：这个官方召唤物的属性、攻击方式和攻击范围，借用外观时一并读入。
   */
  function summonOptions(project) {
    const recs = {};
    const order = [project.gameVersion, ...install.versions.map((v) => v.id).filter((id) => id !== project.gameVersion)];
    for (const v of order) for (const [id, r] of Object.entries(install.table(v, 'tokens'))) if (r?.name && !recs[id]) recs[id] = r;
    return {
      looks: Object.keys(install.summonLooks()).map((key) => ({ key, name: recs[key]?.name ?? key, from: summonFromToken(recs[key]) })),
      styles: Object.entries(ATTACK_STYLES).map(([id, st]) => ({ id, label: st.label })),
      stats: SUMMON_STATS,
      atkScale: ATK_SCALE,
      skillFields: SKILL_FIELDS,
      skillTriggers: Object.entries(SKILL_TRIGGERS).map(([id, label]) => ({ id, label })),
      skillAttacks: Object.entries(SKILL_ATTACKS).map(([id, label]) => ({ id, label })),
      rangeView: RANGE_VIEW,
      rangeFar: RANGE_FAR,
      rangePresets: RANGE_PRESETS,
      // 每种攻击方式的默认范围（选择“用攻击方式的默认范围”时在编辑器中绘制）
      styleRanges: Object.fromEntries(Object.entries(ATTACK_STYLES).map(([id, st]) => [id, st.record.rangeGrid])),
    };
  }

  /** 使用一个召唤物的地方：盟约、干员特质、策略，以及各自要跳转到的位置。 */
  function summonUses(project, key) {
    const t = projectTables(project, install).tableOf;
    const nameIn = (file) => (id) => t(file)[id]?.name ?? id;
    const operator = (id) => Object.values(t('chess')).find((r) => r.charId === id)?.name ?? t('backups').diy?.operators?.[id]?.name ?? id;
    return [
      ...summonUsers(project, key, nameIn('bonds')).map((b) => (b.official
        ? { name: b.name, note: '官方', target: { kind: 'bond', id: b.key, focusKey: 'addon' } }
        : { name: b.name, note: '', target: { kind: 'bond', id: `new:${b.key}`, focusKey: 'effects' } })),
      ...summonOtherUsers(project, key, { operator, band: nameIn('bands') }).map((x) => (x.kind === 'trait'
        ? { name: x.name, note: '特质', target: { kind: 'operator', id: x.key, focusKey: 'effects' } }
        : { name: x.name, note: '策略', target: { kind: 'band', id: x.key, focusKey: 'band-rules' } })),
    ];
  }

  function summonView(project, key) {
    const s = (project.summons ?? []).find((x) => x.key === key);
    if (!s) throw new HttpError(404, '找不到这个新召唤物，可能已经删除了。');
    const usedBy = summonUses(project, key);
    const bonds = usedBy.filter((x) => x.target.kind === 'bond');
    const bondName = bonds.length === 1 ? bonds[0].name : null;
    return {
      summon: s,
      recordId: summonRecordId(project.pluginId, s.key),
      usedBy,
      // 可以放入的盟约，新盟约在前
      bonds: [
        ...(project.bonds ?? []).map((b) => ({ id: `new:${b.key}`, name: b.name || b.key, isNew: true })),
        ...Object.entries(projectTables(project, install).tableOf('bonds')).map(([id, r]) => ({ id, name: r.name ?? id, isNew: false })),
      ],
      spawned: spawnedSummons(project).has(key),
      desc: summonDesc(s, bondName),
      ...checkSummon(s, { looks: install.summonLooks() }),
    };
  }

  /** 召唤物列表中的用途：用到它的前两处内容 */
  const usedText = (uses) => (uses.length ? `用于${uses.slice(0, 2).map((x) => x.name).join('、')}${uses.length > 2 ? `等 ${uses.length} 处` : ''}` : '尚未使用');

  function summonRows(project) {
    return (project.summons ?? []).map((s) => ({
      id: `new:${s.key}`,
      name: s.name || '（没有名字）',
      sub: `新召唤物 · ${ATTACK_STYLES[s.style].label.split('：')[0]} · ${usedText(summonUses(project, s.key))}`,
      isNew: true,
      changes: 1,
    }));
  }

  function bondRows(project) {
    return (project.bonds ?? []).map((b) => ({
      id: `new:${b.key}`,
      name: b.name || '（没有名字）',
      sub: `新盟约 · ${b.isCore ? '核心' : '附加'} · ${b.thresholds.join(' / ') || '?'} 人`,
      isNew: true,
      changes: 1,
    }));
  }

  function state() {
    const project = currentProject();
    return {
      editorVersion: EDITOR_VERSION,
      install: install ? { ...install.summary(), missing: !fs.existsSync(path.join(install.root, 'package.json')) } : null,
      installError,
      kinds: SIDEBAR_KINDS,
      ...(() => {
        const { projects, broken } = store.scan();
        return {
          projects,
          brokenProjects: broken.length ? { dir: store.dir, files: broken } : null,
          retiredProjects: store.retired.length ? { dir: path.join(store.dir, '_old'), names: store.retired } : null,
        };
      })(),
      project: project
        ? {
            id: project.id,
            name: project.name,
            pluginId: project.pluginId,
            pluginVersion: project.pluginVersion,
            description: project.description,
            ...pluginMeta(project),
            gameVersion: project.gameVersion,
            gameVersionLabel: install?.versions.find((v) => v.id === project.gameVersion)?.label ?? project.gameVersion,
            changes: changeCount(project),
            rev: Number(project.rev) || 0,
            pending: (project.proposals ?? []).filter((x) => x.status === 'pending').length,
            plan: planSummary(project),
          }
        : null,
    };
  }

  /** @type {Record<string, (body: any, url: URL, res: import('node:http').ServerResponse) => any>} */
  const routes = {
    'GET /api/state': () => state(),
    'POST /api/install': async (body) => {
      try {
        await useInstall(String(body.dir ?? ''));
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
      return state();
    },
    'GET /api/original': () => ({
      tag: ORIGINAL.tag,
      packages: Object.fromEntries(Object.entries(downloader.packages).map(([k, p]) => [k, { label: p.label, note: p.note, size: p.size }])),
      suggestedDir: os.homedir(),
      folder: downloader.folder,
      download: downloader.info(),
    }),
    'POST /api/original/download': (body) => {
      try {
        const info = downloader.start({ kind: String(body.kind ?? ''), parentDir: String(body.parentDir ?? '').trim(), useMirror: !!body.mirror });
        // 下载原版时选择的加速，之后下载美术和音频时沿用
        config.mirror = !!body.mirror;
        saveConfig();
        return info;
      } catch (err) {
        if (err instanceof DownloadError) throw new HttpError(400, err.message, { code: err.code });
        throw err;
      }
    },
    'POST /api/original/cancel': () => downloader.cancel(),
    'POST /api/projects': (body) => {
      if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
      const gameVersion = body.gameVersion || install.defaultVersion;
      install.version(gameVersion);
      const created = store.create({ name: String(body.name || '').trim() || '未命名插件', gameVersion });
      // 新工程先询问作者想做什么（可以跳过）
      const p = store.save({ ...created, plan: { stage: 'ask' } });
      config.currentProject = p.id;
      saveConfig();
      return state();
    },
    'POST /api/projects/open': (body) => {
      const p = store.get(String(body.id));
      if (install && !install.versions.some((v) => v.id === p.gameVersion)) {
        throw new HttpError(409, `这个工程用的游戏版本（${p.gameVersion}）在当前选择的原版中不存在。请换回制作这个工程时使用的原版，或者点击工程旁的“换版本 / 拷贝…”换到这份原版中存在的一期。`);
      }
      config.currentProject = String(body.id);
      saveConfig();
      return state();
    },
    'GET /api/project/version-preview': (_body, url) => {
      const p = projectFor(url.searchParams.get('id'));
      return versionPreview(p, String(url.searchParams.get('to') ?? ''));
    },
    // 切换游戏版本：copy 为假时修改该工程本身（工程内容不删除，换回后与原来一致）；为真时拷贝为新工程，拷贝使用新版本
    'POST /api/project/version': (body) => {
      const p = projectFor(body.id);
      const target = targetVersion(String(body.to ?? ''));
      if (body.copy) {
        const name = String(body.name ?? '').trim() || `${p.name}（${target.id === p.gameVersion ? '拷贝' : target.label}）`;
        const copy = store.copy(p, { name: name.slice(0, 80), gameVersion: target.id });
        config.currentProject = copy.id;
      } else {
        if (target.id === p.gameVersion) throw new HttpError(400, `这个工程已经是${target.label}了。`);
        if (trial.info().status === 'running' && config.currentProject === p.id) throw new HttpError(409, '“自动试一下”正在运行，请等待完成或先停止，再更换游戏版本。');
        store.save({ ...p, gameVersion: target.id, updatedAt: new Date().toISOString() });
        config.currentProject = p.id;
      }
      saveConfig();
      return state();
    },
    'POST /api/projects/close': () => {
      delete config.currentProject;
      saveConfig();
      return state();
    },
    'POST /api/project': (body) => {
      const p = requireProject();
      const next = { ...p };
      if (body.name !== undefined) next.name = String(body.name).trim() || p.name;
      if (body.description !== undefined) next.description = String(body.description);
      if (body.pluginId !== undefined) {
        if (!PLUGIN_ID_RE.test(body.pluginId)) throw new HttpError(400, '插件 id 只能用小写字母、数字和 -，2–32 个字符。');
        next.pluginId = body.pluginId;
      }
      if (body.pluginVersion !== undefined) {
        if (!/^\d+\.\d+\.\d+$/.test(body.pluginVersion)) throw new HttpError(400, '版本号格式必须为 x.y.z。');
        next.pluginVersion = body.pluginVersion;
      }
      if (body.authors !== undefined) next.authors = parseAuthors(body.authors);
      if (body.license !== undefined) {
        const license = String(body.license).trim();
        if (license.length > 100) throw new HttpError(400, '许可证不能超过 100 个字，例如 CC-BY-4.0。');
        next.license = license || DEFAULT_LICENSE;
      }
      if (body.homepage !== undefined) {
        const homepage = String(body.homepage).trim();
        if (homepage && !HOMEPAGE_RE.test(homepage)) throw new HttpError(400, '反馈地址必须以 http:// 或 https:// 开头，且不能包含空格。');
        next.homepage = homepage;
      }
      store.save({ ...next, updatedAt: new Date().toISOString() });
      return state();
    },
    'GET /api/list': (_body, url) => {
      const p = requireProject();
      const kind = url.searchParams.get('kind') ?? 'bond';
      if (kind === 'operator') return { kind, rows: operatorRows(p, url.searchParams.get('q')) };
      if (!KINDS[kind]) throw new HttpError(400, `未知的类型：${kind}`);
      const counts = new Map();
      for (const c of p.changes) if (c.file === KINDS[kind].table) counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
      const q = url.searchParams.get('q') ?? '';
      const rows = catalog(p.gameVersion).list(kind, q);
      const added = kind === 'bond' ? bondRows(p) : kind === 'token' ? summonRows(p) : [];
      const mine = added.filter((r) => !q.trim() || `${r.name} ${r.sub}`.toLowerCase().includes(q.trim().toLowerCase()));
      return { kind, rows: [...mine, ...rows.map((r) => ({ ...r, changes: counts.get(r.id) ?? 0 }))] };
    },
    'GET /api/record': async (_body, url) => {
      const p = requireProject();
      return recordView(p, url.searchParams.get('kind'), url.searchParams.get('id'));
    },
    'POST /api/change': async (body) => {
      let p = requireProject();
      const kind = KIND_OF_TABLE[body.file];
      if (!kind) throw new HttpError(400, `未知的数据表：${body.file}`);
      if (body.removeKey) {
        p = removeChange(p, String(body.removeKey));
      } else if (body.replace) {
        p = setText(p, { file: body.file, id: body.id, replace: { from: String(body.replace.from), to: String(body.replace.to) } });
      } else {
        const detail = catalog(p.gameVersion).detail(kind, body.id);
        const field = detail?.fields.find((f) => pathKey(f.path) === pathKey(body.path));
        if (!field) throw new HttpError(400, '找不到这个数值。');
        const value = Number(body.value);
        if (!Number.isFinite(value)) throw new HttpError(400, '请输入数字。');
        p = setNumber(p, { file: body.file, id: body.id, path: field.path, value }, field.value);
      }
      store.save(p);
      return { state: state(), record: await recordView(p, kind, body.id) };
    },
    'GET /api/game': () => game.refresh(),
    'POST /api/game/start': () => {
      if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
      requireOriginalOnDisk();
      if (assets.busy) throw new HttpError(409, '正在下载美术和音频，请在完成或取消后再启动游戏。');
      return game.start(install.root);
    },
    'GET /api/assets': () => {
      if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
      return { ...assetStatus(install.root), lastRun: config.assets?.[install.root] ?? null, mirror: !!config.mirror, task: assets.info() };
    },
    'POST /api/assets/start': (body) => {
      if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
      if (game.busy) throw new HttpError(409, '请先停止游戏，再下载美术和音频。');
      if (body.mirror !== undefined) {
        config.mirror = !!body.mirror;
        saveConfig();
      }
      return assets.start(install.root, { mirror: !!config.mirror });
    },
    'POST /api/assets/cancel': () => assets.cancel(),
    'POST /api/game/stop': () => game.stop(),
    'GET /api/ai': () => aiSettings(),
    'POST /api/ai/settings': (body) => {
      const problem = checkBaseUrl(body.baseUrl);
      if (problem) throw new HttpError(400, problem);
      const prev = config.ai ?? {};
      let apiKey = prev.apiKey ?? null;
      if (typeof body.apiKey === 'string') {
        apiKey = body.apiKey ? (secrets ? { enc: 'os', value: secrets.encrypt(body.apiKey) } : { enc: 'plain', value: body.apiKey }) : null;
      }
      config.ai = { baseUrl: String(body.baseUrl).trim(), model: String(body.model ?? '').trim(), apiKey };
      saveConfig();
      return aiSettings();
    },
    'POST /api/ai/task': (body) => {
      let project = requireProject();
      const text = String(body.text ?? '');
      project = updateBond(project, findBond(project, String(body.key)).key, { intent: text });
      store.save(project);
      const task = aiTask(project, findBond(project, String(body.key)), text);
      return { package: taskPackage(task), state: state() };
    },
    'POST /api/ai/reply': (body) => {
      const project = requireProject();
      // 带有作者的话：为继续讨论时粘贴回来的回答
      if (body.feedback) {
        const base = talkBase(project, body);
        const out = addProposal(project, base.bond, String(body.reply ?? ''), { source: 'paste', text: base.text }, base);
        return { ...out, state: state() };
      }
      const bond = findBond(project, String(body.key));
      const out = addProposal(project, bond, String(body.reply ?? ''), { source: 'paste', text: bond.intent });
      return { ...out, state: state() };
    },
    // 继续讨论：复制给聊天 AI 的追问（full：开启新对话时使用的完整版）
    'POST /api/ai/talk/task': (body) => {
      const project = requireProject();
      const base = talkBase(project, body);
      const task = aiTask(project, base.bond, base.text);
      return { package: followupPackage({ doc: rulesDoc(), task, thread: base.thread, feedback: base.feedback, kind: 'bond', full: !!body.full }) };
    },
    'POST /api/ai/talk/run': async (body) => {
      const project = requireProject();
      const base = talkBase(project, body);
      const settings = config.ai ?? {};
      let reply;
      try {
        reply = await chatComplete({ baseUrl: settings.baseUrl, model: settings.model, apiKey: aiKey(), system: rulesDoc(),
          messages: threadMessages(aiTask(project, base.bond, base.text), base.thread, base.feedback, 'bond') });
      } catch (err) {
        if (err instanceof AiError) throw new HttpError(400, err.message, { code: err.code });
        throw err;
      }
      const out = addProposal(requireProject(), base.bond, reply, { source: 'api', model: settings.model, text: base.text }, base);
      return { ...out, reply: out.ok ? undefined : reply.slice(0, 20000), state: state() };
    },
    'POST /api/ai/blocks/task': (body) => {
      const { task, talk } = blocksInput(body);
      if (talk) return { package: followupPackage({ doc: blocksDoc(), task, thread: talk.thread, feedback: talk.feedback, kind: 'blocks', full: !!body.full }) };
      return { package: `${blocksDoc()}\n\n${task}\n` };
    },
    'POST /api/ai/blocks/reply': (body) => {
      const { check, talk } = blocksInput(body);
      return blocksAnswer(String(body.reply ?? ''), check, talk);
    },
    'POST /api/ai/blocks/run': async (body) => {
      const { task, check, talk } = blocksInput(body);
      const settings = config.ai ?? {};
      let reply;
      try {
        reply = await chatComplete({ baseUrl: settings.baseUrl, model: settings.model, apiKey: aiKey(), system: blocksDoc(),
          ...(talk ? { messages: threadMessages(task, talk.thread, talk.feedback, 'blocks') } : { user: task }) });
      } catch (err) {
        if (err instanceof AiError) throw new HttpError(400, err.message, { code: err.code });
        throw err;
      }
      const out = blocksAnswer(reply, check, talk);
      return { ...out, model: settings.model, reply: out.ok ? undefined : reply.slice(0, 20000) };
    },
    'POST /api/ai/run': async (body) => {
      let project = requireProject();
      const text = String(body.text ?? '');
      project = updateBond(project, findBond(project, String(body.key)).key, { intent: text });
      store.save(project);
      const bond = findBond(project, String(body.key));
      const settings = config.ai ?? {};
      let reply;
      try {
        reply = await chatComplete({ baseUrl: settings.baseUrl, model: settings.model, apiKey: aiKey(), system: rulesDoc(), user: aiTask(project, bond, text) });
      } catch (err) {
        if (err instanceof AiError) throw new HttpError(400, err.message, { code: err.code });
        throw err;
      }
      const out = addProposal(requireProject(), bond, reply, { source: 'api', model: settings.model, text });
      return { ...out, reply: out.ok ? undefined : reply.slice(0, 20000), state: state() };
    },
    'GET /api/proposals/count': () => ({ pending: (currentProject()?.proposals ?? []).filter((x) => x.status === 'pending').length }),
    'GET /api/proposals': () => {
      const p = requireProject();
      return { rows: (p.proposals ?? []).map((x) => proposalView(p, x)).reverse() };
    },
    'POST /api/proposals/accept': (body) => {
      const p = requireProject();
      const record = (p.proposals ?? []).find((x) => x.id === body.id);
      if (!record || record.status !== 'pending') throw new HttpError(404, '找不到这条待批准的提案。');
      if (record.kind === 'note') return decide(p, record.id, 'accepted');
      let next;
      try {
        next = applyProposal(p, record);
      } catch (err) {
        throw new HttpError(409, err instanceof Error ? err.message : String(err));
      }
      next = { ...next, proposals: next.proposals.map((x) => (x.id === record.id ? { ...x, status: 'accepted', decidedAt: new Date().toISOString() } : x)) };
      store.save(next);
      return { state: state(), rows: (next.proposals ?? []).map((x) => proposalView(next, x)).reverse(), bondKey: record.bondKey };
    },
    'POST /api/proposals/reject': (body) => {
      const p = requireProject();
      const record = (p.proposals ?? []).find((x) => x.id === body.id);
      if (!record || record.status !== 'pending') throw new HttpError(404, '找不到这条待批准的提案。');
      return decide(p, record.id, 'rejected');
    },
    // 把朋友对某个新盟约的建议加入它的效果描述，由房主再交给 AI
    'POST /api/proposals/to-ai': (body) => {
      let p = requireProject();
      const record = (p.proposals ?? []).find((x) => x.id === body.id);
      if (!record || record.kind !== 'note' || record.status !== 'pending') throw new HttpError(404, '找不到这条朋友的建议。');
      const bond = record.target?.kind === 'bond' ? findBond(p, record.target.key) : null;
      if (!bond) throw new HttpError(400, '只有针对新盟约的建议可以交给 AI。');
      const intent = [bond.intent.trim(), `朋友“${record.from}”的建议：${record.text}`].filter(Boolean).join('\n\n');
      p = updateBond(p, bond.key, { intent });
      p = { ...p, proposals: p.proposals.map((x) => (x.id === record.id ? { ...x, usedForAi: true } : x)) };
      const out = decide(p, record.id, 'accepted');
      return { ...out, bondKey: bond.key, truncated: intent.length > 4000 };
    },
    'GET /api/plugins': () => shelfCall(() => shelf.list()),
    'POST /api/plugins/remove': (body) => shelfCall(async () => ({ ...(await shelf.remove(String(body.id ?? ''))), ...(await shelf.list()) })),
    'POST /api/plugins/restore': (body) => shelfCall(async () => ({ ...(await shelf.restore(String(body.entry ?? ''))), ...(await shelf.list()) })),
    'POST /api/plugins/purge': (body) => shelfCall(async () => ({ ...shelf.purge(String(body.entry ?? '')), ...(await shelf.list()) })),
    'POST /api/plugins/show': (body) => shelfCall(() => shelf.show({ id: body.id ? String(body.id) : undefined, entry: body.entry ? String(body.entry) : undefined })),
    'GET /api/room': async () => ({ ...room.info(), game: await game.refresh() }),
    'POST /api/room/start': async (body) => {
      // 开房时游戏未启动则一并启动
      const g = await game.refresh();
      if (!['running', 'starting', 'external'].includes(g.status)) {
        if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
        requireOriginalOnDisk();
        if (assets.busy) throw new HttpError(409, '正在下载美术和音频，请在完成或取消后再开房。');
        await game.start(install.root);
      }
      return { ...roomCall(() => room.start(String(body.id))), game: game.info() };
    },
    'POST /api/room/stop': async (body) => ({ ...(await room.stop(String(body.id))), game: game.info() }),
    'POST /api/room/frp': (body) => roomCall(() => room.saveFrp(body ?? {})),
    'POST /api/room/mirror': (body) => room.setMirror(!!body.on),
    'POST /api/room/guests': (body) => room.setGuests(!!body.on),
    'GET /api/changes': () => {
      const p = requireProject();
      const added = (p.bonds ?? []).map((b) => ({
        key: `newbond|${b.key}`,
        kind: 'bond',
        kindLabel: '新盟约',
        id: `new:${b.key}`,
        name: b.name || '（没有名字）',
        label: `${b.thresholds.join(' / ')} 人 · ${b.members.length + b.diyMembers.length} 名成员 · ${(b.rules ?? b.effects).length} 个效果`,
        isNew: true,
      }));
      const summons = (p.summons ?? []).map((s) => ({
        key: `newsummon|${s.key}`,
        kind: 'token',
        kindLabel: '新召唤物',
        id: `new:${s.key}`,
        name: s.name || '（没有名字）',
        label: `生命 ${s.stats.maxHp} · 攻击 ${s.stats.atk} · ${ATTACK_STYLES[s.style].label.split('：')[0]}`,
        isNew: true,
      }));
      const ctx = (p.traits ?? []).length || (p.joins ?? []).length ? traitCtx(p) : null;
      const traits = (p.traits ?? []).map((t) => ({
        key: `trait|${t.charId}`,
        kind: 'operator',
        kindLabel: '干员特质',
        id: t.charId,
        name: operatorOf(t.charId, ctx)?.name ?? t.charId,
        label: `${(t.rules ?? t.effects).length} 个特质效果${t.keepOfficial ? '' : ' · 去掉官方特质'}`,
        isNew: true,
      }));
      const joins = (p.joins ?? []).map((j) => ({
        key: `join|${j.bond}`,
        kind: 'bond',
        kindLabel: '官方盟约的成员',
        id: j.bond,
        name: ctx.bonds[j.bond]?.name ?? j.bond,
        label: [
          j.members.length + j.diyMembers.length ? `加入 ${[...j.members, ...j.diyMembers].map((c) => operatorOf(c, ctx)?.name ?? c).join('、')}` : '',
          (j.leave ?? []).length + (j.diyLeave ?? []).length ? `移出 ${[...(j.leave ?? []), ...(j.diyLeave ?? [])].map((c) => operatorOf(c, ctx)?.name ?? c).join('、')}` : '',
        ].filter(Boolean).join(' · '),
        isNew: true,
      }));
      const officialBonds = (p.bondAddons ?? []).length ? install.table(p.gameVersion, 'bonds') : {};
      const addons = (p.bondAddons ?? []).map((a) => ({
        key: `addon|${a.bond}`,
        kind: 'bond',
        kindLabel: '官方盟约的新效果',
        id: a.bond,
        name: officialBonds[a.bond]?.name ?? a.bond,
        label: [
          (a.rules ?? a.effects).length ? `${(a.rules ?? a.effects).length} 个新效果` : '',
          a.dropTiers.length ? `去掉官方 ${a.dropTiers.map((t) => `${officialBonds[a.bond]?.thresholds?.[t - 1] ?? '?'} 人`).join('、')}效果` : '',
          a.autoDesc ? '' : '自己写的说明',
        ].filter(Boolean).join(' · '),
        isNew: true,
      }));
      const officialBands = (p.bandAddons ?? []).length ? install.table(p.gameVersion, 'bands') : {};
      const bandRows = (p.bandAddons ?? []).map((a) => ({
        key: `bandaddon|${a.band}`,
        kind: 'band',
        kindLabel: '官方策略的新效果',
        id: a.band,
        name: officialBands[a.band]?.name ?? a.band,
        label: `${a.rules.length} 个新效果`,
        isNew: true,
      }));
      const r = normalizeRoster(p.roster);
      const rosterRows = rosterUsed(r)
        ? (() => {
            const view = rosterView(p);
            const words = (side, on) => view.changes.filter((c) => c.side === side && c.on === on).map((c) => c.name);
            return [{
              key: 'roster|all',
              kind: 'operator',
              kindLabel: '商店和自选',
              id: 'roster',
              name: '商店和自选',
              label: [
                words('shop', true).length ? `加进商店：${words('shop', true).join('、')}` : '',
                words('shop', false).length ? `撤下：${words('shop', false).join('、')}` : '',
                words('diy', true).length ? `加进自选：${words('diy', true).join('、')}` : '',
                words('diy', false).length ? `不能自选：${words('diy', false).join('、')}` : '',
                ...view.changes.filter((c) => c.side === 'tier').map((c) => `${c.name}改成 ${c.tier} 阶`),
              ].filter(Boolean).join(' · '),
              isNew: true,
            }];
          })()
        : [];
      return { rows: [...rosterRows, ...added, ...summons, ...joins, ...addons, ...bandRows, ...traits, ...changeList(p)] };
    },
    'GET /api/newsummon/options': () => summonOptions(requireProject()),
    'GET /api/newsummon': (_body, url) => summonView(requireProject(), String(url.searchParams.get('key'))),
    'POST /api/newsummon': (body) => {
      const { project, summon } = addSummon(requireProject(), body.init ?? {});
      store.save(project);
      return { state: state(), view: summonView(project, summon.key) };
    },
    'POST /api/newsummon/update': (body) => {
      const patch = { ...(body.patch ?? {}) };
      if (patch.look?.png) {
        const problem = pngProblem(new Uint8Array(Buffer.from(String(patch.look.png), 'base64')));
        if (problem) throw new HttpError(400, `无法使用这张图片：${problem}`);
      }
      let project;
      try {
        project = updateSummon(requireProject(), String(body.key), patch);
      } catch (err) {
        throw new HttpError(404, err instanceof Error ? err.message : String(err));
      }
      store.save(project);
      return { state: state(), view: summonView(project, String(body.key)) };
    },
    // 放入一个盟约，target：要打开的效果
    'POST /api/newsummon/place': (body) => {
      const p = requireProject();
      const key = String(body.key);
      const bond = String(body.bond);
      if (!(p.summons ?? []).some((s) => s.key === key)) throw new HttpError(404, '找不到这个新召唤物，可能已经删除了。');
      if (!bond.startsWith('new:') && !install.table(p.gameVersion, 'bonds')[bond]) throw new HttpError(404, `这个游戏版本没有盟约“${bond}”。`);
      let project;
      try {
        project = placeSummon(p, key, bond);
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
      store.save(project);
      return { state: state(), target: { kind: 'bond', id: bond, focusKey: bond.startsWith('new:') ? 'effects' : 'addon' } };
    },
    'POST /api/newsummon/remove': (body) => {
      const p = requireProject();
      const key = String(body.key);
      const users = summonUses(p, key);
      if (users.length) throw new HttpError(409, `${users.map((b) => `“${b.name}”${b.note ? `（${b.note}）` : ''}`).join('、')}仍在使用这个召唤物，请先删除相应的效果。`);
      const project = removeSummon(p, key);
      store.save(project);
      return { state: state() };
    },
    'GET /api/newsummon/image': (_body, url, res) => {
      const png = (requireProject().summons ?? []).find((x) => x.key === String(url.searchParams.get('key')))?.look?.png;
      if (!png) throw new HttpError(404, '这个召唤物没有上传图片。');
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' });
      res.end(Buffer.from(png, 'base64'));
      return SENT;
    },
    'GET /api/summon-look': (_body, url, res) => {
      if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
      const file = install.summonLookFile(String(url.searchParams.get('key')));
      if (!file) throw new HttpError(404, '这份原版尚未下载美术，无法显示官方外观。');
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' });
      res.end(fs.readFileSync(file));
      return SENT;
    },
    'GET /api/roster': () => rosterView(requireProject()),
    'POST /api/roster/update': (body) => {
      const p = requireProject();
      const official = rosterOfficial(p);
      const project = setRoster(p, body.reset ? Object.fromEntries(['shop', 'diy', 'tier'].map((side) => [side, Object.fromEntries(Object.keys(normalizeRoster(p.roster)[side]).map((c) => [c, null]))])) : body.patch ?? {}, official);
      store.save(project);
      return { state: state(), view: rosterView(project) };
    },
    // 盟约成员拖到另一行：该干员在整个工程中换成商店干员或自选干员，所有盟约的名单同步更新
    'POST /api/roster/switch': (body) => {
      const p = requireProject();
      const to = body.to === 'diy' ? 'diy' : body.to === 'shop' ? 'shop' : null;
      if (!to) throw new HttpError(400, '要更换的干员或方向不正确。');
      const charId = String(body.charId ?? '');
      const { project: switched, moved, name } = switchSide(p, charId, to);
      // bond：换边（或从其他一期加入）的同时加入这个盟约
      const ctx = body.bond ? traitCtx(switched) : null;
      const project = ctx ? setOperatorBond(switched, operatorOf(charId, ctx), String(body.bond), true, ctx) : switched;
      store.save(project);
      return { state: state(), moved, name };
    },
    // 一条官方特质属于哪名干员（改动清单、导出检查的跳转）
    'GET /api/operator/of-trait': (_body, url) => {
      const id = String(url.searchParams.get('garrison'));
      const rec = Object.values(traitCtx(requireProject()).chess).find((r) => !r.isDiy && r.charId && (r.garrisonIds ?? []).includes(id));
      return { charId: rec?.charId ?? null };
    },
    'GET /api/operator': (_body, url) => operatorView(requireProject(), String(url.searchParams.get('id'))),
    'POST /api/operator/update': (body) => {
      const p = requireProject();
      const charId = String(body.charId);
      if (!operatorOf(charId, traitCtx(p))) throw new HttpError(404, `这个游戏版本中没有干员“${charId}”。`);
      const project = setTrait(p, charId, body.patch ?? {});
      store.save(project);
      return { state: state(), view: operatorView(project, charId) };
    },
    'POST /api/operator/remove': (body) => {
      const project = removeTrait(requireProject(), String(body.charId));
      store.save(project);
      return { state: state(), view: operatorView(project, String(body.charId)) };
    },
    // 干员页中加入 / 退出一个盟约（官方盟约或新盟约）。官方成员退出 = 在插件中把它移出该盟约
    'POST /api/operator/bond': (body) => {
      const p = requireProject();
      const charId = String(body.charId);
      const ctx = traitCtx(p);
      const op = operatorOf(charId, ctx);
      if (!op) throw new HttpError(404, `这个游戏版本中没有干员“${charId}”。`);
      const project = setOperatorBond(p, op, String(body.bond ?? ''), body.member !== false, ctx);
      store.save(project);
      return { state: state(), view: operatorView(project, charId) };
    },
    'GET /api/join': (_body, url) => joinView(requireProject(), String(url.searchParams.get('bond'))),
    'POST /api/join/update': (body) => {
      const p = requireProject();
      const bond = String(body.bond);
      if (!traitCtx(p).bonds[bond]) throw new HttpError(404, `这个游戏版本没有盟约“${bond}”。`);
      const project = setJoin(p, bond, { members: body.members, diyMembers: body.diyMembers, leave: body.leave, diyLeave: body.diyLeave });
      store.save(project);
      return { state: state(), view: joinView(project, bond) };
    },
    'GET /api/bond-addon': (_body, url) => addonView(requireProject(), String(url.searchParams.get('bond'))),
    'POST /api/bond-addon/update': (body) => {
      const p = requireProject();
      const bond = String(body.bond);
      if (!install.table(p.gameVersion, 'bonds')[bond]) throw new HttpError(404, `这个游戏版本没有盟约“${bond}”。`);
      const project = setAddon(p, bond, body.reset ? { effects: [], rules: [], dropTiers: [], autoDesc: true, desc: '' } : body.patch ?? {});
      store.save(project);
      return { state: state(), view: addonView(project, bond) };
    },
    'GET /api/trial': () => trial.info(),
    'POST /api/trial/start': () => {
      const p = requireProject();
      requireOriginalOnDisk();
      return trial.start(p);
    },
    'POST /api/trial/stop': () => trial.stop(),
    'GET /api/band-addon': (_body, url) => bandAddonView(requireProject(), String(url.searchParams.get('band'))),
    'POST /api/band-addon/update': (body) => {
      const p = requireProject();
      const band = String(body.band);
      if (!install.table(p.gameVersion, 'bands')[band]) throw new HttpError(404, `这个游戏版本没有策略“${band}”。`);
      const project = setBandAddon(p, band, body.reset ? { rules: [] } : body.patch ?? {});
      store.save(project);
      return { state: state(), view: bandAddonView(project, band) };
    },
    'GET /api/plan': () => planView(requireProject()),
    'POST /api/plan/draft': (body) => {
      const p = requireProject();
      return draftPlan(String(body.text ?? '').slice(0, PLAN_LIMITS.text), [], planCtx(p));
    },
    'POST /api/plan/start': (body) => {
      const p = requireProject();
      let items = Array.isArray(body.items) ? body.items : [];
      // 先在整个工程中换边（商店 ⇄ 自选），再按换边后的名单建草稿
      let switched = p;
      for (const [charId, to] of Object.entries(normalizeSwitches(body.switches))) {
        switched = switchSide(switched, charId, to).project;
        items = moveInItems(items, charId, to);
      }
      const { project, todos } = applyPlan(switched, items, planCtx(switched), { addBond, addSummon, setJoin, placeSummon });
      const old = p.plan?.todos ?? [];
      const text = String(body.text ?? '').slice(0, PLAN_LIMITS.text);
      const plan = { stage: 'todo', text: [p.plan?.text, text].filter((x) => x && x.trim()).join('\n\n').slice(0, PLAN_LIMITS.text), todos: mergeTodos(old, todos) };
      const next = { ...project, plan: plan.todos.length ? plan : null, updatedAt: new Date().toISOString() };
      store.save(next);
      return { state: state(), view: planView(next) };
    },
    'POST /api/plan/skip': () => {
      const p = requireProject();
      // 已有待办时只关闭向导，保留待办
      const next = { ...p, plan: p.plan?.todos?.length ? { ...p.plan, stage: 'todo' } : null };
      store.save(next);
      return { state: state() };
    },
    'POST /api/plan/ask': () => {
      const p = requireProject();
      store.save({ ...p, plan: { ...(p.plan ?? {}), stage: 'ask' } });
      return { state: state() };
    },
    'POST /api/plan/check': (body) => {
      const p = requireProject();
      const todos = (p.plan?.todos ?? []).map((t) => (t.id === String(body.id) ? { ...t, done: !!body.done } : t));
      const next = { ...p, plan: { ...p.plan, todos } };
      store.save(next, { content: false });
      return { state: state(), view: planView(next) };
    },
    'POST /api/plan/clear': () => {
      const p = requireProject();
      const next = { ...p, plan: null };
      store.save(next, { content: false });
      return { state: state(), view: planView(next) };
    },
    'GET /api/newbond/options': () => {
      const p = requireProject();
      const options = bondOptions(p);
      return { ...options, others: otherChoices(p, options) };
    },
    'GET /api/newbond': (_body, url) => bondView(requireProject(), String(url.searchParams.get('key'))),
    'POST /api/newbond': (body) => {
      const { project, bond } = addBond(requireProject(), body.init ?? {});
      store.save(project);
      return { state: state(), view: bondView(project, bond.key) };
    },
    'POST /api/newbond/update': (body) => {
      const patch = { ...(body.patch ?? {}) };
      if (patch.icon?.png) {
        const problem = pngProblem(new Uint8Array(Buffer.from(String(patch.icon.png), 'base64')));
        if (problem) throw new HttpError(400, `无法使用这张图片：${problem}`);
      }
      let project;
      try {
        project = updateBond(requireProject(), String(body.key), patch);
      } catch (err) {
        throw new HttpError(404, err instanceof Error ? err.message : String(err));
      }
      store.save(project);
      return { state: state(), view: bondView(project, String(body.key)) };
    },
    'POST /api/newbond/remove': (body) => {
      const project = removeBond(requireProject(), String(body.key));
      store.save(project);
      return { state: state() };
    },
    'GET /api/bond-icon': (_body, url, res) => {
      if (!install) throw new HttpError(409, '还没有选择原版的安装目录。');
      const file = install.bondIconFile(String(url.searchParams.get('key')));
      if (!file) throw new HttpError(404, '这份原版尚未下载美术，无法显示官方图标。');
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' });
      res.end(fs.readFileSync(file));
      return SENT;
    },
    'POST /api/export': async () => {
      const p = requireProject();
      requireOriginalOnDisk();
      const built = buildPlugin(p, install);
      if (built.problems.length) {
        return { ok: false, written: false, problems: built.problems.map((x) => editorIssue(x, 'problem')), warnings: built.warnings.map((w) => editorIssue(w, 'warning')), rev: Number(p.rev) || 0 };
      }
      let dir;
      try {
        dir = writePlugin(p, install, built);
      } catch (err) {
        if (err instanceof ExportError) throw new HttpError(409, err.message);
        throw err;
      }
      const result = await validatePlugin(install.root, dir, { version: p.gameVersion });
      const warnings = [...built.warnings.map((w) => editorIssue(w, 'warning')), ...result.warnings];
      return { ...result, warnings, written: true, dir, pluginId: p.pluginId, ops: built.ops.length, script: built.script, rev: Number(p.rev) || 0 };
    },
  };

  async function handleApi(req, res, url) {
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) throw new HttpError(404, '没有这个接口');
    let body = {};
    if (req.method === 'POST') {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024 * 1024) {
          // 不再读取剩余内容：回复后断开连接，否则未读完的部分会被当作下一个请求
          res.setHeader('connection', 'close');
          throw new HttpError(413, '请求太大');
        }
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      body = text ? JSON.parse(text) : {};
    }
    const out = await route(body, url, res);
    if (out !== SENT) send(res, 200, JSON.stringify(out), MIME['.json']);
  }

  function serveFile(res, file) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, '没有这个文件');
    send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] ?? 'application/octet-stream');
  }

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname.slice('/editor/'.length));
    if (rel.startsWith('vendor/')) {
      const target = VENDOR[rel.slice('vendor/'.length)];
      if (!target) throw new HttpError(404, '没有这个文件');
      return serveFile(res, path.join(ROOT, 'node_modules', target));
    }
    if (rel.startsWith('core/')) {
      const file = path.resolve(CORE_DIR, rel.slice('core/'.length));
      if (!file.startsWith(CORE_DIR + path.sep)) throw new HttpError(404, '没有这个文件');
      return serveFile(res, file);
    }
    if (!rel) rel = 'index.html';
    const file = path.resolve(UI_DIR, rel);
    if (!file.startsWith(UI_DIR + path.sep)) throw new HttpError(404, '没有这个文件');
    return serveFile(res, file);
  }

  const allowedHosts = new Set();
  const server = http.createServer(async (req, res) => {
    try {
      // 只接受本机地址的访问，防止网页通过 DNS 重绑定调用接口
      const hostHeader = String(req.headers.host ?? '').toLowerCase();
      if (!allowedHosts.has(hostHeader)) throw new HttpError(403, '只允许本机访问');
      const url = new URL(req.url ?? '/', `http://${hostHeader}`);
      if (url.pathname === '/' || url.pathname === '/editor') {
        res.writeHead(302, { location: '/editor/' });
        return res.end();
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (url.pathname.startsWith('/editor/')) return serveStatic(req, res, url);
      throw new HttpError(404, '没有这个页面');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) log(`[editor] ${err?.stack ?? err}`);
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) send(res, status, JSON.stringify({ error: message, ...(err?.extra ?? {}) }), MIME['.json']);
      else res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const actualPort = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  for (const h of ['127.0.0.1', 'localhost', '[::1]']) allowedHosts.add(`${h}:${actualPort}`);
  const url = `http://127.0.0.1:${actualPort}/editor/`;
  log(`[editor] ${url}`);
  return {
    url,
    port: actualPort,
    close: async () => {
      downloader.cancel();
      await downloader.job;
      await assets.cancel();
      await room.close();
      await game.stop();
      // 浏览器中打开的页面可能仍在连接：空闲连接立即断开，两秒后仍未断开的强制断开，避免无法关闭
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), 2000).unref();
      });
    },
    game,
    room,
    downloader,
    assets,
    get install() {
      return install;
    },
  };
}

/** 开房出错时返回 400，附带白话说明。 */
function roomCall(fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof RoomError) throw new HttpError(400, err.message, { code: err.code });
    throw err;
  }
}

/** 路由已自行写完响应（图片等）。 */
const SENT = Symbol('sent');

/** 编辑器自行发现的问题，格式与原版检查器一致。key：newbond|<盟约>|<部分>、newsummon|…，或改动的键。 */
function editorIssue(x, level) {
  if (x.key.startsWith('settings|')) {
    return { code: 'EDITOR_SETTINGS', level, where: 'settings', message: x.message, fix: '点击顶栏的“工程设置”填写。', detail: '' };
  }
  const m = /^(newbond|newsummon|trait|join|addon|roster)\|([^|]+)\|(.*)$/.exec(x.key);
  return {
    code: m ? { newbond: 'EDITOR_BOND', newsummon: 'EDITOR_SUMMON', trait: 'EDITOR_TRAIT', join: 'EDITOR_JOIN', addon: 'EDITOR_ADDON', roster: 'EDITOR_ROSTER' }[m[1]] : 'EDITOR_CHANGE',
    level,
    where: m ? `${m[1]}.${m[2]}.${m[3]}` : x.key,
    message: x.message,
    fix: m ? '' : '在改动清单中删除或改正这一条。',
    detail: '',
  };
}

function send(res, status, body, type) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(body);
}

/** 字段在记录中的位置说明：召唤物的不同变体、技能等。 */
function whereOf(cat, p) {
  const i = p.indexOf('variants');
  if (i >= 0 && typeof p[i + 1] === 'string') {
    const chess = p[i + 1];
    return `${cat.chessName(chess)}${/_b$/.test(chess) ? '（精英）' : ''}的召唤物`;
  }
  if (p[0] === 'skills') return `技能 ${Number(p[1]) + 1}`;
  if (p[0] === 'talents') return '天赋';
  if (p[0] === 'abilities') return '能力';
  return '';
}

/** 详情页的描述（应用描述替换后的当前文字）。 */
function describeCurrent(kind, patched, detail) {
  return detail.descriptions.map((d, i) => {
    const source = i === 0 ? patched.desc ?? d.text : d.text;
    return { title: d.title, text: stripRich(source) };
  });
}

