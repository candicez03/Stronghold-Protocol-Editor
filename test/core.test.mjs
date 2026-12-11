import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { numericFields, descriptionPaths, getAt } from '../src/core/fields.js';
import { bbLabel, friendlyNumber, formatPercent } from '../src/core/labels.js';
import { renderTemplate, literalMentions, replaceLiteral, formatBy } from '../src/core/desc.js';
import { newProject, setNumber, setText, removeChange, changeKey, toPatchOps, bumpPatch, freePluginId } from '../src/core/project.js';

const data = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/game/data/${name}.json`, import.meta.url), 'utf8'));
const bonds = data('bonds');
const bands = data('bands');
const tokens = data('tokens');
const enemies = data('enemies');

test('numericFields：盟约的 bb 和 buffs[].bb 归成一组', () => {
  const fields = numericFields(bonds.testShip, 'bond');
  const atk = fields.find((f) => f.key === 'atk_base');
  assert.deepEqual(atk.path, ['bb', 'atk_base']);
  assert.deepEqual(atk.mirrors, [['buffs', 0, 'bb', 'atk_base']]);
  const need = fields.find((f) => f.key === 'need_cnt');
  assert.equal(need.mirrors.length, 2);
  // 不计入 spec 和 effectDescParams 中的数字
  assert.ok(!fields.some((f) => f.path.includes('spec') || f.path.includes('effectDescParams')));
});

test('numericFields：策略的顶层字段、params 和技能副本', () => {
  const fields = numericFields(bands.band_demo, 'band');
  assert.deepEqual(fields[0], { path: ['totalHp'], key: 'totalHp', label: '初始生命值', value: 30, family: 'top', mirrors: [] });
  const atk = fields.find((f) => f.key === 'atk');
  assert.equal(atk.mirrors.length, 2);
});

test('numericFields：不同的值不合并（召唤物的精英变体）', () => {
  const hp = numericFields(tokens.token_demo, 'token').filter((f) => f.key === 'maxHp');
  assert.equal(hp.length, 2);
  assert.deepEqual(hp.map((f) => f.value), [500, 800]);
});

test('numericFields：敌人只取属性，不取免疫开关和字符串', () => {
  const fields = numericFields(enemies.enemy_dummy, 'enemy');
  assert.deepEqual(fields.map((f) => f.key), ['maxHp', 'atk', 'def', 'res', 'moveSpeed']);
  assert.equal(fields[0].label, '生命上限');
});

test('descriptionPaths 找到所有描述字段', () => {
  const paths = descriptionPaths(bands.band_demo).map((p) => p.join('.'));
  assert.deepEqual(paths, ['desc', 'descRaw', 'skills.0.desc']);
  assert.equal(getAt(bands.band_demo, ['skills', 0, 'desc']).includes('20%'), true);
});

test('bbLabel', () => {
  assert.equal(bbLabel('atk_per_stack'), '攻击力 · 每层增加');
  assert.equal(bbLabel('max_hp_2'), '生命上限（第 2 项）');
  assert.equal(bbLabel('zzz_qqq'), null);
});

test('数字格式', () => {
  assert.equal(formatPercent(0.23), '23%');
  assert.equal(formatPercent(0.009), '0.9%');
  assert.equal(friendlyNumber(0.2), '0.2（20%）');
  assert.equal(friendlyNumber(40), '40');
  assert.equal(formatBy(0.234, '0%'), '23%');
  assert.equal(formatBy(0.234, '0.0%'), '23.4%');
});

test('renderTemplate 用当前数值填模板', () => {
  const parts = renderTemplate(bonds.testShip.effectDesc, bonds.testShip, 10);
  assert.equal(parts.map((p) => p.text).join(''), '【测试】干员攻击力+30%（受层数影响）');
  assert.deepEqual(parts.find((p) => p.keys).keys, ['atk_base', 'atk_per_stack']);
});

test('literalMentions / replaceLiteral 不碰更长的数字', () => {
  const text = bands.band_demo.desc;
  assert.deepEqual(literalMentions(text, 0.2), ['20%']);
  assert.deepEqual(literalMentions(text, 120), ['120']);
  assert.deepEqual(literalMentions(text, 12), []);
  assert.equal(replaceLiteral('攻击力+20%，120%', '20%', '25%'), '攻击力+25%，120%');
  assert.equal(replaceLiteral('生命 40 点，140', '40', '50'), '生命 50 点，140');
});

test('工程：设回官方值时删除改动', () => {
  let p = newProject({ id: 'p1', name: '测试', pluginId: 'demo-plugin', gameVersion: 'demo@B' });
  const c = { file: 'bonds', id: 'testShip', path: ['bb', 'atk_base'], value: 0.3 };
  p = setNumber(p, c, 0.2);
  assert.equal(p.changes.length, 1);
  p = setNumber(p, { ...c, value: 0.35 }, 0.2);
  assert.equal(p.changes.length, 1);
  assert.equal(p.changes[0].value, 0.35);
  p = setNumber(p, { ...c, value: 0.2 }, 0.2);
  assert.equal(p.changes.length, 0);
  assert.throws(() => setNumber(p, { ...c, value: NaN }, 0.2));
  assert.throws(() => newProject({ id: 'x', name: 'x', pluginId: 'Bad_Id', gameVersion: 'demo' }));
});

test('工程 → 补丁：副本一起写，描述替换作用到所有描述字段', () => {
  let p = newProject({ id: 'p1', name: '测试', pluginId: 'demo-plugin', gameVersion: 'demo@B' });
  p = setNumber(p, { file: 'bands', id: 'band_demo', path: ['buffs', 0, 'bb', 'atk'], value: 0.25 }, 0.2);
  p = setText(p, { file: 'bands', id: 'band_demo', replace: { from: '+20%', to: '+25%' } });
  const tables = { bands, bonds };
  const { ops, problems } = toPatchOps(p, (f) => tables[f]);
  assert.deepEqual(problems, []);
  const paths = ops.map((o) => o.path.join('.'));
  assert.deepEqual(paths.slice(0, 3), ['buffs.0.bb.atk', 'params.atk', 'skills.0.buffs.0.bb.atk']);
  const desc = ops.filter((o) => typeof o.value === 'string');
  assert.deepEqual(desc.map((o) => o.path.join('.')), ['desc', 'descRaw', 'skills.0.desc']);
  assert.ok(desc[1].value.includes('<@ba.vup>+25%</>'));
  assert.ok(desc.every((o) => o.value.includes('120秒')));
});

test('工程 → 补丁：找不到的记录、字段和文字作为问题返回', () => {
  let p = newProject({ id: 'p1', name: '测试', pluginId: 'demo-plugin', gameVersion: 'demo@B' });
  p = setNumber(p, { file: 'bonds', id: 'noShip', path: ['bb', 'atk_base'], value: 1 }, 0);
  p = setNumber(p, { file: 'bonds', id: 'testShip', path: ['bb', 'nope'], value: 1 }, 0);
  p = setText(p, { file: 'bands', id: 'band_demo', replace: { from: '不存在的文字', to: 'x' } });
  const { ops, problems } = toPatchOps(p, (f) => ({ bonds, bands })[f]);
  assert.equal(ops.length, 0);
  assert.equal(problems.length, 3);
  const q = removeChange(p, changeKey(p.changes[0]));
  assert.equal(q.changes.length, 2);
});

test('bumpPatch', () => {
  assert.equal(bumpPatch('0.1.9'), '0.1.10');
  assert.equal(bumpPatch('bad'), '0.1.0');
});

test('freePluginId：拷贝工程时插件 id 不和别的工程重名', () => {
  assert.equal(freePluginId('edit-0f1e9f48', 'abcd1234', []), 'edit-abcd1234');
  assert.equal(freePluginId('laterano', 'abcd1234', ['laterano']), 'laterano-2');
  assert.equal(freePluginId('laterano', 'abcd1234', ['laterano', 'laterano-2']), 'laterano-3');
  const long = 'a'.repeat(32);
  const id = freePluginId(long, 'abcd1234', [long]);
  assert.equal(id, `${'a'.repeat(30)}-2`);
  assert.equal(freePluginId('ab-', 'abcd1234', []), 'ab-2');
});
