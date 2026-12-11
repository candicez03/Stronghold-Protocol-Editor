// 上传图片的处理：去背景、识别主体、自动摆放（src/core/image.js，界面与此处共用）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  sourcePoint,
  toHex,
  transparentShare,
  visibleAt,
  zoomAt,
} from '../src/core/image.js';

/** w×h 的 RGBA 像素，color(x, y) 为每个点上色。 */
function pixels(w, h, color) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) px.set(color(x, y), (y * w + x) * 4);
  }
  return px;
}
const WHITE = [255, 255, 255, 255];
const RED = [210, 40, 40, 255];
const alpha = (px, w, x, y) => px[(y * w + x) * 4 + 3];

/** 白底上的红色方块（20..60 × 30..90），方块中间挖出一个白色的“窗口”（35..45 × 50..60）。 */
const W = 100;
const H = 120;
const figure = pixels(W, H, (x, y) => {
  const inBlock = x >= 20 && x < 60 && y >= 30 && y < 90;
  const inWindow = x >= 35 && x < 45 && y >= 50 && y < 60;
  return inBlock && !inWindow ? RED : WHITE;
});

test('borderColor：认出白底；边缘已经透明或颜色很杂时不猜', () => {
  assert.deepEqual(borderColor(figure, W, H), { r: 255, g: 255, b: 255 });
  const clear = pixels(40, 40, (x, y) => (x > 10 && x < 30 && y > 10 && y < 30 ? RED : [0, 0, 0, 0]));
  assert.equal(borderColor(clear, 40, 40), null);
  let seed = 7;
  const noise = pixels(40, 40, () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return [seed & 255, (seed >> 8) & 255, (seed >> 16) & 255, 255];
  });
  assert.equal(borderColor(noise, 40, 40), null);
  assert.equal(borderColor(pixels(2, 2, () => WHITE), 2, 2), null, '太小的图不猜');
});

test('keyOut：去掉和边缘连着的背景，主体中间同样颜色的地方默认保留', () => {
  const out = keyOut(figure, W, H, { color: { r: 255, g: 255, b: 255 } });
  assert.notEqual(out, figure);
  assert.equal(alpha(figure, W, 0, 0), 255, '原来的像素不动');
  assert.equal(alpha(out, W, 0, 0), 0);
  assert.equal(alpha(out, W, 99, 119), 0);
  assert.equal(alpha(out, W, 25, 35), 255, '主体不动');
  assert.equal(alpha(out, W, 40, 55), 255, '窗口没和边缘连着，保留');
  const all = keyOut(figure, W, H, { color: { r: 255, g: 255, b: 255 }, edgeOnly: false });
  assert.equal(alpha(all, W, 40, 55), 0, '关掉“只去边缘”后窗口也透明');
  assert.equal(alpha(all, W, 25, 35), 255);
});

test('keyOut：容差内全透明，渐变带里半透明并去掉混进来的背景色', () => {
  // 一行像素：白 → 粉（白与红各半）→ 红
  const pink = [Math.round((255 + 210) / 2), Math.round((255 + 40) / 2), Math.round((255 + 40) / 2), 255];
  const row = pixels(3, 1, (x) => [WHITE, pink, RED][x]);
  const out = keyOut(row, 3, 1, { color: { r: 255, g: 255, b: 255 }, tolerance: 0.1, softness: 0.4 });
  assert.equal(out[3], 0);
  assert.ok(out[7] > 0 && out[7] < 255, `粉色像素半透明（${out[7]}）`);
  assert.ok(out[4] < pink[0] + 1 && out[5] < pink[1], '去掉混进来的白色后颜色更接近红色');
  assert.equal(out[11], 255);
  // softness 0：硬边
  const hard = keyOut(row, 3, 1, { color: { r: 255, g: 255, b: 255 }, tolerance: 0.1, softness: 0 });
  assert.deepEqual([hard[3], hard[7], hard[11]], [0, 255, 255]);
});

