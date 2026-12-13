// Kleine Hilfsfunktionen ohne Browser-Abhängigkeit (auch in Node testbar).

/** Zweistellig mit führender Null. */
export const pad2 = n => String(n).padStart(2, '0');

/** Sekunden als mm:ss. */
export const fmtTime = s => {
  const v = Math.max(0, Math.round(s));
  return `${pad2(Math.floor(v / 60))}:${pad2(v % 60)}`;
};

/**
 * Wandelt Date, 'YYYY-MM-DD' (lokaler Tag) oder ISO-Zeitstempel in ein Date.
 * Reine Tagesangaben werden als lokale Mitternacht gelesen, nicht als UTC.
 */
export function toDate(x) {
  if (x instanceof Date) return new Date(x.getTime());
  if (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)) {
    const [y, m, d] = x.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(x);
}

/**
 * Lokaler Kalendertag als 'YYYY-MM-DD'.
 * Bewusst NICHT toISOString(): Das rechnet in UTC und verschiebt in Deutschland
 * Zeiten kurz nach Mitternacht auf den Vortag (Fehler der alten Version).
 */
export function localDay(x = new Date()) {
  const d = toDate(x);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Tag + n Tage, als 'YYYY-MM-DD'. */
export function addDays(day, n) {
  const d = toDate(day);
  d.setDate(d.getDate() + n);
  return localDay(d);
}

/** Differenz in Kalendertagen (b − a), robust gegen Sommerzeit. */
export function dayDiff(a, b) {
  const da = toDate(localDay(a)), db = toDate(localDay(b));
  return Math.round((Date.UTC(db.getFullYear(), db.getMonth(), db.getDate())
    - Date.UTC(da.getFullYear(), da.getMonth(), da.getDate())) / 864e5);
}

/** HTML-Sonderzeichen maskieren (Notizen, importierte Daten, CSV-Inhalte). */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Eindeutige ID, mit Fallback für ältere Browser. */
export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** Mittelwert einer Zahlenliste (null-Werte werden ignoriert). */
export function mean(values) {
  const v = values.filter(x => x != null && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** Kurzes deutsches Datum, z. B. 'Mo 7.12.' */
export function fmtDayShort(x) {
  const d = toDate(x);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`;
}
