/*
 * 音效引擎（WebAudio 实时合成，无音频素材）
 *
 * 信号链照搬游戏：
 *   声部 → 压缩器(threshold -13 / ratio 6) → 主音量 0.78 → 扬声器
 *   混响支路：高通 340Hz → 22ms 延迟 → 噪声卷积(2.4s) → 湿声 0.5
 *
 * 只保留翻牌用得上的三套音色：flip（翻牌）、reveal（落地和弦）、select（界面点击）。
 * 需要用户手势之后才能出声（浏览器自动播放策略）。
 */

/** 466.16Hz(Bb4) 起的十二平均律偏移。 */
const note = (semis) => 466.16 * 2 ** (semis / 12);

const SCALE = [[0], [2, 7], [7, 4, 9, 12], [-5, 2, 9, 7, 14], [-12, -5, 2, 9, 14, 16, 19]];
const SCALE_GAP = [0, 0.085, 0.085, 0.095, 0.105];

const clampTier = (v) => Math.min(4, Math.max(0, Math.floor(Number(v) || 0)));

export class GameAudio {
  constructor() {
    this.enabled = true;
    this.ctx = null;
    this.inst = null;
    /** 挂到这里的音轨可以塞进 MediaRecorder。 */
    this.stream = null;
    this._tick = 0;
  }

  get supported() {
    return typeof window !== 'undefined' && typeof window.AudioContext !== 'undefined';
  }

  /** 只建一次音频图；返回 {context, instrument} 或 null。 */
  ensure() {
    if (!this.supported) return null;
    if (this.ctx && this.ctx.state !== 'closed' && this.inst) return { context: this.ctx, instrument: this.inst };
    try {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      this.stream = ctx.createMediaStreamDestination();
      this.ctx = ctx;
      this.inst = buildInstrument(ctx, this.stream);
      return { context: ctx, instrument: this.inst };
    } catch {
      return null;
    }
  }

  /** 播一个音效。首个音效会顺手 resume AudioContext。 */
  play(name, n = 0) {
    if (!this.enabled) return;
    const node = this.ensure();
    if (!node) return;
    const { context, instrument } = node;
    if (context.state === 'running') {
      instrument.play(name, n);
      return;
    }
    const started = performance.now();
    const tick = this._tick;
    context
      .resume()
      .then(() => {
        if (!this.enabled || tick !== this._tick) return;
        if (performance.now() - started < 250 && this.ctx === context) instrument.play(name, n);
      })
      .catch(() => {});
  }

  /** 停掉正在响的音效：all / stage。 */
  silence(scope = 'all', tau = 0.003) {
    this._tick += 1;
    if (!this.inst) return;
    try {
      this.inst.silence(scope, tau);
    } catch {
      /* ignore */
    }
  }

  /**
   * 按时间轴排一段翻牌音效，返回取消函数。
   * at 单位为秒：flip 在翻牌开始，reveal 在翻牌落地。
   */
  playClip({ flipAt = 0, revealAt = 0, tier = 0 } = {}) {
    if (!this.enabled) return () => {};
    const idx = clampTier(tier);
    const timers = [];
    const later = (sec, name) =>
      timers.push(setTimeout(() => this.play(name, idx), Math.max(0, sec * 1000)));
    this.silence('stage', 0.012);
    later(flipAt, 'flip');
    later(revealAt, 'reveal');
    return () => timers.forEach(clearTimeout);
  }

  dispose() {
    this.silence('all');
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(() => {});
    this.ctx = null;
    this.inst = null;
    this.stream = null;
  }
}

/* ------------------------------------------------------------------ 信号链 */

