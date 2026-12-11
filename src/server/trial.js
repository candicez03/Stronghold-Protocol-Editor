// “自动试一下”：导出一份试玩插件 → 原版检查 → 用原版自带的战斗测试工具（发布版也包含）对每项改动各运行几场战斗；
// 原版为源码（带对局测试工具）时再试备战。进度逐步报告给界面，结果写成白话（core/trial.js）。
// 试玩插件使用单独的 id（TRIAL_ID），试完后删除，不影响工程自身导出的插件。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildPlugin, writePlugin, projectTables } from './exporter.js';
import { validatePlugin } from './validate.js';
import { spawnScript, readLines } from './proc.js';
import { planTrial, explainBattle, explainPrep, tokenNames, TRIAL_LIMITS, TRIAL_STATS } from '../core/trial.js';
import { bondRecordId } from '../core/bonds.js';

export const TRIAL_ID = 'sp-editor-try';
const MARK = '@@TRIAL ';

const STEPS = [
  ['export', '导出一份试用插件'],
  ['check', '原版检查'],
  ['compose', '让原版读进试用插件'],
  ['battle', '在原版的战斗引擎里打几场'],
  ['prep', '在原版的对局里试备战'],
  ['report', '整理结果'],
];

/** 交给原版 node 运行的两个脚本：组合内容（与 tools/plugin.mjs test 相同），再按计划运行战斗。 */
function composeScript(root, version, setFile) {
  const url = (rel) => JSON.stringify(pathToFileURL(path.join(root, rel)).href);
  return `import fs from 'node:fs';
const { pluginDirs } = await import(${url('tools/plugin.mjs')});
const { createPluginRegistry } = await import(${url('server/plugins/registry.js')});
const { buildContentSet } = await import(${url('server/plugins/contentSet.js')});
const official = createPluginRegistry(pluginDirs(${JSON.stringify(root)}));
const registry = { ...official, plugin: (key) => { const p = official.plugin(key); return p ? { ...p, status: 'loaded', ...(p.script ? { script: { ...p.script, execution: 'trusted' } } : {}) } : null; } };
const set = buildContentSet({ registry, ids: [${JSON.stringify(TRIAL_ID)}], version: ${JSON.stringify(version)} });
if (!set.cs) { console.error(JSON.stringify(set.problems)); process.exit(1); }
fs.writeFileSync(${JSON.stringify(setFile)}, JSON.stringify({ ...set, scripts: set.scripts ?? [] }));
`;
}

