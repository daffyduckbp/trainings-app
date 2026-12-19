// Gespeicherte Einheiten an das Google Sheet senden (über ein Google-Apps-Script als Web-App).
// Das Script trägt den Tag in die Wochenzeile ein (Haken + Quote) und schreibt die Messwerte
// in das Tabellenblatt „Einheiten“. URL und Schlüssel stehen nur in den Einstellungen im Browser.
import { weekStart, countsForQuota } from './plan.js';
import { localDay } from './util.js';

/** Web-App-URL prüfen: https://script.google.com/macros/s/<ID>/exec */
export function checkWriteUrl(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { return { ok: false, error: 'Das ist keine gültige URL.' }; }
  if (u.protocol !== 'https:' || u.hostname !== 'script.google.com') {
    return { ok: false, error: 'Die URL muss mit https://script.google.com/macros/s/ beginnen.' };
  }
  if (!/^\/macros\/s\/[\w-]+\/exec$/.test(u.pathname)) {
    return { ok: false, error: 'Bitte die Web-App-URL nehmen, die auf „/exec“ endet (nicht „/dev“ oder den Editor-Link).' };
  }
  return { ok: true };
}

const pctOf = (part, n) => (n ? Math.round((part / n) * 100) : null);

/** Daten einer Einheit für das Sheet (flach, ohne Sekundenverlauf). */
export function sessionPayload(s) {
  const day = localDay(s.date);
  const p = {
    id: s.id,
    type: s.type,
    day,
    week: weekStart(day),
    counts: countsForQuota(s),
    completed: s.completed !== false,
    manual: !!(s.manual || s.legacy) || (s.type === '44' && !s.durationSec),
    note: s.note || '',
  };
  if (s.type === '44' && s.durationSec) {
    Object.assign(p, {
      durationMin: Math.round(s.durationSec / 6) / 10,
      withoutStrap: !!s.withoutStrap,
      hrMax: s.hrMaxUsed ?? null,
      avgHr: s.avgHr ?? null,
      maxHr: s.maxHr ?? null,
      avgWorkHr: s.avgWorkHr ?? null,
      recoveryDrop: s.recovery?.drop ?? null,
      intervals: (s.intervals || []).map(i => (i ? {
        avg: i.avg, max: i.max, inZonePct: pctOf(i.inZone, i.n), abovePct: pctOf(i.above, i.n), valid: !!i.valid,
      } : null)),
    });
  }
  return p;
}

/**
 * Eine Einheit senden. Content-Type text/plain, damit der Browser keinen CORS-Preflight schickt
 * (den Apps Script nicht beantwortet).
 * @returns {Promise<{ok:boolean, status?:string, error?:string}>}
 */
export async function sendSession(url, token, payload, fetchImpl = globalThis.fetch) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token, session: payload }),
      redirect: 'follow',
      credentials: 'omit',
    });
  } catch {
    return { ok: false, error: 'Sheet nicht erreichbar (offline?).' };
  }
  if (!res.ok) return { ok: false, error: `Google antwortet mit Fehler ${res.status}.` };
  let body;
  try { body = JSON.parse(await res.text()); } catch {
    return { ok: false, error: 'Antwort ist kein JSON. Ist die Web-App für „Jeder“ freigegeben?' };
  }
  if (!body?.ok) {
    return { ok: false, error: body?.error === 'token' ? 'Schlüssel passt nicht zum Script.' : (body?.error || 'Unbekannter Fehler im Script.') };
  }
  return { ok: true, status: body.status || 'ok' };
}

/** Einheiten, die noch ans Sheet müssen (neueste zuletzt). */
export function pendingSessions(sessions) {
  return sessions.filter(s => s.sheetSync !== 'ok').sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Alle offenen Einheiten senden. Bricht beim ersten Netzwerk- oder Schlüsselfehler ab.
 * @returns {Promise<{sent:number, failed:number, error:string|null}>}
 */
export async function syncPending(store, fetchImpl = globalThis.fetch) {
  const { writeUrl, writeToken } = store.settings;
  if (!writeUrl || !writeToken) return { sent: 0, failed: 0, error: null };
  let sent = 0;
  for (const s of pendingSessions(store.sessions())) {
    const r = await sendSession(writeUrl, writeToken, sessionPayload(s), fetchImpl);
    if (!r.ok) {
      store.updateSession(s.id, { sheetSync: 'error', sheetError: r.error });
      return { sent, failed: 1, error: r.error };
    }
    store.updateSession(s.id, { sheetSync: 'ok', sheetStatus: r.status, sheetError: undefined });
    sent++;
  }
  return { sent, failed: 0, error: null };
}
