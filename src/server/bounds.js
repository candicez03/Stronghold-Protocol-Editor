// 数值的允许范围：直接使用原版的界限规则（shared/plugins/officialBounds.js、limits.js），
// 使编辑器在输入时即可提示，而不必等到导出检查才报错。导出时仍以原版检查器的结果为准。
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/** @type {WeakMap<object, Map<string, object>>} install → versionId → 快照 */
const cache = new WeakMap();

/**
 * 某个游戏版本的界限查询器。
 * @param {import('./install.js').GameInstall} install @param {string} versionId
 * @returns {Promise<(key: string) => { max: number, min: number, officialMax: number, positiveMin: number } | null>}
 */
export async function boundsFor(install, versionId) {
  const load = (rel) => import(pathToFileURL(path.join(install.root, rel)).href);
  let mods;
  try {
    mods = await Promise.all([load('shared/plugins/officialBounds.js'), load('shared/plugins/limits.js')]);
  } catch {
    // 原版中没有这两个模块（安装不完整或测试用的模拟原版）：不提示范围，导出时由检查器把关
    return () => null;
  }
  const [{ officialBoundsOf, BOUND_TABLES }, { dataBound, isStepKey }] = mods;
  if (!cache.has(install)) cache.set(install, new Map());
  const perVersion = cache.get(install);
  if (!perVersion.has(versionId)) {
    const dir = install.dataDir(versionId);
    const data = {};
    for (const name of BOUND_TABLES) {
      const file = path.join(dir, `${name}.json`);
      if (fs.existsSync(file)) data[name] = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    perVersion.set(versionId, officialBoundsOf(data));
  }
  const snap = perVersion.get(versionId);
  const STEP_TICK = 1 / 30;
  return (key) => {
    const officialMax = Object.hasOwn(snap.bb, key) ? snap.bb[key] : null;
    const cap = dataBound(officialMax);
    const officialMin = Object.hasOwn(snap.bbMin, key) ? snap.bbMin[key] : 0;
    const positiveMin = isStepKey(key) ? (officialMin > 0 ? officialMin / 10 : STEP_TICK / 10) : 0;
    return { max: cap, min: -cap, officialMax: officialMax ?? 0, positiveMin };
  };
}