function runScript(root, plan, enemy, withPrep, modeId) {
  const url = (rel) => JSON.stringify(pathToFileURL(path.join(root, rel)).href);
  return `const MARK = ${JSON.stringify(MARK)};
const say = (o) => console.log(MARK + JSON.stringify(o));
const PLAN = ${JSON.stringify(plan)};
const STATS = ${JSON.stringify(Object.keys(TRIAL_STATS))};
const SECONDS = ${TRIAL_LIMITS.seconds};
const { makeBattle } = await import(${url('test/helpers/battleHarness.js')});
function battle(sc, v) {
  const h = makeBattle({
    units: sc.units.map((c, i) => ({ chessId: c, row: 9 + (i % 3), col: 5 + Math.floor(i / 3) })),
    bonds: v.bonds || {}, bandId: v.bandId ?? null, autoFinish: false, timeLimit: 200,
    enemies: [{ key: ${JSON.stringify(enemy)}, time: 0.5, count: 60, interval: 0.7 }],
  });
  const status = {};
  const skills = {};
  h.b.on('statusApplied', (e) => { const s = e && e.status; if (s) status[s] = (status[s] || 0) + 1; });
  const ammo = {};
  h.b.on('skillStart', (e) => { const u = e && e.unit; if (u && (u.kind === 'op' || u.kind === 'token')) skills[u.defId] = (skills[u.defId] || 0) + 1; });
  // 弹药型技能刚开启时的弹药（在所有开启技能效果之后统计），每名干员只记第一次
  h.b.on('skillStart', (e) => { const u = e && e.unit; const sk = e && e.skill; if (u && u.kind === 'op' && sk && sk.kind === 'ammo' && !(u.defId in ammo)) ammo[u.defId] = sk.ammoLeft; }, { priority: -100 });
  const dp0 = h.b.players[0].dp;
  h.run(1);
  const stats = {};
  for (const u of h.b.allyUnits) if (u.kind === 'op') { const s = {}; for (const k of STATS) if (typeof u.s[k] === 'number') s[k] = u.s[k]; stats[u.uid ?? u.id ?? u.defId] = s; }
  const tokens = {};
  for (let t = 0; t < SECONDS; t++) {
    const n = {};
    for (const u of h.b.allyUnits) if (u.kind === 'token' && !u.dead && u.alive !== false) n[u.defId] = (n[u.defId] || 0) + 1;
    for (const [k, x] of Object.entries(n)) tokens[k] = Math.max(tokens[k] || 0, x);
    h.run(1);
  }
  return { stats, tokens, status, skills, ammo, dp: Math.round(h.b.players[0].dp - dp0), kills: h.b.killed };
}
let i = 0;
for (const sc of PLAN.battles) for (const v of sc.variants) {
  say({ t: 'start', side: 'battle', i, label: sc.title + ' · ' + v.label });
  let obs;
  try { obs = battle(sc, v); } catch (e) { obs = { error: String(e && e.message || e).slice(0, 300) }; }
  say({ t: 'done', side: 'battle', i, obs });
  i++;
}
${withPrep ? `const { makeMatch, give, legalTileFor } = await import(${url('test/match/harness.js')});
function prep(sc, v) {
  // 单人规程每局随机关闭一些盟约和干员：更换种子，直到用到的干员都可用
  const need = [...v.units, ...(v.gain ? [v.gain] : [])];
  let h = null;
  for (let seed = 1; seed <= 300 && !h; seed++) {
    const t = makeMatch({ mode: 'solo', fake: true, seed${modeId ? `, modeId: ${JSON.stringify(modeId)}` : ''} }).start();
    if (need.some((id) => t.m.chessExcluded && t.m.chessExcluded(t.m.gd.chess(id)))) t.m.dispose();
    else h = t;
  }
  if (!h) throw new Error('换了 300 局，用到的干员总有被这一期随机禁用的');
  try {
    h.toPrep(1, { band: v.bandId || h.m.gd.bandIds()[0] });
    const ps = h.ps('p_0');
    ps.bandId = v.bandId ?? null;
    ps.hand.fill(null); ps.temp.fill(null); ps.board.clear();
    ps.funds = 9999;
    for (let k = 0; k < 10; k++) ps.levelUp && ps.levelUp();
    ps.funds = 500;
    const snap = () => {
      const all = ps.allChess();
      return { funds: ps.funds, items: all.filter((x) => x && x.kind === 'item').length, pieces: all.filter((x) => x && x.kind === 'chess').length,
        layers: Object.fromEntries(Object.entries(ps.bondsView()).map(([k, b]) => [k, (b && b.layers) || 0])) };
    };
    const diff = (a, b) => {
      const layers = {};
      for (const k of new Set([...Object.keys(a.layers), ...Object.keys(b.layers)])) { const d = (b.layers[k] || 0) - (a.layers[k] || 0); if (d) layers[k] = d; }
      return { funds: b.funds - a.funds, items: b.items - a.items, pieces: b.pieces - a.pieces, layers };
    };
    const out = {};
    // 获得时：先获取一名（进入手牌）观察变化，再把要上场的干员放上场
    if (v.gain) { const a = snap(); const r = ps.acquireChess(v.gain, { source: 'grant' }); out.gain = diff(a, snap()); out.gainOk = r !== false && (!r || r.ok !== false); }
    for (const c of v.units) give(h.m, ps, c, 'board', legalTileFor(h.m, ps, c));
    const s0 = snap();
    h.m.dispatch(ps, 'onRoundStart', { round: 2 });
    const s1 = snap();
    h.m.dispatch(ps, 'onPrepEnd', { round: 2 });
    out.roundStart = diff(s0, s1);
    out.prepEnd = diff(s1, snap());
    out.tiers = Object.fromEntries(Object.entries(ps.bonds || {}).filter(([k, b]) => k === (sc.focus && sc.focus.bond) || (b && b.active)).map(([k, b]) => [k, (b && b.active && b.tier) || 0]));
    return out;
  } finally { h.m.dispose(); }
}
let j = 0;
for (const sc of PLAN.preps) for (const v of sc.variants) {
  say({ t: 'start', side: 'prep', i: j, label: sc.title + ' · ' + v.label });
  let obs;
  try { obs = prep(sc, v); } catch (e) { obs = { error: String(e && e.message || e).slice(0, 300) }; }
  say({ t: 'done', side: 'prep', i: j, obs });
  j++;
}` : ''}
say({ t: 'end' });
`;
}

/** 单人模式：该版本有 mode_single_normal 时使用它，否则查找一个单人普通难度的模式。 */
function soloMode(config) {
  const modes = Object.values(config?.modes ?? {});
  if (modes.some((m) => m.modeId === 'mode_single_normal')) return 'mode_single_normal';
  return (modes.find((m) => m.type === 'SINGLE' && m.difficulty === 'NORMAL') ?? modes.find((m) => m.type === 'SINGLE'))?.modeId ?? null;
}

