/*
 * 导出：PNG 定妆照 / 视频（实时录制翻牌）
 *
 * 视频走 MediaRecorder + canvas.captureStream：它录的是浏览器真实绘制出来的帧，
 * 所以录制期间页面必须在前台（标签页可见、窗口不最小化），否则 requestAnimationFrame
 * 停摆、录出来是静止画面或直接截断。这里在开始前和录制中都做了拦截。
 */

import { BASE_W, BASE_H, finalState, videoClip, videoState } from './renderer.js';
import { tierIndex } from './flip.js';

/** 定妆照动效：一点斜向流光 + 档位辉光，让 PNG 看起来是“亮过”的。 */
export function heroState(card) {
  const s = finalState(card);
  s.time = 1.35;
  s.sheen = 0.38;
  s.glare = 1;
  s.glow = 0.58;
  return s;
}

export async function renderImageBlob(renderer, card, opts = {}) {
  const scale = opts.scale || 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(BASE_W * scale);
  canvas.height = Math.round(BASE_H * scale);
  const ctx = canvas.getContext('2d', { alpha: true });
  renderer.render(ctx, card, {
    width: canvas.width,
    height: canvas.height,
    background: false,
    effects: true,
    faceImage: opts.faceImage,
    state: heroState(card),
  });
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG 编码失败');
  return blob;
}

export async function downloadImage(renderer, card, opts = {}) {
  const blob = await renderImageBlob(renderer, card, opts);
  downloadBlob(blob, fileName(card, 'png'));
  return blob;
}

/* ------------------------------------------------------------------ 视频 */

function pickMime(withAudio = false) {
  const videoOnly = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const withSound = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  if (typeof MediaRecorder === 'undefined') return null;
  for (const m of withAudio ? withSound : videoOnly) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* ignore */
    }
  }
  return '';
}

/** 当前浏览器能不能录，以及能录成什么容器。 */
export function videoSupport() {
  if (typeof MediaRecorder === 'undefined') return { ok: false, reason: '浏览器不支持 MediaRecorder' };
  if (typeof HTMLCanvasElement === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
    return { ok: false, reason: '浏览器不支持 canvas.captureStream' };
  }
  const mime = pickMime(true);
  if (!mime) return { ok: false, reason: '找不到可用的视频编码' };
  return { ok: true, mime, ext: mime.includes('mp4') ? 'mp4' : 'webm' };
}

/** 页面是否在前台——录制的前置条件。 */
export function canRecordForeground() {
  return typeof document !== 'undefined' && !document.hidden;
}

/**
 * 实时录一段翻牌视频。
 *
 * 必须在前台：标签页隐藏时 rAF 会被暂停，canvas.captureStream 拿不到新帧。
 * 这里在开始前直接拒绝，录制中途掉到后台则中止并报错，不产出坏文件。
 */
export async function recordVideo(renderer, card, opts = {}, onProgress) {
  if (!canRecordForeground()) {
    throw new Error('页面在后台：先切回这个标签页，再导出视频');
  }
  const support = videoSupport();
  if (!support.ok) throw new Error(support.reason);

  const width = opts.width || 1080;
  const height = opts.height || 1920;
  const fps = opts.fps || 30;
  const padding = opts.padding == null ? 70 : opts.padding;
  const clip = opts.clip || videoClip(card, opts);
  const duration = clip.total;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  const stream = canvas.captureStream(fps);
  let audioNode = null;
  if (opts.audio && opts.audio.enabled) {
    audioNode = opts.audio.ensure();
    if (audioNode && opts.audio.stream) {
      for (const track of opts.audio.stream.stream.getAudioTracks()) {
        if (!stream.getAudioTracks().some((t) => t.id === track.id)) stream.addTrack(track);
      }
    }
  }
  const withAudio = stream.getAudioTracks().length > 0;

  const chunks = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: withAudio ? pickMime(true) || support.mime : pickMime(false) || support.mime,
    videoBitsPerSecond: opts.bitrate || 8_000_000,
    audioBitsPerSecond: 128_000,
  });
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size) chunks.push(e.data);
  };
  const stopped = new Promise((resolve, reject) => {
    recorder.onstop = resolve;
    recorder.onerror = (e) => reject(e.error || new Error('录制失败'));
  });

  const cleanup = () => {
    document.removeEventListener('visibilitychange', onVisibility);
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    }
  };

  let leftForeground = false;
  const onVisibility = () => {
    if (document.hidden) leftForeground = true;
  };
  document.addEventListener('visibilitychange', onVisibility);

  let stopSounds = () => {};
  try {
    // 先画一帧卡背，避免 MediaRecorder 开头黑屏
    renderer.render(ctx, card, {
      width,
      height,
      padding,
      background: true,
      effects: true,
      faceImage: opts.faceImage,
      state: videoState(0, card, { clip, effects: true }),
    });
    await new Promise((r) => setTimeout(r, 140));
    if (document.hidden) throw new Error('页面在后台：先切回这个标签页，再导出视频');
    recorder.start(120);

    // 音效和画面同一条时间轴
    if (withAudio) {
      stopSounds = opts.audio.playClip({
        flipAt: clip.flipAt,
        revealAt: clip.revealAt,
        tier: tierIndex(card.tier),
      });
    }

    let frames = 0;
    const start = performance.now();
    await new Promise((resolve) => {
      const tick = (now) => {
        if (leftForeground) {
          resolve();
          return;
        }
        const t = Math.min(duration, (now - start) / 1000);
        renderer.render(ctx, card, {
          width,
          height,
          padding,
          background: true,
          effects: true,
          faceImage: opts.faceImage,
          state: videoState(t, card, { clip, effects: true }),
        });
        frames += 1;
        onProgress?.(Math.min(1, t / duration));
        if (t >= duration) {
          resolve();
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    // MediaRecorder 需要一点时间把最后几帧收进去
    await new Promise((r) => setTimeout(r, 200));
    stopSounds();
    recorder.stop();
    await stopped;

    if (leftForeground) throw new Error('录制中断：页面切到了后台，请保持前台后重试');

    const usedMime = recorder.mimeType || support.mime;
    const blob = new Blob(chunks, { type: usedMime.split(';')[0] });
    if (!blob.size) throw new Error('录制结果为空，请保持页面在前台后重试');
    const ext = usedMime.includes('mp4') ? 'mp4' : 'webm';
    const expected = Math.round(duration * fps);
    return {
      blob,
      ext,
      mime: usedMime,
      width,
      height,
      duration,
      withAudio,
      clip,
      frames,
      expected,
      // 帧数明显不足说明录制期间掉到了后台或严重掉帧
      thin: frames < expected * 0.6,
    };
  } finally {
    stopSounds();
    cleanup();
  }
}

export async function downloadVideo(renderer, card, opts = {}, onProgress) {
  const result = await recordVideo(renderer, card, opts, onProgress);
  downloadBlob(result.blob, fileName(card, result.ext));
  return result;
}

/** 录制时用的视频尺寸表。 */
export const VIDEO_SIZES = {
  '720x1280': [720, 1280],
  '1080x1920': [1080, 1920],
  '1440x2560': [1440, 2560],
};

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function fileName(card, ext) {
  const safe = String(card.name || 'card')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'card';
  const tier = card.tier || 'N';
  const key = card.kind === 'real' ? `B${card.uid}` : `${card.id}-${card.month}`;
  return `100bv_${tier}_${safe}_${key}.${ext}`;
}
