// Unit-Tests ohne Framework: node tests/run.js
import assert from 'node:assert/strict';
import { parseHeartRate } from '../js/ble.js';
import { analyzeInterval, evaluate, recoveryHr, sessionMostlyAbove, zoneBounds } from '../js/adaptive.js';
import { PHASES, TOTAL, LAST_WORK_END, phaseAt, WorkoutSession, downsample } from '../js/session.js';
import { isoWeek, weekStart, planWeeks, quota, restViolations, wouldViolateRest, PLAN } from '../js/plan.js';
import { createStore, memoryStorage, sanitizeSettings } from '../js/store.js';
import { parseCSV, analyzeSheet, quotaPeriod, parseNumber, parseQuota, parseDateDE, checkSheetUrl, loadSheet, readSheetCache } from '../js/dashboard.js';
import { localDay, dayDiff, esc, fmtTime } from '../js/util.js';
import { checkWriteUrl, sessionPayload, sendSession, syncPending, pendingSessions } from '../js/sheetsync.js';

// Tests werden gesammelt und am Ende nacheinander ausgeführt (auch asynchrone).
let passed = 0, failed = 0;
const queue = [];
const test = (name, fn) => queue.push({ name, fn });
const group = name => queue.push({ group: name });
const dv = bytes => new DataView(Uint8Array.from(bytes).buffer);

// ───────────────────────── HF-Parsing ─────────────────────────
group('parseHeartRate');
test('8-Bit-Wert (Flag-Bit 0 = 0)', () => {
  assert.equal(parseHeartRate(dv([0x00, 72])).hr, 72);
});
test('16-Bit-Wert little endian (Flag-Bit 0 = 1)', () => {
  assert.equal(parseHeartRate(dv([0x01, 0xa0, 0x00])).hr, 160);
  assert.equal(parseHeartRate(dv([0x01, 0x2c, 0x01])).raw, 300);
});
test('Werte außerhalb 30–250 werden verworfen (hr = null)', () => {
  assert.equal(parseHeartRate(dv([0x00, 0])).hr, null);
  assert.equal(parseHeartRate(dv([0x00, 29])).hr, null);
  assert.equal(parseHeartRate(dv([0x00, 30])).hr, 30);
  assert.equal(parseHeartRate(dv([0x00, 250])).hr, 250);
  assert.equal(parseHeartRate(dv([0x00, 251])).hr, null);
  assert.equal(parseHeartRate(dv([0x01, 0x2c, 0x01])).hr, null); // 300
});
test('zu kurze Pakete → null', () => {
  assert.equal(parseHeartRate(dv([0x00])), null);
  assert.equal(parseHeartRate(dv([0x01, 0x50])), null); // 16 Bit angekündigt, 1 Byte da
  assert.equal(parseHeartRate(null), null);
});
test('Hautkontakt: nicht unterstützt / kein Kontakt / Kontakt', () => {
  assert.equal(parseHeartRate(dv([0x00, 80])).contact, null);
  assert.equal(parseHeartRate(dv([0x04, 80])).contact, false);
  assert.equal(parseHeartRate(dv([0x06, 80])).contact, true);
});
test('RR-Intervalle (Bit 4), in ms', () => {
  // H10-typisch: Flags 0x16 = Kontakt + RR, HF 8 Bit, RR 1024 → 1000 ms, 768 → 750 ms
  const m = parseHeartRate(dv([0x16, 60, 0x00, 0x04, 0x00, 0x03]));
  assert.equal(m.hr, 60);
  assert.deepEqual(m.rr, [1000, 750]);
});
test('Energy Expended (Bit 3) wird vor RR übersprungen, auch mit 16-Bit-HF', () => {
  const m = parseHeartRate(dv([0x19, 0x96, 0x00, 0xff, 0xff, 0x00, 0x02]));
  assert.equal(m.hr, 150);
  assert.deepEqual(m.rr, [500]);
});

// ───────────────────────── Adaptiv ─────────────────────────
group('adaptive');
const HRMAX = 177; // Zone 85–95 % = 150–168
const fill = (n, v) => Array(n).fill(v);
const iv = (above, inZone, below = 0, hi = 172, mid = 160, lo = 140) =>
  analyzeInterval([...fill(above, hi), ...fill(inZone, mid), ...fill(below, lo)], HRMAX, 240);

