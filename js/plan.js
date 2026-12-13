// Wochenplan, Jahresquote und Ruhetag-Regel. Reine Logik, in Node testbar.
import { toDate, localDay, addDays, dayDiff } from './util.js';

export const TYPES = ['44', 'kieser'];
export const TYPE_LABEL = { '44': '4×4', kieser: 'Kieser' };

/**
 * Jahresziel: KW 48/2026 bis einschließlich KW 46/2027.
 * startWeek/endWeek sind jeweils der Montag der Woche.
 */
export const PLAN = {
  startWeek: '2026-11-23', // Montag KW 48/2026
  endWeek: '2027-11-15',   // Montag KW 46/2027
  perWeek: { '44': 2, kieser: 2 },
  target: 0.8,
  minRestDays: 1,          // mind. 1 freier Tag zwischen gleichen Einheiten
};

/** Montag der Woche als 'YYYY-MM-DD'. */
export function weekStart(x) {
  const d = toDate(x);
  const dow = (d.getDay() + 6) % 7; // Mo=0 … So=6
  d.setDate(d.getDate() - dow);
  return localDay(d);
}

/** ISO-Kalenderwoche { year, week }. */
export function isoWeek(x) {
  const d = toDate(localDay(x));
  d.setDate(d.getDate() + 3 - (d.getDay() + 6) % 7); // Donnerstag derselben Woche
  const year = d.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const week = 1 + Math.round((dayDiff(jan4, d) - 3 + (jan4.getDay() + 6) % 7) / 7);
  return { year, week };
}

/** Alle Wochenstarts (Montage) von a bis b inklusive. */
export function weeksBetween(a, b) {
  const out = [];
  for (let w = weekStart(a); w <= weekStart(b); w = addDays(w, 7)) out.push(w);
  return out;
}

export const planWeeks = () => weeksBetween(PLAN.startWeek, PLAN.endWeek);

/** Lokaler Tag einer Einheit. */
export const sessionDay = s => localDay(s.date);

/**
 * Zählt eine Einheit für die Quote?
 * Kieser immer; 4×4 nur, wenn alle vier Intervalle absolviert wurden
 * (completed !== false; alte, migrierte Einträge gelten als vollständig).
 */
export const countsForQuota = s => s.type === 'kieser' || s.completed !== false;

/** Map Wochenstart → { '44': n, kieser: n } (nur zählende Einheiten). */
export function weekCounts(sessions) {
  const m = new Map();
  for (const s of sessions) {
    if (!countsForQuota(s)) continue;
    const w = weekStart(s.date);
    if (!m.has(w)) m.set(w, { '44': 0, kieser: 0 });
    m.get(w)[s.type]++;
  }
  return m;
}

/**
 * Kumulierte Quote je Typ.
 * - Abgeschlossene Planwochen zählen voll mit Soll 2.
 * - Die laufende Woche zählt nur mit dem, was schon erledigt ist (Soll = Ist),
 *   damit die Quote nicht jeden Montag künstlich einbricht.
 * - Mehr als 2 Einheiten pro Woche werden nicht gutgeschrieben.
 * pct ist null, solange noch kein Soll existiert.
 */
export function quota(sessions, today = new Date()) {
  const counts = weekCounts(sessions);
  const cur = weekStart(today);
  const all = planWeeks();
  const result = {};
  for (const type of TYPES) {
    const per = PLAN.perWeek[type];
    let done = 0, due = 0, weeksPast = 0;
    for (const w of all) {
      if (w > cur) break;
      const n = Math.min(per, counts.get(w)?.[type] ?? 0);
      if (w < cur) { done += n; due += per; weeksPast++; }
      else { done += n; due += n; }
    }
    const remainingWeeks = all.filter(w => w >= cur).length;
    const curDone = cur >= PLAN.startWeek && cur <= PLAN.endWeek
      ? Math.min(per, counts.get(cur)?.[type] ?? 0) : 0;
    const yearTotal = all.length * per;
    // Bestmöglicher Jahreswert, wenn ab jetzt jede Einheit klappt.
    const doneClosed = done - curDone;
    const bestCase = (doneClosed + remainingWeeks * per) / yearTotal;
    const pct = due > 0 ? done / due : null;
    result[type] = {
      type, done, due, pct, per, weeksPast, curDone,
      ok: pct === null || pct >= PLAN.target,
      yearTotal, bestCase, reachable: bestCase >= PLAN.target,
    };
  }
  return result;
}

/** Paare gleicher Einheiten ohne Ruhetag dazwischen (Abstand < 2 Kalendertage). */
export function restViolations(sessions) {
  const out = [];
  for (const type of TYPES) {
    const list = sessions.filter(s => s.type === type)
      .sort((a, b) => sessionDay(a).localeCompare(sessionDay(b)));
    for (let i = 1; i < list.length; i++) {
      if (dayDiff(sessionDay(list[i - 1]), sessionDay(list[i])) <= PLAN.minRestDays) {
        out.push({ type, first: list[i - 1], second: list[i] });
      }
    }
  }
  return out;
}

/** Würde eine neue Einheit dieses Typs am Tag `day` die Ruhetag-Regel verletzen? */
export function wouldViolateRest(sessions, type, day, ignoreId = null) {
  return sessions.find(s => s.type === type && s.id !== ignoreId
    && Math.abs(dayDiff(sessionDay(s), day)) <= PLAN.minRestDays) || null;
}
