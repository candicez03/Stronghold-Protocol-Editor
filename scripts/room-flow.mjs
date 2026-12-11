// 模拟玩家完整运行一次“测试房间”：编辑器制作拉特兰测试用例 → 导出到原版 → 以编辑器的方式启动游戏（SP_TEST_MODE=1，沙箱脚本）
// → 真实浏览器（原版自带的 puppeteer-core 和 test/e2e/client.mjs）：进入大厅、创建测试房间、在房间中启用插件、在干员调配中更换技能、
// 开始 → 用测试面板获取资金和干员 → 拖上场（第 1 回合 3 名开启第一档，第 2 回合升级调度中心、再上 3 名干员开启第二档）→ 运行几回合，
// 每回合检查盟约条、召唤物、弹药、层数、资金。
//
//   node scripts/room-flow.mjs --game <原版目录> [v3|v2|all] [回合数|full]
//   （full：一直运行到本局结束、出现结算画面为止）
//   （也可以用环境变量 SP_GAME_DIR 指定原版目录；需要 Chrome，原版需安装开发依赖）
//
// 结果写入 <系统临时目录>/sp-room-flow/（report.txt、截图、game.log）。运行结束后删除导出的测试插件，不修改原版的其他内容。
// 每局开始时原版会随机禁用盟约和干员：影响测试用例时更换核心盟约组或“重刷本局”（30 秒冷却）。
// 第二期上半的“标准模拟”不载入拉特兰，脚本改选“险境模拟”。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const gi = args.indexOf('--game');
const GAME = gi >= 0 ? path.resolve(args.splice(gi, 2)[1]) : process.env.SP_GAME_DIR ? path.resolve(process.env.SP_GAME_DIR) : null;
if (!GAME || !fs.existsSync(path.join(GAME, 'test', 'e2e', 'client.mjs'))) {
  console.error('用法：node scripts/room-flow.mjs --game <原版目录> [v3|v2|all] [回合数]（原版目录里要有 test/e2e/client.mjs）');
  process.exit(2);
}
const EDITOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(os.tmpdir(), 'sp-room-flow');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const imp = (p) => import(pathToFileURL(p).href);

const { openInstall } = await imp(`${EDITOR}/src/server/install.js`);
const { buildPlugin, writePlugin } = await imp(`${EDITOR}/src/server/exporter.js`);
const { validatePlugin } = await imp(`${EDITOR}/src/server/validate.js`);
const { GameServer } = await imp(`${EDITOR}/src/server/gameServer.js`);
const { lateranoCase } = await imp(`${EDITOR}/test/laterano-case.mjs`);
const { setBandAddon } = await imp(`${EDITOR}/src/core/bands.js`);
const { setTrait } = await imp(`${EDITOR}/src/core/traits.js`);
const { projectTables } = await imp(`${EDITOR}/src/server/exporter.js`);
const E2E = await imp(`${GAME}/test/e2e/client.mjs`);
const puppeteer = createRequire(`${GAME}/package.json`)('puppeteer-core');
const { Client, sleep, freePort } = E2E;

const which = args[0] || 'all';
const FULL = args[1] === 'full';
const ROUNDS = FULL ? 99 : Number(args[1]) || 5;
const VERSIONS = { v3: 'act3autochess@V3_1_1', v2: 'act2autochess@V2_1' };
const report = [];
const log = (...a) => { const s = a.join(' '); console.log(s); report.push(s); };

const inst = await openInstall(GAME);
const cases = {};
for (const [k, v] of Object.entries(VERSIONS)) {
  if (which !== 'all' && which !== k) continue;
  const ver = inst.versions.find((x) => x.id === v);
  if (!ver) throw new Error('no version ' + v + ' in ' + inst.versions.map((x) => x.id));
  const pluginId = `sp-editor-roomflow-${k}`;
  const c = lateranoCase(inst, ver.id, pluginId);
  c.project.id = pluginId;
  // 积木写的新效果：每个官方策略“战斗开始时场上多 1 台冰淇淋机”（只在选择该策略时生效）；
  // 第三名拉特兰干员的特质换成积木“获得时 +5 资金”（不保留官方特质，便于核对资金）
  const iceKey = c.project.summons.find((s) => s.name === '冰淇淋机').key;
  for (const band of Object.keys(inst.table(ver.id, 'bands'))) {
    c.project = setBandAddon(c.project, band, { rules: [{ id: 'ice', when: { t: 'battleStart' }, if: [], do: [{ t: 'summon', token: iceKey, count: 1, place: 'near' }] }] });
  }
  c.blockTrait = projectTables(c.project, inst).tableOf('chess')[c.pieces[2]].charId;
  c.project = setTrait(c.project, c.blockTrait, { keepOfficial: false, effects: [], rules: [{ id: 'g', when: { t: 'gain', who: 'self' }, if: [], do: [{ t: 'funds', value: { n: 5 } }] }] });
  const built = buildPlugin(c.project, inst);
  if (built.problems?.length) throw new Error(JSON.stringify(built.problems));
  const dir = writePlugin(c.project, inst, built);
  const val = await validatePlugin(inst.root, dir, { version: ver.id });
  log(`[${k}] ${ver.label}: 导出 ${dir.split('/').pop()}，原版检查 ${val.ok ? '通过' : '失败 ' + JSON.stringify(val.problems)}`);
  if (!val.ok) process.exit(1);
  cases[k] = { ...c, version: ver.id, label: ver.label, pluginId };
}

