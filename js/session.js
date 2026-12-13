// Norweger-4×4-Protokoll und Trainings-Timer.
// Der Timer rechnet mit der Uhrzeit (nicht mit gezählten setInterval-Ticks),
// damit gedrosselte Hintergrund-Tabs keine Zeit verlieren.
import { analyzeInterval, recoveryHr } from './adaptive.js';
import { mean, uid } from './util.js';

/** Phasen des Protokolls. lo/hi = Zielbereich in Anteilen von HFmax. */
export const PHASES = (() => {
  const p = [{ kind: 'warmup', name: 'Aufwärmen', dur: 600, lo: 0.60, hi: 0.70 }];
  for (let i = 1; i <= 4; i++) {
    p.push({ kind: 'work', name: `Intervall ${i}`, dur: 240, lo: 0.85, hi: 0.95, interval: i });
    if (i < 4) p.push({ kind: 'rest', name: `Aktive Pause ${i}`, dur: 180, lo: 0.60, hi: 0.70 });
  }
  p.push({ kind: 'cool', name: 'Cool-down', dur: 180, lo: 0.60, hi: 0.70 });
  let t = 0;
  for (const ph of p) { ph.start = t; t += ph.dur; ph.end = t; }
  return Object.freeze(p.map(Object.freeze));
})();

export const TOTAL = PHASES[PHASES.length - 1].end;
export const WORK_PHASES = PHASES.filter(p => p.kind === 'work');
/** Sekunde, mit der das letzte Intervall endet. */
export const LAST_WORK_END = WORK_PHASES[WORK_PHASES.length - 1].end;

/** Phase zum Zeitpunkt `elapsed` (in s). */
export function phaseAt(elapsed) {
  const t = Math.max(0, elapsed);
  let idx = PHASES.findIndex(p => t < p.end);
  if (idx === -1) idx = PHASES.length - 1;
  const phase = PHASES[idx];
  return { idx, phase, inPhase: Math.min(t, phase.end) - phase.start, remaining: Math.max(0, phase.end - t) };
}

/**
 * Laufende Trainingseinheit.
 * Events: 'tick' (jede volle Sekunde), 'phase' { idx, prev }, 'countdown' { secondsLeft }, 'finish'
 */
export class WorkoutSession extends EventTarget {
  state = 'idle'; // idle | running | paused | finished
  hrBySecond = [];
  startedAt = 0;
  pausedMs = 0;
  pausedAt = 0;
  phaseIdx = 0;
  withoutStrap = false;

  #clock;
  #getHr;
  #timer = null;

  /**
   * @param {object} o
   * @param {() => number} [o.clock] Zeitquelle in ms (für Tests austauschbar)
   * @param {() => (number|null)} o.getHr liefert die aktuelle, frische HF
   */
  constructor({ clock = () => Date.now(), getHr = () => null } = {}) {
    super();
    this.#clock = clock;
    this.#getHr = getHr;
  }

  get elapsed() {
    if (this.state === 'idle') return 0;
    const now = this.state === 'paused' ? this.pausedAt : this.#clock();
    return Math.min(TOTAL, Math.floor((now - this.startedAt - this.pausedMs) / 1000));
  }

  start({ withoutStrap = false } = {}) {
    this.hrBySecond = [];
    this.startedAt = this.#clock();
    this.pausedMs = 0;
    this.phaseIdx = 0;
    this.withoutStrap = withoutStrap;
    this.state = 'running';
    this.#run();
    this.dispatchEvent(new CustomEvent('phase', { detail: { idx: 0, prev: -1 } }));
  }