test('Zonengrenzen für HFmax 177', () => {
  assert.deepEqual(zoneBounds(HRMAX), { min: 150, max: 168 });
});
test('analyzeInterval zählt Sekunden in/über/unter Zone', () => {
  const r = analyzeInterval([...fill(100, 170), ...fill(100, 160), ...fill(40, 140)], HRMAX, 240);
  assert.deepEqual([r.above, r.inZone, r.below, r.n], [100, 100, 40, 240]);
  assert.equal(r.max, 170);
  assert.equal(r.avg, Math.round((100 * 170 + 100 * 160 + 40 * 140) / 240));
  assert.equal(r.mostlyAbove, false); // 100 von 240 ist keine Mehrheit
});
test('Grenzwerte: 168 ist noch in der Zone, 169 darüber, 150 drin, 149 darunter', () => {
  const r = analyzeInterval([168, 169, 150, 149], HRMAX, 4);
  assert.deepEqual([r.inZone, r.above, r.below], [2, 1, 1]);
});
test('mehrheitlich über 95 % = mehr als die Hälfte der gemessenen Sekunden', () => {
  assert.equal(iv(121, 119).mostlyAbove, true);
  assert.equal(iv(120, 120).mostlyAbove, false);
});
test('Intervall mit < 50 % Messabdeckung ist nicht auswertbar', () => {
  const r = analyzeInterval([...fill(100, 175), ...fill(140, null)], HRMAX, 240);
  assert.equal(r.valid, false);
  assert.equal(r.mostlyAbove, false);
});
test('kein Vorschlag bei 2 von 4 Intervallen über der Zone', () => {
  const res = evaluate({ intervals: [iv(200, 40), iv(200, 40), iv(0, 240), iv(0, 240)], peakHr: 172, hrMax: HRMAX });
  assert.equal(res.suggest, false);
});
test('Vorschlag bei ≥ 3 von 4 Intervallen mehrheitlich über 95 %', () => {
  const res = evaluate({ intervals: [iv(200, 40), iv(200, 40), iv(200, 40), iv(0, 240)], peakHr: 172, hrMax: HRMAX });
  assert.equal(res.suggest, true);
  assert.ok(res.reasons.includes('intervals'));
  assert.ok(res.value > HRMAX && res.value <= HRMAX + 5, `Wert ${res.value}`);
});
test('Vorschlag ist auf +5 bpm begrenzt, wenn keine HF über HFmax lag', () => {
  const res = evaluate({ intervals: [iv(240, 0), iv(240, 0), iv(240, 0), iv(240, 0)], peakHr: 172, hrMax: HRMAX });
  assert.equal(res.value, HRMAX + 5);
});
test('Vorschlag zielt auf Ø-Intervall-HF = 90 % (kleiner Schritt)', () => {
  // Ø 162 → 162 / 0,9 = 180 → +3
  const ivs = [0, 1, 2, 3].map(() => analyzeInterval(fill(240, 162), 175, 240));
  // 162 liegt bei HFmax 175 in der Zone (149–166) → keine Regel greift
  assert.equal(evaluate({ intervals: ivs, peakHr: 162, hrMax: 175 }).suggest, false);
  const ivs2 = [0, 1, 2, 3].map(() => analyzeInterval(fill(240, 168), 176, 240)); // Zone 150–167
  const res = evaluate({ intervals: ivs2, peakHr: 168, hrMax: 176 });
  assert.equal(res.value, Math.min(Math.ceil(168 / 0.9), 181));
});
test('Vorschlag bei gemessener HF über HFmax = gemessener Spitzenwert', () => {
  const res = evaluate({ intervals: [iv(0, 240), iv(0, 240), iv(0, 240), iv(0, 240)], peakHr: 184, hrMax: HRMAX });
  assert.deepEqual(res.reasons, ['peak']);
  assert.equal(res.value, 184);
});
test('HF genau gleich HFmax löst nichts aus', () => {
  assert.equal(evaluate({ intervals: [], peakHr: HRMAX, hrMax: HRMAX }).suggest, false);
});
test('zwei aufeinanderfolgende Einheiten insgesamt mehrheitlich über 95 %', () => {
  const cur = [iv(240, 0), iv(240, 0), iv(100, 140), iv(100, 140)]; // nur 2 von 4 Intervallen, Summe 680/960
  assert.equal(sessionMostlyAbove(cur), true);
  assert.equal(evaluate({ intervals: cur, peakHr: 172, hrMax: HRMAX }).suggest, false); // ohne Vorgänger
  const prev = { hrMaxUsed: HRMAX, intervals: cur };
  const res = evaluate({ intervals: cur, peakHr: 172, hrMax: HRMAX, previous: prev });
  assert.deepEqual(res.reasons, ['consecutive']);
  assert.equal(res.suggest, true);
});
test('Vorgänger mit niedrigerem HFmax zählt nicht (bereits angepasst)', () => {
  const cur = [iv(240, 0), iv(240, 0), iv(100, 140), iv(100, 140)];
  const res = evaluate({ intervals: cur, peakHr: 172, hrMax: HRMAX, previous: { hrMaxUsed: 172, intervals: cur } });
  assert.equal(res.suggest, false);
});
test('Vorgänger nicht über der Zone → kein Vorschlag', () => {
  const cur = [iv(240, 0), iv(240, 0), iv(100, 140), iv(100, 140)];
  const prev = { hrMaxUsed: HRMAX, intervals: [iv(0, 240), iv(0, 240), iv(0, 240), iv(0, 240)] };
  assert.equal(evaluate({ intervals: cur, peakHr: 172, hrMax: HRMAX, previous: prev }).suggest, false);
});
test('Erholungs-HF: Abfall in 60 s mit 3-s-Mittel', () => {
  const v = [...fill(100, 170), ...fill(60, 150), ...fill(10, 120)];
  // Intervallende bei s=100: Mittel s97–99 = 170; 60 s später: Mittel s157–159 = 150
  assert.deepEqual(recoveryHr(v, 100), { start: 170, end: 150, drop: 20 });
  assert.equal(recoveryHr(v.slice(0, 150), 100), null); // zu früh abgebrochen
  assert.equal(recoveryHr([...fill(100, null), ...fill(70, 150)], 100), null); // keine Messung am Ende
});

