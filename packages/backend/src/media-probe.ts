import fs from 'node:fs/promises';
import type { LogoState } from '@flow-studio/protocol';

const VIDEO_HEAD = 4 * 1024 * 1024;
const VIDEO_TAIL = 8 * 1024 * 1024;
const IMAGE_HEAD = 256 * 1024;

export const LOGO_MAX_BYTES = 400 * 1024 * 1024;

export type CleanCheck = { ok: true } | { ok: false; reason: string };

export function shouldCleanLogo(input: { enabled: boolean; kind: 'image' | 'video'; bytes: number }): boolean {
  return input.enabled && input.bytes > 0 && input.bytes <= LOGO_MAX_BYTES;
}

export function cleanBitrateMbps(input: { bytes: number; durationMs: number | null }): number {
  const ms = input.durationMs && input.durationMs > 0 ? input.durationMs : null;
  const source = ms ? (input.bytes * 8) / (ms / 1000) / 1_000_000 : 0;
  const target = Math.min(40, Math.max(8, source * 1.5));
  return Math.round(target * 10) / 10;
}

export function acceptCleanedVideo(input: {
  sourceMs: number | null;
  cleanedMs: number | null;
  cleanedBytes: number;
  sourceBytes: number;
}): CleanCheck {
  if (input.cleanedMs === null) {
    return { ok: false, reason: 'Cleaned video duration could not be read' };
  }
  if (input.sourceMs !== null && Math.abs(input.cleanedMs - input.sourceMs) > 250) {
    return {
      ok: false,
      reason: `Cleaned video duration ${(input.cleanedMs / 1000).toFixed(2)}s differs from source ${(input.sourceMs / 1000).toFixed(2)}s`,
    };
  }
  if (input.cleanedBytes < Math.max(10_000, input.sourceBytes * 0.1)) {
    return { ok: false, reason: 'Cleaned video is suspiciously small' };
  }
  return { ok: true };
}

export function acceptCleanedImage(input: {
  source: { width: number; height: number } | null;
  cleaned: { width: number; height: number } | null;
  cleanedBytes: number;
}): CleanCheck {
  if (
    !input.source ||
    !input.cleaned ||
    input.source.width <= 0 ||
    input.source.height <= 0 ||
    input.cleanedBytes <= 0
  ) {
    return { ok: false, reason: 'Cleaned image dimensions could not be read' };
  }
  if (input.source.width !== input.cleaned.width || input.source.height !== input.cleaned.height) {
    return {
      ok: false,
      reason: `Cleaned image dimensions ${input.cleaned.width}x${input.cleaned.height} differ from source ${input.source.width}x${input.source.height}`,
    };
  }
  return { ok: true };
}

export function classifyLogoFailure(message: string): { state: Extract<LogoState, 'none' | 'failed'>; note: string } {
  const m = message || '';
  if (/置信度偏低|low confidence|no watermark|未检测到/i.test(m)) {
    return { state: 'none', note: 'No clear visible Gemini logo detected; original kept' };
  }
  if (/WebCodecs|H\.264|AVC|编码/i.test(m)) {
    return { state: 'failed', note: 'Browser H.264 WebCodecs encoding unavailable; original kept' };
  }
  if (/timeout|no progress|quá lâu/i.test(m)) {
    return { state: 'failed', note: 'Logo removal timed out; original kept' };
  }
  return { state: 'failed', note: 'Logo removal failed; original kept' };
}

/** MP4/MOV container duration in ms via top-level moov -> mvhd boxes (no decoding). */
export function mp4Duration(buf: Uint8Array, base = 0, fileSize = buf.length): number | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const box = (at: number): { type: string; size: number; header: number } | null => {
    if (at + 8 > buf.length) return null;
    let size = view.getUint32(at);
    const type = String.fromCharCode(buf[at + 4]!, buf[at + 5]!, buf[at + 6]!, buf[at + 7]!);
    let header = 8;
    if (size === 1) {
      if (at + 16 > buf.length) return null;
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = fileSize - (base + at);
    }
    if (size < header) return null;
    return { type, size, header };
  };
  const mvhd = (at: number, end: number): number | null => {
    for (let p = at; p < end;) {
      const b = box(p);
      if (!b) return null;
      if (b.type === 'mvhd') {
        const s = p + b.header;
        if (s + 32 > buf.length) return null;
        const version = buf[s]!;
        const scale = version === 1 ? view.getUint32(s + 20) : view.getUint32(s + 12);
        const dur = version === 1 ? Number(view.getBigUint64(s + 24)) : view.getUint32(s + 16);
        return scale > 0 ? Math.round((dur / scale) * 1000) : null;
      }
      p += b.size;
    }
    return null;
  };
  for (let p = 0; p < buf.length;) {
    const b = box(p);
    if (!b) return null;
    if (b.type === 'moov') return mvhd(p + b.header, Math.min(buf.length, p + b.size));
    p += b.size;
  }
  return null;
}

export async function probeVideoDuration(file: string): Promise<number | null> {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 16) return null;
    const head = new Uint8Array(Math.min(VIDEO_HEAD, size));
    await fh.read(head, 0, head.length, 0);
    const fromHead = mp4Duration(head, 0, size);
    if (fromHead !== null) return fromHead;

    let p = 0;
    while (p + 8 <= size) {
      const hdr = new Uint8Array(16);
      const { bytesRead } = await fh.read(hdr, 0, Math.min(16, size - p), p);
      if (bytesRead < 8) return null;
      const hv = new DataView(hdr.buffer);
      let len = hv.getUint32(0);
      const type = String.fromCharCode(hdr[4]!, hdr[5]!, hdr[6]!, hdr[7]!);
      if (len === 1) {
        if (bytesRead < 16) return null;
        len = Number(hv.getBigUint64(8));
      } else if (len === 0) {
        len = size - p;
      }
      if (len < 8) return null;
      if (type === 'moov') {
        const n = Math.min(len, VIDEO_TAIL);
        const moov = new Uint8Array(n);
        await fh.read(moov, 0, n, p);
        return mp4Duration(moov, p, size);
      }
      p += len;
    }
    return null;
  } finally {
    await fh.close();
  }
}

export function parseImageDimensions(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length < 16) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // PNG: 8-byte signature + IHDR chunk (width @ 16, height @ 20)
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a &&
    buf[12] === 0x49 && buf[13] === 0x48 && buf[14] === 0x44 && buf[15] === 0x52
  ) {
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X chunk
  if (
    buf.length >= 30 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    const chunk = String.fromCharCode(buf[12]!, buf[13]!, buf[14]!, buf[15]!);
    if (chunk === 'VP8X') {
      const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
      const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && buf[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    return null;
  }

  // JPEG: SOI (FF D8) -> walk markers to SOFn
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= buf.length) {
      while (offset < buf.length && buf[offset] !== 0xff) offset++;
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) return null;
      const marker = buf[offset++]!;
      if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone markers
      if (offset + 2 > buf.length) return null;
      const segLen = view.getUint16(offset);
      if (segLen < 2 || offset + segLen > buf.length) return null;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof) {
        if (offset + 7 > buf.length) return null;
        const height = view.getUint16(offset + 3);
        const width = view.getUint16(offset + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += segLen;
    }
  }

  return null;
}

export async function probeImageDimensions(file: string): Promise<{ width: number; height: number } | null> {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 16) return null;
    const head = new Uint8Array(Math.min(IMAGE_HEAD, size));
    await fh.read(head, 0, head.length, 0);
    return parseImageDimensions(head);
  } finally {
    await fh.close();
  }
}
