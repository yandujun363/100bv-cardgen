/*
 * 100B 卡面工坊 —— 卡片数据与确定性生成器
 *
 * 这里的算法来自 laplace.live/100bv 前端 bundle 的静态分析（2026-12 构建，
 * 以及 2026-12-05 对游戏「人气评分」改版的实测核对）：
 *   - 人气 / 稀有度阈值、评分、排名空间、id <-> 排名双射
 *   - 礼物码 V1.<b64url(xor(payload))>.<fnv1a-base36>
 *
 * 2026-12 改版后的口径：
 *   - 游戏里的「人气」= 粉丝数 + 100 × 粉丝团人数 + 1000 × 舰长数；
 *     稀有度改由人气决定，改名后的「评分」和排名仍然按粉丝数算。
 *   - 粉丝团人数没有一键接口，工具里单独开一个「粉丝团人数（粉丝牌）」输入框；
 *     不填就按 0 计，档位只会比游戏低、不会高。卡面大字显示人气，小字统计显示粉丝数。
 *   - 游戏排名还会叠加真实主播名单的占位，这里删掉了名单，只用纯公式。
 *
 * 说明：
 *   - 只做真卡：uid 就是 B 站 mid。
 *   - 本模块不读写 localStorage，也不发网络请求。
 */

export const TIER_ORDER = ['N', 'UC', 'R', 'SR', 'SSR', 'UR', 'SP', 'SSP', 'SEC'];
export const TIER_MIN = {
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
export const SEC_UID = 3493260125276695; // 0xC691A00E00A17，ハイルラプラス

export const TIER_STYLE = {
  N: {
    tier: '#cad0e1',
    chip: '#a5adc6',
    track: '#8a90a6',
    ink: '#211d31',
    metal: [
      [0, '#c4ccdd'],
      [0.2, '#83899d'],
      [0.44, '#edf2ff'],
      [0.68, '#62667b'],
      [0.96, '#d6dcea'],
    ],
  },
  UC: {
    tier: '#8fdcbf',
    chip: '#86d6b6',
    track: '#86d6b6',
    ink: '#211d31',
    metal: [
      [0, '#d4f7ea'],
      [0.2, '#4f9a80'],
      [0.43, '#ecfff8'],
      [0.67, '#3f8069'],
      [0.96, '#c2efde'],
    ],
  },
  R: {
    tier: '#8fcaff',
    chip: '#7fbaff',
    track: '#7fbaff',
    ink: '#211d31',
    metal: [
      [0, '#b8eaff'],
      [0.2, '#4987bd'],
      [0.43, '#deeaff'],
      [0.67, '#5c7fde'],
      [0.96, '#b3dbff'],
    ],
  },
  SR: {
    tier: '#dab2ff',
    chip: '#c99cff',
    track: '#c99cff',
    ink: '#211d31',
    metal: [
      [0, '#e1cbff'],
      [0.2, '#ac69cd'],
      [0.43, '#f8e9ff'],
      [0.67, '#8d6dc8'],
      [0.96, '#ebc6ff'],
    ],
  },
  SSR: {
    tier: '#ffce80',
    chip: '#ffc46b',
    track: '#ffc46b',
    ink: '#211d31',
    metal: [
      [0, '#ffe4a3'],
      [0.2, '#bd782e'],
      [0.43, '#fff0c7'],
      [0.67, '#a85b25'],
      [0.96, '#ffdb89'],
    ],
  },
  UR: {
    tier: '#e4d3ff',
    chip: '#ff9fe0',
    track: 'rainbow',
    ink: '#211d31',
    metal: [
      [0, '#fff4bc'],
      [0.15, '#8af5dc'],
      [0.32, '#9dbfff'],
      [0.46, '#deb1ff'],
      [0.64, '#ffb8c3'],
      [0.79, '#fff0a5'],
      [0.96, '#8fe4ee'],
    ],
    rim: ['#fff4bc', '#8af5dc', '#9dbfff', '#deb1ff', '#ffb8c3', '#fff0a5', '#8fe4ee', '#fff4bc'],
  },
  SP: {
    tier: '#ff8fb1',
    chip: '#ff8fb1',
    track: 'sp',
    ink: '#ffffff',
    badge: [
      [0, '#a8325c'],
      [0.22, '#4f0d29'],
      [0.45, '#bf456f'],
      [0.68, '#3f0a22'],
      [0.96, '#8e2550'],
    ],
    metal: [
      [0, '#ffd6e2'],
      [0.2, '#c93a68'],
      [0.43, '#ffe6ee'],
      [0.67, '#9c2350'],
      [0.96, '#ffc4d5'],
    ],
    rim: ['#ffd1dc', '#ff5d8f', '#ffb36b', '#ff2e6e', '#ffe1ea', '#c2185b', '#ffd1dc'],
  },
  SSP: {
    tier: '#aab3ff',
    chip: '#a9b2ff',
    track: 'ssp',
    ink: '#ffffff',
    badge: [
      [0, '#4a46b5'],
      [0.2, '#1b1654'],
      [0.38, '#3b63a6'],
      [0.56, '#271a69'],
      [0.76, '#6e3b8c'],
      [0.96, '#2a2c85'],
    ],
    metal: [
      [0, '#e3e7ff'],
      [0.18, '#5a4bd6'],
      [0.36, '#cdf3ff'],
      [0.54, '#7a52d6'],
      [0.74, '#ffcdf3'],
      [0.96, '#9fa9ff'],
    ],
    rim: ['#c9d4ff', '#5a4bd6', '#9ee8ff', '#3b2a8f', '#ffb3f0', '#4a38c0', '#d7f3ff', '#c9d4ff'],
  },
  SEC: {
    tier: '#ffe7a3',
    chip: '#ffe39a',
    track: 'sec',
    ink: '#ffffff',
    badge: [
      [0, '#33343f'],
      [0.11, '#0a0a0f'],
      [0.25, '#484959'],
      [0.36, '#111117'],
      [0.5, '#2c2d38'],
      [0.62, '#07070a'],
      [0.76, '#3e3f4d'],
      [0.88, '#16161d'],
      [1, '#16161d'],
    ],
    metal: [
      [0, '#fffaf0'],
      [0.17, '#d6ad55'],
      [0.34, '#fffdf5'],
      [0.48, '#c3f0ff'],
      [0.62, '#f7d2ff'],
      [0.78, '#ffe7a8'],
      [0.96, '#b8862b'],
    ],
    rim: ['#fff6d8', '#b8862b', '#ffffff', '#6b5a3a', '#ffe39a', '#2a2318', '#fff0c0', '#fff6d8'],
  },
};

export const TRACK_GRADIENT = {
  UR: ['#ff9fe0', '#99efff', '#fff2a1'],
  SP: ['#ff8fb1', '#ffb36b'],
  SSP: ['#9fa9ff', '#ffb3f0', '#9ee8ff'],
  SEC: ['#ffe39a', '#fffaf0', '#c3f0ff'],
};

/* ------------------------------------------------------------------ 基础数学 */

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ------------------------------------------------ 粉丝数 <-> 排名（1e11 空间） */

const RANK_TABLE = [
  [1, 6e6],
  [1e3, 1e6],
  [1e5, 1e5],
  [1e7, 1e4],
  [1e9, 1e3],
  [1e11, 0],
];

function interp(e, t, r, n, a) {
  return n * Math.exp((Math.log(e / t) / Math.log(r / t)) * Math.log(a / n));
}

/** 粉丝数 -> 排名（oP）。 */
export function followersToRank(f) {
  for (let i = 1; i < RANK_TABLE.length; i++) {
    const [r, n] = RANK_TABLE[i - 1];
    const [a, ii] = RANK_TABLE[i];
    if (f >= ii) {
      const t = ii === 0 ? 1 : 0;
      return Math.round(interp(Math.min(f, n) + t, n + t, ii + t, r, a));
    }
  }
  return 0;
}

/** 排名 -> 粉丝数（oj）。 */
export function rankToFollowers(rank) {
  for (let i = 1; i < RANK_TABLE.length; i++) {
    const [r, n] = RANK_TABLE[i - 1];
    const [a, ii] = RANK_TABLE[i];
    if (rank <= a) {
      if (rank === a) return ii;
      const t = ii === 0 ? 1 : 0;
      return Math.floor(interp(Math.max(r, rank), r, a, n + t, ii + t) - t);
    }
  }
  return 0;
}

/** id -> 排名（oz）。 */
export function idToRank(id) {
  return 1 + ((id - 1) * 65537) % 1e11;
}

/** 排名 -> id（oS）。 */
export function rankToId(rank) {
  return 1 + Number((BigInt(rank - 1) * 32810473473n) % 100000000000n);
}

const GOLDEN = (Math.sqrt(5) - 1) / 2;
function isGeneratedRank(n) {
  return n >= 1000 || (n > 209 && (n * GOLDEN) % 1 < (n - 209) / 791);
}
const GENERATED_RANKS = Array.from({ length: 999 }, (_, i) => i + 1).filter(isGeneratedRank);

/** 1000亿排名空间里“已生成排名”的个数（oR）。 */
export function generatedRankCount(rank) {
  return rank >= 1000 ? GENERATED_RANKS.length + rank - 1000 : GENERATED_RANKS.filter((n) => n < rank).length;
}

export const GENERATED_RANK_COUNT = GENERATED_RANKS.length;

/* ----------------------------------------------------------- 人气 / 稀有度 / 评分 */

export const FANS_GROUP_WEIGHT = 100; // 每位粉丝团成员
export const GUARD_WEIGHT = 1000; // 每位舰长

/**
 * 隐藏人气（2026-12 改版后的新评分）。
 *
 * 游戏里真实主播的人气 = 粉丝数 + 100 × 粉丝团人数 + 1000 × 舰长数。
 * 粉丝团人数只能爬 B 站接口拿到，工具里单独开输入框手填（「粉丝牌」那个）；
 * 不填按 0 计，算出来的人气 ≤ 游戏人气，档位只会低、不会虚高。
 */
export function popularityOf(card) {
  const followers = Math.max(0, Number(card?.followers) || 0);
  const fansGroup = Math.max(0, Number(card?.fansGroup) || 0);
  const guards = Math.max(0, Number(card?.guards) || 0);
  return followers + FANS_GROUP_WEIGHT * fansGroup + GUARD_WEIGHT * guards;
}

/** 稀有度：按人气算；SEC 只看特殊 uid。 */
export function tierOf(popularity, uid) {
  if (uid != null && Number(uid) === SEC_UID) return 'SEC';
  const s = Math.max(0, Number(popularity) || 0);
  let t = 'N';
  for (const tier of TIER_ORDER) {
    if (s >= TIER_MIN[tier]) t = tier;
  }
  return t;
}

/**
 * 评分：游戏 2026-12 里把卡面那个「等级」数字改名成了「评分」，
 * 图鉴的排序口径「评分从高到低」就是按它排；公式没变，仍然只按粉丝数算。
 */
export function scoreOf(followers) {
  return Math.floor(40 + 20 * Math.log10(Math.max(0, Number(followers) || 0) + 1));
}

/* ------------------------------------------------------------------ 格式与礼物码 */

export function formatFull(n) {
  return Number(n || 0).toLocaleString('zh-CN');
}

export function formatCompact(n) {
  try {
    return new Intl.NumberFormat('zh-CN', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(Number(n || 0));
  } catch {
    return String(n);
  }
}

/**
 * 卡面页脚右上角的百分比（游戏里的 L 函数）：
 *   1 - rank / 1000亿，按排名量级决定小数位（<1e3 九位、<1e5 七位、<1e7 五位、其余两位）。
 */
export function percentText(rank) {
  const r = Math.max(0, Number(rank) || 0);
  const value = 1 - r / 1e11;
  const digits = r < 1e3 ? 9 : r < 1e5 ? 7 : r < 1e7 ? 5 : 2;
  try {
    return new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: digits }).format(value);
  } catch {
    return `${(value * 100).toFixed(digits)}%`;
  }
}

