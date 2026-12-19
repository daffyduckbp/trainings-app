// Darstellung: erzeugt das HTML der Bereiche und aktualisiert Live-Werte.
// Keine Inline-Handler: Buttons tragen data-action, app.js verteilt die Klicks.
import { esc, fmtTime, fmtDayShort, localDay, addDays, toDate, WEEKDAYS } from './util.js';
import { PLAN, TYPE_LABEL, weekStart, isoWeek, weekCounts, restViolations, wouldViolateRest, countsForQuota } from './plan.js';
import { PHASES, TOTAL, phaseAt } from './session.js';
import { zoneBounds, REASON_TEXT } from './adaptive.js';
import { lineChart, barChart } from './charts.js';
import { bleSupported } from './ble.js';
import { quotaPeriod } from './dashboard.js';
import { pendingSessions } from './sheetsync.js';

const $ = id => document.getElementById(id);
const pct = x => (x == null ? '–' : `${Math.round(x * 100)} %`);
const KIND_COLOR = { warmup: 'var(--green)', work: 'var(--red)', rest: 'var(--blue)', cool: 'var(--green)' };
const RING_R = 100, RING_C = 2 * Math.PI * RING_R;

function weekRange(ws) {
  const a = toDate(ws), b = toDate(addDays(ws, 6));
  return `${a.getDate()}.${a.getMonth() + 1}. – ${b.getDate()}.${b.getMonth() + 1}.`;
}

const fmtStand = iso => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * Quote aus dem Google Sheet (einzige Quelle der Quote).
 * null, wenn keine URL gesetzt ist; sonst { status, current, weeks, fetchedAt, error, reason }.
 */
function sheetQuota({ store, state }) {
  if (!store.settings.csvUrl) return null;
  const sh = state.sheet;
  const a = sh.analysis;
  return {
    status: sh.status,
    loading: !!sh.loading,
    error: sh.error || null,
    fetchedAt: sh.fetchedAt || null,
    found: !!a?.found,
    reason: a && !a.found ? a.reason : null,
    weeks: a?.found ? a.weeks : [],
    current: a?.found ? a.current : null,
    hasQuota: a?.hasQuota || {},
  };
}

/** Hinweise zum Sheet-Zustand (Fehler, Cache-Stand, unbekanntes Format). */
function sheetBanners(sq) {
  if (!sq) return [];
  const out = [];
  if (sq.status === 'error') {
    out.push(`<div class="banner banner-warn">Quote nicht verfügbar: ${esc(sq.error)}</div>`);
  } else if (sq.status === 'ok' && sq.error) {
    out.push(`<div class="banner banner-warn">Sheet nicht aktualisiert: ${esc(sq.error)} Zeige Stand: ${fmtStand(sq.fetchedAt)}</div>`);
  }
  if (sq.reason) out.push(`<div class="banner banner-warn">Sheet: ${esc(sq.reason)}</div>`);
  else if (sq.found && !sq.current) out.push('<div class="banner banner-info">Die laufende Kalenderwoche steht nicht im Sheet – keine Quote.</div>');
  return out;
}

// ───────────────────────── Kopfbereich ─────────────────────────

export function renderHeader({ store, state }) {
  const sessions = store.sessions();
  const today = new Date();
  const ws = weekStart(today);
  const appCounts = weekCounts(sessions).get(ws) || { '44': 0, kieser: 0 };
  const sq = sheetQuota({ store, state });
  const cur = sq?.current || null;
  const { week } = isoWeek(today);

  // Kreise und „Noch“-Banner immer aus den App-Einträgen dieser KW (Mo–So), wie der Verlauf.
  // Das Sheet liefert nur die kumulierte Quote.
  const counts = appCounts;
  const daysOf = type => sessions.filter(s => s.type === type && countsForQuota(s) && weekStart(s.date) === ws)
    .map(s => WEEKDAYS[toDate(s.date).getDay()]).reverse();
  const quotaOf = type => (cur && sq.hasQuota[type] ? cur[type].quota : null);
  const row = (type, cls, color) => {
    const days = daysOf(type);
    const dots = [0, 1].map(i => `<div class="dot ${days[i] ? cls : ''}" aria-label="${days[i] ? 'erledigt' : 'offen'}">${esc(days[i] || '')}</div>`).join('');
    const qv = quotaOf(type);
    const ok = qv == null || qv >= PLAN.target;
    const per = qv == null ? null : quotaPeriod(sq, type);
    const tip = per ? `Quote kum. laut Google Sheet: ${per.done} von ${per.soll}, KW ${per.fromKw}–${per.toKw}` : 'Quote kum. laut Google Sheet';
    return `<div class="week-row">
      <span class="week-row-name" style="color:${color}">${TYPE_LABEL[type]}</span>
      <span class="week-quota ${ok ? '' : 'is-bad'}" title="${esc(tip)}">${qv == null ? '' : `${pct(qv)}${ok ? '' : ' ⚠'}`}</span>
      <div class="week-dots">${dots}</div>
    </div>`;
  };
  // Zeitraum der Quote und Abweichungen zwischen Sheet und App sichtbar machen
  let stand = '';
  if (cur && sq.fetchedAt) {
    const per = quotaPeriod(sq, '44') || quotaPeriod(sq, 'kieser');
    const range = per ? (per.fromKw === per.toKw ? `KW ${per.toKw}` : `KW ${per.fromKw}–${per.toKw}`) : '';
    const diff = ['44', 'kieser'].filter(t => (cur[t].done ?? 0) !== counts[t])
      .map(t => `${TYPE_LABEL[t]} ${cur[t].done ?? 0}× statt ${counts[t]}×`);
    stand = `<div class="dim small">Quote kum. ${range} (Soll dieser Woche voll eingerechnet) · Sheet-Stand: ${fmtStand(sq.fetchedAt)}${sq.loading ? ' · aktualisiere …' : ''}</div>`
      + (diff.length ? `<div class="dim small">Sheet zählt diese Woche ${diff.join(', ')} – Quote evtl. noch ohne neue Einheiten</div>` : '');
  }
  $('weekCard').innerHTML = `
    <div class="week-label">KW ${week} · ${weekRange(ws)}</div>
    ${row('44', 'filled-red', 'var(--red)')}
    ${row('kieser', 'filled-orange', 'var(--orange)')}
    ${stand}`;

  // Hinweise
  const banners = [];
  if (state.updateReady && !['running', 'paused'].includes(state.sessionState)) {
    banners.push(`<div class="banner banner-info">Neue Version verfügbar
      <button class="link-btn" data-action="applyUpdate">Jetzt aktualisieren</button></div>`);
  }
  // Rote Warnung nur aus dem Sheet; ohne URL keine Quote
  for (const type of ['44', 'kieser']) {
    const qv = quotaOf(type);
    if (qv != null && qv < PLAN.target) {
      banners.push(`<div class="banner banner-bad" role="alert">⚠ ${TYPE_LABEL[type]}-Quote ${pct(qv)} – unter dem 80-%-Ziel</div>`);
    }
  }
  banners.push(...sheetBanners(sq));
  const viol = restViolations(sessions).filter(v => weekStart(v.second.date) === ws);
  for (const v of viol) {
    banners.push(`<div class="banner banner-warn">Ruhetag fehlt: ${TYPE_LABEL[v.type]} am ${fmtDayShort(v.first.date)} und ${fmtDayShort(v.second.date)}</div>`);
  }
  const dow = today.getDay();
  if (counts['44'] >= 2 && counts.kieser >= 2) {
    banners.push('<div class="banner banner-good">✓ Wochenziel erreicht</div>');
  } else if (dow >= 4 || dow === 0) {
    const m = [];
    if (counts['44'] < 2) m.push(`${2 - counts['44']}× 4×4`);
    if (counts.kieser < 2) m.push(`${2 - counts.kieser}× Kieser`);
    banners.push(`<div class="banner banner-warn">Noch ${m.join(' + ')} diese Woche</div>`);
  }
  if (localDay(today) < PLAN.startWeek) banners.push('<div class="banner banner-info">Das Jahresziel startet mit KW 48/2026.</div>');
  $('bannerSlot').innerHTML = banners.join('');
}

