/*
 * 100B 卡面工坊 —— 主应用
 *
 * 无后端：
 *   - 卡片存在 IndexedDB
 *   - 真卡的 B 站数据 / 游戏存档通过油猴桥接获取
 *   - 翻牌预览 + 音效 + PNG / 视频导出，全部在浏览器里完成
 *   - 视频是实时录屏，录制期间必须保持页面在前台
 */

import { Bridge } from './bridge.js';
import * as db from './db.js';
import {
  TIER_STYLE,
  cardKey,
  cardRank,
  faceUrl,
  formulaRank,
  formatCompact,
  formatFull,
  giftCode,
  makeDefaultRealCard,
  normalizeCard,
  parseMid,
  rosterSize,
  setRoster,
} from './card.js';
import { BASE_W, BASE_H, DESIGN_W, DESIGN_H, CardRenderer, finalState, flipDuration, flipState, videoClip } from './renderer.js';
import {
  VIDEO_SIZES,
  canRecordForeground,
  downloadImage,
  downloadVideo,
  heroState,
  videoSupport,
} from './export.js';
import { GameAudio } from './audio.js';
import { tierIndex } from './flip.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  drafts: {
    real: makeDefaultRealCard(),
  },
  cards: [],
  selectedKey: '',
  bridge: new Bridge(),
  settings: {
    pngScale: 2,
    previewEffects: false,
    videoSize: '1080x1920',
    videoFps: 30,
    videoDuration: 'auto',
    sound: true,
    rankMode: 'roster',
  },
  faceUrl: '',
  faceImage: null,
  rosterLoaded: false,
  busy: false,
  playing: false,
  raf: 0,
  stopSounds: null,
  thumbToken: 0,
};

const renderer = new CardRenderer();
const audio = new GameAudio();
const canvas = $('#cardCanvas');
const ctx = canvas.getContext('2d', { alpha: true });
const fxCanvas = $('#fxCanvas');
const fx = fxCanvas.getContext('2d', { alpha: true });

/* ------------------------------------------------------------------ 工具 */