const port = await freePort();
const game = new GameServer({ port, log: (l) => fs.appendFileSync(path.join(OUT, 'game.log'), l + '\n') });
await game.start(inst.root);
await game.settled;
if (game.status !== 'running') throw new Error('游戏没起来：' + game.error);
const base = `http://127.0.0.1:${port}`;
log('游戏启动：' + base);

const cleanup = async () => {
  await game.stop?.().catch(() => {});
  for (const c of Object.values(cases)) fs.rmSync(path.join(inst.pluginsDir, c.pluginId), { recursive: true, force: true });
};
process.on('SIGINT', async () => { await cleanup(); process.exit(130); });

let failed = 0;
try {
  for (const [k, c] of Object.entries(cases)) {
    try {
      await runCase(k, c);
    } catch (e) {
      failed++;
      log(`[${k}] 失败：${e.stack || e.message}`);
    }
  }
} finally {
  await cleanup();
  fs.writeFileSync(path.join(OUT, 'report.txt'), report.join('\n') + '\n');
  console.log(`\n${failed ? '没通过' : '全部通过'}。报告和截图：${OUT}`);
}
process.exit(failed ? 1 : 0);

async function runCase(k, c) {
  const cl = new Client(puppeteer, base, k, { prefix: `room-${k}`, lobbyVersion: c.version });
  cl.problems = [];
  try {
    await cl.open();
    await cl.enter('编辑器测试');
    const shot = async (n) => cl.page.screenshot({ path: path.join(OUT, `${k}-${n}.png`) });
    await sleep(4000);
    await shot('lobby');
    // 独立模拟 → 勾选测试房间 → 创建
    if (await cl.exists('.reg-switch__opt')) {
      await cl.click('.reg-switch__opt', '个人模拟');
      await sleep(500);
      await cl.click('.mode-card');
    } else await cl.click('.mode-card', '独立模拟');
    await sleep(1500);
    await shot('create');
    await cl.page.waitForSelector('[data-testid="create-test"] input', { timeout: 15000 });
    const checked = await cl.page.$eval('[data-testid="create-test"] input', (el) => el.checked);
    if (!checked) await cl.click('[data-testid="create-test"]');
    // 该模式不载入拉特兰（例如第二期上半的“标准模拟”）：更换难度
    const offText = () => cl.page.$eval('[data-testid="proto-off-bonds"]', (e) => e.textContent).catch(() => '');
    // 盟约大厅的难度卡不显示“未载入的盟约”，直接查看该版本的数据
    const cfgPath = `${GAME}/data/versions/${c.version.toLowerCase().replace('@', '-')}/config.json`;
    const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : { modes: {} };
    const offInData = (cfg.modes?.mode_single_funny?.inactiveBondIds || []).includes(c.bondId);
    if (offInData && (await cl.exists('.diff-card'))) {
      await cl.click('.diff-card', '险境模拟');
      await sleep(700);
      log(`[${k}] “标准模拟”不载入${c.bondId}，改选“险境模拟”`);
    }
    if ((await offText()).includes('拉特兰')) {
      const n = await cl.page.$$eval('.diff-card', (l) => l.length);
      for (let i = 0; i < n && (await offText()).includes('拉特兰'); i++) {
        await cl.page.evaluate((i) => document.querySelectorAll('.diff-card')[i].click(), i);
        await sleep(700);
      }
      const name = await cl.page.$eval('.diff-card.is-selected .pcard__name', (e) => e.textContent).catch(() => '?');
      log(`[${k}] 默认难度不载入拉特兰，改选“${name}”：${(await offText()) || '所有盟约都载入'}`);
    }
    await cl.click('.proto-start');
    const room = (await cl.waitFor((s) => !!s.room?.code, 'room created')).room;
    log(`[${k}] 建了测试房间 ${room.code}`);
    await sleep(800);
    await shot('room');
    await window_(cl, k, c, shot);
  } finally {
    if (cl.problems.length) log(`[${k}] 页面问题：\n  ` + cl.problems.slice(0, 20).join('\n  '));
    await cl.close();
  }
}

