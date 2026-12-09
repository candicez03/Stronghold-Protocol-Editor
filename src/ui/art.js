// 官方美术的预览图（召唤物外观、盟约图标）。原版还没下载美术时图片读不到，显示替代的文字；
// 美术下载完（artChanged）所有预览图重新读一次，不用重开页面。
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

let version = 0;
const listeners = new Set();

/** 美术下载完成：让所有预览图重新读。 */
export function artChanged() {
  version++;
  for (const f of listeners) f(version);
}

/**
 * @param {{ src: string, fallback: any, title?: string }} props fallback：读不到图片时显示的东西
 */
export function ArtImage({ src, fallback, title = '' }) {
  const [v, setV] = useState(version);
  const [broken, setBroken] = useState(null);
  useEffect(() => {
    listeners.add(setV);
    return () => listeners.delete(setV);
  }, []);
  const url = src.startsWith('data:') ? src : `${src}${src.includes('?') ? '&' : '?'}v=${v}`;
  if (broken === url) return fallback;
  return html`<img key=${url} src=${url} alt="" title=${title} onError=${() => setBroken(url)} />`;
}
