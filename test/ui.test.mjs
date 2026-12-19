// 界面测试：用 Playwright 驱动本机安装的 Chrome，模拟用户操作。没有 Chrome 时跳过。
// 每个测试都检查页面没有报错（脚本异常、控制台错误）。
// 设置 SP_GAME_DIR 时额外运行完整流程：新召唤物 + 新盟约 → 导出 → 原版检查通过。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditor } from '../src/server/app.js';
import { whiteFigure } from './png.mjs';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));
const ICON = fileURLToPath(new URL('./fixtures/icon.png', import.meta.url));
const GAME = process.env.SP_GAME_DIR;

let chromium;
let browser = null;
let skip = false;
try {
  ({ chromium } = await import('playwright'));
  browser = await chromium.launch({ channel: 'chrome', headless: true });
} catch (err) {
  skip = `没有可用的 Chrome（${String(err?.message ?? err).split('\n')[0]}）`;
}

let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-ui-test-'));
});
after(async () => {
  // 机器繁忙时 Chrome 可能关闭得很慢：最多等待 30 秒，避免整个文件超时
  let timer;
  const slow = new Promise((r) => { timer = setTimeout(() => r('slow'), 30_000); });
  if ((await Promise.race([browser?.close(), slow])) === 'slow') console.warn('Chrome 30 秒还没关掉，先继续');
  clearTimeout(timer);
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** 一个编辑器和一个浏览器页面。expectErrors：故意触发的 4xx 请求在控制台留下的记录。 */
async function open(name, { gameDir } = {}) {
  const game = gameDir ?? path.join(tmp, `game-${name}`);
  if (!gameDir) fs.cpSync(FIXTURE, game, { recursive: true });
  const editor = await createEditor({ dataDir: path.join(tmp, `data-${name}`), gameDir: game, port: 0, gamePort: 0 });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  page.on('dialog', (d) => d.accept());
  await page.goto(editor.url);
  const api = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return res.json();
  };
  const guests = [];
  return {
    editor,
    page,
    game,
    api,
    errors,
    /** 朋友的浏览器：独立的 cookie 和缓存，测试失败时同样关闭 */
    guestPage: async () => {
      const c = await browser.newContext();
      guests.push(c);
      return c.newPage();
    },
    // 浏览器可能已关闭（测试超时后 after 先运行）：关闭页面出错时也要关闭编辑器，否则进程无法退出
    close: async () => {
      await Promise.allSettled([...guests, context].map((c) => c.close()));
      await editor.close();
    },
  };
}

async function newProject(page, name) {
  await page.getByPlaceholder('我的插件').fill(name);
  await page.getByRole('button', { name: '新建工程' }).click();
  // 新工程先弹出新建向导：这些测试不使用向导，直接跳过
  const wizard = page.getByRole('dialog', { name: '新建向导' });
  await wizard.getByRole('button', { name: '跳过，直接开始编辑' }).click();
  await wizard.waitFor({ state: 'hidden' });
  await page.getByText('编辑器版本').waitFor();
}

test('新建向导：描述想做什么 → 确认计划 → 建好草稿 → 待办逐项去做', { skip }, async () => {
  const t = await open('wizard');
  const { page } = t;
  try {
    await page.getByPlaceholder('我的插件').fill('向导');
    await page.getByRole('button', { name: '新建工程' }).click();
    const wizard = page.getByRole('dialog', { name: '新建向导' });
    await wizard.getByRole('heading', { name: '想做些什么？' }).waitFor();
    await wizard.getByRole('button', { name: /^新建盟约/ }).click();
    // 缺少名字时不能开始，并说明缺什么
    const start = wizard.getByRole('button', { name: '开始', exact: true });
    await wizard.getByText('请填写盟约的名字。').waitFor();
    assert.equal(await start.isDisabled(), true);
    // 与官方盟约同名：可以改为修改官方盟约，也可以重新选择
    await wizard.getByLabel('名字', { exact: true }).fill('测试');
    await wizard.getByRole('button', { name: '改为修改官方盟约' }).click();
    assert.match(await wizard.getByLabel('官方盟约').locator('option:checked').innerText(), /测试盟约/);
    await wizard.getByRole('button', { name: '重新选择' }).click();
    await wizard.getByRole('button', { name: /^新建盟约/ }).click();

    await wizard.getByLabel('名字', { exact: true }).fill('拉特兰');
    await wizard.getByLabel('按势力添加').selectOption('laterano');
    await wizard.getByRole('button', { name: '全部加入' }).click();
    await wizard.locator('.chip', { hasText: '丙' }).waitFor();
    await wizard.getByRole('button', { name: '＋ 加一个召唤物' }).click();
    await wizard.getByLabel('召唤物 1 的名字').fill('冰淇淋机');
    await wizard.getByLabel(/^给成员编辑特质/).check();
    // 步骤随清单更新
    assert.deepEqual(await wizard.locator('.plan-steps li').allInnerTexts(), ['检查“拉特兰”的成员', '设置召唤物“冰淇淋机”的外观、属性和技能', '编辑“拉特兰”各档的效果', '给“拉特兰”设置图标', '给“拉特兰”的成员编辑特质', '导出和试玩']);
    await start.click();
    await wizard.waitFor({ state: 'hidden' });

    // 直接进入第一步，步骤条逐项往下；顶栏显示未完成的数量
    const steps = page.getByRole('navigation', { name: '当前步骤' });
    await steps.getByText('第 1 / 6 步：检查“拉特兰”的成员').waitFor();
    await page.getByRole('button', { name: /待办\s*6/ }).waitFor();
    // 召唤物在盟约页上编辑，关闭后仍在盟约页
    await steps.getByRole('button', { name: '下一步' }).click();
    const dialog = page.getByRole('dialog', { name: '编辑召唤物' });
    await dialog.getByRole('heading', { name: '冰淇淋机' }).waitFor();
    await dialog.getByRole('button', { name: '完成，返回效果' }).click();
    await dialog.waitFor({ state: 'detached' });
    await steps.getByRole('button', { name: '下一步' }).click();
    await steps.getByText('第 3 / 6 步：编辑“拉特兰”各档的效果').waitFor();
    // 召唤物已在画布上；再按说明文字读入一条
    const effects = page.locator('section[data-section="effects"]');
    assert.match(await effects.locator('.bk-stack').getByLabel('召唤物').locator('option:checked').innerText(), /冰淇淋机/);
    await effects.getByRole('button', { name: /^从说明文字读/ }).click();
    await effects.getByLabel('说明文字').fill('3人：所有成员攻击力+20%\n6人：战斗开始时在场上放一台冰淇淋机');
    await effects.getByRole('button', { name: '读成积木' }).click();
    // 召唤物按名字认出，两行都读成积木
    await effects.getByText('读出 2 条效果').waitFor();
    await effects.locator('.bk-found-list li', { hasText: '冰淇淋机' }).waitFor();
    await effects.getByRole('button', { name: '把勾上的 2 条放上画布' }).click();
    await steps.getByText('✓ 第 3 / 6 步').waitFor();
    await steps.getByRole('button', { name: '全部步骤' }).click();
    // 已有效果：“编辑各档的效果”自动打勾
    await page.getByRole('button', { name: /待办\s*5/ }).waitFor();
    // 手动勾选一项
    await page.locator('.plan-todos > li', { hasText: '给“拉特兰”设置图标' }).locator('input[type=checkbox]').check();
    await page.getByRole('button', { name: /待办\s*4/ }).waitFor();
    // 再加一件事：接在后面，“导出和试玩”仍只有一项
    await page.getByRole('button', { name: '再加一件事…' }).click();
    await wizard.getByRole('button', { name: /^只改官方数值/ }).click();
    await wizard.getByRole('radio', { name: '敌人' }).check();
    await start.click();
    await steps.getByText('第 6 / 7 步：修改官方数值').waitFor();
    await page.locator('.kinds button.active', { hasText: '敌人' }).waitFor();
    await page.getByText('在左侧的“敌人”列表中选择一项。').waitFor();
    const list = await t.api('GET', 'list?kind=bond');
    assert.ok(list.rows.some((x) => x.name === '拉特兰'));
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('新建向导：确认计划时把成员换到商店或自选，开始后整个工程同步换边', { skip }, async () => {
  const t = await open('wizard-switch', { gameDir: rosterGame('game-wizard-switch') });
  const { page } = t;
  try {
    await page.getByPlaceholder('我的插件').fill('向导换边');
    await page.getByRole('button', { name: '新建工程' }).click();
    const wizard = page.getByRole('dialog', { name: '新建向导' });
    await wizard.getByRole('button', { name: /^新建盟约/ }).click();
    await wizard.getByLabel('名字', { exact: true }).fill('拉特兰');
    await wizard.getByLabel('按势力添加').selectOption('laterano');
    await wizard.getByRole('button', { name: '全部加入' }).click();
    const shopRow = wizard.locator('.field .field', { hasText: '商店干员（' });
    const diyRow = wizard.locator('.field .field', { hasText: '自选干员（' });
    await diyRow.locator('.chip', { hasText: '丙' }).waitFor();
    // “甲”没有自选资料：按钮不可用
    assert.equal(await shopRow.getByRole('button', { name: '把甲换成自选干员' }).isDisabled(), true);
    await diyRow.getByRole('button', { name: '把丙换成商店干员' }).click();
    await shopRow.locator('.chip', { hasText: '丙' }).waitFor();
    assert.equal(await diyRow.locator('.chip', { hasText: '丙' }).count(), 0);
    // 换回原来的一边：不再记录
    await shopRow.getByRole('button', { name: '把丙换成自选干员' }).click();
    await diyRow.locator('.chip', { hasText: '丙' }).waitFor();
    await diyRow.getByRole('button', { name: '把丙换成商店干员' }).click();
    // 开始前工程不变
    assert.deepEqual((await t.api('GET', 'roster')).changes, []);
    await wizard.getByRole('button', { name: /^开始/ }).click();
    await wizard.waitFor({ state: 'hidden' });
    const roster = await t.api('GET', 'roster');
    assert.deepEqual(roster.changes.map((c) => [c.side, c.charId, c.on]), [['shop', 'char_c', true]]);
    const list = await t.api('GET', 'list?kind=bond');
    const made = await t.api('GET', `newbond?key=${list.rows.find((r) => r.id.startsWith('new:')).id.slice(4)}`);
    assert.ok(made.bond.members.includes('char_c') && !made.bond.diyMembers.includes('char_c'));
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('积木搜索：按文字和近义词查找，跨类别显示，点击即可添加；清空后恢复按类别浏览', { skip }, async () => {
  const t = await open('block-search');
  const { page } = t;
  try {
    await newProject(page, '积木搜索');
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    await page.getByRole('button', { name: '删除这个新盟约' }).waitFor();
    const blocks = page.locator('section[data-section="effects"] .bk-editor');
    const search = blocks.getByLabel('搜索积木');
    const results = blocks.getByRole('region', { name: '搜索结果' });
    // 近义词：“钱”找到资金类积木，“开局”找到“战斗开始时”
    await search.fill('钱');
    await results.locator('.blk', { hasText: '资金' }).first().waitFor();
    assert.equal(await blocks.locator('.bk-tabs').count(), 0);
    await search.fill('开局');
    await results.locator('.bk-group-title', { hasText: '当…时' }).waitFor();
    await results.locator('.blk', { hasText: '战斗开始时' }).click();
    await blocks.locator('.bk-stack').first().waitFor();
    // 多个词同时满足；找不到时说明
    await search.fill('开启 技能');
    await results.locator('.blk', { hasText: '开启技能时' }).first().waitFor();
    await search.fill('没有这种积木');
    await results.getByText('没有找到符合“没有这种积木”的积木').waitFor();
    await search.press('Escape');
    await blocks.locator('.bk-tabs').waitFor();
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('积木盒按分类分组：点分类只看这一类，再点一次回到全部；换一栏回到全部', { skip }, async () => {
  const t = await open('palette-cats');
  const { page } = t;
  try {
    await newProject(page, '积木分类');
    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    const palette = page.locator('section[data-section="effects"] .bk-palette');
    const cats = palette.getByRole('group', { name: '分类' });
    await palette.locator('.bk-tabs button', { hasText: '做什么' }).click();
    await palette.getByRole('group', { name: '资金' }).locator('.blk', { hasText: '获得2资金' }).waitFor();
    await palette.getByRole('group', { name: '属性' }).waitFor();
    // 只看“资金”：别的分类收起，“如果…就…”也收起
    await cats.getByRole('button', { name: '资金', exact: true }).click();
    await palette.getByRole('group', { name: '属性' }).waitFor({ state: 'detached' });
    assert.equal(await palette.locator('.blk-ifp').count(), 0);
    assert.equal(await cats.getByRole('button', { name: '资金', exact: true }).getAttribute('aria-pressed'), 'true');
    await cats.getByRole('button', { name: '资金', exact: true }).click();
    await palette.getByRole('group', { name: '属性' }).waitFor();
    // 换一栏：分类回到全部
    await cats.getByRole('button', { name: '回复和支援' }).click();
    await palette.locator('.bk-tabs button', { hasText: '当…时' }).click();
    assert.equal(await cats.getByRole('button', { name: '全部' }).getAttribute('aria-pressed'), 'true');
    await palette.getByRole('group', { name: '战斗流程' }).locator('.blk', { hasText: '战斗开始时' }).waitFor();
    // 搜索也能按分类名找到
    await palette.getByLabel('搜索积木').fill('受伤和击倒');
    await palette.getByRole('region', { name: '搜索结果' }).locator('.blk', { hasText: '受到伤害时' }).waitFor();
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('积木盒顶部的颜色标签：点“战斗里”或“备战阶段”只看这个阶段的积木，通用的积木总是显示，再点一次回到全部；搜索也按阶段筛选', { skip }, async () => {
  const t = await open('palette-sides');
  const { page } = t;
  try {
    await newProject(page, '积木阶段');
    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    const palette = page.locator('section[data-section="effects"] .bk-palette');
    const sides = palette.getByRole('group', { name: '阶段' });
    const cats = palette.getByRole('group', { name: '分类' });
    const battle = sides.getByRole('button', { name: '战斗里' });
    await palette.locator('.bk-tabs button', { hasText: '做什么' }).click();
    // 先选“资金”，再只看战斗里：“资金”收起，分类回到全部
    await cats.getByRole('button', { name: '资金', exact: true }).click();
    await battle.click();
    assert.equal(await battle.getAttribute('aria-pressed'), 'true');
    assert.equal(await cats.getByRole('button', { name: '全部' }).getAttribute('aria-pressed'), 'true');
    await palette.getByRole('group', { name: '属性' }).waitFor();
    assert.equal(await cats.getByRole('button', { name: '资金', exact: true }).count(), 0);
    assert.equal(await palette.locator('.bk-palette-list .blk-act.prep').count(), 0);
    // 两个阶段通用的积木仍然显示
    await palette.getByRole('group', { name: '盟约层数' }).waitFor();
    // 再点一次：回到全部
    await battle.click();
    await palette.getByRole('group', { name: '资金' }).waitFor();
    // 只看备战阶段时，搜索不列出战斗里的积木
    await sides.getByRole('button', { name: '备战阶段' }).click();
    await palette.getByLabel('搜索积木').fill('开局');
    await palette.getByText('没有找到符合“开局”的积木（只看备战阶段）').waitFor();
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('改数值：输入、校验、改动清单、恢复官方值', { skip }, async () => {
  const t = await open('numbers');
  const { page } = t;
  try {
    await newProject(page, '数值测试');
    await page.getByRole('button', { name: '敌人', exact: true }).click();
    await page.locator('.sidebar button.row').first().click();
    const row = page.locator(`[data-field='["stats","maxHp"]']`);
    const input = row.locator('input').first();
    await input.fill('abc');
    await input.press('Enter');
    await row.getByText('请输入数字').waitFor();
    await input.fill('1500');
    await input.press('Enter');
    await page.locator(`[data-field='["stats","maxHp"]'].changed`).waitFor();
    await page.getByRole('button', { name: /改动清单\s*1/ }).waitFor();
    await page.getByRole('button', { name: /改动清单/ }).click();
    await page.locator('ul.changes li').first().waitFor();
    assert.equal(await page.locator('ul.changes li').count(), 1);
    // 在记录上恢复官方值
    await row.getByRole('button', { name: '恢复' }).click();
    await page.getByRole('button', { name: /改动清单\s*0/ }).waitFor();
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

/** 测试数据：“丙”只在演示上半的商店中出售，演示下半（默认）只能自选。rarity：“戊”的稀有度（加进商店时决定阶级，测试数据的商店只有 1 阶） */
function rosterGame(name, { rarity = 4 } = {}) {
  const game = path.join(tmp, name);
  fs.cpSync(FIXTURE, game, { recursive: true });
  // 每个棋子带上练度（新棋子的练度参照该版本同阶的干员）
  const status = (golden) => (golden ? { phase: 1, level: 50, skillLevel: 7, equipLevel: 0 } : { phase: 1, level: 1, skillLevel: 4, equipLevel: 0 });
  for (const rel of ['data/chess.json', 'data/versions/demo-b/chess.json']) {
    const file = path.join(game, rel);
    const chess = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const rec of Object.values(chess)) rec.status = status(rec.isGolden);
    if (rel === 'data/chess.json') {
      chess.chess_c_1 = { chessId: 'chess_c_1', name: '丙', isGolden: false, bonds: ['testShip'], charId: 'char_c', nationId: 'laterano', tier: 1, isDiy: false, upgradeChessId: 'chess_c_2', status: status(false) };
      chess.chess_c_2 = { ...chess.chess_c_1, chessId: 'chess_c_2', isGolden: true, upgradeChessId: null, status: status(true) };
    }
    fs.writeFileSync(file, JSON.stringify(chess, null, 1));
  }
  // 全干员：“戊”只在演示上半可以自选（有自选资料），演示下半没有
  const bfile = path.join(game, 'data/backups.json');
  const b = JSON.parse(fs.readFileSync(bfile, 'utf8'));
  b.diy.operators.char_e = { name: '戊', rarity, profession: 'SNIPER', subProfessionId: 'fastshot', powers: ['rhodes'], obtainable: true, bonds: [] };
  b.units.char_e = { charId: 'char_e', name: '戊', rarity, profession: 'SNIPER', subProfessionId: 'fastshot', position: 'RANGED', nationId: 'rhodes', assets: {}, moduleNames: {}, standsIn: [],
    forms: { '1/1/4/0': { status: status(false), stats: { atk: 100 }, rangeGrid: [], skills: [{ skillId: 'skill_e', index: 0 }], talents: [], modules: [], tokens: [] } } };
  fs.writeFileSync(bfile, JSON.stringify(b, null, 1));
  return game;
}

test('商店和自选：撤下商店干员、加入别的期的干员、打开自选、恢复官方', { skip }, async () => {
  const t = await open('roster', { gameDir: rosterGame('game-roster') });
  const { page } = t;
  try {
    await newProject(page, '商店测试');
    await page.getByRole('button', { name: '干员', exact: true }).click();
    await page.getByRole('button', { name: '商店和自选…' }).click();
    const shop = page.locator('section[data-section="shop"]');
    await shop.locator('.roster-row', { hasText: '乙' }).waitFor();

    // 撤下“乙”
    await shop.locator('label.roster-row', { hasText: '乙' }).locator('input[type=checkbox]').click();
    await shop.locator('label.roster-row', { hasText: '乙' }).getByText('已撤下').waitFor();
    // 把演示上半的“丙”加入商店
    await shop.locator('summary', { hasText: '加入其他期的干员（2）' }).click();
    await shop.locator('.roster-row', { hasText: '丙' }).getByRole('button', { name: '加进商店' }).click();
    await shop.locator('label.roster-row', { hasText: '丙' }).getByText('照搬演示上半').waitFor();
    // 一名干员不能同时在商店和自选中：“丙”勾选自选（有完整资料）后离开商店，“丁”没有资料，不能勾选
    const diy = page.locator('section[data-section="diy"]');
    const diyC = diy.locator('.roster-row', { hasText: '丙' });
    await diyC.getByText('在商店里').waitFor();
    await diyC.locator('input[type=checkbox]').click();
    await shop.locator('label.roster-row', { hasText: '丙' }).waitFor({ state: 'detached' });
    assert.equal(await diyC.locator('input[type=checkbox]').isChecked(), true);
    assert.deepEqual((await t.api('GET', 'roster')).changes.map((c) => [c.side, c.charId, c.on]), [['shop', 'char_b', false], ['diy', 'char_c', true]]);
    // 移回商店，自选取消
    await diyC.getByRole('button', { name: '移到商店' }).click();
    await shop.locator('label.roster-row', { hasText: '丙' }).getByText('照搬演示上半').waitFor();
    await diyC.getByText('在商店里').waitFor();
    assert.equal(await diyC.locator('input[type=checkbox]').isChecked(), false);
    assert.equal(await diy.locator('.roster-row', { hasText: '丁' }).locator('input[type=checkbox]').isDisabled(), true);
    // 也可以直接拖动：商店中的“丙”拖到自选，再从自选拖回商店
    await shop.locator('label.roster-row', { hasText: '丙' }).dragTo(diy);
    await page.getByText('“丙”换成了自选干员').waitFor();
    await shop.locator('label.roster-row', { hasText: '丙' }).waitFor({ state: 'detached' });
    assert.equal(await diyC.locator('input[type=checkbox]').isChecked(), true);
    await diyC.dragTo(shop);
    await page.getByText('“丙”换成了商店干员').waitFor();
    await shop.locator('label.roster-row', { hasText: '丙' }).getByText('照搬演示上半').waitFor();
    assert.equal(await diyC.locator('input[type=checkbox]').isChecked(), false);
    // 全干员：把只在演示上半可以自选的“戊”放入该版本的自选（参照该版本补全自选资料），再取消
    await shop.locator('.roster-row', { hasText: '戊' }).getByRole('button', { name: '放进自选' }).click();
    const diyE = diy.locator('.roster-row', { hasText: '戊' });
    await diyE.getByText('照搬演示上半').waitFor();
    assert.equal(await diyE.locator('input[type=checkbox]').isChecked(), true);
    await diyE.locator('input[type=checkbox]').click();
    await diyE.waitFor({ state: 'detached' });
    await shop.locator('.roster-row', { hasText: '戊' }).getByRole('button', { name: '放进自选' }).waitFor();

    const saved = await t.api('GET', 'roster');
    assert.deepEqual(saved.changes.map((c) => [c.side, c.charId, c.on]), [['shop', 'char_b', false], ['shop', 'char_c', true]]);
    assert.deepEqual(Object.keys(saved.added), ['char_c']);
    // 侧栏的干员列表中“丙”只出现一次（曾经加入商店后会与自选的条目重复）
    await page.locator('nav.sidebar input.search').fill('丙');
    // 搜索有 120ms 的防抖：等待列表中只剩名字含“丙”的干员
    await page.waitForFunction(() => {
      const names = [...document.querySelectorAll('nav.sidebar .list li .name')].map((x) => x.textContent);
      return names.length > 0 && names.every((n) => n.includes('丙'));
    });
    assert.deepEqual(await page.locator('nav.sidebar .list li .sub').allTextContents(), ['商店 · 1阶 · 测试盟约']);
    await page.locator('nav.sidebar input.search').fill('');
    await page.getByRole('button', { name: /改动清单\s*\d/ }).waitFor();
    await page.getByRole('button', { name: /改动清单/ }).click();
    await page.locator('ul.changes li', { hasText: '商店和自选' }).waitFor();
    await page.locator('aside.panel header button').click();

    assert.deepEqual(saved.problems, []);
    assert.equal(saved.shop.find((o) => o.charId === 'char_c')?.inShop, true);

    await page.getByRole('button', { name: '全部恢复成官方' }).click();
    await page.getByRole('button', { name: /改动清单\s*0/ }).waitFor();
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('新盟约的成员在商店和自选两行之间拖动：这名干员在整个工程里换边，不能换的说明原因', { skip }, async () => {
  const t = await open('member-drag', { gameDir: rosterGame('game-drag') });
  const { page } = t;
  try {
    await newProject(page, '拖动成员');
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    const members = page.locator('section[data-section="members"]');
    await members.waitFor();
    const search = members.getByLabel('搜索要加入的干员');
    const shopRow = members.locator('[data-zone="shop"]');
    const diyRow = members.locator('[data-zone="diy"]');
    for (const [n, row] of [['甲', shopRow], ['丙', diyRow]]) {
      await search.fill(n);
      await members.locator('.pick-list label', { hasText: n }).first().locator('input').click();
      await row.locator('.chip', { hasText: n }).waitFor();
    }
    await search.fill('');
    await shopRow.locator('.chip', { hasText: '甲' }).waitFor();
    await diyRow.locator('.chip', { hasText: '丙' }).waitFor();

    // “甲”没有自选资料：按钮不可用，拖过去时显示原因
    assert.equal(await shopRow.locator('.chip', { hasText: '甲' }).getByRole('button', { name: /换成自选干员/ }).isDisabled(), true);

    // 把“丙”从自选拖到商店一行
    await diyRow.locator('.chip', { hasText: '丙' }).dragTo(shopRow);
    await shopRow.locator('.chip', { hasText: '丙' }).waitFor();
    await members.getByText('“丙”换成了商店干员').waitFor();
    assert.equal(await diyRow.locator('.chip', { hasText: '丙' }).count(), 0);
    let roster = await t.api('GET', 'roster');
    assert.deepEqual(roster.changes.map((c) => [c.side, c.charId, c.on]), [['shop', 'char_c', true]]);
    assert.deepEqual(roster.problems, []);

    // 用按钮换回自选
    await shopRow.locator('.chip', { hasText: '丙' }).getByRole('button', { name: /换成自选干员/ }).click();
    await diyRow.locator('.chip', { hasText: '丙' }).waitFor();
    await members.getByText('“丙”换成了自选干员').waitFor();
    roster = await t.api('GET', 'roster');
    assert.equal(roster.changes.some((c) => c.side === 'shop' && c.on), false);
    assert.equal(roster.diy.find((o) => o.charId === 'char_c')?.inPool, true);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('官方盟约和新盟约用同一个成员列表：搜到其他一期的干员直接加入，同时放进这一期的商店', { skip }, async () => {
  const t = await open('member-others', { gameDir: rosterGame('game-others', { rarity: 1 }) });
  const { page } = t;
  try {
    await newProject(page, '其他一期成员');
    const addOther = async (section) => {
      const members = page.locator(`section[data-section="${section}"]`);
      await members.getByLabel('搜索要加入的干员').fill('戊');
      await members.locator('.pick-list label', { hasText: '戊' }).locator('input').click();
      await members.locator('[data-zone="shop"] .chip', { hasText: '戊' }).waitFor();
      return members;
    };
    await page.locator('.sidebar button.row', { hasText: '测试盟约' }).click();
    const members = await addOther('join');
    await members.getByText('“戊”已加入，同时放进了这一期的商店。').waitFor();
    // 官方盟约的成员同样可以按势力添加、移出后放回
    await members.getByLabel('按势力添加').waitFor();
    await members.getByRole('button', { name: '把甲移出盟约' }).click();
    await members.getByRole('button', { name: '把甲放回盟约' }).click();
    await members.locator('[data-zone="shop"] .chip', { hasText: '甲' }).waitFor();
    const { join } = await t.api('GET', 'join?bond=testShip');
    assert.deepEqual([join.members, join.leave ?? []], [['char_e'], []]);
    const roster = await t.api('GET', 'roster');
    assert.deepEqual(roster.changes.map((c) => [c.side, c.charId, c.on]), [['shop', 'char_e', true]]);
    // 此时“戊”已属于这一期，新盟约中直接勾选
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    await page.locator('section[data-section="members"]').waitFor();
    await addOther('members');
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('干员特质和策略的积木也能使用工程里的召唤物：可以选择、跳到召唤物再返回，召唤物页列出使用它的内容', { skip }, async () => {
  const t = await open('summon-everywhere');
  const { page } = t;
  try {
    await newProject(page, '召唤物通用');
    const { view } = await t.api('POST', 'newsummon', {});
    const key = view.summon.key;
    await t.api('POST', 'newsummon/update', { key, patch: { name: '通用炮台' } });
    const rule = [{ id: 'r', when: { t: 'battleStart' }, do: [{ t: 'summon', token: key, count: 1 }] }];
    const op = await t.api('POST', 'operator/update', { charId: 'char_b', patch: { rules: rule } });
    assert.match(op.view.preview[0].lines.map((l) => l.desc).join(), /通用炮台/);
    const band = await t.api('POST', 'band-addon/update', { band: 'band_demo', patch: { rules: rule } });
    assert.match(band.view.preview, /通用炮台/);
    // 召唤物已删除时两处都有说明，且仍在使用时不能删除
    const gone = [{ ...rule[0], do: [{ t: 'summon', token: 'nope', count: 1 }] }];
    const bad = await t.api('POST', 'band-addon/update', { band: 'band_demo', patch: { rules: gone } });
    assert.match(bad.view.problems.map((p) => p.message).join(), /已经被删掉了/);
    await t.api('POST', 'band-addon/update', { band: 'band_demo', patch: { rules: rule } });
    await page.reload();

    await page.getByRole('button', { name: '策略', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '测试策略' }).click();
    const sec = page.locator('section[data-section="band-rules"]');
    const pick = sec.getByLabel('召唤物').first();
    await pick.waitFor();
    assert.match(await pick.locator('option:checked').innerText(), /通用炮台/);

    // 在当前页面编辑：说明影响哪些内容；复制一份后只有这一块积木换成副本
    const dialog = page.getByRole('dialog', { name: '编辑召唤物' });
    await sec.getByRole('button', { name: '编辑', exact: true }).click();
    await dialog.getByText('有 2 处使用这个召唤物：乙（特质）、测试策略（策略）').waitFor();
    assert.equal(await dialog.getByRole('button', { name: '删除这个新召唤物' }).count(), 0);
    await dialog.getByRole('button', { name: '复制一份单独修改' }).click();
    await dialog.getByRole('heading', { name: '通用炮台 副本' }).waitFor();
    assert.equal(await dialog.getByText(/处使用这个召唤物/).count(), 0, '副本只有一处使用');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await sec.locator('pre.desc-preview', { hasText: '通用炮台 副本' }).waitFor();
    assert.match(await pick.locator('option:checked').innerText(), /通用炮台 副本/);
    const uses = async (k) => (await t.api('GET', `newsummon?key=${k}`)).usedBy.map((x) => x.name);
    assert.deepEqual([await uses(key), await uses('s2')], [['乙'], ['测试策略']], '特质仍使用原来的召唤物');
    await t.api('POST', 'band-addon/update', { band: 'band_demo', patch: { rules: rule } });

    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    // 列表写明用途；没有使用的可以直接放入盟约
    await page.locator('.sidebar button.row', { hasText: '通用炮台 副本' }).getByText('尚未使用').waitFor();
    await page.locator('.sidebar button.row', { hasText: '通用炮台 副本' }).click();
    await page.getByLabel('放入哪个盟约').selectOption({ label: '测试盟约' });
    await page.getByRole('button', { name: '放入盟约', exact: true }).click();
    const addon = page.locator('section[data-section="addon"]');
    await addon.locator('pre.desc-preview', { hasText: '战斗开始时，场上出现“通用炮台 副本”' }).waitFor();

    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '通用炮台' }).getByText('用于乙、测试策略').click();
    const usage = page.locator('section[data-section="usage"]');
    await usage.getByRole('button', { name: '测试策略（策略）' }).waitFor();
    await usage.getByRole('button', { name: '乙（特质）' }).click();
    await page.getByRole('heading', { name: '乙' }).waitFor();
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('官方特质的数值在干员页修改；改动清单跳转到这条特质；换类别时清空搜索', { skip }, async () => {
  const t = await open('trait-numbers');
  const { page } = t;
  try {
    await newProject(page, '特质数值');
    assert.equal(await page.locator('.sidebar .kinds button', { hasText: '特质' }).count(), 0);
    await page.getByRole('button', { name: '干员', exact: true }).click();
    const search = page.locator('.sidebar input.search');
    // 按特质说明的文字也能找到干员
    await search.fill('休整期结束时');
    await page.waitForFunction(() => document.querySelectorAll('.sidebar button.row').length === 1);
    await page.locator('.sidebar button.row', { hasText: '乙' }).click();
    await page.getByText('修改官方数值').click();
    const field = page.locator('[data-section="garrison:garrison_demo_fin_a"] input').first();
    await field.fill('6');
    await field.press('Enter');
    // 说明中仍是旧数字：与其他记录一样可以同步
    await page.getByRole('button', { name: '同步描述' }).click();
    await page.getByRole('button', { name: '替换', exact: true }).click();
    await page.getByText(/使已激活的【测试盟约】层数\+6/).first().waitFor();

    await page.getByRole('button', { name: '策略', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '测试策略' }).click();
    assert.equal(await search.inputValue(), '');
    await page.getByRole('button', { name: /改动清单/ }).click();
    await page.locator('aside.panel button.link').first().click();
    await page.getByRole('heading', { name: '乙' }).waitFor();
    await page.locator('[data-section="garrison:garrison_demo_fin_a"] input').first().waitFor({ state: 'visible' });
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('导出的检查结果过时了：改完再打开导出，自动重新检查', { skip }, async () => {
  const t = await open('export-stale');
  const { page } = t;
  let exports = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/export')) exports += 1;
  });
  try {
    await newProject(page, '重新检查');
    await page.getByRole('button', { name: '导出和试玩' }).click();
    await page.locator('aside.panel .ok-box, aside.panel .error-box, aside.panel .error').first().waitFor();
    assert.equal(exports, 1);
    await page.locator('aside.panel header button').click();
    // 未修改时再次打开不会重新检查
    await page.getByRole('button', { name: '导出和试玩' }).click();
    await page.locator('aside.panel header button').waitFor();
    assert.equal(exports, 1);
    await page.locator('aside.panel header button').click();
    // 修改一个数值后再次打开会重新检查
    await page.getByRole('button', { name: '敌人', exact: true }).click();
    await page.locator('.sidebar button.row').first().click();
    const input = page.locator(`[data-field='["stats","maxHp"]'] input`).first();
    await input.fill('1500');
    await input.press('Enter');
    await page.getByRole('button', { name: /改动清单\s*1/ }).waitFor();
    const rerun = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/export'));
    await page.getByRole('button', { name: '导出和试玩' }).click();
    await rerun;
    await page.waitForFunction(() => !document.body.textContent.includes('正在重新导出并检查'));
    await page.locator('aside.panel .ok-box, aside.panel .error-box, aside.panel .error').first().waitFor();
    assert.equal(exports, 2);
    assert.equal(await page.getByText('检查后工程又有修改').count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('工程设置：作者、许可证、反馈地址；错误的地址提示；导出提醒没填作者能跳过去', { skip }, async () => {
  const t = await open('settings');
  const { page } = t;
  try {
    await newProject(page, '设置测试');
    await page.getByRole('button', { name: '工程设置' }).click();
    // 没有“保存”键：修改后（离开输入框时）自动保存，出错时在原位说明
    assert.equal(await page.locator('.settings').getByRole('button', { name: '保存' }).count(), 0);
    await page.getByPlaceholder('网名或 GitHub 账号').fill('小明，xiaohong');
    await page.getByPlaceholder('网名或 GitHub 账号').blur();
    await page.locator('.settings .save-note', { hasText: '已自动保存' }).first().waitFor();
    await page.getByPlaceholder('https://…（可选）').fill('ftp://x');
    await page.getByPlaceholder('https://…（可选）').blur();
    await page.locator('.settings .error').getByText(/http/).first().waitFor();
    await page.getByPlaceholder('https://…（可选）').fill('https://example.com/me');
    await page.getByPlaceholder('https://…（可选）').blur();
    await page.locator('.settings .save-note', { hasText: '已自动保存' }).first().waitFor();
    const state = await t.api('GET', 'state');
    assert.deepEqual(state.project.authors, ['小明', 'xiaohong']);
    assert.equal(state.project.license, 'CC-BY-4.0');
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('换游戏版本：工程设置里看预览、换到另一期再换回来、拷贝一份；工程列表里也能换', { skip }, async () => {
  const t = await open('version');
  const { page } = t;
  try {
    await newProject(page, '版本测试');
    await t.api('POST', 'change', { file: 'enemies', id: 'enemy_dummy', path: ['stats', 'maxHp'], value: 1500 });
    await page.getByRole('button', { name: '工程设置' }).click();
    const box = page.locator('.version-switch');
    await box.getByLabel('换到哪个游戏版本').selectOption('demo');
    await box.getByText('1 处改动在演示上半都用得上').waitFor();
    await box.getByRole('button', { name: '把这个工程换到演示上半' }).click();
    await page.locator('.topbar').getByText(/演示上半 · 插件/).waitFor();
    assert.equal((await t.api('GET', 'state')).project.gameVersion, 'demo');
    await page.getByRole('button', { name: /改动清单\s*1/ }).waitFor();
    // 拷贝一份用于演示下半并自行命名：打开的是拷贝
    await page.getByRole('button', { name: '工程设置' }).click();
    await box.getByLabel('换到哪个游戏版本').selectOption('demo@B');
    await box.getByLabel('拷贝的名字').fill('拷贝的工程');
    await box.getByRole('button', { name: '拷贝一份，拷贝用演示下半' }).click();
    await page.locator('.topbar').getByText('拷贝的工程').waitFor();
    await page.locator('.topbar').getByText(/演示下半 · 插件/).waitFor();
    // 工程列表：两个工程，每个旁边都可以切换版本
    await page.getByRole('button', { name: '切换工程' }).click();
    await page.locator('.project-list li').nth(1).waitFor();
    assert.equal(await page.locator('.project-list li').count(), 2);
    await page.locator('.project-item', { hasText: '版本测试' }).getByRole('button', { name: '换版本 / 拷贝…' }).click();
    await page.locator('.project-item .version-switch').getByText('1 处改动在演示下半都用得上').waitFor();
    await page.locator('.project-item .version-switch').getByRole('button', { name: '把这个工程换到演示下半' }).click();
    await page.locator('.topbar').getByText(/演示下半 · 插件/).waitFor();
    await page.locator('.topbar').getByText('版本测试').waitFor();
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('新召唤物（上传图片）和新盟约（档位、成员、召唤物效果），说明文字自动生成', { skip }, async () => {
  const t = await open('bond');
  const { page } = t;
  try {
    await newProject(page, '盟约测试');
    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建召唤物' }).click();
    await page.locator('h3', { hasText: '出场方式' }).waitFor();
    const name = page.locator('section[data-section="basic"] label.field', { hasText: '名字' }).locator('input');
    await name.fill('冰淇淋机');
    await name.press('Tab');
    await page.locator('input[type=file]').setInputFiles(ICON);
    await page.getByRole('button', { name: '用这张' }).click();
    await page.getByText('上传的图片').first().waitFor();

    // 攻击范围：按钮、点击格子、按住刷选、向右延伸到地图尽头、恢复默认
    const range = page.locator('section[data-section="range"]');
    const summonKey = 's1';
    const savedRange = async () => (await t.api('GET', `newsummon?key=${summonKey}`)).summon.range;
    const settledSummon = () => page.getByText('正在保存…').waitFor({ state: 'hidden' });
    await range.getByText('当前使用攻击方式的默认范围').waitFor();
    // 图例和格子说明：位置、能否攻击到、点击的结果
    assert.match((await range.getByRole('list', { name: '图例' }).textContent()), /能攻击到.*攻击不到.*召唤物的位置.*延伸到地图尽头/);
    await range.getByRole('gridcell', { name: '上方第 3 行，前方第 9 格' }).hover();
    await range.getByText('前方第 9 格，上方第 3 行：攻击不到这一格的敌人。点击添加。').waitFor();
    await range.getByRole('gridcell', { name: '同一行，前方第 1 格' }).focus();
    await range.getByText('前方第 1 格，同一行：能攻击到这一格的敌人。点击移除。').waitFor();
    await range.getByRole('button', { name: '下方第 2 行一直延伸到地图尽头' }).hover();
    await range.getByText(/下方第 2 行的最右侧：点击后/).waitFor();
    await range.getByRole('button', { name: '前方整行（到地图尽头）' }).click();
    await range.getByText(/自定义范围，共 21 格/).waitFor();
    assert.deepEqual((await savedRange()).far, [0]);
    await range.getByRole('button', { name: '同一行一直延伸到地图尽头' }).click();
    await range.getByText(/自定义范围，共 10 格/).waitFor();
    await range.getByRole('button', { name: '清空' }).click();
    await range.getByText(/共 0 格/).waitFor();
    await range.getByRole('gridcell', { name: '上方第 1 行，前方第 1 格' }).click();
    await range.getByText(/共 1 格/).waitFor();
    // 等待保存完成（“攻击范围为空”的提醒消失后格子会上移）再测量位置
    await range.getByText('攻击范围为空').waitFor({ state: 'detached' });
    await settledSummon();
    // 按住从（下 1，前 1）拖到（下 1，前 4）：刷选 4 格
    const a = await range.getByRole('gridcell', { name: '下方第 1 行，前方第 1 格' }).boundingBox();
    const b = await range.getByRole('gridcell', { name: '下方第 1 行，前方第 4 格' }).boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
    await range.getByText(/共 5 格/).waitFor();
    await settledSummon();
    assert.equal(JSON.stringify(await savedRange()), JSON.stringify({ cells: [[-1, 1], [1, 1], [1, 2], [1, 3], [1, 4]], far: [] }));
    await range.getByRole('button', { name: '用攻击方式的默认范围' }).click();
    await range.getByText('当前使用攻击方式的默认范围').waitFor();
    assert.equal(await savedRange(), null);

    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    await page.getByRole('button', { name: '删除这个新盟约' }).waitFor();
    const bondName = page.locator('section[data-section="basic"] label.field', { hasText: '名字' }).locator('input');
    await bondName.fill('拉特兰');
    await bondName.press('Tab');
    for (const n of ['2', '3']) {
      await page.getByPlaceholder('人数').fill(n);
      await page.getByRole('button', { name: '添加一档' }).click();
      await page.locator('section[data-section="basic"] .chip', { hasText: `${n} 人` }).waitFor();
    }
    // 成员：按势力添加，没有势力时搜索第一名干员
    const factions = page.locator('select', { has: page.locator('option', { hasText: '按势力添加…' }) });
    const options = await factions.locator('option').allTextContents();
    if (options.length > 1) {
      await factions.selectOption({ index: 1 });
      await page.getByRole('button', { name: '全部加入' }).click();
    }
    await page.locator('section[data-section="members"] h3', { hasText: /成员（[1-9]/ }).waitFor();
    // 积木：点击“战斗开始时”新建一条效果，再点击“场上出现召唤物”接在下方，选择冰淇淋机
    const blocks = page.locator('section[data-section="effects"] .bk-editor');
    await blocks.locator('.bk-palette .blk', { hasText: '战斗开始时' }).click();
    await blocks.locator('.bk-stack').first().waitFor();
    await blocks.locator('.bk-tabs button', { hasText: '做什么' }).click();
    await blocks.locator('.bk-palette .blk', { hasText: '场上出现' }).click();
    const token = blocks.locator('.bk-stack .blk-act').getByLabel('召唤物');
    await token.waitFor();
    if ((await token.inputValue()) === '') await token.selectOption({ label: '冰淇淋机' });
    await blocks.locator('.bk-read', { hasText: '战斗开始时，场上出现“冰淇淋机”' }).waitFor();
    await page.locator('pre.desc-preview', { hasText: /场上出现“冰淇淋机”/ }).waitFor();
    const saved = await t.api('GET', 'newbond?key=b1');
    assert.equal(saved.bond.rules.length, 1);
    assert.deepEqual(saved.bond.rules[0].when, { t: 'battleStart' });
    assert.equal(saved.bond.rules[0].do[0].t, 'summon');
    const state = await t.api('GET', 'state');
    assert.equal(state.project.changes, 2, '一个新盟约 + 一个新召唤物');
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('借用官方外观不改动召唤物的属性：点击按钮后才读入官方属性，可以恢复原来的属性', { skip }, async () => {
  // 测试用的原版没有外观表：在副本中写入一条
  const gameDir = path.join(tmp, 'game-summon-look');
  fs.cpSync(FIXTURE, gameDir, { recursive: true });
  const assets = path.join(gameDir, 'data', 'assets.json');
  const art = fs.existsSync(assets) ? JSON.parse(fs.readFileSync(assets, 'utf8')) : {};
  fs.writeFileSync(assets, JSON.stringify({ ...art, tokens: { token_demo: {} } }));
  const t = await open('summon-look', { gameDir });
  const { page } = t;
  try {
    await newProject(page, '召唤物外观');
    const key = (await t.api('POST', 'newsummon', { init: { name: '外观测试' } })).view.summon.key;
    await t.api('POST', 'newsummon/update', { key, patch: { stats: { maxHp: 4321 } } });
    const look = (await t.api('GET', 'newsummon/options')).looks.find((l) => l.from && l.from.stats.maxHp !== 4321);
    const saved = async () => (await t.api('GET', `newsummon?key=${encodeURIComponent(key)}`)).summon;
    const before = await saved();
    await page.reload();
    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '外观测试' }).click();
    const settled = () => page.getByText('正在保存…').waitFor({ state: 'hidden' });
    const sec = page.locator('[data-section="look"]');
    await sec.getByRole('button', { name: '借用官方召唤物外观' }).click();
    await sec.getByTitle(look.key, { exact: true }).click();
    const readBtn = sec.getByRole('button', { name: '按这个官方召唤物读取属性' });
    await readBtn.waitFor();
    const parts = ({ stats, style, range }) => ({ stats, style, range });
    const picked = await saved();
    assert.equal(picked.look.ref, look.key);
    assert.deepEqual(parts(picked), parts(before), '只换外观');
    assert.equal(await sec.getByRole('button', { name: '恢复原来的属性' }).count(), 0, '没有读取时不显示恢复');

    await readBtn.click();
    await sec.getByText(`已按官方召唤物“${look.name}”读入`).waitFor();
    assert.deepEqual((await saved()).stats, look.from.stats);
    // 再读取一次，恢复的仍是第一次读取前的属性
    await sec.getByRole('button', { name: '按这个官方召唤物重新读取属性' }).click();
    await settled();
    await sec.getByRole('button', { name: '恢复原来的属性' }).click();
    await sec.getByText('已按官方召唤物').waitFor({ state: 'detached' });
    const restored = await saved();
    assert.deepEqual(parts(restored), parts(before));
    assert.equal(restored.look.ref, look.key, '外观保留');
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('删除新召唤物：被盟约用着时按钮旁说明原因并给出盟约链接；去掉使用后可以删除', { skip }, async () => {
  const t = await open('summon-delete');
  const { page } = t;
  try {
    await newProject(page, '删除召唤物');
    const key = (await t.api('POST', 'newsummon', {})).view.summon.key;
    await t.api('POST', 'newsummon/update', { key, patch: { name: '待删的机器' } });
    const bond = (await t.api('POST', 'newbond', {})).view.bond.key;
    await t.api('POST', 'newbond/update', { key: bond, patch: { name: '用召唤物的盟约', effects: [{ tier: 1, kind: 'summon', summon: key, count: 1 }] } });
    await page.reload();
    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '待删的机器' }).click();
    const zone = page.locator('section.danger-zone');
    const del = zone.getByRole('button', { name: '删除这个新召唤物' });
    await zone.getByText('仍在使用这个召唤物，无法删除').waitFor();
    assert.equal(await del.isDisabled(), true);

    // 点击按钮旁的盟约链接，删掉这个盟约后回来删除召唤物
    await zone.getByRole('button', { name: '用召唤物的盟约' }).click();
    await page.getByRole('button', { name: '删除这个新盟约' }).click();
    await page.locator('.sidebar button.row', { hasText: '用召唤物的盟约' }).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '待删的机器' }).click();
    await zone.getByText('仍在使用').waitFor({ state: 'detached' });
    await del.click();
    await page.locator('.sidebar button.row', { hasText: '待删的机器' }).waitFor({ state: 'detached' });
    assert.deepEqual((await t.api('GET', 'list?kind=token&q=')).rows.filter((r) => r.isNew), []);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('官方盟约的新效果：召唤物加技能，拉特兰去掉官方 6 人档、换成召唤物和弹药效果，说明自动重写', { skip, timeout: 120_000 }, async () => {
  // 在测试数据中添加一个与原版相同、按 power_bond_char_cnt 判断 6 人档的拉特兰
  const game = path.join(tmp, 'game-addon');
  fs.cpSync(FIXTURE, game, { recursive: true });
  for (const rel of ['data/bonds.json', 'data/versions/demo-b/bonds.json']) {
    const file = path.join(game, rel);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const bb = { base_ammo_percent: 0.05, ammo_percent_per_stack: 0.015, power_bond_char_cnt: 6, atk_per_consume: 0.04, max_atk_for_consume: 2 };
    data.lateranoShip = {
      ...data.testShip,
      bondId: 'lateranoShip',
      name: '拉特兰',
      desc: '【拉特兰】干员开启技能获得的弹药量提升（受层数影响）\n<在场6名不同【拉特兰】干员>【拉特兰】干员每消耗1发弹药，所有【拉特兰】干员攻击力提升（有上限）',
      effectDesc: '【拉特兰】干员开启技能时获得的弹药量+{0:0%}（受层数影响）\n<在场6名不同【拉特兰】干员>任意【拉特兰】干员每消耗1发弹药，全体【拉特兰】干员攻击力+4%，至多+200%',
      effectDescParams: [{ index: 0, format: '0%', base: 'base_ammo_percent', perStack: 'ammo_percent_per_stack' }],
      bb,
      buffs: [{ key: 'env_gbuff_new', bb: { ...bb } }],
    };
    fs.writeFileSync(file, JSON.stringify(data, null, 1));
  }
  const t = await open('addon', { gameDir: game });
  const { page } = t;
  const settled = () => page.getByText('正在保存…').waitFor({ state: 'hidden' });
  try {
    await newProject(page, '拉特兰测试');
    // 召唤物：信仰和面机，普通攻击 200%，技能“打发”
    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建召唤物' }).click();
    await page.locator('h3', { hasText: '出场方式' }).waitFor();
    const basic = page.locator('section[data-section="basic"]');
    await basic.locator('label.field', { hasText: '名字' }).locator('input').fill('信仰和面机');
    await basic.locator('label.field', { hasText: '名字' }).locator('input').press('Tab');
    await settled();
    await basic.locator('label.field', { hasText: '攻击方式' }).locator('select').selectOption('line');
    await settled();
    const stats = page.locator('section[data-section="stats"]');
    for (const [label, value] of [[/^攻击力（/, '500'], [/^攻击间隔（秒）/, '0.5'], [/^普通攻击的倍率/, '200']]) {
      const input = stats.locator('label.field', { hasText: label }).locator('input');
      await input.fill(value);
      await input.press('Tab');
      await settled();
    }
    await page.getByRole('button', { name: '加一个技能' }).click();
    const skill = page.locator('section[data-section="skill"]');
    await skill.locator('label.field', { hasText: '名字' }).locator('input').waitFor();
    const fields = [['名字', '打发'], ['每次攻击消耗的弹药', '5'], ['技能期间攻击力增加', '150'], ['技能期间的攻击间隔', '0.8'], ['技能攻击的倍率', '500']];
    for (const [label, value] of fields) {
      const input = skill.locator('label.field', { hasText: label }).locator('input');
      await input.fill(value);
      await input.press('Tab');
      await settled();
    }
    await skill.locator('label.field', { hasText: '开启时机' }).locator('select').selectOption('members');
    await settled();
    await skill.locator('label.field', { hasText: '技能期间的攻击' }).locator('select').selectOption('pierce');
    await settled();
    const summons = await t.api('GET', 'list?kind=token');
    const key = summons.rows[0].id.slice(4);
    const saved = (await t.api('GET', `newsummon?key=${key}`)).summon;
    assert.equal(saved.atkScale, 2);
    assert.deepEqual(
      { name: saved.skill.name, kind: saved.skill.kind, ammo: saved.skill.ammo, perAttack: saved.skill.perAttack, atkPct: saved.skill.atkPct, bat: saved.skill.bat, scale: saved.skill.scale, trigger: saved.skill.trigger, attack: saved.skill.attack },
      { name: '打发', kind: 'ammo', ammo: 5, perAttack: 5, atkPct: 1.5, bat: 0.8, scale: 5, trigger: 'members', attack: 'pierce' },
    );

    // 官方盟约“拉特兰”：去掉 6 人档，加三条新效果
    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '拉特兰' }).click();
    const addon = page.locator('section[data-section="addon"]');
    const six = addon.locator('.tier', { hasText: '6 人时' });
    await six.getByText('官方效果：').waitFor();
    // 每档的官方数值位于档位下方，可以直接修改（6 人档的 4%、200% 属于 6 人档，其余属于第一档）
    const first = addon.locator('.tier').first();
    await first.locator(`[data-field='["bb","base_ammo_percent"]']`).waitFor();
    await six.locator(`[data-field='["bb","atk_per_consume"]']`).waitFor();
    assert.equal(await first.locator(`[data-field='["bb","atk_per_consume"]']`).count(), 0);
    // 单选框在保存完成后才变化：点击后等待页面变为“去掉”
    await six.getByLabel('去掉（换成下面的新效果）').click();
    await addon.locator('.official-tier.dropped').waitFor();
    assert.equal(await six.locator(`[data-field='["bb","atk_per_consume"]']`).count(), 0);
    // 积木：6 人档的三条效果
    const blocks = addon.locator('.bk-editor');
    const palette = blocks.locator('.bk-palette');
    const tab = (name) => palette.locator('.bk-tabs button', { hasText: name }).click();
    const stack = (i) => blocks.locator('.bk-stack').nth(i);
    const setNum = async (input, v) => { await input.fill(v); await input.press('Tab'); await settled(); };
    const toSix = async (i) => { await stack(i).getByLabel('第几档').selectOption('2'); await settled(); };

    // 1. 战斗开始时，场上出现 2 个信仰和面机（最左侧一列），每层攻击力 +2%、攻击速度 +1
    await tab('当…时');
    await palette.locator('.blk', { hasText: '战斗开始时' }).click();
    await settled();
    await toSix(0);
    await tab('做什么');
    await palette.locator('.blk', { hasText: '场上出现' }).click();
    await settled();
    const spawn = stack(0).locator('.blk-act').first();
    if ((await spawn.getByLabel('召唤物').inputValue()) === '') { await spawn.getByLabel('召唤物').selectOption({ label: '信仰和面机' }); await settled(); }
    await spawn.getByLabel('出现在').selectOption('left');
    await settled();
    // 数字框位于长段文字中间时，数字也要可见
    const nums = spawn.locator('input[type=number]');
    for (let i = 0; i < (await nums.count()); i++) {
      const box = await nums.nth(i).boundingBox();
      assert.ok(box && box.width >= 60, `第 ${i + 1} 个数字框只有 ${box?.width}px 宽`);
    }
    await setNum(spawn.getByLabel('数量'), '2');
    await setNum(spawn.getByLabel('每层攻击力 +'), '2');
    await setNum(spawn.getByLabel('每层攻击速度 +'), '1');

    // 2. 实际拖动一块：把“每消耗1发弹药时”拖到画布空白处，新建第二条
    await tab('当…时');
    const canvas = blocks.locator('.bk-canvas');
    const cbox = await canvas.boundingBox();
    await palette.locator('.blk', { hasText: '每消耗1发弹药时' }).dragTo(canvas, { targetPosition: { x: 40, y: cbox.height - 60 } });
    await settled();
    await stack(1).waitFor();
    await toSix(1);
    // 点击第二条选中，再点击动作：接在其下方
    await stack(1).locator('.blk-hat .bk-when').click();
    await tab('做什么');
    await palette.locator('.blk', { hasText: '填充' }).click();
    await settled();
    await palette.locator('.blk', { hasText: '点技力' }).click();
    await settled();
    const refill = stack(1).locator('.blk-act').nth(0);
    const sp = stack(1).locator('.blk-act').nth(1);
    await refill.getByLabel('召唤物').selectOption({ label: '信仰和面机' });
    await settled();
    await sp.getByLabel('对谁').selectOption('summons');
    await settled();
    await sp.getByLabel('召唤物').selectOption({ label: '信仰和面机' });
    await settled();
    await setNum(sp.getByLabel('数值'), '1');

    // 3. 每消耗1发弹药时，其他成员攻击力 +3%，直到该干员的技能结束
    await tab('当…时');
    await palette.locator('.blk', { hasText: '每消耗1发弹药时' }).click();
    await settled();
    await toSix(2);
    await tab('做什么');
    await palette.locator('.blk', { hasText: '攻击力+10%' }).click();
    await settled();
    const buff = stack(2).locator('.blk-act').first();
    await buff.getByLabel('对谁').selectOption('otherMembers');
    await settled();
    await setNum(buff.getByLabel('数值'), '3');
    await buff.getByLabel('持续').selectOption('skill');
    await settled();

    const preview = addon.locator('pre.desc-preview');
    await preview.getByText(/<在场6名不同【拉特兰】干员>战斗开始时，场上出现2个“信仰和面机”（地图最左侧），【拉特兰】每有1层使其攻击力\+2%、攻击速度\+1/).waitFor();
    const said = await preview.textContent();
    assert.match(said, /为“信仰和面机”填充5发弹药；为“信仰和面机”回复1点技力/);
    assert.match(said, /其他本盟约干员攻击力\+3%，直到这名干员的技能结束/);
    assert.doesNotMatch(said, /全体【拉特兰】干员攻击力\+4%|所有【拉特兰】干员攻击力提升/);
    const view = await t.api('GET', 'bond-addon?bond=lateranoShip');
    assert.deepEqual(view.addon.dropTiers, [2]);
    assert.deepEqual(view.addon.rules.map((r) => [r.tier, r.when.t, ...r.do.map((s) => s.t)]), [[2, 'battleStart', 'summon'], [2, 'ammoUsed', 'refill', 'sp'], [2, 'ammoUsed', 'buff']]);
    assert.ok(view.addon.rules[1].at, '拖出来的那条记下了位置');
    assert.deepEqual(view.problems, []);
    assert.deepEqual(view.warnings, []);

    // 在当前页面打开召唤物，改名后返回：积木和说明中的名字随之更新
    await spawn.getByRole('button', { name: '编辑', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '编辑召唤物' });
    await dialog.getByLabel('名字', { exact: true }).first().fill('信仰和面机二号');
    await dialog.getByRole('button', { name: '完成，返回效果' }).click();
    await dialog.waitFor({ state: 'detached' });
    await preview.getByText(/场上出现2个“信仰和面机二号”/).waitFor();
    assert.match(await spawn.getByLabel('召唤物').locator('option:checked').innerText(), /信仰和面机二号/);
    await page.locator('section[data-section="addon"] .chip', { hasText: '已修改' }).waitFor();

    // 改动清单
    await page.getByRole('button', { name: /改动清单\s*2/ }).click();
    await page.locator('ul.changes li', { hasText: '官方盟约的新效果' }).getByText('3 个新效果 · 去掉官方 6 人效果').waitFor();
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('官方盟约加人，给成员编辑特质：休整期结束时（照着官方）、去掉官方特质、自选干员的自定义效果', { skip }, async () => {
  const t = await open('traits');
  const { page } = t;
  try {
    await newProject(page, '特质测试');
    // 另一个盟约，用于在干员页中加入后退出
    const nb = await t.api('POST', 'newbond', {});
    await t.api('POST', 'newbond/update', { key: nb.view.bond.key, patch: { name: '别的盟约', thresholds: [2] } });
    // 官方盟约：加入自选干员丙
    await page.locator('.sidebar button.row', { hasText: '测试盟约' }).click();
    const join = page.locator('section[data-section="join"]');
    await join.locator('h3', { hasText: '成员（2）' }).waitFor();
    await join.getByLabel('搜索要加入的干员').fill('丙');
    await join.locator('.pick-list label', { hasText: '丙' }).locator('input').check();
    await join.locator('h3', { hasText: '成员（3）' }).waitFor();
    await join.locator('[data-zone="diy"] .chip', { hasText: '丙' }).getByText('插件加入').waitFor();
    await join.getByText(/一名玩家最多能凑齐 3 名不同成员/).waitFor();
    // 官方成员也可以移出后再放回
    await join.getByRole('button', { name: '把甲移出盟约' }).click();
    await join.getByText('已移出的官方成员（1）').waitFor();
    await join.getByText(/一名玩家最多能凑齐 2 名不同成员/).waitFor();
    let joined = await t.api('GET', 'join?bond=testShip');
    assert.deepEqual(joined.join.leave, ['char_a']);
    await join.getByRole('button', { name: '把甲放回盟约' }).click();
    await join.getByText(/一名玩家最多能凑齐 3 名不同成员/).waitFor();
    assert.equal(await join.getByText('已移出的官方成员').count(), 0);

    // 点击官方成员乙：编辑特质，添加一条“休整期结束时”，默认选中刚才的盟约
    await join.getByRole('button', { name: '乙', exact: true }).click();
    await page.locator('h2', { hasText: '乙' }).waitFor();
    await page.locator('section[data-section="official"]').getByText('<休整期结束时>使已激活的【测试盟约】层数+4').waitFor();
    // 积木：“休整期结束时”+“使已激活的指定盟约层数 +6”，与官方同类特质一致，导出时沿用官方写法
    const blocks = page.locator('section[data-section="effects"] .bk-editor');
    const palette = blocks.locator('.bk-palette');
    const settled = () => page.getByText('正在保存…').waitFor({ state: 'hidden' });
    await palette.locator('.blk', { hasText: '休整期结束时' }).click();
    await palette.locator('.bk-tabs button', { hasText: '做什么' }).click();
    await palette.locator('.blk', { hasText: '层数+2' }).click();
    await settled();
    const act = blocks.locator('.bk-stack .blk-act').first();
    await act.getByLabel('加给哪些盟约').selectOption('pick');
    await settled();
    await act.getByLabel('加一个盟约').selectOption({ label: '测试盟约' });
    await settled();
    await act.getByLabel('数值').fill('6');
    await act.getByLabel('数值').press('Tab');
    await settled();
    await blocks.locator('.bk-read', { hasText: '休整期结束时，使已激活的【测试盟约】层数+6' }).waitFor();
    // 干员页中退出官方盟约、放回、加入其他盟约后再退出
    const bonds = page.locator('section[data-section="bonds"]');
    await bonds.getByRole('button', { name: '退出测试盟约' }).click();
    await bonds.getByText('已退出的官方盟约').waitFor();
    joined = await t.api('GET', 'join?bond=testShip');
    assert.deepEqual(joined.join.leave, ['char_b']);
    await bonds.getByRole('button', { name: '回到测试盟约' }).click();
    await bonds.getByText('已退出的官方盟约').waitFor({ state: 'detached' });
    const others = await bonds.getByLabel('加入盟约').locator('option').allTextContents();
    assert.ok(others.length > 1, `可以加入的盟约：${others.join('、')}`);
    await bonds.getByLabel('加入盟约').selectOption({ label: '别的盟约（新盟约）' });
    await bonds.getByRole('button', { name: '加入', exact: true }).click();
    await bonds.locator('.chip', { hasText: '别的盟约' }).getByText('新盟约').waitFor();
    let other = await t.api('GET', `newbond?key=${nb.view.bond.key}`);
    assert.deepEqual(other.bond.members, ['char_b']);
    await bonds.getByRole('button', { name: '退出别的盟约' }).click();
    await bonds.locator('.chip', { hasText: '别的盟约' }).waitFor({ state: 'detached' });
    other = await t.api('GET', `newbond?key=${nb.view.bond.key}`);
    assert.deepEqual(other.bond.members, []);
    await page.getByText('去掉官方特质，只用下面的效果').click();
    const preview = page.locator('section[data-section="preview"] pre').first();
    await page.waitForFunction(() => document.querySelector('section[data-section="preview"] pre')?.textContent === '<休整期结束时>使已激活的【测试盟约】层数+6');
    const yi = await t.api('GET', `operator?id=${encodeURIComponent((await page.locator('article.operator header .mono').textContent()).trim())}`);
    assert.equal(yi.trait.rules.length, 1);
    assert.deepEqual(yi.problems, []);

    // 侧栏的“干员”：自选干员丙没有官方特质；积木“获得本干员时 → 获得资金”使用原版的特质 DSL
    await page.getByRole('button', { name: '干员', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '丙' }).click();
    await page.locator('h2', { hasText: '丙' }).waitFor();
    await page.getByText('自选干员没有独立的官方特质').waitFor();
    await page.locator('section[data-section="bonds"]').getByText('插件加入').waitFor();
    await palette.locator('.bk-tabs button', { hasText: '当…时' }).click();
    await palette.locator('.blk', { hasText: '获得本干员时' }).click();
    await palette.locator('.bk-tabs button', { hasText: '做什么' }).click();
    await palette.locator('.blk', { hasText: /^获得2资金$/ }).click();
    await settled();
    const funds = blocks.locator('.bk-stack .blk-act').first();
    await funds.getByLabel('数值').fill('1');
    await funds.getByLabel('数值').press('Tab');
    await settled();
    await page.waitForFunction(() => /<获得时>获得1资金/.test(document.querySelector('section[data-section="preview"] pre')?.textContent ?? ''));
    assert.match(await preview.textContent(), /<获得时>获得1资金/);

    // 改动清单：新盟约一条、加入盟约一条、两名干员的特质各一条；点击一条跳转到干员
    await page.getByRole('button', { name: /改动清单\s*4/ }).click();
    await page.locator('ul.changes').getByText('去掉官方特质').waitFor();
    await page.locator('ul.changes button.link', { hasText: '乙' }).click();
    await page.locator('h2', { hasText: '乙' }).waitFor();
    const state = await t.api('GET', 'state');
    assert.equal(state.project.changes, 4);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('照着官方特质改：普通和精锐读成一条积木，去掉官方特质；认不出的行交给 AI（粘贴回答）', { skip }, async () => {
  const t = await open('fromtext');
  const { page } = t;
  try {
    await newProject(page, '读说明');
    await page.getByRole('button', { name: '干员', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '乙' }).click();
    await page.locator('h2', { hasText: '乙' }).waitFor();
    await page.getByRole('button', { name: '照着官方特质改' }).click();
    const panel = page.locator('.bk-fromtext');
    await panel.getByLabel('精锐').fill('<休整期结束时>使已激活的【测试盟约】层数+8');
    await panel.getByRole('button', { name: '读成积木' }).click();
    await panel.locator('.bk-found-list li', { hasText: '休整期结束时，使已激活的【测试盟约】层数+4' }).waitFor();
    await panel.getByText('避免重复计算').waitFor();
    await panel.getByRole('button', { name: '把勾上的 1 条放上画布' }).click();
    await page.getByText('已放上 1 条效果').waitFor();
    await page.getByText('正在保存…').waitFor({ state: 'hidden' });
    const id = (await page.locator('article.operator header .mono').textContent()).trim();
    let op = await t.api('GET', `operator?id=${encodeURIComponent(id)}`);
    assert.equal(op.trait.keepOfficial, false);
    assert.deepEqual(op.trait.rules[0].do[0].value, { n: 4, elite: 8 });
    assert.deepEqual(op.problems, []);

    // 无法识别的行：复制给 AI，再粘贴回答；词表外的积木会标出，不能勾选
    await page.getByRole('button', { name: '从说明文字读' }).click();
    await panel.getByLabel('说明文字').waitFor();
    await panel.getByLabel('说明文字').fill('本干员击倒敌人时，让全场敌人原地跳舞并获得1点部署费用');
    await panel.getByRole('button', { name: '读成积木' }).click();
    await panel.getByText('还有 1 行未识别').waitFor();
    await panel.getByRole('button', { name: '复制给 AI 的话' }).click();
    await panel.getByText(/查看要复制的内容/).waitFor();
    const reply = '```json\n' + JSON.stringify({
      rules: [
        { line: 1, when: { t: 'kill', who: 'self' }, if: [], do: [{ t: 'dp', value: 1 }] },
        { line: 1, when: { t: 'kill', who: 'self' }, if: [], do: [{ t: 'dance' }] },
      ],
      unsupported: ['让全场敌人原地跳舞'],
    }) + '\n```';
    await panel.getByPlaceholder('把 AI 的回答粘贴到这里').fill(reply);
    await panel.getByRole('button', { name: '读 AI 的回答' }).click();
    await panel.locator('.bk-found-list li', { hasText: '获得1点部署费用' }).locator('.chip', { hasText: 'AI' }).waitFor();
    await panel.getByText('里面有编辑器没有的积木').waitFor();
    await panel.getByText('AI 认为以下效果无法实现').waitFor();
    await panel.getByRole('button', { name: '把勾上的 1 条放上画布' }).click();
    await page.getByText('已放上 1 条效果').waitFor();
    await page.getByText('正在保存…').waitFor({ state: 'hidden' });
    op = await t.api('GET', `operator?id=${encodeURIComponent(id)}`);
    assert.equal(op.trait.rules.length, 2);
    assert.equal(op.trait.rules[1].when.t, 'kill');
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('官方盟约：用自己的话写效果，整段复制任务包给 AI，回答放上画布', { skip }, async () => {
  const t = await open('addonai');
  const { page } = t;
  // 模拟的 OpenAI 兼容接口，供“直接让 AI 翻译”使用
  let asked = null;
  let answer = { rules: [{ line: 1, tier: 1, when: { t: 'battleStart' }, if: [], do: [{ t: 'dp', value: 2 }] }], unsupported: [] };
  const fakeAi = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    asked = JSON.parse(body);
    const content = JSON.stringify(answer);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((r) => fakeAi.listen(0, '127.0.0.1', r));
  try {
    await newProject(page, '改盟约问AI');
    await t.api('POST', 'ai/settings', { baseUrl: `http://127.0.0.1:${fakeAi.address().port}/v1`, model: 'test-model', apiKey: '' });
    await page.locator('.sidebar button.row', { hasText: '测试盟约' }).click();
    const addon = page.locator('section[data-section="addon"]');
    await addon.getByRole('button', { name: '从说明文字读 · 让 AI 翻译' }).click();
    const panel = addon.locator('.bk-fromtext');
    // 规则能识别时也不先读：整段交给 AI
    await panel.getByLabel('说明文字').fill('6人：战斗开始时给我方回1点部署费用，再让敌人原地跳舞');
    await panel.getByRole('button', { name: '复制任务包' }).click();
    await panel.getByText('整段交给 AI 的 1 行：').waitFor();
    await panel.getByText(/查看要复制的内容/).waitFor();
    const pkg = await panel.locator('textarea.ai-package').inputValue();
    assert.match(pkg, /官方盟约“测试盟约”新加的效果。档位人数：3 \/ 6/);
    assert.match(pkg, /1\. 6人：战斗开始时给我方回1点部署费用/);
    const reply = '```json\n' + JSON.stringify({
      rules: [{ line: 1, tier: 2, when: { t: 'battleStart' }, if: [], do: [{ t: 'dp', value: 1 }] }],
      unsupported: ['让敌人原地跳舞'],
    }) + '\n```';
    await panel.getByPlaceholder('把 AI 的回答粘贴到这里').fill(reply);
    await panel.getByRole('button', { name: '读 AI 的回答' }).click();
    await panel.locator('.bk-found-list li', { hasText: '部署费用' }).locator('.chip', { hasText: 'AI' }).waitFor();
    await panel.getByText('AI 认为以下效果无法实现').waitFor();
    await panel.getByRole('button', { name: '把勾上的 1 条放上画布' }).click();
    await page.getByText('已放上 1 条效果').waitFor();
    await addon.locator('.chip', { hasText: '已修改' }).waitFor();
    let view = await t.api('GET', 'bond-addon?bond=testShip');
    assert.deepEqual(view.addon.rules.map((r) => [r.tier, r.when.t, ...r.do.map((x) => x.t)]), [[2, 'battleStart', 'dp']]);
    assert.deepEqual(view.problems, []);

    // 填写了 AI 接口时，整段直接交给 AI
    await addon.getByRole('button', { name: '从说明文字读 · 让 AI 翻译' }).click();
    await panel.getByLabel('说明文字').fill('3人：开局多给一点费用');
    await panel.getByRole('button', { name: '直接让 AI 翻译' }).click();
    await panel.locator('.bk-found-list li', { hasText: '部署费用' }).locator('.chip', { hasText: 'AI' }).waitFor();
    assert.match(asked.messages[1].content, /1\. 3人：开局多给一点费用/);
    await panel.getByRole('button', { name: '把勾上的 1 条放上画布' }).click();
    await page.getByText('已放上 1 条效果').waitFor();
    await page.waitForFunction(async () => (await (await fetch('/api/bond-addon?bond=testShip')).json()).addon.rules.length === 2);
    view = await t.api('GET', 'bond-addon?bond=testShip');
    assert.deepEqual(view.addon.rules.map((r) => [r.tier, r.when.t, r.do[0].value.n]), [[2, 'battleStart', 1], [1, 'battleStart', 2]]);

    // 与新盟约相同：AI 可以新建召唤物并给出平衡说明，放上画布时召唤物一并建好
    answer = { rules: [{ line: 1, tier: 2, when: { t: 'battleStart' }, if: [], do: [{ t: 'summon', token: 's1', count: 1 }] }], unsupported: [],
      summons: [{ id: 's1', name: '冰淇淋机', style: 'wall', stats: { maxHp: 3000, atk: 0 } }], balance: ['6 人档偏强，生命可以降到 2000'] };
    await addon.getByRole('button', { name: '从说明文字读 · 让 AI 翻译' }).click();
    await panel.getByLabel('说明文字').fill('6人：开场来一台会挡路的冰淇淋机');
    await panel.getByRole('button', { name: '直接让 AI 翻译' }).click();
    await panel.locator('.bk-found-list li', { hasText: '场上出现“冰淇淋机”' }).waitFor();
    await panel.getByText('6 人档偏强').waitFor();
    assert.equal((await t.api('GET', 'list?kind=token&q=')).rows.filter((r) => r.isNew).length, 0, '放上之前不新建');
    await panel.getByRole('button', { name: '把勾上的 1 条放上画布' }).click();
    await page.waitForFunction(async () => (await (await fetch('/api/bond-addon?bond=testShip')).json()).addon.rules.length === 3);
    const summon = (await t.api('GET', 'list?kind=token&q=')).rows.find((r) => r.isNew);
    assert.equal(summon.name, '冰淇淋机');
    view = await t.api('GET', 'bond-addon?bond=testShip');
    assert.equal(`new:${view.addon.rules[2].do[0].token}`, summon.id);
    assert.deepEqual(view.problems, []);
    assert.deepEqual(t.errors, []);
  } finally {
    fakeAi.close();
    await t.close();
  }
});

test('跟 AI 反复讨论：方案卡片上追问（只回答问题 / 给新方案）、待批准区里接着问、积木的 AI 结果也能追问', { skip }, async () => {
  const t = await open('aitalk');
  const { page } = t;
  const answers = [];
  const asked = [];
  const fakeAi = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    asked.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: answers.shift() ?? '好的。' } }] }));
  });
  await new Promise((r) => fakeAi.listen(0, '127.0.0.1', r));
  const plan = (pct, say) => `${say}\n\`\`\`json\n${JSON.stringify({ summary: `3 人加 ${pct}% 攻击`, effects: [{ at: 3, kind: 'stat', stat: 'atkPct', value: pct / 100 }], summons: [], unsupported: [], balance: ['风险：和官方差不多', '建议：先这样'] })}\n\`\`\``;
  try {
    await newProject(page, 'AI 讨论');
    const nb = await t.api('POST', 'newbond', {});
    const key = nb.view.bond.key;
    await t.api('POST', 'newbond/update', { key, patch: { name: '讨论盟约', thresholds: [3, 6], members: ['char_a'] } });
    await page.reload();
    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '讨论盟约' }).click();
    const effects = page.locator('section[data-section="effects"]');
    await effects.getByRole('button', { name: '从说明文字读 · 让 AI 翻译' }).click();
    const ai = effects.locator('.bk-fromtext');
    await ai.getByLabel('说明文字').fill('3人：攻击高一点');
    await ai.getByRole('button', { name: '复制任务包' }).click();
    await ai.getByPlaceholder('把 AI 的回答粘贴到这里').fill(plan(20, '第一版。'));
    await ai.getByRole('button', { name: '检查回答' }).click();
    const card = ai.locator('.proposal');
    await card.getByText('3 人加 20% 攻击').waitFor();

    // 追问：AI 只回答问题，方案不变，记录讨论
    await card.getByRole('button', { name: '继续与 AI 讨论' }).click();
    const talk = card.locator('.ai-discuss');
    await talk.getByLabel('跟 AI 说的话').fill('20% 会不会太多？');
    await talk.getByRole('button', { name: '复制追问', exact: true }).click();
    const pkg = await talk.locator('textarea.ai-package').inputValue();
    assert.match(pkg, /20% 会不会太多/);
    assert.match(pkg, /上一版/);
    await talk.getByPlaceholder('把 AI 这次的回答粘贴到这里').fill('比官方的炎盟约高一点，可以降到 15%。');
    await talk.getByRole('button', { name: '读 AI 这次的回答' }).click();
    await card.locator('.ai-log li.ai', { hasText: '可以降到 15%' }).waitFor();
    await card.locator('.ai-log li.me', { hasText: '20% 会不会太多' }).waitFor();
    await card.getByText('3 人加 20% 攻击').waitFor();

    // 再次追问：给出新方案 → 卡片换成新方案，旧方案标记为已改成新方案
    await card.locator('.ai-discuss').getByLabel('跟 AI 说的话').fill('那就降到 15%');
    await card.locator('.ai-discuss').getByRole('button', { name: '复制追问', exact: true }).click();
    await card.locator('.ai-discuss').getByPlaceholder('把 AI 这次的回答粘贴到这里').fill(plan(15, '降到 15% 了。'));
    await card.locator('.ai-discuss').getByRole('button', { name: '读 AI 这次的回答' }).click();
    await card.getByText('3 人加 15% 攻击').waitFor();
    await card.locator('.ai-log li.ai', { hasText: '降到 15% 了' }).waitFor();
    let rows = (await t.api('GET', 'proposals')).rows;
    assert.deepEqual(rows.map((r) => r.status), ['pending', 'replaced']);

    // 待批准区：讨论处于展开状态，直接询问 AI（发送整段对话），然后接受
    await t.api('POST', 'ai/settings', { baseUrl: `http://127.0.0.1:${fakeAi.address().port}/v1`, model: 'test-model', apiKey: '' });
    await page.getByRole('button', { name: /待批准/ }).click();
    const inPanel = page.locator('.panel .proposal.pending');
    await inPanel.locator('.ai-log li.me', { hasText: '那就降到 15%' }).waitFor();
    answers.push('15% 和官方差不多，可以接受。');
    await inPanel.getByLabel('跟 AI 说的话').fill('现在平衡吗？');
    await inPanel.getByRole('button', { name: '直接问 AI' }).click();
    await inPanel.locator('.ai-log li.ai', { hasText: '和官方差不多' }).waitFor();
    assert.deepEqual(asked[0].messages.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user']);
    assert.match(asked[0].messages.at(-1).content, /现在平衡吗/);
    await inPanel.getByRole('button', { name: '接受' }).click();
    await page.getByText('没有待批准的提案').waitFor();
    const saved = await t.api('GET', `newbond?key=${key}`);
    assert.equal(saved.bond.rules[0].do[0].value.n ?? saved.bond.rules[0].do[0].value, 0.15);
    await page.locator('.panel header button[title="关闭"]').click();

    // 积木：AI 的结果也可以追问，新结果替换上一版
    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '测试盟约' }).click();
    const addon = page.locator('section[data-section="addon"]');
    await addon.getByRole('button', { name: '从说明文字读 · 让 AI 翻译' }).click();
    const panel = addon.locator('.bk-fromtext');
    await panel.getByLabel('说明文字').fill('3人：开局多给一点费用');
    answers.push('```json\n{"rules": [{"line": 1, "tier": 1, "when": {"t": "battleStart"}, "if": [], "do": [{"t": "dp", "value": 1}]}], "unsupported": []}\n```');
    await panel.getByRole('button', { name: '直接让 AI 翻译' }).click();
    await panel.locator('.bk-found-list li', { hasText: '1点部署费用' }).waitFor();
    answers.push('改成 2 点了。\n```json\n{"rules": [{"line": 1, "tier": 1, "when": {"t": "battleStart"}, "if": [], "do": [{"t": "dp", "value": 2}]}], "unsupported": []}\n```');
    await panel.locator('.ai-discuss').getByLabel('跟 AI 说的话').fill('给 2 点');
    await panel.locator('.ai-discuss').getByRole('button', { name: '直接问 AI' }).click();
    await panel.locator('.bk-found-list li', { hasText: '2点部署费用' }).waitFor();
    assert.equal(await panel.locator('.bk-found-list li').count(), 1, '上一版 AI 的结果换掉了');
    await panel.locator('.ai-log li.ai', { hasText: '改成 2 点了' }).waitFor();
    assert.match(asked.at(-1).messages.at(-1).content, /给 2 点/);
    await panel.getByRole('button', { name: '把勾上的 1 条放上画布' }).click();
    await page.getByText('已放上 1 条效果').waitFor();
    await page.waitForFunction(async () => (await (await fetch('/api/bond-addon?bond=testShip')).json()).addon.rules.length === 1);
    assert.deepEqual(t.errors, []);
  } finally {
    fakeAi.close();
    await t.close();
  }
});

test('积木：动作、条件单独放上画布不自动配“当…时”；接上、拖出来、整组拖进效果、删掉', { skip }, async () => {
  const t = await open('loose');
  const { page } = t;
  try {
    await newProject(page, '散积木');
    await page.getByRole('button', { name: '策略', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '测试策略' }).click();
    const sec = page.locator('section[data-section="band-rules"]');
    const palette = sec.locator('.bk-palette');
    const canvas = sec.locator('.bk-canvas');
    const saved = () => page.getByText('正在保存…').waitFor({ state: 'hidden' });
    const addon = async () => (await t.api('GET', 'band-addon?band=band_demo')).addon;
    // 未选中效果时点击动作：形成单独一组，没有“当…时”，不算效果，不进入说明
    await palette.locator('.bk-tabs button', { hasText: '做什么' }).click();
    await palette.locator('.blk', { hasText: /^获得2资金$/ }).click();
    await saved();
    await sec.locator('.bk-loose').waitFor();
    assert.equal(await canvas.locator('.blk-hat').count(), 0, '没有自动加“当…时”');
    await sec.getByText('1 组尚未接上“当…时”').waitFor();
    await sec.locator('.bk-loose').getByText('尚未接上“当…时”').waitFor();
    let a = await addon();
    assert.deepEqual([a.rules.length, a.loose?.length], [0, 1], JSON.stringify(a));
    assert.ok(!(await sec.locator('pre.desc-preview').innerText()).includes('获得2资金'));
    // 选中该组时点击“当…时”：接上后成为一条效果
    await palette.locator('.bk-tabs button', { hasText: '当…时' }).click();
    await palette.locator('.blk', { hasText: '每回合开始时' }).click();
    await saved();
    await sec.locator('pre.desc-preview', { hasText: '每回合开始时，获得2资金' }).waitFor();
    assert.equal(await sec.locator('.bk-loose').count(), 0);
    a = await addon();
    assert.deepEqual([a.rules.length, a.rules[0].when.t, a.rules[0].do[0].t, a.loose], [1, 'roundStart', 'funds', undefined], JSON.stringify(a));
    // 把动作拖到空白处：成为一组散积木，不复制“当…时”
    const cbox = await canvas.boundingBox();
    // 按住积木上的文字（不是输入框）拖动
    await sec.locator('.bk-stack .blk-act').first().dragTo(canvas, { sourcePosition: { x: 6, y: 10 }, targetPosition: { x: 40, y: cbox.height - 80 } });
    await saved();
    await sec.locator('.bk-loose').waitFor();
    assert.equal(await canvas.locator('.blk-hat').count(), 1);
    a = await addon();
    assert.deepEqual([a.rules[0].do.length, a.loose.length, a.loose[0].do[0].t], [0, 1, 'funds'], JSON.stringify(a));
    // 按住虚线框，把整组拖回那条效果
    // 开始拖动后空隙会变大、位置会变化：先拿起，再寻找放置位置
    const sb = await sec.locator('.bk-hat-slot').boundingBox();
    await page.mouse.move(sb.x + 8, sb.y + 8);
    await page.mouse.down();
    await page.mouse.move(sb.x + 40, sb.y + 20, { steps: 5 });
    const gb = await canvas.locator('.bk-stack', { has: page.locator('.blk-hat') }).getByText('把动作拖到这里').boundingBox();
    await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2, { steps: 8 });
    await page.mouse.up();
    await saved();
    await saved();
    await sec.locator('pre.desc-preview', { hasText: '每回合开始时，获得2资金' }).waitFor();
    assert.equal(await sec.locator('.bk-loose').count(), 0);
    a = await addon();
    assert.deepEqual([a.rules[0].do.length, a.loose], [1, undefined], JSON.stringify(a));
    // 条件拖到空白处：同样形成单独一组；点击 × 删除
    await palette.locator('.bk-tabs button', { hasText: '如果…' }).click();
    await palette.locator('.blk', { hasText: '已激活的盟约至少' }).dragTo(canvas, { targetPosition: { x: 40, y: cbox.height - 80 } });
    await saved();
    await sec.locator('.bk-loose .blk-cond').waitFor();
    await sec.getByRole('button', { name: '删除这组积木' }).click();
    await saved();
    assert.equal(await sec.locator('.bk-loose').count(), 0);
    assert.equal((await addon()).loose, undefined);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('官方策略加积木：拼一条效果，说明接在官方后面，改动清单里有，问题跳回来', { skip }, async () => {
  const t = await open('band');
  const { page } = t;
  try {
    await newProject(page, '策略积木');
    // 一个新盟约：数值可以按“测试盟约”和它两个盟约的层数计算
    const nb = await t.api('POST', 'newbond', {});
    await t.api('POST', 'newbond/update', { key: nb.view.bond.key, patch: { name: '新盟约' } });
    await page.getByRole('button', { name: '策略', exact: true }).click();
    await page.locator('.sidebar button.row', { hasText: '测试策略' }).click();
    const sec = page.locator('section[data-section="band-rules"]');
    await sec.getByText('只在玩家选择“测试策略”时生效').waitFor();
    const palette = sec.locator('.bk-palette');
    await palette.locator('.blk', { hasText: '每回合开始时' }).click();
    await palette.locator('.bk-tabs button', { hasText: '做什么' }).click();
    await palette.locator('.blk', { hasText: /^获得2资金$/ }).click();
    await page.getByText('正在保存…').waitFor({ state: 'hidden' });
    await sec.locator('pre.desc-preview', { hasText: '每回合开始时，获得2资金' }).waitFor();
    // 数值受多个盟约的层数影响（合计）：添加一个、删除一个
    const funds = sec.locator('.bk-stack').first().locator('.blk-act').first();
    await funds.locator('.bk-more').click();
    await funds.getByLabel('受层数影响').check();
    await page.getByText('正在保存…').waitFor({ state: 'hidden' });
    await funds.getByLabel('哪个盟约的层数').waitFor();
    await funds.getByRole('button', { name: '＋盟约' }).click();
    await page.getByText('正在保存…').waitFor({ state: 'hidden' });
    let layer = (await t.api('GET', 'band-addon?band=band_demo')).addon.rules[0].do[0].value.layer;
    assert.equal(layer.bond.length, 2, JSON.stringify(layer));
    assert.ok(layer.bond.includes('testShip'), JSON.stringify(layer));
    await funds.getByLabel('第 2 个盟约的层数').waitFor();
    await sec.locator('.bk-read', { hasText: /【测试盟约】.*【新盟约】|【新盟约】.*【测试盟约】/ }).first().waitFor();
    await funds.getByRole('button', { name: '不算第 2 个盟约' }).click();
    await page.getByText('正在保存…').waitFor({ state: 'hidden' });
    layer = (await t.api('GET', 'band-addon?band=band_demo')).addon.rules[0].do[0].value.layer;
    assert.equal(typeof layer.bond, 'string', JSON.stringify(layer));
    await funds.getByRole('button', { name: '完成' }).click();
    // 再添加一条战斗效果：击倒敌人时获得部署费用
    await palette.locator('.bk-tabs button', { hasText: '当…时' }).click();
    await palette.locator('.blk', { hasText: /击倒敌人时/ }).first().click();
    await page.getByText('正在保存…').waitFor({ state: 'hidden' });
    await palette.locator('.bk-tabs button', { hasText: '做什么' }).click();
    await palette.locator('.blk', { hasText: /^获得\d+点部署费用$/ }).click();
    await page.getByText('正在保存…').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /改动清单\s*2/ }).click();
    await page.locator('ul.changes').getByText('官方策略的新效果').waitFor();
    await page.locator('ul.changes').getByText('2 个新效果').waitFor();
    const state = await t.api('GET', 'state');
    assert.equal(state.project.changes, 2, '新盟约和策略的新效果');
    const v = await t.api('GET', 'band-addon?band=band_demo');
    assert.equal(v.addon.rules.length, 2);
    assert.deepEqual(v.problems, []);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('自动试一下：没有能试的时说明试什么；原版没带战斗测试工具时马上说明，不白等', { skip }, async () => {
  const t = await open('trial');
  const { page } = t;
  try {
    await newProject(page, '自动试');
    await page.getByRole('button', { name: '导出和试玩' }).click();
    await page.getByRole('button', { name: '开始试' }).click();
    await page.getByText('这个工程中还没有可以自动试用的内容').waitFor();
    // 给策略添加一条战斗效果后试玩：测试用的原版没有战斗测试工具
    await t.api('POST', 'band-addon/update', { band: 'band_demo', patch: { rules: [{ id: 'r', when: { t: 'battleStart' }, do: [{ t: 'dp', value: 1 }] }] } });
    await page.getByRole('button', { name: '再试一次' }).click();
    await page.getByText('没试成：').waitFor({ timeout: 60_000 });
    await page.getByText(/没有战斗测试工具/).first().waitFor();
    const steps = await page.locator('.trial-step').evaluateAll((els) => els.map((e) => e.className.replace('trial-step is-', '')));
    assert.deepEqual(steps, ['skip', 'skip', 'skip', 'skip', 'skip', 'skip']);
    assert.equal(fs.existsSync(path.join(t.game, 'plugins', 'sp-editor-try')), false);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('上传图片：自动去掉白底并摆进菱形；调整图片；盟约图标没有透明背景时提醒；点选透明色', { skip }, async () => {
  const t = await open('image');
  const { page } = t;
  const fig = path.join(tmp, 'figure.png');
  fs.writeFileSync(fig, whiteFigure());
  /** 在页面中读取一张 base64 PNG：尺寸和几个点的透明度 */
  const probe = (png) =>
    page.evaluate(async (data) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const a = (x, y) => ctx.getImageData(x, y, 1, 1).data[3];
      let opaque = 0;
      const px = ctx.getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < px.length; i += 4) if (px[i] > 128) opaque++;
      return { w: img.width, h: img.height, corner: a(2, 2), center: a(img.width / 2, img.height / 2), opaque };
    }, png);
  try {
    await newProject(page, '图片测试');
    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建召唤物' }).click();
    await page.locator('h3', { hasText: '出场方式' }).waitFor();
    await page.locator('section[data-section="look"] input[type=file]').setInputFiles(fig);
    const dialog = page.getByRole('dialog', { name: '调整图片' });
    await dialog.getByText('已识别出背景为白色').waitFor();
    await dialog.getByRole('button', { name: '用这张' }).click();
    await dialog.waitFor({ state: 'detached' });
    const key = (await t.api('GET', 'list?kind=token&q=')).rows.find((r) => r.isNew).id.slice('new:'.length);
    const lookPng = async () => (await t.api('GET', `newsummon?key=${key}`)).summon.look.png;
    let png = await lookPng();
    let p = await probe(png);
    assert.equal(p.w, 256);
    assert.equal(p.h, 256);
    assert.equal(p.corner, 0, '白底去掉了');
    assert.ok(p.opaque > 1000, '主体还在');

    // 调整图片：放大到 300% 后保存，主体占用的区域变大
    await page.getByRole('button', { name: '调整图片…' }).click();
    await dialog.waitFor();
    const before = p.opaque;
    const slider = dialog.getByLabel('缩放');
    await slider.evaluate((el) => {
      el.value = String(Math.log2(3));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await dialog.getByText(/^(29\d|30\d)%$/).waitFor(); // 滑块按 0.01 取整
    await dialog.getByRole('button', { name: '用这张' }).click();
    await dialog.waitFor({ state: 'detached' });
    png = await lookPng();
    p = await probe(png);
    assert.ok(p.opaque > before * 2, `放大后主体更大（${before} → ${p.opaque}）`);

    // 盟约图标：关闭透明色时提醒“灰色方块”；在图上点选白色后恢复透明
    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    await page.locator('.icon-field input[type=file]').waitFor({ state: 'attached' });
    await page.locator('.icon-field input[type=file]').setInputFiles(fig);
    await dialog.getByText('已识别出背景为白色').waitFor();
    await dialog.getByRole('checkbox', { name: '透明色' }).uncheck();
    await dialog.getByText('在游戏中会显示为一个灰色方块').waitFor();
    await dialog.getByRole('button', { name: '在图上点选颜色' }).click();
    // 人形右侧的白底（自动摆放后图片左上角位于编辑区外）
    await dialog.locator('canvas.image-stage').click({ position: { x: 290, y: 160 } });
    await dialog.getByText(/已把白色（#ffffff）设为透明/).waitFor();
    assert.equal(await dialog.getByText('在游戏中会显示为一个灰色方块').count(), 0);
    await dialog.getByRole('button', { name: '用这张' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.locator('.icon-field').getByText('上传的图片', { exact: true }).waitFor();

    // 无法读取的文件：给出原因，可以取消
    const bad = path.join(tmp, 'not-image.png');
    fs.writeFileSync(bad, 'not an image');
    await page.locator('.icon-field input[type=file]').setInputFiles(bad);
    await dialog.getByText('无法读取这张图片').waitFor();
    await dialog.getByRole('button', { name: '取消' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('插件管理：删除、撤销、恢复、彻底删除', { skip }, async () => {
  const t = await open('plugins');
  const { page, game } = t;
  try {
    const dir = path.join(game, 'plugins', 'marathon');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ manifest: 2, id: 'marathon', name: { zh: '马拉松模式' }, version: '0.2.0', class: 'content', authors: ['小明'], license: 'CC-BY-4.0', versions: ['demo@B'] }));
    await newProject(page, '插件管理测试');
    await page.getByRole('button', { name: '导出和试玩' }).click();
    await page.getByRole('button', { name: '管理已导出的插件…' }).click();
    const row = page.locator('.plugin-row', { hasText: '马拉松模式' });
    await row.waitFor();
    await row.getByText('作者 小明').waitFor();
    await row.getByRole('button', { name: '删除' }).click();
    await row.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '撤销' }).click();
    await page.locator('.plugin-row', { hasText: '马拉松模式' }).waitFor();
    await page.locator('.plugin-row', { hasText: '马拉松模式' }).getByRole('button', { name: '删除' }).click();
    await page.locator('.plugin-row', { hasText: '马拉松模式' }).waitFor({ state: 'detached' });
    assert.equal(fs.existsSync(dir), false);
    await page.locator('details.removed').evaluate((d) => (d.open = true));
    await page.locator('.removed li', { hasText: '马拉松模式' }).getByRole('button', { name: '恢复' }).click();
    await page.locator('.plugin-row', { hasText: '马拉松模式' }).waitFor();
    assert.equal(fs.existsSync(path.join(dir, 'plugin.json')), true);
    await page.locator('.plugin-row', { hasText: '马拉松模式' }).getByRole('button', { name: '删除' }).click();
    await page.locator('details.removed').evaluate((d) => (d.open = true));
    await page.locator('.removed li', { hasText: '马拉松模式' }).getByRole('button', { name: '彻底删除' }).click();
    await page.locator('.removed li', { hasText: '马拉松模式' }).waitFor({ state: 'detached' });
    assert.deepEqual(fs.readdirSync(path.join(game, 'plugins', '_removed')).filter((n) => n.startsWith('marathon')), []);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('朋友建议页：朋友提建议 → 房主的待批准 → 标记已处理 → 朋友那边看到', { skip }, async () => {
  const t = await open('guest');
  const { page, editor } = t;
  try {
    await newProject(page, '建议测试');
    await t.api('POST', 'room/guests', { on: true });
    // 朋友通过开房入口进入：直接在网关上开一个本机端口（不经过真实隧道）
    const port = await editor.room.gateway.listen('cloudflare', { host: '127.0.0.1' });
    const friend = await t.guestPage();
    const friendErrors = [];
    friend.on('pageerror', (e) => friendErrors.push(e.message));
    await friend.goto(`http://127.0.0.1:${port}/editor/`);
    await friend.locator('#guest-name').fill('小红');
    await friend.locator('textarea').last().fill('6 人档太难凑了，改成 5 人');
    await friend.getByRole('button', { name: '提交' }).last().click();
    await friend.getByText('等房主处理').waitFor();

    // 房主切回编辑器时立即检查有无新建议（不等待 8 秒一轮的定时检查）
    await page.bringToFront();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByRole('button', { name: /待批准\s*1/ }).waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: /待批准/ }).click();
    await page.getByText('6 人档太难凑了').waitFor();
    await page.getByRole('button', { name: '标记已处理' }).click();
    await friend.reload();
    await friend.getByText('房主已采纳').waitFor();
    // 关闭后朋友无法查看工程
    await t.api('POST', 'room/guests', { on: false });
    await friend.reload();
    await friend.getByText(/没有开放|关掉|暂时/).first().waitFor();
    assert.deepEqual(friendErrors, []);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('完整流程（真的原版）：拉特兰干员放回商店 + 新召唤物 + 新拉特兰盟约（开技能弹药量提升）→ 导出 → 原版检查（含进房间）通过', { skip: skip || (GAME ? false : '没有设置 SP_GAME_DIR'), timeout: 300_000 }, async () => {
  const t = await open('full', { gameDir: GAME });
  const { page } = t;
  let pluginDir = null;
  try {
    await newProject(page, '界面完整流程');
    await page.getByRole('button', { name: '工程设置' }).click();
    await page.getByPlaceholder('网名或 GitHub 账号').fill('ui-test');
    await page.getByPlaceholder('网名或 GitHub 账号').blur();
    await page.locator('.settings .save-note', { hasText: '已自动保存' }).first().waitFor();
    await page.locator('.panel header button', { hasText: '✕' }).click();

    // 默认版本（第三期下半）没有拉特兰盟约：先把其他版本商店中的拉特兰干员放回商店
    await page.getByRole('button', { name: '干员', exact: true }).click();
    await page.getByRole('button', { name: '商店和自选…' }).click();
    const shop = page.locator('section[data-section="shop"]');
    await shop.locator('.roster-row').first().waitFor();
    await page.locator('article.roster select').first().selectOption({ label: '拉特兰' });
    const addBtn = shop.getByRole('button', { name: '加进商店' });
    await addBtn.first().waitFor();
    const toAdd = await addBtn.count();
    assert.ok(toAdd >= 4, `能放回商店的拉特兰干员：${toAdd}`);
    for (let left = toAdd; left > 0; left--) {
      await addBtn.first().click();
      await page.waitForFunction((n) => [...document.querySelectorAll('section[data-section="shop"] button')].filter((b) => b.textContent === '加进商店').length < n, left);
    }
    assert.equal(await shop.locator('.chip', { hasText: /^照搬/ }).count(), toAdd);
    assert.equal(await page.locator('article.roster .inline-issues li.problem').count(), 0);
    // 侧栏的干员：放回商店的拉特兰干员各只出现一次（曾经可以自选的干员会与自选条目重复）
    const addedNames = await shop.locator('label.roster-row', { has: page.locator('.chip', { hasText: /^照搬/ }) }).locator('.name').allTextContents();
    const search = page.locator('nav.sidebar input.search');
    const listed = async (name) => {
      await search.fill(name);
      await page.waitForFunction((n) => {
        const names = [...document.querySelectorAll('nav.sidebar .list li .name')].map((x) => x.textContent);
        return names.length > 0 && names.every((x) => x.includes(n));
      }, name);
      return page.locator('nav.sidebar .list li .name').allTextContents();
    };
    for (const n of addedNames) assert.deepEqual((await listed(n)).filter((x) => x === n), [n], `“${n}”在干员列表里出现的次数`);

    // 商店阶级：打开第一名放回商店的干员，改为另一阶
    const first = addedNames[0];
    await listed(first);
    await page.locator('nav.sidebar button.row', { hasText: first }).first().click();
    const tierPick = page.getByLabel('商店阶级');
    await tierPick.waitFor();
    const before = Number(await tierPick.inputValue());
    const options = (await tierPick.locator('option').evaluateAll((os) => os.map((o) => Number(o.value)))).filter((x) => x !== before);
    await tierPick.selectOption(String(options[0]));
    await page.locator('h2 .chip', { hasText: `商店 · ${options[0]}阶` }).waitFor();
    await page.getByRole('button', { name: /恢复官方（\d 阶）/ }).waitFor();
    const rosterNow = await t.api('GET', 'roster');
    assert.equal(rosterNow.shop.find((o) => o.name === first)?.tier, options[0]);
    assert.ok(rosterNow.changes.some((c) => c.side === 'tier' && c.tier === options[0]));
    await search.fill('');

    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建召唤物' }).click();
    await page.locator('h3', { hasText: '出场方式' }).waitFor();
    const name = page.locator('section[data-section="basic"] label.field', { hasText: '名字' }).locator('input');
    await name.fill('冰淇淋机');
    await name.press('Tab');
    await page.locator('input[type=file]').setInputFiles(ICON);
    await page.getByRole('button', { name: '用这张' }).click();
    await page.getByText('上传的图片').first().waitFor();

    // 攻击范围：按钮、点击格子、按住刷选、向右延伸到地图尽头、恢复默认
    const range = page.locator('section[data-section="range"]');
    const summonKey = 's1';
    const saved = async () => (await t.api('GET', `newsummon?key=${summonKey}`)).summon.range;
    const settledSummon = () => page.getByText('正在保存…').waitFor({ state: 'hidden' });
    await range.getByText('当前使用攻击方式的默认范围').waitFor();
    await range.getByRole('button', { name: '前方整行（到地图尽头）' }).click();
    await range.getByText(/自定义范围，共 21 格/).waitFor();
    assert.deepEqual((await saved()).far, [0]);
    await range.getByRole('button', { name: '同一行一直延伸到地图尽头' }).click();
    await range.getByText(/自定义范围，共 10 格/).waitFor();
    await range.getByRole('button', { name: '清空' }).click();
    await range.getByText(/共 0 格/).waitFor();
    await range.getByRole('gridcell', { name: '上方第 1 行，前方第 1 格' }).click();
    await range.getByText(/共 1 格/).waitFor();
    // 等待保存完成（“攻击范围为空”的提醒消失后格子会上移）再测量位置
    await range.getByText('攻击范围为空').waitFor({ state: 'detached' });
    await settledSummon();
    // 按住从（下 1，前 1）拖到（下 1，前 4）：刷选 4 格
    const a = await range.getByRole('gridcell', { name: '下方第 1 行，前方第 1 格' }).boundingBox();
    const b = await range.getByRole('gridcell', { name: '下方第 1 行，前方第 4 格' }).boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
    await range.getByText(/共 5 格/).waitFor();
    await settledSummon();
    assert.deepEqual(await saved(), { cells: [[-1, 1], [1, 1], [1, 2], [1, 3], [1, 4]], far: [] });
    await range.getByRole('button', { name: '用攻击方式的默认范围' }).click();
    await range.getByText('当前使用攻击方式的默认范围').waitFor();
    assert.equal(await saved(), null);

    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    await page.getByRole('button', { name: '删除这个新盟约' }).waitFor();
    const bondName = page.locator('section[data-section="basic"] label.field', { hasText: '名字' }).locator('input');
    await bondName.fill('拉特兰');
    await bondName.press('Tab');
    for (const n of ['3', '6']) {
      await page.getByPlaceholder('人数').fill(n);
      await page.getByRole('button', { name: '添加一档' }).click();
      await page.locator('section[data-section="basic"] .chip', { hasText: `${n} 人` }).waitFor();
    }
    const factions = page.locator('select', { has: page.locator('option', { hasText: '按势力添加…' }) });
    const labels = await factions.locator('option').allTextContents();
    const lateran = labels.findIndex((l) => l.startsWith('拉特兰'));
    await factions.selectOption({ index: lateran > 0 ? lateran : 1 });
    await page.getByRole('button', { name: '全部加入' }).click();
    await page.locator('section[data-section="members"] h3', { hasText: /成员（[1-9]/ }).waitFor();
    // 放回商店的干员也计入：可以凑齐 6 人
    const list = await t.api('GET', 'list?kind=bond');
    const bond = await t.api('GET', `newbond?key=${list.rows.find((r) => r.id.startsWith('new:')).id.slice(4)}`);
    assert.ok(bond.bond.members.length >= 6, `拉特兰成员：${bond.bond.members.length}`);
    // 积木：3 人档常驻攻击力 +10%、开启技能时弹药量 +5%（每层再 +1.5%）；6 人档战斗开始时出现冰淇淋机
    const blocks = page.locator('section[data-section="effects"] .bk-editor');
    const palette = blocks.locator('.bk-palette');
    const tab = (name) => palette.locator('.bk-tabs button', { hasText: name }).click();
    const settled = () => page.getByText('正在保存…').waitFor({ state: 'hidden' });
    await palette.locator('.blk', { hasText: /^一直$/ }).click();
    await tab('做什么');
    await palette.locator('.blk', { hasText: '攻击力+10%' }).click();
    await settled();
    await tab('当…时');
    await palette.locator('.blk', { hasText: '开启技能时' }).click();
    await tab('做什么');
    await palette.locator('.blk', { hasText: '获得的弹药量' }).click();
    await settled();
    const ammo = blocks.locator('.bk-stack').nth(1).locator('.blk-act').first();
    await ammo.locator('.bk-more').click();
    await ammo.getByLabel('受层数影响').check();
    await settled();
    const add = ammo.locator('.bk-pop').getByLabel('每次加多少');
    await add.fill('1.5');
    await add.press('Tab');
    await settled();
    await blocks.locator('.bk-read', { hasText: /获得的弹药量\+5%，【拉特兰】每有1层再\+1\.5%/ }).waitFor();
    await tab('当…时');
    await palette.locator('.blk', { hasText: '战斗开始时' }).click();
    await blocks.locator('.bk-stack').nth(2).getByLabel('第几档').selectOption('2');
    await settled();
    await tab('做什么');
    await palette.locator('.blk', { hasText: '场上出现' }).click();
    await settled();
    const pick = blocks.locator('.bk-stack').nth(2).getByLabel('召唤物');
    if ((await pick.inputValue()) === '') await pick.selectOption({ label: '冰淇淋机' });
    await settled();
    await page.locator('pre.desc-preview', { hasText: /场上出现“冰淇淋机”/ }).waitFor();

    await page.getByRole('button', { name: '导出和试玩' }).click();
    await page.getByText(/导出成功，原版检查通过|没有导出|未通过原版检查/).first().waitFor({ timeout: 120_000 });
    const panel = await page.locator('.panel').last().innerText();
    const state = await t.api('GET', 'state');
    pluginDir = path.join(GAME, 'plugins', state.project.pluginId);
    assert.match(panel, /导出成功，原版检查通过/, panel);
    assert.doesNotMatch(panel, /尚未填写作者/);
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
    assert.equal(manifest.class, 'script');
    assert.deepEqual(manifest.authors, ['ui-test']);
    assert.ok(fs.existsSync(path.join(pluginDir, 'sim', 'index.js')));
    assert.deepEqual(t.errors, []);
  } finally {
    if (pluginDir && path.basename(pluginDir).startsWith('edit-')) fs.rmSync(pluginDir, { recursive: true, force: true });
    await t.close();
  }
});