async function window_(cl, k, c, shot) {
  const page = cl.page;
  // 房间顶部的“原版”→ 插件面板 → 启用测试插件
  await cl.click('button, .plugtag', '原版');
  await page.waitForSelector(`li[data-plugin="${c.pluginId}"] .plugrow__switch`, { timeout: 20000 });
  await sleep(300);
  await shot('plugins');
  for (let i = 0; i < 6; i++) {
    if (await cl.click(`li[data-plugin="${c.pluginId}"] .plugrow__switch`, null, { optional: true, timeout: 3000 })) break;
    await sleep(1000);
  }
  await page.waitForFunction((id) => document.querySelector(`li[data-plugin="${id}"] .plugrow__switch`)?.getAttribute('aria-checked') === 'true', { timeout: 30000 }, c.pluginId);
  await page.waitForFunction(() => document.querySelector('[data-testid="content-state"]')?.classList.contains('is-ready'), { timeout: 60000 }).catch(() => {});
  const cs = await page.$eval('[data-testid="content-state"]', (e) => e.textContent).catch(() => '(没有状态行)');
  log(`[${k}] 插件面板：${cs}`);
  await shot('plugins-on');
  await cl.click('button', '完成');
  await sleep(300);
  // 干员调配：插件加入的干员也可以选择技能（房间中的调配读取房间的内容）
  c.loadoutPick = await loadoutCheck(cl, k, c, shot).catch((e) => { log(`[${k}] ✗ 干员调配：${e.message}`); return null; });
  // 开始
  await cl.click('button, .rp-start, .proto-start, [class*="start"]', '开始模拟', { timeout: 20000 });
  await gotoPrep(cl, k, 1, shot, c);
  await playRounds(cl, k, c, shot);
}

