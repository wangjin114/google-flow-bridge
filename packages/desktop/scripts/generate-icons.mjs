import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const desktopDir = path.resolve(import.meta.dirname, '..');
const outDir = path.join(desktopDir, 'assets', 'icons');
mkdirSync(outDir, { recursive: true });

// CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(frames.length, 4);
  const entries = Buffer.alloc(16 * frames.length);
  let offset = 6 + entries.length;
  for (let i = 0; i < frames.length; i++) {
    const { size, png } = frames[i];
    const base = i * 16;
    entries[base] = size >= 256 ? 0 : size;
    entries[base + 1] = size >= 256 ? 0 : size;
    entries[base + 2] = 0;
    entries[base + 3] = 0;
    entries.writeUInt16LE(1, base + 4); // planes
    entries.writeUInt16LE(32, base + 6); // bpp
    entries.writeUInt32LE(png.length, base + 8);
    entries.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }
  return Buffer.concat([header, entries, ...frames.map((f) => f.png)]);
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax;
  const v0y = cy - ay;
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = px - ax;
  const v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const invDenom = 1 / (dot00 * dot11 - dot01 * dot01);
  const u = (dot11 * dot02 - dot01 * dot12) * invDenom;
  const v = (dot00 * dot12 - dot01 * dot02) * invDenom;
  return u >= 0 && v >= 0 && u + v <= 1;
}

function roundedBoxSdf(x, y, halfSize, radius) {
  const qx = Math.abs(x) - (halfSize - radius);
  const qy = Math.abs(y) - (halfSize - radius);
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - radius;
}

function sampleColor(u, v, badgeColor) {
  // Normalized coordinates [-1, 1]
  const x = u * 2 - 1;
  const y = v * 2 - 1;

  // Optional status badge in bottom-right corner for tray icons
  if (badgeColor) {
    const bx = x - 0.62;
    const by = y - 0.62;
    const bd = Math.hypot(bx, by);
    if (bd <= 0.34) {
      if (bd <= 0.23) return [...badgeColor, 255];
      return [12, 14, 17, 255];
    }
  }

  // Outer squircle container
  const box = roundedBoxSdf(x, y, 0.92, 0.34);
  if (box > 0) return [0, 0, 0, 0];

  // Subtle dark cinema surface gradient
  const grad = Math.max(0, Math.min(1, 0.5 - (x * 0.25 + y * 0.35)));
  let r = 13 + grad * 13;
  let g = 16 + grad * 15;
  let b = 21 + grad * 18;

  // Crisp subtle edge bezel
  if (box > -0.045) {
    r = 46 + grad * 20;
    g = 53 + grad * 22;
    b = 67 + grad * 26;
  }

  // Golden amber aperture ring
  const dist = Math.hypot(x, y);
  if (dist >= 0.45 && dist <= 0.69) {
    const sheen = Math.max(0, Math.min(1, 0.55 - (x * 0.3 + y * 0.45)));
    r = 214 + sheen * 28;
    g = 156 + sheen * 42;
    b = 54 + sheen * 34;
  }

  // Inner dark studio lens well
  if (dist < 0.45) {
    const innerGrad = Math.max(0, Math.min(1, 0.5 - y * 0.4));
    r = 14 + innerGrad * 8;
    g = 17 + innerGrad * 9;
    b = 22 + innerGrad * 11;
  }

  // Crisp optically centered play triangle
  if (pointInTriangle(x, y, -0.15, -0.24, -0.15, 0.24, 0.27, 0)) {
    r = 244;
    g = 247;
    b = 251;
  }

  return [r, g, b, 255];
}

function renderIcon(size, badgeColor = null) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = size <= 32 ? 6 : 4;
  const invN = 1 / (samples * samples);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (px + (sx + 0.5) / samples) / size;
          const v = (py + (sy + 0.5) / samples) / size;
          const [r, g, b, a] = sampleColor(u, v, badgeColor);
          const alphaNorm = a / 255;
          rAcc += r * alphaNorm;
          gAcc += g * alphaNorm;
          bAcc += b * alphaNorm;
          aAcc += a;
        }
      }
      const a = aAcc * invN;
      const idx = (py * size + px) * 4;
      if (a > 0.5) {
        const invAlpha = 255 / a;
        rgba[idx] = Math.max(0, Math.min(255, Math.round(rAcc * invN * invAlpha)));
        rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(gAcc * invN * invAlpha)));
        rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(bAcc * invN * invAlpha)));
        rgba[idx + 3] = Math.max(0, Math.min(255, Math.round(a)));
      }
    }
  }
  return encodePng(size, size, rgba);
}

const appSizes = [16, 24, 32, 48, 64, 128, 256];
const traySizes = [16, 24, 32, 48];

const appFrames = appSizes.map((size) => ({ size, png: renderIcon(size) }));
writeFileSync(path.join(outDir, 'app.ico'), encodeIco(appFrames));
writeFileSync(path.join(outDir, 'app.png'), appFrames[appFrames.length - 1].png);

writeFileSync(
  path.join(outDir, 'tray.ico'),
  encodeIco(traySizes.map((size) => ({ size, png: renderIcon(size) })))
);
writeFileSync(
  path.join(outDir, 'tray-active.ico'),
  encodeIco(traySizes.map((size) => ({ size, png: renderIcon(size, [38, 184, 104]) })))
);
writeFileSync(
  path.join(outDir, 'tray-warn.ico'),
  encodeIco(traySizes.map((size) => ({ size, png: renderIcon(size, [229, 154, 36]) })))
);

console.log('Generated desktop icons in', outDir);
