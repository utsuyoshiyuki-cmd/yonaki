/* Yonaki — 集中バイノーラルビート & 夜泣き寝かしつけサウンド
 * すべての音を Web Audio API でリアルタイム生成（音声ファイル不要）。
 */

'use strict';

/* ============================================================
 * オーディオエンジン
 * ============================================================ */
class AudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    /** @type {Array<{stop:Function}>} 現在鳴っているボイス群 */
    this.voices = [];
    this._noiseCache = {};
    this.fadeSec = 0.6;
  }

  /** ユーザー操作後に呼ぶ（自動再生ポリシー対策） */
  _ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.0;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  setVolume(v) {
    if (!this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(v, t, 0.05);
  }

  /** 再生中を全て止める（フェードアウト付き） */
  stopAll() {
    const voices = this.voices;
    this.voices = [];
    for (const v of voices) {
      try { v.stop(); } catch (e) { /* noop */ }
    }
  }

  isPlaying() {
    return this.voices.length > 0;
  }

  /* --- ノイズバッファ生成 ---------------------------------- */
  _noiseBuffer(type) {
    if (this._noiseCache[type]) return this._noiseCache[type];
    const ctx = this.ctx;
    const len = ctx.sampleRate * 4; // 4秒ループ
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    if (type === 'white') {
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    } else if (type === 'pink') {
      // Paul Kellet の近似ピンクノイズ
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
    } else { // brown
      let last = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.02 * w) / 1.02;
        data[i] = last * 3.5;
      }
    }
    this._noiseCache[type] = buffer;
    return buffer;
  }

  _noiseSource(type) {
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer(type);
    src.loop = true;
    return src;
  }

  /** フェーズ切替の合図チャイム（再生中の音とは独立して鳴らす） */
  chime(kind = 'work', volume = 0.5) {
    this._ensureCtx();
    const ctx = this.ctx;
    const now = ctx.currentTime;
    // work開始=上昇、休憩開始=下降の3音アルペジオ
    const notesUp = [523.25, 659.25, 783.99];   // C5 E5 G5
    const notesDown = [783.99, 659.25, 523.25]; // G5 E5 C5
    const notes = kind === 'break' ? notesDown : notesUp;
    const g = ctx.createGain();
    g.gain.value = Math.max(0.0001, volume) * 0.6;
    g.connect(ctx.destination);
    notes.forEach((f, i) => {
      const t = now + i * 0.16;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.exponentialRampToValueAtTime(1, t + 0.02);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      osc.connect(ng).connect(g);
      osc.start(t);
      osc.stop(t + 0.55);
    });
  }

  /* --- 集中: バイノーラルビート ---------------------------- */
  /**
   * @param {number} carrier ベース周波数(Hz)
   * @param {number} beat 左右差=うなり周波数(Hz)
   */
  playBinaural(carrier, beat) {
    this._ensureCtx();
    this.stopAll();
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const merger = ctx.createChannelMerger(2);
    const oscL = ctx.createOscillator();
    const oscR = ctx.createOscillator();
    oscL.type = 'sine';
    oscR.type = 'sine';
    oscL.frequency.value = carrier - beat / 2;
    oscR.frequency.value = carrier + beat / 2;

    const gL = ctx.createGain();
    const gR = ctx.createGain();
    gL.gain.value = 0.5;
    gR.gain.value = 0.5;

    oscL.connect(gL).connect(merger, 0, 0);
    oscR.connect(gR).connect(merger, 0, 1);

    // 耳当たりを柔らかく
    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(0, now);
    voiceGain.gain.linearRampToValueAtTime(0.9, now + this.fadeSec);
    merger.connect(voiceGain).connect(this.master);

    oscL.start(now);
    oscR.start(now);

    const voice = {
      oscL, oscR, voiceGain,
      stop: () => {
        const t = ctx.currentTime;
        voiceGain.gain.cancelScheduledValues(t);
        voiceGain.gain.setValueAtTime(voiceGain.gain.value, t);
        voiceGain.gain.linearRampToValueAtTime(0, t + this.fadeSec);
        oscL.stop(t + this.fadeSec + 0.05);
        oscR.stop(t + this.fadeSec + 0.05);
      }
    };
    this.voices.push(voice);
    return voice;
  }

  /* --- 寝かしつけ: 各種サウンド ---------------------------- */
  playSound(id) {
    this._ensureCtx();
    this.stopAll();
    const builder = SOUND_BUILDERS[id];
    if (!builder) return;
    const now = this.ctx.currentTime;

    const voiceGain = this.ctx.createGain();
    voiceGain.gain.setValueAtTime(0, now);
    voiceGain.gain.linearRampToValueAtTime(1, now + this.fadeSec);
    voiceGain.connect(this.master);

    const parts = builder(this, voiceGain);

    const voice = {
      stop: () => {
        const t = this.ctx.currentTime;
        voiceGain.gain.cancelScheduledValues(t);
        voiceGain.gain.setValueAtTime(voiceGain.gain.value, t);
        voiceGain.gain.linearRampToValueAtTime(0, t + this.fadeSec);
        for (const p of parts) {
          try { if (p.stop) p.stop(t + this.fadeSec + 0.05); } catch (e) {}
        }
      }
    };
    this.voices.push(voice);
    return voice;
  }
}

