// “自动试一下”：试什么、结果如何描述（不运行原版；在原版中的实际运行见 integration.test.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planTrial, explainBattle, explainPrep, TRIAL_LIMITS } from '../src/core/trial.js';

const chess = {
  c1: { chessId: 'c1', charId: 'char_a', name: '甲', tier: 1, bonds: ['offB'] },
  c1g: { chessId: 'c1g', charId: 'char_a', name: '甲', tier: 1, isGolden: true, bonds: ['offB'] },
  c2: { chessId: 'c2', charId: 'char_b', name: '乙', tier: 1, bonds: ['offB'] },
  c3: { chessId: 'c3', charId: 'char_c', name: '丙', tier: 2, bonds: [] },
};
const tables = { chess, bonds: { offB: { name: '官方', thresholds: [2, 4] } }, bands: { b1: { name: '策略一' } } };

test('试什么：盟约每一档和没激活比，策略选和不选比，特质；凑不齐人数的档、商店里没有的干员说明没试', () => {
  const project = {
    pluginId: 'sp-editor-try',
    bonds: [{ key: 'b1', name: '新', thresholds: [1, 3], members: ['char_a', 'char_c'], rules: [
      { id: 'r1', tier: 1, when: { t: 'battleStart' }, if: [], do: [{ t: 'buff', who: 'members', stat: 'atkPct', value: { n: 0.1 } }] },
      { id: 'r2', tier: 2, when: { t: 'roundStart' }, if: [], do: [{ t: 'funds', value: { n: 2 } }] },
    ] }],
    bondAddons: [{ bond: 'offB', rules: [{ id: 'a', tier: 1, when: { t: 'kill', who: 'members' }, if: [], do: [{ t: 'dp', value: { n: 1 } }] }], dropTiers: [] }],
    bandAddons: [{ band: 'b1', rules: [{ id: 'p', when: { t: 'roundStart' }, if: [], do: [{ t: 'funds', value: { n: 1 } }] }] }],
    traits: [{ charId: 'char_c', rules: [{ id: 't', when: { t: 'gain', who: 'self' }, if: [], do: [{ t: 'funds', value: { n: 5 } }] }] },
      { charId: 'char_zz', rules: [{ id: 't', when: { t: 'gain', who: 'self' }, if: [], do: [{ t: 'funds', value: { n: 5 } }] }] }],
  };
  const plan = planTrial(project, tables);
  const nb = plan.battles.find((s) => s.key === 'newbond|b1');
  assert.deepEqual(nb.units, ['c1', 'c3']);
  assert.deepEqual(nb.variants.map((v) => v.label), ['没激活', '第 1 档（1 人）', '第 2 档（3 人）']);
  assert.deepEqual(nb.variants[2].bonds, { bond_x_sp_editor_try_b1: { active: true, tier: 2, layers: 10 } });
  // 备战：第 2 档要 3 人，只有 2 名成员
  const np = plan.preps.find((s) => s.key === 'newbond|b1');
  assert.deepEqual(np.variants.map((v) => v.label), ['没有成员上场', '第 1 档（1 名上场）']);
  assert.ok(plan.skipped.some((s) => /第 2 档要 3 名成员/.test(s)));
  // 官方盟约：成员按官方表查找（不计金色棋子）
  assert.deepEqual(plan.battles.find((s) => s.key === 'addon|offB').units, ['c1', 'c2']);
  // 策略只有备战
  assert.equal(plan.battles.some((s) => s.key === 'band|b1'), false);
  assert.deepEqual(plan.preps.find((s) => s.key === 'band|b1').variants.map((v) => v.bandId), [null, 'b1']);
  // 特质：获得时
  assert.equal(plan.preps.find((s) => s.key === 'trait|char_c').variants[1].gain, 'c3');
  assert.ok(plan.skipped.some((s) => /char_zz.*商店中没有/.test(s)));
  // 过多时减少试玩项目并说明
  const many = { pluginId: 'x', bandAddons: Array.from({ length: 20 }, (_, i) => ({ band: 'b1', rules: [{ id: 'q', when: { t: 'battleStart' }, if: [], do: [{ t: 'dp', value: { n: 1 } }] }] })) };
  const big = planTrial(many, tables);
  assert.ok(big.battles.reduce((n, s) => n + s.variants.length, 0) <= TRIAL_LIMITS.battles);
  assert.ok(big.skipped.some((s) => /一次试用的内容过多/.test(s)));
});

