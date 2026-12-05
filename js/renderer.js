/*
 * 100B 卡面工坊 —— Canvas 卡面渲染器
 *
 * 这一版是对 laplace.live/100bv 卡面组件的 1:1 复刻：
 *   - 布局按游戏组件真实的 300px 设计宽度排版（所有 CSS px 直接当设计单位），
 *     渲染时统一放大到目标尺寸，所以 600 / 1200 / 1800 宽都是一样的比例。
 *   - 图标用游戏同款 Tabler 图标路径（broadcast / users / anchor / users-group），
 *     用 Path2D 描边；文字全部 textBaseline='middle' 居中到行中心，不再各画各的基线。
 *   - 档位条、游标、页脚百分比、真实主播胶囊、档位章都是按游戏的尺寸和配色来的。
 *   - 动画只保留翻牌（卡背 → 卡面），时长与档位配色见 flip.js。
 */

import {
  TIER_ORDER,
  TIER_STYLE,
  TRACK_GRADIENT,
  formatFull,
  formatCompact,
  scoreOf,
  percentText,
  popularityOf,
  rankOf,
} from './card.js';
import { TIER_CHARGE, flipDurationMs, leadDurationMs, revealDurationMs, revealTimeline, tierIndex } from './flip.js';

/* ------------------------------------------------------------- 画布尺寸 */

/** 游戏卡面组件的设计尺寸（CSS px）。 */
export const DESIGN_W = 300;
const PAD = 4; // p-1
const BORDER = 2; // border-2
const RADIUS = 13; // rounded-[13px]
const INSET = PAD + BORDER; // 6：内容区左/上边距
const CONTENT_W = DESIGN_W - INSET * 2; // 288

const AVATAR_H = CONTENT_W / 1.12; // aspect-[1.12]
const HEADER_H = 2 + 13 + 5; // pt-0.5 + 13px 行 + pb-[5px]
const NAME_H = 7 + 34 * 0.9 + 2; // pt-[7px] + 34px/0.9 + pb-0.5
const STATS_H = 5 + 11 * 1.2 + 6; // pt-[5px] + 11px/1.2 + pb-1.5
const TRACK_H = 58 + 5; // h-[58px] + mb-[5px]
const CHIPS_H = 19 + 5; // h-[19px] + mb-[5px]
const FOOTER_H = 5 + 10 * 1.2 + 3; // pt-[5px] + 10px/1.2 + pb-[3px]

/** 整张卡的设计高度（游戏在 300px 宽时约 459.9px）。 */
export const DESIGN_H =
  INSET + HEADER_H + AVATAR_H + NAME_H + STATS_H + TRACK_H + CHIPS_H + FOOTER_H + INSET;

/** 默认导出/预览像素尺寸（设计稿的 2 倍）。 */
export const BASE_W = DESIGN_W * 2;
export const BASE_H = Math.round(DESIGN_H * 2);

const FONT_D = '"Barlow Condensed","Arial Narrow",sans-serif';
const FONT_B = '"Microsoft YaHei","PingFang SC","Noto Sans CJK SC","Hiragino Sans GB",sans-serif';
const LOGO = `"Barlow Condensed",${FONT_B}`;

const INK_HEAD = '#f3f1ff';
const MUTED_HEAD = '#cac8d9';
const NAME_COLOR = '#fcfbff';
const STATS_COLOR = '#d9d6e7';
const TRACK_LABEL = '#c9c5de';
const TRACK_VALUE = '#f7f4ff';
const FOOTER_COLOR = '#d2d0e6';
const CHIP_TEXT = '#f3f0ff';

const font = (weight, size, family = FONT_D) => `${weight} ${size}px ${family}`;