// ───────────────────────── 4×4 ─────────────────────────

const STATUS_TEXT = {
  idle: 'Nicht verbunden',
  connecting: 'Verbinde …',
  connected: 'Verbunden',
  nosignal: 'Kein Signal – sitzt der Gurt? Elektroden anfeuchten.',
  reconnecting: 'Verbindung verloren – verbinde neu …',
  failed: 'Verbindung fehlgeschlagen',
};

export function renderConn({ hrm, state }) {
  const el = $('connectArea');
  if (!el) return;
  if (!bleSupported()) {
    el.innerHTML = `<div class="card note">Web Bluetooth ist in diesem Browser nicht verfügbar.
      Nutze Chrome oder Edge auf Android, Windows oder macOS. Auf iPhone/iPad geht es nur mit einem Browser wie „Bluefy“.
      Ohne Gurt kannst du trotzdem mit Timer trainieren.</div>`;
    return;
  }
  const s = hrm.status;
  const dotCls = { connected: 'ok', nosignal: 'warn', reconnecting: 'warn', connecting: 'warn', failed: 'bad', idle: 'off' }[s];
  let text = STATUS_TEXT[s];
  if (s === 'connected') text = `${esc(hrm.name)}${hrm.battery != null ? ` · Akku ${hrm.battery} %` : ''}`;
  if (s === 'reconnecting' && hrm.attempt) text += ` (Versuch ${hrm.attempt})`;
  let btn = '';
  if (s === 'idle') btn = '<button class="btn btn-red" data-action="connect">POLAR H10 VERBINDEN</button>';
  else if (s === 'failed') btn = '<button class="btn btn-red btn-sm" data-action="reconnect">Erneut verbinden</button>';
  else if (s === 'reconnecting') btn = '<button class="link-btn" data-action="reconnect">Jetzt versuchen</button>';
  const chip = s === 'idle' ? '' : `<div class="chip" role="status" aria-live="polite">
      <span class="chip-dot is-${dotCls}"></span><span>${text}</span>
      <button class="chip-x" data-action="disconnect" aria-label="Trennen">✕</button></div>`;
  el.innerHTML = `<div class="conn">${chip}${btn}
    ${state.bleError ? `<div class="conn-err">${esc(state.bleError)}</div>` : ''}</div>`;
}

export function renderHfmax({ store, state, session }) {
  const el = $('hfmaxArea');
  if (!el) return;
  const hrMax = store.settings.hrMax;
  const locked = ['running', 'paused'].includes(session.state);
  el.innerHTML = state.hfEditing
    ? `<div class="hfmax-wrap">HFmax: <input type="number" id="hfInput" class="hfmax-input" value="${hrMax}"
        min="120" max="230" inputmode="numeric" data-keyaction="commitHf"> bpm
        <button class="link-btn" data-action="commitHf">OK</button></div>`
    : `<div class="hfmax-wrap">HFmax:
        <button class="hfmax-val" data-action="editHf" ${locked ? 'disabled' : ''} aria-label="HFmax ändern">${hrMax} bpm</button></div>`;
}

