// 用指针事件实现的拖动（不用 HTML5 拖放）：Safari、Firefox 里从按钮上按住拖、触屏拖都能用。
//
// 用法：const dnd = usePointerDrag((item, zone) => …)；
//   要拖的东西：<span ...${dnd.handle(item, '显示在指针旁边的字')}>
//   放下的地方：<div data-drop="shop" class=${dnd.over === 'shop' ? 'drop-over' : ''}>
//   页面里放一次 ${dnd.ghost}
// 按下后移动超过几像素才算拖动；拖过以后松开不会再触发一次点击（不会顺带点到名字或勾选框）。
import { h } from 'preact';
import { useState, useRef, useEffect } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);
const THRESHOLD = 5;

/**
 * @template T
 * @param {(item: T, zone: string) => void} onDrop 在某个 data-drop 上松开时调用
 * @returns {{ item: T | null, over: string | null, handle: (item: T, label: string) => Record<string, any>, ghost: any }}
 */
export function usePointerDrag(onDrop) {
  const [state, setState] = useState(null); // { item, label, x, y, over }
  const pending = useRef(null);
  const drop = useRef(onDrop);
  drop.current = onDrop;

  useEffect(() => () => pending.current?.cleanup(), []);

  const zoneAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest?.('[data-drop]')?.getAttribute('data-drop') ?? null;
  };

  const handle = (item, label) => ({
    'data-drag': '1',
    onPointerDown: (e) => {
      if (e.button !== 0 || pending.current) return;
      const p = { item, label, x0: e.clientX, y0: e.clientY, moved: false, over: null };
      const move = (ev) => {
        if (!p.moved) {
          if (Math.abs(ev.clientX - p.x0) + Math.abs(ev.clientY - p.y0) < THRESHOLD) return;
          p.moved = true;
          document.body.classList.add('pd-dragging');
        }
        ev.preventDefault();
        p.over = zoneAt(ev.clientX, ev.clientY);
        setState({ item, label, x: ev.clientX, y: ev.clientY, over: p.over });
      };
      const up = (ev) => {
        const moved = p.moved;
        const zone = moved ? zoneAt(ev.clientX, ev.clientY) : null;
        p.cleanup();
        if (!moved) return;
        // 拖过以后的这次松开不算点击
        const swallow = (ce) => {
          ce.stopPropagation();
          ce.preventDefault();
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
        if (zone) drop.current(item, zone);
      };
      const cancel = () => p.cleanup();
      p.cleanup = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        document.body.classList.remove('pd-dragging');
        pending.current = null;
        setState(null);
      };
      pending.current = p;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
    },
  });

  const ghost = state
    ? html`<div class="pd-ghost" style=${`left:${state.x + 12}px;top:${state.y + 8}px`} aria-hidden="true">${state.label}</div>`
    : null;
  return { item: state?.item ?? null, over: state?.over ?? null, handle, ghost };
}
