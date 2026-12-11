// 上传图片的处理：去背景（透明色）、识别主体、自动摆放。只基于 RGBA 像素计算，界面和测试共用。
//
// 游戏绘制上传图片的方式（原版 0.4.x 的渲染代码）：
// - 召唤物：没有模型时绘制为“菱形头像”。图片以铺满方式缩放到 160×160 贴图中央约 143 像素的正方形中，
//   再裁成菱形（顶点距贴图边缘 16 像素），透明处露出深色底，下半部分略微压暗，外圈为按稀有度上色的边框。
//   菱形在战场上约占格子宽度的 0.78，位于格子中心上方。正方形图片的四个角不可见。
// - 盟约图标：放在圆盘中央 66% 的方框中，完整显示，但绘制为剪影：不透明处都变为浅灰色，
//   只有透明处能显示形状。没有透明背景的图片在游戏中是一个灰色方块。
//
// 编辑器统一输出边长为 OUTPUT_SIZE 的正方形 PNG：用户看到的正方形即插件中的图片。

/** 输出图片的边长（像素）。游戏的菱形贴图只用到约 143 像素，256 足够清晰。 */
export const OUTPUT_SIZE = 256;

/**
 * 两种用途。坐标按输出正方形的边长计算（0~1）。
 * summon.reach：菱形中心到顶点的距离；bond.margin：自动摆放时四周的留白。
 */
export const TARGETS = Object.freeze({
  summon: Object.freeze({ region: 'diamond', reach: 64 / 142.8 }),
  bond: Object.freeze({ region: 'square', margin: 0.05 }),
});

/** @typedef {{ r: number, g: number, b: number }} Rgb */
/** @typedef {{ x0: number, y0: number, x1: number, y1: number }} Box 不含右、下边界 */
/** @typedef {{ cx: number, cy: number, side: number }} View 输出正方形对应原图上以 (cx, cy) 为中心、边长为 side 的正方形 */

const MAX_DIST = Math.sqrt(3) * 255;

/** 像素 i（字节下标）与颜色 c 的距离，0（相同）~ 1（黑与白）。 */
export function colorDistance(px, i, c) {
  const dr = px[i] - c.r;
  const dg = px[i + 1] - c.g;
  const db = px[i + 2] - c.b;
  return Math.sqrt(dr * dr + dg * dg + db * db) / MAX_DIST;
}

/** 透明（alpha < 128）像素的占比。 */
export function transparentShare(px) {
  const n = px.length / 4;
  if (!n) return 0;
  let t = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 128) t++;
  return t / n;
}

/**
 * 图片边缘是否为单一颜色（白底、绿幕等）：是则返回该颜色，可以直接设为透明色。
 * 边缘本身透明或颜色杂乱（照片）时返回 null。
 * @returns {Rgb | null}
 */
export function borderColor(px, w, h) {
  if (w < 3 || h < 3) return null;
  const step = Math.max(1, Math.floor((w + h) / 400));
  const idx = [];
  for (let x = 0; x < w; x += step) idx.push(x * 4, ((h - 1) * w + x) * 4);
  for (let y = 0; y < h; y += step) idx.push(y * w * 4, (y * w + w - 1) * 4);
  const opaque = idx.filter((i) => px[i + 3] >= 128);
  if (opaque.length < idx.length * 0.7) return null;
  const median = (k) => {
    const v = opaque.map((i) => px[i + k]).sort((a, b) => a - b);
    return v[v.length >> 1];
  };
  const c = { r: median(0), g: median(1), b: median(2) };
  const near = opaque.filter((i) => colorDistance(px, i, c) <= 0.1).length;
  return near >= idx.length * 0.8 ? c : null;
}

/**
 * 把接近 color 的像素变为透明。
 * tolerance 以内完全透明，再向外 softness 的范围内渐变（边缘无锯齿），渐变像素去除混入的背景色（不留白边）。
 * edgeOnly：只去除与图片边缘相连的区域（保留主体中间相同颜色的部分）。
 * @param {Uint8ClampedArray} px
 * @param {{ color: Rgb, tolerance?: number, softness?: number, edgeOnly?: boolean }} o
 * @returns {Uint8ClampedArray} 新的像素（不修改原像素）
 */