// ───────────────────────── Timer ─────────────────────────
group('session');
test('Protokoll: 10 + 4×4 + 3×3 + 3 = 38 min', () => {
  assert.equal(TOTAL, 38 * 60);
  assert.equal(PHASES.filter(p => p.kind === 'work').length, 4);
  assert.equal(LAST_WORK_END, 600 + 4 * 240 + 3 * 180);
});
test('phaseAt', () => {
  assert.equal(phaseAt(0).phase.kind, 'warmup');
  assert.equal(phaseAt(599).remaining, 1);
  assert.equal(phaseAt(600).phase.name, 'Intervall 1');
  assert.equal(phaseAt(840).phase.kind, 'rest');
  assert.equal(phaseAt(TOTAL + 50).phase.kind, 'cool');
  assert.equal(phaseAt(TOTAL).remaining, 0);
});
test('Timer zeichnet je Sekunde einen Wert auf, Pause zählt nicht', () => {
  let now = 1_000_000;
  let hr = 120;
  const s = new WorkoutSession({ clock: () => now, getHr: () => hr });
  s.start();
  now += 10_000; s.tick();
  assert.equal(s.hrBySecond.length, 10);
  s.pause();
  now += 60_000; // Pause
  s.resume();
  hr = null; now += 5_500; s.tick();
  assert.equal(s.elapsed, 15);
  assert.deepEqual(s.hrBySecond.slice(8), [120, 120, null, null, null, null, null]);
  s.reset();
});
test('kompletter Durchlauf: finish-Event, 4 Intervalle, Erholung', () => {
  let now = 0;
  const s = new WorkoutSession({ clock: () => now, getHr: () => (phaseAt(s.elapsed - 1).phase.kind === 'work' ? 171 : 130) });
  let finished = false, phases = 0;
  s.addEventListener('finish', () => { finished = true; });
  s.addEventListener('phase', () => { phases++; });
  s.start();
  for (let t = 1; t <= TOTAL; t++) { now = t * 1000; s.tick(); }
  assert.equal(finished, true);
  assert.equal(s.state, 'finished');
  assert.equal(phases, PHASES.length);
  const rec = s.summarize(HRMAX, new Date('2026-12-10T18:00:00'));
  assert.equal(rec.completed, true);
  assert.equal(rec.intervals.length, 4);
  assert.ok(rec.intervals.every(i => i.mostlyAbove));
  assert.equal(rec.recovery.drop, 41);
  assert.equal(rec.maxHr, 171);
  assert.equal(rec.trace.length, TOTAL / 5);
});
test('abgebrochene Einheit: nicht vollständig, fehlende Intervalle = null', () => {
  let now = 0;
  const s = new WorkoutSession({ clock: () => now, getHr: () => 160 });
  s.start();
  now = 1100 * 1000; s.stop(); // in Intervall 2 (1020–1260 s)
  const rec = s.summarize(HRMAX);
  assert.equal(rec.completed, false);
  assert.equal(rec.intervalsDone, 1);
  assert.equal(rec.intervals[1], null);
});
test('Wiederaufnahme nach Neuladen: Zeit dazwischen gilt als Pause', () => {
  let now = 0;
  const a = new WorkoutSession({ clock: () => now, getHr: () => 140 });
  a.start(); now = 100_000; a.tick();
  const snap = JSON.parse(JSON.stringify(a.snapshot()));
  a.reset();
  now = 400_000; // 5 Minuten später neu geladen
  const b = new WorkoutSession({ clock: () => now, getHr: () => 141 });
  b.restore(snap);
  assert.equal(b.state, 'paused');
  assert.equal(b.elapsed, 100);
  b.resume(); now += 3000; b.tick();
  assert.equal(b.elapsed, 103);
  assert.equal(b.hrBySecond.length, 103);
  b.reset();
});
test('downsample', () => {
  assert.deepEqual(downsample([1, 2, 3, null, 5, 6], 2), [2, 3, 6]);
});