/** 房间中的“干员调配”：找到测试用例的干员（有新加入的干员时优先），换成另一个技能。返回 { chessId, skill }。 */
async function loadoutCheck(cl, k, c, shot) {
  const page = cl.page;
  const target = (c.added && c.added[0]) || c.pieces[0];
  await cl.click('.room-loadout, .rs-loadout', null, { timeout: 8000 });
  await page.waitForSelector('[data-testid="loadout-view-list"], .lo-card', { timeout: 15000 });
  if (await cl.exists('[data-testid="loadout-view-list"]')) { await cl.click('[data-testid="loadout-view-list"]', null, { optional: true, timeout: 2000 }); await sleep(600); }
  const sel = `[data-chess="${target}"]`;
  const found = await page.waitForSelector(sel, { timeout: 10000 }).then(() => true, () => false);
  if (!found) {
    const ids = await page.$$eval('[data-chess]', (l) => l.map((e) => e.dataset.chess).filter((x) => x.includes('_x_')).slice(0, 10));
    throw new Error(`调配里找不到 ${target}（插件干员：${JSON.stringify(ids)}）`);
  }
  await page.$eval(sel, (e) => e.scrollIntoView({ block: 'center' }));
  await sleep(300);
  const skills = await page.$$eval(`${sel} .lo-q--skill`, (l) => l.map((b) => ({ i: Number(b.dataset.skill), on: b.getAttribute('aria-pressed') === 'true', label: b.getAttribute('aria-label') })));
  if (skills.length < 2) throw new Error(`${target} 只有 ${skills.length} 个技能可选：${JSON.stringify(skills)}`);
  const pick = skills.find((x) => !x.on);
  await page.$eval(`${sel} .lo-q--skill[data-skill="${pick.i}"]`, (b) => b.click());
  await page.waitForFunction((s) => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', { timeout: 5000 }, `${sel} .lo-q--skill[data-skill="${pick.i}"]`);
  await shot('loadout');
  log(`[${k}] ✓ 干员调配：${target} 可选 ${skills.length} 个技能，改成“${pick.label.split(' · ').slice(0, 2).join(' ')}”`);
  await page.keyboard.press('Escape');
  await sleep(400);
  if (await cl.exists('[data-testid="loadout-back"]')) await cl.click('[data-testid="loadout-back"]', null, { optional: true, timeout: 2000 });
  await sleep(1500); // 修改经去抖后发送给服务器
  return { chessId: target, skill: pick.i };
}

/** 简报、策略选择、机变：一直推进到第 round 回合的休整期。 */
async function gotoPrep(cl, k, round, shot, c = null) {
  const t0 = Date.now();
  let lastReroll = 0;
  let groupTried = new Set();
  let stuckPhase = null;
  let stuckAt = 0;
  let drafted = false;
  let shotInfo = false;
  while (Date.now() - t0 < (c ? 600000 : 300000)) {
    const s = await cl.st();
    if (s.phase === 'PREP' && s.round === round && !s.ready) return s;
    if (s.result || s.phase === 'RESULT') return s;
    if (s.phase === 'INFO_CHECK' && c) {
      // 本局随机禁用的盟约和干员：影响测试用例时更换核心盟约组，仍不行时“重刷本局”（单人局立即生效，30 秒冷却）
      const pub = await cl.page.evaluate(() => { const p = globalThis.__SP__.store.get().match.public; return { off: p.disabledBonds || [], banned: p.bannedChess || [], choice: p.bondChoice || null, rev: p.setupRevision, vote: !!p.rerollVote }; });
      const needBonds = c.bondId.startsWith('bond_x_') ? [] : [c.bondId];
      const blocked = [...needBonds.filter((b) => pub.off.includes(b)), ...c.pieces.slice(0, 3).filter((p) => pub.banned.includes(p))];
      if (blocked.length) {
        const cur = pub.choice?.picked;
        const other = pub.choice ? [0, 1].find((i) => i !== cur && !groupTried.has(i)) : undefined;
        if (cur != null) groupTried.add(cur);
        if (other !== undefined) {
          log(`[${k}] 这局挡住了 ${blocked.join('、')}，换核心盟约组 ${other + 1}`);
          groupTried.add(other);
          await cl.click(`[data-testid="bond-group-pick-${other}"]`, null, { optional: true, timeout: 3000 });
          await sleep(1200);
          continue;
        }
        if (Date.now() - lastReroll > 31000 && !pub.vote) {
          log(`[${k}] 这局挡住了 ${blocked.join('、')}，重刷本局`);
          lastReroll = Date.now();
          groupTried = new Set();
          await cl.click('button', '重刷本局', { optional: true, timeout: 3000 });
          await sleep(1500);
        } else await sleep(1000);
        continue;
      }
    }
    if (s.phase === 'INFO_CHECK') {
      if (await cl.exists('[data-testid="bond-group-pick-0"][aria-pressed="false"]') && !(await cl.exists('[data-testid^="bond-group-pick-"][aria-pressed="true"]'))) {
        await cl.click('[data-testid="bond-group-pick-0"]', null, { optional: true, timeout: 2000 });
        await sleep(600);
      }
      if (!(await cl.click('.brief__foot button', '确认编队', { optional: true, timeout: 1500 }))) await cl.click('.brief-go', null, { optional: true, timeout: 1500 });
      if (Date.now() - t0 > 20000 && !shotInfo) { shotInfo = true; await cl.page.screenshot({ path: OUT + '/' + k + '-info.png' }); }
    }
    else if (s.phase === 'BAND_DRAFT' && !drafted) {
      await sleep(800);
      await shot?.('draft');
      if (await cl.click('.dband', null, { optional: true, timeout: 3000 })) {
        drafted = await cl.click('.draft-detail__btns .btn--primary', '确认选择', { optional: true, timeout: 5000 });
      }
    } else if (s.phase === 'CUSTOM_CHECK') {
      await cl.click('.brief__foot button', '确认编队', { optional: true, timeout: 3000 });
    } else if (s.phase && !['PREP', 'COMBAT', 'UNITE', 'FINAL_ASSAULT', 'HIDDEN_CORE', 'RESULT', 'INFO_CHECK', 'BAND_DRAFT', 'CUSTOM_CHECK', 'SP_DRAFT'].includes(s.phase)) {
      // 关闭计时后，回合结算（SETTLE）等阶段会暂停：使用测试面板的“继续被暂停的阶段”
      if (stuckPhase !== s.phase) { stuckPhase = s.phase; stuckAt = Date.now(); }
      else if (Date.now() - stuckAt > 4000) {
        await openConsole(cl);
        await cl.click('.testconsole button', '继续被暂停的阶段', { optional: true, timeout: 2000 });
        await closeConsole(cl);
        stuckAt = Date.now();
      }
    } else if (s.phase === 'SP_DRAFT') {
      await cl.click('.spcard.is-pickable', null, { optional: true, timeout: 3000 });
      await cl.click('.spcard.is-armed', null, { optional: true, timeout: 3000 });
    }
    await sleep(500);
  }
  await cl.page.screenshot({ path: `${OUT}/${k}-stuck-r${round}.png` }).catch(() => {});
  const extra = await cl.page.evaluate(() => { const s = globalThis.__SP__.store.get(); return { keys: Object.keys(s), screen: s.screen ?? s.route ?? null, result: s.match?.result ? Object.keys(s.match.result) : null, url: location.href, text: document.body.innerText.slice(0, 300) }; }).catch((e) => String(e));
  throw new Error(`到不了第 ${round} 回合的休整期：${JSON.stringify(await cl.st())} ${JSON.stringify(extra)}`);
}

// ---- 休整期中的操作 ---------------------------------------------------------------------------------------------

/** 盟约条：该盟约的人数、档位、层数（store 中 match.private 的盟约）。 */
async function bondState(cl, id) {
  return cl.page.evaluate((id) => {
    const s = globalThis.__SP__.store.get();
    const priv = s.match.private || {};
    const list = priv.bonds || priv.bondsView || null;
    const one = Array.isArray(list) ? list.find((b) => (b.bondId || b.id) === id) : list && list[id];
    return one ? JSON.parse(JSON.stringify(one)) : null;
  }, id);
}

async function openConsole(cl) {
  if (await cl.exists('.testconsole.is-open')) return;
  await cl.page.mouse.click(cl.w / 2, 40);
  await cl.page.keyboard.press('Backquote');
  await sleep(300);
  if (!(await cl.exists('.testconsole.is-open'))) await cl.click('.testconsole__tab');
  await cl.page.waitForSelector('.testconsole.is-open', { timeout: 5000 });
}

/** 测试面板：选择指令、填写输入框、点击执行；返回日志的第一行。 */
async function testCmd(cl, cmd, values) {
  await openConsole(cl);
  const page = cl.page;
  await page.select('.testconsole select', cmd);
  await sleep(150);
  const inputs = await page.$$('.testconsole .testconsole__row input');
  for (let i = 0; i < values.length; i++) {
    const el = inputs[i];
    if (!el) throw new Error(`测试面板“${cmd}”没有第 ${i + 1} 个输入框`);
    await el.click();
    await el.evaluate((x) => x.select());
    await page.keyboard.press('Backspace');
    await el.type(String(values[i]));
    const got = await el.evaluate((x) => x.value);
    if (got !== String(values[i])) throw new Error(`测试面板输入框是“${got}”，应该是“${values[i]}”`);
  }
  const before = await page.$eval('.testconsole__head .t-dim', (e) => e.textContent).catch(() => '');
  await cl.click('.testconsole__run');
  await page.waitForFunction((b) => document.querySelector('.testconsole__head .t-dim')?.textContent !== b, { timeout: 5000 }, before).catch(() => {});
  await sleep(500);
  return page.$eval('.testconsole__log li', (e) => (e.className.includes('is-bad') ? '✗ ' : '') + e.textContent.trim()).catch(() => '');
}

async function closeConsole(cl) {
  if (await cl.exists('.testconsole.is-open')) await cl.click('.testconsole__tab');
  await sleep(200);
}

/** 把手牌中的干员拖上场。 */
async function deploy(cl, max) {
  await cl.hookRequests();
  let n = 0;
  for (let i = 0; i < 12 && n < max; i++) {
    const s = await cl.st();
    if (s.deployCount >= s.deployCap) break;
    const hand = (await cl.handPieces()).filter((p) => p.kind !== 'item');
    if (!hand.length) break;
    const p = hand[0];
    const tile = await cl.freeTileFor(p.uid);
    if (!tile) break;
    const from = await cl.piecePoint(p.uid);
    const to = await cl.tilePoint(tile.row, tile.col);
    if (!from || !to) break;
    await cl.drag(from, to);
    if (await cl.page.waitForSelector('.fwheel__dia', { timeout: 4000 }).then(() => true, () => false)) await cl.swipe('RIGHT');
    await cl.waitFor((x) => x.board !== s.board, 'deploy', 6000).catch(() => null);
    if ((await cl.boardPieces()).some((b) => b.uid === p.uid)) n++;
  }
  return n;
}

/** 本回合战斗中的单位。插件带脚本时战斗在 Worker 中运行，页面上只有快照和事件：
 *  battleRunner.on('ev') 接收事件，fieldMeta().units 识别单位，snapshot().units 查看存活单位和技能条（弹药）。 */
async function battleLook(cl, c) {
  return cl.page.evaluate((C) => {
    const priv = globalThis.__SP__.store.get().match.private;
    const R = globalThis.__SP_RUNNER__;
    if (!R) return null;
    if (!globalThis.__ed) {
      globalThis.__ed = { ev: [], kinds: {} };
      R.on('ev', (f) => { for (const t of f.ev || []) { globalThis.__ed.kinds[t[0]] = (globalThis.__ed.kinds[t[0]] || 0) + 1; if (globalThis.__ed.ev.length < 4000) globalThis.__ed.ev.push(t); } });
    }
    const e = [...R._entries.values()].find((x) => x.own && x.battle) || [...R._entries.values()].find((x) => x.kind === 'normal' && x.fieldId === 'n:' + priv?.playerId);
    if (!e || !e.battle) return null;
    const b = e.battle;
    const ed = globalThis.__ed;
    if (ed.battleId !== e.battleId) { ed.battleId = e.battleId; ed.maxTok = {}; ed.bars = {}; ed.ammo = {}; ed.ev = []; ed.kinds = {}; ed.sample = null; }
    const meta = (b.fieldMeta?.() || {}).units || [];
    const snap = b.snapshot?.() || {};
    const alive = new Map((snap.units || []).map((t) => [t[0], t]));
    const byId = new Map(meta.map((u) => [u.id, u]));
    if (!ed.sample && meta.length) ed.sample = { meta: meta.slice(0, 2), snap: (snap.units || []).slice(0, 2), snapKeys: Object.keys(snap) };
    const tok = {};
    for (const u of meta) if (alive.has(u.id) && C.tokenIds.includes(u.defId)) tok[u.defId] = (tok[u.defId] || 0) + 1;
    for (const [k, v] of Object.entries(tok)) ed.maxTok[k] = Math.max(ed.maxTok[k] || 0, v);
    // 技能条：每名己方干员出现过的最大值（弹药技能开启时为弹药量）
    for (const [id, t] of alive) { const u = byId.get(id); if (u && u.defId && !C.tokenIds.includes(u.defId) && u.side !== 'enemy') { const k = u.defId; const m = Number(t[6]) || 0; ed.bars[k] = Math.max(ed.bars[k] || 0, m); } }
    ed.ammo ||= {};
    for (const [id, left, max] of snap.ammo || []) { const u = byId.get(id); const k = u?.defId ?? id; ed.ammo[k] = Math.max(ed.ammo[k] || 0, max, left); }
    const skills = ed.ev.filter((t) => t[0] === 'skill').map((t) => [byId.get(t[1])?.defId ?? t[1], ...t.slice(2, 4)]);
    const lp = C.loadoutPick;
    const specU = lp ? (e.spec?.players || []).flatMap((p) => p.units || []).find((x) => x.chessId === lp.chessId) : null;
    return { t: b.time ?? null, finished: !!b.finished, maxTok: ed.maxTok, bars: ed.bars, ammo: ed.ammo, skills: skills.slice(0, 12), kinds: ed.kinds,
      loadout: lp ? { spec: specU ? specU.skillIndex ?? null : 'absent' } : null };
  }, { tokenIds: Object.values(c.tokens), loadoutPick: c.loadoutPick || null });
}

/** 该玩家选择的策略。 */
async function myBand(cl) {
  return cl.page.evaluate(() => { const s = globalThis.__SP__.store.get(); return s.match.public?.players?.find((p) => p.playerId === s.me.playerId)?.bandId ?? null; }).catch(() => null);
}

/** 第 3 回合起：补满资金、升级调度中心、获取两份拉特兰干员合成精锐，把手牌全部放上场；生命过低时用测试面板补回（会记录）。 */
async function strengthen(cl, k, c, round, lp0, lpTopUps) {
  const P = c.pieces;
  const st0 = await cl.st();
  if (st0.lp != null && lp0 && st0.lp <= lp0 * 0.4) {
    await testCmd(cl, 'lp', [lp0]);
    lpTopUps.push(`第 ${round} 回合 ${st0.lp} → ${(await cl.st()).lp}`);
  }
  await testCmd(cl, 'funds', [200]);
  if (st0.deployCap < 8) await testCmd(cl, 'level', []);
  // 依次把场上仍为普通的拉特兰干员合成精锐（同名 3 份合成）；全部成为精锐后不再获取，避免手牌堆满、进入临时整备区后无法准备
  const onBoard = await cl.page.evaluate(() => (globalThis.__SP__.store.get().match.private.board || []).map((p) => p && p.id)).catch(() => []);
  const id = P.slice(0, 6).find((x) => onBoard.includes(x)) ?? null;
  const f = (await cl.st()).funds;
  if (id) for (let i = 0; i < 2; i++) await testCmd(cl, 'chess', [id]);
  const got = (await cl.st()).funds - f;
  await closeConsole(cl);
  const n = await deploy(cl, 8);
  const elites = await cl.page.evaluate(() => (globalThis.__SP__.store.get().match.private.board || []).filter((p) => p && (p.golden || p.isGolden || p.elite)).length).catch(() => '?');
  log(`[${k}] 第 ${round} 回合整备：${id ? `再拿 2 份 ${id}（资金变化 ${got}）` : '六名都是精锐了，不再拿'}，放上场 ${n} 名，场上精锐 ${elites} 名，可上场 ${(await cl.st()).deployCap}`);
}

async function playRounds(cl, k, c, shot) {
  const ice = c.tokens.ice;
  const mixer = c.tokens.mixer;
  const fails = [];
  const allAmmo = [];
  const want = (name, ok, detail = '') => { log(`[${k}] ${ok ? '✓' : '✗'} ${name}${detail ? '：' + detail : ''}`); if (!ok) fails.push(name); };
  await sleep(5000); // 回合开始的横幅遮挡面板
  await openConsole(cl);
  await shot('console');
  await cl.click('.testconsole button', '关闭计时');
  log(`[${k}] 资金：` + await testCmd(cl, 'funds', [200]));
  const P = c.pieces;
  let st = await cl.st();
  const f0 = st.funds;
  log(`[${k}] 给干员 ${P[0]}：` + await testCmd(cl, 'chess', [P[0]]));
  st = await cl.st();
  want('获得时 +7 资金', st.funds - f0 === 7, `${f0} → ${st.funds}`);
  // 盟约条只列出场上有成员的盟约：先放一名上场，才能看到层数
  await closeConsole(cl);
  log(`[${k}] 先拖上场 ${await deploy(cl, 1)} 名`);
  await sleep(800);
  const b0 = await bondState(cl, c.bondId);
  log(`[${k}] 盟约条（拿第二名之前）：${JSON.stringify(b0)?.slice(0, 300)}`);
  log(`[${k}] 给干员 ${P[1]}：` + await testCmd(cl, 'chess', [P[1]]));
  const b1 = await bondState(cl, c.bondId);
  log(`[${k}] 盟约条（拿第二名之后）：${JSON.stringify(b1)?.slice(0, 300)}`);
  const L = (b) => Number(b?.layers ?? b?.layer ?? 0);
  want('获得时 +3 层', L(b1) - L(b0) === 3, `${L(b0)} → ${L(b1)}`);
  const f2 = (await cl.st()).funds;
  log(`[${k}] 给干员 ${P[2]}：` + await testCmd(cl, 'chess', [P[2]]));
  want('积木写的特质：获得时 +5 资金', (await cl.st()).funds - f2 === 5, `${f2} → ${(await cl.st()).funds}`);
  await closeConsole(cl);
  const placed = await deploy(cl, 2) + 1;
  log(`[${k}] 拖上场 ${placed} 名`);
  await sleep(800);
  const b2 = await bondState(cl, c.bondId);
  want('三名上场：第一档激活', !!b2 && (b2.active || b2.tier >= 1), JSON.stringify(b2)?.slice(0, 200));
  await shot('r1-prep');

  const lp0 = (await cl.st()).lp;
  const lpTopUps = [];
  let lastRound = 0;
  for (let round = 1; round <= ROUNDS; round++) {
    if (round > 1) {
      const at = await gotoPrep(cl, k, round);
      if (at.result || at.phase === 'RESULT') break;
      await sleep(5000);
      const lb = await bondState(cl, c.bondId);
      log(`[${k}] 第 ${round} 回合休整期：盟约条 ${JSON.stringify(lb)?.slice(0, 200)}`);
      if (round === 2) {
        want('休整期结束时盟约层数增加', L(lb) >= L(b2) + 5, `${L(b2)} → ${L(lb)}`);
        // 第二档需要 6 名成员上场：升级调度中心到可上 6 人，再获取 3 名拉特兰干员拖上场（不使用测试面板的“额外盟约人数”）
        for (let i = 0; i < 8 && (await cl.st()).deployCap < 6; i++) await testCmd(cl, 'level', []);
        log(`[${k}] 升级调度中心：可上场 ${(await cl.st()).deployCap} 人`);
        if (P.length < 6) throw new Error('测试用例的拉特兰干员不到 6 名：' + P.length);
        for (const id of P.slice(3, 6)) log(`[${k}] 给干员 ${id}：` + await testCmd(cl, 'chess', [id]));
        await closeConsole(cl);
        log(`[${k}] 再拖上场 ${await deploy(cl, 3)} 名`);
        await sleep(800);
        const b6 = await bondState(cl, c.bondId);
        const onBoard = (await cl.boardPieces()).length;
        want('六名拉特兰干员上场：第二档激活', !!b6 && Number(b6.tier) >= 2 && Number(b6.count) >= 6 && onBoard >= 6, `场上 ${onBoard} 名，盟约条 ${JSON.stringify(b6)?.slice(0, 200)}`);
        await shot('r2-prep');
      }
      if (round >= 3) await strengthen(cl, k, c, round, lp0, lpTopUps);
    }
    lastRound = round;
    if (!(await cl.click('.readybtn', null, { optional: true, timeout: 8000 }))) {
      await shot(`r${round}-noready`);
      const why = await cl.page.$eval('.readybtn', (b) => b.title || b.parentElement?.innerText || '').catch(() => '');
      throw new Error(`第 ${round} 回合点不了“准备就绪”：${why} ${JSON.stringify(await cl.st())}`);
    }
    await cl.waitFor((x) => x.ready || x.phase !== 'PREP', 'ready', 10000);
    const fight = await cl.waitFor((x) => ['COMBAT', 'UNITE', 'FINAL_ASSAULT', 'HIDDEN_CORE'].includes(x.phase) || x.result, `第 ${round} 回合作战`, 60000);
    const lpBefore = (await cl.st()).lp;
    let look = null;
    for (let i = 0; i < 600; i++) {
      look = await battleLook(cl, c).catch(() => look);
      if (i === 12) await shot(`r${round}-combat`);
      const s = await cl.st();
      if (s.result || s.phase === 'PREP' || s.phase === 'SP_DRAFT' || s.phase === 'RESULT' || (look && look.finished)) break;
      await sleep(500);
    }
    const band = await myBand(cl);
    const after = await cl.st();
    log(`[${k}] 第 ${round} 回合（${fight.phase}）战斗：${JSON.stringify(look)}`);
    log(`[${k}] 第 ${round} 回合：生命 ${lpBefore} → ${after.lp}，策略 ${band || '（没有）'}`);
    if (look) {
      want(`第 ${round} 回合：冰淇淋机出场`, (look.maxTok[ice] || 0) >= 1, JSON.stringify(look.maxTok));
      // 盟约第一档 1 台 + 策略的积木新效果 1 台
      if (band) want(`第 ${round} 回合：策略的新效果（多一台冰淇淋机）`, (look.maxTok[ice] || 0) >= 2, JSON.stringify(look.maxTok));
      if (round >= 2) {
        want(`第 ${round} 回合：两架信仰和面机`, (look.maxTok[mixer] || 0) === 2, JSON.stringify(look.maxTok));
      }
      if (c.loadoutPick && look.loadout && look.loadout.spec !== 'absent' && round === 1) want('干员调配的技能带进战斗', look.loadout.spec === c.loadoutPick.skill, JSON.stringify(look.loadout));
      log(`[${k}] 第 ${round} 回合弹药（最多见到的）：${JSON.stringify(look.ammo)}，技能事件 ${look.skills.length}`);
      allAmmo.push(look.ammo);
    } else want(`第 ${round} 回合：看得到战斗`, false);
  }
  // 弹药：同一名干员的弹药量随层数增加（层数每回合都在增加）
  const ammoOps = [...new Set(allAmmo.flatMap((a) => Object.keys(a)))].filter((id) => !Object.values(c.tokens).includes(id));
  const series = ammoOps.map((id) => [id, allAmmo.map((a) => a[id] ?? null)]).filter(([, l]) => l.filter((x) => x != null).length >= 2);
  if (series.length) want('开技能的弹药量随层数提升', series.some(([, l]) => { const v = l.filter((x) => x != null); return v[v.length - 1] > v[0]; }), JSON.stringify(series));
  else log(`[${k}] （弹药：没有干员在两个回合都开了弹药技能，跳过：${JSON.stringify(allAmmo)}）`);
  await sleep(3000);
  const s = await cl.st();
  if (FULL) {
    want('一直打到这局结束（结算画面）', s.result || s.phase === 'RESULT', `第 ${s.round} 回合，阶段 ${s.phase}`);
    if (s.result) await shot('result');
    const res = await cl.page.evaluate(() => { const r = globalThis.__SP__.store.get().match.result; return r ? JSON.parse(JSON.stringify(r)) : null; }).catch(() => null);
    log(`[${k}] 结算：${JSON.stringify(res)?.slice(0, 600)}`);
    log(`[${k}] 打了 ${lastRound} 个回合；${lpTopUps.length ? '测试面板补过生命：' + lpTopUps.join('、') : '没有补过生命'}`);
  }
  want('打完没有页面报错', cl.problems.length === 0, cl.problems.slice(0, 3).join(' | '));
  log(`[${k}] 结束：第 ${s.round} 回合，阶段 ${s.phase}，生命 ${s.lp}`);
  if (fails.length) throw new Error('没通过：' + fails.join('、'));
}