/** Ring, Zone und Phasenbalken (Grundgerüst; Werte setzt updateLive). */
export function renderLive(ctx) {
  const el = $('liveArea');
  if (!el) return;
  const active = ctx.session.state !== 'idle';
  el.innerHTML = `
    <div class="ring-wrap">
      <svg width="240" height="240" viewBox="0 0 240 240" aria-hidden="true">
        <circle cx="120" cy="120" r="${RING_R}" fill="none" stroke="var(--border)" stroke-width="8"/>
        <circle id="ringProg" cx="120" cy="120" r="${RING_R}" fill="none" stroke="var(--green)" stroke-width="8"
          stroke-dasharray="${RING_C}" stroke-dashoffset="${RING_C}" stroke-linecap="round"/>
      </svg>
      <div class="ring-center">
        <span class="phase-name" id="livePhase"></span>
        <span class="hr-big" id="liveHr" aria-live="off">—</span>
        <span class="hr-unit">bpm</span>
        <span class="timer-text" id="liveRem"></span>
      </div>
    </div>
    <div class="zone-ind" id="zoneText"></div>
    <div class="zone-target" id="zoneTarget"></div>
    ${active ? `<div class="phase-bar" id="phaseBar">${PHASES.map((p, i) => `<div class="phase-seg" data-seg="${i}"
      style="width:${(p.dur / TOTAL) * 100}%;background:${KIND_COLOR[p.kind]}"></div>`).join('')}</div>
    <div class="total-time mono tabular" id="totalTime"></div>` : ''}`;
  updateLive(ctx);
}

/** Schnelles Aktualisieren ohne Neuaufbau (jede Sekunde bzw. bei jedem HF-Wert). */
export function updateLive({ store, session, hrm }) {
  const hrEl = $('liveHr');
  if (!hrEl) return;
  const hrMax = store.settings.hrMax;
  const hr = hrm.currentHr();
  const active = session.state !== 'idle';
  const el = session.elapsed;
  const { idx, phase, inPhase, remaining } = phaseAt(el);
  const color = KIND_COLOR[phase.kind];

  hrEl.textContent = hr ?? '—';
  let zoneText = '', zoneColor = 'var(--fg-dim)', target = '';
  if (active && session.state !== 'finished') {
    const { min, max } = zoneBounds(hrMax, phase.lo, phase.hi);
    target = `Ziel ${min}–${max} bpm (${Math.round(phase.lo * 100)}–${Math.round(phase.hi * 100)} %)`;
    if (hr != null) {
      if (hr > max) { zoneText = 'RUNTER ▼'; zoneColor = 'var(--red)'; }
      else if (hr < min) { zoneText = 'HÖHER ▲'; zoneColor = 'var(--blue)'; }
      else { zoneText = 'IN DER ZONE ✓'; zoneColor = 'var(--green)'; }
    } else if (!session.withoutStrap) zoneText = 'KEIN HF-SIGNAL';
    if (session.state === 'paused') { zoneText = 'PAUSIERT'; zoneColor = 'var(--amber)'; }
  } else if (hr != null) {
    // Ruhezustand: Farbe nach absoluter Zone
    const r = hr / hrMax;
    zoneColor = r >= 0.95 ? 'var(--red)' : r >= 0.85 ? 'var(--orange)' : r >= 0.70 ? 'var(--green)' : r >= 0.60 ? 'var(--blue)' : 'var(--fg)';
    zoneText = `${Math.round(r * 100)} % HFmax`;
  }
  hrEl.style.color = hr == null ? 'var(--fg-dim)' : zoneColor === 'var(--fg-dim)' ? 'var(--fg)' : zoneColor;
  $('zoneText').textContent = zoneText;
  $('zoneText').style.color = zoneColor;
  $('zoneTarget').textContent = target;

  const ring = $('ringProg');
  if (active) {
    $('livePhase').textContent = session.state === 'finished' ? 'GESCHAFFT' : phase.name.toUpperCase();
    $('livePhase').style.color = color;
    $('liveRem').textContent = session.state === 'finished' ? fmtTime(el) : fmtTime(remaining);
    ring.setAttribute('stroke', color);
    ring.setAttribute('stroke-dashoffset', String(RING_C * (1 - (session.state === 'finished' ? 1 : inPhase / phase.dur))));
    document.querySelectorAll('#phaseBar .phase-seg').forEach(seg => {
      const i = +seg.dataset.seg;
      seg.style.opacity = i < idx ? 0.45 : i === idx ? 1 : 0.15;
    });
    const tt = $('totalTime');
    if (tt) tt.textContent = `Gesamt ${fmtTime(el)} / ${fmtTime(TOTAL)}`;
  } else {
    $('livePhase').textContent = '';
    $('liveRem').textContent = '';
    ring.setAttribute('stroke-dashoffset', String(RING_C));
  }
}

export function renderCtrl({ session, hrm, state }) {
  const el = $('ctrlArea');
  if (!el) return;
  const s = session.state;
  let h = '';
  if (s === 'idle') {
    const ok = hrm.status === 'connected' || hrm.status === 'nosignal';
    h = ok
      ? '<button class="btn btn-red btn-lg" data-action="start">START</button>'
      : '<button class="btn btn-muted" data-action="startNoStrap">Ohne Gurt starten</button>';
  } else if (s === 'running' || s === 'paused') {
    if (state.arm === 'stop') {
      h = `<div class="arm-box"><div class="arm-text">Einheit beenden?</div>
        <div class="btn-row"><button class="btn btn-green" data-action="stopSave">Speichern</button>
        <button class="btn btn-red" data-action="stopDiscard">Verwerfen</button>
        <button class="btn btn-muted" data-action="disarm">Weiter</button></div></div>`;
    } else {
      h = `<button class="btn ${s === 'paused' ? 'btn-green' : 'btn-amber'}" data-action="${s === 'paused' ? 'resume' : 'pause'}">${s === 'paused' ? 'WEITER' : 'PAUSE'}</button>
        <button class="btn btn-muted" data-action="armStop">STOPP</button>`;
    }
  } else if (s === 'finished') {
    h = '<button class="btn btn-muted" data-action="closeSummary">FERTIG</button>';
  }
  el.innerHTML = h;
}

