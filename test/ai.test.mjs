// AI 辅助：出题、读回答、检查、待批准区、OpenAI 兼容接口。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { rulesDoc, bondTask, taskPackage, parseReply, checkReply, applyProposal, proposalLines } from '../src/core/ai.js';
import { addBond, updateBond, normalizeBond, checkBond, EFFECT_KINDS, BOND_STATS } from '../src/core/bonds.js';
import { newProject } from '../src/core/project.js';
import { chatComplete, checkBaseUrl } from '../src/server/ai.js';
import { createEditor } from '../src/server/app.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));
let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-ai-test-'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const checkCtx = {
  chess: { a1: { charId: 'char_a', isDiy: false }, b1: { charId: 'char_b', isDiy: false } },
  diy: { char_c: { name: '丙' }, char_d: { name: '丁' } },
  units: { char_c: {} },
  items: { item_x: { name: '短剑' } },
  officialNames: new Set(['测试盟约']),
};

const bond = normalizeBond({ key: 'b1', name: '新拉特兰', thresholds: [3, 6], members: ['char_a', 'char_b'], diyMembers: ['char_c', 'char_d'], effects: [] });

const GOOD = `好的，下面是方案：
\`\`\`json
{
  "summary": "3 人加攻击，6 人放冰淇淋机并刮寒风",
  "effects": [
    { "at": 3, "kind": "stat", "stat": "atkPct", "value": 0.15 },
    { "at": 6, "kind": "summon", "summon": "ice", "count": 1 },
    { "at": 6, "kind": "coldWind", "interval": 8, "duration": 2 }
  ],
  "summons": [
    { "id": "ice", "name": "冰淇淋机", "style": "wall", "stats": { "maxHp": 4000, "def": 300, "res": 20, "blockCnt": 2, "bat": 1.2 } }
  ],
  "unsupported": ["「冰淇淋机给周围干员回血」：编辑器做不到治疗"],
  "balance": ["6 人档只有 4 名成员能凑，正常对局达不到", "3 人档 +15% 攻击和官方炎盟约接近，可以保留"]
}
\`\`\``;