/** 原版中可用的敌人：优先使用测试中一直使用的史莱姆。 */
function pickEnemy(enemies) {
  if (enemies.enemy_1007_slime) return 'enemy_1007_slime';
  return Object.keys(enemies).find((k) => /^enemy_\d+_/.test(k)) ?? Object.keys(enemies)[0];
}

export class Trial {
  /** @param {{ install: () => any }} o */
  constructor({ install }) {
    this.install = install;
    this.state = { status: 'idle' };
    this.child = null;
  }

  info() {
    const s = this.state;
    return s.status === 'idle' ? s : { ...s, elapsed: Math.round(((s.endedAt ?? Date.now()) - s.startedAt) / 1000) };
  }

  stop() {
    if (this.state.status !== 'running') return this.info();
    this.stopped = true;
    try { this.child && process.kill(process.platform === 'win32' ? this.child.pid : -this.child.pid); } catch { this.child?.kill(); }
    return this.info();
  }

  /** 开始试玩；已在试玩时不重复开始。 */
  start(project) {
    if (this.state.status === 'running') return this.info();
    this.stopped = false;
    this.state = {
      status: 'running', startedAt: Date.now(), current: null, results: [], skipped: [], error: null,
      steps: STEPS.map(([key, label]) => ({ key, label, state: 'wait', note: '' })),
    };
    this.run(project).catch((err) => this.fail(err instanceof Error ? err.message : String(err)));
    return this.info();
  }

  step(key, state, note = '') {
    const s = this.state.steps.find((x) => x.key === key);
    if (s) Object.assign(s, { state, note });
  }

  fail(message) {
    const running = this.state.steps.find((x) => x.state === 'run');
    if (running) running.state = 'fail';
    Object.assign(this.state, { status: this.stopped ? 'stopped' : 'failed', error: this.stopped ? null : message, current: null, endedAt: Date.now() });
  }

