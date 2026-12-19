// 编辑页共用的可选项：干员、势力、装备、图标、随机池、盟约。所有组件共用一份；打开页面时先用已有的，同时在后台重新读取（例如刚新建了盟约）。
import { useEffect, useState } from 'preact/hooks';
import { api } from './api.js';

/** @type {{ value: any | null, loading: Promise<any> | null }} value：已读取的选项；loading：进行中的读取 */
let cache = { value: null, loading: null };
/** 正在显示的组件：读取完成或重新读取后一起更新 */
const listeners = new Set();

function load() {
  if (cache.loading) return cache.loading;
  const mine = cache;
  mine.loading = api.bondOptions().then((value) => {
    // 读取期间又清除过缓存（切换工程、商店和自选有变化）：丢弃这次的结果
    if (mine !== cache) return load();
    mine.value = value;
    for (const set of listeners) set(value);
    return value;
  }).finally(() => {
    mine.loading = null;
  });
  return mine.loading;
}

export function useBondOptions() {
  const [options, setOptions] = useState(cache.value);
  useEffect(() => {
    listeners.add(setOptions);
    // 首次渲染之后、订阅之前可能刚好读取完成
    if (cache.value) setOptions(cache.value);
    load().catch(() => {});
    return () => listeners.delete(setOptions);
  }, []);
  return options;
}

/** 切换工程后需要重新读取选项（游戏版本可能不同）。 */
export function resetBondOptions() {
  cache = { value: null, loading: null };
}

/** 商店和自选有变化：重新读取选项，正在显示的组件立即更新。 */
export async function refreshBondOptions() {
  resetBondOptions();
  await load();
}

export const factionName = (f) => (f.label ? f.label : f.id);
