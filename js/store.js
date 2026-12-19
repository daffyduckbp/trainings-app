// Datenhaltung in localStorage (eine JSON-Struktur), Migration, Export/Import.
// Das Storage-Objekt ist injizierbar, damit die Logik in Node testbar bleibt.
import { uid, clamp, toDate } from './util.js';

const KEY = 'trainings-app.v2';
const ACTIVE_KEY = 'trainings-app.active';
const LEGACY_LOG = 'tlog';
const LEGACY_HRMAX = 'hrMax';
export const SCHEMA = 2;

export const DEFAULT_SETTINGS = Object.freeze({
  hrMax: 177,             // 220 − 43
  theme: 'auto',          // auto | dark | light
  sound: true,
  vibration: true,
  dashboardEnabled: false,
  csvUrl: '',             // Google-Sheet-URL (Quelle der Quote), nur im Browser gespeichert, nie exportiert
  writeUrl: '',           // Apps-Script-Web-App zum Eintragen ins Sheet, nur im Browser, nie exportiert
  writeToken: '',         // Schlüssel für die Web-App, nur im Browser, nie exportiert
});

const LOCAL_ONLY = ['csvUrl', 'writeUrl', 'writeToken'];

const empty = () => ({ schema: SCHEMA, settings: { ...DEFAULT_SETTINGS }, sessions: [], suggestion: null });

