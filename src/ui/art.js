// 官方美术的预览图（召唤物外观、盟约图标）。原版尚未下载美术时无法读取图片，显示替代文字；
// 美术下载完成后（artChanged）所有预览图重新读取一次，无需重新打开页面。
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

let version = 0;
const listeners = new Set();

/** 美术下载完成：通知所有预览图重新读取。 */
export function artChanged() {
  version++;
  for (const f of listeners) f(version);
}

/**
 * @param {{ src: string, fallback: any, title?: string }} props fallback：无法读取图片时显示的内容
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