// ───────────────────────── Plan & Quote ─────────────────────────
group('plan');
const mk = (type, day, extra = {}) => ({ id: `${type}-${day}-${Math.random()}`, type, date: new Date(`${day}T18:00:00`).toISOString(), ...extra });
test('ISO-Wochen: Planstart KW 48/2026, Planende KW 46/2027, 52 Wochen', () => {
  assert.deepEqual(isoWeek('2026-11-23'), { year: 2026, week: 48 });
  assert.deepEqual(isoWeek('2027-11-21'), { year: 2027, week: 46 });
  assert.deepEqual(isoWeek('2027-01-01'), { year: 2026, week: 53 });
  assert.equal(planWeeks().length, 52);
});
test('weekStart rechnet lokal (Montag), auch Sonntagabend', () => {
  assert.equal(weekStart('2026-12-13'), '2026-12-07');
  assert.equal(weekStart(new Date(2026, 11, 14, 0, 30)), '2026-12-14');
});
test('dayDiff über Sommerzeit-Wechsel', () => {
  assert.equal(dayDiff('2027-03-27', '2027-03-29'), 2);
});
test('Quote: laufende Woche zählt nur Erledigtes, Überschuss wird nicht gutgeschrieben', () => {
  const sessions = [
    // KW 48: 2× 4×4, 3× Kieser (3. zählt nicht)
    mk('44', '2026-11-24'), mk('44', '2026-11-27'),
    mk('kieser', '2026-11-23'), mk('kieser', '2026-11-25'), mk('kieser', '2026-11-28'),
    // KW 49: 1× 4×4, 1× Kieser
    mk('44', '2026-12-01'), mk('kieser', '2026-12-03'),
    // KW 50 (laufend): 1× 4×4
    mk('44', '2026-12-08'),
  ];
  const q = quota(sessions, new Date('2026-12-10T12:00:00'));
  assert.deepEqual([q['44'].done, q['44'].due], [4, 4 + 1]); // 2+1 abgeschlossen (Soll 4) + 1 laufend
  assert.equal(q['44'].pct, 4 / 5);
  assert.equal(q['44'].ok, true);
  assert.deepEqual([q.kieser.done, q.kieser.due], [3, 4]);
  assert.equal(q.kieser.ok, false);
});
test('abgebrochene 4×4 zählt nicht für die Quote', () => {
  const q = quota([mk('44', '2026-11-24', { completed: false })], new Date('2026-12-01T12:00:00'));
  assert.equal(q['44'].done, 0);
});
test('vor Planstart: keine Quote, keine Warnung', () => {
  const q = quota([], new Date('2026-11-10T12:00:00'));
  assert.equal(q['44'].pct, null);
  assert.equal(q['44'].ok, true);
});
test('Ruhetag-Regel: gestern gleiche Einheit = Verstoß, vorgestern ok, anderer Typ egal', () => {
  const s = [mk('44', '2026-12-07'), mk('44', '2026-12-08'), mk('kieser', '2026-12-09'), mk('44', '2026-12-10')];
  const v = restViolations(s);
  assert.equal(v.length, 1);
  assert.equal(localDay(v[0].second.date), '2026-12-08');
  assert.ok(wouldViolateRest(s, 'kieser', '2026-12-10'));
  assert.equal(wouldViolateRest(s, 'kieser', '2026-12-11'), null);
  assert.ok(wouldViolateRest(s, '44', '2026-12-10', 'other-id'));
});
test('PLAN-Konstanten', () => {
  assert.equal(PLAN.target, 0.8);
  assert.deepEqual(PLAN.perWeek, { '44': 2, kieser: 2 });
});