function hexA(hex, alpha) {
  if (!hex || hex.startsWith('hsl')) return hex;
  const h = hex.replace('#', '');
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function mix(hex, other, amount) {
  if (!hex || hex.startsWith('hsl') || hex.startsWith('rgb')) return hex;
  const a = hex.replace('#', '');
  const b = other.replace('#', '');
  const n = (s) => (s.length === 3 ? s.split('').map((c) => c + c).join('') : s);
  const A = n(a);
  const B = n(b);
  const ch = (i) => Math.round(parseInt(A.slice(i, i + 2), 16) * (1 - amount) + parseInt(B.slice(i, i + 2), 16) * amount);
  const hex2 = (v) => v.toString(16).padStart(2, '0');
  return `#${hex2(ch(0))}${hex2(ch(2))}${hex2(ch(4))}`;
}

/* ------------------------------------------------------------- 路径工具 */

function roundPath(ctx, x, y, w, h, r) {
  const rr = Array.isArray(r) ? r : [r, r, r, r];
  const [tl, tr, br, bl] = rr;
  const max = Math.min(w, h) / 2;
  const [a, b, c, d] = [tl, tr, br, bl].map((v) => Math.min(v, max));
  ctx.beginPath();
  ctx.moveTo(x + a, y);
  ctx.lineTo(x + w - b, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + b);
  ctx.lineTo(x + w, y + h - c);
  ctx.quadraticCurveTo(x + w, y + h, x + w - c, y + h);
  ctx.lineTo(x + d, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - d);
  ctx.lineTo(x, y + a);
  ctx.quadraticCurveTo(x, y, x + a, y);
  ctx.closePath();
  return ctx;
}

function fillRound(ctx, x, y, w, h, r, fill) {
  roundPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

function clipRound(ctx, x, y, w, h, r) {
  roundPath(ctx, x, y, w, h, r);
  ctx.clip();
}

/** CSS linear-gradient(deg, ...)：0deg 朝上、顺时针。 */
function cssLinear(ctx, deg, x, y, w, h, stops) {
  const rad = ((deg - 90) * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const len = Math.abs(w * dx) + Math.abs(h * dy);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const g = ctx.createLinearGradient(cx - (dx * len) / 2, cy - (dy * len) / 2, cx + (dx * len) / 2, cy + (dy * len) / 2);
  for (const [p, c] of stops) g.addColorStop(p, c);
  return g;
}

function radialEllipse(ctx, cx, cy, rx, ry, stops) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
  for (const [p, c] of stops) g.addColorStop(p, c);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function clamp01(t) {
  return Math.max(0, Math.min(1, t));
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** CSS cubic-bezier(x1,y1,x2,y2) 求值（牛顿迭代，和浏览器一致）。 */
function cubicBezier(x1, y1, x2, y2) {
  const cx = (t) => 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t ** 2 * x2 + t ** 3;
  const cy = (t) => 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t ** 2 * y2 + t ** 3;
  const dx = (t) => 3 * (1 - t) ** 2 * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t ** 2 * (1 - x2);
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 6; i++) {
      const err = cx(t) - x;
      if (Math.abs(err) < 1e-5) return cy(t);
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 24; i++) {
      const v = cx(t);
      if (Math.abs(v - x) < 1e-5) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return cy(t);
  };
}

const EASE_FLIP = cubicBezier(0.16, 0.84, 0.26, 1.06);
const EASE_STAMP = cubicBezier(0.2, 1.6, 0.4, 1);
const EASE_TAG = cubicBezier(0.2, 1.5, 0.4, 1);

function setFont(ctx, weight, size, family = FONT_D) {
  ctx.font = font(weight, size, family);
}

function setSpacing(ctx, px) {
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`;
}

function fitText(ctx, text, maxWidth) {
  text = String(text ?? '');
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > maxWidth) s = s.slice(0, -1);
  return `${s}…`;
}

/* ------------------------------------------------------------- Tabler 图标 */

const ICON_PATHS = {
  broadcast: [
    'M18.364 19.364a9 9 0 1 0 -12.728 0',
    'M15.536 16.536a5 5 0 1 0 -7.072 0',
    'M11 13a1 1 0 1 0 2 0a1 1 0 1 0 -2 0',
  ],
  users: [
    'M5 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0',
    'M3 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2',
    'M16 3.13a4 4 0 0 1 0 7.75',
    'M21 21v-2a4 4 0 0 0 -3 -3.85',
  ],
  anchor: ['M12 9v12m-8 -8a8 8 0 0 0 16 0m1 0h-2m-14 0h-2', 'M9 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0'],
  group: [
    'M10 13a2 2 0 1 0 4 0a2 2 0 0 0 -4 0',
    'M8 21v-1a2 2 0 0 1 2 -2h4a2 2 0 0 1 2 2v1',
    'M15 5a2 2 0 1 0 4 0a2 2 0 0 0 -4 0',
    'M17 10h2a2 2 0 0 1 2 2v1',
    'M5 5a2 2 0 1 0 4 0a2 2 0 0 0 -4 0',
    'M3 13v-1a2 2 0 0 1 2 -2h2',
  ],
};

const ICONS = {};
function icon(name) {
  if (ICONS[name]) return ICONS[name];
  if (typeof Path2D === 'undefined') return null;
  const p = new Path2D();
  for (const d of ICON_PATHS[name]) p.addPath(new Path2D(d));
  ICONS[name] = p;
  return p;
}

/** 图标按 24×24 viewBox 描边，居中画在 (cx, cy)，边长 size。 */
function drawIcon(ctx, name, cx, cy, size, color) {
  const p = icon(name);
  if (!p) return;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(p);
  ctx.restore();
}

/* ------------------------------------------------------------- 布局 */

function layout() {
  const y0 = INSET;
  const headerTop = y0;
  const headerLine = headerTop + 2 + 13 / 2; // 行中心
  const avatarTop = y0 + HEADER_H;
  const avatarBottom = avatarTop + AVATAR_H;
  const nameTop = avatarBottom;
  const nameLine = nameTop + 7 + (34 * 0.9) / 2;
  const statsTop = nameTop + NAME_H;
  const statsLine = statsTop + 5 + (11 * 1.2) / 2;
  const trackTop = statsTop + STATS_H;
  const stripTop = trackTop + 7;
  const stripH = 15;
  const trackValueLine = trackTop + 58 - 6 - 13 / 2;
  const chipsTop = trackTop + TRACK_H;
  const chipsLine = chipsTop + 19 / 2;
  const footerTop = chipsTop + CHIPS_H;
  const footerLine = footerTop + 5 + (10 * 1.2) / 2;
  return {
    headerLine,
    avatarTop,
    avatarBottom,
    nameLine,
    statsLine,
    trackTop,
    stripTop,
    stripH,
    trackValueLine,
    chipsTop,
    chipsLine,
    footerTop,
    footerLine,
    innerLeft: INSET,
    innerRight: DESIGN_W - INSET,
    padX: 5, // px-[5px]（名字行 / 数据行 / 页脚）
    mx: 4, // mx-1（档位条 / 标签行）
  };
}

const L = layout();

/* ------------------------------------------------------------- 图像缓存 */

export class ImageCache {
  constructor() {
    this.map = new Map();
    this.pending = new Map();
  }
  get(url) {
    return url ? this.map.get(url) : null;
  }
  load(url) {
    if (!url) return Promise.resolve(null);
    if (this.map.has(url)) return Promise.resolve(this.map.get(url));
    if (this.pending.has(url)) return this.pending.get(url);
    const p = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.onload = () => {
        this.map.set(url, img);
        while (this.map.size > 80) {
          const oldest = this.map.keys().next().value;
          this.map.delete(oldest);
        }
        this.pending.delete(url);
        resolve(img);
      };
      img.onerror = () => {
        this.pending.delete(url);
        resolve(null);
      };
      img.src = url;
    });
    this.pending.set(url, p);
    return p;
  }
}

/* ------------------------------------------------------------- 纹理 */

function makeNoisePattern(ctx) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const nctx = c.getContext('2d');
  const data = nctx.createImageData(128, 128);
  for (let i = 0; i < data.data.length; i += 4) {
    const v = 120 + Math.random() * 135;
    data.data[i] = v;
    data.data[i + 1] = v;
    data.data[i + 2] = v;
    data.data[i + 3] = Math.random() < 0.3 ? 80 : 0;
  }
  nctx.putImageData(data, 0, 0);
  return ctx.createPattern(c, 'repeat');
}

/* ------------------------------------------------------------- 主渲染器 */

export class CardRenderer {
  constructor() {
    this.images = new ImageCache();
    this.noise = null;
  }

  ensureNoise(ctx) {
    if (!this.noise) this.noise = makeNoisePattern(ctx);
    return this.noise;
  }

  /**
   * 渲染一帧。
   * opts:
   *   width/height  目标像素（默认 600×920）
   *   padding       边距（视频导出用）
   *   background    深色舞台背景
   *   effects       流光 / 闪片 / 粒子（预览可关）
   *   faceImage     头像 Image
   *   state         动画状态（省略 = 定妆照）
   */
  render(ctx, card, opts = {}) {
    const width = opts.width || BASE_W;
    const height = opts.height || BASE_H;
    const padding = opts.padding == null ? 0 : opts.padding;
    ctx.clearRect(0, 0, width, height);
    if (opts.background) this.drawBackground(ctx, width, height, card, opts);

    const scale =
      opts.scale != null
        ? opts.scale
        : Math.min((width - padding * 2) / DESIGN_W, (height - padding * 2) / DESIGN_H);
    const ox = (width - DESIGN_W * scale) / 2;
    const oy = (height - DESIGN_H * scale) / 2;
    const state = opts.state || finalState(card);
    const tier = state.tierOverride || card.tier || 'N';
    const style = TIER_STYLE[tier] || TIER_STYLE.N;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);

    // 落地阴影
    if (state.shadow !== false) {
      const sy = DESIGN_H + 6 + (state.cardY || 0);
      const sw = 130 * (state.cardScale || 1);
      const g = ctx.createRadialGradient(DESIGN_W / 2, sy, 8, DESIGN_W / 2, sy, sw);
      g.addColorStop(0, 'rgba(4,4,14,0.55)');
      g.addColorStop(1, 'rgba(4,4,14,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(DESIGN_W / 2, sy, sw, 16, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 卡外档位辉光（导出才画）
    if (opts.effects && state.glow > 0) {
      radialEllipse(ctx, DESIGN_W / 2, DESIGN_H * 0.46, 260, 300, [
        [0, hexA(style.tier, 0.2 * state.glow)],
        [0.5, hexA(style.tier, 0.07 * state.glow)],
        [1, hexA(style.tier, 0)],
      ]);
    }

    const flip = state.flipAngle || 0;
    const sx = Math.max(0.015, Math.abs(Math.cos(flip)));

    ctx.save();
    ctx.translate(DESIGN_W / 2, DESIGN_H / 2);
    ctx.translate(0, state.cardY || 0);
    ctx.rotate(((state.cardRot || 0) * Math.PI) / 180);
    ctx.scale(state.cardScale || 1, state.cardScale || 1);
    ctx.translate(-DESIGN_W / 2, -DESIGN_H / 2);

    // 翻牌：横向压扁
    ctx.translate(DESIGN_W / 2, 0);
    ctx.scale(sx, 1);
    ctx.translate(-DESIGN_W / 2, 0);

    if (state.showBack) this.drawBack(ctx, card, state);
    else this.drawCardFace(ctx, card, state, opts);

    ctx.restore();

    // 翻牌瞬间的白色闪
    if (opts.effects && state.flash > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      radialEllipse(ctx, DESIGN_W / 2, DESIGN_H * 0.42, 190, 230, [
        [0, `rgba(255,255,255,${0.5 * state.flash})`],
        [0.45, hexA(TIER_CHARGE[tier] || '#fff', 0.28 * state.flash)],
        [1, 'rgba(255,255,255,0)'],
      ]);
      ctx.restore();
    }

    ctx.restore();
  }

  /* ---------------------------------------------------------------- 背景 */

  drawBackground(ctx, w, h, card, opts) {
    const style = TIER_STYLE[card.tier] || TIER_STYLE.N;
    ctx.save();
    const g = ctx.createLinearGradient(0, 0, w * 0.4, h);
    g.addColorStop(0, '#141225');
    g.addColorStop(0.5, '#0a0910');
    g.addColorStop(1, '#17102a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    radialEllipse(ctx, w / 2, h * 0.44, w * 0.62, h * 0.4, [
      [0, hexA(style.tier, 0.16)],
      [0.5, hexA(style.tier, 0.05)],
      [1, hexA(style.tier, 0)],
    ]);

    const seed = card.uid;
    for (let i = 0; i < 80; i++) {
      const x = hash(seed, 900 + i) * w;
      const y = hash(seed, 1200 + i) * h;
      const r = 0.4 + hash(seed, 1500 + i) * 1.1;
      ctx.globalAlpha = 0.1 + hash(seed, 1800 + i) * 0.45;
      ctx.fillStyle = i % 7 === 0 ? style.tier : '#ffffff';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.32, w / 2, h / 2, Math.max(w, h) * 0.72);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,0.6)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  /* ---------------------------------------------------------------- 卡背（充能面） */

  drawBack(ctx, card, state) {
    // 出场前置会一档一档往上换配色，这里优先用 state.tierOverride
    const tier = state.tierOverride || card.tier || 'N';
    const charge = TIER_CHARGE[tier] || TIER_CHARGE.N;
    const idx = tierIndex(tier);
    // 刚升完一档时描边/辉光顶一下（不晃卡片）
    const pop = state.stepPulse || 0;

    ctx.save();
    clipRound(ctx, 0, 0, DESIGN_W, DESIGN_H, RADIUS);

    // 金属外框（border-3 + metal border-box）
    const metal = [
      [0, '#dde0ec'],
      [0.22, '#7f8499'],
      [0.45, '#f4f5fb'],
      [0.68, '#626679'],
      [0.96, '#d3d6e4'],
    ];
    fillRound(ctx, 0, 0, DESIGN_W, DESIGN_H, RADIUS, cssLinear(ctx, 131, 0, 0, DESIGN_W, DESIGN_H, metal));
    fillRound(ctx, 3, 3, DESIGN_W - 6, DESIGN_H - 6, RADIUS - 3, '#17192f');

    // 内层：底色 + 充能光 + 斜纹
    ctx.save();
    clipRound(ctx, 3, 3, DESIGN_W - 6, DESIGN_H - 6, RADIUS - 3);
    ctx.fillStyle = cssLinear(ctx, 135, 3, 3, DESIGN_W - 6, DESIGN_H - 6, [
      [0, '#3d3b5f'],
      [0.47, '#17192f'],
      [1, '#463f6a'],
    ]);
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

    const chargeGlow = 0.32 * (state.charge || 0) + 0.08;
    radialEllipse(ctx, DESIGN_W / 2, DESIGN_H * 0.44, DESIGN_W * 0.6, DESIGN_H * 0.34, [
      [0, hexA(charge, clamp(chargeGlow, 0, 0.5))],
      [1, hexA(charge, 0)],
    ]);

    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    ctx.lineWidth = 1;
    for (let x = -DESIGN_H; x < DESIGN_W + DESIGN_H; x += 6) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + DESIGN_H, DESIGN_H);
      ctx.stroke();
    }

    // 内描边（升档瞬间加粗一点）
    ctx.strokeStyle = hexA(charge, 0.55 + 0.2 * pop);
    ctx.lineWidth = 1 + 0.9 * pop;
    roundPath(ctx, 9, 9, DESIGN_W - 18, DESIGN_H - 18, 8);
    ctx.stroke();
    ctx.restore();

    // 中心徽记：两个斜椭圆 + 一个圆角方块 + 广播图标
    const cx = DESIGN_W / 2;
    const boxW = 145;
    const boxH = 125;
    const groupH = boxH + 4 + 27;
    const boxTop = DESIGN_H / 2 - groupH / 2;
    const cy = boxTop + boxH / 2;

    ctx.save();
    ctx.strokeStyle = hexA(charge, 0.75 * (0.55 + 0.45 * (state.charge || 0)));
    ctx.lineWidth = 2 + 1.4 * pop;
    ctx.shadowColor = hexA(charge, 0.35 + 0.3 * pop);
    ctx.shadowBlur = 10 + 16 * pop;

    for (const angle of [-34, 34]) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((angle * Math.PI) / 180);
      ctx.beginPath();
      ctx.ellipse(0, 0, boxW * 0.48, boxH * 0.25, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((46 * Math.PI) / 180);
    roundPath(ctx, -26, -32, 52, 64, 12);
    ctx.stroke();
    ctx.restore();
    ctx.restore();

    drawIcon(ctx, 'broadcast', cx, cy, 40, charge);

    ctx.fillStyle = charge;
    setFont(ctx, 600, 27, FONT_D);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    setSpacing(ctx, -0.95);
    const label = '100B VTubers';
    ctx.fillText(label, cx, boxTop + boxH + 4 + 13.5);
    setSpacing(ctx, 0);

    // R 以上的充能转环
    if (idx >= 2 && (state.charge || 0) > 0.02) {
      ctx.save();
      roundPath(ctx, 0, 0, DESIGN_W, DESIGN_H, RADIUS);
      ctx.clip();
      ctx.globalAlpha = Math.min(1, (state.charge || 0) * 1.4);
      const spin = ((state.rimSpin || 0) % 1) * Math.PI * 2;
      const g = ctx.createConicGradient(spin, cx, DESIGN_H / 2);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.58, hexA(charge, 0));
      g.addColorStop(0.78, hexA(charge, 0.85));
      g.addColorStop(0.85, '#ffffff');
      g.addColorStop(0.9, hexA(charge, 0.85));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = g;
      ctx.lineWidth = 5 + 3.5 * pop;
      roundPath(ctx, 3, 3, DESIGN_W - 6, DESIGN_H - 6, RADIUS - 3);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  /* ---------------------------------------------------------------- 卡面 */

  drawCardFace(ctx, card, state, opts) {
    const tier = card.tier || 'N';
    const style = TIER_STYLE[tier] || TIER_STYLE.N;
    const effects = !!opts.effects;
    const isUR = tier === 'UR';

    ctx.save();

    // ---- 外框：金属描边（UR 换成旋转彩虹边）
    if (isUR) {
      const rim = style.rim || ['#fff4bc', '#8af5dc', '#9dbfff', '#deb1ff', '#ffb8c3', '#fff0a5', '#8fe4ee', '#fff4bc'];
      const spin = ((state.rimSpin || 0) % 1) * Math.PI * 2;
      const g = ctx.createConicGradient(spin, DESIGN_W / 2, DESIGN_H / 2);
      rim.forEach((c, i) => g.addColorStop(i / rim.length, c));
      g.addColorStop(1, rim[0]);
      fillRound(ctx, 0, 0, DESIGN_W, DESIGN_H, RADIUS, g);
    } else {
      const angle = tier === 'SSP' || tier === 'SEC' ? 125 : 131;
      fillRound(ctx, 0, 0, DESIGN_W, DESIGN_H, RADIUS, cssLinear(ctx, angle, 0, 0, DESIGN_W, DESIGN_H, style.metal));
    }

    // ---- 内层底
    const innerX = BORDER;
    const innerY = BORDER;
    const innerW = DESIGN_W - BORDER * 2;
    const innerH = DESIGN_H - BORDER * 2;
    const innerR = RADIUS - BORDER;

    ctx.save();
    clipRound(ctx, innerX, innerY, innerW, innerH, innerR);
    ctx.fillStyle = isUR
      ? cssLinear(ctx, 153, innerX, innerY, innerW, innerH, [
          [0, '#37344f'],
          [0.37, '#1a1b2d'],
          [1, '#2d2945'],
        ])
      : cssLinear(ctx, 153, innerX, innerY, innerW, innerH, [
          [0, '#34354c'],
          [0.37, '#191c2b'],
          [1, '#292942'],
        ]);
    ctx.fillRect(innerX, innerY, innerW, innerH);

    // 顶部档位色光
    radialEllipse(ctx, DESIGN_W / 2, innerY, DESIGN_W * 0.62, innerH * 0.55, [
      [0, hexA(style.tier, isUR ? 0.16 : 0.14)],
      [0.62, hexA(style.tier, 0)],
    ]);

    // 颗粒
    const noise = this.ensureNoise(ctx);
    if (noise) {
      ctx.save();
      ctx.globalAlpha = 0.05;
      ctx.fillStyle = noise;
      ctx.fillRect(innerX, innerY, innerW, innerH);
      ctx.restore();
    }

    // 内容
    ctx.save();
    clipRound(ctx, INSET, INSET, CONTENT_W, DESIGN_H - INSET * 2, 7);
    this.drawHeader(ctx, card);
    this.drawPortrait(ctx, card, state, opts);
    this.drawNameRow(ctx, card, state);
    this.drawStats(ctx, card, state);
    this.drawTierTrack(ctx, card, state);
    this.drawChips(ctx, card, state);
    this.drawFooter(ctx, card);
    ctx.restore();

    // 内描边（inset ring）
    ctx.strokeStyle = 'rgba(19,19,32,0.9)';
    ctx.lineWidth = 1;
    roundPath(ctx, innerX + 0.5, innerY + 0.5, innerW - 1, innerH - 1, innerR);
    ctx.stroke();
    ctx.restore();

    // 卡面高光 / 箔
    if (effects && state.sheen > 0) this.drawSheen(ctx, card, state);
    if (effects && state.glare > 0) this.drawGlare(ctx, card, state);
    if (effects && state.foil > 0) this.drawFoil(ctx, card, state);

    ctx.restore();
  }

  drawHeader(ctx, card) {
    const style = TIER_STYLE[card.tier] || TIER_STYLE.N;
    const y = L.headerLine;
    const x0 = INSET + 5;
    const iconSize = 12;

    drawIcon(ctx, 'broadcast', x0 + iconSize / 2, y, iconSize, style.tier);
    setFont(ctx, 600, 13, FONT_D);
    ctx.fillStyle = INK_HEAD;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('100B VTubers', x0 + iconSize + 4, y);

    setFont(ctx, 500, 11, FONT_D);
    ctx.fillStyle = MUTED_HEAD;
    ctx.textAlign = 'right';
    const key = `B${card.uid}`;
    ctx.fillText(key, DESIGN_W - INSET - 5, y);
  }

  drawPortrait(ctx, card, state, opts) {
    const x = INSET;
    const y = L.avatarTop;
    const w = CONTENT_W;
    const h = AVATAR_H;
    const r = [7, 7, 3, 3];

    ctx.save();
    clipRound(ctx, x, y, w, h, r);
    ctx.fillStyle = '#252637';
    ctx.fillRect(x, y, w, h);

    const img = opts.faceImage;
    if (img && img.width) {
      drawCover(ctx, img, x, y, w, h, 0.45);
    } else {
      const g = cssLinear(ctx, 160, x, y, w, h, [
        [0, '#3b3b5c'],
        [1, '#1c1d2e'],
      ]);
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      setFont(ctx, 600, 54, FONT_D);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('B', x + w / 2, y + h * 0.45);
    }

    // 底部渐暗
    const shade = ctx.createLinearGradient(0, y + h - 80, 0, y + h);
    shade.addColorStop(0, 'rgba(15,16,32,0)');
    shade.addColorStop(1, 'rgba(15,16,32,0.23)');
    ctx.fillStyle = shade;
    ctx.fillRect(x, y + h - 80, w, 80);
    ctx.restore();

    // 内描边
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.23)';
    ctx.lineWidth = 1;
    roundPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r);
    ctx.stroke();
    ctx.restore();

    // 档位章
    if (state.stamp > 0) this.drawStamp(ctx, card.tier, state.stamp, state.time || 0);

    // 真实主播胶囊
    this.drawLiveBadge(ctx, card);
  }

  drawStamp(ctx, tier, progress, time) {
    const style = TIER_STYLE[tier] || TIER_STYLE.N;
    const label = tier;
    const fs = 24;
    const padL = 8;
    const padR = 6;
    const padT = 2;
    const padB = 3;
    const gap = 4;
    const stripe = 3;

    ctx.save();
    setFont(ctx, 600, fs, FONT_D);
    setSpacing(ctx, -fs * 0.045);
    const tw = ctx.measureText(label).width;
    const w = padL + tw + gap + stripe + padR;
    const h = fs + padT + padB;
    const right = DESIGN_W - INSET - 6;
    const top = L.avatarTop + 7;
    const x = right - w;
    const y = top;

    // vt-stamp：0% { opacity:0; rotate:-10deg; scale:2.3 } → 正常
    const p = clamp01(progress);
    const e = EASE_STAMP(p);
    const scale = 2.3 + (1 - 2.3) * e;
    const rot = ((-10 + 10 * e) * Math.PI) / 180;
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(rot);
    ctx.scale(scale, scale);
    ctx.translate(-(x + w / 2), -(y + h / 2));
    ctx.globalAlpha = Math.min(1, p * 3);

    // 斜切外形
    const notch = 6;
    ctx.beginPath();
    ctx.moveTo(x + notch, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h - 4);
    ctx.lineTo(x + w - 4, y + h);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x, y + notch);
    ctx.closePath();
    ctx.save();
    ctx.clip();

    const badgeBg = style.badge
      ? cssLinear(ctx, tier === 'SSP' || tier === 'SEC' ? 125 : 131, x, y, w, h, style.badge)
      : cssLinear(ctx, tier === 'UR' ? 125 : 131, x, y, w, h, style.metal);
    ctx.fillStyle = badgeBg;
    ctx.fillRect(x, y, w, h);

    // 文字
    ctx.fillStyle = style.ink;
    setFont(ctx, 600, fs, FONT_D);
    setSpacing(ctx, -fs * 0.045);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + padL, y + padT + fs / 2);

    // 右侧刻线
    const sx = x + padL + tw + gap;
    ctx.fillStyle = hexA(style.ink, 0.7);
    for (let yy = y + 3; yy < y + h - 3; yy += 3) ctx.fillRect(sx, yy, stripe, 1);

    // 扫光
    if (progress > 0.2) {
      const gp = ((time || 0) * 0.18) % 1;
      const gx = x - w + gp * (w * 2.2);
      const g = cssLinear(ctx, 90, gx, y, w * 0.6, h, [
        [0, 'rgba(255,255,255,0)'],
        [0.5, 'rgba(255,255,255,0.34)'],
        [1, 'rgba(255,255,255,0)'],
      ]);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
      ctx.restore();
    }
    ctx.restore();
    ctx.restore();
  }

  drawLiveBadge(ctx, card) {
    const label = '真实主播';
    const x = INSET + 6;
    const h = 18;
    const y = L.avatarBottom - 7 - h;
    const padX = 6;

    ctx.save();
    setFont(ctx, 500, 10, FONT_B);
    const tw = ctx.measureText(label).width;
    const dot = 4;
    const gap = 5;
    const w = padX * 2 + dot + gap + tw;

    fillRound(ctx, x, y, w, h, 10, 'rgba(20,23,43,0.81)');
    ctx.strokeStyle = 'rgba(255,255,255,0.46)';
    ctx.lineWidth = 1;
    roundPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 10);
    ctx.stroke();

    ctx.fillStyle = '#ff5d79';
    ctx.shadowColor = '#ff5d79';
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.arc(x + padX + dot / 2, y + h / 2, dot / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.fillStyle = '#faf8ff';
    setFont(ctx, 500, 10, FONT_B);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + padX + dot + gap, y + h / 2 + 0.4);
    ctx.restore();
  }

  drawNameRow(ctx, card, state) {
    const style = TIER_STYLE[card.tier] || TIER_STYLE.N;
    const y = L.nameLine;
    const left = INSET + 5;
    const right = DESIGN_W - INSET - 5;

    // 评分（34px/0.9，右侧；游戏叫「评分」，原来是「等级」）
    setFont(ctx, 600, 34, FONT_D);
    setSpacing(ctx, -34 * 0.055);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const scoreValue = state.counters?.score ?? card.score ?? scoreOf(card.followers || 0);
    const scoreText = String(scoreValue);
    ctx.save();
    ctx.shadowColor = hexA(style.tier, 0.35);
    ctx.shadowBlur = 14;
    ctx.fillStyle = style.tier;
    ctx.fillText(scoreText, right, y + 0.5);
    ctx.restore();
    const lw = ctx.measureText(scoreText).width;

    // 昵称（19px/1.12，左侧，超长截断）
    setFont(ctx, 650, 19, LOGO);
    setSpacing(ctx, -19 * 0.025);
    ctx.textAlign = 'left';
    ctx.fillStyle = NAME_COLOR;
    const maxW = right - lw - 8 - left;
    ctx.fillText(fitText(ctx, card.name || '', maxW), left, y + 0.5);
    setSpacing(ctx, 0);
  }

  drawStats(ctx, card, state) {
    const style = TIER_STYLE[card.tier] || TIER_STYLE.N;
    const y = L.statsLine;
    const left = INSET + 5;
    const right = DESIGN_W - INSET - 5;
    const icon = 12;
    const counters = state.counters || {};

    // 粉丝
    drawIcon(ctx, 'users', left + icon / 2, y, icon, style.tier);
    setFont(ctx, 500, 11, FONT_D);
    ctx.fillStyle = STATS_COLOR;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatFull(counters.followers ?? card.followers ?? 0), left + icon + 3, y + 0.3);

    // 舰长
    const guardsText = `${formatFull(counters.guards ?? card.guards ?? 0)} 位舰长`;
    setFont(ctx, 500, 11, LOGO);
    const gw = ctx.measureText(guardsText).width;
    drawIcon(ctx, 'anchor', right - gw - 3 - icon / 2, y, icon, style.tier);
    ctx.textAlign = 'right';
    ctx.fillStyle = STATS_COLOR;
    ctx.fillText(guardsText, right, y + 0.3);
  }

  drawTierTrack(ctx, card, state) {
    const tier = card.tier || 'N';
    const style = TIER_STYLE[tier] || TIER_STYLE.N;
    const isSEC = tier === 'SEC';
    const zones = isSEC ? TIER_ORDER : TIER_ORDER.filter((t) => t !== 'SEC');
    const boxX = INSET + 4;
    const boxW = CONTENT_W - 8;
    const boxY = L.trackTop;
    const padX = 8;
    const stripX = boxX + padX;
    const stripW = boxW - padX * 2;
    const stripY = L.stripTop;
    const stripH = L.stripH;
    const zoneW = stripW / zones.length;
    const activeIdx = zones.indexOf(tier);

    ctx.save();
    fillRound(ctx, boxX, boxY, boxW, 58, 8, cssLinear(ctx, 180, boxX, boxY, boxW, 58, [
      [0, 'rgba(255,255,255,0.043)'],
      [1, 'rgba(255,255,255,0.016)'],
    ]));
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    roundPath(ctx, boxX + 0.5, boxY + 0.5, boxW - 1, 57, 8);
    ctx.stroke();

    // 档位条
    for (let i = 0; i < zones.length; i++) {
      const t = zones[i];
      const zx = stripX + i * zoneW;
      const zw = i === zones.length - 1 ? zoneW : zoneW - 1;
      const isActive = i === activeIdx;
      const radius = [i === 0 ? 4 : 0, i === zones.length - 1 ? 4 : 0, i === zones.length - 1 ? 4 : 0, i === 0 ? 4 : 0];
      ctx.save();
      ctx.globalAlpha = isActive ? 1 : 0.4;
      roundPath(ctx, zx, stripY, zw, stripH, radius);
      ctx.clip();
      const grad = TRACK_GRADIENT[t];
      if (isActive) {
        ctx.shadowColor = hexA(style.tier, 0.6);
        ctx.shadowBlur = 10;
      }
      ctx.fillStyle = grad
        ? cssLinear(ctx, 90, zx, stripY, zw, stripH, grad.map((c, k) => [k / (grad.length - 1), c]))
        : TIER_STYLE[t].track;
      ctx.fillRect(zx, stripY, zw, stripH);
      ctx.shadowBlur = 0;
      // 分隔线
      if (i < zones.length - 1) {
        ctx.fillStyle = '#12101e';
        ctx.fillRect(zx + zw, stripY, 1, stripH);
      }
      // 文字
      setFont(ctx, 700, 9, FONT_D);
      ctx.fillStyle = '#191626';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(t, zx + zw / 2, stripY + stripH / 2 + 0.5);
      ctx.restore();
    }

    // vt-mark-in：left 从 0 滑到 --mark
    const markP = markProgress(card, zones);
    const markAnim = state.markAnim == null ? 1 : state.markAnim;
    const mx = stripX + clamp01(markP) * stripW * clamp01(markAnim);
    ctx.save();
    ctx.globalAlpha = clamp01(markAnim * 2.5);
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = hexA(style.tier, 0.9);
    ctx.shadowBlur = 9;
    roundPath(ctx, mx - 1.5, stripY - 4, 3, stripH + 8, 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#151324';
    ctx.lineWidth = 1.5;
    roundPath(ctx, mx - 1.5, stripY - 4, 3, stripH + 8, 2);
    ctx.stroke();
    ctx.restore();

    // 投稿 / 人气
    const vy = L.trackValueLine;
    const left = stripX;
    const right = stripX + stripW;
    ctx.textBaseline = 'middle';
    setFont(ctx, 500, 10, LOGO);
    ctx.fillStyle = TRACK_LABEL;
    ctx.textAlign = 'left';
    ctx.fillText('投稿', left, vy);
    const labelW = ctx.measureText('投稿').width;
    setFont(ctx, 600, 13, LOGO);
    ctx.fillStyle = TRACK_VALUE;
    ctx.fillText(formatFull(card.videos || 0), left + labelW + 4, vy);

    // 右下角大字显示人气（游戏 2026-12 改版后的卡面）；粉丝数仍在名字下方的小字统计里
    setFont(ctx, 500, 10, LOGO);
    ctx.textAlign = 'right';
    ctx.fillStyle = TRACK_LABEL;
    const popLabel = '人气';
    const popValue = formatCompact(popularityOf(card));
    setFont(ctx, 600, 13, LOGO);
    const valueW = ctx.measureText(popValue).width;
    ctx.fillStyle = TRACK_VALUE;
    ctx.fillText(popValue, right, vy);
    setFont(ctx, 500, 10, LOGO);
    ctx.fillStyle = TRACK_LABEL;
    ctx.fillText(popLabel, right - valueW - 4, vy);
    ctx.restore();
  }

  drawChips(ctx, card, state) {
    const tier = card.tier || 'N';
    const style = TIER_STYLE[tier] || TIER_STYLE.N;
    const chipAt = state.chipAt == null ? 9999 : state.chipAt;
    const items = [
      { key: 'group', icon: 'group', label: card.group || '个人势' },
    ];
    // 有直播间就在标签后面带上房间号；没有直播间就没有这个标签
    if ((card.room || 0) > 0) items.push({ key: 'room', icon: 'broadcast', label: `直播间 ${card.room}` });

    const y = L.chipsTop;
    const h = 19;
    let x = INSET + 4;
    const maxX = DESIGN_W - INSET - 4;

    ctx.save();
    ctx.textBaseline = 'middle';
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const p = clamp01((chipAt - i * 110) / 320);
      if (p <= 0) break;
      const ease = EASE_TAG(p);
      const alpha = Math.min(1, p * 3);

      setFont(ctx, 500, 10, LOGO);
      const tw = ctx.measureText(it.label).width;
      const w = 2 + 4 + 12 + 4 + tw + 7;
      if (x + w > maxX) break;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(0, (1 - ease) * 6);
      const chip = style.chip;
      fillRound(ctx, x, y, w, h, 5, mix(chip, '#1c1c2e', 0.82));
      ctx.strokeStyle = hexA(chip, 0.5);
      ctx.lineWidth = 1;
      roundPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 5);
      ctx.stroke();

      drawIcon(ctx, it.icon, x + 2 + 4 + 6, y + h / 2, 12, style.tier);
      setFont(ctx, 500, 10, LOGO);
      ctx.fillStyle = CHIP_TEXT;
      ctx.textAlign = 'left';
      ctx.fillText(it.label, x + 2 + 4 + 12 + 4, y + h / 2 + 0.3);
      ctx.restore();
      x += w + 4;
    }
    ctx.restore();
  }

  drawFooter(ctx, card) {
    const style = TIER_STYLE[card.tier] || TIER_STYLE.N;
    const y = L.footerLine;
    const left = INSET + 5;
    const right = DESIGN_W - INSET - 5;
    const rank = card.rank || 0;

    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.19)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(INSET, L.footerTop + 0.5);
    ctx.lineTo(DESIGN_W - INSET, L.footerTop + 0.5);
    ctx.stroke();

    setFont(ctx, 500, 10, LOGO);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = FOOTER_COLOR;
    ctx.fillText(`排名 ${formatFull(rank)} / 1000 亿`, left, y + 0.3);

    setFont(ctx, 600, 10, FONT_D);
    ctx.textAlign = 'right';
    ctx.fillStyle = style.tier;
    ctx.fillText(percentText(rank), right, y + 0.3);
    ctx.restore();
  }

  /* ---------------------------------------------------------------- 特效 */

  drawSheen(ctx, card, state) {
    const p = state.sheen;
    if (p <= 0 || p >= 1) return;
    ctx.save();
    clipRound(ctx, 0, 0, DESIGN_W, DESIGN_H, RADIUS);
    const x = -DESIGN_W + p * DESIGN_W * 3;
    const g = cssLinear(ctx, 115, x, 0, 110, DESIGN_H, [
      [0, 'rgba(255,255,255,0)'],
      [0.35, 'rgba(255,255,255,0.05)'],
      [0.5, 'rgba(255,255,255,0.3)'],
      [0.65, 'rgba(255,255,255,0.05)'],
      [1, 'rgba(255,255,255,0)'],
    ]);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    ctx.restore();
  }

  drawGlare(ctx, card, state) {
    const style = TIER_STYLE[card.tier] || TIER_STYLE.N;
    const t = state.time || 0;
    ctx.save();
    clipRound(ctx, 0, 0, DESIGN_W, DESIGN_H, RADIUS);
    const gx = DESIGN_W * (0.5 + 0.24 * Math.sin(t * 0.7));
    const gy = DESIGN_H * (0.34 + 0.07 * Math.cos(t * 0.5));
    radialEllipse(ctx, gx, gy, 170, 190, [
      [0, hexA(style.tier, 0.16)],
      [0.5, hexA(style.tier, 0.05)],
      [1, hexA(style.tier, 0)],
    ]);
    ctx.restore();
  }

  /** 全息箔：UR 以上才有，导出时叠一层很淡的彩虹。 */
  drawFoil(ctx, card, state) {
    const idx = tierIndex(card.tier);
    if (idx < 5) return;
    const t = state.time || 0;
    ctx.save();
    clipRound(ctx, 0, 0, DESIGN_W, DESIGN_H, RADIUS);
    const g = cssLinear(ctx, 108 + 14 * Math.sin(t * 0.5), 0, 0, DESIGN_W, DESIGN_H, [
      [0.2, 'rgba(165,231,255,0)'],
      [0.42, 'rgba(165,231,255,0.1)'],
      [0.5, 'rgba(255,255,255,0.16)'],
      [0.58, 'rgba(233,188,255,0.1)'],
      [0.8, 'rgba(233,188,255,0)'],
    ]);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = state.foil;
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    ctx.restore();
  }
}

/* ------------------------------------------------------------- 小工具 */

function hash(id, salt) {
  let r =
    (id >>> 0) ^
    Math.imul(Math.floor(id / 0x100000000), 0x45d9f3b) ^
    Math.imul(salt + 1, 0x6c8e9cf5);
  r = Math.imul(r ^ (r >>> 16), 0x21f0aaad);
  r = (r ^ (r >>> 15)) >>> 0;
  r = Math.imul(r, 0x735a2d97);
  return ((r ^ (r >>> 15)) >>> 0) / 0x100000000;
}

function drawCover(ctx, img, x, y, w, h, posY = 0.45) {
  const iw = img.width || img.naturalWidth || 600;
  const ih = img.height || img.naturalHeight || 600;
  const ir = iw / ih;
  const r = w / h;
  let sx;
  let sy;
  let sw;
  let sh;
  if (ir > r) {
    sh = ih;
    sw = sh * r;
    sx = (iw - sw) / 2;
    sy = 0;
  } else {
    sw = iw;
    sh = sw / r;
    sx = 0;
    sy = (ih - sh) * posY;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

/**
 * 档位条里的对数位置（游戏的 --mark）。
 *
 * 注意：游戏 2026-12 改版后档位按「人气」定，但档位条游标仍然用粉丝数在
 * 档位区间里的对数位置；人气被舰长抬上一档、粉丝数还在下一档区间时，
 * 游标会 clamp 到档位条起点（实测：艾尔莎 914,594 粉 / 161 舰长 → SP，
 * 游标停在 UR/SP 交界）。这里照抄，游标和游戏一致。
 */
export function markProgress(card, zones) {
  const tier = card.tier || 'N';
  const list = zones || (tier === 'SEC' ? TIER_ORDER : TIER_ORDER.filter((t) => t !== 'SEC'));
  const followers = Math.max(0, Number(card.followers) || 0);
  const idx = tierIndex(tier);
  const min = (t) => (t === 'SEC' ? Infinity : tierFloor(t));
  const below = min(list[idx] ?? 'N');
  const above = min(list[idx + 1] ?? 'SEC');
  const lo = Math.log10(below + 1);
  const hi = Math.log10(above + 1);
  const frac = Number.isFinite(hi) ? clamp01((Math.log10(followers + 1) - lo) / (hi - lo)) : 0;
  return Math.min(1, (idx + frac) / list.length);
}

const TIER_FLOORS = {
  N: 0,
  UC: 100,
  R: 1000,
  SR: 10000,
  SSR: 100000,
  UR: 500000,
  SP: 1000000,
  SSP: 2000000,
  SEC: Infinity,
};
function tierFloor(t) {
  return TIER_FLOORS[t] ?? 0;
}

/* ------------------------------------------------------------- 动画状态 */

/** 定妆照状态。 */
export function finalState(card) {
  return {
    time: 2,
    stage: 'landed',
    complete: true,
    showBack: false,
    flipAngle: Math.PI,
    cardScale: 1,
    cardY: 0,
    cardRot: 0,
    stamp: 1,
    counters: {
      score: card.score || scoreOf(card.followers || 0),
      followers: card.followers || 0,
      guards: card.guards || 0,
      videos: card.videos || 0,
      rank: card.rank || rankOf(card),
    },
    markAnim: 1,
    chipAt: 9999,
    sheen: 0,
    glare: 0,
    foil: 0,
    glow: 0,
    flash: 0,
    charge: 0,
    rimSpin: 0,
  };
}

/** 出场前置时长（秒）：游戏的 rise + charge + peak。 */
export function leadDuration(card) {
  return leadDurationMs(card.tier) / 1000;
}

/** 前置 + 翻牌的总时长（秒）。 */
export function flipDuration(card) {
  return revealDurationMs(card.tier) / 1000;
}

/** 前置结束（开始翻牌）的时间点（秒）。 */
export function flipStartAt(card) {
  return leadDuration(card);
}

/**
 * 充能值：前置阶段 0.08 → 1，每个 step 有一小段脉冲。
 * 和游戏一样，step 数量随档位增加，所以越高档「准备」的层次越多。
 */
function chargeAt(tMs, timeline) {
  const span = Math.max(1, timeline.flipAt);
  const p = clamp01(tMs / span);
  let charge = 0.08 + 0.92 * Math.pow(p, 0.55);
  for (const step of timeline.steps) {
    const d = (tMs - step) / 110;
    if (d >= 0 && d < 1) charge += 0.16 * (1 - d);
  }
  return clamp01(charge);
}

/**
 * 翻牌动画状态：卡背充能（出场前置）→ 翻到卡面。t 单位秒。
 *
 * 前置跟着游戏的分档时间轴走：N/UC 几乎没有，R 开始每档更久，
 * SEC 要充能 4.36 秒才翻。翻完就是定妆照（finalState）。
 */
export function flipState(t, card, effects = false) {
  const base = finalState(card);
  const timeline = revealTimeline(card.tier);
  const prep = leadDuration(card);
  const flip = flipDurationMs(card.tier) / 1000;
  if (t >= prep + flip) return base;

  if (t < prep) {
    const tMs = t * 1000;
    const k = prep > 0 ? clamp01(t / prep) : 1;
    const charge = chargeAt(tMs, timeline);
    const targetIdx = tierIndex(card.tier);
    /**
     * 充能时卡背「一档一档往上抬」：每个 charge step 升一档配色，
     * 第 n 个 step 后显示 TIER_ORDER[n]，最后落在目标档位。
     * 没有 step 的 N/UC 直接显示目标档位。
     */
    const passed = timeline.steps.filter((step) => tMs >= step).length;
    const displayIdx = timeline.steps.length ? Math.min(targetIdx, passed) : targetIdx;
    const displayTier = TIER_ORDER[displayIdx] || card.tier;
    // 刚升完档的一小段：亮度/描边再顶一下，提示「升级了」，但不晃卡片
    let stepPulse = 0;
    for (const step of timeline.steps) {
      const d = (tMs - step) / 180;
      if (d >= 0 && d < 1) stepPulse = Math.max(stepPulse, 1 - d);
    }
    // 峰值悬停：最后 peak 毫秒里闪一下，翻牌瞬间切走
    const peak = timeline.peak > 0 ? clamp01((tMs - timeline.peakAt) / timeline.peak) : 0;
    return {
      ...base,
      time: t,
      stage: 'charge',
      complete: false,
      showBack: true,
      flipAngle: Math.PI,
      // 不抖：只做很轻的抬升，画面重心交给一档一档变色的卡背
      cardScale: 1 + 0.008 * k,
      cardY: -DESIGN_H * 0.008 * k,
      stamp: 0,
      charge: clamp01(charge + 0.1 * stepPulse),
      tierOverride: displayTier,
      stepPulse,
      rimSpin: (t * (0.28 + 0.09 * targetIdx)) % 1,
      glow: effects ? 0.1 + 0.52 * charge : 0,
      glare: 0,
      foil: effects ? 0.18 * charge : 0,
      flash: effects ? 0.62 * peak : 0,
    };
  }

  const p = clamp01((t - prep) / flip);
  const eased = EASE_FLIP(p);
  const mid = 1 - Math.abs(p * 2 - 1); // 0 → 1 → 0

  return {
    ...base,
    time: t,
    stage: 'flip',
    complete: false,
    showBack: eased < 0.5,
    flipAngle: Math.PI * (1 - eased),
    // vt-flip-over：1.05 → 1.08 → 1，同时轻微上浮
    cardScale: p < 0.5 ? 1.05 + 0.03 * (p * 2) : 1.08 - 0.08 * ((p - 0.5) * 2),
    cardY: -DESIGN_H * 0.03 * mid,
    charge: 1,
    rimSpin: (t * (0.28 + 0.09 * tierIndex(card.tier))) % 1,
    glow: effects ? 0.24 + 0.4 * eased : 0,
    glare: effects ? eased : 0,
    flash: effects ? Math.max(0, 1 - Math.abs(p - 0.5) / 0.22) : 0,
    foil: effects ? eased * 0.7 : 0,
  };
}

/* ------------------------------------------------------- 视频导出的时间轴 */

/**
 * 视频片段结构：卡背停留 → 出场前置（充能）→ 翻牌 → 定妆照停留。
 *   lead  卡背停留（秒）
 *   prep  出场前置（按档位，游戏时间轴）
 *   flip  翻牌（按档位）
 *   hold  翻完停留（秒）
 * 单位秒；总时长 = lead + prep + flip + hold。
 */
export function videoClip(card, opts = {}) {
  const lead = opts.lead ?? 0.6;
  const hold = opts.hold ?? 1.2;
  const prep = leadDuration(card);
  const flip = flipDurationMs(card.tier) / 1000;
  return {
    lead,
    prep,
    flip,
    hold,
    flipAt: lead + prep,
    revealAt: lead + prep + flip,
    total: lead + prep + flip + hold,
  };
}

/**
 * 视频导出用的逐帧状态。t 单位秒，从片段开头算。
 * effects 打开时会带流光 / 辉光 / 翻牌白闪。
 */
export function videoState(t, card, opts = {}) {
  const clip = opts.clip || videoClip(card, opts);
  const effects = !!opts.effects;
  const holdT = t - clip.revealAt;

  if (holdT >= 0) {
    // 定妆照：一缕流光扫过卡面，收在静止状态
    const s = finalState(card);
    const k = Math.min(1, holdT / Math.max(0.001, clip.hold));
    s.time = 2 + holdT;
    s.sheen = effects ? 0.02 + 0.82 * k : 0;
    s.glare = effects ? 0.35 + 0.65 * k : 0;
    s.glow = effects ? 0.34 + 0.24 * k : 0;
    s.foil = effects ? 0.5 * k : 0;
    return s;
  }

  // 卡背停留 + 出场前置 + 翻牌：交给 flipState 按同一条时间轴算
  if (t >= clip.lead) return flipState(t - clip.lead, card, effects);

  // 卡背待机：不缩放，只有一点点充能光
  const s = finalState(card);
  s.time = t;
  s.stage = 'lead';
  s.complete = false;
  s.showBack = true;
  s.flipAngle = Math.PI;
  s.cardScale = 1;
  s.cardY = 0;
  s.charge = 0.12 + 0.1 * Math.min(1, t / Math.max(0.001, clip.lead));
  s.glow = effects ? 0.1 : 0;
  s.rimSpin = (t / 4) % 1;
  return s;
}
