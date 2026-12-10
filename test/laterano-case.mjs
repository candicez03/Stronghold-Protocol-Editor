// 验收用的“拉特兰测试用例”，任何一期都能做：
// - 有拉特兰的一期：改官方拉特兰（开技能弹药的官方数值、去掉 6 人档换成信仰和面机、弹药效果），
//   再加人（商店 + 自选）、给成员加特质（获得时、休整期结束时）。
// - 没有拉特兰的一期：把别的期商店里的拉特兰干员加进商店，新建“拉特兰”盟约（开技能弹药 +5%、每层 +1.5%，
//   3 人档冰淇淋机，6 人档信仰和面机和弹药效果），同样给成员加特质。
// 两种都带一个上传图片的召唤物（冰淇淋机）和一个有技能的召唤物（信仰和面机）。
import fs from 'node:fs';
import { newProject, setNumber } from '../src/core/project.js';
import { addBond, updateBond, setAddon } from '../src/core/bonds.js';
import { addSummon, updateSummon, summonRecordId } from '../src/core/summons.js';
import { setJoin, setTrait, newTraitEffect } from '../src/core/traits.js';
import { setRoster, isShopRecord, rosterChessIds } from '../src/core/roster.js';
import { projectTables } from '../src/server/exporter.js';
import { Catalog } from '../src/server/catalog.js';

const ICON = fs.readFileSync(new URL('./fixtures/icon.png', import.meta.url)).toString('base64');
const SKILL = { name: '打发', kind: 'ammo', spCost: 50, spPerSec: 1, ammo: 5, perAttack: 5, atkPct: 1.5, bat: 0.8, attack: 'pierce', scale: 5, trigger: 'members' };

/** 所有期里商店卖过的拉特兰干员 */
export function lateranoOperators(inst) {
  const ids = new Set();
  for (const v of inst.versions) for (const r of Object.values(inst.table(v.id, 'chess'))) if (isShopRecord(r) && (r.bonds ?? []).includes('lateranoShip')) ids.add(r.charId);
  return ids;
}

/**
 * @param {import('../src/server/install.js').GameInstall} inst
 * @returns {{ project: any, official: boolean, bondId: string, pieces: string[], added: string[], tokens: { ice: string, mixer: string },
 *   traits: { prepEnd: string, gain: string }, ammo: { base: number, perLayer: number }, tiers: { normal: string, elite: string, tier: number }[] }}
 *   pieces：盟约成员的普通棋子（对局里用）；added：放回商店的新棋子；traits：加了特质的干员（休整期结束时 +5 层和获得时 +7 资金、获得时 +3 层）；
 *   tiers：改了商店阶级的干员（一名官方商店干员；没有拉特兰的一期再加一名放回商店的）
 */
