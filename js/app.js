// Einstiegspunkt: Zustand, Aktionen, Ereignisse, Service Worker.
import { createStore, memoryStorage } from './store.js';
import { HeartRateMonitor } from './ble.js';
import { WorkoutSession, PHASES } from './session.js';
import { evaluate } from './adaptive.js';
import { ScreenAwake, cue, unlockAudio } from './feedback.js';
import { loadSheet, clearSheetCache, readSheetCache, parseCSV, analyzeSheet, checkSheetUrl } from './dashboard.js';
import { syncPending, checkWriteUrl, pendingSessions } from './sheetsync.js';
import { attachChartTooltips } from './charts.js';
import { localDay, toDate } from './util.js';
import * as ui from './ui.js';

const VERSION = '2.2.0';
const TABS = ['44', 'kieser', 'log', 'dash', 'settings'];

// ── Infrastruktur ──
function safeStorage() {
  try { localStorage.setItem('__t', '1'); localStorage.removeItem('__t'); return localStorage; }
  catch { return memoryStorage(); } // z. B. privater Modus mit gesperrtem Speicher
}
const store = createStore(safeStorage());
const hrm = new HeartRateMonitor();
const awake = new ScreenAwake();
const session = new WorkoutSession({ getHr: () => hrm.currentHr() });

const state = {
  tab: '44',
  logView: 'list',
  arm: null,           // aktive 2-Schritt-Bestätigung: 'stop' | 'clear' | 'del:<id>'
  hfEditing: false,
  expanded: null,
  addOpen: false,
  kieserDate: null,
  kieserNote: '',
  lastRecord: null,
  lastSaved: false,
  resumeSnap: null,
  bleError: null,
  sheet: { status: 'off' },   // Google Sheet: off | loading | ok | error (+ analysis, fetchedAt, cached, error)
  sync: { running: false, error: null, at: null }, // Eintragen ins Sheet über Apps Script
  installPrompt: null,
  updateReady: false,
  persisted: false,
  version: VERSION,
  get sessionState() { return session.state; },
};
const ctx = { store, hrm, session, state };