function intervalRows(intervals) {
  return intervals.map((iv, i) => {
    if (!iv) return `<div class="iv-row"><span class="iv-name">I${i + 1}</span><span class="iv-na">nicht absolviert</span></div>`;
    if (!iv.n) return `<div class="iv-row"><span class="iv-name">I${i + 1}</span><span class="iv-na">keine HF-Daten</span></div>`;
    const tot = iv.below + iv.inZone + iv.above;
    const w = v => (v / tot) * 100;
    return `<div class="iv-row">
      <span class="iv-name">I${i + 1}</span>
      <span class="iv-num mono tabular">Ø ${iv.avg}</span>
      <span class="iv-num mono tabular">↑ ${iv.max}</span>
      <span class="iv-bar" title="unter ${iv.below} s · in ${iv.inZone} s · über ${iv.above} s">
        <i class="seg-below" style="width:${w(iv.below)}%"></i><i class="seg-in" style="width:${w(iv.inZone)}%"></i><i class="seg-above" style="width:${w(iv.above)}%"></i>
      </span>
      <span class="iv-secs mono tabular">${fmtTime(iv.above)}${iv.mostlyAbove ? ' ▲' : ''}</span>
    </div>`;
  }).join('') + `<div class="iv-legend"><span><i class="seg-below"></i>unter Zone</span><span><i class="seg-in"></i>in Zone</span>
    <span><i class="seg-above"></i>über 95 % (Zeit rechts)</span></div>`;
}

function suggestionCard(sug, hrMax) {
  if (!sug || sug.value <= hrMax) return '';
  const { min, max } = zoneBounds(sug.value);
  return `<div class="card card-suggest" role="status">
    <div class="week-label">VORSCHLAG</div>
    <div class="suggest-title">HFmax auf <b>${sug.value}</b> anheben?</div>
    <ul class="suggest-why">${sug.reasons.map(r => `<li>${esc(REASON_TEXT[r] || r)}</li>`).join('')}</ul>
    <div class="suggest-sub">Aktuell ${hrMax} bpm. Neue Intervallzone: ${min}–${max} bpm.</div>
    <div class="btn-row"><button class="btn btn-green" data-action="acceptSuggestion">Übernehmen</button>
      <button class="btn btn-muted" data-action="dismissSuggestion">Nicht jetzt</button></div>
  </div>`;
}

export function renderAfter({ session, state, store }) {
  const el = $('afterArea');
  if (!el) return;
  const hrMax = store.settings.hrMax;
  let h = '';
  if (session.state === 'finished' && state.lastRecord) {
    const r = state.lastRecord;
    h += `<div class="card">
      <div class="week-label">ZUSAMMENFASSUNG${r.completed ? '' : ' · ABGEBROCHEN'}</div>
      <div class="summary-grid">
        <div><div class="summary-val">${r.avgWorkHr ?? '–'}</div><div class="summary-label">Ø INTERVALL</div></div>
        <div><div class="summary-val" style="color:var(--red)">${r.maxHr ?? '–'}</div><div class="summary-label">MAX HF</div></div>
        <div><div class="summary-val">${fmtTime(r.durationSec)}</div><div class="summary-label">DAUER</div></div>
      </div>
      ${r.recovery ? `<div class="recovery">Erholung: <b class="mono">−${r.recovery.drop} bpm</b> in 60 s
        <span class="dim mono">(${r.recovery.start} → ${r.recovery.end})</span></div>` : ''}
      ${r.intervals.some(Boolean) && !r.withoutStrap ? `<div class="iv-list">${intervalRows(r.intervals)}</div>` : ''}
      <div class="saved-note">${state.lastSaved ? '✓ Gespeichert' : 'Nicht gespeichert'}</div>
    </div>`;
  }
  if (session.state === 'finished' || session.state === 'idle') h += suggestionCard(store.suggestion, hrMax);
  if (session.state === 'idle' && state.resumeSnap) {
    const len = state.resumeSnap.hrBySecond?.length || 0;
    h = `<div class="card card-suggest"><div class="week-label">UNTERBROCHENE EINHEIT</div>
      <div class="suggest-sub">Eine Einheit wurde bei ${fmtTime(len)} unterbrochen (Seite neu geladen).</div>
      <div class="btn-row"><button class="btn btn-green" data-action="resumeSnap">Fortsetzen</button>
      <button class="btn btn-muted" data-action="discardSnap">Verwerfen</button></div></div>` + h;
  }
  el.innerHTML = h;
}

export function renderProto({ session, store }) {
  const el = $('protoArea');
  if (!el) return;
  if (session.state !== 'idle') { el.innerHTML = ''; return; }
  const hrMax = store.settings.hrMax;
  const sessions = store.sessions();
  const restHit = wouldViolateRest(sessions, '44', localDay());
  el.innerHTML = `${restHit ? `<div class="banner banner-warn">Letzte 4×4-Einheit: ${fmtDayShort(restHit.date)} – plane mind. 1 Ruhetag dazwischen.</div>` : ''}
    <div class="card"><div class="week-label">PROTOKOLL</div>
    ${PHASES.map(p => {
      const { min, max } = zoneBounds(hrMax, p.lo, p.hi);
      return `<div class="proto-row">
        <div><span class="proto-dot" style="background:${KIND_COLOR[p.kind]}"></span>${p.name}</div>
        <div><span class="proto-zone">${min}–${max}</span><span class="proto-time">${fmtTime(p.dur)}</span></div>
      </div>`;
    }).join('')}
    <div class="proto-total">Gesamt ${fmtTime(TOTAL)}</div></div>`;
}

