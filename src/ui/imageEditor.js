// 上传图片的编辑器：缩放、拖动、透明色，旁边显示游戏中的效果。召唤物外观和盟约图标共用。
import { h } from 'preact';
import { useState, useEffect, useRef, useMemo } from 'preact/hooks';
import htm from 'htm';
import {
  OUTPUT_SIZE,
  TARGETS,
  autoPlace,
  borderColor,
  colorName,
  contentBox,
  fromHex,
  keyOut,
  placement,
  sideLimits,
  sourcePoint,
  toHex,
  transparentShare,
  zoomAt,
} from './core/image.js';

const html = htm.bind(h);

/** 编辑区的边长（CSS 像素）。 */
const STAGE = 320;
/** 读入原图的最大边长：更大的图片先缩小，避免去背景和拖动时卡顿。 */
const MAX_SOURCE = 1024;
const MAX_FILE = 20 * 1024 * 1024;
const MAX_PNG = 512 * 1024;
const TOLERANCE = 0.12;

/** 游戏中召唤物菱形框的颜色（没有稀有度的召唤物为灰色）。 */
const SUMMON_FRAME = '#9aa5a0';
/** 游戏中盟约图标剪影的颜色：点亮时和未点亮时。 */
const BOND_LIT = '#d1d1d1';
const BOND_DIM = '#999999';

/**
 * 读取图片的像素。source：用户选择的文件，或工程中已保存的 PNG（base64）。
 * @returns {Promise<{ w: number, h: number, px: Uint8ClampedArray }>}
 */
async function loadPixels(source) {
  if (typeof source !== 'string' && source.size > MAX_FILE) throw new Error('图片过大（超过 20 MB）。');
  const url = typeof source === 'string' ? `data:image/png;base64,${source}` : URL.createObjectURL(source);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取这张图片，请换一张 PNG、JPG 或 WebP 图片。'));
      el.src = url;
    });
    const k = Math.min(1, MAX_SOURCE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const hh = Math.max(1, Math.round(img.naturalHeight * k));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = hh;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, hh);
    return { w, h: hh, px: ctx.getImageData(0, 0, w, hh).data };
  } finally {
    if (typeof source !== 'string') URL.revokeObjectURL(url);
  }
}

function canvasOf(px, w, hh) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hh;
  c.getContext('2d').putImageData(new ImageData(px, w, hh), 0, 0);
  return c;
}

/** 按 view 把处理后的图片绘制到边长为 size 的画布上（输出和预览共用）。 */
function drawSquare(ctx, img, view, size) {
  const p = placement(view, img.width, img.height, size);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, p.x, p.y, p.w, p.h);
}

/**
 * 游戏中的召唤物菱形头像（160×160 贴图），按 size 缩放后绘制在以 (x, y) 为起点的方块中。
 * square：输出的正方形图片（画布）。
 */
function drawDiamond(ctx, square, x, y, size) {
  const S = 160;
  const hS = S / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / S, size / S);
  const path = (inset) => {
    ctx.beginPath();
    ctx.moveTo(hS, inset);
    ctx.lineTo(S - inset, hS);
    ctx.lineTo(hS, S - inset);
    ctx.lineTo(inset, hS);
    ctx.closePath();
  };
  ctx.save();
  ctx.shadowColor = SUMMON_FRAME;
  ctx.shadowBlur = 14 * (size / S);
  path(10);
  ctx.fillStyle = '#0d1112';
  ctx.fill();
  ctx.restore();
  ctx.save();
  path(16);
  ctx.clip();
  ctx.fillStyle = '#1b2224';
  ctx.fillRect(0, 0, S, S);
  const side = (S - 20) * 1.02;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(square, hS - side / 2, hS - side / 2, side, side);
  const shade = ctx.createLinearGradient(0, 0, 0, S);
  shade.addColorStop(0.55, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, S, S);
  ctx.restore();
  path(12);
  ctx.lineWidth = 7;
  ctx.strokeStyle = SUMMON_FRAME;
  ctx.stroke();
  path(12);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.stroke();
  ctx.restore();
}