// ───────────────────────── Speicher ─────────────────────────
group('store');
test('Migration der alten Single-File-Daten (tlog, hrMax)', () => {
  const storage = memoryStorage({
    tlog: JSON.stringify([{ type: '44', date: '2026-11-24T17:00:00.000Z', wk: '2026-11-23', avgHr: 150, maxHr: 170 }, { type: 'kieser', date: '2026-11-25T17:00:00.000Z' }, { type: 'quatsch' }]),
    hrMax: '180',
  });
  const store = createStore(storage);
  assert.equal(store.sessions().length, 2);
  assert.equal(store.settings.hrMax, 180);
  assert.ok(storage.getItem('trainings-app.v2'));
});
test('Export → Import in leeren Speicher, zweiter Import ohne Duplikate', () => {
  const a = createStore(memoryStorage());
  a.addSession(mk('44', '2026-12-01'));
  a.addSession({ ...mk('kieser', '2026-12-02'), note: '<b>schwer</b>' });
  a.updateSettings({ hrMax: 181, csvUrl: 'https://example.org/x.csv' });
  const json = a.exportJSON();
  const b = createStore(memoryStorage());
  assert.deepEqual(b.importJSON(json), { added: 2, skipped: 0 });
  assert.deepEqual(b.importJSON(json), { added: 0, skipped: 2 });
  assert.equal(b.settings.hrMax, 181);
  assert.equal(b.settings.csvUrl, '');           // Sheet-URL bleibt im Browser
  assert.ok(!json.includes('example.org'));
  assert.equal(b.sessions()[0].note, '<b>schwer</b>'); // roh gespeichert, beim Anzeigen maskiert
});
test('Import verwirft Müll und meldet kaputte Dateien', () => {
  const s = createStore(memoryStorage());
  assert.throws(() => s.importJSON('kein json'), /gültiges JSON/);
  assert.throws(() => s.importJSON('{"foo":1}'), /keine Trainingsdaten/);
  assert.deepEqual(s.importJSON(JSON.stringify({ sessions: [{ type: 'x' }, { type: '44', date: 'nie' }] })), { added: 0, skipped: 2 });
});
test('Einstellungen werden bereinigt (HFmax-Grenzen, nur https)', () => {
  assert.equal(sanitizeSettings({ hrMax: 300 }).hrMax, 230);
  assert.equal(sanitizeSettings({ csvUrl: 'javascript:alert(1)' }).csvUrl, '');
  assert.equal(sanitizeSettings({ theme: 'pink' }).theme, 'auto');
});
test('Daten löschen entfernt auch Altdaten', () => {
  const storage = memoryStorage({ tlog: '[]', hrMax: '170' });
  const s = createStore(storage);
  s.addSession(mk('44', '2026-12-01'));
  s.clearAll();
  assert.equal(s.sessions().length, 0);
  assert.equal(storage.getItem('tlog'), null);
  assert.equal(createStore(storage).settings.hrMax, 177);
});