test('规则背景：列出所有效果和属性，以及回答格式', () => {
  const doc = rulesDoc();
  for (const k of Object.keys(EFFECT_KINDS)) assert.match(doc, new RegExp(`\`${k}\``));
  for (const k of Object.keys(BOND_STATS)) assert.match(doc, new RegExp(`\`${k}\``));
  assert.match(doc, /```json/);
  assert.match(doc, /4 个「自选」位/);
});

test('任务：成员、最多能凑的人数、用户写的话', () => {
  const task = bondTask({
    bond,
    text: '3人：攻击提升\n6人：冰淇淋机',
    shop: [{ charId: 'char_a', name: '空弦', tier: 3 }, { charId: 'char_b', name: '蕾缪安', tier: 6 }],
    diy: [{ charId: 'char_c', name: '莫斯提马', hasTraitData: true }, { charId: 'char_d', name: '丁', hasTraitData: false }],
    summons: [],
    items: [{ id: 'item_x', name: '短剑', tier: 1 }],
    officialBonds: [{ name: '炎', thresholds: [3, 6], desc: '【炎】干员攻击力提升' }],
    warnings: ['一名玩家最多凑出 4 名不同成员，6 人档凑不齐。'],
  });
  assert.match(task, /空弦（3 阶）、蕾缪安（6 阶）/);
  assert.match(task, /丁（拿不到属性提升）/);
  assert.match(task, /最多能凑出 4 名/);
  assert.match(task, /6 人档凑不齐/);
  assert.match(task, /item_x：短剑（1 阶）/);
  assert.match(task, /炎（3\/6）/);
  assert.match(task, /"""\n3人：攻击提升\n6人：冰淇淋机\n"""/);
  assert.ok(taskPackage(task).startsWith('# 卫戍协议编辑器'));
});

test('读回答：代码块、裸 JSON、坏 JSON、没有 JSON', () => {
  assert.equal(parseReply(GOOD).data.effects.length, 3);
  assert.equal(parseReply('前言 {"effects": [], "balance": ["x"]} 后记').data.balance[0], 'x');
  assert.match(parseReply('```json\n{"effects": [\n```').error, /格式不对/);
  assert.match(parseReply('我做不到').error, /找不到 JSON/);
  assert.match(parseReply('  ').error, /空的/);
});

test('检查：好的回答变成提案，人数换成档位，新召唤物用引用', () => {
  const { problems, proposal } = checkReply(parseReply(GOOD).data, { bond, summons: [], checkCtx });
  assert.deepEqual(problems, []);
  assert.deepEqual(proposal.effects.map((e) => [e.tier, e.kind]), [[1, 'stat'], [2, 'summon'], [2, 'coldWind']]);
  assert.equal(proposal.effects[1].newSummon, 'ice');
  assert.equal(proposal.summons[0].stats.atk, 0);
  assert.equal(proposal.summons[0].stats.maxHp, 4000);
  assert.equal(proposal.unsupported.length, 1);
  assert.equal(proposal.balance.length, 2);
  // 编辑器自己的提醒：6 人档凑不齐（商店 2 + 自选 2）
  assert.ok(proposal.editorNotes.some((n) => n.section === 'members' && /凑不齐/.test(n.message)));
  const lines = proposalLines(proposal, bond);
  assert.deepEqual(lines.map((l) => l.at), [3, 6, 6]);
  assert.match(lines[1].text, /冰淇淋机（新建）/);
});

test('检查：做不到的种类、不存在的档位、超范围、没有平衡说明、找不到的召唤物', () => {
  const data = {
    effects: [
      { at: 3, kind: 'heal', value: 1 },
      { at: 5, kind: 'funds', value: 2 },
      { at: 3, kind: 'stat', stat: 'atkPct', value: 9 },
      { at: 6, kind: 'summon', summon: 'nope', count: 1 },
      { at: 6, kind: 'funds', value: 0.5 },
    ],
    summons: [{ id: 'Bad-Id', name: 'x', style: 'wall' }, { id: 'ok', name: '', style: 'laser', stats: { maxHp: 999999 } }],
  };
  const { problems } = checkReply(data, { bond, summons: [], checkCtx });
  const text = problems.join('\n');
  assert.match(text, /「heal」编辑器做不到/);
  assert.match(text, /5 人档/);
  assert.match(text, /攻击力的提升要在 0 到 500% 之间/);
  assert.match(text, /召唤物「nope」不存在/);
  assert.match(text, /1 到 99 的整数/);
  assert.match(text, /没有平衡说明/);
  assert.match(text, /id「Bad-Id」不对/);
  assert.match(text, /攻击方式「laser」不认识/);
  assert.match(text, /生命上限 999999 超出了/);
  assert.match(text, /没有名字/);
  assert.match(checkReply({ balance: ['x'] }, { bond, summons: [], checkCtx }).problems.join(), /没有 effects/);
});

test('接受提案：新建召唤物、替换盟约的效果；盟约删掉后不能接受', () => {
  let p = newProject({ id: 'p1', name: 't', pluginId: 'my-plugin', gameVersion: 'v' });
  const added = addBond(p, {});
  p = updateBond(added.project, added.bond.key, { thresholds: [3, 6], members: ['char_a'], effects: [{ id: 'old', tier: 1, kind: 'funds', value: 1 }] });
  const b = p.bonds[0];
  const { proposal } = checkReply(parseReply(GOOD).data, { bond: b, summons: [], checkCtx });
  const next = applyProposal(p, proposal);
  assert.equal(next.summons.length, 1);
  assert.equal(next.summons[0].name, '冰淇淋机');
  // 接受后存成积木（编辑界面是积木）
  const rules = next.bonds[0].rules;
  assert.deepEqual(next.bonds[0].effects, []);
  assert.deepEqual(rules.map((r) => r.do[0].t), ['buff', 'summon', 'wind']);
  assert.equal(rules[1].do[0].token, next.summons[0].key);
  assert.equal(JSON.stringify(rules).includes('newSummon'), false);
  assert.deepEqual(checkBond(next.bonds[0], { ...checkCtx, summons: next.summons }).problems.filter((x) => x.section === 'effects'), []);
  assert.throws(() => applyProposal({ ...p, bonds: [] }, proposal), /已经删掉/);
});

test('OpenAI 兼容接口：地址、key、回答；出错时说白话', async () => {
  assert.equal(checkBaseUrl('https://api.example.com/v1'), null);
  assert.match(checkBaseUrl('ftp://x'), /http/);
  assert.match(checkBaseUrl('https://u:p@x.com'), /用户名/);
  const calls = [];
  const ok = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'hello' } }] }), { status: 200 });
  };
  assert.equal(await chatComplete({ baseUrl: 'https://api.example.com/v1/', apiKey: 'sk-1', model: 'm', system: 's', user: 'u', fetchImpl: ok }), 'hello');
  assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-1');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.messages.map((m) => m.role), ['system', 'user']);
  assert.equal(body.temperature, undefined);
  // 本机模型不用 key
  await chatComplete({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'm', system: 's', user: 'u', fetchImpl: ok });
  assert.equal(calls[1].init.headers.authorization, undefined);
  const deny = async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 });
  await assert.rejects(chatComplete({ baseUrl: 'https://x/v1', model: 'm', system: 's', user: 'u', fetchImpl: deny }), /HTTP 401。key 不对.*Invalid API key/);
  const empty = async () => new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 });
  await assert.rejects(chatComplete({ baseUrl: 'https://x/v1', model: 'm', system: 's', user: 'u', fetchImpl: empty }), /没有返回文字/);
  await assert.rejects(chatComplete({ baseUrl: 'https://x/v1', model: '', system: 's', user: 'u', fetchImpl: ok }), /模型名/);
});

test('接口：任务包 → 粘贴回答 → 待批准 → 接受；直接调用 AI；拒绝', async () => {
  const game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
  // 假的 AI 接口：回答固定的方案
  let asked = null;
  const fakeAi = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    asked = { auth: req.headers.authorization, body: JSON.parse(body) };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: GOOD } }] }));
  });
  await new Promise((r) => fakeAi.listen(0, '127.0.0.1', r));
  const editor = await createEditor({ dataDir: path.join(tmp, 'data'), gameDir: game, port: 0 });
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  try {
    await call('POST', 'projects', { name: 'AI', gameVersion: 'demo@B' });
    const { view } = await call('POST', 'newbond', {});
    const key = view.bond.key;
    await call('POST', 'newbond/update', { key, patch: { name: '新拉特兰', members: ['char_a'], diyMembers: ['char_c'] } });

    const task = await call('POST', 'ai/task', { key, text: '3人：加攻击\n6人：冰淇淋机' });
    assert.match(task.package, /# 卫戍协议编辑器/);
    assert.match(task.package, /3人：加攻击/);
    assert.match(task.package, /官方盟约参考/);
    assert.equal((await call('GET', `newbond?key=${key}`)).bond.intent, '3人：加攻击\n6人：冰淇淋机');

    const bad = await call('POST', 'ai/reply', { key, reply: '{"effects": []}' });
    assert.equal(bad.ok, false);
    assert.match(bad.problems.join(), /平衡说明/);
    assert.equal(bad.state.project.pending, 0);

    const good = await call('POST', 'ai/reply', { key, reply: GOOD });
    assert.equal(good.ok, true);
    assert.equal(good.state.project.pending, 1);
    assert.equal(good.proposal.bondName, '新拉特兰');
    assert.deepEqual(good.proposal.lines.map((l) => l.at), [3, 6, 6]);

    const accepted = await call('POST', 'proposals/accept', { id: good.proposal.id });
    assert.equal(accepted.state.project.pending, 0);
    assert.equal(accepted.rows[0].status, 'accepted');
    const after = await call('GET', `newbond?key=${key}`);
    assert.deepEqual(after.bond.rules.map((r) => r.do[0].t), ['buff', 'summon', 'wind']);
    assert.equal(after.summons[0].name, '冰淇淋机');
    await assert.rejects(call('POST', 'proposals/accept', { id: good.proposal.id }), (e) => e.status === 404);

    // 直接调用（用户自己的接口）
    await assert.rejects(call('POST', 'ai/run', { key, text: 'x' }), /接口地址/);
    const settings = await call('POST', 'ai/settings', { baseUrl: `http://127.0.0.1:${fakeAi.address().port}/v1`, model: 'test-model', apiKey: 'sk-secret' });
    assert.equal(settings.hasKey, true);
    assert.equal(JSON.stringify(await call('GET', 'ai')).includes('sk-secret'), false);
    const ran = await call('POST', 'ai/run', { key, text: '6人：冰淇淋机' });
    assert.equal(ran.ok, true);
    assert.equal(ran.proposal.model, 'test-model');
    assert.equal(asked.auth, 'Bearer sk-secret');
    assert.equal(asked.body.model, 'test-model');
    assert.match(asked.body.messages[0].content, /# 卫戍协议编辑器/);
    assert.match(asked.body.messages[1].content, /6人：冰淇淋机/);

    const rejected = await call('POST', 'proposals/reject', { id: ran.proposal.id });
    assert.equal(rejected.rows[0].status, 'rejected');
    assert.equal(rejected.state.project.pending, 0);
    assert.equal((await call('GET', 'proposals')).rows.length, 2);
  } finally {
    await editor.close();
    await new Promise((r) => fakeAi.close(r));
  }
});