/* ============================================================
 * 寝かしつけサウンドのビルダー群
 * 各ビルダーは (engine, out) を受け取り、停止対象ノード配列を返す
 * ============================================================ */
const SOUND_BUILDERS = {
  // 胎内音: ブラウンノイズ + 心拍
  womb(eng, out) {
    const ctx = eng.ctx;
    const noise = eng._noiseSource('brown');
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 450;
    const ng = ctx.createGain();
    ng.gain.value = 0.9;
    noise.connect(lp).connect(ng).connect(out);
    noise.start();

    // 心拍 (約72bpm) を反復スケジュール
    const beat = makeHeartbeat(eng, out, 72);
    return [noise, beat];
  },

  // シャー音 (口でのシューッ): バンドパスノイズをゆっくり揺らす
  shush(eng, out) {
    const ctx = eng.ctx;
    const noise = eng._noiseSource('white');
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1600;
    bp.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.value = 0.0;
    noise.connect(bp).connect(g).connect(out);
    noise.start();

    // 「シューッ…シューッ」の呼吸的リズム
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.5; // 約2秒周期
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.4;
    const offset = ctx.createConstantSource();
    offset.offset.value = 0.45;
    lfo.connect(lfoGain).connect(g.gain);
    offset.connect(g.gain);
    lfo.start();
    offset.start();
    return [noise, lfo, offset];
  },

  // 雨音: ホワイト＋ピンクを重ねローパス
  rain(eng, out) {
    const ctx = eng.ctx;
    const n1 = eng._noiseSource('white');
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 800;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 5000;
    const g = ctx.createGain();
    g.gain.value = 0.5;
    n1.connect(hp).connect(lp).connect(g).connect(out);
    n1.start();

    // 遠雷/低音の雨だれ
    const n2 = eng._noiseSource('brown');
    const lp2 = ctx.createBiquadFilter();
    lp2.type = 'lowpass';
    lp2.frequency.value = 500;
    const g2 = ctx.createGain();
    g2.gain.value = 0.5;
    n2.connect(lp2).connect(g2).connect(out);
    n2.start();
    return [n1, n2];
  },

  // 波の音: ブラウンノイズをゆっくり寄せては返す
  waves(eng, out) {
    const ctx = eng.ctx;
    const noise = eng._noiseSource('brown');
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 600;
    const g = ctx.createGain();
    g.gain.value = 0.0;
    noise.connect(lp).connect(g).connect(out);
    noise.start();

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.1; // 10秒周期の波
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.45;
    const offset = ctx.createConstantSource();
    offset.offset.value = 0.5;
    lfo.connect(lfoGain).connect(g.gain);
    offset.connect(g.gain);
    // 波が寄せるとき明るく
    const lfo2 = ctx.createOscillator();
    lfo2.frequency.value = 0.1;
    const lpMod = ctx.createGain();
    lpMod.gain.value = 300;
    lfo2.connect(lpMod).connect(lp.frequency);
    lfo.start(); lfo2.start(); offset.start();
    return [noise, lfo, lfo2, offset];
  },

  // ホワイトノイズ
  white(eng, out) {
    const noise = eng._noiseSource('white');
    const g = eng.ctx.createGain();
    g.gain.value = 0.55;
    noise.connect(g).connect(out);
    noise.start();
    return [noise];
  },

  // ピンクノイズ
  pink(eng, out) {
    const noise = eng._noiseSource('pink');
    const g = eng.ctx.createGain();
    g.gain.value = 0.75;
    noise.connect(g).connect(out);
    noise.start();
    return [noise];
  },

  // ドライヤー/掃除機的な低いゴー音
  hairdryer(eng, out) {
    const ctx = eng.ctx;
    const noise = eng._noiseSource('brown');
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    const peak = ctx.createBiquadFilter();
    peak.type = 'peaking';
    peak.frequency.value = 200;
    peak.gain.value = 6;
    peak.Q.value = 1.0;
    const g = ctx.createGain();
    g.gain.value = 0.9;
    noise.connect(lp).connect(peak).connect(g).connect(out);
    noise.start();
    return [noise];
  }
};

