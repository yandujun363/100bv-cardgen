/*
 * 翻牌动画的时间轴、时长与档位配色
 *
 * 两道时间：
 *   1. 出场前置（rise / charge / peak）：照抄游戏 2026-12 的 reveal 时间轴。
 *      档位越高，充能步数越多、准备越久；N/UC 几乎没有前置，SEC 要到 4.36 秒才开始翻。
 *   2. 翻牌本身（flip）：保留本工具原来的节奏（0.82~1.34 秒），只在前置结束后开始。
 *
 * 游戏里的实现（laplace.live/100bv，2026-12 bundle 的模块 175752）：
 *   REVEAL 表每一项是 {rise, charge, peak, flip, settle}：
 *     - rise   卡背浮起的时长
 *     - charge 充能时长，按档位拆成 tierIndex 个 step（0.82×charge 的 1.5 次缓出）
 *     - peak   峰值悬停，之后才翻
 *     - flip   翻牌
 *     - settle 翻完落定
 *   前置 = rise + charge + peak，翻牌从 rise + charge + peak 开始。
 *   这里原样保留 rise/charge/peak/steps 的数值，flip 用本工具自己的 FLIP_MS 表。
 */

import { TIER_ORDER } from './card.js';

/** 充能光 / 卡背配色（--charge-color）。 */
export const TIER_CHARGE = {
  N: '#e9ecf8',
  UC: '#b8f5de',
  R: '#8fcaff',
  SR: '#d6a8ff',
  SSR: '#ffc861',
  UR: '#ff9ee6',
  SP: '#ff7aa6',
  SSP: '#a9a2ff',
  SEC: '#ffe39a',
};

/** 翻牌时长（毫秒）。前置结束后才开始。 */
export const FLIP_MS = {
  N: 820,
  UC: 860,
  R: 900,
  SR: 960,
  SSR: 1020,
  UR: 1100,
  SP: 1180,
  SSP: 1260,
  SEC: 1340,
};

/**
 * 游戏 2026-12 的 reveal 时间轴（毫秒），原样照抄。
 * 前置（rise + charge + peak）就是「出场前置」，越高档越长。
 */
export const REVEAL_MS = {
  N: { rise: 170, charge: 0, peak: 0, flip: 300, settle: 240 },
  UC: { rise: 175, charge: 0, peak: 0, flip: 305, settle: 330 },
  R: { rise: 190, charge: 520, peak: 0, flip: 320, settle: 460 },
  SR: { rise: 210, charge: 1150, peak: 130, flip: 360, settle: 720 },
  SSR: { rise: 230, charge: 1900, peak: 240, flip: 400, settle: 980 },
  UR: { rise: 240, charge: 2400, peak: 300, flip: 430, settle: 1150 },
  SP: { rise: 250, charge: 2800, peak: 360, flip: 460, settle: 1300 },
  SSP: { rise: 260, charge: 3200, peak: 420, flip: 480, settle: 1450 },
  SEC: { rise: 280, charge: 3600, peak: 480, flip: 500, settle: 1600 },
};

export function tierIndex(tier) {
  const i = TIER_ORDER.indexOf(tier);
  return i < 0 ? 0 : i;
}

export function flipDurationMs(tier) {
  return FLIP_MS[tier] || FLIP_MS.N;
}

/**
 * 出场前置的时间轴（毫秒）。
 *
 * steps 与游戏一致：第 i 个充电点 = round(rise + 0.82 × charge × (1 - (1 - (i+1)/n)^1.5))，
 * n = 档位序号（R=2、SR=3 …… SEC=8）。N/UC 的 charge 为 0，没有 step。
 */
export function revealTimeline(tier) {
  const row = REVEAL_MS[tier] || REVEAL_MS.N;
  const count = row.charge ? tierIndex(tier) : 0;
  const steps = Array.from({ length: count }, (_, i) =>
    Math.round(row.rise + 0.82 * row.charge * (1 - (1 - (i + 1) / count) ** 1.5))
  );
  const peakAt = row.rise + row.charge;
  const flipAt = peakAt + row.peak;
  const impact = flipAt + Math.round(0.35 * row.flip);
  return { ...row, steps, peakAt, flipAt, impact, done: impact + row.settle };
}

/** 出场前置总时长（毫秒）：rise + charge + peak。 */
export function leadDurationMs(tier) {
  return revealTimeline(tier).flipAt;
}

/** 前置 + 翻牌的总时长（毫秒）。 */
export function revealDurationMs(tier) {
  return leadDurationMs(tier) + flipDurationMs(tier);
}
