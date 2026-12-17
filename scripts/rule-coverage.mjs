#!/usr/bin/env node
// 官方说明解析为积木的覆盖率：读取本机的原版（所有游戏版本），每一行说明尝试用 rules/parse.js 解析，
// 按特质、盟约、策略分别统计识别出的行，并列出无法识别的示例。只在本机运行，输出不进入仓库（其中含游戏文字）。
//
//   node scripts/rule-coverage.mjs --game <原版目录> [--show 20] [--shapes 30]
//   --shapes：把无法识别的行按句式归类（数字换成 N），按出现次数列出最常见的句式，用于决定下一步补哪种写法
import { openInstall } from '../src/server/install.js';
import { parseLine, cleanText } from '../src/core/rules/parse.js';
import { templateParams } from '../src/core/rules/parse/template.js';
import { triggeredParts, officialTraitText } from '../src/core/traits.js';
import { poolList, poolOdds } from '../src/core/rules/pools.js';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const game = opt('--game', process.env.SP_GAME_DIR);
if (!game) {
  console.error('用法：node scripts/rule-coverage.mjs --game <原版目录>');
  process.exit(2);
}
const show = Number(opt('--show', 15));
const shapes = Number(opt('--shapes', 0));
/** 句式：数字换成 N，【盟约名】换成【X】。 */
const shapeOf = (line) => line.replace(/\d+(?:\.\d+)?/g, 'N').replace(/【[^】]+】/g, '【X】');
const inst = await openInstall(game);

/** 类别 → Map(行 → 是否识别) */
const seen = { 特质: new Map(), 盟约: new Map(), 策略: new Map() };
for (const v of inst.versions) {
  const bonds = inst.table(v.id, 'bonds');
  const items = inst.table(v.id, 'items');
  const byName = new Map(Object.entries(bonds).map(([id, r]) => [r.name, id]));
  // 同名的普通和进阶装备取普通的（与编辑器的装备清单相同）
  // 进阶装备的名字前加“进阶”（与编辑器的装备列表相同）
  const itemByName = new Map(Object.entries(items).map(([id, r]) => [r.isGolden ? `进阶${r.name}` : r.name, id]));
  const chessByName = new Map(Object.values(inst.table(v.id, 'chess')).filter((r) => !r.isGolden).map((r) => [r.name, r.charId]));
  const chess = inst.table(v.id, 'chess');
  const pools = poolList(inst.table(v.id, 'choices').pools, (id) => chess[id]?.charId);
  const base = {
    bondByName: (n) => byName.get(n) ?? null, itemByName: (n) => itemByName.get(n) ?? null, chessByName: (n) => chessByName.get(n) ?? null,
    poolOdds: (q) => poolOdds(pools, q),
    itemsEndingWith: (x) => Object.entries(items).filter(([, r]) => !r.isGolden && r.name !== x && String(r.name).endsWith(x)).map(([id]) => id),
  };
  const add = (cat, line, ctx) => {
    const key = cleanText(line);
    if (!key || seen[cat].get(key)) return;
    const got = parseLine(line, ctx);
    // [] 表示“不是效果”的行（策略名、提示），不计入
    if (Array.isArray(got) && !got.length) return;
    seen[cat].set(key, !!got);
  };
  // 特质：棋子上显示的官方特质（与编辑器中“官方特质”一栏相同），由另一行触发的部分不单独计
  const garrisons = inst.table(v.id, 'garrisons');
  for (const piece of Object.values(inst.table(v.id, 'chess'))) {
    const ids = piece.garrisonIds ?? [];
    const parts = triggeredParts(ids, garrisons);
    for (const id of ids) {
      const r = garrisons[id];
      if (!r || r.operatorTrait || parts.has(id)) continue;
      // 精锐特质（_b）：原版的装备随机池对精锐使用另一组权重
      for (const line of officialTraitText(r).split('\n')) add('特质', line, { ...base, attach: 'trait', elite: /_b$/.test(id) });
    }
  }
  for (const r of Object.values(bonds)) {
    const th = r.thresholds ?? [];
    const ctx = { ...base, attach: 'addon', thisBond: r.name, tierOf: (n) => (th.indexOf(n) >= 0 ? th.indexOf(n) + 1 : null), templateParams: templateParams(r) };
    for (const line of String(r.effectDesc ?? r.desc ?? '').split('\n')) add('盟约', line, ctx);
  }
  for (const r of Object.values(inst.table(v.id, 'bands'))) {
    for (const line of String(r.desc ?? '').split('\n')) add('策略', line, { ...base, attach: 'band' });
  }
}
let all = 0;
let ok = 0;
for (const [cat, m] of Object.entries(seen)) {
  const n = m.size;
  const k = [...m.values()].filter(Boolean).length;
  all += n;
  ok += k;
  console.log(`${cat}：${k} / ${n} 行认出来（${n ? Math.round((k / n) * 100) : 0}%）`);
  const miss = [...m].filter(([, v]) => !v).map(([l]) => l);
  for (const l of miss.slice(0, show)) console.log(`  认不出来：${l}`);
  if (miss.length > show) console.log(`  ……还有 ${miss.length - show} 行`);
  if (shapes) {
    const count = new Map();
    for (const l of miss) count.set(shapeOf(l), (count.get(shapeOf(l)) ?? 0) + 1);
    const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, shapes);
    console.log(`  最常见的句式（共 ${count.size} 种）：`);
    for (const [shape, n] of top) console.log(`    ${String(n).padStart(3)} × ${shape}`);
  }
}
console.log(`合计：${ok} / ${all}（${all ? Math.round((ok / all) * 100) : 0}%）`);
