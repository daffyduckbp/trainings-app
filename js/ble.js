// Polar H10 (bzw. jeder Standard-Brustgurt) über Web Bluetooth.
// parseHeartRate() ist reine Logik und in Node testbar; HeartRateMonitor nutzt
// navigator.bluetooth erst beim Aufruf von connect().

export const HR_MIN = 30;
export const HR_MAX = 250;
/** Ohne neue Messung für so lange gilt das Signal als verloren. */
export const STALE_MS = 5000;
const MAX_RETRIES = 20;

/**
 * Heart Rate Measurement (GATT 0x2A37) dekodieren.
 * Flags (Byte 0):
 *   Bit 0   HF-Format: 0 = uint8, 1 = uint16 (little endian)
 *   Bit 1-2 Hautkontakt: Bit 2 = wird unterstützt, Bit 1 = Kontakt vorhanden
 *   Bit 3   Energy Expended (uint16) folgt
 *   Bit 4   RR-Intervalle (uint16, Einheit 1/1024 s) folgen
 * @param {DataView} dv
 * @returns {{hr: number|null, raw: number, contact: boolean|null, rr: number[]}|null}
 *   null bei zu kurzem Paket; hr = null, wenn der Wert außerhalb 30–250 liegt.
 */
export function parseHeartRate(dv) {
  if (!dv || dv.byteLength < 2) return null;
  const flags = dv.getUint8(0);
  let off;
  let raw;
  if (flags & 0x01) {
    if (dv.byteLength < 3) return null;
    raw = dv.getUint16(1, true);
    off = 3;
  } else {
    raw = dv.getUint8(1);
    off = 2;
  }
  const contact = flags & 0x04 ? Boolean(flags & 0x02) : null;
  if (flags & 0x08) off += 2; // Energy Expended überspringen
  const rr = [];
  if (flags & 0x10) {
    for (; off + 1 < dv.byteLength; off += 2) {
      rr.push(Math.round(dv.getUint16(off, true) * 1000 / 1024)); // in ms
    }
  }
  const hr = raw >= HR_MIN && raw <= HR_MAX ? raw : null;
  return { hr, raw, contact, rr };
}

/** Ist Web Bluetooth in diesem Browser verfügbar? */
export const bleSupported = () =>
  typeof navigator !== 'undefined' && !!navigator.bluetooth?.requestDevice;

/**
 * Verbindung mit automatischem Reconnect.
 * Events:
 *   'status' → detail { status, attempt, retryInMs, name, battery }
 *       status: 'idle' | 'connecting' | 'connected' | 'nosignal' | 'reconnecting' | 'failed'
 *   'hr'     → detail { hr, contact, rr, at }
 */
export class HeartRateMonitor extends EventTarget {
  status = 'idle';
  hr = null;
  name = '';
  battery = null;
  attempt = 0;
  retryInMs = 0;
  lastAt = 0;

  #device = null;
  #char = null;
  #userClosed = false;
  #retryTimer = null;
  #watchdog = null;
  #onValue = e => this.#handleValue(e.target.value);
  #onDisconnect = () => this.#handleDisconnect();

