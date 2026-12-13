// Unit-Tests ohne Framework: node tests/run.js
import assert from 'node:assert/strict';
import { parseHeartRate } from '../js/ble.js';
import { analyzeInterval, evaluate, recoveryHr, sessionMostlyAbove, zoneBounds } from '../js/adaptive.js';
import { PHASES, TOTAL, LAST_WORK_END, phaseAt, WorkoutSession, downsample } from '../js/session.js';
import { isoWeek, weekStart, planWeeks, quota, restViolations, wouldViolateRest, PLAN } from '../js/plan.js';
import { createStore, memoryStorage, sanitizeSettings } from '../js/store.js';
import { parseCSV, analyzeSheet, cellCount } from '../js/dashboard.js';
import { localDay, dayDiff, esc, fmtTime } from '../js/util.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}\n    ${err.message.split('\n').join('\n    ')}`); }
}
const group = name => console.log(`\n${name}`);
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

// ───────────────────────── Dashboard / Hilfsfunktionen ─────────────────────────
group('dashboard & util');
test('CSV mit Anführungszeichen, Kommas und CRLF', () => {
  const rows = parseCSV('KW,4×4,Kieser,Notiz\r\n48,2,1,"gut, aber ""müde"""\r\n49,1,2,\r\n');
  assert.equal(rows.length, 3);
  assert.equal(rows[1][3], 'gut, aber "müde"');
});
test('Sheet-Auswertung mit Häkchen-Spalten und Deckelung bei 2', () => {
  const rows = parseCSV('Woche,4x4 #1,4x4 #2,Kieser\nKW48,x,x,3\nKW49,x,,1\n,,,\n');
  const r = analyzeSheet(rows);
  assert.equal(r.found, true);
  assert.equal(r.weeks.length, 2);
  assert.deepEqual([r['44'].done, r['44'].due], [3, 4]);
  assert.deepEqual([r.kieser.done, r.kieser.due], [3, 4]); // 3 → 2 gedeckelt
});
test('Sheet ohne passende Spalten', () => {
  assert.equal(analyzeSheet(parseCSV('a,b\n1,2')).found, false);
});
test('cellCount', () => {
  assert.equal(cellCount('✓'), 1);
  assert.equal(cellCount('1,0'), 1);
  assert.equal(cellCount('nein'), 0);
});
test('esc maskiert HTML', () => {
  assert.equal(esc('<img src=x onerror="a">'), '&lt;img src=x onerror=&quot;a&quot;&gt;');
});
test('fmtTime', () => {
  assert.equal(fmtTime(2280), '38:00');
  assert.equal(fmtTime(59), '00:59');
});

console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