// ── Darstellung ──
function render() {
  ui.renderTabs(ctx);
  ui.renderHeader(ctx);
  switch (state.tab) {
    case '44':
      ui.renderConn(ctx); ui.renderHfmax(ctx); ui.renderLive(ctx);
      ui.renderCtrl(ctx); ui.renderAfter(ctx); ui.renderProto(ctx);
      break;
    case 'kieser': ui.renderKieser(ctx); break;
    case 'log': ui.renderLog(ctx); break;
    case 'dash': ui.renderDash(ctx); break;
    case 'settings': ui.renderSettings(ctx); break;
  }
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function applyTheme() {
  const t = store.settings.theme;
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  requestAnimationFrame(() => {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
  });
}

// 2-Schritt-Bestätigung: Löschen einzelner Einträge entschärft sich nach 4 s von selbst
let armTimer;
function arm(key) {
  state.arm = key;
  clearTimeout(armTimer);
  if (key.startsWith('del:')) armTimer = setTimeout(() => { state.arm = null; render(); }, 4000);
  render();
}

async function requestPersist() {
  try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch { /* egal */ }
  try { state.persisted = await navigator.storage?.persisted?.() ?? false; } catch { /* egal */ }
}

// ── Training ──
function saveRecord() {
  const hrMax = store.settings.hrMax;
  const rec = session.summarize(hrMax);
  state.lastRecord = rec;
  if (rec.durationSec < 60) { state.lastSaved = false; return; } // versehentlicher Start
  // Adaptive Prüfung nur mit echten HF-Daten
  if (!rec.withoutStrap) {
    const previous = store.sessions().find(s => s.type === '44' && s.intervals?.some(Boolean) && !s.withoutStrap) || null;
    const res = evaluate({ intervals: rec.intervals.filter(Boolean), peakHr: rec.maxHr, hrMax, previous });
    if (res.suggest) {
      rec.suggestion = { value: res.value, reasons: res.reasons };
      store.setSuggestion({ value: res.value, reasons: res.reasons, sessionId: rec.id, from: hrMax, at: rec.date });
    }
  }
  state.lastSaved = store.addSession(rec);
  if (!state.lastSaved) toast('Speichern fehlgeschlagen – Speicher voll?');
  requestPersist();
  if (state.lastSaved) pushToSheet();
}

function endSession({ save }) {
  awake.disable();
  store.clearActive();
  state.arm = null;
  if (save) {
    session.stop(); // letzte Sekunden noch erfassen, dann Zusammenfassung zeigen
    saveRecord();
  } else {
    state.lastRecord = null;
    state.lastSaved = false;
    session.reset();
  }
}

session.addEventListener('tick', () => {
  ui.updateLive(ctx);
  if (session.hrBySecond.length % 5 === 0) store.saveActive(session.snapshot());
});
session.addEventListener('phase', e => {
  const { idx, prev } = e.detail;
  if (prev >= 0) cue(PHASES[idx].kind === 'work' ? 'work' : 'easy', store.settings);
  ui.renderLive(ctx);
});
session.addEventListener('countdown', e => {
  if (e.detail.secondsLeft <= 3) cue('tick', { ...store.settings, vibration: false });
});
session.addEventListener('finish', () => {
  cue('done', store.settings);
  awake.disable();
  store.clearActive();
  saveRecord();
  render();
});

hrm.addEventListener('hr', () => ui.updateLive(ctx));
hrm.addEventListener('status', () => {
  if (hrm.status === 'connected') state.bleError = null;
  if (state.tab === '44') { ui.renderConn(ctx); ui.renderCtrl(ctx); ui.updateLive(ctx); }
});

// ── Aktionen (data-action) ──
const actions = {
  tab: el => setTab(el.dataset.tab),

  async connect() {
    state.bleError = null;
    try { await hrm.connect(); }
    catch (err) {
      // Abbruch im Auswahldialog ist kein Fehler
      if (err?.name !== 'NotFoundError') state.bleError = `${err.message || err}. Läuft noch Polar Beat/Flow? Der H10 erlaubt nur eine Verbindung.`;
      ui.renderConn(ctx);
    }
  },
  reconnect: () => hrm.reconnect(),
  disconnect: () => hrm.disconnect(),

  editHf() {
    state.hfEditing = true; ui.renderHfmax(ctx);
    const inp = document.getElementById('hfInput'); inp?.focus(); inp?.select();
  },
  commitHf() {
    if (!state.hfEditing) return; // Klick auf OK und Fokusverlust lösen beide aus
    const v = parseInt(document.getElementById('hfInput')?.value, 10);
    if (v >= 120 && v <= 230) store.updateSettings({ hrMax: v });
    else toast('HFmax muss zwischen 120 und 230 liegen');
    state.hfEditing = false; render();
  },

  start: () => startSession(false),
  startNoStrap: () => startSession(true),
  pause() { session.pause(); store.saveActive(session.snapshot()); awake.disable(); render(); },
  resume() { unlockAudio(); session.resume(); awake.enable(); render(); },
  armStop() { arm('stop'); },
  disarm() { state.arm = null; render(); },
  stopSave() { endSession({ save: true }); render(); },
  stopDiscard() { endSession({ save: false }); toast('Einheit verworfen'); render(); },
  closeSummary() { session.reset(); state.lastRecord = null; render(); },

  acceptSuggestion() {
    const sug = store.suggestion;
    if (!sug) return;
    store.updateSettings({ hrMax: sug.value });
    if (sug.sessionId) store.updateSession(sug.sessionId, { suggestionAccepted: true });
    store.setSuggestion(null);
    toast(`HFmax auf ${sug.value} bpm gesetzt`);
    render();
  },
  dismissSuggestion() { store.setSuggestion(null); render(); },

  resumeSnap() {
    session.restore(state.resumeSnap);
    state.resumeSnap = null;
    toast('Fortgesetzt – tippe WEITER, wenn du bereit bist');
    render();
  },
  discardSnap() { store.clearActive(); state.resumeSnap = null; render(); },

  addKieser() {
    const day = state.kieserDate || localDay();
    // Heute: aktuelle Uhrzeit; Nachtrag: 12:00 Uhr lokal (kein Datumsversatz durch Zeitzonen)
    const date = day === localDay() ? new Date() : new Date(toDate(day).setHours(12));
    store.addSession({ type: 'kieser', date: date.toISOString(), note: state.kieserNote.trim() || undefined, completed: true });
    state.kieserNote = '';
    requestPersist();
    toast('Kieser eingetragen ✓');
    render();
    pushToSheet();
  },

  arm: el => {
    const key = el.dataset.key;
    if (state.arm === key && key.startsWith('del:')) {
      store.removeSession(key.slice(4));
      state.arm = null;
      toast('Eintrag gelöscht');
      render();
    } else arm(key);
  },

  logView: el => { state.logView = el.dataset.view; render(); },
  toggleExpand: el => { state.expanded = state.expanded === el.dataset.id ? null : el.dataset.id; render(); },
  toggleAdd: (el, e) => { e.preventDefault(); state.addOpen = !state.addOpen; render(); },
  addManual() {
    const type = document.getElementById('addType').value;
    const day = document.getElementById('addDate').value;
    const note = document.getElementById('addNote').value.trim();
    if (!day || day > localDay()) { toast('Bitte ein gültiges Datum wählen'); return; }
    store.addSession({ type, date: new Date(toDate(day).setHours(12)).toISOString(), note: note || undefined, manual: true, completed: true });
    state.addOpen = false;
    toast('Eingetragen ✓');
    render();
    pushToSheet();
  },

  theme: el => { store.updateSettings({ theme: el.dataset.theme }); applyTheme(); render(); },
  testCue() { unlockAudio(); cue('work', store.settings); },

  export() {
    const blob = new Blob([store.exportJSON()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `training-backup-${localDay()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  clearAll() {
    store.clearAll();
    clearSheetCache();
    state.arm = null; state.lastRecord = null; state.sheet = { status: 'off' };
    applyTheme();
    toast('Alle Daten gelöscht');
    render();
  },

  loadSheet: () => refreshSheet(),
  syncSheet: () => pushToSheet({ verbose: true }),

  async install() {
    const p = state.installPrompt;
    if (!p) return;
    p.prompt();
    await p.userChoice.catch(() => null);
    state.installPrompt = null;
    render();
  },

  applyUpdate() {
    navigator.serviceWorker?.getRegistration().then(reg => reg?.waiting?.postMessage('skipWaiting'));
  },
};

// Eingabefelder (data-change / data-input)
const changes = {
  kieserDate: el => { state.kieserDate = el.value || null; render(); },
  hrMax: el => {
    const v = parseInt(el.value, 10);
    if (v >= 120 && v <= 230) { store.updateSettings({ hrMax: v }); toast(`HFmax ${v} bpm gespeichert`); }
    else toast('HFmax muss zwischen 120 und 230 liegen');
    render();
  },
  toggle: el => { store.updateSettings({ [el.dataset.key]: el.checked }); render(); },
  csvUrl: el => {
    const v = el.value.trim();
    if (v) {
      const chk = checkSheetUrl(v);
      if (!chk.ok) { state.sheetUrlError = chk.error; render(); return; }
    }
    state.sheetUrlError = null;
    if (v === store.settings.csvUrl) { render(); return; }
    store.updateSettings({ csvUrl: v });
    clearSheetCache();
    state.sheet = { status: 'off' };
    toast(v ? 'URL gespeichert – lade Sheet …' : 'URL entfernt – keine Quote mehr');
    refreshSheet();
  },
  writeUrl: el => {
    const v = el.value.trim();
    if (v) {
      const chk = checkWriteUrl(v);
      if (!chk.ok) { state.writeUrlError = chk.error; render(); return; }
    }
    state.writeUrlError = null;
    if (v !== store.settings.writeUrl) { store.updateSettings({ writeUrl: v }); toast(v ? 'Eintragen-URL gespeichert' : 'Eintragen ins Sheet aus'); }
    render();
    pushToSheet({ verbose: true });
  },
  writeToken: el => {
    store.updateSettings({ writeToken: el.value });
    toast('Schlüssel gespeichert');
    render();
    pushToSheet({ verbose: true });
  },
  async import(el) {
    const file = el.files?.[0];
    if (!file) return;
    try {
      const { added, skipped } = store.importJSON(await file.text());
      applyTheme();
      toast(`${added} Einheiten importiert${skipped ? `, ${skipped} übersprungen` : ''}`);
    } catch (err) { toast(err.message); }
    el.value = '';
    render();
  },
};

async function startSession(withoutStrap) {
  unlockAudio(); // Audio muss aus einer Nutzeraktion heraus entsperrt werden
  state.lastRecord = null;
  state.resumeSnap = null;
  store.clearActive();
  session.start({ withoutStrap });
  await awake.enable();
  render();
}

/** Geladene CSV auswerten und als Sheet-Zustand übernehmen. */
function applySheet(r) {
  state.sheet = { status: 'ok', ...r, analysis: analyzeSheet(parseCSV(r.text)) };
}

/** Google Sheet (Quelle der Quote) neu laden; bei Fehlern bleibt der letzte Stand aus dem Cache. */
async function refreshSheet() {
  const url = store.settings.csvUrl;
  if (!url) { state.sheet = { status: 'off' }; render(); return; }
  if (state.sheet.loading) return;
  state.sheet = { ...state.sheet, loading: true, status: state.sheet.status === 'off' ? 'loading' : state.sheet.status };
  render();
  try {
    applySheet(await loadSheet(url));
  } catch (err) {
    state.sheet = { status: 'error', error: err.message || String(err) };
  }
  state.sheetLoadedAt = Date.now();
  render();
}

/**
 * Offene Einheiten ins Sheet eintragen; danach die Quote neu laden.
 * verbose: auch Erfolg/„nichts zu tun“ als Meldung zeigen.
 */
async function pushToSheet({ verbose = false } = {}) {
  const { writeUrl, writeToken } = store.settings;
  if (!writeUrl || !writeToken || state.sync.running) return;
  if (!pendingSessions(store.sessions()).length) { if (verbose) toast('Alles schon im Sheet ✓'); return; }
  state.sync = { ...state.sync, running: true };
  render();
  const r = await syncPending(store);
  state.sync = { running: false, error: r.error, at: new Date().toISOString() };
  if (r.error) toast(`Nicht ins Sheet eingetragen: ${r.error}`);
  else if (r.sent) toast(`${r.sent === 1 ? 'Einheit' : `${r.sent} Einheiten`} ins Sheet eingetragen ✓`);
  render();
  if (r.sent) { state.sheetLoadedAt = 0; setTimeout(refreshSheet, 1500); } // Google braucht einen Moment für die CSV
}

function setTab(t) {
  if (!TABS.includes(t)) t = '44';
  state.tab = t;
  state.arm = state.arm === 'stop' ? 'stop' : null;
  try { history.replaceState(null, '', `#${t}`); } catch { /* egal */ }
  render();
  window.scrollTo(0, 0);
}

// ── Ereignis-Verteilung ──
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (fn) fn(el, e);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset?.keyaction) actions[e.target.dataset.keyaction]?.(e.target, e);
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"][data-action]')) {
    e.preventDefault(); actions[e.target.dataset.action]?.(e.target, e);
  }
});
document.addEventListener('change', e => {
  const fn = changes[e.target.dataset?.change];
  if (fn) fn(e.target, e);
});
document.addEventListener('input', e => {
  if (e.target.dataset?.input === 'kieserNote') state.kieserNote = e.target.value;
});
document.addEventListener('focusout', e => {
  if (e.target.id === 'hfInput' && state.hfEditing) setTimeout(() => state.hfEditing && actions.commitHf(), 150);
});
// Beim Verlassen der Seite laufende Einheit sichern
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && ['running', 'paused'].includes(session.state)) store.saveActive(session.snapshot());
  if (document.visibilityState === 'visible') { session.tick(); render(); }
});
window.addEventListener('beforeunload', e => {
  if (session.state === 'running') { store.saveActive(session.snapshot()); e.preventDefault(); }
});
window.addEventListener('hashchange', () => setTab(location.hash.slice(1)));
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); state.installPrompt = e; if (state.tab === 'settings') render(); });
window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', applyTheme);

