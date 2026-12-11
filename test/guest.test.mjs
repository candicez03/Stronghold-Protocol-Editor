// 房客页：朋友从开房链接的 /editor/ 查看工程、提交建议；建议进入房主的“待批准”。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { GuestDesk, GUEST_LIMITS, cleanText } from '../src/server/guest.js';
import { Gateway } from '../src/server/gateway.js';
import { shareText, guestUrl } from '../src/core/hosting.js';
import { createEditor } from '../src/server/app.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));
let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-guest-test-'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** 一个只响应 /editor 的小型服务器，用于单独测试 GuestDesk。 */
async function deskServer(o = {}) {
  const got = [];
  let open = o.open ?? true;
  let clock = 1_000_000;
  const desk = new GuestDesk({
    enabled: () => open,
    view: () => ({ id: 'p1', name: '测试工程', bonds: [], summons: [], changes: [] }),
    suggest: (input) => {
      got.push(input);
      return { id: `g${String(got.length).padStart(6, '0')}` };
    },
    statuses: (ids) => Object.fromEntries(ids.map((id) => [id, 'pending'])),
    image: (key) => (key === 's1' ? Buffer.from('png') : null),
    pendingCount: () => o.pending ?? 0,
    now: () => clock,
  });
  const server = http.createServer(async (req, res) => {
    if (!(await desk.route(req, res, 'lan', req.headers['x-test-ip'] ?? '1.1.1.1'))) {
      res.writeHead(418);
      res.end('game');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    got,
    setOpen: (v) => (open = v),
    tick: (ms) => (clock += ms),
    close: () => new Promise((r) => server.close(r)),
  };
}

const post = (base, body, headers = {}) =>
  fetch(`${base}/editor/api/suggest`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('清理文字：去掉控制字符和看不见的方向字符，保留换行，截断', () => {
  assert.equal(cleanText('  a\u0000b\r\nc‮d​  ', 10), 'ab\ncd');
  assert.equal(cleanText('一二三四五', 3), '一二三');
  assert.equal(cleanText(null, 5), '');
});

test('房客页：只管 /editor，页面有安全头，关掉时不给看', async () => {
  const s = await deskServer();
  try {
    assert.equal((await fetch(`${s.base}/`)).status, 418);
    assert.equal((await fetch(`${s.base}/editorx`)).status, 418);
    const redirect = await fetch(`${s.base}/editor`, { redirect: 'manual' });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get('location'), '/editor/');
    const page = await fetch(`${s.base}/editor/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await page.text(), /guest\.js/);
    assert.equal((await fetch(`${s.base}/editor/guest.js`)).status, 200);
    assert.equal((await fetch(`${s.base}/editor/../package.json`)).status, 418); // fetch 自己会把 .. 收掉，落到游戏
    assert.equal((await fetch(`${s.base}/editor/nothing`)).status, 404);
    assert.equal((await fetch(`${s.base}/editor/guest.js`, { method: 'DELETE' })).status, 405);

    const view = await (await fetch(`${s.base}/editor/api/view`)).json();
    assert.equal(view.open, true);
    assert.equal(view.project.name, '测试工程');
    assert.equal(view.limits.text, GUEST_LIMITS.text);
    assert.equal((await fetch(`${s.base}/editor/img/summon/s1.png`)).status, 200);
    assert.equal((await fetch(`${s.base}/editor/img/summon/s2.png`)).status, 404);

    s.setOpen(false);
    assert.deepEqual(await (await fetch(`${s.base}/editor/api/view`)).json(), { open: false });
    assert.equal((await fetch(`${s.base}/editor/img/summon/s1.png`)).status, 404);
    const shut = await post(s.base, { name: '小明', text: '好', target: { kind: 'general' } });
    assert.equal(shut.status, 403);
  } finally {
    await s.close();
  }
});

test('提建议：检查称呼、内容、格式、长度和对象；同一个地址提太快会被挡', async () => {
  const s = await deskServer();
  try {
    const ok = await post(s.base, { projectId: 'p1', name: ' 小明\u0000 ', text: '寒风太频繁\r\n改成 15 秒', target: { kind: 'bond', key: 'b1' } });
    assert.equal(ok.status, 200);
    assert.match((await ok.json()).id, /^g/);
    assert.deepEqual(s.got[0], { projectId: 'p1', name: '小明', target: { kind: 'bond', key: 'b1' }, text: '寒风太频繁\n改成 15 秒' });

    assert.equal((await post(s.base, { name: '', text: 'x' })).status, 400);
    assert.equal((await post(s.base, { name: '小明', text: '   ' })).status, 400);
    assert.equal((await post(s.base, { name: '小明', text: 'x', target: { kind: 'file', key: 'a' } })).status, 400);
    assert.equal((await post(s.base, { name: '小明', text: 'x', target: { kind: 'bond', key: '<script>' } })).status, 400);
    assert.equal((await post(s.base, '{not json')).status, 400);
    // 不接受表单（其他网站可以直接提交的格式）
    const form = await fetch(`${s.base}/editor/api/suggest`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"name":"a","text":"b"}' });
    assert.equal(form.status, 415);
    const huge = await post(s.base, { name: '小明', text: 'x'.repeat(GUEST_LIMITS.body) });
    assert.equal(huge.status, 413);
    assert.equal((await fetch(`${s.base}/editor/api/suggest`)).status, 405);

    // 每分钟 5 条：上面已成功 1 条，再成功 4 条，第 6 条被拦截；其他地址不受影响
    for (let i = 0; i < GUEST_LIMITS.perMinute - 1; i++) assert.equal((await post(s.base, { name: '小明', text: `第 ${i} 条` })).status, 200);
    const limited = await post(s.base, { name: '小明', text: '又一条' });
    assert.equal(limited.status, 429);
    assert.match((await limited.json()).error, /一分钟/);
    assert.equal((await post(s.base, { name: '小红', text: '我也提' }, { 'x-test-ip': '2.2.2.2' })).status, 200);
    s.tick(61_000);
    assert.equal((await post(s.base, { name: '小明', text: '过了一分钟' })).status, 200);

    const st = await (await fetch(`${s.base}/editor/api/status?ids=g000001,bad,g000002`)).json();
    assert.deepEqual(st.statuses, { g000001: 'pending', g000002: 'pending' });
  } finally {
    await s.close();
  }
});

test('待处理的朋友建议太多时先不收', async () => {
  const s = await deskServer({ pending: GUEST_LIMITS.pending });
  try {
    const res = await post(s.base, { name: '小明', text: 'x' });
    assert.equal(res.status, 429);
    assert.match((await res.json()).error, /过多/);
  } finally {
    await s.close();
  }
});

test('经过网关：/editor 的 POST 能到房客页，别的 POST 仍然 405，工作室仍然 404', async () => {
  let hits = 0;
  const gameServer = http.createServer((req, res) => {
    hits++;
    res.end('game');
  });
  await new Promise((r) => gameServer.listen(0, '127.0.0.1', r));
  const seen = [];
  const desk = new GuestDesk({
    enabled: () => true,
    view: () => null,
    suggest: (input) => {
      seen.push(input);
      return { id: 'g000001' };
    },
    statuses: () => ({}),
    image: () => null,
    pendingCount: () => 0,
  });
  const gw = new Gateway({ gamePort: gameServer.address().port, route: (req, res, entrance, ip) => desk.route(req, res, entrance, ip) });
  const port = await gw.listen('lan', { host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await post(base, { name: '小明', text: '好玩', target: { kind: 'general' } }, { 'x-forwarded-for': '9.9.9.9' })).status, 200);
    assert.equal(seen.length, 1);
    assert.equal((await fetch(`${base}/editor/`)).status, 200);
    assert.equal(hits, 0);
    assert.equal((await fetch(`${base}/api/x`, { method: 'POST', body: '{}' })).status, 405);
    assert.equal((await fetch(`${base}/studio/`)).status, 404);
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal(hits, 1);
  } finally {
    await gw.closeAll();
    await new Promise((r) => gameServer.close(r));
  }
});

test('分享文字：打开了提建议时带上房客页地址', () => {
  assert.equal(guestUrl('https://a.example.com/'), 'https://a.example.com/editor/');
  assert.equal(guestUrl('http://192.168.1.5:3300'), 'http://192.168.1.5:3300/editor/');
  const open = [{ entrance: 'lan', urls: ['http://192.168.1.5:3300/'] }];
  assert.doesNotMatch(shareText(open), /editor/);
  assert.match(shareText(open, { guests: true }), /http:\/\/192\.168\.1\.5:3300\/editor\//);
});

test('编辑器：朋友看到工程内容、提建议进待批准；房主交给 AI、标记已处理或不采用', async () => {
  const game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
  const editor = await createEditor({ dataDir: path.join(tmp, 'data'), gameDir: game, port: 0 });
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  const port = await editor.room.gateway.listen('lan', { host: '127.0.0.1', port: 0 });
  const guest = `http://127.0.0.1:${port}/editor`;
  try {
    await call('POST', 'projects', { name: '朋友来看', gameVersion: 'demo@B' });
    const { view } = await call('POST', 'newbond', {});
    const key = view.bond.key;
    await call('POST', 'newbond/update', { key, patch: { name: '新拉特兰', thresholds: [3, 6], members: ['char_a'], diyMembers: ['char_c'], effects: [{ tier: 1, kind: 'stat', stat: 'atkPct', value: 0.15 }] } });
    const { view: sv } = await call('POST', 'newsummon', {});
    const png = fs.readFileSync(new URL('./fixtures/icon.png', import.meta.url)).toString('base64');
    await call('POST', 'newsummon/update', { key: sv.summon.key, patch: { name: '冰淇淋机', look: { png } } });

    // 房主未开启时朋友无法查看
    assert.deepEqual(await (await fetch(`${guest}/api/view`)).json(), { open: false });
    const room = await call('POST', 'room/guests', { on: true });
    assert.equal(room.guests, true);

    const v = await (await fetch(`${guest}/api/view`)).json();
    assert.equal(v.project.name, '朋友来看');
    assert.equal(v.project.bonds[0].name, '新拉特兰');
    assert.deepEqual(v.project.bonds[0].thresholds, [3, 6]);
    assert.match(v.project.bonds[0].desc, /15%/);
    assert.equal(v.project.summons[0].name, '冰淇淋机');
    assert.equal((await fetch(`http://127.0.0.1:${port}${v.project.summons[0].image}`)).status, 200);
    // 提供给朋友的内容中不含插件 id、本机路径、key
    const raw = JSON.stringify(v);
    assert.doesNotMatch(raw, /edit-|pluginId|apiKey/);
    assert.equal(raw.includes(tmp), false);

    const send = (body) => fetch(`${guest}/api/suggest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: v.project.id, ...body }) });
    const r1 = await (await send({ name: '小明', target: { kind: 'bond', key }, text: '6 人档改成 5 人' })).json();
    const r2 = await (await send({ name: '小红', target: { kind: 'summon', key: sv.summon.key }, text: '冰淇淋机太肉了' })).json();
    const r3 = await (await send({ name: '小刚', target: { kind: 'general' }, text: '很好玩' })).json();
    assert.ok(r1.ok && r2.ok && r3.ok);
    const stale = await send({ projectId: 'other', name: '小明', text: 'x' });
    assert.equal(stale.status, 409);
    const gone = await send({ name: '小明', target: { kind: 'bond', key: 'zz9' }, text: 'x' });
    assert.equal(gone.status, 409);

    assert.equal((await call('GET', 'proposals/count')).pending, 3);
    const { rows } = await call('GET', 'proposals');
    const note = rows.find((r) => r.id === r1.id);
    assert.equal(note.kind, 'note');
    assert.equal(note.from, '小明');
    assert.equal(note.target.label, '新盟约“新拉特兰”');
    assert.equal(note.bondKey, key);
    assert.equal(rows.find((r) => r.id === r2.id).summonKey, sv.summon.key);

    // 交给 AI：建议加入盟约的“用自己的话写效果”
    await call('POST', 'ai/task', { key, text: '3人：加攻击' });
    const toAi = await call('POST', 'proposals/to-ai', { id: r1.id });
    assert.equal(toAi.bondKey, key);
    assert.equal((await call('GET', `newbond?key=${key}`)).bond.intent, '3人：加攻击\n\n朋友“小明”的建议：6 人档改成 5 人');
    await assert.rejects(call('POST', 'proposals/to-ai', { id: r2.id }), (e) => e.status === 400);
    await call('POST', 'proposals/accept', { id: r2.id });
    const last = await call('POST', 'proposals/reject', { id: r3.id });
    assert.equal(last.state.project.pending, 0);
    // 接受建议不会修改工程内容
    assert.equal((await call('GET', `newsummon?key=${sv.summon.key}`)).summon.name, '冰淇淋机');

    const st = await (await fetch(`${guest}/api/status?ids=${[r1.id, r2.id, r3.id].join(',')}`)).json();
    assert.deepEqual(st.statuses, { [r1.id]: 'accepted', [r2.id]: 'accepted', [r3.id]: 'rejected' });
  } finally {
    await editor.close();
  }
});
