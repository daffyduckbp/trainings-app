// Schlanke Inline-SVG-Diagramme (keine externe Bibliothek, offline-fähig).
// Jedes Diagramm zeigt EINE Datenreihe; Referenzlinien/-bänder sind gedämpft.
// Hover/Touch: Fadenkreuz + Tooltip über attachChartTooltips().
import { esc } from './util.js';

const W = 400, H = 170;
const PAD = { l: 34, r: 10, t: 12, b: 24 };
const registry = new Map(); // Diagramm-ID → { xs, tips }

/** Hübsche Achsenschritte. */
function niceTicks(min, max, count = 4) {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(m => m * mag).find(s => s >= raw) || raw;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(+v.toFixed(6));
  return ticks;
}

function frame(id, title, body, { yTicks, yScale, xLabels, summary }) {
  const grid = yTicks.map(t => {
    const y = yScale(t);
    return `<line class="c-grid" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y}" y2="${y}"/>
      <text class="c-axis" x="${PAD.l - 6}" y="${y + 3.5}" text-anchor="end">${esc(t)}</text>`;
  }).join('');
  const xl = xLabels.map(({ x, text, anchor }) =>
    `<text class="c-axis" x="${x}" y="${H - 6}" text-anchor="${anchor}">${esc(text)}</text>`).join('');
  return `<figure class="chart" data-chart="${id}">
    <figcaption class="chart-title">${esc(title)}</figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(summary || title)}">
      ${grid}${body}${xl}
      <line class="c-xhair" x1="0" x2="0" y1="${PAD.t}" y2="${H - PAD.b}" visibility="hidden"/>
      <rect class="c-hit" x="${PAD.l}" y="0" width="${W - PAD.l - PAD.r}" height="${H}" fill="transparent"/>
    </svg>
  </figure>`;
}

function xPositions(n) {
  const inner = W - PAD.l - PAD.r;
  if (n === 1) return [PAD.l + inner / 2];
  return Array.from({ length: n }, (_, i) => PAD.l + 8 + (i * (inner - 16)) / (n - 1));
}

function xLabelsFor(points, xs) {
  if (!points.length) return [];
  const idx = points.length <= 2 ? points.map((_, i) => i) : [0, Math.floor((points.length - 1) / 2), points.length - 1];
  return [...new Set(idx)].map((i, k, arr) => ({
    x: xs[i], text: points[i].label,
    anchor: arr.length === 1 ? 'middle' : k === 0 ? 'start' : k === arr.length - 1 ? 'end' : 'middle',
  }));
}

/**
 * Liniendiagramm.
 * @param {object} o
 * @param {string} o.id
 * @param {string} o.title
 * @param {{label:string, y:number|null, lo?:number, hi?:number, tip:string}[]} o.points
 * @param {string} o.color CSS-Farbe der Reihe
 * @param {{lo:number, hi:number, label:string}} [o.band] gedämpftes Zielband
 * @param {{y:number, label:string}} [o.ref] gestrichelte Referenzlinie
 * @param {boolean} [o.range] lo/hi der Punkte als Spannweite zeichnen
 */