// ───────────────────────── Kieser ─────────────────────────

function armBtn(state, key, label = '✕') {
  const on = state.arm === key;
  return `<button class="del-btn ${on ? 'confirm' : ''}" data-action="arm" data-key="${esc(key)}">${on ? 'Wirklich löschen?' : label}</button>`;
}

export function renderKieser({ store, state }) {
  const el = $('kieserArea');
  if (!el) return;
  const today = localDay();
  const day = state.kieserDate || today;
  const sessions = store.sessions();
  const kieser = sessions.filter(s => s.type === 'kieser');
  const doneThatDay = kieser.some(s => localDay(s.date) === day);
  const restHit = !doneThatDay && wouldViolateRest(sessions, 'kieser', day);
  const ck = (weekCounts(sessions).get(weekStart(day)) || {}).kieser || 0;

  el.innerHTML = `
    ${doneThatDay
      ? `<div class="kieser-done"><span>✓</span></div><div class="kieser-hint ok">${day === today ? 'Heute' : fmtDayShort(day)} eingetragen</div>`
      : `<button class="kieser-btn" data-action="addKieser"><span>ABHAKEN</span></button>
         <div class="kieser-hint">Nach dem Training antippen</div>`}
    ${restHit ? `<div class="banner banner-warn">Kieser am ${fmtDayShort(restHit.date)} – kein Ruhetag dazwischen.</div>` : ''}
    <div class="card form-card">
      <label class="field"><span>Datum</span>
        <input type="date" id="kieserDate" value="${day}" max="${today}" data-change="kieserDate"></label>
      <label class="field"><span>Notiz (optional)</span>
        <input type="text" id="kieserNote" maxlength="500" placeholder="z. B. Gewichte, Geräte, Befinden" value="${esc(state.kieserNote || '')}" data-input="kieserNote"></label>
      <div class="dim small">Woche von ${fmtDayShort(weekStart(day))}: ${Math.min(ck, 2)}/2 erledigt</div>
    </div>
    <div class="card"><div class="week-label">LETZTE EINHEITEN</div>
      ${kieser.length ? kieser.slice(0, 6).map(s => `<div class="log-entry">
        <div><span class="log-date">${fmtDayShort(s.date)}</span>${s.note ? `<div class="log-note">${esc(s.note)}</div>` : ''}</div>
        ${armBtn(state, `del:${s.id}`)}</div>`).join('') : '<div class="empty">Noch keine Kieser-Einheit</div>'}
    </div>`;
}

// ───────────────────────── Verlauf ─────────────────────────

function sessionLine(s, state, violated) {
  const badge = s.type === '44' ? '<span class="log-badge log-badge-44">4×4</span>' : '<span class="log-badge log-badge-k">KIESER</span>';
  const flags = [];
  if (s.type === '44' && s.completed === false) flags.push('<span class="flag">abgebrochen</span>');
  if (s.withoutStrap) flags.push('<span class="flag">ohne Gurt</span>');
  if (s.manual) flags.push('<span class="flag">nachgetragen</span>');
  if (s.sheetSync === 'error') flags.push(`<span class="flag flag-warn" title="${esc(s.sheetError || '')}">nicht im Sheet</span>`);
  if (violated) flags.push('<span class="flag flag-warn" title="Kein Ruhetag zur vorherigen gleichen Einheit">Ruhetag ⚠</span>');
  const hrInfo = s.type === '44' && (s.avgWorkHr || s.avgHr)
    ? `<span class="log-hr">Ø${s.avgWorkHr ?? s.avgHr} ↑${s.maxHr ?? '–'}${s.recovery ? ` ↓${s.recovery.drop}` : ''}</span>` : '';
  const expandable = s.type === '44' && s.intervals?.some(Boolean);
  const open = state.expanded === s.id;
  return `<div class="log-item">
    <div class="log-entry">
      <div class="log-main" ${expandable ? `data-action="toggleExpand" data-id="${s.id}" role="button" tabindex="0" aria-expanded="${open}"` : ''}>
        ${badge}<span class="log-date">${fmtDayShort(s.date)}</span>${flags.join('')}
        ${s.note ? `<div class="log-note">${esc(s.note)}</div>` : ''}
      </div>
      <div class="log-side">${hrInfo}${armBtn(state, `del:${s.id}`)}</div>
    </div>
    ${open ? `<div class="iv-list">${intervalRows(s.intervals)}
      <div class="dim small">HFmax bei dieser Einheit: ${s.hrMaxUsed ?? '–'} bpm${s.recovery ? ` · Erholung ${s.recovery.start} → ${s.recovery.end}` : ''}</div></div>` : ''}
  </div>`;
}

export function renderLog(ctx) {
  const el = $('logArea');
  if (!el) return;
  const { state } = ctx;
  const seg = `<div class="segmented" role="tablist">
    <button role="tab" aria-selected="${state.logView === 'list'}" data-action="logView" data-view="list">Liste</button>
    <button role="tab" aria-selected="${state.logView === 'trends'}" data-action="logView" data-view="trends">Trends</button></div>`;
  el.innerHTML = seg + (state.logView === 'trends' ? renderTrends(ctx) : renderList(ctx));
}