// ───────────────────────── Ins Sheet eintragen ─────────────────────────
group('Sheet schreiben');
test('Web-App-URL: nur script.google.com/macros/s/…/exec', () => {
  assert.equal(checkWriteUrl('https://script.google.com/macros/s/AKfy-cb_123/exec').ok, true);
  assert.equal(checkWriteUrl('https://script.google.com/macros/s/AKfy/dev').ok, false);
  assert.equal(checkWriteUrl('https://evil.example/macros/s/x/exec').ok, false);
  assert.equal(checkWriteUrl('kein link').ok, false);
});
test('Payload 4×4: Tag, Woche, Intervalle in Prozent, ohne Sekundenverlauf', () => {
  const p = sessionPayload({
    id: 'x1', type: '44', date: new Date(2026, 11, 18, 17).toISOString(), durationSec: 2280, completed: true,
    hrMaxUsed: 177, avgHr: 140, maxHr: 170, avgWorkHr: 160, recovery: { start: 165, end: 130, drop: 35 },
    intervals: [{ n: 240, avg: 158, max: 166, inZone: 180, above: 12, below: 48, valid: true }, null, null, null],
    trace: [1, 2, 3],
  });
  assert.equal(p.day, '2026-12-18');
  assert.equal(p.week, '2026-12-14');
  assert.equal(p.counts, true);
  assert.equal(p.manual, false);
  assert.equal(p.durationMin, 38);
  assert.deepEqual(p.intervals[0], { avg: 158, max: 166, inZonePct: 75, abovePct: 5, valid: true });
  assert.equal(p.intervals[1], null);
  assert.equal(p.recoveryDrop, 35);
  assert.equal('trace' in p, false);
});
test('Payload: abgebrochenes 4×4 zählt nicht, Kieser nachgetragen', () => {
  assert.equal(sessionPayload({ id: 'a', type: '44', date: '2026-12-16T10:00:00Z', durationSec: 900, completed: false }).counts, false);
  const k = sessionPayload({ id: 'b', type: 'kieser', date: new Date(2026, 11, 16, 12).toISOString(), manual: true, note: 'LE' });
  assert.equal(k.counts, true);
  assert.equal(k.manual, true);
  assert.equal(k.note, 'LE');
  assert.equal('intervals' in k, false);
});
test('Senden: text/plain ohne Preflight, Token im Body, Fehler verständlich', async () => {
  let req;
  const ok = async (u, o) => { req = o; return { ok: true, status: 200, text: async () => '{"ok":true,"status":"eingetragen"}' }; };
  assert.deepEqual(await sendSession('u', 'geheim', { id: 'x' }, ok), { ok: true, status: 'eingetragen' });
  assert.equal(req.method, 'POST');
  assert.match(req.headers['Content-Type'], /^text\/plain/);
  assert.deepEqual(JSON.parse(req.body), { token: 'geheim', session: { id: 'x' } });
  const bad = async () => ({ ok: true, status: 200, text: async () => '{"ok":false,"error":"token"}' });
  assert.match((await sendSession('u', 't', {}, bad)).error, /Schlüssel/);
  const html = async () => ({ ok: true, status: 200, text: async () => '<html>Anmelden</html>' });
  assert.match((await sendSession('u', 't', {}, html)).error, /JSON/);
  const off = async () => { throw new TypeError('Failed to fetch'); };
  assert.match((await sendSession('u', 't', {}, off)).error, /offline/);
});
test('syncPending: sendet offene Einheiten, markiert sie, bricht bei Fehler ab', async () => {
  const st = createStore(memoryStorage());
  st.updateSettings({ writeUrl: 'https://script.google.com/macros/s/A/exec', writeToken: 't' });
  st.addSession({ id: 'a', type: 'kieser', date: '2026-12-16T11:00:00Z' });
  st.addSession({ id: 'b', type: 'kieser', date: '2026-12-18T11:00:00Z' });
  const sent = [];
  let fail = false;
  const f = async (u, o) => {
    if (fail) throw new TypeError('offline');
    sent.push(JSON.parse(o.body).session.id);
    return { ok: true, status: 200, text: async () => '{"ok":true}' };
  };
  assert.deepEqual(await syncPending(st, f), { sent: 2, failed: 0, error: null });
  assert.deepEqual(sent, ['a', 'b']);                  // älteste zuerst
  assert.equal(pendingSessions(st.sessions()).length, 0);
  st.addSession({ id: 'c', type: 'kieser', date: '2026-12-19T11:00:00Z' });
  fail = true;
  const r = await syncPending(st, f);
  assert.equal(r.failed, 1);
  assert.equal(st.sessions().find(s => s.id === 'c').sheetSync, 'error');
  assert.equal(pendingSessions(st.sessions()).length, 1); // wird später erneut versucht
});
test('URL und Schlüssel fürs Eintragen werden nicht exportiert und nicht importiert', () => {
  const a = createStore(memoryStorage());
  a.updateSettings({ writeUrl: 'https://script.google.com/macros/s/A/exec', writeToken: 'geheim' });
  const json = a.exportJSON();
  assert.equal(json.includes('geheim'), false);
  assert.equal(json.includes('script.google.com'), false);
  const b = createStore(memoryStorage());
  b.importJSON(JSON.stringify({ sessions: [], settings: { writeUrl: 'https://script.google.com/macros/s/X/exec', writeToken: 'x' } }));
  assert.equal(b.settings.writeUrl, '');
  assert.equal(b.settings.writeToken, '');
});

// ───────────────────────── Dashboard / Hilfsfunktionen ─────────────────────────
group('dashboard & util');
test('CSV mit Anführungszeichen, Kommas und CRLF', () => {
  const rows = parseCSV('KW,4×4,Kieser,Notiz\r\n48,2,1,"gut, aber ""müde"""\r\n49,1,2,\r\n');
  assert.equal(rows.length, 3);
  assert.equal(rows[1][3], 'gut, aber "müde"');
});
// Aufbau wie das echte Sheet (gviz-CSV), Werte frei erfunden
const SHEET = [
  '"KW","Woche ab","4×4 #1","4×4 #2","Kieser #1","Kieser #2","4×4 erledigt","4×4 Soll","4×4 Quote kum.","Kieser erledigt","Kieser Soll","Kieser Quote kum."',
  '"48","23.11.2026","","","","","0","0","#DIV/0!","0","0",""',
  '"49","30.11.2026","Di. 01.12.","Fr. 04.12.","Mi. 02.12.","","2","2","1","1","2","0,5"',
  '"50","07.12.2026","","","So. 13.12.","","0","2","0,5","1","2","50%"',
  '"53","28.12.2026","","","","","0","2","0,25","0","2","0,2"',
  '"1","04.01.2027","x","","","","1","2","0,4","0","2","20 %"',
].join('\n');