/** 心拍音を繰り返しスケジュール（自己再アームで継続） */
function makeHeartbeat(eng, out, bpm) {
  const ctx = eng.ctx;
  const interval = 60 / bpm;
  let stopped = false;
  let nextTime = ctx.currentTime + 0.2;

  function thump(t, strength) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(90, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(strength, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  function schedule() {
    if (stopped) return;
    while (nextTime < ctx.currentTime + 1.0) {
      thump(nextTime, 0.6);            // ドッ
      thump(nextTime + 0.24, 0.32);    // ク
      nextTime += interval;
    }
    timer = setTimeout(schedule, 400);
  }
  let timer = setTimeout(schedule, 0);

  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    }
  };
}

/* ============================================================
 * データ定義
 * ============================================================ */
const FOCUS_PRESETS = [
  { id: 'focus',   name: '集中',       desc: 'β波 18Hz・仕事や勉強に', carrier: 220, beat: 18, band: 'Beta',  emoji: '🎯' },
  { id: 'flow',    name: '深い集中',   desc: 'γ波 40Hz・フロー状態へ', carrier: 240, beat: 40, band: 'Gamma', emoji: '⚡' },
  { id: 'relax',   name: 'リラックス', desc: 'α波 10Hz・力を抜いて',   carrier: 200, beat: 10, band: 'Alpha', emoji: '🍃' },
  { id: 'meditate',name: '瞑想',       desc: 'θ波 6Hz・深い内省',      carrier: 180, beat: 6,  band: 'Theta', emoji: '🧘' },
  { id: 'sleep',   name: '睡眠',       desc: 'δ波 2Hz・入眠導入',      carrier: 120, beat: 2,  band: 'Delta', emoji: '🌙' },
];

const BABY_SOUNDS = [
  { id: 'womb',      name: '胎内音',       desc: '心拍とこもった音', emoji: '🤰' },
  { id: 'shush',     name: 'シャー音',     desc: 'シューッと寝かしつけ', emoji: '🤫' },
  { id: 'white',     name: 'ホワイトノイズ', desc: '定番の砂嵐音', emoji: '📺' },
  { id: 'pink',      name: 'ピンクノイズ', desc: '柔らかな低音多め', emoji: '🌸' },
  { id: 'rain',      name: '雨音',         desc: 'しとしと雨', emoji: '🌧️' },
  { id: 'waves',     name: '波の音',       desc: '寄せては返す波', emoji: '🌊' },
  { id: 'hairdryer', name: 'ドライヤー',   desc: 'ゴーッと安心音', emoji: '💨' },
];

/* ============================================================
 * UI
 * ============================================================ */
const engine = new AudioEngine();
const state = {
  mode: 'focus',          // 'focus' | 'baby'
  current: null,          // 選択中プリセット/サウンドid
  timerId: null,
  timerEnd: null,
  timerTick: null,
};

const $ = (sel) => document.querySelector(sel);

function renderCards() {
  const focusGrid = $('#focus-grid');
  const babyGrid = $('#baby-grid');
  focusGrid.innerHTML = '';
  babyGrid.innerHTML = '';

  for (const p of FOCUS_PRESETS) {
    focusGrid.appendChild(makeCard(p, 'focus'));
  }
  for (const s of BABY_SOUNDS) {
    babyGrid.appendChild(makeCard(s, 'baby'));
  }
}

