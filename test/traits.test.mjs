// 干员特质和“加入官方盟约”：效果目录、描述、检查、导出。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditor } from '../src/server/app.js';
import {
  TRAIT_KINDS, kindsFor, newTraitEffect, normalizeTrait, traitEffectText, officialSample, borrowedSample, checkTrait, checkJoin, buildTraits,
  setTrait, removeTrait, setJoin, traitGarrisonId, triggeredParts, officialTraitText,
} from '../src/core/traits.js';
import { newProject } from '../src/core/project.js';
import { addBond, updateBond, buildBonds, bondRecordId } from '../src/core/bonds.js';

/** 一份很小的官方数据：拉特兰（甲、乙），商店干员丙（不属于拉特兰），自选干员丁、戊（戊没有完整资料）。 */
function ctx() {
  return {
    chess: {
      a1: { chessId: 'a1', charId: 'char_a', name: '甲', tier: 1, isDiy: false, visible: true, bonds: ['lateranoShip'], garrisonIds: ['g_gain_a'] },
      a2: { chessId: 'a2', charId: 'char_a', name: '甲', tier: 1, isDiy: false, isGolden: true, bonds: ['lateranoShip'], garrisonIds: ['g_gain_b'] },
      b1: { chessId: 'b1', charId: 'char_b', name: '乙', tier: 2, isDiy: false, visible: true, bonds: ['lateranoShip'], garrisonIds: [] },
      c1: { chessId: 'c1', charId: 'char_c', name: '丙', tier: 1, isDiy: false, visible: true, bonds: ['yanShip'], garrisonIds: ['g_fin_a'] },
      c2: { chessId: 'c2', charId: 'char_c', name: '丙', tier: 1, isDiy: false, isGolden: true, visible: false, bonds: ['yanShip'], garrisonIds: ['g_fin_b'] },
      h1: { chessId: 'h1', charId: 'char_h', name: '隐', tier: 3, isDiy: false, visible: false, bonds: [], garrisonIds: [] },
      slot: { chessId: 'slot', charId: null, isDiy: true, bonds: [], garrisonIds: [] },
    },
    diy: { char_d: { name: '丁', bonds: [] }, char_e: { name: '戊', bonds: ['lateranoShip'] } },
    units: { char_d: {} },
    items: { item_x: { name: '短剑' } },
    bonds: {
      lateranoShip: { name: '拉特兰', thresholds: [3, 6], members: ['a1', 'b1'], visibleMembers: ['a1', 'b1'] },
      yanShip: { name: '炎', thresholds: [2, 4], members: ['c1'], visibleMembers: ['c1'] },
    },
    garrisons: {
      g_gain_a: { garrisonId: 'g_gain_a', eventType: 'SERVER_GAIN', effectKey: 'SERVER_ADD_BOND', bb: { count: 5 }, bbStr: { bond: 'yanShip' } },
      g_gain_b: { garrisonId: 'g_gain_b', eventType: 'SERVER_GAIN', effectKey: 'SERVER_ADD_BOND', bb: { count: 10 }, bbStr: { bond: 'yanShip' } },
      // 多一个字段的同类特质不能作为基础（深合并会保留多余的字段）
      g_fin_x_a: { garrisonId: 'g_fin_x_a', eventType: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND', bb: { count: 4, extra: 1 }, bbStr: { bond: 'yanShip', conditionkey: 'character_target_inboard' } },
      g_fin_b: { garrisonId: 'g_fin_b', eventType: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND', bb: { count: 8 }, bbStr: { bond: 'yanShip', conditionkey: 'character_target_inboard' } },
      g_fin_a: { garrisonId: 'g_fin_a', eventType: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND', bb: { count: 4 }, bbStr: { bond: 'yanShip', conditionkey: 'character_target_inboard' } },
      g_pos_a: { garrisonId: 'g_pos_a', eventType: 'SERVER_PREP_FIN', effectKey: 'SERVER_ADD_BOND_POSITION', bb: { count: 3 }, bbStr: { dir: 'behind', conditionkey: 'character_target_inboard' } },
    },
    newBonds: new Map(),
  };
}

const names = (c) => ({ bondName: (id) => c.bonds[id]?.name ?? c.newBonds.get(id) ?? id, itemName: (id) => c.items[id]?.name ?? id });

test('效果目录：商店干员能用官方时机，自选干员只能用自定义效果；重复的自定义效果不给商店干员', () => {
  const shop = kindsFor({ diy: false }).flatMap((g) => g.kinds.map((k) => k.kind));
  const diy = kindsFor({ diy: true }).flatMap((g) => g.kinds.map((k) => k.kind));
  assert.ok(shop.includes('prepEnd.bond') && shop.includes('gain.bond') && shop.includes('gain.funds'));
  assert.ok(!shop.includes('gain.layers') && !shop.includes('gain.gainItem'), '商店干员用官方的“获得时”代替');
  assert.ok(diy.includes('gain.layers') && diy.includes('deploy.funds'));
  assert.ok(diy.every((k) => !TRAIT_KINDS[k].official));
  assert.ok(!kindsFor({ diy: true }).some((g) => g.when.id === 'prepEnd'), '自选干员没有休整期结束时');
  for (const [k, d] of Object.entries(TRAIT_KINDS)) {
    assert.ok(d.official || d.dsl, k);
    for (const spec of Object.values(d.nums)) assert.ok(spec.min <= spec.normal && spec.normal <= spec.max && spec.elite <= spec.max, k);
  }
});

test('描述沿用官方写法（原版从描述里读“需不需要已激活”），数字带高亮', () => {
  const c = ctx();
  const fin = { ...newTraitEffect('prepEnd.bond', [], { bond: 'lateranoShip' }) };
  assert.deepEqual(fin.normal, { count: 4 });
  assert.deepEqual(fin.elite, { count: 8 });
  assert.deepEqual(traitEffectText(fin, 'normal', names(c)), {
    desc: '<休整期结束时>使已激活的【拉特兰】层数+4',
    raw: '<休整期结束时>使已激活的【拉特兰】层数<@ba.vup>+4</>',
  });
  const gain = { ...newTraitEffect('gain.bond'), bonds: ['lateranoShip', 'yanShip'], elite: { count: 6 } };
  assert.equal(traitEffectText(gain, 'elite', names(c)).desc, '<获得时>【拉特兰】【炎】层数+6（无需激活盟约）');
  const funds = { ...newTraitEffect('prepEnd.nextFunds'), bonds: ['lateranoShip', 'yanShip'] };
  assert.equal(traitEffectText(funds, 'normal', names(c)).desc, '<休整期结束时>使下个休整期额外获得1资金（若已激活【拉特兰】/【炎】此特质在整备区也有效）');
  const pos = { ...newTraitEffect('prepStart.neighbor'), dir: 'front' };
  assert.equal(traitEffectText(pos, 'normal', names(c)).desc, '<进入休整期时>使自身及身前一格干员的已激活盟约分别各层数+3');
  const item = { ...newTraitEffect('gain.item'), item: 'item_x' };
  assert.equal(traitEffectText(item, 'elite', names(c)).desc, '<获得时>获得2件“短剑”');
  const deploy = { ...newTraitEffect('deploy.layers', [], { bond: 'lateranoShip' }), cond: { bond: 'lateranoShip', tier: 2 } };
  assert.equal(traitEffectText(deploy, 'normal', names(c)).desc, '<部署时>【拉特兰】层数+2（无需激活盟约）（需要【拉特兰】达到第2档）');
});

test('照着官方做：克隆的底子要同时机、同 effectKey，而且没有多余的字段', () => {
  const c = ctx();
  assert.equal(officialSample('prepEnd.bond', c.garrisons, { bond: 'x', conditionkey: 'y' }), 'g_fin_a');
  assert.equal(officialSample('prepEnd.neighbor', c.garrisons, { dir: 'front', conditionkey: 'y' }), 'g_pos_a');
  assert.equal(officialSample('prepStart.bond', c.garrisons, { bond: 'x', conditionkey: 'y' }), null);
  assert.equal(officialSample('gain.funds', c.garrisons, {}), null);
});

test('这一期没有的官方特质从别的期借：提示一句，插件里整条照抄（不用 base）', () => {
  const c = ctx();
  // 该版本没有休整期结束时的特质
  const fin = Object.fromEntries(Object.entries(c.garrisons).filter(([, g]) => g.eventType === 'SERVER_PREP_FIN'));
  for (const id of Object.keys(fin)) delete c.garrisons[id];
  const p0 = newProject({ id: 't', name: 't', pluginId: 'my-plug', gameVersion: 'v' });
  const effect = { ...newTraitEffect('prepEnd.bond', [], { bond: 'lateranoShip' }), normal: { count: 5 }, elite: { count: 9 } };
  const p = setTrait(p0, 'char_b', { effects: [effect] });
  // 其他版本也没有：不能导出
  assert.match(checkTrait(p.traits[0], c).problems.map((x) => x.message).join(), /没有“休整期结束时·.*”这种特质，其他期也没有可借用的/);
  // 其他版本有：参照其生成
  c.otherGarrisons = [{ label: '第二期', garrisons: {} }, { label: '第一期', garrisons: fin }];
  assert.equal(borrowedSample('prepEnd.bond', c.otherGarrisons, { bond: 'x', conditionkey: 'y' }).label, '第一期');
  const check = checkTrait(p.traits[0], c);
  assert.deepEqual(check.problems, []);
  assert.match(check.warnings.map((x) => x.message).join(), /借用“第一期”的同类官方特质/);
  // 提示中说明工程所属的版本，避免误以为编辑器把该版本识别成了其他版本
  c.versionLabel = '第三期下半';
  assert.match(checkTrait(p.traits[0], c).warnings[0].message, /^工程使用的“第三期下半”的官方数据中没有.*借用“第一期”/);
  const out = buildTraits(p, c);
  assert.deepEqual(out.problems, []);
  const entry = out.entries.find((e) => e.id === traitGarrisonId('my-plug', 'char_b', effect.id, 'normal'));
  assert.equal(entry.base, undefined);
  assert.equal(entry.value.garrisonId, entry.id);
  assert.equal(entry.value.eventType, 'SERVER_PREP_FIN');
  assert.equal(entry.value.effectKey, 'SERVER_ADD_BOND');
  assert.deepEqual(entry.value.bb, { count: 5 });
  assert.equal(entry.value.bbStr.bond, 'lateranoShip');
  assert.deepEqual(entry.value.owners, ['b1']);
  // 其他版本的数据未被修改
  assert.deepEqual(fin.g_fin_a.bb, { count: 4 });
});

test('检查：自选干员不能用官方特质；没选盟约、装备，数值越界，干员不存在', () => {
  const c = ctx();
  const at = (t) => checkTrait(normalizeTrait(t), c).problems.map((p) => p.message).join('\n');
  assert.equal(at({ charId: 'char_c', effects: [newTraitEffect('prepEnd.bond', [], { bond: 'lateranoShip' })] }), '');
  assert.match(at({ charId: 'char_d', effects: [newTraitEffect('prepEnd.bond', [], { bond: 'lateranoShip' })] }), /只能用于商店干员/);
  assert.match(at({ charId: 'char_e', effects: [newTraitEffect('gain.funds')] }), /没有完整资料/);
  assert.match(at({ charId: 'char_c', effects: [newTraitEffect('prepEnd.bond')] }), /尚未选择盟约/);
  assert.match(at({ charId: 'char_c', effects: [{ ...newTraitEffect('prepEnd.bond'), bonds: ['nopeShip'] }] }), /已不存在：nopeShip/);
  assert.match(at({ charId: 'char_c', effects: [newTraitEffect('gain.item')] }), /尚未选择装备/);
  assert.match(at({ charId: 'char_c', effects: [{ ...newTraitEffect('gain.refresh'), elite: { count: 11 } }] }), /次数（精锐）必须是 1 到 10/);
  assert.match(at({ charId: 'char_c', effects: [newTraitEffect('prepStart.bond', [], { bond: 'yanShip' })] }), /没有“进入休整期时·使已激活的指定盟约层数增加”这种特质/);
  assert.match(at({ charId: 'char_zz', effects: [] }), /没有干员“char_zz”/);
  const tooMany = Array.from({ length: 9 }, (_, i) => ({ ...newTraitEffect('gain.funds'), id: `e${i + 1}` }));
  assert.match(at({ charId: 'char_c', effects: tooMany }), /最多 8 个/);
  assert.match(checkTrait(normalizeTrait({ charId: 'char_c', keepOfficial: false, effects: [] }), c).warnings[0].message, /官方特质会被去掉/);
});

test('加入官方盟约：商店干员的普通和精锐棋子加盟约、普通棋子进成员表（看得见的才进 visibleMembers），自选干员改自选名单', () => {
  const c = ctx();
  let p = newProject({ id: 't', name: 't', pluginId: 'my-plug', gameVersion: 'v' });
  p = setJoin(p, 'lateranoShip', { members: ['char_c', 'char_h', 'char_a'], diyMembers: ['char_d', 'char_e'] });
  const out = buildTraits(p, c);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.warnings.map((w) => w.message), ['“甲”本来就是【拉特兰】成员。', '自选干员“戊”本来就是【拉特兰】成员。']);
  assert.deepEqual(out.ops, [
    { op: 'append', file: 'chess', id: 'c1', path: ['bonds'], value: ['lateranoShip'] },
    { op: 'append', file: 'chess', id: 'c2', path: ['bonds'], value: ['lateranoShip'] },
    { op: 'append', file: 'chess', id: 'h1', path: ['bonds'], value: ['lateranoShip'] },
    { op: 'append', file: 'backups', path: ['diy', 'operators', 'char_d', 'bonds'], value: ['lateranoShip'] },
    { op: 'append', file: 'bonds', id: 'lateranoShip', path: ['members'], value: ['c1', 'h1'] },
    { op: 'append', file: 'bonds', id: 'lateranoShip', path: ['visibleMembers'], value: ['c1'] },
  ]);
  const bad = buildTraits(setJoin(p, 'nopeShip', { members: ['char_c'] }), c);
  assert.match(bad.problems.map((x) => x.message).join(), /没有盟约“nopeShip”/);
  const wrong = buildTraits(setJoin(newProject({ id: 't', name: 't', pluginId: 'my-plug', gameVersion: 'v' }), 'yanShip', { members: ['char_d'], diyMembers: ['char_c'] }), c);
  assert.equal(wrong.problems.length, 2);
  // 空的加入记录从工程中删除
  assert.deepEqual(setJoin(p, 'lateranoShip', { members: [], diyMembers: [] }).joins, []);
});

test('移出官方成员：棋子去掉盟约、盟约的成员名单去掉棋子，自选干员改自选名单；放回后什么都不改', () => {
  const c = ctx();
  let p = newProject({ id: 't', name: 't', pluginId: 'my-plug', gameVersion: 'v' });
  p = setJoin(p, 'lateranoShip', { leave: ['char_a', 'char_c'], diyLeave: ['char_e', 'char_d'] });
  assert.deepEqual(p.joins, [{ bond: 'lateranoShip', members: [], diyMembers: [], leave: ['char_a', 'char_c'], diyLeave: ['char_e', 'char_d'] }]);
  const out = buildTraits(p, c);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.warnings.map((w) => w.message), ['“丙”本来就不是【拉特兰】成员，不用移出。', '自选干员“丁”本来就不是【拉特兰】成员，不用移出。']);
  assert.deepEqual(out.ops, [
    { op: 'remove', file: 'chess', id: 'a1', path: ['bonds'], match: 'lateranoShip' },
    { op: 'remove', file: 'bonds', id: 'lateranoShip', path: ['members'], match: 'a1' },
    { op: 'remove', file: 'bonds', id: 'lateranoShip', path: ['visibleMembers'], match: 'a1' },
    { op: 'remove', file: 'chess', id: 'a2', path: ['bonds'], match: 'lateranoShip' },
    { op: 'remove', file: 'backups', path: ['diy', 'operators', 'char_e', 'bonds'], match: 'lateranoShip' },
  ]);
  // 同一名干员既加入又移出：以加入为准
  assert.deepEqual(setJoin(p, 'lateranoShip', { members: ['char_a'] }).joins[0].leave, ['char_c']);
  // 全部放回：该记录从工程中删除
  assert.deepEqual(setJoin(p, 'lateranoShip', { leave: [], diyLeave: [] }).joins, []);
});

test('导出特质：官方模板克隆成普通 / 精锐两条记录并挂到对应棋子上；替换原有特质用 set；自定义效果和盟约属性合成一条特质', () => {
  const c = ctx();
  let p = newProject({ id: 't', name: 't', pluginId: 'my-plug', gameVersion: 'v' });
  const fin = { ...newTraitEffect('prepEnd.bond', [], { bond: 'lateranoShip' }), normal: { count: 5 }, elite: { count: 9 } };
  const funds = newTraitEffect('gain.funds', [fin]);
  p = setTrait(p, 'char_c', { keepOfficial: false, effects: [fin, funds] });
  p = setTrait(p, 'char_a', { effects: [{ ...newTraitEffect('prepEnd.neighbor'), dir: 'front' }] });
  p = setTrait(p, 'char_d', { effects: [{ ...newTraitEffect('roundStart.layers', [], { bond: 'lateranoShip' }), cond: { bond: 'lateranoShip', tier: 1 } }] });
  const bondTraits = [{ op: 1, charId: 'char_a', trait: { desc: '【新】3人：攻击力+10%', dsl: { dsl: 1, talents: [{ when: 'deploy', do: [] }] } } }];
  const out = buildTraits(p, c, bondTraits);
  assert.deepEqual(out.problems, []);
  const finA = traitGarrisonId('my-plug', 'char_c', fin.id, 'normal');
  const finB = traitGarrisonId('my-plug', 'char_c', fin.id, 'elite');
  assert.match(finA, /^garrison_x_my_plug_[0-9a-f]{8}_e1_a$/);
  assert.ok(finA.length <= 64);
  assert.deepEqual(out.entries.slice(0, 2), [
    { file: 'garrisons', id: finA, base: 'g_fin_a', set: { desc: '<休整期结束时>使已激活的【拉特兰】层数+5', descRaw: '<休整期结束时>使已激活的【拉特兰】层数<@ba.vup>+5</>', bb: { count: 5 }, bbStr: { bond: 'lateranoShip', conditionkey: 'character_target_inboard' }, owners: ['c1'] } },
    { file: 'garrisons', id: finB, base: 'g_fin_a', set: { desc: '<休整期结束时>使已激活的【拉特兰】层数+9', descRaw: '<休整期结束时>使已激活的【拉特兰】层数<@ba.vup>+9</>', bb: { count: 9 }, bbStr: { bond: 'lateranoShip', conditionkey: 'character_target_inboard' }, owners: ['c2'] } },
  ]);
  assert.equal(out.entries[2].base, 'g_pos_a');
  assert.deepEqual(out.entries[2].set.bbStr, { dir: 'front', conditionkey: 'character_target_inboard' });
  const posA = traitGarrisonId('my-plug', 'char_a', 'e1', 'normal');
  assert.deepEqual(out.ops, [
    { op: 'set', file: 'chess', id: 'c1', path: ['garrisonIds'], value: [finA] },
    { op: 'set', file: 'chess', id: 'c2', path: ['garrisonIds'], value: [finB] },
    { op: 'append', file: 'chess', id: 'a1', path: ['garrisonIds'], value: [posA] },
    { op: 'append', file: 'chess', id: 'a2', path: ['garrisonIds'], value: [traitGarrisonId('my-plug', 'char_a', 'e1', 'elite')] },
  ]);
  const byChar = Object.fromEntries(out.operators.map((r) => [r.charId, r]));
  // 甲只有盟约属性（普通、精锐相同）：一条 trait
  assert.deepEqual(byChar.char_a, bondTraits[0]);
  // 丙：资金 1 / 2，普通和精锐不同 → forms
  assert.deepEqual(byChar.char_c.forms.normal.trait, { desc: '<获得时>获得1资金', dsl: { dsl: 1, talents: [], meta: { on: [{ when: 'gain', do: [{ funds: { amount: 1 } }] }] } } });
  assert.deepEqual(byChar.char_c.forms.elite.trait.dsl.meta.on[0].do, [{ funds: { amount: 2 } }]);
  // 自选干员丁：条件写为 bondActive
  assert.deepEqual(byChar.char_d.forms.normal.trait.dsl.meta.on, [{ when: 'roundStart', if: { bondActive: { id: 'lateranoShip', tier: 1 } }, do: [{ layers: { bond: 'lateranoShip', amount: 2 } }] }]);
  assert.equal(out.entries.length, 4);
});

test('特质可以引用工程里的新盟约；新盟约的成员属性和自定义效果合在同一名干员上', () => {
  const c = ctx();
  let p = newProject({ id: 't', name: 't', pluginId: 'my-plug', gameVersion: 'v' });
  const a = addBond(p, {});
  p = updateBond(a.project, a.bond.key, { name: '圣徒', thresholds: [1], members: ['char_c'], effects: [{ tier: 1, kind: 'stat', stat: 'atkPct', value: 0.1 }] });
  const id = bondRecordId('my-plug', a.bond.key);
  c.newBonds = new Map([[id, '圣徒']]);
  p = setTrait(p, 'char_c', { effects: [newTraitEffect('gain.funds'), newTraitEffect('prepEnd.bond', [{ id: 'e1' }], { bond: id })] });
  const bonds = buildBonds(p, { chess: c.chess, backups: { diy: { operators: c.diy }, units: c.units }, items: c.items, bonds: c.bonds });
  const out = buildTraits(p, c, bonds.operators);
  assert.deepEqual(out.problems, []);
  assert.equal(out.entries[0].set.desc, '<休整期结束时>使已激活的【圣徒】层数+4');
  const rec = out.operators.find((r) => r.charId === 'char_c');
  assert.equal(rec.forms.normal.trait.desc, '【圣徒】1人：攻击力+10%\n<获得时>获得1资金');
  assert.equal(rec.forms.normal.trait.dsl.talents.length, 1);
  assert.equal(rec.forms.normal.trait.dsl.meta.on.length, 1);
});

test('工程里的特质：整理、更新、删除', () => {
  let p = newProject({ id: 't', name: 't', pluginId: 'my-plug', gameVersion: 'v' });
  p = setTrait(p, 'char_c', { effects: [{ kind: 'nope' }, { ...newTraitEffect('gain.funds'), normal: { amount: '3' } }, { ...newTraitEffect('gain.funds') }] });
  assert.equal(p.traits.length, 1);
  assert.equal(p.traits[0].effects.length, 1, '不认识的种类和重复的 id 去掉');
  assert.deepEqual(p.traits[0].effects[0].normal, { amount: 3 });
  assert.equal(p.traits[0].keepOfficial, true);
  p = setTrait(p, 'char_c', { keepOfficial: false });
  assert.equal(p.traits[0].keepOfficial, false);
  assert.equal(p.traits[0].effects.length, 1);
  assert.deepEqual(removeTrait(p, 'char_c').traits, []);
  assert.equal(checkJoin({ bond: 'yanShip', members: [], diyMembers: [] }, ctx()).problems.length, 0);
});

test('官方特质中由另一行触发的部分：同一枚棋子上被触发的那一行单独标出，读成积木时跳过', () => {
  const garrisons = {
    g_parent: { desc: '<战斗中>自身被击倒时使周围八格的【阿戈尔】干员回复5点技力', bbStr: { garrison_trigger_buff_garrison_key: 'g_part' } },
    g_part: { desc: '使周围八格的【阿戈尔】干员回复5点技力', bbStr: {} },
    g_other: { desc: '<获得时>获得2资金', bbStr: { garrison_trigger_buff_garrison_key: 'g_elsewhere' } },
    g_self: { desc: '自己指向自己', bbStr: { garrison_trigger_buff_garrison_key: 'g_self' } },
  };
  assert.deepEqual([...triggeredParts(['g_parent', 'g_part', 'g_other'], garrisons)], ['g_part']);
  // 被触发的条目不在这枚棋子上、指向自己、没有父条目：都不算
  assert.deepEqual([...triggeredParts(['g_other', 'g_self', 'g_part'], garrisons)], []);
  assert.deepEqual([...triggeredParts([], garrisons)], []);
});

test('官方特质的说明：“每次触发后升级”的当前数值换成初始的数值，其他写当前计数的不换', () => {
  const up = { desc: '<获得时>【谢拉格】层数+{showtag_value_1}（每次触发后升级，至多叠加12层）', effectKey: 'SERVER_ADD_BOND_UPGRADE_LAYER', bb: { count: 1, delta_count: 1, max_count: 11 } };
  assert.equal(officialTraitText(up), '<获得时>【谢拉格】层数+1（每次触发后升级，至多叠加12层）');
  const refresh = { desc: '<获得时>获得{showtag_value_1}次免费刷新（触发2次后升级，至多获得3次免费刷新）', effectKey: 'SERVER_GAIN_FREE_REFRESH_UPGRADE_COUNT', bb: { count: 1, n: 2 } };
  assert.equal(officialTraitText(refresh), '<获得时>获得1次免费刷新（触发2次后升级，至多获得3次免费刷新）');
  const count = { desc: '本回合每获得过一名干员(已获得{showtag_value_1}名)', effectKey: 'SERVER_ADD_BOND_METHOD', bb: { count: 2 } };
  assert.equal(officialTraitText(count), count.desc);
  assert.equal(officialTraitText(null), '');
});

const FIXTURE = fileURLToPath(new URL('./fixtures/game', import.meta.url));
let tmp;
let game;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-editor-traits-'));
  game = path.join(tmp, 'game');
  fs.cpSync(FIXTURE, game, { recursive: true });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('接口：干员列表、特质、加入官方盟约、改动清单、导出', async () => {
  const editor = await createEditor({ dataDir: path.join(tmp, 'data'), gameDir: game, port: 0 });
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${editor.port}/api/${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  try {
    const st = await call('POST', 'projects', { name: '特质接口', gameVersion: 'demo@B' });
    assert.deepEqual(st.kinds.slice(0, 2).map((k) => k.kind), ['bond', 'operator']);
    let list = await call('GET', 'list?kind=operator&q=');
    assert.deepEqual(list.rows.map((r) => [r.id, r.sub]), [['char_a', '商店 · 1阶 · 测试盟约'], ['char_b', '商店 · 1阶 · 测试盟约'], ['char_c', '自选'], ['char_d', '自选']]);
    // 乙的官方特质
    let v = await call('GET', 'operator?id=char_b');
    assert.equal(v.diy, false);
    assert.deepEqual(v.official[0].lines, ['<休整期结束时>使已激活的【测试盟约】层数+4']);
    assert.equal(v.saved, false);
    await assert.rejects(call('GET', 'operator?id=char_zz'), /没有干员/);
    // 自选干员丙加入测试盟约，再为其添加一个自定义效果
    let j = await call('POST', 'join/update', { bond: 'testShip', members: [], diyMembers: ['char_c'] });
    assert.deepEqual(j.view.join.diyMembers, ['char_c']);
    assert.deepEqual(j.view.official.members.map((o) => o.charId), ['char_a', 'char_b']);
    assert.equal(j.view.reach, 3);
    await assert.rejects(call('POST', 'join/update', { bond: 'nopeShip', members: ['char_a'] }), /没有盟约/);
    v = (await call('POST', 'operator/update', { charId: 'char_c', patch: { effects: [newTraitEffect('prepEnd.bond', [], { bond: 'testShip' })] } })).view;
    assert.match(v.problems[0].message, /只能用于商店干员/);
    assert.deepEqual(v.bonds.map((b) => [b.id, b.how]), [['testShip', 'joined']]);
    v = (await call('POST', 'operator/update', { charId: 'char_c', patch: { effects: [newTraitEffect('gain.funds')] } })).view;
    assert.deepEqual(v.problems, []);
    assert.deepEqual(v.preview[1].lines.map((l) => l.desc), ['<获得时>获得2资金']);
    // 乙：参照官方生成一条休整期结束时的特质，去掉原有特质
    const out = await call('POST', 'operator/update', { charId: 'char_b', patch: { keepOfficial: false, effects: [{ ...newTraitEffect('prepEnd.bond', [], { bond: 'testShip' }), normal: { count: 6 } }] } });
    assert.deepEqual(out.view.problems, []);
    assert.equal(out.view.preview[0].lines[0].desc, '<休整期结束时>使已激活的【测试盟约】层数+6');
    assert.equal(out.state.project.changes, 3);
    list = await call('GET', 'list?kind=operator&q=乙');
    assert.deepEqual(list.rows.map((r) => [r.id, r.changes]), [['char_b', 1]]);
    const changes = await call('GET', 'changes');
    assert.deepEqual(changes.rows.map((r) => `${r.kindLabel}|${r.name}|${r.label}`), [
      '官方盟约的成员|测试盟约|加入 丙',
      '干员特质|丙|1 个特质效果',
      '干员特质|乙|1 个特质效果 · 去掉官方特质',
    ]);
    // 导出：测试数据中没有原版检查器，只检查生成的文件
    const { buildPlugin } = await import('../src/server/exporter.js');
    const { openInstall } = await import('../src/server/install.js');
    const project = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'projects', `${st.project.id}.json`), 'utf8'));
    const built = buildPlugin(project, await openInstall(game));
    assert.deepEqual(built.problems, []);
    assert.deepEqual(built.manifest.permissions, ['data.add', 'data.patch', 'dsl']);
    const records = JSON.parse(built.files['data/records.json']).entries;
    assert.deepEqual(records.map((r) => [r.base, r.set.bb.count]), [['garrison_demo_fin_a', 6], ['garrison_demo_fin_a', 8]]);
    const ops = JSON.parse(built.files['data/patch.json']).ops;
    assert.ok(ops.some((o) => o.op === 'set' && o.id === 'chess_b_1' && o.path[0] === 'garrisonIds'));
    assert.ok(ops.some((o) => o.file === 'backups' && o.path.join('.') === 'diy.operators.char_c.bonds'));
    assert.equal(JSON.parse(built.files['data/operators.json'])[0].charId, 'char_c');
    // 去掉特质修改，清空加入
    await call('POST', 'operator/remove', { charId: 'char_b' });
    await call('POST', 'join/update', { bond: 'testShip', members: [], diyMembers: [] });
    assert.equal((await call('GET', 'state')).project.changes, 1);
  } finally {
    await editor.close();
  }
});

