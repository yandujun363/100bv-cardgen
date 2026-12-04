/*
 * 翻牌动画的时长与档位配色
 *
 * 时长按档位走：档位越高翻得越从容。数值集中在这里，改播放速度只动这一张表。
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

/** 翻牌时长（毫秒）。 */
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

export function tierIndex(tier) {
  const i = TIER_ORDER.indexOf(tier);
  return i < 0 ? 0 : i;
}

export function flipDurationMs(tier) {
  return FLIP_MS[tier] || FLIP_MS.N;
}