function makeCard(item, mode) {
  const btn = document.createElement('button');
  btn.className = 'card';
  btn.dataset.id = item.id;
  btn.dataset.mode = mode;
  btn.setAttribute('aria-pressed', 'false');
  btn.innerHTML = `
    <span class="card-emoji" aria-hidden="true">${item.emoji}</span>
    <span class="card-name">${item.name}</span>
    <span class="card-desc">${item.desc}</span>
    ${item.band ? `<span class="card-band">${item.band}</span>` : ''}
    <span class="card-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
  `;
  btn.addEventListener('click', () => onSelect(item, mode));
  return btn;
}

function onSelect(item, mode) {
  const isSame = state.mode === mode && state.current === item.id && engine.isPlaying();
  clearActiveCards();

  if (isSame) {
    engine.stopAll();
    state.current = null;
    updateNowPlaying(null);
    return;
  }

  state.mode = mode;
  state.current = item.id;

  if (mode === 'focus') {
    engine.playBinaural(item.carrier, item.beat);
  } else {
    engine.playSound(item.id);
  }
  engine.setVolume(parseFloat($('#volume').value));

  const card = document.querySelector(`.card[data-mode="${mode}"][data-id="${item.id}"]`);
  if (card) {
    card.classList.add('active');
    card.setAttribute('aria-pressed', 'true');
  }
  updateNowPlaying(item);
}

function clearActiveCards() {
  document.querySelectorAll('.card.active').forEach((c) => {
    c.classList.remove('active');
    c.setAttribute('aria-pressed', 'false');
  });
}

function updateNowPlaying(item) {
  const bar = $('#now-playing');
  if (!item) {
    bar.classList.remove('show');
    bar.querySelector('.np-name').textContent = '停止中';
    bar.querySelector('.np-emoji').textContent = '⏸';
    return;
  }
  bar.classList.add('show');
  bar.querySelector('.np-emoji').textContent = item.emoji;
  bar.querySelector('.np-name').textContent = item.name;
}

function switchMode(mode) {
  state.mode = mode;
  for (const m of ['focus', 'baby', 'pomo']) {
    $(`#tab-${m}`).classList.toggle('active', mode === m);
    $(`#tab-${m}`).setAttribute('aria-selected', String(mode === m));
    $(`#panel-${m}`).hidden = mode !== m;
  }
  document.body.dataset.mode = mode;
}

/* --- タイマー -------------------------------------------- */
function setTimer(minutes) {
  clearTimer();
  document.querySelectorAll('.timer-btn').forEach((b) =>
    b.classList.toggle('active', parseInt(b.dataset.min, 10) === minutes));

  if (minutes === 0) {
    $('#timer-remain').textContent = '';
    return;
  }
  state.timerEnd = Date.now() + minutes * 60000;
  state.timerId = setTimeout(() => {
    engine.stopAll();
    clearActiveCards();
    updateNowPlaying(null);
    clearTimer();
  }, minutes * 60000);
  tickTimer();
  state.timerTick = setInterval(tickTimer, 1000);
}

function tickTimer() {
  if (!state.timerEnd) return;
  const ms = Math.max(0, state.timerEnd - Date.now());
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  $('#timer-remain').textContent = `残り ${m}:${String(s).padStart(2, '0')}`;
}

function clearTimer() {
  clearTimeout(state.timerId);
  clearInterval(state.timerTick);
  state.timerId = null;
  state.timerEnd = null;
  state.timerTick = null;
  $('#timer-remain').textContent = '';
  document.querySelectorAll('.timer-btn').forEach((b) =>
    b.classList.toggle('active', parseInt(b.dataset.min, 10) === 0));
}

/* ============================================================
 * ポモドーロ・タイマー
 * ============================================================ */
const PHASE_LABEL = { work: '集中', short: '小休憩', long: '長休憩' };
const RING_LEN = 1000; // SVG pathLength

const pomo = {
  settings: {
    work: 25, short: 5, long: 15, cycles: 4,
    autoSound: true, autoStart: true, sound: 'focus',
  },
  running: false,
  phase: 'work',
  remainingMs: 25 * 60000,
  endAt: null,
  interval: null,
  doneInCycle: 0,   // 現サイクル内で完了した集中回数
  doneTotal: 0,     // 今日の合計ポモドーロ数
};

function pomoPhaseMs(phase) {
  return pomo.settings[phase] * 60000;
}