export function lineChart({ id, title, points, color, band, ref, range = false, summary }) {
  if (!points.length) return emptyChart(title);
  const vals = points.flatMap(p => [p.y, range ? p.lo : null, range ? p.hi : null]).filter(v => v != null);
  if (band) vals.push(band.lo, band.hi);
  if (ref) vals.push(ref.y);
  let min = Math.min(...vals), max = Math.max(...vals);
  const padV = Math.max(2, (max - min) * 0.12);
  min = Math.floor(min - padV); max = Math.ceil(max + padV);
  const yTicks = niceTicks(min, max);
  min = Math.min(min, yTicks[0]); max = Math.max(max, yTicks[yTicks.length - 1]);
  const yScale = v => PAD.t + (H - PAD.t - PAD.b) * (1 - (v - min) / (max - min));
  const xs = xPositions(points.length);

  let body = '';
  if (band) {
    body += `<rect class="c-band" x="${PAD.l}" width="${W - PAD.l - PAD.r}" y="${yScale(band.hi)}" height="${yScale(band.lo) - yScale(band.hi)}" style="fill:${color}"/>
      <text class="c-reflabel" x="${W - PAD.r - 2}" y="${yScale(band.hi) - 3}" text-anchor="end">${esc(band.label)}</text>`;
  }
  if (ref) {
    body += `<line class="c-ref" x1="${PAD.l}" x2="${W - PAD.r}" y1="${yScale(ref.y)}" y2="${yScale(ref.y)}"/>
      <text class="c-reflabel" x="${W - PAD.r - 2}" y="${yScale(ref.y) - 3}" text-anchor="end">${esc(ref.label)}</text>`;
  }
  if (range) {
    body += points.map((p, i) => (p.lo != null && p.hi != null && p.hi > p.lo
      ? `<line class="c-range" x1="${xs[i]}" x2="${xs[i]}" y1="${yScale(p.hi)}" y2="${yScale(p.lo)}" style="stroke:${color}"/>` : '')).join('');
  }
  // Linie mit Lücken bei fehlenden Werten
  let d = '', pen = false;
  points.forEach((p, i) => {
    if (p.y == null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${xs[i].toFixed(1)},${yScale(p.y).toFixed(1)}`;
    pen = true;
  });
  body += `<path class="c-line" d="${d}" style="stroke:${color}"/>`;
  body += points.map((p, i) => (p.y == null ? '' :
    `<circle class="c-dot" data-i="${i}" cx="${xs[i]}" cy="${yScale(p.y)}" r="${points.length > 30 ? 2.5 : 4}" style="fill:${color}"/>`)).join('');
  // Direktes Label am letzten Wert
  const last = [...points].reverse().find(p => p.y != null);
  if (last) {
    const li = points.lastIndexOf(last);
    body += `<text class="c-val" x="${Math.min(xs[li], W - PAD.r - 4)}" y="${yScale(last.y) - 9}" text-anchor="end">${esc(last.y)}</text>`;
  }

  registry.set(id, { xs, tips: points.map(p => p.tip) });
  return frame(id, title, body, { yTicks, yScale, xLabels: xLabelsFor(points, xs), summary });
}

/**
 * Säulendiagramm (z. B. Einheiten pro Woche).
 * @param {{label:string, v:number, tip:string, future?:boolean}[]} o.bars
 */
export function barChart({ id, title, bars, color, max, ref, summary }) {
  if (!bars.length) return emptyChart(title);
  const yTicks = niceTicks(0, max, Math.min(4, max));
  const top = Math.max(max, yTicks[yTicks.length - 1]);
  const yScale = v => PAD.t + (H - PAD.t - PAD.b) * (1 - v / top);
  const inner = W - PAD.l - PAD.r;
  const slot = inner / bars.length;
  const bw = Math.max(2, Math.min(28, slot - 2)); // schmale Säulen, mind. 2 px Abstand
  const xs = bars.map((_, i) => PAD.l + slot * i + slot / 2);
  let body = '';
  if (ref) {
    body += `<line class="c-ref" x1="${PAD.l}" x2="${W - PAD.r}" y1="${yScale(ref.y)}" y2="${yScale(ref.y)}"/>
      <text class="c-reflabel" x="${W - PAD.r - 2}" y="${yScale(ref.y) - 3}" text-anchor="end">${esc(ref.label)}</text>`;
  }
  const base = yScale(0);
  body += bars.map((b, i) => {
    const x = xs[i] - bw / 2;
    if (b.future) return `<rect class="c-future" x="${x}" y="${base - 1}" width="${bw}" height="1"/>`;
    if (!b.v) return `<rect class="c-zero" x="${x}" y="${base - 2}" width="${bw}" height="2"/>`;
    const y = yScale(b.v);
    const r = Math.min(4, bw / 2);
    // oben abgerundet, unten an der Grundlinie bündig
    return `<path class="c-bar" data-i="${i}" style="fill:${color}" d="M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${base}Z"/>`;
  }).join('');
  registry.set(id, { xs, tips: bars.map(b => b.tip) });
  const idx = [0, Math.floor((bars.length - 1) / 2), bars.length - 1];
  const xLabels = [...new Set(idx)].map((i, k, arr) => ({
    x: xs[i], text: bars[i].label, anchor: arr.length === 1 ? 'middle' : k === 0 ? 'start' : k === arr.length - 1 ? 'end' : 'middle',
  }));
  return frame(id, title, body, { yTicks, yScale, xLabels, summary });
}

function emptyChart(title) {
  return `<figure class="chart"><figcaption class="chart-title">${esc(title)}</figcaption>
    <div class="chart-empty">Noch keine Daten</div></figure>`;
}

/** Ein gemeinsamer Tooltip für alle Diagramme (Maus und Touch). */
export function attachChartTooltips(root) {
  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.hidden = true;
  document.body.appendChild(tip);

  const hide = fig => {
    tip.hidden = true;
    if (fig) {
      fig.querySelector('.c-xhair')?.setAttribute('visibility', 'hidden');
      fig.querySelectorAll('.is-hot').forEach(e => e.classList.remove('is-hot'));
    }
  };

  const move = e => {
    const fig = e.target.closest?.('.chart[data-chart]');
    if (!fig) return;
    const reg = registry.get(fig.dataset.chart);
    const svg = fig.querySelector('svg');
    if (!reg || !svg) return;
    const box = svg.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    reg.xs.forEach((v, i) => { if (Math.abs(v - x) < Math.abs(reg.xs[best] - x)) best = i; });
    if (!reg.tips[best]) { hide(fig); return; }
    const xh = fig.querySelector('.c-xhair');
    xh.setAttribute('x1', reg.xs[best]); xh.setAttribute('x2', reg.xs[best]);
    xh.setAttribute('visibility', 'visible');
    fig.querySelectorAll('.is-hot').forEach(el => el.classList.remove('is-hot'));
    fig.querySelectorAll(`[data-i="${best}"]`).forEach(el => el.classList.add('is-hot'));
    tip.innerHTML = reg.tips[best];
    tip.hidden = false;
    const px = box.left + (reg.xs[best] / W) * box.width;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.max(8, Math.min(window.innerWidth - tw - 8, px - tw / 2))}px`;
    tip.style.top = `${box.top + window.scrollY - tip.offsetHeight - 6}px`;
  };

  root.addEventListener('pointermove', move);
  root.addEventListener('pointerdown', move);
  root.addEventListener('pointerleave', e => hide(e.target.closest?.('.chart')), true);
  window.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });
}