  async run(project) {
    const install = this.install();
    const root = install.root;
    const dir = path.join(install.pluginsDir, TRIAL_ID);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-try-'));
    // 试玩插件更换 id：插件中新记录的 id 带有插件 id（bond_x_<id>_…），工程中的引用一并替换
    const ns = (id) => String(id).replace(/-/g, '_');
    const renamed = JSON.parse(JSON.stringify(project).replaceAll(`_x_${ns(project.pluginId)}_`, `_x_${ns(TRIAL_ID)}_`));
    const trial = { ...renamed, id: TRIAL_ID, pluginId: TRIAL_ID, name: `${project.name}（试用）` };
    try {
      // 1. 导出
      this.step('export', 'run');
      const { tableOf } = projectTables(trial, install);
      const plan = planTrial(trial, { chess: tableOf('chess'), bonds: tableOf('bonds'), bands: tableOf('bands') });
      this.state.skipped = plan.skipped;
      if (!plan.battles.length && !plan.preps.length) {
        this.step('export', 'skip', '没有要试的');
        for (const s of this.state.steps) if (s.state === 'wait') s.state = 'skip';
        Object.assign(this.state, {
          status: 'done', endedAt: Date.now(),
          empty: '这个工程中还没有可以自动试用的内容。自动试一下只检查新盟约、改过效果的官方盟约和策略，以及用积木写的干员特质。只修改了数值时，请导出后在测试房间中查看。',
        });
        return;
      }
      // 发布版原版也带战斗测试工具；没有时无法试玩，立即说明，不必等待导出和检查
      if (!fs.existsSync(path.join(root, 'test/helpers/battleHarness.js'))) {
        for (const s of this.state.steps) s.state = 'skip';
        throw new Error('这份原版中没有战斗测试工具（test/helpers/battleHarness.js），无法使用自动试一下。请换用 0.4 或以上的完整原版，或者导出后在测试房间中试用。');
      }
      const built = buildPlugin(trial, install);
      if (built.problems.length) {
        this.step('export', 'fail', `有 ${built.problems.length} 个问题`);
        throw new Error(`导出存在问题，请先在“导出”中查看：${built.problems[0].message}`);
      }
      writePlugin(trial, install, built);
      this.step('export', 'ok', `${plan.battles.reduce((n, s) => n + s.variants.length, 0)} 场战斗、${plan.preps.reduce((n, s) => n + s.variants.length, 0)} 次备战要打`);
      if (this.stopped) throw new Error('stopped');

      // 2. 原版检查
      this.step('check', 'run');
      const val = await validatePlugin(root, dir, { version: project.gameVersion });
      if (!val.ok) {
        this.step('check', 'fail', val.problems[0]?.message ?? '');
        throw new Error(`未通过原版检查：${val.problems.map((p) => p.message).slice(0, 3).join('；')}。导出时会显示相同的问题。`);
      }
      this.step('check', 'ok', val.warnings?.length ? `通过（${val.warnings.length} 条提醒）` : '通过');
      if (this.stopped) throw new Error('stopped');

      // 3. 组合内容
      this.step('compose', 'run');
      const setFile = path.join(tmp, 'set.json');
      fs.writeFileSync(path.join(tmp, 'compose.mjs'), composeScript(root, project.gameVersion, setFile));
      const composeLog = [];
      const code = await this.spawn([path.join(tmp, 'compose.mjs')], root, {}, (l) => composeLog.push(l));
      if (code !== 0 || !fs.existsSync(setFile)) {
        this.step('compose', 'fail');
        throw new Error(`原版无法读取试用插件：${composeLog.slice(-3).join(' ') || `退出码 ${code}`}`);
      }
      this.step('compose', 'ok');

      // 4、5. 运行战斗
      const withPrep = fs.existsSync(path.join(root, 'test/match/harness.js'));
      const nb = plan.battles.reduce((n, s) => n + s.variants.length, 0);
      const np = withPrep ? plan.preps.reduce((n, s) => n + s.variants.length, 0) : 0;
      if (!nb) this.step('battle', 'skip', '没有战斗中的效果');
      if (!plan.preps.length) this.step('prep', 'skip', '没有备战的效果');
      else if (!withPrep) this.step('prep', 'skip', '发布版原版不含对局测试工具，备战效果请在测试房间中试用');
      const enemies = install.table(project.gameVersion, 'enemies');
      fs.writeFileSync(path.join(tmp, 'run.mjs'), runScript(root, { battles: plan.battles, preps: withPrep ? plan.preps : [] }, pickEnemy(enemies), withPrep && plan.preps.length > 0, soloMode(install.table(project.gameVersion, 'config'))));
      const obs = { battle: [], prep: [] };
      const log = [];
      const exit = await this.spawn([`--import=${pathToFileURL(path.join(root, 'server/plugins/scriptTestSetup.js')).href}`, path.join(tmp, 'run.mjs')], root, { SP_PLUGIN_TEST_SET: setFile }, (line) => {
        if (!line.startsWith(MARK)) return log.push(line);
        let m;
        try { m = JSON.parse(line.slice(MARK.length)); } catch { return; }
        const total = m.side === 'battle' ? nb : np;
        if (m.t === 'start') {
          this.step(m.side, 'run', `${m.i + 1} / ${total}`);
          this.state.current = m.label;
        } else if (m.t === 'done') {
          obs[m.side][m.i] = m.obs;
          if (m.i + 1 === total) this.step(m.side, 'ok', `${total} ${m.side === 'battle' ? '场' : '次'}`);
        }
      });
      if (this.stopped) throw new Error('stopped');
      if (exit !== 0) {
        const running = this.state.steps.find((x) => x.state === 'run');
        if (running) running.state = 'fail';
        throw new Error(`原版的测试工具运行出错：${log.slice(-4).join(' ').slice(0, 600) || `退出码 ${exit}`}`);
      }

      // 6. 整理
      this.step('report', 'run');
      this.state.current = null;
      const bondsTable = tableOf('bonds');
      const newBonds = new Map((project.bonds ?? []).map((b) => [bondRecordId(TRIAL_ID, b.key), b.name || b.key]));
      const names = { token: tokenNames(trial, tableOf('tokens')), bond: (id) => bondsTable[id]?.name ?? newBonds.get(id) ?? id };
      const results = new Map();
      const add = (sc, side, parts) => {
        if (!results.has(sc.key)) results.set(sc.key, { key: sc.key, title: sc.title, parts: [] });
        results.get(sc.key).parts.push(...parts.map((p) => ({ ...p, side })));
      };
      let k = 0;
      for (const sc of plan.battles) { add(sc, 'battle', explainBattle(sc, obs.battle.slice(k, k + sc.variants.length), names)); k += sc.variants.length; }
      k = 0;
      if (withPrep) for (const sc of plan.preps) { add(sc, 'prep', explainPrep(sc, obs.prep.slice(k, k + sc.variants.length), names)); k += sc.variants.length; }
      this.state.results = [...results.values()];
      if (process.env.SP_TRIAL_DEBUG) this.state.raw = { plan, obs };
      this.step('report', 'ok');
      Object.assign(this.state, { status: 'done', endedAt: Date.now() });
    } catch (err) {
      this.fail(err instanceof Error ? err.message : String(err));
    } finally {
      this.child = null;
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** 用原版的 node 运行脚本，按行读取输出；结束时返回退出码。 */
  spawn(args, cwd, env, onLine) {
    return new Promise((resolve) => {
      const child = spawnScript(args, { cwd, env });
      this.child = child;
      readLines(child, onLine);
      const timer = setTimeout(() => this.stop(), 10 * 60_000);
      child.on('exit', (code) => { clearTimeout(timer); resolve(code ?? 1); });
      child.on('error', () => { clearTimeout(timer); resolve(1); });
    });
  }
}
