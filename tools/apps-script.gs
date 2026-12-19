/**
 * Trainings-App → Google Sheet
 *
 * Einrichten (einmalig, im Sheet „Trainingsprotokoll 4×4 & Kieser“):
 *  1. Erweiterungen → Apps Script → diesen Code einfügen → Speichern.
 *  2. Projekteinstellungen → Script-Properties → Property „TOKEN“ anlegen,
 *     Wert: ein langes Zufallswort (dasselbe kommt in der App unter Setup → „Schlüssel“).
 *  3. Bereitstellen → Neue Bereitstellung → Typ „Web-App“
 *     Ausführen als: Ich · Zugriff: Jeder → Bereitstellen → Zugriff erlauben.
 *  4. Die Web-App-URL (endet auf /exec) in der App unter Setup eintragen.
 *
 * Was das Script macht:
 *  - Zählende Einheit: trägt den Tag in der Zeile der Woche („Woche ab“ = Montag) in die erste
 *    freie Spalte „4×4 #1/#2“ bzw. „Kieser #1/#2“ ein. Steht der Tag schon da, passiert nichts.
 *  - Jede Einheit: eine Zeile im Tabellenblatt „Einheiten“ (wird bei Bedarf angelegt),
 *    mit Messwerten für die Auswertung. Dieselbe ID wird nie doppelt eingetragen.
 *  - Es ändert keine Formeln und löscht nichts.
 */
const WEEK_SHEET = 'Tabellenblatt1';
const LOG_SHEET = 'Einheiten';
const LOG_HEADER = [
  'ID', 'Datum', 'KW-Montag', 'Typ', 'Zählt', 'Vollständig', 'Nachgetragen', 'Dauer min', 'Ohne Gurt',
  'HFmax', 'Ø HF', 'Max HF', 'Ø HF Belastung',
  'I1 Ø', 'I1 max', 'I1 % Zone', 'I1 % drüber',
  'I2 Ø', 'I2 max', 'I2 % Zone', 'I2 % drüber',
  'I3 Ø', 'I3 max', 'I3 % Zone', 'I3 % drüber',
  'I4 Ø', 'I4 max', 'I4 % Zone', 'I4 % drüber',
  'Erholung 60 s (bpm)', 'Notiz', 'Eingetragen am',
];

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json({ ok: false, error: 'Kein gültiges JSON.' }); }
  const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || body.token !== token) return json({ ok: false, error: 'token' });
  const s = body.session;
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s.day) || (s.type !== '44' && s.type !== 'kieser')) {
    return json({ ok: false, error: 'Unvollständige Einheit.' });
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const status = s.counts ? markWeek(ss, s) : 'zählt nicht';
    logSession(ss, s);
    return json({ ok: true, status: status });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function toDay(v, tz) {
  return v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : '';
}

/** Steht der Tag schon in der Zelle? Als Datum oder als Text wie „Fr. 18.12.“ (so trägt die Sonntags-Routine ein). */
function sameDay(v, day, tz) {
  if (v instanceof Date) return toDay(v, tz) === day;
  const m = String(v || '').match(/(\d{1,2})\.(\d{1,2})\./);
  if (!m) return false;
  const p = day.split('-').map(Number);
  return Number(m[1]) === p[2] && Number(m[2]) === p[1];
}

function dateOf(day) {
  const p = day.split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2], 12);
}

/** Tag in die Wochenzeile eintragen. Rückgabe: 'eingetragen' | 'schon da' | 'Woche voll' | 'Woche fehlt'. */
function markWeek(ss, s) {
  const sh = ss.getSheetByName(WEEK_SHEET);
  if (!sh) throw new Error('Tabellenblatt „' + WEEK_SHEET + '“ fehlt.');
  const tz = ss.getSpreadsheetTimeZone();
  const values = sh.getDataRange().getValues();
  const header = values[0].map(h => String(h).trim());
  const label = s.type === '44' ? '4×4' : 'Kieser';
  const cols = [header.indexOf(label + ' #1'), header.indexOf(label + ' #2')];
  const startCol = header.indexOf('Woche ab');
  if (cols[0] < 0 || cols[1] < 0 || startCol < 0) throw new Error('Spalten „' + label + ' #1/#2“ oder „Woche ab“ fehlen.');
  for (let r = 1; r < values.length; r++) {
    if (toDay(values[r][startCol], tz) !== s.week) continue;
    const cells = cols.map(c => values[r][c]);
    if (cells.some(v => sameDay(v, s.day, tz))) return 'schon da';
    const free = cols.find((c, i) => cells[i] === '' || cells[i] === null);
    if (free === undefined) return 'Woche voll';
    const target = sh.getRange(r + 1, free + 1);
    const fmt = sh.getRange(r + 1, cols[0] + 1).getNumberFormat();
    target.setNumberFormat(/d/i.test(fmt || '') ? fmt : 'ddd. dd.MM.');
    target.setValue(dateOf(s.day));
    return 'eingetragen';
  }
  return 'Woche fehlt';
}

/** Messwerte als Zeile in „Einheiten“; jede ID nur einmal. */
function logSession(ss, s) {
  let sh = ss.getSheetByName(LOG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(LOG_SHEET);
    sh.appendRow(LOG_HEADER);
    sh.setFrozenRows(1);
  }
  const last = sh.getLastRow();
  if (last > 1) {
    const ids = sh.getRange(2, 1, last - 1, 1).getValues().map(r => String(r[0]));
    if (ids.indexOf(String(s.id)) >= 0) return;
  }
  const iv = s.intervals || [];
  const ivCols = [];
  for (let i = 0; i < 4; i++) {
    const x = iv[i];
    ivCols.push(x ? x.avg : '', x ? x.max : '', x ? x.inZonePct : '', x ? x.abovePct : '');
  }
  const v = x => (x === null || x === undefined ? '' : x);
  const yn = x => (x ? 'ja' : 'nein');
  sh.appendRow([
    String(s.id), dateOf(s.day), dateOf(s.week), s.type === '44' ? '4×4' : 'Kieser',
    yn(s.counts), yn(s.completed), yn(s.manual), v(s.durationMin), s.type === '44' && s.durationMin ? yn(s.withoutStrap) : '',
    v(s.hrMax), v(s.avgHr), v(s.maxHr), v(s.avgWorkHr),
  ].concat(ivCols.map(v), [v(s.recoveryDrop), s.note || '', new Date()]));
  const row = sh.getLastRow();
  sh.getRange(row, 2, 1, 2).setNumberFormat('ddd. dd.MM.yyyy');
}