export function lateranoCase(inst, version, pluginId) {
  const chess = inst.table(version, 'chess');
  const bonds = inst.table(version, 'bonds');
  const backups = inst.table(version, 'backups');
  const diy = backups.diy?.operators ?? {};
  const pool = new Set(backups.diy?.ownedPool ?? []);
  const lat = lateranoOperators(inst);
  let p = newProject({ id: pluginId, name: '拉特兰测试用例', pluginId, gameVersion: version });

  const ice = addSummon(p, {});
  p = updateSummon(ice.project, ice.summon.key, { name: '冰淇淋机', style: 'melee', stats: { maxHp: 3456, atk: 321, def: 100 }, look: { png: ICON } });
  const mixer = addSummon(p, {});
  p = updateSummon(mixer.project, mixer.summon.key, { name: '信仰和面机', style: 'line', stats: { atk: 500, bat: 0.5 }, atkScale: 2, look: { png: ICON }, skill: SKILL });
  const sixTier = [
    { kind: 'summon', summon: mixer.summon.key, count: 2, place: 'left', atkPerLayer: 0.02, aspdPerLayer: 1 },
    { kind: 'ammoSummon', summon: mixer.summon.key, ammo: 5, sp: 1 },
    { kind: 'ammoAtk', value: 0.03, cap: 0 },
  ];

  if (bonds.lateranoShip) {
    // 官方拉特兰：开技能弹药量的官方数值改成 8%
    const detail = new Catalog(inst, version).detail('bond', 'lateranoShip');
    const field = detail.fields.find((f) => f.path.join('.') === 'bb.base_ammo_percent');
    if (field) p = setNumber(p, { file: detail.file, id: 'lateranoShip', path: field.path, value: 0.08 }, field.value);
    const drop = (bonds.lateranoShip.thresholds ?? []).length;
    p = setAddon(p, 'lateranoShip', {
      dropTiers: drop >= 2 ? [drop] : [],
      effects: [{ tier: 1, kind: 'summon', summon: ice.summon.key, count: 1 }, ...sixTier.map((e) => ({ ...e, tier: drop }))],
    });
    // 加人：一名不在拉特兰里的商店干员、一名自选干员
    const joiner = Object.values(chess).find((r) => isShopRecord(r) && !(r.bonds ?? []).includes('lateranoShip') && Object.values(chess).some((x) => x.charId === r.charId && x.isGolden));
    const diyJoiner = [...pool].find((c) => diy[c] && !(diy[c].bonds ?? []).includes('lateranoShip'));
    p = setJoin(p, 'lateranoShip', { members: [joiner.charId], diyMembers: diyJoiner ? [diyJoiner] : [] });
    const gainer = Object.values(chess).find((r) => isShopRecord(r) && (r.bonds ?? []).includes('lateranoShip')).charId;
    p = traits(p, 'lateranoShip', joiner.charId, gainer);
    const normalOf = (c) => Object.values(chess).find((r) => isShopRecord(r) && r.charId === c).chessId;
    const members = [...new Set(Object.values(chess).filter((r) => isShopRecord(r) && (r.bonds ?? []).includes('lateranoShip')).map((r) => r.charId))];
    // 特质的两名干员排在前面（第一回合就上场）
    const order = [joiner.charId, gainer, ...members.filter((c) => c !== gainer)];
    const bb = bonds.lateranoShip.bb ?? {};
    const re = retier(p, chess, [joiner.charId, ...members]);
    p = re.project;
    return {
      tiers: re.tiers,
      project: p, official: true, bondId: 'lateranoShip', pieces: order.map(normalOf), added: [],
      tokens: { ice: summonRecordId(pluginId, ice.summon.key), mixer: summonRecordId(pluginId, mixer.summon.key) },
      traits: { prepEnd: joiner.charId, gain: gainer },
      ammo: { base: field ? 0.08 : Number(bb.base_ammo_percent) || 0, perLayer: Number(bb.ammo_percent_per_stack) || 0 },
    };
  }

  // 没有拉特兰：别的期商店里的拉特兰干员加进商店（能自选的从自选里去掉）
  const inShop = (c) => Object.values(chess).some((r) => isShopRecord(r) && r.charId === c);
  const toAdd = [...lat].filter((c) => !inShop(c));
  p = setRoster(p, { shop: Object.fromEntries(toAdd.map((c) => [c, true])) }, { inShop, inPool: (c) => pool.has(c) });
  // 一名加进商店后能自选的干员被自动从自选里去掉
  if (toAdd.some((c) => pool.has(c)) && !toAdd.filter((c) => pool.has(c)).every((c) => p.roster.diy[c] === false)) throw new Error('加进商店的干员没有从自选里去掉');
  const eff = projectTables(p, inst).tableOf('chess');
  const members = [...lat].filter((c) => Object.values(eff).some((r) => isShopRecord(r) && r.charId === c));
  const diyMembers = [...pool].filter((c) => !lat.has(c) && (diy[c]?.powers ?? []).includes('laterano')).slice(0, 2);
  const b = addBond(p, {});
  p = updateBond(b.project, b.bond.key, {
    name: '拉特兰', thresholds: [3, 6], members, diyMembers, icon: { ref: 'lateranoShip' },
    effects: [
      { tier: 1, kind: 'ammoGain', base: 0.05, perLayer: 0.015 },
      { tier: 1, kind: 'summon', summon: ice.summon.key, count: 1 },
      ...sixTier.map((e) => ({ ...e, tier: 2 })),
    ],
  });
  const bondId = `bond_x_${pluginId.replace(/-/g, '_')}_${b.bond.key}`;
  // 特质：一名加进商店的干员（新棋子）和一名本来就在商店里的
  const native = members.find((c) => !toAdd.includes(c)) ?? members[1];
  const first = toAdd[0] ?? members[0];
  p = traits(p, bondId, first, native);
  const normalOf = (c) => (toAdd.includes(c) ? rosterChessIds(pluginId, c).normal : Object.values(chess).find((r) => isShopRecord(r) && r.charId === c).chessId);
  const order = [first, native, ...members.filter((c) => c !== first && c !== native)];
  const re = retier(p, chess, members, toAdd.find((c) => c !== first));
  p = re.project;
  return {
    tiers: re.tiers,
    project: p, official: false, bondId, pieces: order.map(normalOf), added: toAdd.map((c) => rosterChessIds(pluginId, c).normal),
    tokens: { ice: summonRecordId(pluginId, ice.summon.key), mixer: summonRecordId(pluginId, mixer.summon.key) },
    traits: { prepEnd: first, gain: native },
    ammo: { base: 0.05, perLayer: 0.015 },
  };
}