test('contentBox：主体的外框；全透明返回 null', () => {
  const out = keyOut(figure, W, H, { color: { r: 255, g: 255, b: 255 } });
  assert.deepEqual(contentBox(out, W, H), { x0: 20, y0: 30, x1: 60, y1: 90 });
  assert.equal(contentBox(new Uint8ClampedArray(16), 2, 2), null);
  assert.equal(transparentShare(out) > 0.5, true);
  assert.equal(transparentShare(figure), 0);
});

test('autoPlace：召唤物的主体整个在菱形里且尽量大；照片和游戏一样铺满；盟约图标放大到方框里', () => {
  const box = { x0: 20, y0: 30, x1: 60, y1: 90 };
  const v = autoPlace(box, W, H, 'summon', true);
  const corner = (x, y) => {
    const u = 0.5 + (x - v.cx) / v.side;
    const w = 0.5 + (y - v.cy) / v.side;
    return visibleAt('summon', u, w);
  };
  for (const [x, y] of [[20, 30], [60, 30], [20, 90], [60, 90]]) assert.ok(corner(x, y), `外框的角 (${x}, ${y}) 在菱形里`);
  // 尽量放大：再放大 10% 角就会超出
  const bigger = { ...v, side: v.side * 0.9 };
  const u = 0.5 + (60 - bigger.cx) / bigger.side;
  const w = 0.5 + (90 - bigger.cy) / bigger.side;
  assert.equal(visibleAt('summon', u, w), false);

  assert.deepEqual(autoPlace(null, W, H, 'summon', false), { cx: 50, cy: 60, side: 100 }, '照片：铺满，短边对齐');
  const b = autoPlace(box, W, H, 'bond', true);
  assert.equal(b.cx, 40);
  assert.equal(b.cy, 60);
  assert.ok(Math.abs(b.side - 60 / (1 - 2 * TARGETS.bond.margin)) < 1e-9);
});

test('placement / sourcePoint / zoomAt：画布和原图的坐标对得上，缩放时光标下的点不动', () => {
  const v = { cx: 40, cy: 60, side: 80 };
  const p = placement(v, W, H, OUTPUT_SIZE);
  assert.equal(p.scale, OUTPUT_SIZE / 80);
  // 原图 (40, 60) 绘制在画布正中
  assert.equal(p.x + 40 * p.scale, OUTPUT_SIZE / 2);
  assert.equal(p.y + 60 * p.scale, OUTPUT_SIZE / 2);
  assert.deepEqual(sourcePoint(v, 0.5, 0.5), { x: 40, y: 60 });
  assert.deepEqual(sourcePoint(v, 0, 1), { x: 0, y: 100 });
  const before = sourcePoint(v, 0.2, 0.7);
  const z = zoomAt(v, 0.2, 0.7, 40);
  const after = sourcePoint(z, 0.2, 0.7);
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9);
  assert.equal(z.side, 40);
});

test('visibleAt：菱形里外；盟约图标整个方框都看得到', () => {
  assert.equal(visibleAt('summon', 0.5, 0.5), true);
  assert.equal(visibleAt('summon', 0.02, 0.02), false, '正方形的角看不到');
  assert.equal(visibleAt('summon', 0.5, 0.06), true, '菱形顶点附近');
  assert.equal(visibleAt('bond', 0.02, 0.02), true);
});

test('颜色：十六进制互转、大致叫法', () => {
  assert.equal(toHex({ r: 255, g: 0, b: 16 }), '#ff0010');
  assert.deepEqual(fromHex('#FF0010'), { r: 255, g: 0, b: 16 });
  assert.equal(fromHex('red'), null);
  assert.equal(colorName({ r: 250, g: 250, b: 250 }), '白色');
  assert.equal(colorName({ r: 10, g: 10, b: 10 }), '黑色');
  assert.equal(colorName({ r: 0, g: 200, b: 30 }), '绿色');
  assert.equal(colorName({ r: 30, g: 60, b: 220 }), '蓝色');
});
