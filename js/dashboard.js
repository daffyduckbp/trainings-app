// Google Sheet als Quelle der Wochenquote.
// Lädt eine per Link lesbare (gviz) oder im Web veröffentlichte CSV und liest daraus
// je Kalenderwoche „erledigt“, „Soll“ und „Quote kum.“ für 4×4 und Kieser.
// Die URL kommt ausschließlich aus den Einstellungen (Browser-Speicher), nie aus dem Code.
import { PLAN, weekStart } from './plan.js';
import { localDay } from './util.js';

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

// ───────────────────────── Zahlen und Datumswerte ─────────────────────────

/**
 * Zahl im deutschen (oder englischen) Format lesen: „0,25“, „1.234,5“, „0.5“, „2“.
 * Fehlerwerte wie „#DIV/0!“ oder leere Zellen → null.
 */
export function parseNumber(v) {
  let t = String(v ?? '').trim().replace(/[\s ]/g, '').replace(/%$/, '');
  if (!t || t.startsWith('#')) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); // deutsch: Punkt = Tausender
  if (!/^[+-]?\d*\.?\d+(e[+-]?\d+)?$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * Quote als Anteil (0…1+) lesen: „50%“ / „50 %“ → 0,5; „0,5“ → 0,5.
 * Ohne %-Zeichen gelten Werte über 1,5 als Prozentangabe („50“ → 0,5).
 */
export function parseQuota(v) {
  const isPct = /%\s*$/.test(String(v ?? '').trim());
  const n = parseNumber(v);
  if (n == null) return null;
  return isPct || n > 1.5 ? n / 100 : n;
}

/** Datum „30.11.2026“, „30.11.26“ oder „2026-11-30“ → 'YYYY-MM-DD'; sonst null. */
export function parseDateDE(v) {
  const t = String(v ?? '').trim();
  let m = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const d = new Date(y, Number(m[2]) - 1, Number(m[1]));
    return d.getDate() === Number(m[1]) ? localDay(d) : null;
  }
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// ───────────────────────── URL ─────────────────────────

/**
 * Sheet-URL prüfen. Erlaubt sind:
 *  (a) „Im Web veröffentlichen“-CSV: https://docs.google.com/spreadsheets/d/e/<ID>/pub?…output=csv
 *  (b) gviz-CSV:                    https://docs.google.com/spreadsheets/d/<ID>/gviz/tq?tqx=out:csv&sheet=…
 * @returns {{ok:true, kind:'published'|'gviz'} | {ok:false, error:string}}
 */
export function checkSheetUrl(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { return { ok: false, error: 'Das ist keine gültige URL.' }; }
  if (u.protocol !== 'https:' || u.hostname !== 'docs.google.com') {
    return { ok: false, error: 'Die URL muss mit https://docs.google.com/spreadsheets/ beginnen.' };
  }
  const p = u.pathname;
  if (/^\/spreadsheets\/d\/e\/[\w-]+\/pub$/.test(p)) {
    return u.searchParams.get('output') === 'csv'
      ? { ok: true, kind: 'published' }
      : { ok: false, error: 'Beim veröffentlichten Link als Format „CSV“ wählen (…&output=csv).' };
  }
  if (/^\/spreadsheets\/d\/[\w-]+\/gviz\/tq$/.test(p)) {
    return /out:csv/.test(u.searchParams.get('tqx') || '')
      ? { ok: true, kind: 'gviz' }
      : { ok: false, error: 'Beim gviz-Link fehlt „tqx=out:csv“.' };
  }
  const id = p.match(/^\/spreadsheets\/d\/([\w-]+)/)?.[1];
  if (id && id !== 'e') {
    return {
      ok: false,
      error: `Das ist der Bearbeiten-Link. Nutze stattdessen: https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&sheet=Tabellenblatt1`,
    };
  }
  return { ok: false, error: 'Unbekanntes Format. Erlaubt: veröffentlichter CSV-Link oder gviz-Link (…/gviz/tq?tqx=out:csv&sheet=…).' };
}

// ───────────────────────── Auswertung ─────────────────────────

const norm = h => String(h ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const TYPE_RX = { '44': /4\s*[x×]\s*4|norweg/, kieser: /kieser|kraft/ };
const WEEKDAY_RX = /^(mo|di|mi|do|fr|sa|so)\b/i;

/** Spaltenindizes aus der Kopfzeile ermitteln. */
function columns(header) {
  const h = header.map(norm);
  const find = rx => h.findIndex(x => rx.test(x));
  const cols = {
    kw: find(/^kw\b|^kalenderwoche/),
    start: find(/woche ab|wochenbeginn|^montag|^start/),
  };
  for (const [type, rx] of Object.entries(TYPE_RX)) {
    const of = h.map((x, i) => (rx.test(x) && !(type === 'kieser' && TYPE_RX['44'].test(x)) ? i : -1)).filter(i => i >= 0);
    cols[type] = {
      done: of.find(i => /erledigt|gemacht|ist\b/.test(h[i])) ?? -1,
      soll: of.find(i => /soll|ziel/.test(h[i])) ?? -1,
      quota: of.find(i => /quote|%/.test(h[i])) ?? -1,
      slots: of.filter(i => /#\s*\d|slot|termin|^\S+\s*\d$/.test(h[i]) && !/erledigt|gemacht|soll|ziel|quote|%/.test(h[i])),
    };
  }
  return cols;
}

/** Eintrag einer Slot-Zelle: Wochentag-Kürzel („So“) oder ✓; leer/0 → null. */
function slotLabel(v) {
  const t = String(v ?? '').trim();
  if (!t || t === '0' || /^(nein|false|falsch|-)$/i.test(t)) return null;
  const m = t.match(WEEKDAY_RX);
  return m ? m[1][0].toUpperCase() + m[1][1].toLowerCase() : '✓';
}

/**
 * Tabelle auswerten.
 * @param {string[][]} rows  geparste CSV (erste Zeile = Kopfzeile)
 * @param {Date|string} today  bestimmt die laufende ISO-Woche (Montag)
 * @returns {{found:boolean, reason?:string, weeks?:Array, current?:object|null, hasQuota?:object}}
 *   weeks[i] = { kw, start, '44': {done, soll, quota, slots[]}, kieser: {…} }
 */
export function analyzeSheet(rows, today = new Date()) {
  if (!rows || rows.length < 2) return { found: false, reason: 'Die Tabelle hat keine Datenzeilen.' };
  const cols = columns(rows[0]);
  const hasQuota = { '44': cols['44'].quota >= 0, kieser: cols.kieser.quota >= 0 };
  if (!hasQuota['44'] && !hasQuota.kieser) {
    return { found: false, reason: 'Keine Spalte „4×4 Quote kum.“ oder „Kieser Quote kum.“ in der Kopfzeile gefunden.' };
  }
  if (cols.start < 0 && cols.kw < 0) {
    return { found: false, reason: 'Keine Spalte „KW“ oder „Woche ab“ gefunden.' };
  }
  const cell = (r, i) => (i >= 0 ? r[i] : undefined);
  const weeks = [];
  for (const r of rows.slice(1)) {
    const start = cols.start >= 0 ? parseDateDE(r[cols.start]) : null;
    const kw = cols.kw >= 0 ? parseNumber(r[cols.kw]) : null;
    if (!start && kw == null) continue;
    const w = { kw, start: start ? weekStart(start) : null };
    for (const type of ['44', 'kieser']) {
      const c = cols[type];
      const slots = c.slots.map(i => slotLabel(r[i])).filter(Boolean);
      const done = parseNumber(cell(r, c.done));
      w[type] = {
        done: done ?? (c.slots.length ? slots.length : null),
        soll: parseNumber(cell(r, c.soll)) ?? PLAN.perWeek[type],
        quota: parseQuota(cell(r, c.quota)),
        slots,
      };
    }
    weeks.push(w);
  }
  if (!weeks.length) return { found: false, reason: 'Keine Wochenzeilen gefunden.' };

  // Laufende Woche: über „Woche ab“ (Montag); ohne diese Spalte über die KW-Nummer
  const ws = weekStart(today);
  let current = weeks.find(w => w.start === ws) || null;
  if (!current && cols.start < 0) {
    const kwNow = isoWeekNumber(ws);
    current = weeks.find(w => w.kw === kwNow) || null;
  }
  return { found: true, weeks, current, hasQuota };
}

/**
 * Zeitraum, über den „Quote kum.“ der laufenden Woche rechnet: von der ersten Woche mit Soll > 0
 * bis zur laufenden Woche (inklusive, mit vollem Soll dieser Woche).
 * @returns {{fromKw:number|null, toKw:number|null, weeks:number, done:number, soll:number}|null}
 */
export function quotaPeriod(analysis, type) {
  const cur = analysis?.current;
  if (!cur) return null;
  const upto = analysis.weeks.slice(0, analysis.weeks.indexOf(cur) + 1);
  const first = upto.findIndex(w => (w[type].soll ?? 0) > 0);
  if (first < 0) return null;
  const span = upto.slice(first);
  return {
    fromKw: span[0].kw,
    toKw: cur.kw,
    weeks: span.length,
    done: span.reduce((a, w) => a + (w[type].done ?? 0), 0),
    soll: span.reduce((a, w) => a + (w[type].soll ?? 0), 0),
  };
}

function isoWeekNumber(day) {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
}

// ───────────────────────── Laden mit Cache ─────────────────────────

/** Verständliche Meldung zu einem Ladefehler. */
function explain(err, status) {
  if (status === 401 || status === 403) return 'Kein Zugriff auf das Sheet. Ist es „für jeden mit dem Link lesbar“ freigegeben bzw. im Web veröffentlicht?';
  if (status === 404) return 'Sheet nicht gefunden (404). Stimmen ID und Tabellenblatt-Name in der URL?';
  if (status) return `Google antwortet mit Fehler ${status}.`;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'Keine Internetverbindung.';
  return 'Sheet nicht erreichbar (Netzwerk oder vom Browser blockiert/CORS).';
}

/**
 * CSV laden. Bei Fehlern wird der zuletzt erfolgreich geladene Stand geliefert
 * ({cached:true, error, fetchedAt}); gibt es keinen, wird der Fehler geworfen.
 */
export async function loadSheet(url, fetchImpl = globalThis.fetch, storage = globalThis.localStorage) {
  const chk = checkSheetUrl(url);
  if (!chk.ok) throw new Error(chk.error);
  let message;
  try {
    let res;
    try {
      res = await fetchImpl(url, { cache: 'no-store', redirect: 'follow', credentials: 'omit' });
    } catch {
      throw new Error(explain());
    }
    if (!res.ok) throw new Error(explain(null, res.status));
    const text = await res.text();
    if (/^\s*<(!doctype|html)/i.test(text)) {
      throw new Error('Google liefert eine Anmeldeseite statt CSV. Das Sheet ist nicht per Link lesbar freigegeben.');
    }
    const fetchedAt = new Date().toISOString();
    try { storage?.setItem(CACHE_KEY, JSON.stringify({ url, text, fetchedAt })); } catch { /* Speicher voll: egal */ }
    return { text, fetchedAt, cached: false };
  } catch (err) {
    message = err.message || String(err);
  }
  try {
    const c = JSON.parse(storage?.getItem(CACHE_KEY) || 'null');
    if (c && c.url === url && c.text) return { text: c.text, fetchedAt: c.fetchedAt, cached: true, error: message };
  } catch { /* defekter Cache */ }
  throw new Error(message);
}

/** Zuletzt geladenen Stand ohne Netz lesen (für den sofortigen Start). */
export function readSheetCache(url, storage = globalThis.localStorage) {
  try {
    const c = JSON.parse(storage?.getItem(CACHE_KEY) || 'null');
    return c && c.url === url && c.text ? { text: c.text, fetchedAt: c.fetchedAt, cached: true } : null;
  } catch { return null; }
}

export function clearSheetCache(storage = globalThis.localStorage) {
  try { storage?.removeItem(CACHE_KEY); } catch { /* egal */ }
}