/** 兼容旧名字。 */
export function formatPercent(rank) {
  return percentText(rank);
}

export function faceUrl(uid, face, size = 600) {
  if (!face || face === 'noface' || face.endsWith('/noface.jpg')) return '';
  if (/^https?:\/\//i.test(face)) {
    return /hdslb\.com/i.test(face) ? `${face}@${size}w_${size}h` : face;
  }
  let sum = 0;
  for (const ch of String(uid)) sum += ch.charCodeAt(0);
  return `https://i${sum % 3}.hdslb.com${face}@${size}w_${size}h`;
}

export function cardKey(card) {
  return card ? `b${card.uid}` : '';
}

const XOR = (s) =>
  Array.from(s, (c, i) => String.fromCharCode(c.charCodeAt(0) ^ ((153 + 29 * i) % 256))).join('');

function fnv36(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

function encodePayload(payload) {
  const x = XOR(payload);
  const raw = String.fromCharCode(...Array.from(x, (c) => c.charCodeAt(0) & 0xff));
  const b64 = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `V1.${b64}.${fnv36(payload)}`;
}

/** 真卡礼物码：b.<uid>。 */
export function giftCode(card) {
  if (!Number.isSafeInteger(card.uid) || card.uid <= 0) throw new Error('uid 必须是正整数');
  return encodePayload(`b.${card.uid.toString(36)}`);
}

/** 输入可以是裸 mid、mid=、uid:、space 链接。 */
export function parseMid(input) {
  const text = String(input || '').trim();
  if (!text) return null;
  let m = text.match(/(?:space\.bilibili\.com\/|^\/?)(\d{1,16})\/?$/i);
  if (!m) m = text.match(/(?:^|\b)(?:mid|uid)\s*[=:：]\s*(\d{1,16})\b/i);
  if (!m) m = text.match(/(\d{1,16})/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/* -------------------------------------------------------------------- 排名 */

/**
 * 纯算法排名：只用粉丝数走 oR(oP(f))，不叠加任何名单占位。
 *
 * 游戏里还会把真实主播名单上「粉丝更多的人数」加进来；本工具删掉了名单，
 * 所以数字会比游戏小 0~几千位（游戏里 914,594 粉显示 662，这里算 591）。
 * 换算成页脚百分比差异在小数点后五~七位，肉眼看不出来。
 */
export function formulaRank(followers) {
  const f = Math.max(0, Number(followers) || 0);
  return Math.max(1, Math.min(1e11, 1 + generatedRankCount(followersToRank(f))));
}

/** 卡面页脚显示的排名：只按粉丝数的纯公式。 */
export function rankOf(card) {
  return formulaRank(card?.followers);
}

/* ------------------------------------------------------------------ 卡片归一化 */

export function normalizeCard(raw) {
  if (!raw || raw.kind !== 'real') throw new Error('只支持真卡');
  const uid = Number(raw.uid);
  if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error('uid 非法');
  const followers = Math.max(0, Math.trunc(Number(raw.followers) || 0));
  const fansGroup = Math.max(0, Math.trunc(Number(raw.fansGroup) || 0));
  const guards = Math.max(0, Math.trunc(Number(raw.guards) || 0));
  const popularity = popularityOf({ followers, fansGroup, guards });
  return {
    kind: 'real',
    uid,
    name: String(raw.name || '').slice(0, 100) || `UID ${uid}`,
    face: String(raw.face || ''),
    followers,
    fansGroup,
    guards,
    videos: Math.max(0, Math.trunc(Number(raw.videos) || 0)),
    group: String(raw.group || '').slice(0, 120),
    room: Math.max(0, Math.trunc(Number(raw.room) || 0)),
    popularity,
    tier: tierOf(popularity, uid),
    score: scoreOf(followers),
    faceDataUrl: raw.faceDataUrl || null,
  };
}

export function makeDefaultRealCard() {
  return normalizeCard({
    kind: 'real',
    uid: 11073,
    name: 'hanser',
    face: '/bfs/face/0d179321aca5adc3a18f5e257c2f8ada1956063b.jpg',
    followers: 5177648,
    fansGroup: 0,
    guards: 121,
    videos: 350,
    group: '',
    room: 48743,
  });
}

