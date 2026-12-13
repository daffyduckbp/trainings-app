// Erzeugt die App-Icons als PNG ohne externe Abhängigkeiten.
// Aufruf: node tools/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(OUT, { recursive: true });

const BG = [0x0b, 0x0b, 0x0f];
const RED = [0xef, 0x44, 0x44];
const WHITE = [0xff, 0xff, 0xff];

// CRC32 für PNG-Chunks
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bit, RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Herz: (x²+y²−1)³ − x²y³ ≤ 0 ; Pulslinie als Polylinie in Herz-Koordinaten
const inHeart = (x, y) => (x * x + y * y - 1) ** 3 - x * x * y ** 3 <= 0;
const PULSE = [[-1.2, 0.2], [-0.5, 0.2], [-0.32, 0.62], [-0.1, -0.42], [0.12, 0.5], [0.28, 0.2], [1.2, 0.2]];
function distToPulse(x, y) {
  let best = Infinity;
  for (let i = 1; i < PULSE.length; i++) {
    const [ax, ay] = PULSE[i - 1], [bx, by] = PULSE[i];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

/**
 * @param {number} size Kantenlänge in px
 * @param {number} heartScale Anteil der Kantenlänge, den das Herz einnimmt
 * @param {number} radius Eckenradius des Hintergrunds (0 = vollflächig, für maskable)
 */
function draw(size, heartScale, radius) {
  const buf = Buffer.alloc(size * size * 4);
  const SS = 4; // 4×4-Supersampling für glatte Kanten
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const fx = px + (sx + 0.5) / SS, fy = py + (sy + 0.5) / SS;
          // abgerundetes Quadrat
          const rr = radius * size;
          const cx = Math.min(Math.max(fx, rr), size - rr), cy = Math.min(Math.max(fy, rr), size - rr);
          if (rr > 0 && Math.hypot(fx - cx, fy - cy) > rr) continue;
          // Herz-Koordinaten (y nach oben)
          const hx = ((fx / size) - 0.5) / heartScale * 2.6;
          const hy = -(((fy / size) - 0.52) / heartScale * 2.6) + 0.1;
          let col = BG;
          if (inHeart(hx, hy)) col = distToPulse(hx, hy) < 0.085 ? WHITE : RED;
          r += col[0]; g += col[1]; b += col[2]; a += 255;
        }
      }
      const n = SS * SS, i = (py * size + px) * 4;
      const cov = a / 255;
      buf[i] = cov ? r / cov : 0; buf[i + 1] = cov ? g / cov : 0; buf[i + 2] = cov ? b / cov : 0; buf[i + 3] = a / n;
    }
  }
  return png(size, buf);
}

const jobs = [
  ['icon-192.png', 192, 0.62, 0.22],
  ['icon-512.png', 512, 0.62, 0.22],
  ['icon-maskable-192.png', 192, 0.48, 0],   // Herz liegt in der 80-%-Sicherheitszone
  ['icon-maskable-512.png', 512, 0.48, 0],
  ['apple-touch-icon.png', 180, 0.58, 0],     // iOS rundet selbst ab
];
for (const [name, size, scale, radius] of jobs) {
  writeFileSync(join(OUT, name), draw(size, scale, radius));
  console.log('✓', name);
}