function renderList({ store, state }) {
  const sessions = store.sessions();
  const violatedIds = new Set(restViolations(sessions).map(v => v.second.id));
  const add = `<details class="card add-card" ${state.addOpen ? 'open' : ''}>
    <summary data-action="toggleAdd">+ Einheit nachtragen</summary>
    <div class="add-form">
      <label class="field"><span>Art</span><select id="addType"><option value="44">4×4 (ohne App trainiert)</option><option value="kieser">Kieser</option></select></label>
      <label class="field"><span>Datum</span><input type="date" id="addDate" value="${localDay()}" max="${localDay()}"></label>
      <label class="field"><span>Notiz (optional)</span><input type="text" id="addNote" maxlength="500"></label>
      <button class="btn btn-green btn-sm" data-action="addManual">Eintragen</button>
    </div></details>`;
  if (!sessions.length) return add + '<div class="empty big">Noch keine Einheiten</div>';
  const byWeek = new Map();
  for (const s of sessions) {
    const w = weekStart(s.date);
    if (!byWeek.has(w)) byWeek.set(w, []);
    byWeek.get(w).push(s);
  }
  const counts = weekCounts(sessions);
  let h = add;
  for (const [w, list] of byWeek) {
    const c = counts.get(w) || { '44': 0, kieser: 0 };
    h += `<div class="card"><div class="week-label week-label-row"><span>KW ${isoWeek(w).week} · ${weekRange(w)}</span>
      <span class="mono">${Math.min(c['44'], 2)}/2 · ${Math.min(c.kieser, 2)}/2</span></div>
      ${list.map(s => sessionLine(s, state, violatedIds.has(s.id))).join('')}</div>`;
  }
  return h;
}

/** Zeitraum der kumulierten Quote, z. B. „2 von 6 · KW 49–51“. */
function quotaSub(sq, type) {
  const p = quotaPeriod(sq, type);
  if (!p) return 'Zeitraum unbekannt';
  return `kum. ${p.done} von ${p.soll} · ${p.fromKw === p.toKw ? `KW ${p.toKw}` : `KW ${p.fromKw}–${p.toKw}`}`;
}

/** Quote-Kacheln und Wochen-Säulen aus dem Sheet; ohne URL ein Hinweis statt Quote. */
function quotaSection(ctx) {
  const sq = sheetQuota(ctx);
  if (!sq) {
    return `<div class="card note">Die Quote kommt aus deinem Google Sheet. Trage die Sheet-URL in
      <button class="link-btn" data-action="tab" data-tab="settings">Setup</button> ein.</div>`;
  }
  const cur = sq.current;
  if (!cur) return sheetBanners(sq).join('') || '<div class="empty">Lade Sheet …</div>';
  const tiles = ['44', 'kieser'].filter(t => sq.hasQuota[t]).map(type => {
    const qv = cur[type].quota;
    const ok = qv == null || qv >= PLAN.target;
    return `<div class="tile ${ok ? '' : 'is-bad'}">
      <div class="tile-label">${TYPE_LABEL[type]}-QUOTE</div>
      <div class="tile-val mono">${pct(qv)}</div>
      <div class="tile-sub">${quotaSub(sq, type)} · Ziel 80 %</div>
    </div>`;
  }).join('');

  // Wochen-Säulen je Typ (getrennte Diagramme statt zweier Farben in einem)
  const past = sq.weeks.filter(w => w.start ? w.start <= cur.start : true).slice(-26);
  const weekBars = type => barChart({
    id: `weeks-${type}`,
    title: `${TYPE_LABEL[type]} pro Woche laut Sheet (Soll 2)`,
    color: type === '44' ? 'var(--red)' : 'var(--orange)',
    max: 3,
    ref: { y: 2, label: 'Soll' },
    bars: past.map(w => {
      const n = w[type].done ?? 0;
      const q = w[type].quota;
      return { label: `KW${w.kw ?? ''}`, v: n, tip: `<b>KW ${w.kw ?? '–'}</b><br>${n} × ${TYPE_LABEL[type]}<br>Quote kum. ${pct(q)}` };
    }),
    summary: `${TYPE_LABEL[type]}-Einheiten pro Woche laut Google Sheet`,
  });
  return `${sheetBanners(sq).join('')}<div class="tiles">${tiles}</div>
    <div class="dim small center">Stand: ${fmtStand(sq.fetchedAt)}</div>
    <div class="card">${weekBars('44')}</div>
    <div class="card">${weekBars('kieser')}</div>`;
}

function renderTrends({ store, state }) {
  const sessions = store.sessions();
  const hrMax = store.settings.hrMax;

  const s44 = sessions.filter(s => s.type === '44' && !s.withoutStrap && s.intervals?.some(i => i && i.valid)).reverse();
  const label = s => { const d = toDate(s.date); return `${d.getDate()}.${d.getMonth() + 1}.`; };
  const { min, max } = zoneBounds(hrMax);

  const ivPoints = s44.map(s => {
    const avgs = s.intervals.filter(i => i && i.valid).map(i => i.avg);
    const m = Math.round(avgs.reduce((a, b) => a + b, 0) / avgs.length);
    return {
      label: label(s), y: m, lo: Math.min(...avgs), hi: Math.max(...avgs),
      tip: `<b>${fmtDayShort(s.date)}</b><br>${s.intervals.map((i, k) => (i && i.valid ? `I${k + 1}: Ø ${i.avg}` : `I${k + 1}: –`)).join('<br>')}`,
    };
  });
  const maxPoints = s44.map(s => ({ label: label(s), y: s.maxHr, tip: `<b>${fmtDayShort(s.date)}</b><br>Max ${s.maxHr} bpm<br>HFmax damals ${s.hrMaxUsed}` }));
  const recPoints = s44.filter(s => s.recovery).map(s => ({
    label: label(s), y: s.recovery.drop, tip: `<b>${fmtDayShort(s.date)}</b><br>−${s.recovery.drop} bpm in 60 s<br>${s.recovery.start} → ${s.recovery.end}`,
  }));

  return `${quotaSection({ store, state })}
    <div class="card">${lineChart({ id: 'iv', title: 'Ø-HF je Intervall (Linie = Mittel, Strich = I1–I4-Spanne)', points: ivPoints, color: 'var(--red)', range: true, band: { lo: min, hi: max, label: `Zone ${min}–${max}` }, summary: 'Durchschnittliche Herzfrequenz der Intervalle je Einheit' })}</div>
    <div class="card">${lineChart({ id: 'max', title: 'Max-HF je Einheit', points: maxPoints, color: 'var(--red)', ref: { y: hrMax, label: `HFmax ${hrMax}` }, summary: 'Maximale Herzfrequenz je Einheit' })}</div>
    <div class="card">${lineChart({ id: 'rec', title: 'Erholungs-HF: Abfall in 60 s (höher = besser)', points: recPoints, color: 'var(--blue)', summary: 'Herzfrequenzabfall 60 Sekunden nach dem letzten Intervall' })}</div>`;
}

