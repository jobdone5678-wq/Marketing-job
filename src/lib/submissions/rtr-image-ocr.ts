import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import engData from '@tesseract.js-data/eng';
import { createWorker, OEM, PSM } from 'tesseract.js';

function resolveEngLangPath(): string {
  const candidates: string[] = [];
  if (engData?.langPath) {
    candidates.push(join(dirname(engData.langPath), '4.0.0_best_int'));
    candidates.push(engData.langPath);
  }
  candidates.push(join(process.cwd(), 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int'));
  candidates.push(join(process.cwd(), 'node_modules', '@tesseract.js-data', 'eng', '4.0.0'));

  for (const dir of candidates) {
    if (existsSync(join(dir, 'eng.traineddata.gz'))) {
      return dir;
    }
  }
  return candidates[0];
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToLuminance(
  image: Buffer,
  zlib: typeof import('node:zlib')
): { width: number; height: number; lum: Uint8Array } | null {
  if (image.length < 33 || !image.subarray(0, 8).equals(PNG_SIGNATURE)) return null;

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  const idatChunks: Buffer[] = [];

  while (offset + 12 <= image.length) {
    const length = image.readUInt32BE(offset);
    const type = image.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > image.length) return null;
    const data = image.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      if (length < 13) return null;
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (
    width <= 0 ||
    height <= 0 ||
    width * height > 25_000_000 ||
    bitDepth !== 8 ||
    interlace !== 0 ||
    idatChunks.length === 0
  ) {
    return null;
  }

  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (channels === 0 || (colorType === 3 && !palette)) return null;

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;

  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const src = raw.subarray(rowStart + 1, rowStart + 1 + stride);
    const dstOffset = y * stride;
    const prevOffset = (y - 1) * stride;

    for (let i = 0; i < stride; i++) {
      const x = src[i];
      const a = i >= channels ? pixels[dstOffset + i - channels] : 0;
      const b = y > 0 ? pixels[prevOffset + i] : 0;
      const c = y > 0 && i >= channels ? pixels[prevOffset + i - channels] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
      pixels[dstOffset + i] = val;
    }
  }

  const lum = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const p = i * channels;
    let l = 255;
    let alpha = 255;
    if (colorType === 0) {
      l = pixels[p];
    } else if (colorType === 2) {
      l = Math.round(0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]);
    } else if (colorType === 3 && palette) {
      const idx = pixels[p] * 3;
      const r = palette[idx] ?? 255;
      const g = palette[idx + 1] ?? 255;
      const b = palette[idx + 2] ?? 255;
      l = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    } else if (colorType === 4) {
      l = pixels[p];
      alpha = pixels[p + 1];
    } else if (colorType === 6) {
      l = Math.round(0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]);
      alpha = pixels[p + 3];
    }
    // Composite alpha against a crisp white canvas so transparent text stays dark.
    lum[i] = alpha === 255 ? l : Math.round((l * alpha + 255 * (255 - alpha)) / 255);
  }

  return { width, height, lum };
}

function encodeGrayscalePng(
  width: number,
  height: number,
  lum: Uint8Array,
  zlib: typeof import('node:zlib')
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale

  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y++) {
    const rowOut = y * (width + 1);
    raw[rowOut] = 0; // filter None
    raw.set(lum.subarray(y * width, (y + 1) * width), rowOut + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 3 });
  // Set standard 300 DPI metadata (11811 pixels per meter) so Tesseract selects optimal stroke sizing.
  const phys = Buffer.alloc(9);
  phys.writeUInt32BE(11811, 0);
  phys.writeUInt32BE(11811, 4);
  phys[8] = 1; // meters
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('pHYs', phys),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Normalizes PNG screenshots for Tesseract LSTM recognition: composites transparency over white,
 * auto-inverts dark-mode captures, stretches low contrast, smoothly bilinear-upscales small
 * captures to readable glyph height, and adds a white quiet border.
 */