function pomoLoadSettings() {
  try {
    const raw = localStorage.getItem('yonaki-pomo');
    if (raw) Object.assign(pomo.settings, JSON.parse(raw));
  } catch (e) { /* noop */ }
  // 今日の完了数（日付が変わればリセット）
  try {
    const raw = localStorage.getItem('yonaki-pomo-count');
    if (raw) {
      const { date, count } = JSON.parse(raw);
      if (date === new Date().toDateString()) pomo.doneTotal = count || 0;
    }
  } catch (e) { /* noop */ }
}

function pomoSaveSettings() {
  try { localStorage.setItem('yonaki-pomo', JSON.stringify(pomo.settings)); } catch (e) {}
}

function pomoSaveCount() {
  try {
    localStorage.setItem('yonaki-pomo-count',
      JSON.stringify({ date: new Date().toDateString(), count: pomo.doneTotal }));
  } catch (e) {}
}

function pomoFillSoundSelect() {
  const sel = $('#set-sound');
  sel.innerHTML = '';
  for (const p of FOCUS_PRESETS) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = `${p.emoji} ${p.name}（${p.band}）`;
    sel.appendChild(o);
  }
  sel.value = pomo.settings.sound;
}

function pomoSyncInputs() {
  $('#set-work').value = pomo.settings.work;
  $('#set-short').value = pomo.settings.short;
  $('#set-long').value = pomo.settings.long;
  $('#set-cycles').value = pomo.settings.cycles;
  $('#set-autosound').checked = pomo.settings.autoSound;
  $('#set-autostart').checked = pomo.settings.autoStart;
  $('#set-sound').value = pomo.settings.sound;
}

function pomoStartPhaseAudio() {
  if (pomo.phase === 'work' && pomo.settings.autoSound) {
    const preset = FOCUS_PRESETS.find((p) => p.id === pomo.settings.sound) || FOCUS_PRESETS[0];
    engine.playBinaural(preset.carrier, preset.beat);
    engine.setVolume(parseFloat($('#volume').value));
    clearActiveCards();
    updateNowPlaying({ emoji: '🍅', name: `${preset.name}（作業中）` });
  } else {
    engine.stopAll();
    updateNowPlaying(null);
  }
}

function pomoStart() {
  if (pomo.running) return;
  pomo.running = true;
  pomo.endAt = Date.now() + pomo.remainingMs;
  pomo.interval = setInterval(pomoTick, 250);
  pomoStartPhaseAudio();
  pomoRender();
}

function pomoPause() {
  if (!pomo.running) return;
  pomo.running = false;
  pomo.remainingMs = Math.max(0, pomo.endAt - Date.now());
  clearInterval(pomo.interval);
  pomo.interval = null;
  engine.stopAll();
  updateNowPlaying(null);
  pomoRender();
}

function pomoToggle() {
  pomo.running ? pomoPause() : pomoStart();
}

function pomoReset() {
  pomo.running = false;
  clearInterval(pomo.interval);
  pomo.interval = null;
  pomo.phase = 'work';
  pomo.doneInCycle = 0;
  pomo.remainingMs = pomoPhaseMs('work');
  pomo.endAt = null;
  engine.stopAll();
  updateNowPlaying(null);
  pomoRender();
}

/** 現フェーズを終了して次へ。手動スキップ時は completed=false */
function pomoAdvance(completed) {
  const wasWork = pomo.phase === 'work';
  if (wasWork && completed) {
    pomo.doneInCycle += 1;
    pomo.doneTotal += 1;
    pomoSaveCount();
  }

  if (wasWork) {
    const longNow = pomo.doneInCycle >= pomo.settings.cycles;
    pomo.phase = longNow ? 'long' : 'short';
    if (longNow) pomo.doneInCycle = 0;
  } else {
    pomo.phase = 'work';
  }

  pomo.remainingMs = pomoPhaseMs(pomo.phase);
  pomo.endAt = pomo.running ? Date.now() + pomo.remainingMs : null;

  if (completed) engine.chime(pomo.phase === 'work' ? 'work' : 'break', parseFloat($('#volume').value));

  // 自動継続 or 停止
  if (pomo.running && pomo.settings.autoStart) {
    pomoStartPhaseAudio();
  } else if (pomo.running) {
    pomoPause();
    pomo.endAt = null;
  }
  pomoRender();
}

