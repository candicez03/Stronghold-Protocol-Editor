// AI 辅助：生成任务、读取回答、检查、待批准区、OpenAI 兼容接口。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { rulesDoc, bondTask, taskPackage, parseReply, checkReply, applyProposal, proposalLines,
  THREAD_LIMITS, cleanThread, replyProse, threadView, followupText, extendThread, threadMessages, followupPackage } from '../src/core/ai.js';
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
  "unsupported": ["“冰淇淋机给周围干员回血”：编辑器做不到治疗"],
  "balance": ["6 人档只有 4 名成员能凑，正常对局达不到", "3 人档 +15% 攻击和官方炎盟约接近，可以保留"]
}
\`\`\``;

test('规则背景：列出所有效果和属性，以及回答格式', () => {
  const doc = rulesDoc();
  for (const k of Object.keys(EFFECT_KINDS)) assert.match(doc, new RegExp(`\`${k}\``));
  for (const k of Object.keys(BOND_STATS)) assert.match(doc, new RegExp(`\`${k}\``));
  assert.match(doc, /```json/);
  assert.match(doc, /4 个“自选”位/);
});

test('规则背景写清召唤物的位置和弹药条：测试用例“最左边中间两排”“技能外填充的弹药留到下次”都能做到', async () => {
  const { blocksDoc } = await import('../src/core/rules/aiBlocks.js');
  for (const doc of [rulesDoc(), blocksDoc()]) assert.match(doc, /地图最左侧[^`]*2 个时在中间两排/);
  const doc = rulesDoc();
  assert.match(doc, /与技力条分开的弹药条/);
  assert.match(doc, /下次开启时与装填的弹药叠加/);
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
    warnings: ['一名玩家最多凑齐 4 名不同成员，6 人档无法凑齐。'],
  });
  assert.match(task, /空弦（3 阶）、蕾缪安（6 阶）/);
  assert.match(task, /丁（拿不到属性提升）/);
  assert.match(task, /最多能凑出 4 名/);
  assert.match(task, /6 人档无法凑齐/);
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
  // 编辑器自身的提醒：6 人档人数不足（商店 2 + 自选 2）
  assert.ok(proposal.editorNotes.some((n) => n.section === 'members' && /无法凑齐/.test(n.message)));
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
  assert.match(text, /“heal”编辑器做不到/);
  assert.match(text, /5 人档/);
  assert.match(text, /攻击力的提升必须在 0 到 500% 之间/);
  assert.match(text, /召唤物“nope”不存在/);
  assert.match(text, /1 到 99 的整数/);
  assert.match(text, /没有平衡说明/);
  assert.match(text, /id“Bad-Id”不对/);
  assert.match(text, /攻击方式“laser”不认识/);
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
  // 接受后保存为积木（编辑界面使用积木）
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
  // 本机模型不需要 key
  await chatComplete({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'm', system: 's', user: 'u', fetchImpl: ok });
  assert.equal(calls[1].init.headers.authorization, undefined);
  const deny = async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 });
  await assert.rejects(chatComplete({ baseUrl: 'https://x/v1', model: 'm', system: 's', user: 'u', fetchImpl: deny }), /HTTP 401。key 不正确.*Invalid API key/);
  const empty = async () => new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 });
  await assert.rejects(chatComplete({ baseUrl: 'https://x/v1', model: 'm', system: 's', user: 'u', fetchImpl: empty }), /没有返回文字/);
  await assert.rejects(chatComplete({ baseUrl: 'https://x/v1', model: '', system: 's', user: 'u', fetchImpl: ok }), /模型名/);
});