export function preprocessRtrImage(image: Buffer): Buffer {
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    const zlib =
      typeof getBuiltin === 'function'
        ? (getBuiltin('node:zlib') as typeof import('node:zlib') | undefined)
        : undefined;
    if (!zlib) return image;

    const decoded = decodePngToLuminance(image, zlib);
    if (!decoded) return image;

    const { width, height, lum } = decoded;
    const hist = new Uint32Array(256);
    let sum = 0;
    for (let i = 0; i < lum.length; i++) {
      const v = lum[i];
      hist[v]++;
      sum += v;
    }

    // Auto-invert dark-mode screenshots (dark background, light text).
    if (sum / lum.length < 120) {
      hist.fill(0);
      for (let i = 0; i < lum.length; i++) {
        const inv = 255 - lum[i];
        lum[i] = inv;
        hist[inv]++;
      }
    }

    // Contrast stretch using 1st/99th percentiles when dynamic range is compressed.
    const total = lum.length;
    const lowTarget = Math.floor(total * 0.01);
    const highTarget = Math.floor(total * 0.99);
    let acc = 0;
    let pLow = 0;
    let pHigh = 255;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= lowTarget) {
        pLow = v;
        break;
      }
    }
    acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= highTarget) {
        pHigh = v;
        break;
      }
    }

    const normalized = new Uint8Array(total);
    const span = Math.max(1, pHigh - pLow);
    if (span < 220 || pLow > 20 || pHigh < 240) {
      for (let i = 0; i < total; i++) {
        const scaled = Math.round(((lum[i] - pLow) * 255) / span);
        normalized[i] = scaled < 0 ? 0 : scaled > 255 ? 255 : scaled;
      }
    } else {
      normalized.set(lum);
    }

    // Upscale small screenshots (2x-3x) only when dimensions are below LSTM sweet spot.
    const scaleX = width < 1400 ? 1400 / width : 1;
    const scaleY = height < 420 ? 420 / height : 1;
    const scale = Math.min(3, Math.max(1, scaleX, scaleY));
    const scaledW = Math.min(3200, Math.round(width * scale));
    const scaledH = Math.min(3200, Math.round(height * scale));
    const pad = 40;
    const outW = scaledW + pad * 2;
    const outH = scaledH + pad * 2;
    const out = new Uint8Array(outW * outH);
    out.fill(255);

    const xRatio = width > 1 ? (width - 1) / Math.max(1, scaledW - 1) : 0;
    const yRatio = height > 1 ? (height - 1) / Math.max(1, scaledH - 1) : 0;

    for (let dy = 0; dy < scaledH; dy++) {
      const sy = dy * yRatio;
      const y0 = Math.floor(sy);
      const y1 = Math.min(height - 1, y0 + 1);
      const wy = sy - y0;
      const outRow = (dy + pad) * outW + pad;

      for (let dx = 0; dx < scaledW; dx++) {
        const sx = dx * xRatio;
        const x0 = Math.floor(sx);
        const x1 = Math.min(width - 1, x0 + 1);
        const wx = sx - x0;

        const v00 = normalized[y0 * width + x0];
        const v10 = normalized[y0 * width + x1];
        const v01 = normalized[y1 * width + x0];
        const v11 = normalized[y1 * width + x1];

        const top = v00 + (v10 - v00) * wx;
        const bot = v01 + (v11 - v01) * wx;
        let v = top + (bot - top) * wy;

        // Softly darken stroke interiors and brighten background noise while preserving edges.
        if (v < 115) v *= 0.65;
        else if (v > 185) v = 255 - (255 - v) * 0.45;

        out[outRow + dx] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
      }
    }

    // Also pass explicit user_defined_dpi=300 in readRtrImage when size/DPI matters.
    return encodeGrayscalePng(outW, outH, out, zlib);
  } catch {
    return image;
  }
}

export async function readRtrImage(image: Buffer, requestSignal: AbortSignal): Promise<string> {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(20_000)]);
  signal.throwIfAborted();
  const preparedImage = preprocessRtrImage(image);
  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  let onAbort: (() => void) | undefined;

  try {
    const canceled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const recognize = async () => {
      worker = await createWorker('eng', OEM.LSTM_ONLY, {
        langPath: resolveEngLangPath(),
        cacheMethod: 'none',
        errorHandler: () => {},
      });
      if (signal.aborted) {
        await worker.terminate();
        signal.throwIfAborted();
      }
      await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
      const { data } = await worker.recognize(preparedImage);
      return data.text.trim();
    };
    return await Promise.race([recognize(), canceled]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
    await worker?.terminate();
  }
}