/** 盟约图标在游戏中的效果：在圆盘中央 66% 的方框中绘制剪影。 */
function drawBondDisc(ctx, square, x, y, size, lit) {
  const r = size / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + r, y + r, r - 2, 0, Math.PI * 2);
  ctx.fillStyle = '#1e2326';
  ctx.fill();
  ctx.lineWidth = Math.max(2, size * 0.06);
  ctx.strokeStyle = lit ? '#c9a24a' : '#4a5155';
  ctx.stroke();
  const box = size * 0.66;
  const tmp = document.createElement('canvas');
  tmp.width = tmp.height = Math.ceil(box * 2);
  const t = tmp.getContext('2d');
  t.imageSmoothingQuality = 'high';
  t.drawImage(square, 0, 0, tmp.width, tmp.height);
  t.globalCompositeOperation = 'source-in';
  t.fillStyle = lit ? BOND_LIT : BOND_DIM;
  t.fillRect(0, 0, tmp.width, tmp.height);
  ctx.drawImage(tmp, x + (size - box) / 2, y + (size - box) / 2, box, box);
  ctx.restore();
}

/** 棋盘格：表示透明区域。 */
function checker(ctx, size, cell = 10) {
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      ctx.fillStyle = ((x + y) / cell) % 2 ? '#c8c8c8' : '#ececec';
      ctx.fillRect(x, y, cell, cell);
    }
  }
}

/**
 * @param {{ target: 'summon' | 'bond', source: File | string, onDone: (png: string) => Promise<void> | void, onCancel: () => void }} props
 */