/** Einstellungen auf gültige Werte bringen (auch für importierte Dateien). */
export function sanitizeSettings(s = {}) {
  const out = { ...DEFAULT_SETTINGS };
  const hr = parseInt(s.hrMax, 10);
  if (Number.isFinite(hr)) out.hrMax = clamp(hr, 120, 230);
  if (['auto', 'dark', 'light'].includes(s.theme)) out.theme = s.theme;
  for (const k of ['sound', 'vibration', 'dashboardEnabled']) if (typeof s[k] === 'boolean') out[k] = s[k];
  for (const k of ['csvUrl', 'writeUrl']) {
    if (typeof s[k] === 'string' && (s[k] === '' || /^https:\/\//i.test(s[k].trim()))) out[k] = s[k].trim();
  }
  if (typeof s.writeToken === 'string') out.writeToken = s.writeToken.trim().slice(0, 200);
  return out;
}

/** Eine Einheit prüfen; ungültige Einträge werden beim Import verworfen. */
export function sanitizeSession(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.type !== '44' && s.type !== 'kieser') return null;
  const d = toDate(s.date);
  if (Number.isNaN(d.getTime())) return null;
  const out = { ...s, id: typeof s.id === 'string' && s.id ? s.id : uid(), date: d.toISOString() };
  if (out.note != null) out.note = String(out.note).slice(0, 500);
  return out;
}

/** Alte Einträge (Single-File-Version: Schlüssel 'tlog' und 'hrMax') übernehmen. */
export function migrateLegacy(storage) {
  const data = empty();
  try {
    const log = JSON.parse(storage.getItem(LEGACY_LOG) || '[]');
    if (Array.isArray(log)) {
      for (const e of log) {
        const s = sanitizeSession({
          type: e.type, date: e.date, legacy: true, completed: true,
          avgHr: e.avgHr || null, maxHr: e.maxHr || null,
        });
        if (s) data.sessions.push(s);
      }
    }
    const hr = JSON.parse(storage.getItem(LEGACY_HRMAX) || 'null');
    if (hr) data.settings = sanitizeSettings({ hrMax: hr });
  } catch { /* defekte Altdaten ignorieren */ }
  return data;
}

export function createStore(storage = globalThis.localStorage) {
  let data;
  const listeners = new Set();

  function load() {
    try {
      const raw = storage.getItem(KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        data = {
          ...empty(), ...parsed,
          settings: sanitizeSettings(parsed.settings),
          sessions: (parsed.sessions || []).map(sanitizeSession).filter(Boolean),
        };
        return;
      }
    } catch { /* fällt auf Migration zurück */ }
    data = migrateLegacy(storage);
    if (data.sessions.length || storage.getItem(LEGACY_HRMAX)) persist();
  }

  /** Schreiben; false, wenn der Speicher voll oder gesperrt ist. */
  function persist() {
    try { storage.setItem(KEY, JSON.stringify(data)); return true; }
    catch { return false; }
  }

  function commit() {
    const ok = persist();
    for (const fn of listeners) fn(data);
    return ok;
  }

  load();

  return {
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get settings() { return data.settings; },
    get suggestion() { return data.suggestion; },

    /** Einheiten, neueste zuerst. */
    sessions() { return [...data.sessions].sort((a, b) => b.date.localeCompare(a.date)); },

    updateSettings(patch) {
      data.settings = sanitizeSettings({ ...data.settings, ...patch });
      return commit();
    },

    addSession(s) {
      const clean = sanitizeSession(s);
      if (!clean) return false;
      data.sessions.push(clean);
      return commit();
    },

    removeSession(id) {
      data.sessions = data.sessions.filter(s => s.id !== id);
      if (data.suggestion?.sessionId === id) data.suggestion = null;
      return commit();
    },

    updateSession(id, patch) {
      data.sessions = data.sessions.map(s => (s.id === id ? { ...s, ...patch } : s));
      return commit();
    },

    setSuggestion(sug) { data.suggestion = sug; return commit(); },

    /** Komplettes Backup als JSON-Text (ohne Sheet-URLs und Schlüssel: die bleiben im Browser). */
    exportJSON() {
      const settings = { ...data.settings };
      for (const k of LOCAL_ONLY) delete settings[k];
      return JSON.stringify({ app: 'trainings-app', exportedAt: new Date().toISOString(), ...data, settings }, null, 2);
    },

    /**
     * Backup einlesen. Einheiten werden per ID zusammengeführt (keine Duplikate),
     * die Einstellungen aus der Datei übernommen.
     * @returns {{ added: number, skipped: number }}
     */
    importJSON(text) {
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error('Die Datei ist kein gültiges JSON.'); }
      if (!parsed || !Array.isArray(parsed.sessions)) throw new Error('Die Datei enthält keine Trainingsdaten.');
      const ids = new Set(data.sessions.map(s => s.id));
      let added = 0, skipped = 0;
      for (const raw of parsed.sessions) {
        const s = sanitizeSession(raw);
        if (!s || ids.has(s.id)) { skipped++; continue; }
        data.sessions.push(s); ids.add(s.id); added++;
      }
      if (parsed.settings) {
        const rest = { ...parsed.settings };
        for (const k of LOCAL_ONLY) delete rest[k]; // Sheet-URLs und Schlüssel nie aus Dateien übernehmen
        data.settings = sanitizeSettings({ ...data.settings, ...rest });
      }
      if (!commit()) throw new Error('Speichern fehlgeschlagen (Speicher voll?).');
      return { added, skipped };
    },

    /** Alles löschen, auch Altdaten und eine unterbrochene Einheit. */
    clearAll() {
      data = empty();
      for (const k of [KEY, ACTIVE_KEY, LEGACY_LOG, LEGACY_HRMAX]) { try { storage.removeItem(k); } catch { /* egal */ } }
      return commit();
    },

    // Unterbrochene Einheit (Schutz gegen versehentliches Neuladen)
    saveActive(snap) { try { storage.setItem(ACTIVE_KEY, JSON.stringify(snap)); } catch { /* egal */ } },
    loadActive() { try { return JSON.parse(storage.getItem(ACTIVE_KEY) || 'null'); } catch { return null; } },
    clearActive() { try { storage.removeItem(ACTIVE_KEY); } catch { /* egal */ } },
  };
}

/** Minimaler Speicher im Arbeitsspeicher (Tests, oder wenn localStorage gesperrt ist). */
export function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); },
  };
}