// ───────────────────────── Dashboard ─────────────────────────

export function renderDash({ store, state }) {
  const el = $('dashArea');
  if (!el) return;
  const sq = sheetQuota({ store, state });
  if (!sq) {
    el.innerHTML = `<div class="card note">Trage in <button class="link-btn" data-action="tab" data-tab="settings">Setup</button>
      die URL deines Google Sheets ein.</div>`;
    return;
  }
  let body = sheetBanners(sq).join('');
  if (sq.status === 'loading') body += '<div class="empty">Lade …</div>';
  if (sq.found) {
    const upto = sq.current?.start;
    const rows = sq.weeks.filter(w => !upto || !w.start || w.start <= upto).slice(-12).reverse();
    const cell = (w, t) => `<td class="mono">${w[t].done ?? '–'}/${w[t].soll ?? '–'}</td><td class="mono">${pct(w[t].quota)}</td>`;
    body += `<div class="card"><div class="week-label">LETZTE WOCHEN LAUT SHEET</div><table class="sheet-table">
      <thead><tr><th>KW</th><th>4×4</th><th>Quote</th><th>Kieser</th><th>Quote</th></tr></thead><tbody>
      ${rows.map(w => `<tr${w === sq.current ? ' class="is-current"' : ''}><td>${esc(String(w.kw ?? '–'))}</td>${cell(w, '44')}${cell(w, 'kieser')}</tr>`).join('')}
      </tbody></table></div>`;
    body += `<div class="dim small center">Stand: ${fmtStand(sq.fetchedAt)}</div>`;
  }
  el.innerHTML = `<div class="center" style="margin-bottom:12px"><button class="btn btn-muted btn-sm" data-action="loadSheet" ${sq.loading ? 'disabled' : ''}>${sq.loading ? 'Lade …' : 'Neu laden'}</button></div>${body}`;
}

// ───────────────────────── Einstellungen ─────────────────────────

function syncSettingsStatus({ store, state }) {
  const s = store.settings;
  if (!s.writeUrl || !s.writeToken) return '<div class="small">Aus – URL und Schlüssel fehlen.</div>';
  const open = pendingSessions(store.sessions()).length;
  const parts = [];
  if (state.sync.running) parts.push('Sende …');
  else if (state.sync.error) parts.push(`⚠ ${esc(state.sync.error)}`);
  parts.push(open ? `${open} Einheit${open === 1 ? '' : 'en'} noch nicht im Sheet` : '✓ Alle Einheiten im Sheet');
  return `<div class="small">${parts.join(' · ')}</div>`;
}

function sheetSettingsStatus(ctx) {
  const sq = sheetQuota(ctx);
  if (!sq) return '<div class="small">Keine URL – es wird keine Quote angezeigt.</div>';
  if (sq.status === 'loading') return '<div class="small">Lade Sheet …</div>';
  if (sq.status === 'error') return `<div class="banner banner-bad">${esc(sq.error)}</div>`;
  const parts = [];
  if (sq.found) parts.push(`✓ ${sq.weeks.length} Wochen gelesen${sq.current ? `, laufende KW ${esc(String(sq.current.kw ?? ''))} gefunden` : ', laufende KW fehlt'}`);
  else if (sq.reason) parts.push(esc(sq.reason));
  if (sq.fetchedAt) parts.push(`Stand: ${fmtStand(sq.fetchedAt)}`);
  return `<div class="small">${parts.join(' · ')}</div>${sq.error ? `<div class="banner banner-warn">${esc(sq.error)}</div>` : ''}`;
}

