// 界面测试：用 Playwright 驱动机器上装好的 Chrome，像用户一样点。没有 Chrome 时跳过。
// 每个测试都检查页面没有报错（脚本异常、控制台错误）。
// 设置 SP_GAME_DIR 时多跑一个完整流程：新召唤物 + 新盟约 → 导出 → 原版检查通过。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditor } from '../src/server/app.js';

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
  await browser?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** 一个编辑器 + 一个浏览器页面。expectErrors：故意触发的 4xx 请求在控制台留下的记录。 */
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
    /** 朋友的浏览器：单独的一套 cookie 和缓存，测试失败时也会关掉 */
    guestPage: async () => {
      const c = await browser.newContext();
      guests.push(c);
      return c.newPage();
    },
    // 浏览器可能已经关了（测试超时后 after 先跑了）：关页面出错也要把编辑器关掉，否则进程退不出
    close: async () => {
      await Promise.allSettled([...guests, context].map((c) => c.close()));
      await editor.close();
    },
  };
}

async function newProject(page, name) {
  await page.getByPlaceholder('我的插件').fill(name);
  await page.getByRole('button', { name: '新建工程' }).click();
  await page.getByText('编辑器版本').waitFor();
}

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

test('工程设置：作者、许可证、反馈地址；错误的地址提示；导出提醒没填作者能跳过去', { skip }, async () => {
  const t = await open('settings');
  const { page } = t;
  try {
    await newProject(page, '设置测试');
    await page.getByRole('button', { name: '工程设置' }).click();
    await page.getByPlaceholder('你的网名或 GitHub 账号').fill('小明，xiaohong');
    await page.getByPlaceholder('https://…（可以不填）').fill('ftp://x');
    await page.getByRole('button', { name: '保存' }).click();
    await page.locator('.settings .error').getByText(/http/).waitFor();
    await page.getByPlaceholder('https://…（可以不填）').fill('https://example.com/me');
    await page.getByRole('button', { name: '保存' }).click();
    await page.getByText('已保存').waitFor();
    const state = await t.api('GET', 'state');
    assert.deepEqual(state.project.authors, ['小明', 'xiaohong']);
    assert.equal(state.project.license, 'CC-BY-4.0');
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
    await page.locator('h3', { hasText: '怎么出场' }).waitFor();
    const name = page.locator('section[data-section="basic"] label.field', { hasText: '名字' }).locator('input');
    await name.fill('冰淇淋机');
    await name.press('Tab');
    await page.locator('input[type=file]').setInputFiles(ICON);
    await page.getByText('上传的图片').first().waitFor();

    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    await page.getByRole('button', { name: '删除这个新盟约' }).waitFor();
    const bondName = page.locator('section[data-section="basic"] label.field', { hasText: '名字' }).locator('input');
    await bondName.fill('拉特兰');
    await bondName.press('Tab');
    for (const n of ['2', '3']) {
      await page.getByPlaceholder('人数').fill(n);
      await page.getByRole('button', { name: '添加一档' }).click();
      await page.locator('h4', { hasText: `${n} 人时` }).waitFor();
    }
    // 成员：按势力加，没有势力时搜索第一个干员
    const factions = page.locator('select', { has: page.locator('option', { hasText: '按势力添加…' }) });
    const options = await factions.locator('option').allTextContents();
    if (options.length > 1) {
      await factions.selectOption({ index: 1 });
      await page.getByRole('button', { name: '全部加入' }).click();
    }
    await page.locator('section[data-section="members"] h3', { hasText: /成员（[1-9]/ }).waitFor();
    // 2 人档：战斗开始时出现冰淇淋机
    const tier = page.locator('.tier', { hasText: '2 人时' });
    await tier.locator('select', { has: page.locator('option', { hasText: '＋ 添加效果…' }) }).selectOption({ label: '战斗开始时出现召唤物' });
    const pick = tier.locator('select', { has: page.locator('option', { hasText: '冰淇淋机' }) });
    if ((await pick.inputValue()) === '') await pick.selectOption({ label: '冰淇淋机' });
    await page.getByText(/战斗开始时出现「冰淇淋机」/).first().waitFor();
    const state = await t.api('GET', 'state');
    assert.equal(state.project.changes, 2, '一个新盟约 + 一个新召唤物');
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
    await page.getByRole('button', { name: '插件…' }).click();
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
    // 朋友走开房入口：直接在网关上开一个本机端口（不经过真的隧道）
    const port = await editor.room.gateway.listen('cloudflare', { host: '127.0.0.1' });
    const friend = await t.guestPage();
    const friendErrors = [];
    friend.on('pageerror', (e) => friendErrors.push(e.message));
    await friend.goto(`http://127.0.0.1:${port}/editor/`);
    await friend.locator('#guest-name').fill('小红');
    await friend.locator('textarea').last().fill('6 人档太难凑了，改成 5 人');
    await friend.getByRole('button', { name: '提交' }).last().click();
    await friend.getByText('等房主处理').waitFor();

    // 房主切回编辑器：切回来时马上查有没有新建议（不用等 8 秒一轮）
    await page.bringToFront();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByRole('button', { name: /待批准\s*1/ }).waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: /待批准/ }).click();
    await page.getByText('6 人档太难凑了').waitFor();
    await page.getByRole('button', { name: '标记已处理' }).click();
    await friend.reload();
    await friend.getByText('房主已采纳').waitFor();
    // 关掉以后朋友看不到工程
    await t.api('POST', 'room/guests', { on: false });
    await friend.reload();
    await friend.getByText(/没有开放|关掉|暂时/).first().waitFor();
    assert.deepEqual(friendErrors, []);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('完整流程（真的原版）：新召唤物 + 新盟约 → 导出 → 原版检查通过', { skip: skip || (GAME ? false : '没有设置 SP_GAME_DIR'), timeout: 300_000 }, async () => {
  const t = await open('full', { gameDir: GAME });
  const { page } = t;
  let pluginDir = null;
  try {
    await newProject(page, '界面完整流程');
    await page.getByRole('button', { name: '工程设置' }).click();
    await page.getByPlaceholder('你的网名或 GitHub 账号').fill('ui-test');
    await page.getByRole('button', { name: '保存' }).click();
    await page.getByText('已保存').waitFor();
    await page.locator('.panel header button', { hasText: '✕' }).click();

    await page.getByRole('button', { name: '召唤物', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建召唤物' }).click();
    await page.locator('h3', { hasText: '怎么出场' }).waitFor();
    const name = page.locator('section[data-section="basic"] label.field', { hasText: '名字' }).locator('input');
    await name.fill('冰淇淋机');
    await name.press('Tab');
    await page.locator('input[type=file]').setInputFiles(ICON);
    await page.getByText('上传的图片').first().waitFor();

    await page.getByRole('button', { name: '盟约', exact: true }).click();
    await page.getByRole('button', { name: '＋ 新建盟约' }).click();
    await page.getByRole('button', { name: '删除这个新盟约' }).waitFor();
    const bondName = page.locator('section[data-section="basic"] label.field', { hasText: '名字' }).locator('input');
    await bondName.fill('拉特兰');
    await bondName.press('Tab');
    for (const n of ['3', '6']) {
      await page.getByPlaceholder('人数').fill(n);
      await page.getByRole('button', { name: '添加一档' }).click();
      await page.locator('h4', { hasText: `${n} 人时` }).waitFor();
    }
    const factions = page.locator('select', { has: page.locator('option', { hasText: '按势力添加…' }) });
    const labels = await factions.locator('option').allTextContents();
    const lateran = labels.findIndex((l) => l.startsWith('拉特兰'));
    await factions.selectOption({ index: lateran > 0 ? lateran : 1 });
    await page.getByRole('button', { name: '全部加入' }).click();
    await page.locator('section[data-section="members"] h3', { hasText: /成员（[1-9]/ }).waitFor();
    const t3 = page.locator('.tier', { hasText: '3 人时' });
    await t3.locator('select', { has: page.locator('option', { hasText: '＋ 添加效果…' }) }).selectOption({ label: '成员属性提升' });
    const t6 = page.locator('.tier', { hasText: '6 人时' });
    await t6.locator('select', { has: page.locator('option', { hasText: '＋ 添加效果…' }) }).selectOption({ label: '战斗开始时出现召唤物' });
    const pick = t6.locator('select', { has: page.locator('option', { hasText: '冰淇淋机' }) });
    if ((await pick.inputValue()) === '') await pick.selectOption({ label: '冰淇淋机' });
    await page.getByText(/战斗开始时出现「冰淇淋机」/).first().waitFor();

    await page.getByRole('button', { name: '导出到游戏' }).click();
    await page.getByText(/导出成功，原版检查通过|没有导出|原版检查没有通过/).first().waitFor({ timeout: 120_000 });
    const panel = await page.locator('.panel').last().innerText();
    const state = await t.api('GET', 'state');
    pluginDir = path.join(GAME, 'plugins', state.project.pluginId);
    assert.match(panel, /导出成功，原版检查通过/, panel);
    assert.doesNotMatch(panel, /还没有填作者/);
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