/**
 * 改商店阶级：一名不在盟约里的官方商店干员（有精锐棋子）改成离它最远的一阶；added 是放回商店的一名干员，也改一阶。
 * @returns {{ project: any, tiers: { normal: string, elite: string, tier: number }[] }}
 */
function retier(p, chess, avoid, added) {
  const shop = Object.values(chess).filter(isShopRecord);
  const tiers = [...new Set(shop.map((r) => r.tier))].sort((a, b) => a - b);
  const far = (t) => (Math.abs(tiers[0] - t) >= Math.abs(tiers.at(-1) - t) ? tiers[0] : tiers.at(-1));
  const op = shop.find((r) => !avoid.includes(r.charId) && chess[r.goldenId]?.isGolden);
  const tierOf = (c) => shop.find((r) => r.charId === c)?.tier ?? null;
  const want = { [op.charId]: far(op.tier) };
  const out = [{ normal: op.chessId, elite: op.goldenId, tier: want[op.charId] }];
  if (added) {
    const ids = rosterChessIds(p.pluginId, added);
    // 放回商店的干员的官方阶级是那一期的（不知道的话就随便挑一阶，和官方一样的设置不会记下）
    want[added] = tiers.find((t) => t !== tiers.at(-1)) ?? tiers[0];
    out.push({ normal: ids.normal, elite: ids.elite, tier: want[added] });
  }
  p = setRoster(p, { tier: want }, { inShop: (c) => !!tierOf(c), inPool: () => false, tierOf });
  return { project: p, tiers: out.filter((x) => p.roster?.tier?.[x.normal === op.chessId ? op.charId : added] === x.tier) };
}

/** 休整期结束时盟约层数 +5/+9、获得时资金；另一名获得时盟约层数 +3/+6 */
function traits(p, bond, a, b) {
  const prepEnd = { ...newTraitEffect('prepEnd.bond', [], { bond }), normal: { count: 5 }, elite: { count: 9 } };
  const gainFunds = { ...newTraitEffect('gain.funds', [prepEnd]), normal: { amount: 7 }, elite: { amount: 8 } };
  p = setTrait(p, a, { keepOfficial: true, effects: [prepEnd, gainFunds] });
  if (b && b !== a) p = setTrait(p, b, { effects: [{ ...newTraitEffect('gain.bond', [], { bond }), normal: { count: 3 }, elite: { count: 6 } }] });
  return p;
}