export function ImageEditor({ target, source, onDone, onCancel }) {
  const [src, setSrc] = useState(null); // { w, h, px }
  const [error, setError] = useState(null);
  const [key, setKey] = useState({ on: false, color: null, tolerance: TOLERANCE, edgeOnly: true });
  const [view, setView] = useState(null);
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const stage = useRef(null);
  const drag = useRef(null);

  // 读取图片；自动识别背景色、自动摆放
  useEffect(() => {
    let alive = true;
    loadPixels(source).then(
      (s) => {
        if (!alive) return;
        const bg = transparentShare(s.px) < 0.02 ? borderColor(s.px, s.w, s.h) : null;
        const k = { on: !!bg, color: bg, tolerance: TOLERANCE, edgeOnly: true };
        const keyed = bg ? keyOut(s.px, s.w, s.h, k) : s.px;
        setSrc(s);
        setKey(k);
        setView(autoPlace(contentBox(keyed, s.w, s.h), s.w, s.h, target, transparentShare(keyed) > 0.02));
        setNote(bg ? `已识别出背景为${colorName(bg)}并设为透明。如果不正确，可以关闭此选项，或者在图上点选其他颜色。` : null);
      },
      (err) => alive && setError(err.message),
    );
    return () => {
      alive = false;
    };
  }, [source]);

  // 去背景后的像素和画布
  const keyed = useMemo(() => {
    if (!src) return null;
    const px = key.on && key.color ? keyOut(src.px, src.w, src.h, key) : src.px;
    return { px, canvas: canvasOf(px, src.w, src.h), cutout: transparentShare(px) > 0.02 };
  }, [src, key.on, key.color, key.tolerance, key.edgeOnly]);

  // 输出的正方形（用于预览；点击“用这张”时按同样方法再绘制一次）
  const square = useMemo(() => {
    if (!keyed || !view) return null;
    const c = document.createElement('canvas');
    c.width = c.height = OUTPUT_SIZE;
    drawSquare(c.getContext('2d'), keyed.canvas, view, OUTPUT_SIZE);
    return c;
  }, [keyed, view]);

  // 编辑区
  useEffect(() => {
    const c = stage.current;
    if (!c || !keyed || !view) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.height = Math.round(STAGE * dpr);
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    checker(ctx, STAGE);
    drawSquare(ctx, keyed.canvas, view, STAGE);
    if (TARGETS[target].region === 'diamond') {
      // 菱形外侧在游戏中不可见：压暗显示
      const r = TARGETS.summon.reach * STAGE;
      const m = STAGE / 2;
      ctx.beginPath();
      ctx.rect(0, 0, STAGE, STAGE);
      ctx.moveTo(m, m - r);
      ctx.lineTo(m - r, m);
      ctx.lineTo(m, m + r);
      ctx.lineTo(m + r, m);
      ctx.closePath();
      ctx.fillStyle = 'rgba(20,22,26,0.6)';
      ctx.fill('evenodd');
      ctx.beginPath();
      ctx.moveTo(m, m - r);
      ctx.lineTo(m + r, m);
      ctx.lineTo(m, m + r);
      ctx.lineTo(m - r, m);
      ctx.closePath();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [keyed, view, target]);

  // 预览
  const diamondBig = useRef(null);
  const diamondBoard = useRef(null);
  const bondDiscs = useRef(null);
  useEffect(() => {
    if (!square) return;
    if (target === 'summon') {
      const big = diamondBig.current?.getContext('2d');
      if (big) {
        big.clearRect(0, 0, 160, 160);
        drawDiamond(big, square, 0, 0, 160);
      }
      const board = diamondBoard.current?.getContext('2d');
      if (board) {
        // 三格宽的一小块场地：召唤物站在中间一格
        const tile = 64;
        board.fillStyle = '#2b3033';
        board.fillRect(0, 0, tile * 3, tile * 2);
        for (let y = 0; y < 2; y++) {
          for (let x = 0; x < 3; x++) {
            board.fillStyle = (x + y) % 2 ? '#3a4044' : '#353b3f';
            board.fillRect(x * tile + 1, y * tile + 1, tile - 2, tile - 2);
          }
        }
        const size = tile * 0.78;
        const cx = tile * 1.5;
        const foot = tile * 1.5 - tile * 0.08;
        drawDiamond(board, square, cx - size / 2, foot - size, size);
      }
    } else {
      const ctx = bondDiscs.current?.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, 240, 80);
        drawBondDisc(ctx, square, 4, 4, 72, true);
        drawBondDisc(ctx, square, 88, 14, 56, false);
        drawBondDisc(ctx, square, 156, 22, 40, true);
      }
    }
  }, [square, target]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') (picking ? setPicking(false) : onCancel());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking, onCancel]);

  const limits = src ? sideLimits(src.w, src.h) : null;
  const setSide = (side) => setView((v) => zoomAt(v, 0.5, 0.5, Math.min(limits.max, Math.max(limits.min, side))));
  const uv = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height };
  };
  const onPointerDown = (e) => {
    if (!view) return;
    const { u, v } = uv(e);
    if (picking) {
      const p = sourcePoint(view, u, v);
      const x = Math.floor(p.x);
      const y = Math.floor(p.y);
      setPicking(false);
      if (x < 0 || y < 0 || x >= src.w || y >= src.h) return setNote('点击位置在图片外，请点击图片上的颜色。');
      const i = (y * src.w + x) * 4;
      if (src.px[i + 3] < 128) return setNote('此处已经是透明的。');
      const color = { r: src.px[i], g: src.px[i + 1], b: src.px[i + 2] };
      setKey((k) => ({ ...k, on: true, color }));
      setNote(`已把${colorName(color)}（${toHex(color)}）设为透明。`);
      return;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { u, v, view };
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const { u, v } = uv(e);
    setView({ ...d.view, cx: d.view.cx - (u - d.u) * d.view.side, cy: d.view.cy - (v - d.v) * d.view.side });
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onWheel = (e) => {
    if (!view) return;
    e.preventDefault();
    const { u, v } = uv(e);
    const side = Math.min(limits.max, Math.max(limits.min, view.side * Math.exp(e.deltaY * 0.0015)));
    setView(zoomAt(view, u, v, side));
  };

  const auto = () => {
    if (!keyed) return;
    setView(autoPlace(contentBox(keyed.px, src.w, src.h), src.w, src.h, target, keyed.cutout));
  };
  const done = async () => {
    if (!keyed || !view) return;
    const c = document.createElement('canvas');
    c.width = c.height = OUTPUT_SIZE;
    drawSquare(c.getContext('2d'), keyed.canvas, view, OUTPUT_SIZE);
    const data = c.toDataURL('image/png').split(',')[1];
    if (data.length * 0.75 > MAX_PNG) return setError('处理后的图片仍超过 512 KB，请换一张更简单的图片。');
    setBusy(true);
    setError(null);
    try {
      await onDone(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  // 缩放条：相对于“整张图片恰好放入”的百分比，对数刻度
  const fit = src ? Math.max(src.w, src.h) : 1;
  const zoom = view ? fit / view.side : 1;
  const bondOpaque = target === 'bond' && keyed && !keyed.cutout;

  return html`<div class="modal-backdrop">
    <div class="modal image-editor" role="dialog" aria-modal="true" aria-label="调整图片">
      <header>
        <h2>调整图片</h2>
        <button class="ghost" onClick=${onCancel} aria-label="关闭">✕</button>
      </header>
      <div class="image-editor-body">
        <div class="image-stage-col">
          ${!src && !error && html`<div class="image-stage loading muted">正在读取图片…</div>`}
          ${src &&
          html`<canvas
            ref=${stage}
            class=${`image-stage ${picking ? 'picking' : ''}`}
            style=${`width:${STAGE}px;height:${STAGE}px`}
            onPointerDown=${onPointerDown}
            onPointerMove=${onPointerMove}
            onPointerUp=${onPointerUp}
            onPointerCancel=${onPointerUp}
            onWheel=${onWheel}
          ></canvas>`}
          <p class="muted small">
            ${picking ? '在图上点击要设为透明的颜色（按 Esc 取消）。' : `拖动可以移动图片，滚轮或下方的滑块可以缩放。${target === 'summon' ? '虚线菱形以外的部分在游戏中不可见。' : ''}`}
          </p>
          ${src &&
          html`<div class="image-controls">
            <label class="slider">
              <span>缩放</span>
              <input
                type="range"
                min=${Math.log2(fit / limits.max)}
                max=${Math.log2(fit / limits.min)}
                step="0.01"
                value=${Math.log2(zoom)}
                aria-label="缩放"
                onInput=${(e) => setSide(fit / 2 ** Number(e.currentTarget.value))}
              />
              <span class="mono small">${Math.round(zoom * 100)}%</span>
            </label>
            <div class="input-row">
              <button class="small" onClick=${auto}>自动摆放</button>
              <span class="muted small">${target === 'summon' ? '去掉背景的图片会完整放入菱形，照片会像游戏中一样铺满。' : '主体放大到方框内。'}</span>
            </div>
            <fieldset class="key-box">
              <legend>
                <label><input type="checkbox" checked=${key.on} disabled=${!key.color} onChange=${(e) => { setKey({ ...key, on: e.currentTarget.checked }); setNote(null); }} /> 透明色</label>
              </legend>
              <div class="input-row">
                <input type="color" value=${key.color ? toHex(key.color) : '#ffffff'} aria-label="透明色"
                  onInput=${(e) => { const c = fromHex(e.currentTarget.value); if (c) { setKey({ ...key, on: true, color: c }); setNote(null); } }} />
                <button class=${`small ${picking ? 'active' : ''}`} onClick=${() => setPicking(!picking)}>在图上点选颜色</button>
              </div>
              <label class="slider">
                <span>容差</span>
                <input type="range" min="0" max="0.5" step="0.01" value=${key.tolerance} disabled=${!key.on} aria-label="容差"
                  onInput=${(e) => setKey({ ...key, tolerance: Number(e.currentTarget.value) })} />
                <span class="mono small">${Math.round(key.tolerance * 100)}</span>
              </label>
              <label class="check small">
                <input type="checkbox" checked=${key.edgeOnly} disabled=${!key.on} onChange=${(e) => setKey({ ...key, edgeOnly: e.currentTarget.checked })} />
                只去掉与图片边缘相连的部分（关闭后，主体中相同颜色的区域也会变透明）
              </label>
            </fieldset>
            ${note && html`<p class="small note">${note}</p>`}
          </div>`}
        </div>
        <div class="image-preview-col">
          <h3>游戏中的效果</h3>
          ${target === 'summon'
            ? html`<div class="previews">
                <figure><canvas ref=${diamondBig} width="160" height="160"></canvas><figcaption class="muted small">菱形头像（游戏中的贴图）</figcaption></figure>
                <figure><canvas ref=${diamondBoard} width="192" height="128"></canvas><figcaption class="muted small">站在格子上（大致大小）</figcaption></figure>
              </div>
              <p class="muted small">没有模型的单位在战斗中显示为这样的菱形，没有动作。图片的四个角会被裁掉，透明区域显示深色底。</p>`
            : html`<div class="previews">
                <figure><canvas ref=${bondDiscs} width="240" height="80"></canvas><figcaption class="muted small">点亮 / 未点亮 / 小图标（大致效果）</figcaption></figure>
              </div>
              <p class="muted small">游戏会把盟约图标显示为灰色剪影：不透明的区域都是同一种灰色，只能靠透明背景区分形状。</p>
              ${bondOpaque && html`<div class="warn-box small">这张图片没有透明区域，在游戏中会显示为一个灰色方块。请设置透明色，或者换一张透明背景的 PNG 图片。</div>`}`}
        </div>
      </div>
      <footer>
        ${error && html`<span class="error small">${error}</span>`}
        <span class="spacer"></span>
        <button onClick=${onCancel}>取消</button>
        <button class="primary" disabled=${!src || busy} onClick=${done}>用这张</button>
      </footer>
    </div>
  </div>`;
}
