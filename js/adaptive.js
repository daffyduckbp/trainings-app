// Adaptive Auswertung: Intervall-Statistik, Erholungs-HF und HFmax-Vorschlag.
// Reine Logik ohne Browser-Abhängigkeit. Es wird NIE automatisch etwas geändert:
// evaluate() liefert nur einen Vorschlag, den der Nutzer bestätigen muss.
import { mean } from './util.js';

/** Zielzone der Belastungsintervalle in Anteilen von HFmax. */
export const WORK_ZONE = { lo: 0.85, hi: 0.95 };

/** Neue Ø-Intervall-HF soll in der Zonenmitte liegen (90 % HFmax). */
export const TARGET_RATIO = 0.90;
/** Größter Schritt eines Vorschlags, wenn er nur aus der Zonenlage abgeleitet ist. */
export const MAX_STEP = 5;
/** Ein Intervall gilt nur als auswertbar, wenn mind. die Hälfte der Sekunden HF-Werte hat. */
export const MIN_COVERAGE = 0.5;

/** Grenzen in bpm, gerundet wie in der Anzeige. */
export function zoneBounds(hrMax, lo = WORK_ZONE.lo, hi = WORK_ZONE.hi) {
  return { min: Math.round(hrMax * lo), max: Math.round(hrMax * hi) };
}

/**
 * Statistik eines Intervalls.
 * @param {(number|null)[]} values HF je Sekunde (null = kein Wert)
 * @param {number} hrMax
 * @param {number} [duration] Soll-Dauer in s (für die Abdeckung)
 * Zeiten in/über/unter Zone sind Sekunden (1 Wert = 1 s).
 */
export function analyzeInterval(values, hrMax, duration = values.length) {
  const { min, max } = zoneBounds(hrMax);
  let n = 0, sum = 0, peak = 0, inZone = 0, above = 0, below = 0;
  for (const v of values) {
    if (v == null) continue;
    n++; sum += v; if (v > peak) peak = v;
    if (v > max) above++;
    else if (v < min) below++;
    else inZone++;
  }
  const valid = duration > 0 && n >= duration * MIN_COVERAGE;
  return {
    n,
    avg: n ? Math.round(sum / n) : null,
    max: n ? peak : null,
    inZone, above, below,
    valid,
    // „mehrheitlich über 95 %“: mehr als die Hälfte der gemessenen Sekunden
    mostlyAbove: valid && above > n / 2,
  };
}

/** War die Einheit insgesamt mehrheitlich über der Zone? (alle auswertbaren Intervalle zusammen) */
export function sessionMostlyAbove(intervals) {
  const v = (intervals || []).filter(i => i && i.valid);
  if (!v.length) return false;
  const n = v.reduce((a, i) => a + i.n, 0);
  const above = v.reduce((a, i) => a + i.above, 0);
  return above > n / 2;
}

/** Mittelwert eines 3-s-Fensters, das bei `endExclusive` endet. */
function windowMean(values, endExclusive, size = 3) {
  return mean(values.slice(Math.max(0, endExclusive - size), endExclusive));
}

/**
 * Erholungs-HF: Abfall in den 60 s nach Ende des letzten Intervalls.
 * @param {(number|null)[]} values HF je Sekunde der ganzen Einheit
 * @param {number} endSec Sekunde, mit der das letzte Intervall endet
 * Gemessen wird mit 3-s-Mittelwerten am Intervallende und 60 s später,
 * damit einzelne Ausreißer den Wert nicht verfälschen.
 */
export function recoveryHr(values, endSec) {
  if (!values || values.length < endSec + 60) return null;
  const start = windowMean(values, endSec);
  const end = windowMean(values, endSec + 60);
  if (start == null || end == null) return null;
  return { start: Math.round(start), end: Math.round(end), drop: Math.round(start - end) };
}

/**
 * Prüft die Regeln für einen HFmax-Vorschlag.
 * @param {object} p
 * @param {object[]} p.intervals    Statistik der 4 Intervalle dieser Einheit
 * @param {number|null} p.peakHr    höchste gemessene HF der Einheit
 * @param {number} p.hrMax          aktuelles HFmax
 * @param {object|null} p.previous  vorherige 4×4-Einheit ({ intervals, hrMaxUsed })
 * @returns {{ suggest: boolean, value: number|null, reasons: string[] }}
 *
 * Regeln (jede für sich reicht):
 *  'intervals'   – in ≥ 3 von 4 Intervallen mehrheitlich über 95 %
 *  'consecutive' – diese UND die vorherige Einheit insgesamt mehrheitlich über 95 %
 *                  (nur wenn die vorherige mit demselben oder höherem HFmax lief)
 *  'peak'        – eine gemessene HF liegt über HFmax
 */
export function evaluate({ intervals = [], peakHr = null, hrMax, previous = null }) {
  const reasons = [];
  const above = intervals.filter(i => i && i.mostlyAbove).length;
  if (above >= 3) reasons.push('intervals');

  if (previous && (previous.hrMaxUsed ?? hrMax) >= hrMax
      && sessionMostlyAbove(intervals) && sessionMostlyAbove(previous.intervals)) {
    reasons.push('consecutive');
  }
  if (peakHr != null && peakHr > hrMax) reasons.push('peak');

  if (!reasons.length) return { suggest: false, value: null, reasons };

  let value = hrMax + 1;
  if (reasons.includes('intervals') || reasons.includes('consecutive')) {
    // HFmax so wählen, dass die Ø-Intervall-HF bei 90 % liegt, max. +5 pro Schritt.
    const avgWork = mean(intervals.filter(i => i && i.valid).map(i => i.avg));
    if (avgWork != null) {
      value = Math.max(value, Math.min(Math.ceil(avgWork / TARGET_RATIO), hrMax + MAX_STEP));
    }
  }
  // Gemessene Spitze ist eine Untergrenze für die echte HFmax.
  if (reasons.includes('peak')) value = Math.max(value, peakHr);
  value = Math.min(value, 230);
  return { suggest: value > hrMax, value, reasons };
}

/** Lesbare Begründungen für die Anzeige. */
export const REASON_TEXT = {
  intervals: 'In mindestens 3 von 4 Intervallen lagst du überwiegend über 95 %.',
  consecutive: 'Zwei Einheiten in Folge lagst du überwiegend über 95 %.',
  peak: 'Eine gemessene Herzfrequenz lag über deiner HFmax.',
};