  /** Gerätewahl öffnen (muss aus einer Nutzeraktion heraus aufgerufen werden). */
  async connect() {
    if (!bleSupported()) throw new Error('Web Bluetooth wird von diesem Browser nicht unterstützt.');
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: ['heart_rate'] }],
      optionalServices: ['battery_service'],
    });
    this.#forgetDevice();
    this.#device = device;
    this.name = device.name || 'Brustgurt';
    device.addEventListener('gattserverdisconnected', this.#onDisconnect);
    this.#userClosed = false;
    this.attempt = 0;
    await this.#setup();
  }

  /** Mit dem bereits gewählten Gerät erneut verbinden (ohne Auswahldialog). */
  async reconnect() {
    if (!this.#device) return this.connect();
    this.#userClosed = false;
    this.attempt = 0;
    clearTimeout(this.#retryTimer);
    try { await this.#setup(); } catch { this.#scheduleRetry(); }
  }

  /** Vom Nutzer gewollte Trennung: kein automatischer Reconnect. */
  disconnect() {
    this.#userClosed = true;
    clearTimeout(this.#retryTimer);
    try { this.#char?.stopNotifications(); } catch { /* egal */ }
    try { if (this.#device?.gatt?.connected) this.#device.gatt.disconnect(); } catch { /* egal */ }
    this.#stopWatchdog();
    this.hr = null;
    this.#setStatus('idle');
  }

  get hasDevice() { return !!this.#device; }

  /** Aktuelle HF, oder null wenn kein frisches Signal. */
  currentHr() {
    return this.status === 'connected' && Date.now() - this.lastAt < STALE_MS ? this.hr : null;
  }

  async #setup() {
    this.#setStatus(this.attempt ? 'reconnecting' : 'connecting');
    const server = await this.#device.gatt.connect();
    const service = await server.getPrimaryService('heart_rate');
    const char = await service.getCharacteristic('heart_rate_measurement');
    this.#char?.removeEventListener('characteristicvaluechanged', this.#onValue);
    this.#char = char;
    char.addEventListener('characteristicvaluechanged', this.#onValue);
    await char.startNotifications();
    this.attempt = 0;
    this.lastAt = Date.now();
    this.#setStatus('connected');
    this.#startWatchdog();
    this.#readBattery(server);
  }

  async #readBattery(server) {
    try {
      const svc = await server.getPrimaryService('battery_service');
      const ch = await svc.getCharacteristic('battery_level');
      this.battery = (await ch.readValue()).getUint8(0);
      this.#emitStatus();
    } catch { /* Akku-Service ist optional */ }
  }

  #handleValue(dv) {
    const m = parseHeartRate(dv);
    if (!m) return;
    // Kein Hautkontakt → Wert ist unbrauchbar (H10 sendet dann oft 0).
    if (m.contact === false || m.hr == null) {
      this.hr = null;
    } else {
      this.hr = m.hr;
      this.lastAt = Date.now();
      if (this.status === 'nosignal') this.#setStatus('connected');
    }
    this.dispatchEvent(new CustomEvent('hr', { detail: { ...m, hr: this.hr, at: Date.now() } }));
  }

  #handleDisconnect() {
    this.hr = null;
    this.#stopWatchdog();
    if (this.#userClosed) { this.#setStatus('idle'); return; }
    this.#scheduleRetry();
  }

  /** Exponentielles Backoff: 1 s, 2 s, 4 s … max. 30 s, bis zu 20 Versuche. */
  #scheduleRetry() {
    clearTimeout(this.#retryTimer);
    if (this.attempt >= MAX_RETRIES) { this.#setStatus('failed'); return; }
    this.attempt++;
    this.retryInMs = Math.min(30000, 1000 * 2 ** (this.attempt - 1));
    this.#setStatus('reconnecting');
    this.#retryTimer = setTimeout(async () => {
      if (this.#userClosed) return;
      try { await this.#setup(); } catch { this.#scheduleRetry(); }
    }, this.retryInMs);
  }

  #startWatchdog() {
    this.#stopWatchdog();
    this.#watchdog = setInterval(() => {
      if (this.status === 'connected' && Date.now() - this.lastAt > STALE_MS) {
        this.hr = null;
        this.#setStatus('nosignal');
      }
    }, 1000);
  }

  #stopWatchdog() { clearInterval(this.#watchdog); this.#watchdog = null; }

  #forgetDevice() {
    if (this.#device) this.#device.removeEventListener('gattserverdisconnected', this.#onDisconnect);
  }

  #setStatus(s) { this.status = s; this.#emitStatus(); }

  #emitStatus() {
    this.dispatchEvent(new CustomEvent('status', {
      detail: { status: this.status, attempt: this.attempt, retryInMs: this.retryInMs, name: this.name, battery: this.battery },
    }));
  }
}