function buildInstrument(ctx, streamDest) {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -13;
  comp.knee.value = 8;
  comp.ratio.value = 6;
  comp.attack.value = 0.003;
  comp.release.value = 0.11;

  const master = ctx.createGain();
  master.gain.value = 0.78;
  comp.connect(master);
  master.connect(ctx.destination);
  if (streamDest) master.connect(streamDest);

  // 混响支路：高通 → 22ms 延迟 → 噪声卷积 → 湿声
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 340;

  const delay = ctx.createDelay(0.1);
  delay.delayTime.value = 0.022;

  const reverb = ctx.createConvolver();
  reverb.buffer = makeImpulse(ctx);

  const wet = ctx.createGain();
  wet.gain.value = 0.5;
  hp.connect(delay);
  delay.connect(reverb);
  reverb.connect(wet);
  wet.connect(comp);

  // 白噪声源（噪声类音效共用）
  const noise = ctx.createBuffer(1, Math.ceil(0.8 * ctx.sampleRate), ctx.sampleRate);
  const noiseData = noise.getChannelData(0);
  for (let i = 0; i < noiseData.length; i++) noiseData[i] = 2 * Math.random() - 1;

  // 复古玻璃质感周期波
  const glass = ctx.createPeriodicWave(new Float32Array(6), Float32Array.of(0, 1, 0.3, 0.085, 0.14, 0.04));

  const active = new Map();
  let cursor = 0;
  let group = 'ui';

  function track(node, gainNode, extra) {
    if (active.size >= 64) {
      const oldest = active.keys().next().value;
      if (oldest) {
        active.delete(oldest);
        try {
          oldest.stop();
        } catch {
          /* ignore */
        }
      }
    }
    active.set(node, { group, gain: gainNode });
    node.onended = () => {
      active.delete(node);
      for (const n of [node, ...extra]) {
        try {
          n.disconnect();
        } catch {
          /* ignore */
        }
      }
    };
  }

  function route(node, pan, send) {
    const chain = [];
    if (pan) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      node.connect(panner);
      panner.connect(comp);
      chain.push(panner);
    } else {
      node.connect(comp);
    }
    if (send > 0) {
      const sendGain = ctx.createGain();
      sendGain.gain.value = send;
      node.connect(sendGain);
      sendGain.connect(hp);
      chain.push(sendGain);
    }
    return chain;
  }

  /** 包络：0 → attack 到 gain → 0.84*dur 衰减到 3.5% → dur 归零。 */
  function shape(src, node, at, dur, gain, attack, pan, offset, send) {
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(gain, at + attack);
    env.gain.exponentialRampToValueAtTime(Math.max(1e-5, 0.035 * gain), at + 0.84 * dur);
    env.gain.linearRampToValueAtTime(0, at + dur);
    node.connect(env);
    track(src, env, [...(node === src ? [] : [node]), ...route(env, pan, send)]);
    if (src instanceof AudioBufferSourceNode) src.start(at, offset || 0);
    else src.start(at);
    src.stop(at + dur);
  }

  function tone(freq, at, dur, gain, wave = 'glass', to = freq, glide = 0.006, pan = 0, send = 0) {
    const osc = ctx.createOscillator();
    if (wave === 'glass') osc.setPeriodicWave(glass);
    else osc.type = wave;
    const start = ctx.currentTime + at;
    osc.frequency.setValueAtTime(freq, start);
    if (to !== freq) osc.frequency.exponentialRampToValueAtTime(to, start + 0.75 * dur);
    shape(osc, osc, start, dur, gain, glide, pan, 0, send);
  }

  function noiseSweep(at, dur, from, to, gain, attack = 0.004, pan = 0, send = 0) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 0.9;
    const start = ctx.currentTime + at;
    band.frequency.setValueAtTime(from, start);
    band.frequency.exponentialRampToValueAtTime(to, start + dur);
    src.connect(band);
    shape(src, band, start, dur, gain, attack, pan, ((cursor % 17) / 17) * 0.35, send);
  }

  function thump(at, gain, from = 130, to = 42, dur = 0.42) {
    tone(from, at, dur, gain, 'sine', to, 0.004);
  }

  function arpeggio(at, notes, gap, gain, pan = 0.65) {
    notes.forEach((n, i) => {
      tone(note(n), at + i * gap, 0.42, gain, 'glass', note(n), 0.004, ((7 * i) % 5) / 5 - 0.4, pan);
    });
  }

  const recipes = {
    /** 翻牌：一段上扫 + 落地轻响，高段位再叠一层余韵。 */
    flip(n) {
      const e = clampTier(n);
      noiseSweep(0, 0.105, 600, 4100, 0.43, 0.04, -0.16);
      noiseSweep(0.081, 0.067, 3100, 650, 0.36, 0.002, 0.16);
      tone(284, 0.082, 0.058, 0.14, 'triangle', 128);
      if (e >= 3) noiseSweep(0, 0.3, 900, 5200, 0.22, 0.05, 0, 0.3);
    },

    /** 翻牌落地：按档位走音阶 + 低频撞击，档位越高越厚。 */
    reveal(n) {
      const e = clampTier(n);
      const scale = SCALE[e];
      const tail = 0.23 + 0.11 * e;
      tone(180 + 14 * e, 0, 0.1 + 0.045 * e, 0.2 + 0.024 * e, 'sine', 100 - 10 * e);
      scale.forEach((semi, i) => {
        const at = i * SCALE_GAP[e];
        const last = i === scale.length - 1;
        tone(note(semi), at, last ? tail : 0.23, last ? 0.19 : 0.135, 'glass', note(semi), 0.005, i % 2 ? 0.15 : -0.12, 0.22 + 0.06 * e);
      });
      if (e === 0) noiseSweep(0, 0.06, 1800, 900, 0.18, 0.002);
      if (e >= 2) {
        const at = (scale.length - 1) * SCALE_GAP[e];
        for (const semi of [-12, -5, 4]) tone(note(semi), at, tail, 0.076, 'triangle', note(semi), 0.04, 0, 0.3);
        noiseSweep(0, at + 0.07, 820, 4300, 0.19, Math.max(0.03, 0.65 * at));
        thump(0, 0.22 + 0.05 * e, 125, 38, 0.36 + 0.09 * e);
        if (e >= 3) {
          tone(note(19), at + 0.07, 0.68 * tail, 0.045, 'sine', note(19), 0.012, -0.45, 0.5);
          tone(note(16), at + 0.16, 0.72 * tail, 0.041, 'sine', note(16), 0.012, 0.45, 0.5);
          noiseSweep(0, 0.9 + (e - 3) * 0.6, 9000, 2400, 0.15, 0.002, 0, 0.45);
          arpeggio(at + 0.1, [12, 16, 19, 24, 28, 31, 36].slice(0, e + 3), 0.055, 0.05);
        }
        if (e === 4) {
          [-17, -10, -5, -1, 2].forEach((semi, i) => {
            tone(0.997 * note(semi), 0.05, 2.3, 0.04, 'triangle', note(semi), 0.18, (i - 2) * 0.2, 0.55);
            tone(1.004 * note(semi), 0.05, 2.3, 0.03, 'triangle', note(semi), 0.22, (2 - i) * 0.2, 0.55);
          });
        }
      }
    },

    /** 界面点击。 */
    select() {
      tone(620, 0, 0.046, 0.12, 'triangle', 440);
    },
  };

  function silence(scope = 'all', tau = 0.003) {
    const now = ctx.currentTime;
    for (const [node, info] of active) {
      const keep = scope !== 'stage' || info.group !== 'stage';
      if (!keep) continue;
      if (scope === 'all') {
        try {
          node.stop();
        } catch {
          /* ignore */
        }
      } else {
        try {
          info.gain.gain.cancelScheduledValues(now);
          info.gain.gain.setTargetAtTime(0, now, tau);
          node.stop(now + 4 * tau);
        } catch {
          /* ignore */
        }
      }
      active.delete(node);
    }
  }

  return {
    play(name, n = 0) {
      const recipe = recipes[name];
      if (!recipe) return;
      group = name === 'flip' || name === 'reveal' ? 'stage' : 'ui';
      cursor = (cursor + 1) % 17;
      try {
        recipe(n);
      } finally {
        group = 'ui';
      }
    },
    silence,
  };
}

function makeImpulse(ctx) {
  const length = Math.floor(2.4 * ctx.sampleRate);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) data[i] = (2 * Math.random() - 1) * (1 - i / length) ** 3.4;
  }
  return buffer;
}