export function keyOut(px, w, h, { color, tolerance = 0.12, softness = 0.08, edgeOnly = true }) {
  const out = new Uint8ClampedArray(px);
  const n = w * h;
  const reach = tolerance + softness;
  const d = new Float32Array(n);
  for (let p = 0; p < n; p++) d[p] = colorDistance(px, p * 4, color);
  /** @type {Uint8Array | null} */
  let mask = null;
  if (edgeOnly) {
    mask = new Uint8Array(n);
    const stack = [];
    const push = (p) => {
      if (!mask[p] && d[p] < reach) {
        mask[p] = 1;
        stack.push(p);
      }
    };
    for (let x = 0; x < w; x++) {
      push(x);
      push((h - 1) * w + x);
    }
    for (let y = 0; y < h; y++) {
      push(y * w);
      push(y * w + w - 1);
    }
    while (stack.length) {
      const p = stack.pop();
      // 渐变带上的像素是主体的边缘：标记，但不从这些像素继续向内扩展
      if (d[p] > tolerance) continue;
      const x = p % w;
      if (x > 0) push(p - 1);
      if (x < w - 1) push(p + 1);
      if (p >= w) push(p - w);
      if (p < n - w) push(p + w);
    }
  }
  for (let p = 0; p < n; p++) {
    if ((mask && !mask[p]) || d[p] >= reach) continue;
    const i = p * 4;
    const a = softness > 0 ? Math.max(0, (d[p] - tolerance) / softness) : d[p] > tolerance ? 1 : 0;
    if (a <= 0) {
      out[i + 3] = 0;
      continue;
    }
    out[i] = (px[i] - (1 - a) * color.r) / a;
    out[i + 1] = (px[i + 1] - (1 - a) * color.g) / a;
    out[i + 2] = (px[i + 2] - (1 - a) * color.b) / a;
    out[i + 3] = px[i + 3] * a;
  }
  return out;
}

/**
 * 主体所在的范围：不透明（alpha ≥ minAlpha）像素的外框。全透明时返回 null。
 * @returns {Box | null}
 */
export function contentBox(px, w, h, minAlpha = 24) {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] < minAlpha) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

/**
 * 自动摆放：
 * - 召唤物、已去除背景的图片：主体整体放进菱形（菱形的四个角会裁掉正方形的角）。
 * - 召唤物、不透明的整张图片（照片）：与游戏相同，铺满后四个角被裁掉。
 * - 盟约图标：主体放大到正方形中，四周略留空白。
 * @param {Box | null} box 主体范围（null 视为整张图片）
 * @param {'summon' | 'bond'} target
 * @param {boolean} cutout 是否有透明背景
 * @returns {View}
 */
export function autoPlace(box, w, h, target, cutout) {
  const t = TARGETS[target];
  const b = box ?? { x0: 0, y0: 0, x1: w, y1: h };
  const bw = b.x1 - b.x0;
  const bh = b.y1 - b.y0;
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  if (t.region === 'diamond') {
    if (!cutout) return { cx: w / 2, cy: h / 2, side: Math.min(w, h) };
    // 外框的四个角都在菱形内：(bw/2 + bh/2) / side ≤ reach，并略留空白
    return { cx, cy, side: (bw + bh) / (2 * t.reach * 0.95) };
  }
  return { cx, cy, side: Math.max(bw, bh) / (1 - 2 * t.margin) };
}

/**
 * 按 view 把整张原图绘制到边长为 size 的画布时的位置和大小（drawImage 的参数）。
 * @param {View} view
 */
export function placement(view, w, h, size) {
  const scale = size / view.side;
  return { x: size / 2 - view.cx * scale, y: size / 2 - view.cy * scale, w: w * scale, h: h * scale, scale };
}

/** 画布上的点 (u, v)（0~1）对应原图上的像素。 */
export function sourcePoint(view, u, v) {
  return { x: view.cx + (u - 0.5) * view.side, y: view.cy + (v - 0.5) * view.side };
}

/** 以画布上的点 (u, v) 为中心缩放：该点下方的内容保持不动。 */
export function zoomAt(view, u, v, side) {
  const p = sourcePoint(view, u, v);
  return { cx: p.x - (u - 0.5) * side, cy: p.y - (v - 0.5) * side, side };
}

/** 画布上的点 (u, v) 在游戏中是否可见。 */
export function visibleAt(target, u, v) {
  const t = TARGETS[target];
  if (t.region === 'diamond') return Math.abs(u - 0.5) + Math.abs(v - 0.5) <= t.reach;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1;
}

/** 原图的缩放范围（输出正方形对应的原图边长的最小值和最大值）。 */
export function sideLimits(w, h) {
  const m = Math.max(w, h);
  return { min: m / 10, max: m * 8 };
}

export function toHex(c) {
  return `#${[c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/** @returns {Rgb | null} */
export function fromHex(s) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(s).trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** 颜色的大致名称，用于“自动识别出背景为白色”这类提示。 */
export function colorName(c) {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  if (max - min < 24) return max > 220 ? '白色' : max < 40 ? '黑色' : '灰色';
  if (c.g >= c.r && c.g >= c.b) return '绿色';
  if (c.b >= c.r && c.b >= c.g) return '蓝色';
  if (c.r > 200 && c.g > 160) return '黄色';
  return c.b > c.g ? '粉色' : '红色';
}