test('接口：任务包 → 粘贴回答 → 待批准 → 接受；直接调用 AI；拒绝', async () => {
  const game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
  // 模拟的 AI 接口：返回固定的方案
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

test('讨论：整理讨论、追问的话、直接调用的消息、复制的完整版', () => {
  assert.equal(cleanThread([]), null);
  assert.equal(cleanThread([{ role: 'user', content: 'x' }]), null, '要从 AI 开始');
  assert.equal(cleanThread([{ role: 'assistant', content: 'a' }, { role: 'assistant', content: 'b' }]), null, '要一来一回');
  const long = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: `m${i}` }));
  const t = cleanThread(long);
  assert.ok(t.length <= THREAD_LIMITS.messages);
  assert.equal(t[0].content, 'm0', '留下 AI 的第一个回答');
  assert.equal(t.at(-1).content, 'm20');
  t.forEach((m, i) => assert.equal(m.role, i % 2 ? 'user' : 'assistant'));

  assert.equal(replyProse(GOOD), '好的，下面是方案：');
  assert.deepEqual(threadView([{ role: 'assistant', content: GOOD }, { role: 'user', content: '6 人档太强' }, { role: 'assistant', content: '因为召唤物血量高。' }]),
    [{ who: 'ai', text: '好的，下面是方案：', plan: true }, { who: 'me', text: '6 人档太强' }, { who: 'ai', text: '因为召唤物血量高。', plan: false }]);

  const f = followupText('6 人档太强', { kind: 'bond', last: GOOD });
  assert.match(f, /上一版/);
  assert.match(f, /"kind": "summon"/);
  assert.match(f, /6 人档太强/);
  assert.match(f, /完整/);
  assert.doesNotMatch(followupText('为什么', { kind: 'blocks', last: '只是说话' }), /上一版/);

  const thread = extendThread(extendThread(null, '', GOOD), '为什么 6 人档要放冰淇淋机？', '因为好玩。');
  assert.deepEqual(thread.map((m) => m.role), ['assistant', 'user', 'assistant']);
  const msgs = threadMessages('任务', thread, '那改成加防御', 'bond');
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.equal(msgs[0].content, '任务');
  assert.match(msgs[2].content, /为什么 6 人档/);
  assert.match(msgs[4].content, /那改成加防御/);
  assert.match(msgs[4].content, /上一版/, '最后一版方案是第一个回答里的');

  const short = followupPackage({ doc: '规则', task: '任务', thread, feedback: '那改成加防御', kind: 'bond' });
  assert.doesNotMatch(short, /^规则/);
  assert.doesNotMatch(short, /任务/);
  const full = followupPackage({ doc: '规则', task: '任务', thread, feedback: '那改成加防御', kind: 'bond', full: true });
  assert.match(full, /^规则\n\n任务/);
  assert.match(full, /之前作者说过的意见[\s\S]*为什么 6 人档/);
});