test('积木写的特质：和官方一样的照搬官方特质，简单的走特质 DSL，其余交给通用解释器（战斗 / 备战），说明写进干员特质', () => {
  const c = ctx();
  let p = newProject({ id: 't', name: 't', pluginId: 'my-plug', gameVersion: 'v' });
  // 丙（商店）：休整期结束时使已激活的拉特兰层数 +5（精锐 +9）→ 官方特质；击倒敌人时回复 1 点部署费用 → 战斗解释器
  p = setTrait(p, 'char_c', { keepOfficial: false, rules: [
    { id: 'r1', when: { t: 'prepEnd' }, do: [{ t: 'layers', which: 'pick', bond: ['lateranoShip'], value: { n: 5, elite: 9 }, needActive: 'yes' }] },
    { id: 'r2', when: { t: 'kill', who: 'self' }, do: [{ t: 'dp', value: 1 }] },
  ] });
  // 丁（自选）：获得时 +1 资金 → 特质 DSL；每回合开始时，第 3 回合起按调度中心等级获得资金 → 备战解释器
  p = setTrait(p, 'char_d', { rules: [
    { id: 'r1', when: { t: 'gain', who: 'self' }, do: [{ t: 'funds', value: 1 }] },
    { id: 'r2', when: { t: 'roundStart' }, if: [{ t: 'roundFrom', n: 3 }], do: [{ t: 'funds', value: { n: 0, per: { add: 1, what: 'shopLevel' } } }] },
  ] });
  assert.deepEqual(checkTrait(p.traits[0], c).problems, []);
  const out = buildTraits(p, c, []);
  assert.deepEqual(out.problems, []);
  const finA = traitGarrisonId('my-plug', 'char_c', 'r1', 'normal');
  assert.equal(out.entries[0].id, finA);
  assert.equal(out.entries[0].set.desc, '<休整期结束时>使已激活的【拉特兰】层数+5');
  assert.equal(out.entries[1].set.desc, '<休整期结束时>使已激活的【拉特兰】层数+9');
  assert.deepEqual(out.battle.map((r) => [r.owner, r.when.t, r.act.t]), [[{ kind: 'trait', char: 'char_c' }, 'kill', 'dp']]);
  assert.deepEqual(out.prep.map((r) => [r.owner, r.when.t, r.act.t]), [[{ kind: 'trait', char: 'char_d' }, 'roundStart', 'funds']]);
  const byChar = Object.fromEntries(out.operators.map((r) => [r.charId, r]));
  assert.match(byChar.char_c.trait.desc, /本干员击倒敌人时，获得1点部署费用/);
  const d = byChar.char_d.trait;
  assert.deepEqual(d.dsl.meta.on, [{ when: 'gain', do: [{ funds: { amount: 1 } }] }]);
  assert.match(d.desc, /<获得时>获得1资金\n第3回合起，每回合开始时，获得调度中心每1级\+1资金/);
  // 所有导出方式都不适用（放上场时 + 层数最多的盟约）：报告问题，不静默丢弃
  const bad = setTrait(p, 'char_d', { rules: [{ id: 'r1', when: { t: 'place', who: 'self' }, do: [{ t: 'layers', which: 'top', value: 2 }] }] });
  assert.match(checkTrait(bad.traits[1], c).problems.map((x) => x.message).join(), /放上场时/);
});