export function renderSettings({ store, state }) {
  const el = $('settingsArea');
  if (!el) return;
  const s = store.settings;
  const { min, max } = zoneBounds(s.hrMax);
  const themeBtn = (v, l) => `<button role="radio" aria-checked="${s.theme === v}" data-action="theme" data-theme="${v}">${l}</button>`;
  const toggle = (key, label) => `<label class="toggle"><span>${label}</span>
    <input type="checkbox" data-change="toggle" data-key="${key}" ${s[key] ? 'checked' : ''}><i></i></label>`;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);

  el.innerHTML = `
    <div class="card"><div class="week-label">HERZFREQUENZ</div>
      <label class="field"><span>HFmax (bpm)</span>
        <input type="number" id="setHrMax" value="${s.hrMax}" min="120" max="230" inputmode="numeric" data-change="hrMax"></label>
      <div class="dim small">Schätzung 220 − 43 = 177. Intervallzone (85–95 %): ${min}–${max} bpm.</div>
    </div>

    <div class="card"><div class="week-label">DARSTELLUNG</div>
      <div class="segmented" role="radiogroup">${themeBtn('auto', 'System')}${themeBtn('dark', 'Dunkel')}${themeBtn('light', 'Hell')}</div>
    </div>

    <div class="card"><div class="week-label">SIGNALE</div>
      ${toggle('sound', 'Ton bei Phasenwechsel')}
      ${toggle('vibration', 'Vibration (Android)')}
      <button class="btn btn-muted btn-sm" data-action="testCue">Signal testen</button>
    </div>

    <div class="card"><div class="week-label">GOOGLE SHEET (QUOTE)</div>
      <label class="field"><span>Sheet-URL</span>
        <input type="url" id="setCsvUrl" value="${esc(s.csvUrl)}" placeholder="https://docs.google.com/spreadsheets/d/…/gviz/tq?tqx=out:csv&amp;sheet=Tabellenblatt1" data-change="csvUrl"
          autocomplete="off" autocapitalize="off" spellcheck="false" ${state.sheetUrlError ? 'aria-invalid="true"' : ''}></label>
      ${state.sheetUrlError ? `<div class="banner banner-bad">${esc(state.sheetUrlError)}</div>` : ''}
      ${sheetSettingsStatus({ store, state })}
      <div class="dim small">Erlaubt: gviz-Link (…/spreadsheets/d/&lt;ID&gt;/gviz/tq?tqx=out:csv&amp;sheet=…) bei „Jeder mit dem Link: Betrachter“
        oder ein „Im Web veröffentlichen“-CSV-Link. Die URL bleibt nur in diesem Browser gespeichert.
        Quote und rote Warnung kommen ausschließlich aus dem Sheet (Spalten „Quote kum.“). Die Kreise „diese Woche“ und „Noch …“ zählen die App-Einträge der laufenden KW.</div>
      ${s.csvUrl ? '<button class="btn btn-muted btn-sm" data-action="loadSheet">Jetzt neu laden</button>' : ''}
      ${toggle('dashboardEnabled', 'Sheet-Tab anzeigen')}
    </div>

    <div class="card"><div class="week-label">INS SHEET EINTRAGEN</div>
      <label class="field"><span>Web-App-URL (Apps Script)</span>
        <input type="url" value="${esc(s.writeUrl)}" placeholder="https://script.google.com/macros/s/…/exec" data-change="writeUrl"
          autocomplete="off" autocapitalize="off" spellcheck="false" ${state.writeUrlError ? 'aria-invalid="true"' : ''}></label>
      ${state.writeUrlError ? `<div class="banner banner-bad">${esc(state.writeUrlError)}</div>` : ''}
      <label class="field"><span>Schlüssel (TOKEN aus dem Script)</span>
        <input type="password" value="${esc(s.writeToken)}" data-change="writeToken" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      ${syncSettingsStatus({ store, state })}
      <div class="dim small">Nach jeder gespeicherten Einheit trägt die App den Tag in die Wochenzeile ein (Haken und Quote)
        und schreibt die Messwerte ins Tabellenblatt „Einheiten“. Offline gespeicherte Einheiten werden später nachgereicht.
        Gelöschte Einheiten bleiben im Sheet stehen. URL und Schlüssel bleiben nur in diesem Browser.
        Einrichtung: siehe README, Abschnitt „Einheiten ins Sheet eintragen“.</div>
      ${s.writeUrl && s.writeToken ? `<button class="btn btn-muted btn-sm" data-action="syncSheet" ${state.sync.running ? 'disabled' : ''}>${state.sync.running ? 'Sende …' : 'Jetzt senden'}</button>` : ''}
    </div>

    <div class="card"><div class="week-label">DATEN</div>
      <div class="btn-row">
        <button class="btn btn-muted btn-sm" data-action="export">JSON exportieren</button>
        <label class="btn btn-muted btn-sm file-btn">JSON importieren<input type="file" accept="application/json,.json" data-change="import" hidden></label>
      </div>
      <div class="dim small">Import führt Einheiten zusammen (keine Duplikate) und übernimmt die Einstellungen aus der Datei.</div>
      ${state.arm === 'clear'
        ? `<div class="arm-box danger"><div class="arm-text">Alle Einheiten und Einstellungen auf diesem Gerät löschen? Das lässt sich nicht rückgängig machen. Vorher exportieren?</div>
            <div class="btn-row"><button class="btn btn-red btn-sm" data-action="clearAll">Endgültig löschen</button>
            <button class="btn btn-muted btn-sm" data-action="disarm">Abbrechen</button></div></div>`
        : '<button class="btn btn-ghost-red btn-sm" data-action="arm" data-key="clear">Daten löschen …</button>'}
    </div>

    <div class="card"><div class="week-label">APP</div>
      ${state.installPrompt ? '<button class="btn btn-green btn-sm" data-action="install">Zum Startbildschirm hinzufügen</button>' : ''}
      ${isIOS ? '<div class="dim small">iPhone/iPad: Teilen-Symbol → „Zum Home-Bildschirm“.</div>' : ''}
      <div class="dim small">Speicher: ${state.persisted ? 'dauerhaft (wird vom Browser nicht automatisch geleert)' : 'nicht dauerhaft – regelmäßig exportieren'}</div>
      <div class="dim small">Version ${esc(state.version)}</div>
    </div>`;
}

/** Tabs ein-/ausblenden und Panels umschalten. */
export function renderTabs({ state, store }) {
  const dashOn = store.settings.dashboardEnabled;
  document.querySelector('[data-tab="dash"].tab-btn').hidden = !dashOn;
  if (state.tab === 'dash' && !dashOn) state.tab = '44';
  document.querySelectorAll('.panel').forEach(p => { p.hidden = p.dataset.panel !== state.tab; });
  document.querySelectorAll('.tab-btn').forEach(b => {
    const on = b.dataset.tab === state.tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-current', on ? 'page' : 'false');
  });
}