test('接口：方案卡片上接着讨论：AI 只说话 → 记在方案上；给新方案 → 旧的标成已改；没成方案时浏览器带着讨论接着说；积木也能接着说', async () => {
  const game = path.join(tmp, 'game-talk');
  fs.cpSync(FIXTURE, game, { recursive: true });
  const answers = [];
  const asked = [];
  const fakeAi = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    asked.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: answers.shift() } }] }));
  });
  await new Promise((r) => fakeAi.listen(0, '127.0.0.1', r));
  const editor = await createEditor({ dataDir: path.join(tmp, 'data-talk'), gameDir: game, port: 0 });
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  try {
    await call('POST', 'projects', { name: 'AI 讨论', gameVersion: 'demo@B' });
    const { view } = await call('POST', 'newbond', {});
    const key = view.bond.key;
    await call('POST', 'newbond/update', { key, patch: { name: '新拉特兰', members: ['char_a'], diyMembers: ['char_c'] } });
    await call('POST', 'ai/task', { key, text: '3人：加攻击\n6人：冰淇淋机' });
    const first = await call('POST', 'ai/reply', { key, reply: GOOD });
    const id = first.proposal.id;
    assert.deepEqual(first.proposal.discussion, [{ who: 'ai', text: '好的，下面是方案：', plan: true }]);

    // 复制追问：简短版只有本次的话和上一版；完整版带上规则和任务
    const short = await call('POST', 'ai/talk/task', { key, id, feedback: '6 人档太强了' });
    assert.match(short.package, /6 人档太强了/);
    assert.match(short.package, /上一版/);
    assert.doesNotMatch(short.package, /# 卫戍协议编辑器/);
    const full = await call('POST', 'ai/talk/task', { key, id, feedback: '6 人档太强了', full: true });
    assert.match(full.package, /# 卫戍协议编辑器[\s\S]*3人：加攻击[\s\S]*6 人档太强了/);
    await assert.rejects(call('POST', 'ai/talk/task', { key, id, feedback: '  ' }), /请先填写要发给 AI 的内容/);

    // 粘贴回来的只是对话：记录在方案上，方案仍待批准
    const said = await call('POST', 'ai/reply', { key, id, feedback: '为什么 6 人档要冰淇淋机？', reply: '因为冰淇淋机能挡住敌人。' });
    assert.equal(said.ok, false);
    assert.equal(said.talk, '因为冰淇淋机能挡住敌人。');
    assert.equal(said.proposal.id, id);
    assert.equal(said.proposal.status, 'pending');
    assert.deepEqual(said.proposal.discussion.map((m) => m.who), ['ai', 'me', 'ai']);

    // 直接询问：发送整段对话；回答为新方案 → 旧方案标记为已改成新方案
    await call('POST', 'ai/settings', { baseUrl: `http://127.0.0.1:${fakeAi.address().port}/v1`, model: 'test-model', apiKey: '' });
    answers.push(GOOD.replace('"value": 0.15', '"value": 0.1').replace('好的，下面是方案：', '把 3 人档降到 10%。'));
    const ran = await call('POST', 'ai/talk/run', { key, id, feedback: '3 人档也降一点' });
    assert.equal(ran.ok, true);
    assert.deepEqual(asked[0].messages.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'user']);
    assert.match(asked[0].messages[1].content, /3人：加攻击/);
    assert.match(asked[0].messages[3].content, /为什么 6 人档要冰淇淋机/);
    assert.match(asked[0].messages[5].content, /3 人档也降一点/);
    assert.notEqual(ran.proposal.id, id);
    assert.equal(ran.proposal.discussion.length, 5);
    assert.equal(ran.proposal.discussion.at(-1).text, '把 3 人档降到 10%。');
    const old = ran.rows.find((r) => r.id === id);
    assert.equal(old.status, 'replaced');
    assert.equal(old.replacedBy, ran.proposal.id);
    assert.equal(ran.state.project.pending, 1);
    await assert.rejects(call('POST', 'ai/talk/run', { key, id, feedback: 'x' }), (e) => e.status === 404);

    // 新方案未通过检查：方案不变，记录讨论
    answers.push('```json\n{"effects": [{"at": 4, "kind": "stat", "stat": "atkPct", "value": 0.1}]}\n```');
    const bad = await call('POST', 'ai/talk/run', { key, id: ran.proposal.id, feedback: '再改改' });
    assert.equal(bad.ok, false);
    assert.match(bad.problems.join(), /4 人档/);
    assert.equal(bad.proposal.id, ran.proposal.id);
    assert.equal(bad.proposal.discussion.length, 7);

    // 第一次回答就未形成方案：浏览器带着讨论继续
    const nope = await call('POST', 'ai/reply', { key, reply: '{"effects": []}' });
    assert.equal(nope.ok, false);
    assert.equal(nope.thread.length, 1);
    answers.push(GOOD);
    const fixed = await call('POST', 'ai/talk/run', { key, thread: nope.thread, feedback: '补上平衡说明' });
    assert.equal(fixed.ok, true);
    assert.equal(fixed.proposal.discussion.length, 3);
    await assert.rejects(call('POST', 'ai/talk/run', { key, thread: [{ role: 'user', content: 'x' }], feedback: 'y' }), /没有可以继续的讨论/);

    // 积木：带着讨论继续
    const lines = { attach: 'bond', thisBond: '新拉特兰', thresholds: [3, 6], lines: ['3人：开局多给费用'] };
    answers.push('这一行是说战斗开始时给费用吗？');
    const q = await call('POST', 'ai/blocks/run', lines);
    assert.equal(q.ok, false);
    assert.equal(q.talk, '这一行是说战斗开始时给费用吗？');
    answers.push('```json\n{"rules": [{"line": 1, "tier": 1, "when": {"t": "battleStart"}, "if": [], "do": [{"t": "dp", "value": 2}]}], "unsupported": []}\n```');
    const a = await call('POST', 'ai/blocks/run', { ...lines, thread: q.thread, feedback: '对，给 2 点' });
    assert.equal(a.ok, true);
    assert.equal(a.rules[0].rule.do[0].t, 'dp');
    assert.deepEqual(a.thread.map((m) => m.role), ['assistant', 'user', 'assistant']);
    assert.match(asked.at(-1).messages.at(-1).content, /对，给 2 点/);
    const pkg = await call('POST', 'ai/blocks/task', { ...lines, thread: a.thread, feedback: '改成 3 点' });
    assert.match(pkg.package, /改成 3 点/);
    assert.match(pkg.package, /"t": "dp"/);
  } finally {
    await editor.close();
    await new Promise((r) => fakeAi.close(r));
  }
});
