// Ton, Vibration und Wake Lock (Bildschirm bleibt an).

let audioCtx = null;

/** AudioContext beim ersten Tippen entsperren (iOS/Chrome verlangen eine Nutzeraktion). */
export function unlockAudio() {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* kein Audio verfügbar */ }
}

/** Kurzer Piepton. */
export function beep(freq = 880, ms = 150, volume = 0.3) {
  try {
    unlockAudio();
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(volume, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
    o.connect(g).connect(audioCtx.destination);
    o.start(t);
    o.stop(t + ms / 1000 + 0.02);
  } catch { /* egal */ }
}

export function vibrate(pattern) {
  try { navigator.vibrate?.(pattern); } catch { /* egal */ }
}

/**
 * Signal für Phasenwechsel / Countdown.
 * kind: 'work' (Intervall beginnt), 'easy' (Pause/Cool-down), 'tick' (3-2-1), 'done'
 */
export function cue(kind, { sound = true, vibration = true } = {}) {
  const map = {
    work: { tones: [[1000, 180], [1300, 260]], vib: [200, 100, 200, 100, 400] },
    easy: { tones: [[700, 220], [520, 320]], vib: [400, 150, 200] },
    tick: { tones: [[880, 80]], vib: [60] },
    done: { tones: [[880, 150], [1100, 150], [1320, 400]], vib: [300, 100, 300, 100, 600] },
  }[kind];
  if (!map) return;
  if (sound) {
    let delay = 0;
    for (const [f, d] of map.tones) { setTimeout(() => beep(f, d), delay); delay += d + 60; }
  }
  if (vibration) vibrate(map.vib);
}

/**
 * Wake Lock mit Fallback.
 * 1. Screen Wake Lock API, wird bei Rückkehr in den Tab neu angefordert.
 * 2. Fallback: unsichtbares, stummes Video in Schleife (älteres iOS/Safari).
 */
export class ScreenAwake {
  #lock = null;
  #wanted = false;
  #video = null;
  mode = 'off'; // off | api | video

  constructor() {
    document.addEventListener('visibilitychange', () => {
      if (this.#wanted && document.visibilityState === 'visible') this.#acquire();
    });
  }

  async enable() { this.#wanted = true; await this.#acquire(); }

  disable() {
    this.#wanted = false;
    try { this.#lock?.release(); } catch { /* egal */ }
    this.#lock = null;
    try { this.#video?.pause(); } catch { /* egal */ }
    this.mode = 'off';
  }

  async #acquire() {
    if ('wakeLock' in navigator) {
      try {
        this.#lock = await navigator.wakeLock.request('screen');
        this.mode = 'api';
        return;
      } catch { /* z. B. Energiesparmodus → Fallback */ }
    }
    try {
      if (!this.#video) {
        const v = document.createElement('video');
        v.setAttribute('playsinline', '');
        v.setAttribute('aria-hidden', 'true');
        v.muted = true;
        v.loop = true;
        v.src = 'assets/nosleep.mp4';
        v.style.cssText = 'position:fixed;top:-1px;left:-1px;width:1px;height:1px;opacity:0.01;pointer-events:none';
        document.body.appendChild(v);
        this.#video = v;
      }
      await this.#video.play();
      this.mode = 'video';
    } catch { this.mode = 'off'; }
  }
}