// ── Service Worker ──
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      const markReady = () => { state.updateReady = true; ui.renderHeader(ctx); };
      if (reg.waiting && navigator.serviceWorker.controller) markReady();
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) markReady();
        });
      });
      // Nach Bestätigung übernimmt der neue Worker → einmal neu laden
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!reloaded && state.updateReady) { reloaded = true; location.reload(); }
      });
    } catch (err) { console.warn('Service Worker nicht registriert:', err); }
  });
}

// ── Start ──
(function init() {
  applyTheme();
  const hash = location.hash.slice(1);
  if (TABS.includes(hash)) state.tab = hash;
  const snap = store.loadActive();
  if (snap && ['running', 'paused'].includes(snap.state) && Date.now() - snap.savedAt < 3 * 3600e3) state.resumeSnap = snap;
  else if (snap) store.clearActive();
  attachChartTooltips(document.getElementById('app'));
  requestPersist().then(() => { if (state.tab === 'settings') render(); });
  // Sheet: sofort den letzten Stand aus dem Cache zeigen, dann im Hintergrund aktualisieren
  const cached = store.settings.csvUrl && readSheetCache(store.settings.csvUrl);
  if (cached) applySheet(cached);
  render();
  refreshSheet();
  pushToSheet();
})();

// Beim Zurückkehren in die App das Sheet aktualisieren (höchstens alle 2 Minuten, nie im Training)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || session.state === 'running') return;
  if (Date.now() - (state.sheetLoadedAt || 0) > 120e3) refreshSheet();
  pushToSheet();
});
window.addEventListener('online', () => pushToSheet());