test('结果怎么说：和没生效时比出来的写成白话；看不出区别的提醒；没有对照的只报看到了什么', () => {
  const sc = { title: 'X', variants: [{ label: '没激活' }, { label: '第 1 档（3 人）' }, { label: '第 2 档（6 人）' }] };
  const base = { stats: { a: { atk: 500, maxHp: 1000 } }, tokens: {}, status: {}, skills: { a: 2 }, ammo: { a: 14 }, dp: 10, kills: 5 };
  const one = { ...base, stats: { a: { atk: 600, maxHp: 1000 } }, tokens: { tok: 2 }, status: { cold: 4 }, ammo: { a: 16 } };
  const two = { ...base };
  const out = explainBattle(sc, [base, one, two], { token: (id) => (id === 'tok' ? '和面机' : id) });
  const t1 = out[0].lines.map((l) => l.text);
  assert.ok(t1.includes('召唤物“和面机”出场 2 个'));
  assert.ok(t1.includes('上场干员的攻击力平均 500 → 600 (+20%)'));
  assert.ok(t1.some((x) => /“寒冷”施加了 4 次（没激活：0 次）/.test(x)));
  assert.ok(t1.includes('弹药型技能开启时的弹药平均 14 → 16（1 名干员）'));
  assert.equal(out[1].lines.at(-1).level, 'same');
  assert.match(out[1].lines.at(-1).text, /与“没激活”相比没有看出区别/);
  const solo = explainBattle({ title: 'T', variants: [{ label: '上场' }] }, [{ ...base, dp: 3 }], { token: (x) => x });
  assert.ok(solo[0].lines.every((l) => l.level === 'info'));
  assert.ok(solo[0].lines.some((l) => /包括自然回复/.test(l.text)));
  const err = explainBattle(sc, [base, { error: 'boom' }, null], { token: (x) => x });
  assert.match(err[0].lines[0].text, /出错了：boom/);
  assert.match(err[1].lines[0].text, /没打成/);

  const p = { title: 'P', focus: { bond: 'B' }, variants: [{ label: '没有成员上场' }, { label: '第 1 档' }, { label: '第 2 档' }] };
  const z = { funds: 0, items: 0, pieces: 0, layers: {} };
  const pres = explainPrep(p, [
    { roundStart: z, prepEnd: z, tiers: {} },
    { roundStart: { ...z, funds: 2 }, prepEnd: { ...z, layers: { B: 4 } }, tiers: { B: 1 } },
    { roundStart: z, prepEnd: z, tiers: { B: 0 } },
  ], { bond: (id) => (id === 'B' ? '新' : id) });
  const lines = pres[0].lines.map((l) => l.text);
  assert.deepEqual(lines, ['盟约激活到第 1 档', '回合开始时资金 +2（没有成员上场：+0）', '休整期结束时【新】层数 +4（没有成员上场：+0）']);
  assert.equal(pres[1].lines[0].text, '盟约没有激活');
  assert.equal(pres[1].lines.at(-1).level, 'same');
  const g = explainPrep({ title: 'G', variants: [{ label: '没有' }, { label: '获得' }] }, [{ roundStart: z, prepEnd: z }, { gain: { ...z, funds: 5, pieces: 1 }, roundStart: z, prepEnd: z }], { bond: (x) => x });
  assert.deepEqual(g[0].lines.map((l) => l.text), ['获得这名干员时资金 +5']);
});