function intOr(v, fallback = 0) {
  const n = Number(String(v ?? '').replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer = 0;
function toast(msg, type = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${type}`.trim();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, 3200);
}

function setBusy(b) {
  state.busy = b;
  for (const id of ['#btnPng', '#btnVideo', '#btnReplay', '#btnSave', '#btnSyncSave', '#btnFillBili']) {
    const el = $(id);
    if (el) el.disabled = b;
  }
  if (!b) {
    updateBridgeUI();
    syncVideoButton();
  }
}

/* ------------------------------------------------------------------ 导出进度 */

function showProgress(text) {
  $('#progress').hidden = false;
  $('#progressBar').style.width = '0%';
  $('#progressText').textContent = text || '';
}

function updateProgress(p, text) {
  const k = Math.min(1, Math.max(0, Number(p) || 0));
  $('#progressBar').style.width = `${Math.round(k * 100)}%`;
  if (text) $('#progressText').textContent = `${text} ${Math.round(k * 100)}%`;
}

function hideProgress() {
  $('#progress').hidden = true;
}

function updateSoundButton() {
  const btn = $('#btnSound');
  if (!btn) return;
  btn.textContent = audio.enabled ? '🔊 音效已开' : '🔇 音效已关';
  btn.classList.toggle('off', !audio.enabled);
  btn.title = audio.supported
    ? audio.enabled
      ? '点击关闭音效（视频导出会一并静音）'
      : '点击开启音效（预览和视频导出都会带声音）'
    : '当前浏览器不支持 AudioContext';
  btn.disabled = !audio.supported;
}

let recMaskEl = null;
function showRecMask(on) {
  if (!on) {
    recMaskEl?.remove();
    recMaskEl = null;
    return;
  }
  if (recMaskEl) return;
  recMaskEl = document.createElement('div');
  recMaskEl.className = 'rec-mask';
  recMaskEl.innerHTML =
    '<div class="rec-card"><span class="rec-dot"></span>正在录制 · 请保持本页面在前台<div class="rec-sub">不要切标签页 / 最小化，几秒后自动下载</div></div>';
  document.body.appendChild(recMaskEl);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** 实际生效的排名口径：选了免名单、或名单没加载成功，都退回公式。 */
function rankModeActive() {
  return state.settings.rankMode === 'formula' || !state.rosterLoaded ? 'formula' : 'roster';
}

function rankFor(card) {
  return cardRank(card, rankModeActive());
}

/* ------------------------------------------------------------------ 表单读写 */

function readRealCard() {
  const fallback = state.drafts.real;
  const uid = parseMid($('#midInput').value) || fallback.uid || 11073;
  const card = normalizeCard({
    kind: 'real',
    uid,
    name: $('#nameInput').value.trim() || fallback.name || `UID ${uid}`,
    face: $('#faceInput').value.trim(),
    followers: intOr($('#followersInput').value, fallback.followers || 0),
    guards: intOr($('#guardsInput').value, fallback.guards || 0),
    videos: intOr($('#videosInput').value, fallback.videos || 0),
    group: $('#groupInput').value.trim(),
    room: intOr($('#roomInput').value, fallback.room || 0),
    faceDataUrl: fallback.faceDataUrl || null,
  });
  card.rank = rankFor(card);
  return card;
}

function collectDraft() {
  const card = readRealCard();
  state.drafts.real = card;
  return card;
}

function setInputValue(sel, value) {
  const el = $(sel);
  if (el) el.value = value == null ? '' : String(value);
}

function fillInputs(card) {
  setInputValue('#midInput', card.uid);
  setInputValue('#nameInput', card.name);
  setInputValue('#faceInput', card.face);
  setInputValue('#followersInput', card.followers);
  setInputValue('#guardsInput', card.guards);
  setInputValue('#videosInput', card.videos);
  setInputValue('#groupInput', card.group);
  setInputValue('#roomInput', card.room);
}

/* ------------------------------------------------------------------ 显示更新 */

function updateRealDisplays(card) {
  const style = TIER_STYLE[card.tier] || TIER_STYLE.N;
  $('#tierReal').textContent = card.tier;
  $('#tierReal').style.color = style.tier;
  $('#levelReal').textContent = String(card.level);
  updateRankDisplays(card);
}

/**
 * 排名显示 + 口径提示。
 * 公式口径下顺带给出名单口径的数字，方便看两者差多少。
 */
function updateRankDisplays(card) {
  const mode = rankModeActive();
  const formula = formulaRank(card.followers);
  const roster = rosterSize();
  const el = $('#rankReal');
  const hint = $('#rankHint');
  if (el) el.textContent = `${formatFull(card.rank)} · ${mode === 'formula' ? '公式' : '名单'}`;
  if (!hint) return;
  const wantRoster = state.settings.rankMode !== 'formula';
  if (mode === 'formula' && wantRoster) {
    // 选了名单优先但文件没拿到：不要让人以为还是名单口径
    hint.textContent = `选了名单优先，但没加载到 data/roster.json，暂时按公式算：${formatFull(formula)}。把文件放回去刷新即可。`;
  } else if (mode === 'formula') {
    hint.textContent = roster
      ? `公式排名 ${formatFull(formula)}；名单口径会是 ${formatFull(cardRank(card, 'roster'))}。免名单模式不加载 data/roster.json，数字会偏小（最多约 ${formatFull(roster)} 位）。`
      : '免名单模式：只用粉丝数公式，不需要 data/roster.json；数字会比游戏显示偏小（名单里比他粉丝多的人数没算进去）。';
  } else {
    hint.textContent = `名单快照 ${formatFull(roster)} 人（data/roster.json）；换公式口径是 ${formatFull(formula)}。名单更新前，名次可能差几位。`;
  }
}

function updateStageMeta(card) {
  const scale = state.settings.pngScale || 2;
  const modeTag = rankModeActive() === 'formula' ? ' · 排名按公式' : '';
  $('#stageMeta').textContent = `${card.tier} · ${formatCompact(card.followers)} 粉${modeTag} · 预览 ${BASE_W}×${BASE_H} · PNG ${BASE_W * scale}×${BASE_H * scale}`;
  document.title = `100B 卡面工坊 · ${card.name || '卡面'}`;
}

function updateSaveButton() {
  const card = collectDraft();
  const exists = state.cards.some((row) => row.key === cardKey(card));
  $('#btnSave').textContent = exists ? '更新卡库' : '存入卡库';
}

function refreshAll(play = false) {
  const card = collectDraft();
  updateRealDisplays(card);
  updateStageMeta(card);
  state.selectedKey = cardKey(card);
  updateSaveButton();
  refreshFace(card, () => {
    renderStill(card);
    if (play) startFlip(card);
  });
}

/* ------------------------------------------------------------------ 头像加载 */

function faceSrcFor(card, size = 600) {
  return card.faceDataUrl || faceUrl(card.uid, card.face, size);
}

function refreshFace(card, done) {
  const url = faceSrcFor(card);
  if (url === state.faceUrl) {
    done();
    return;
  }
  state.faceUrl = url;
  state.faceImage = null;
  if (!url) {
    done();
    return;
  }
  renderer.images.load(url).then((img) => {
    if (state.faceUrl !== url) return;
    state.faceImage = img;
    done();
  });
}

async function ensureFaceImage(card, size = 600) {
  const url = faceSrcFor(card, size);
  if (!url) return null;
  return renderer.images.load(url);
}

/* ------------------------------------------------------------------ 渲染 */

/** 让画布位图跟显示尺寸 × DPR 对齐，避免浏览器把 600px 位图缩小后出现拼接缝。 */
function sizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const cssW = Math.max(240, Math.round(rect.width || 372));
  const w = Math.max(300, Math.round(cssW * dpr));
  const h = Math.round((w * BASE_H) / BASE_W);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  // 翻牌画布铺满整个舞台（clientWidth/Height 是 padding box，和 inset:0 对得上）
  const stage = $('#stage');
  const fw = Math.max(1, Math.round((stage.clientWidth || cssW) * dpr));
  const fh = Math.max(1, Math.round((stage.clientHeight || 0) * dpr));
  if (fxCanvas.width !== fw || fxCanvas.height !== fh) {
    fxCanvas.width = fw;
    fxCanvas.height = fh;
  }
}

function renderStill(card) {
  sizeCanvas();
  renderer.render(ctx, card, {
    width: canvas.width,
    height: canvas.height,
    background: false,
    effects: state.settings.previewEffects,
    faceImage: state.faceImage,
    state: state.settings.previewEffects ? heroState(card) : finalState(card),
  });
}

function startFlip(card, withSound = true) {
  cancelAnimationFrame(state.raf);
  state.stopSounds?.();
  state.stopSounds = null;
  state.playing = true;
  const btn = $('#btnReplay');
  btn.disabled = true;
  btn.textContent = '翻牌中…';
  sizeCanvas();
  const effects = state.settings.previewEffects;
  const duration = flipDuration(card);
  // 音效和画面同一条时间轴：翻牌声在起手，落地和弦在翻完
  if (withSound && audio.enabled) {
    state.stopSounds = audio.playClip({ flipAt: 0, revealAt: duration, tier: tierIndex(card.tier) });
  }
  // 翻牌画布比卡片大，卡面用和预览完全相同的像素尺度居中画在里面
  const scale = Math.min(canvas.width / DESIGN_W, canvas.height / DESIGN_H);
  canvas.classList.add('is-flipping');
  const draw = (t) => {
    const st = flipState(Math.min(t, duration), card, effects);
    renderer.render(fx, card, {
      width: fxCanvas.width,
      height: fxCanvas.height,
      scale,
      background: false,
      effects,
      faceImage: state.faceImage,
      state: st,
    });
    return st;
  };
  const finish = () => {
    state.playing = false;
    state.stopSounds = null;
    canvas.classList.remove('is-flipping');
    fx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
    btn.disabled = false;
    btn.textContent = '▶ 重播翻牌';
    renderStill(card);
  };
  const start = performance.now();
  const tick = (now) => {
    const t = (now - start) / 1000;
    const st = draw(t);
    if (t >= duration || st.complete) {
      finish();
      return;
    }
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
}

/* ------------------------------------------------------------------ 卡库 */

function matchCard(card, q) {
  if (!q) return true;
  const s = [card.name, card.uid, card.tier, `b${card.uid}`, card.group]
    .join(' ')
    .toLowerCase();
  return s.includes(q.toLowerCase());
}

function renderLibrary() {
  const q = $('#libSearch').value.trim();
  const rows = state.cards.filter((row) => matchCard(row.card, q));
  const shown = rows.slice(0, 80);
  $('#libCount').textContent = `${rows.length}`;
  $('#libEmpty').hidden = rows.length > 0;
  if (!rows.length) {
    $('#libEmpty').textContent = state.cards.length
      ? '没有匹配的卡；换个关键词试试。'
      : '卡库是空的。做一张卡，点「存入卡库」。';
  }
  const grid = $('#libGrid');
  grid.innerHTML = '';
  state.thumbToken++;
  const token = state.thumbToken;
  for (const row of shown) {
    const card = row.card;
    const el = document.createElement('div');
    el.className = 'lib-item';
    el.dataset.key = row.key;
    el.title = `${card.name} · ${card.tier} · ${row.key}`;
    const c = document.createElement('canvas');
    c.width = 132;
    c.height = 209;
    const meta = document.createElement('div');
    meta.className = 'lib-meta';
    const style = TIER_STYLE[card.tier] || TIER_STYLE.N;
    meta.innerHTML = `<strong>${esc(card.name)}</strong><span style="color:${style.tier}">${card.tier}</span><em>${esc(
      card.kind === 'real' ? `B${card.uid}` : `#${card.id}`
    )}</em>`;
    const del = document.createElement('button');
    del.className = 'lib-del';
    del.type = 'button';
    del.title = '删除';
    del.textContent = '×';
    del.dataset.del = row.key;
    el.append(c, meta, del);
    grid.append(el);
    queueThumb(card, c, token);
  }
  if (rows.length > shown.length) {
    const more = document.createElement('p');
    more.className = 'empty span-all';
    more.textContent = `只画了前 ${shown.length} 张；用搜索缩小范围。`;
    grid.append(more);
  }
}

let thumbQueue = Promise.resolve();
function queueThumb(card, canvasEl, token) {
  thumbQueue = thumbQueue
    .then(async () => {
      if (token !== state.thumbToken) return;
      const img = await ensureFaceImage(card, 240);
      if (token !== state.thumbToken) return;
      renderer.render(canvasEl.getContext('2d'), card, {
        width: canvasEl.width,
        height: canvasEl.height,
        scale: canvasEl.width / BASE_W,
        background: false,
        effects: false,
        faceImage: img,
        state: finalState(card),
      });
    })
    .catch(() => {});
}

async function reloadCards() {
  const rows = (await db.allCards()).filter((row) => row.card?.kind === 'real');
  state.cards = rows
    .map((row) => {
      try {
        const card = normalizeCard(row.card);
        card.key = row.key;
        card.rank = rankFor(card);
        return { ...row, card };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  renderLibrary();
  updateSaveButton();
}

async function loadCard(key) {
  const row = state.cards.find((r) => r.key === key);
  if (!row) return;
  const card = normalizeCard(row.card);
  card.rank = rankFor(card);
  state.drafts.real = card;
  state.selectedKey = key;
  fillInputs(card);
  refreshAll();
  startFlip(card);
  toast(`已载入：${card.name}`);
}

async function deleteCard(key) {
  const row = state.cards.find((r) => r.key === key);
  const name = row?.card?.name || key;
  if (!confirm(`从卡库删除「${name}」？`)) return;
  await db.deleteCard(key);
  await reloadCards();
  toast('已删除');
}

/* ------------------------------------------------------------------ 桥 / 填充 */

function updateBridgeUI() {
  const installed = state.bridge.installed;
  const pill = $('#bridgeStatus');
  pill.textContent = installed ? `油猴已连接 · ${state.bridge.version}` : '未检测到油猴脚本';
  pill.classList.toggle('ok', installed);
  pill.classList.toggle('warn', !installed);
  $$('.bridge-only').forEach((el) => {
    el.hidden = !installed;
  });
  $('#btnFillBili').disabled = !installed || state.busy;
  $('#btnSyncSave').disabled = !installed || state.busy;
  if (installed) {
    $('#fillHint').textContent = '已连接油猴桥接；点按钮会通过脚本请求 B 站公开接口。';
    $('#fillHint').classList.add('ok');
  } else {
    $('#fillHint').textContent = '未检测到油猴脚本：一键填充按钮已隐藏。安装 userscript/cardgen-bridge.user.js 后刷新本页。';
    $('#fillHint').classList.remove('ok');
  }
}

async function initBridge() {
  state.bridge.onChange(updateBridgeUI);
  updateBridgeUI();
  let ok = await state.bridge.detect(900);
  updateBridgeUI();
  if (!ok) {
    setTimeout(async () => {
      if (state.bridge.installed) return;
      await state.bridge.detect(1500);
      updateBridgeUI();
    }, 1500);
  }
  window.addEventListener('focus', async () => {
    if (!state.bridge.installed) {
      await state.bridge.detect(800);
      updateBridgeUI();
    }
  });
}

async function fillFromBilibili() {
  if (!state.bridge.installed) return;
  const mid = parseMid($('#midInput').value);
  if (!mid) {
    toast('先填一个 B 站 mid，例如 11073');
    return;
  }
  const btn = $('#btnFillBili');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '查询中…';
  try {
    const data = await state.bridge.request('bilibili.card', { mid }, 25000);
    if (data.name) setInputValue('#nameInput', data.name);
    if (data.face) setInputValue('#faceInput', data.face);
    if (data.followers != null) setInputValue('#followersInput', data.followers);
    if (data.guards != null) setInputValue('#guardsInput', data.guards);
    if (data.videos != null) setInputValue('#videosInput', data.videos);
    if (data.room != null) setInputValue('#roomInput', data.room);
    fillInputs(readRealCard());
    refreshAll(true);
    toast(`已填充：${data.name || mid} · ${formatFull(data.followers || 0)} 粉`);
  } catch (e) {
    toast(`B 站填充失败：${e.message || e}`, 'error');
  } finally {
    btn.textContent = old;
    btn.disabled = false;
    updateBridgeUI();
  }
}

function parseSavePayload(raw) {
  const save = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!save || typeof save !== 'object') throw new Error('存档不是对象');
  const collection = Array.isArray(save.collection) ? save.collection : [];
  return { save, collection };
}

async function importCollection(collection, label) {
  const seen = new Set();
  const cards = [];
  for (const raw of collection) {
    try {
      if (raw?.kind !== 'real') continue;
      const card = normalizeCard(raw);
      const key = cardKey(card);
      if (seen.has(key)) continue;
      seen.add(key);
      card.key = key;
      card.rank = rankFor(card);
      cards.push(card);
    } catch {
      /* 单张坏卡不影响整体 */
    }
  }
  if (!cards.length) {
    toast('没有可导入的卡片');
    return;
  }
  await db.putCards(cards);
  await reloadCards();
  toast(`${label || '导入'} ${cards.length} 张真卡`);
}

async function syncFromGame() {
  if (!state.bridge.installed) return;
  const btn = $('#btnSyncSave');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '读取中…';
  try {
    const data = await state.bridge.request('save.get', {}, 12000);
    if (!data || !data.save) {
      toast('还没有镜像的游戏存档：先在 laplace.live/100bv 打开一次游戏（脚本会自动镜像）。');
      return;
    }
    const { collection } = parseSavePayload(data.save);
    const when = data.savedAt ? new Date(data.savedAt).toLocaleString() : '未知时间';
    await importCollection(collection, '游戏存档');
    toast(`已从游戏同步（镜像于 ${when}）`);
  } catch (e) {
    toast(`同步失败：${e.message || e}`, 'error');
  } finally {
    btn.textContent = old;
    btn.disabled = false;
    updateBridgeUI();
  }
}

/* ------------------------------------------------------------------ 导出 */

function selectedPngScale() {
  return Number($('#pngScale').value) || 2;
}

function saveSettingsSoon() {
  state.settings.pngScale = selectedPngScale();
  state.settings.previewEffects = $('#chkEffects').checked;
  state.settings.videoSize = $('#videoSize').value;
  state.settings.videoFps = Number($('#videoFps').value) || 30;
  state.settings.videoDuration = $('#videoDuration').value;
  state.settings.sound = audio.enabled;
  state.settings.rankMode = $('#rankMode').value === 'formula' ? 'formula' : 'roster';
  db.setKV('settings', state.settings).catch(() => {});
  updateStageMeta(collectDraft());
}

async function exportPng() {
  if (state.busy) return;
  const card = collectDraft();
  setBusy(true);
  try {
    const faceImage = await ensureFaceImage(card);
    const scale = selectedPngScale();
    await downloadImage(renderer, card, { scale, faceImage });
    toast(`PNG 已导出（${BASE_W * scale}×${BASE_H * scale}）`);
  } catch (e) {
    toast(`导出 PNG 失败：${e.message || e}`, 'error');
  } finally {
    setBusy(false);
  }
}

/* ------------------------------------------------------------------ 视频导出 */

function syncVideoButton() {
  const btn = $('#btnVideo');
  if (!btn) return;
  const support = videoSupport();
  if (!support.ok) {
    btn.disabled = true;
    btn.title = support.reason;
    btn.textContent = '导出视频（不可用）';
    return;
  }
  btn.title = document.hidden ? '页面在后台：切回本标签页才能导出视频' : '录制翻牌视频（必须保持页面在前台）';
  btn.textContent = `导出视频（${support.ext.toUpperCase()}）`;
  btn.disabled = state.busy || document.hidden;
}

function confirmRecording() {
  const dlg = $('#recDialog');
  if (!dlg || typeof dlg.showModal !== 'function') return Promise.resolve(true);
  return new Promise((resolve) => {
    const onClose = () => {
      dlg.removeEventListener('close', onClose);
      resolve(dlg.returnValue === 'start');
    };
    dlg.returnValue = 'cancel';
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}

async function exportVideo() {
  if (state.busy) return;
  const support = videoSupport();
  if (!support.ok) {
    toast(`当前浏览器不能导出视频：${support.reason}`, 'error');
    return;
  }
  if (!canRecordForeground()) {
    toast('页面在后台：先切回这个标签页再导出视频', 'error');
    return;
  }
  if (!(await confirmRecording())) return;
  // 等对话框关掉再开始，避免首帧就是弹窗遮罩
  await new Promise((r) => setTimeout(r, 120));
  if (!canRecordForeground()) {
    toast('页面在后台：先切回这个标签页再导出视频', 'error');
    return;
  }

  const card = collectDraft();
  const [width, height] = VIDEO_SIZES[$('#videoSize').value] || VIDEO_SIZES['1080x1920'];
  const fps = Number($('#videoFps').value) || 30;
  const pick = $('#videoDuration').value;
  const base = videoClip(card);
  const total = pick === 'auto' ? base.total : Number(pick) || base.total;
  const hold = Math.max(0.4, total - base.lead - base.flip);
  const clip = { ...base, hold, revealAt: base.lead + base.flip, total: base.lead + base.flip + hold };

  setBusy(true);
  showRecMask(true);
  showProgress('准备录制…');
  toast('开始录制：请留在本页面，不要切走');
  try {
    const faceImage = await ensureFaceImage(card);
    const result = await downloadVideo(
      renderer,
      card,
      { width, height, fps, clip, padding: 70, faceImage, audio },
      (p) => updateProgress(p, '录制中')
    );
    updateProgress(1);
    const mb = (result.blob.size / 1024 / 1024).toFixed(2);
    console.info('[cardgen] video', result.ext, result.blob.size, result.mime, result.frames, '/', result.expected);
    if (result.thin) {
      toast(`视频已导出（${mb} MB），但帧数偏少：录制时页面可能掉到后台，画面会有卡顿`, 'error');
    } else {
      toast(
        `视频已导出：${result.ext.toUpperCase()} ${width}×${height} / ${result.duration.toFixed(1)}s / ${mb} MB${
          result.withAudio ? ' / 带音效' : ''
        }`
      );
    }
  } catch (e) {
    toast(`导出视频失败：${e.message || e}`, 'error');
  } finally {
    showRecMask(false);
    hideProgress();
    setBusy(false);
  }
}

/* ------------------------------------------------------------------ 设置/初始化 */

async function loadSettings() {
  const saved = await db.getKV('settings', {});
  state.settings = {
    pngScale: 2,
    previewEffects: false,
    videoSize: '1080x1920',
    videoFps: 30,
    videoDuration: 'auto',
    sound: true,
    rankMode: 'roster',
    ...(saved || {}),
  };
  state.settings.rankMode = state.settings.rankMode === 'formula' ? 'formula' : 'roster';
  if ($('#rankMode')) $('#rankMode').value = state.settings.rankMode;
  $('#pngScale').value = String(state.settings.pngScale || 2);
  $('#chkEffects').checked = !!state.settings.previewEffects;
  $('#videoSize').value = VIDEO_SIZES[state.settings.videoSize] ? state.settings.videoSize : '1080x1920';
  $('#videoFps').value = String(Number(state.settings.videoFps) === 60 ? 60 : 30);
  $('#videoDuration').value = ['auto', '4', '5'].includes(String(state.settings.videoDuration))
    ? String(state.settings.videoDuration)
    : 'auto';
  audio.enabled = state.settings.sound !== false;
  updateSoundButton();
}

async function loadFonts() {
  if (!document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load('400 20px "Barlow Condensed"'),
      document.fonts.load('500 20px "Barlow Condensed"'),
      document.fonts.load('600 20px "Barlow Condensed"'),
      document.fonts.load('700 20px "Barlow Condensed"'),
    ]);
  } catch {
    /* fallback 字体也能画 */
  }
}

/**
 * 玩家名单快照：只在名单口径下加载，免名单模式完全不下载这 1MB。
 * 文件缺失 / 请求失败不会报错，自动退回公式排名。
 */
async function loadRoster() {
  if (state.settings.rankMode === 'formula') {
    state.rosterLoaded = false;
    return false;
  }
  if (state.rosterLoaded) return true;
  try {
    // 用 default：浏览器照常 HTTP 缓存，但不会把以前的 404 一直当成结果
    const r = await fetch('./data/roster.json', { cache: 'default' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const json = await r.json();
    const rows = json.rows || [];
    if (!rows.length) throw new Error('名单为空');
    setRoster(rows);
    state.rosterLoaded = true;
    return true;
  } catch {
    state.rosterLoaded = false;
    return false;
  }
}

async function ensureRoster() {
  if (state.rosterLoaded) return true;
  return loadRoster();
}

/* ------------------------------------------------------------------ 事件绑定 */

function bindUI() {
  const inputs = [
    '#midInput',
    '#nameInput',
    '#faceInput',
    '#followersInput',
    '#guardsInput',
    '#videosInput',
    '#groupInput',
    '#roomInput',
  ];
  let timer = 0;
  for (const sel of inputs) {
    const el = $(sel);
    if (!el) continue;
    el.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => refreshAll(false), 140);
    });
    el.addEventListener('change', () => refreshAll(false));

  }

  $('#btnReplay').addEventListener('click', () => {
    const card = collectDraft();
    refreshFace(card, () => startFlip(card));
  });
  $('#btnPng').addEventListener('click', exportPng);
  $('#btnVideo').addEventListener('click', exportVideo);
  $('#btnSound').addEventListener('click', () => {
    audio.enabled = !audio.enabled;
    if (!audio.enabled) audio.silence('all');
    else audio.play('select');
    updateSoundButton();
    saveSettingsSoon();
    toast(audio.enabled ? '音效已开启' : '音效已关闭（导出的视频也不会带音轨）');
  });
  $('#rankMode').addEventListener('change', async () => {
    saveSettingsSoon();
    const hint = $('#rankHint');
    if (state.settings.rankMode === 'roster') {
      if (hint) hint.textContent = '正在加载玩家名单…';
      const ok = await ensureRoster();
      if (!ok) toast('名单没加载成功，排名暂时按公式算', 'error');
    }
    await reloadCards();
    refreshAll(false);
    toast(
      rankModeActive() === 'formula'
        ? '排名口径：免名单（只用公式）'
        : '排名口径：名单优先（已加载玩家名单快照）'
    );
  });
  for (const sel of ['#videoSize', '#videoFps', '#videoDuration']) {
    $(sel).addEventListener('change', () => {
      saveSettingsSoon();
      syncVideoButton();
    });
  }
  document.addEventListener('visibilitychange', syncVideoButton);
  $('#btnSave').addEventListener('click', async () => {
    const card = collectDraft();
    card.key = cardKey(card);
    await db.putCard(card);
    state.drafts.real = card;
    await reloadCards();
    toast(`已存入卡库：${card.name}`);
  });
  $('#btnCopyCode').addEventListener('click', async () => {
    const card = collectDraft();
    try {
      const code = giftCode(card);
      const ok = await copyText(code);
      toast(ok ? `礼物码已复制：${code}` : `礼物码：${code}`, ok ? '' : 'error');
    } catch (e) {
      toast(`生成礼物码失败：${e.message || e}`, 'error');
    }
  });
  $('#btnCopyJson').addEventListener('click', async () => {
    const card = collectDraft();
    const text = JSON.stringify({ ...card, key: cardKey(card) }, null, 2);
    const ok = await copyText(text);
    toast(ok ? '卡片 JSON 已复制' : '复制失败', ok ? '' : 'error');
  });
  $('#btnDemo').addEventListener('click', () => {
    state.drafts.real = makeDefaultRealCard();
    fillInputs(state.drafts.real);
    refreshAll(true);
    toast('已载入示例：hanser');
  });

  $('#btnFillBili').addEventListener('click', fillFromBilibili);
  $('#btnSyncSave').addEventListener('click', syncFromGame);

  $('#libGrid').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      deleteCard(del.dataset.del);
      return;
    }
    const item = e.target.closest('.lib-item');
    if (item) loadCard(item.dataset.key);
  });
  let searchTimer = 0;
  $('#libSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderLibrary, 120);
  });
  $('#btnClearLib').addEventListener('click', async () => {
    if (!state.cards.length) return;
    if (!confirm(`清空卡库里的 ${state.cards.length} 张卡？此操作不可撤销。`)) return;
    await db.clearCards();
    await reloadCards();
    toast('卡库已清空');
  });

  $('#fileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const obj = JSON.parse(text);
      const list = Array.isArray(obj) ? obj : obj.cards || obj.collection || obj.rows || [];
      await importCollection(list, 'JSON 导入');
    } catch (err) {
      toast(`导入失败：${err.message || err}`, 'error');
    } finally {
      e.target.value = '';
    }
  });
  $('#btnImportJson').addEventListener('click', () => $('#fileInput').click());

  $('#pngScale').addEventListener('change', saveSettingsSoon);

  $('#chkEffects').addEventListener('change', () => {
    saveSettingsSoon();
    const card = collectDraft();
    renderStill(card);
    if ($('#chkEffects').checked) {
      toast('预览光效已开启（会比平时卡一点）；导出时始终是完整光效');
    }
  });

  $('#bridgeStatus').addEventListener('click', async () => {
    $('#bridgeStatus').textContent = '检测中…';
    const ok = await state.bridge.detect(1500);
    updateBridgeUI();
    toast(ok ? '油猴桥接已连接' : '仍未检测到：确认脚本已启用并刷新页面');
  });

  $('#btnHelp').addEventListener('click', () => {
    const dlg = $('#helpDialog');
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else alert('请查看 README.md 的部署与安装说明');
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      sizeCanvas();
      renderStill(collectDraft());
    }, 120);
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      $('#btnSave').click();
    }
  });
}

/* ------------------------------------------------------------------ 本地 mock（?mockBridge=1 时用于演示/测试） */

function installMockBridge() {
  if (!new URLSearchParams(location.search).has('mockBridge')) return;
  const VERSION = 'mock-1.0.0';
  document.documentElement.setAttribute('data-cardgen-bridge', VERSION);
  const sampleSave = {
    collection: [
      {
        kind: 'real',
        uid: 11073,
        name: 'hanser',
        face: '/bfs/face/0d179321aca5adc3a18f5e257c2f8ada1956063b.jpg',
        followers: 5177648,
        guards: 121,
        videos: 350,
        group: '',
        room: 48743,
      },
      {
        kind: 'real',
        uid: 282994,
        name: '泠鸢yousa',
        face: '/bfs/face/member/noface.jpg',
        followers: 3415674,
        guards: 60,
        videos: 420,
        group: '',
        room: 108604,
      },
    ],
  };
  window.addEventListener('cardgen:req', (e) => {
    let msg;
    try {
      msg = JSON.parse(e.detail);
    } catch {
      return;
    }
    const reply = (ok, data, error) =>
      window.dispatchEvent(
        new CustomEvent('cardgen:res', {
          detail: JSON.stringify({ id: msg.id, ok, data, error }),
        })
      );
    if (msg.action === 'ping') {
      reply(true, { version: VERSION, capabilities: ['bilibili', 'save', 'image'] });
    } else if (msg.action === 'bilibili.card') {
      setTimeout(
        () =>
          reply(true, {
            uid: msg.payload.mid,
            name: '示例主播',
            face: '/bfs/face/0d179321aca5adc3a18f5e257c2f8ada1956063b.jpg',
            followers: 123456,
            guards: 42,
            videos: 88,
            room: 12345,
          }),
        300
      );
    } else if (msg.action === 'save.get') {
      setTimeout(() => reply(true, { save: JSON.stringify(sampleSave), savedAt: Date.now() }), 200);
    } else {
      reply(false, null, 'mock 不支持该操作');
    }
  });
  setTimeout(() => window.dispatchEvent(new CustomEvent('cardgen:ready')), 50);
}

/* ------------------------------------------------------------------ 启动 */

async function init() {
  syncVideoButton();
  installMockBridge();

  await loadSettings();
  await loadFonts();
  sizeCanvas();
  await db.openDB();
  bindUI();
  fillInputs(state.drafts.real);
  await loadRoster();
  await reloadCards();
  refreshAll();
  renderStill(state.drafts.real);
  updateBridgeUI();
  setTimeout(() => startFlip(state.drafts.real, false), 260);
  initBridge();

  document.fonts?.ready?.then(() => {
    const card = collectDraft();
    refreshFace(card, () => renderStill(card));
  });
}

init().catch((e) => {
  console.error(e);
  toast(`初始化失败：${e.message || e}`, 'error');
});
