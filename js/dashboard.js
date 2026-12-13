// Optionales Dashboard: lädt eine veröffentlichte Google-Sheet-CSV und wertet
// die Wochenquote aus. Die URL kommt ausschließlich aus den Einstellungen.
import { PLAN } from './plan.js';

const CACHE_KEY = 'trainings-app.sheet-cache';

/** CSV nach RFC 4180 parsen (Anführungszeichen, "" als Escape, Zeilenumbrüche in Feldern). */
export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim() !== ''));
}

/** Zellwert als Anzahl: Zahl, oder 1 für Häkchen wie x, ✓, ja, TRUE. */
export function cellCount(v) {
  const t = String(v ?? '').trim().toLowerCase();
  if (!t) return 0;
  const n = Number(t.replace(',', '.'));
  if (Number.isFinite(n)) return Math.max(0, n);
  return ['x', '✓', '✔', 'ja', 'yes', 'true', 'wahr', 'erledigt', 'done'].includes(t) ? 1 : 0;
}

const IS_44 = /4\s*[x×]\s*4|norweg/i;
const IS_KIESER = /kieser|kraft/i;
const IS_WEEK = /^(kw|woche|week|datum|date)/i;

/**
 * Wochenquote aus der Tabelle ermitteln.
 * Erwartet eine Kopfzeile; Spalten mit „4×4“/„4x4“ bzw. „Kieser“ im Namen werden
 * je Zeile addiert (mehrere Spalten pro Typ sind erlaubt, z. B. „4×4 #1“, „4×4 #2“).
 * Jede Zeile mit Inhalt in der Wochen-Spalte (oder irgendeinem Typ-Wert) ist eine Woche.
 */
export function analyzeSheet(rows) {
  if (!rows || rows.length < 2) return { found: false, reason: 'Die Tabelle hat keine Datenzeilen.' };
  const header = rows[0].map(h => h.trim());
  const cols44 = header.map((h, i) => (IS_44.test(h) ? i : -1)).filter(i => i >= 0);
  const colsK = header.map((h, i) => (IS_KIESER.test(h) && !IS_44.test(h) ? i : -1)).filter(i => i >= 0);
  const weekCol = header.findIndex(h => IS_WEEK.test(h));
  if (!cols44.length && !colsK.length) {
    return { found: false, reason: 'Keine Spalte mit „4×4“ oder „Kieser“ in der Kopfzeile gefunden.', header };
  }
  const weeks = [];
  for (const r of rows.slice(1)) {
    const label = weekCol >= 0 ? (r[weekCol] || '').trim() : '';
    const n44 = cols44.reduce((a, i) => a + cellCount(r[i]), 0);
    const nK = colsK.reduce((a, i) => a + cellCount(r[i]), 0);
    if (weekCol >= 0 ? !label : n44 + nK === 0) continue;
    weeks.push({ label, '44': n44, kieser: nK });
  }
  const sum = (type, per) => {
    const done = weeks.reduce((a, w) => a + Math.min(per, w[type]), 0);
    const due = weeks.length * per;
    return { done, due, pct: due ? done / due : null };
  };
  return {
    found: true,
    header,
    weeks,
    '44': cols44.length ? sum('44', PLAN.perWeek['44']) : null,
    kieser: colsK.length ? sum('kieser', PLAN.perWeek.kieser) : null,
  };
}

/** CSV laden; bei Fehlern (offline) wird die letzte erfolgreiche Version geliefert. */
export async function loadSheet(url) {
  if (!/^https:\/\//i.test(url || '')) throw new Error('Bitte eine https-URL eintragen.');
  try {
    const res = await fetch(url, { cache: 'no-store', redirect: 'follow' });
    if (!res.ok) throw new Error(`Server antwortet mit ${res.status}.`);
    const text = await res.text();
    if (/^\s*<(!doctype|html)/i.test(text)) {
      throw new Error('Die URL liefert HTML statt CSV. In Google Sheets: Datei → Freigeben → Im Web veröffentlichen → Format „CSV“.');
    }
    const fetchedAt = new Date().toISOString();
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ url, text, fetchedAt })); } catch { /* egal */ }
    return { text, fetchedAt, cached: false };
  } catch (err) {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (c && c.url === url) return { text: c.text, fetchedAt: c.fetchedAt, cached: true, error: err.message };
    } catch { /* egal */ }
    throw err;
  }
}

export function clearSheetCache() {
  try { localStorage.removeItem(CACHE_KEY); } catch { /* egal */ }
}