function pomoTick() {
  if (!pomo.running) return;
  const left = pomo.endAt - Date.now();
  if (left <= 0) {
    pomoAdvance(true);
    return;
  }
  pomo.remainingMs = left;
  pomoRender();
}

function pomoRender() {
  const total = pomoPhaseMs(pomo.phase);
  const left = pomo.running ? Math.max(0, pomo.endAt - Date.now()) : pomo.remainingMs;
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  $('#pomo-time').textContent = `${m}:${String(s).padStart(2, '0')}`;
  $('#pomo-phase').textContent = PHASE_LABEL[pomo.phase];

  // リング（残り割合）
  const frac = total > 0 ? left / total : 0;
  const fg = document.querySelector('.ring-fg');
  if (fg) {
    fg.style.strokeDasharray = String(RING_LEN);
    fg.style.strokeDashoffset = String(RING_LEN * (1 - frac));
  }

  // セッションドット
  const dots = $('#pomo-dots');
  if (dots) {
    let html = '';
    for (let i = 0; i < pomo.settings.cycles; i++) {
      html += `<i class="${i < pomo.doneInCycle ? 'on' : ''}"></i>`;
    }
    dots.innerHTML = html;
  }

  $('#pomo-toggle').textContent = pomo.running ? '⏸ 一時停止' : '▶ スタート';
  $('#pomo-count').textContent = `今日の完了: ${pomo.doneTotal} ポモドーロ`;
  document.body.dataset.pomoPhase = pomo.phase;
}

function pomoBindSettings() {
  const num = (id, key, min, max) => {
    $(id).addEventListener('change', (e) => {
      let v = parseInt(e.target.value, 10);
      if (isNaN(v)) v = pomo.settings[key];
      v = Math.min(max, Math.max(min, v));
      e.target.value = v;
      pomo.settings[key] = v;
      pomoSaveSettings();
      if (!pomo.running) { pomo.remainingMs = pomoPhaseMs(pomo.phase); }
      pomoRender();
    });
  };
  num('#set-work', 'work', 1, 90);
  num('#set-short', 'short', 1, 30);
  num('#set-long', 'long', 1, 60);
  num('#set-cycles', 'cycles', 2, 8);

  $('#set-autosound').addEventListener('change', (e) => {
    pomo.settings.autoSound = e.target.checked;
    pomoSaveSettings();
    if (pomo.running) pomoStartPhaseAudio();
  });
  $('#set-autostart').addEventListener('change', (e) => {
    pomo.settings.autoStart = e.target.checked;
    pomoSaveSettings();
  });
  $('#set-sound').addEventListener('change', (e) => {
    pomo.settings.sound = e.target.value;
    pomoSaveSettings();
    if (pomo.running && pomo.phase === 'work') pomoStartPhaseAudio();
  });
}

function pomoInit() {
  pomoLoadSettings();
  pomoFillSoundSelect();
  pomoSyncInputs();
  pomoBindSettings();
  pomo.remainingMs = pomoPhaseMs('work');

  $('#pomo-toggle').addEventListener('click', pomoToggle);
  $('#pomo-skip').addEventListener('click', () => pomoAdvance(false));
  $('#pomo-reset').addEventListener('click', pomoReset);

  pomoRender();
}

/* --- 初期化 ---------------------------------------------- */
function init() {
  renderCards();
  switchMode('focus');

  $('#tab-focus').addEventListener('click', () => switchMode('focus'));
  $('#tab-baby').addEventListener('click', () => switchMode('baby'));
  $('#tab-pomo').addEventListener('click', () => switchMode('pomo'));

  pomoInit();

  $('#volume').addEventListener('input', (e) => {
    engine.setVolume(parseFloat(e.target.value));
  });

  $('#stop-btn').addEventListener('click', () => {
    engine.stopAll();
    clearActiveCards();
    updateNowPlaying(null);
  });

  document.querySelectorAll('.timer-btn').forEach((b) => {
    b.addEventListener('click', () => setTimer(parseInt(b.dataset.min, 10)));
  });

  // Service Worker 登録（PWA）
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // バックグラウンド復帰時にコンテキスト再開
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && engine.ctx && engine.ctx.state === 'suspended') {
      engine.ctx.resume();
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