  pause() {
    if (this.state !== 'running') return;
    this.tick();
    this.pausedAt = this.#clock();
    this.state = 'paused';
    clearInterval(this.#timer);
  }

  resume() {
    if (this.state !== 'paused') return;
    this.pausedMs += this.#clock() - this.pausedAt;
    this.state = 'running';
    this.#run();
  }

  /** Vorzeitig beenden (Daten bleiben bis zum Speichern/Verwerfen erhalten). */
  stop() {
    if (this.state === 'running') this.tick();
    clearInterval(this.#timer);
    this.state = 'finished';
  }

  reset() {
    clearInterval(this.#timer);
    this.state = 'idle';
    this.hrBySecond = [];
  }

  /** Zeit fortschreiben: fehlende Sekunden mit der aktuellen HF füllen. */
  tick() {
    if (this.state !== 'running') return;
    const el = this.elapsed;
    const before = this.hrBySecond.length;
    if (el <= before) return;
    const hr = this.#getHr();
    for (let s = before; s < el; s++) this.hrBySecond[s] = hr ?? null;

    const { idx, remaining } = phaseAt(el);
    if (idx !== this.phaseIdx && el < TOTAL) {
      const prev = this.phaseIdx;
      this.phaseIdx = idx;
      this.dispatchEvent(new CustomEvent('phase', { detail: { idx, prev } }));
    }
    if (el < TOTAL && remaining <= 3 && remaining >= 1) {
      this.dispatchEvent(new CustomEvent('countdown', { detail: { secondsLeft: remaining } }));
    }
    this.dispatchEvent(new Event('tick'));
    if (el >= TOTAL) {
      clearInterval(this.#timer);
      this.state = 'finished';
      this.dispatchEvent(new Event('finish'));
    }
  }

  #run() {
    clearInterval(this.#timer);
    this.#timer = setInterval(() => this.tick(), 250);
  }

  /** Zustand für die Wiederaufnahme nach Neuladen der Seite. */
  snapshot() {
    return {
      state: this.state, startedAt: this.startedAt, pausedMs: this.pausedMs, pausedAt: this.pausedAt,
      phaseIdx: this.phaseIdx, withoutStrap: this.withoutStrap, hrBySecond: this.hrBySecond, savedAt: this.#clock(),
    };
  }

  /**
   * Fortsetzen nach Neuladen. Die Zeit seit dem letzten Snapshot gilt als Pause,
   * damit keine Intervallzeit ohne Messung „verstreicht“.
   */
  restore(snap) {
    this.hrBySecond = snap.hrBySecond || [];
    this.startedAt = snap.startedAt;
    this.pausedMs = snap.pausedMs || 0;
    this.phaseIdx = snap.phaseIdx || 0;
    this.withoutStrap = !!snap.withoutStrap;
    if (snap.state === 'paused') {
      this.pausedAt = snap.pausedAt;
    } else {
      // laufende Einheit: ab dem Snapshot pausiert
      this.pausedAt = snap.savedAt;
    }
    // Startzeit so verschieben, dass elapsed exakt der gespeicherten Länge entspricht
    this.startedAt = this.pausedAt - this.pausedMs - this.hrBySecond.length * 1000;
    this.state = 'paused';
  }

  /**
   * Fertige Einheit als speicherbaren Datensatz.
   * @param {number} hrMax HFmax, mit der trainiert wurde
   */
  summarize(hrMax, now = new Date()) {
    const v = this.hrBySecond;
    const done = v.length;
    const intervals = WORK_PHASES.map(p => {
      if (done < p.end) return null; // Intervall nicht (vollständig) absolviert
      return analyzeInterval(v.slice(p.start, p.end), hrMax, p.dur);
    });
    const measured = v.filter(x => x != null);
    const workValues = WORK_PHASES.flatMap(p => v.slice(p.start, p.end)).filter(x => x != null);
    return {
      id: uid(),
      type: '44',
      date: now.toISOString(),
      durationSec: done,
      completed: done >= LAST_WORK_END,
      intervalsDone: intervals.filter(Boolean).length,
      hrMaxUsed: hrMax,
      withoutStrap: this.withoutStrap,
      avgHr: measured.length ? Math.round(mean(measured)) : null,
      maxHr: measured.length ? Math.max(...measured) : null,
      avgWorkHr: workValues.length ? Math.round(mean(workValues)) : null,
      intervals,
      recovery: recoveryHr(v, LAST_WORK_END),
      trace: downsample(v, 5),
    };
  }
}

/** Verlauf auf 1 Wert pro `step` Sekunden verdichten (für spätere Diagramme, platzsparend). */
export function downsample(values, step) {
  const out = [];
  for (let i = 0; i < values.length; i += step) {
    const m = mean(values.slice(i, i + step));
    out.push(m == null ? null : Math.round(m));
  }
  return out;
}