test('Zahlen: deutsches Format, Fehlerwerte', () => {
  assert.equal(parseNumber('0,25'), 0.25);
  assert.equal(parseNumber('1.234,5'), 1234.5);
  assert.equal(parseNumber('0.5'), 0.5);
  assert.equal(parseNumber(' 2 '), 2);
  assert.equal(parseNumber('#DIV/0!'), null);
  assert.equal(parseNumber(''), null);
  assert.equal(parseNumber('abc'), null);
});
test('Quote: Anteil, Prozent mit und ohne Leerzeichen', () => {
  assert.equal(parseQuota('0,5'), 0.5);
  assert.equal(parseQuota('50%'), 0.5);
  assert.equal(parseQuota('12,5 %'), 0.125);
  assert.equal(parseQuota('80'), 0.8);       // ohne % und > 1,5 → Prozent
  assert.equal(parseQuota('1'), 1);           // 100 % als Anteil
  assert.equal(parseQuota('#DIV/0!'), null);
});
test('Datum: deutsch und ISO', () => {
  assert.equal(parseDateDE('07.12.2026'), '2026-12-07');
  assert.equal(parseDateDE('7.12.26'), '2026-12-07');
  assert.equal(parseDateDE('2026-12-07'), '2026-12-07');
  assert.equal(parseDateDE('31.02.2026'), null);
  assert.equal(parseDateDE('So. 13.12.'), null);
});
test('Sheet: Zeile der laufenden ISO-Woche (Montag) wird gewählt', () => {
  const a = analyzeSheet(parseCSV(SHEET), new Date(2026, 11, 13, 20)); // Sonntag KW 50
  assert.equal(a.found, true);
  assert.equal(a.weeks.length, 5);
  assert.equal(a.current.kw, 50);
  assert.equal(a.current.start, '2026-12-07');
  assert.equal(a.current['44'].quota, 0.5);
  assert.equal(a.current.kieser.quota, 0.5);   // „50%“
  assert.deepEqual(a.current.kieser.slots, ['So']);
  assert.equal(a.current.kieser.done, 1);
  assert.equal(a.current['44'].done, 0);
});
test('Sheet KW 51: 4×4 und Kieser lesen getrennte Spalten, 33 % = 2 von 6 ab KW 49', () => {
  const csv = [
    'KW,Woche ab,4×4 #1,4×4 #2,Kieser #1,Kieser #2,4×4 erledigt,4×4 Soll,4×4 Quote kum.,Kieser erledigt,Kieser Soll,Kieser Quote kum.',
    '48,23.11.2026,,,,,0,0,#DIV/0!,0,0,#DIV/0!',
    '49,30.11.2026,Sa. 05.12.,,So. 06.12.,,1,2,"0,5",1,2,"0,5"',
    '50,07.12.2026,,,So. 13.12.,,0,2,"0,25",1,2,"0,5"',
    '51,14.12.2026,Mo. 14.12.,,,,1,2,"0,3333333333",0,2,"0,3333333333"',
    '52,21.12.2026,,,,,0,2,"0,25",0,2,"0,25"',
  ].join('\n');
  const a = analyzeSheet(parseCSV(csv), new Date(2026, 11, 19));
  assert.equal(a.current.kw, 51);
  // Unterschiedliche Spalten (Kieser-Wert von KW 50 ist 0,5, 4×4 0,25)
  assert.equal(a.weeks[2]['44'].quota, 0.25);
  assert.equal(a.weeks[2].kieser.quota, 0.5);
  assert.deepEqual(a.current['44'].slots, ['Mo']);
  assert.deepEqual(a.current.kieser.slots, []);
  assert.deepEqual(quotaPeriod(a, '44'), { fromKw: 49, toKw: 51, weeks: 3, done: 2, soll: 6 });
  assert.deepEqual(quotaPeriod(a, 'kieser'), { fromKw: 49, toKw: 51, weeks: 3, done: 2, soll: 6 });
  assert.equal(quotaPeriod(analyzeSheet(parseCSV(csv), new Date(2026, 10, 25)), '44'), null); // nur KW 48, Soll 0
});
test('Sheet: Montag gehört schon zur neuen Woche, Jahreswechsel', () => {
  const a = analyzeSheet(parseCSV(SHEET), new Date(2026, 11, 7, 0, 30));
  assert.equal(a.current.kw, 50);
  const b = analyzeSheet(parseCSV(SHEET), new Date(2027, 0, 6));
  assert.equal(b.current.kw, 1);
  assert.equal(b.current.kieser.quota, 0.2);   // „20 %“
  assert.deepEqual(b.current['44'].slots, ['✓']);
  const c = analyzeSheet(parseCSV(SHEET), new Date(2026, 11, 30));
  assert.equal(c.current.kw, 53);
});
test('Sheet: Fehlerwert ergibt keine Quote, fehlende Woche → current null', () => {
  const a = analyzeSheet(parseCSV(SHEET), new Date(2026, 10, 25));
  assert.equal(a.current.kw, 48);
  assert.equal(a.current['44'].quota, null);
  assert.equal(a.current.kieser.quota, null);
  assert.equal(analyzeSheet(parseCSV(SHEET), new Date(2026, 11, 16)).current, null); // KW 51 fehlt
});
test('Sheet: Auswertungs-Spalten sind keine Slots', () => {
  const a = analyzeSheet(parseCSV(SHEET), new Date(2026, 11, 2));
  assert.deepEqual(a.current['44'].slots, ['Di', 'Fr']);
  assert.equal(a.current['44'].done, 2);
  assert.equal(a.current['44'].soll, 2);
});
test('Sheet ohne Quote-Spalten oder ohne Woche', () => {
  assert.equal(analyzeSheet(parseCSV('KW,4x4,Kieser\n50,1,1')).found, false);
  assert.equal(analyzeSheet(parseCSV('X,4×4 Quote kum.\n1,0,5')).found, false);
  assert.equal(analyzeSheet(parseCSV('a,b\n1,2')).found, false);
});
test('Sheet-URL: gviz und veröffentlicht erlaubt, Rest mit Hinweis abgelehnt', () => {
  assert.equal(checkSheetUrl('https://docs.google.com/spreadsheets/d/AbC_12-x/gviz/tq?tqx=out:csv&sheet=Tabellenblatt1').ok, true);
  assert.equal(checkSheetUrl('https://docs.google.com/spreadsheets/d/e/2PACX-1vAbC/pub?gid=0&single=true&output=csv').ok, true);
  assert.match(checkSheetUrl('https://docs.google.com/spreadsheets/d/AbC/edit#gid=0').error, /gviz\/tq\?tqx=out:csv/);
  assert.equal(checkSheetUrl('https://docs.google.com/spreadsheets/d/e/2PACX/pubhtml').ok, false);
  assert.equal(checkSheetUrl('https://docs.google.com/spreadsheets/d/e/2PACX/pub?output=html').ok, false);
  assert.equal(checkSheetUrl('https://docs.google.com/spreadsheets/d/AbC/gviz/tq?tqx=out:json').ok, false);
  assert.equal(checkSheetUrl('http://docs.google.com/spreadsheets/d/AbC/gviz/tq?tqx=out:csv').ok, false);
  assert.equal(checkSheetUrl('https://evil.example/spreadsheets/d/AbC/gviz/tq?tqx=out:csv').ok, false);
  assert.equal(checkSheetUrl('kein link').ok, false);
});
const GVIZ = 'https://docs.google.com/spreadsheets/d/AbC/gviz/tq?tqx=out:csv&sheet=T';
const okFetch = text => async () => ({ ok: true, status: 200, text: async () => text });
test('Sheet laden: Erfolg wird zwischengespeichert', async () => {
  const st = memoryStorage();
  const r = await loadSheet(GVIZ, okFetch(SHEET), st);
  assert.equal(r.cached, false);
  assert.equal(readSheetCache(GVIZ, st).text, SHEET);
  assert.equal(readSheetCache('https://anders', st), null);
});
test('Sheet laden: Netzwerk/CORS-Fehler → letzter Stand mit Zeitstempel', async () => {
  const st = memoryStorage();
  await loadSheet(GVIZ, okFetch(SHEET), st);
  const r = await loadSheet(GVIZ, async () => { throw new TypeError('Failed to fetch'); }, st);
  assert.equal(r.cached, true);
  assert.match(r.error, /nicht erreichbar|Internet/);
  assert.ok(r.fetchedAt);
  assert.equal(r.text, SHEET);
});
test('Sheet laden: ohne Cache verständlicher Fehler; Anmeldeseite und 403 erkannt', async () => {
  const st = memoryStorage();
  await assert.rejects(loadSheet(GVIZ, async () => { throw new TypeError('x'); }, st), /nicht erreichbar|Internet/);
  await assert.rejects(loadSheet(GVIZ, okFetch('<!DOCTYPE html><html>login'), st), /Anmeldeseite/);
  await assert.rejects(loadSheet(GVIZ, async () => ({ ok: false, status: 403, text: async () => '' }), st), /Kein Zugriff/);
  await assert.rejects(loadSheet('https://example.org/x.csv', okFetch(SHEET), st), /docs\.google\.com/);
});
test('esc maskiert HTML', () => {
  assert.equal(esc('<img src=x onerror="a">'), '&lt;img src=x onerror=&quot;a&quot;&gt;');
});
test('fmtTime', () => {
  assert.equal(fmtTime(2280), '38:00');
  assert.equal(fmtTime(59), '00:59');
});

for (const item of queue) {
  if (item.group) { console.log(`\n${item.group}`); continue; }
  try { await item.fn(); passed++; console.log(`  ✓ ${item.name}`); }
  catch (err) { failed++; console.log(`  ✗ ${item.name}\n    ${err.message.split('\n').join('\n    ')}`); }
}
console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
