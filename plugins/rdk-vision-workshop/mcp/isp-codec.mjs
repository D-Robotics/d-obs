/**
 * Zero-dependency pure-JS PNG & Baseline JPEG (SOF0) codec + Gamma LUT +
 * vertical before/after comparison composer for portable Vision Workshop MCP.
 * Runs in Node >= 22 / Electron without native addons or external packages.
 */
import { deflateSync, inflateSync } from 'node:zlib';

// ── Shared helpers ──────────────────────────────────────────────────────────

const clampByte = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ── PNG Decode / Encode ─────────────────────────────────────────────────────

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('isp_codec_invalid_png');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) throw new Error('isp_codec_truncated_png');
    if (type === 'IHDR') {
      width = bytes.readUInt32BE(dataStart);
      height = bytes.readUInt32BE(dataStart + 4);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || bytes[dataStart + 12] !== 0) {
        throw new Error('isp_codec_unsupported_png');
      }
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || !idatChunks.length) throw new Error('isp_codec_invalid_png');
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  if (raw.length < height * (stride + 1)) throw new Error('isp_codec_truncated_png');

  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);
  const rgb = new Uint8Array(width * height * 3);
  let src = 0;
  let dst = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = raw[src++];
    for (let x = 0; x < stride; x += 1) {
      const byte = raw[src++];
      const a = x >= bpp ? curr[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >>> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(a, b, c)) & 0xff;
      else if (filter !== 0) throw new Error('isp_codec_invalid_png_filter');
      curr[x] = val;
    }
    if (bpp === 3) {
      rgb.set(curr, dst);
      dst += stride;
    } else {
      for (let x = 0; x < stride; x += 4) {
        rgb[dst++] = curr[x];
        rgb[dst++] = curr[x + 1];
        rgb[dst++] = curr[x + 2];
      }
    }
    prev.set(curr);
  }
  return { width, height, data: rgb };
}

function pngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[pos++] = 1; // Sub filter for fast, compact encoding
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 3 ? rgb[rowStart + x - 3] : 0;
      raw[pos++] = (rgb[rowStart + x] - left) & 0xff;
    }
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

// ── Baseline JPEG (SOF0) Decode / Encode ────────────────────────────────────

const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

// Precomputed 8x8 separable DCT / IDCT basis matrices
const DCT_C = new Float64Array(64);
const IDCT_C = new Float64Array(64);
for (let u = 0; u < 8; u += 1) {
  const alpha = u === 0 ? Math.SQRT1_2 : 1;
  for (let x = 0; x < 8; x += 1) {
    const val = 0.5 * alpha * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    DCT_C[u * 8 + x] = val;
    IDCT_C[x * 8 + u] = val;
  }
}

function idct8x8(coeff, out) {
  const tmp = new Float64Array(64);
  for (let r = 0; r < 8; r += 1) {
    const row = r * 8;
    for (let x = 0; x < 8; x += 1) {
      const cRow = x * 8;
      let sum = 0;
      for (let u = 0; u < 8; u += 1) sum += coeff[row + u] * IDCT_C[cRow + u];
      tmp[row + x] = sum;
    }
  }
  for (let x = 0; x < 8; x += 1) {
    for (let y = 0; y < 8; y += 1) {
      const cRow = y * 8;
      let sum = 0;
      for (let v = 0; v < 8; v += 1) sum += tmp[v * 8 + x] * IDCT_C[cRow + v];
      out[y * 8 + x] = clampByte(sum + 128);
    }
  }
}

function fdct8x8(pixels, out) {
  const tmp = new Float64Array(64);
  for (let y = 0; y < 8; y += 1) {
    const row = y * 8;
    for (let u = 0; u < 8; u += 1) {
      const cRow = u * 8;
      let sum = 0;
      for (let x = 0; x < 8; x += 1) sum += pixels[row + x] * DCT_C[cRow + x];
      tmp[row + u] = sum;
    }
  }
  for (let u = 0; u < 8; u += 1) {
    for (let v = 0; v < 8; v += 1) {
      const cRow = v * 8;
      let sum = 0;
      for (let y = 0; y < 8; y += 1) sum += tmp[y * 8 + u] * DCT_C[cRow + y];
      out[v * 8 + u] = sum;
    }
  }
}

function buildDecodeHuffTable(counts, symbols) {
  const maxCode = new Int32Array(17);
  const valOffset = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len += 1) {
    if (counts[len] === 0) {
      maxCode[len] = -1;
    } else {
      valOffset[len] = k - code;
      code += counts[len];
      maxCode[len] = code - 1;
      k += counts[len];
    }
    code <<= 1;
  }
  return { maxCode, valOffset, symbols };
}

export function decodeJpeg(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('isp_codec_invalid_jpeg');
  }
  const quantTables = new Array(4);
  const dcTables = new Array(4);
  const acTables = new Array(4);
  let width = 0;
  let height = 0;
  let components = [];
  let maxH = 1;
  let maxV = 1;
  let restartInterval = 0;
  let pos = 2;

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) throw new Error('isp_codec_invalid_jpeg_marker');
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++];
    if (marker === 0xd9) break;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const len = (bytes[pos] << 8) | bytes[pos + 1];
    const segEnd = pos + len;
    if (segEnd > bytes.length) throw new Error('isp_codec_truncated_jpeg');

    if (marker === 0xdb) {
      let p = pos + 2;
      while (p < segEnd) {
        const pqTq = bytes[p++];
        const pq = pqTq >> 4;
        const tq = pqTq & 0x0f;
        const qt = new Int32Array(64);
        for (let i = 0; i < 64; i += 1) {
          qt[ZIGZAG[i]] = pq === 0 ? bytes[p++] : (bytes[p++] << 8) | bytes[p++];
        }
        quantTables[tq] = qt;
      }
    } else if (marker === 0xc4) {
      let p = pos + 2;
      while (p < segEnd) {
        const tcTh = bytes[p++];
        const tc = tcTh >> 4;
        const th = tcTh & 0x0f;
        const counts = new Uint8Array(17);
        let total = 0;
        for (let i = 1; i <= 16; i += 1) {
          counts[i] = bytes[p++];
          total += counts[i];
        }
        const symbols = bytes.subarray(p, p + total);
        p += total;
        const table = buildDecodeHuffTable(counts, symbols);
        if (tc === 0) dcTables[th] = table;
        else acTables[th] = table;
      }
    } else if (marker === 0xdd) {
      restartInterval = (bytes[pos + 2] << 8) | bytes[pos + 3];
    } else if (marker === 0xc0) {
      const precision = bytes[pos + 2];
      if (precision !== 8) throw new Error('isp_codec_unsupported_jpeg_precision');
      height = (bytes[pos + 3] << 8) | bytes[pos + 4];
      width = (bytes[pos + 5] << 8) | bytes[pos + 6];
      const nf = bytes[pos + 7];
      components = [];
      maxH = 1;
      maxV = 1;
      for (let i = 0; i < nf; i += 1) {
        const id = bytes[pos + 8 + i * 3];
        const hv = bytes[pos + 9 + i * 3];
        const h = hv >> 4;
        const v = hv & 0x0f;
        const qId = bytes[pos + 10 + i * 3];
        if (h > maxH) maxH = h;
        if (v > maxV) maxV = v;
        components.push({ id, h, v, qId, dcId: 0, acId: 0, dcPred: 0 });
      }
    } else if (marker === 0xc2) {
      throw new Error('isp_codec_progressive_jpeg_unsupported');
    } else if (marker === 0xda) {
      const ns = bytes[pos + 2];
      const scanComps = [];
      for (let i = 0; i < ns; i += 1) {
        const cid = bytes[pos + 3 + i * 2];
        const tdTa = bytes[pos + 4 + i * 2];
        const comp = components.find((c) => c.id === cid);
        if (!comp) throw new Error('isp_codec_unknown_component');
        comp.dcId = tdTa >> 4;
        comp.acId = tdTa & 0x0f;
        scanComps.push(comp);
      }
      pos = segEnd;
      // Entropy decode MCUs
      const mcuW = maxH * 8;
      const mcuH = maxV * 8;
      const mcusX = Math.ceil(width / mcuW);
      const mcusY = Math.ceil(height / mcuH);
      for (const comp of scanComps) {
        comp.planeW = mcusX * comp.h * 8;
        comp.planeH = mcusY * comp.v * 8;
        comp.plane = new Uint8Array(comp.planeW * comp.planeH);
      }

      let bitBuf = 0;
      let bitCnt = 0;
      const readBit = () => {
        if (bitCnt === 0) {
          if (pos >= bytes.length) return 0;
          let b = bytes[pos++];
          if (b === 0xff) {
            const next = bytes[pos++];
            if (next !== 0x00) {
              // Marker encountered inside stream; rewind so outer loop or restart handles it
              pos -= 2;
              b = 0;
            }
          }
          bitBuf = b;
          bitCnt = 8;
        }
        bitCnt -= 1;
        return (bitBuf >> bitCnt) & 1;
      };
      const readBits = (n) => {
        let v = 0;
        for (let i = 0; i < n; i += 1) v = (v << 1) | readBit();
        return v;
      };
      const extend = (v, n) => (n === 0 ? 0 : v < 1 << (n - 1) ? v - ((1 << n) - 1) : v);
      const decodeHuff = (table) => {
        let code = 0;
        for (let len = 1; len <= 16; len += 1) {
          code = (code << 1) | readBit();
          if (code <= table.maxCode[len]) return table.symbols[code + table.valOffset[len]];
        }
        throw new Error('isp_codec_huffman_error');
      };

      const coeff = new Float64Array(64);
      const block = new Uint8Array(64);
      let mcuDone = 0;

      for (let my = 0; my < mcusY; my += 1) {
        for (let mx = 0; mx < mcusX; mx += 1) {
          if (restartInterval > 0 && mcuDone > 0 && mcuDone % restartInterval === 0) {
            bitBuf = 0;
            bitCnt = 0;
            if (bytes[pos] === 0xff && bytes[pos + 1] >= 0xd0 && bytes[pos + 1] <= 0xd7) pos += 2;
            for (const comp of scanComps) comp.dcPred = 0;
          }
          for (const comp of scanComps) {
            const qt = quantTables[comp.qId];
            const dcT = dcTables[comp.dcId];
            const acT = acTables[comp.acId];
            for (let bv = 0; bv < comp.v; bv += 1) {
              for (let bh = 0; bh < comp.h; bh += 1) {
                coeff.fill(0);
                const dcSize = decodeHuff(dcT);
                comp.dcPred += extend(readBits(dcSize), dcSize);
                coeff[0] = comp.dcPred * qt[0];
                for (let k = 1; k < 64; ) {
                  const rs = decodeHuff(acT);
                  if (rs === 0x00) break;
                  const run = rs >> 4;
                  const size = rs & 0x0f;
                  if (size === 0) {
                    if (run === 15) k += 16;
                    else break;
                  } else {
                    k += run;
                    if (k >= 64) break;
                    const idx = ZIGZAG[k];
                    coeff[idx] = extend(readBits(size), size) * qt[idx];
                    k += 1;
                  }
                }
                idct8x8(coeff, block);
                const px0 = (mx * comp.h + bh) * 8;
                const py0 = (my * comp.v + bv) * 8;
                for (let y = 0; y < 8; y += 1) {
                  const dstRow = (py0 + y) * comp.planeW + px0;
                  const srcRow = y * 8;
                  for (let x = 0; x < 8; x += 1) comp.plane[dstRow + x] = block[srcRow + x];
                }
              }
            }
          }
          mcuDone += 1;
        }
      }
      break;
    }
    pos = segEnd;
  }

  if (!width || !height || !components.length) throw new Error('isp_codec_invalid_jpeg');
  const rgb = new Uint8Array(width * height * 3);
  if (components.length === 1) {
    const c0 = components[0];
    let dst = 0;
    for (let y = 0; y < height; y += 1) {
      const row = y * c0.planeW;
      for (let x = 0; x < width; x += 1) {
        const g = c0.plane[row + x];
        rgb[dst++] = g;
        rgb[dst++] = g;
        rgb[dst++] = g;
      }
    }
    return { width, height, data: rgb };
  }

  const [cY, cCb, cCr] = components;
  const cbSx = maxH / cCb.h;
  const cbSy = maxV / cCb.v;
  const crSx = maxH / cCr.h;
  const crSy = maxV / cCr.v;
  let dst = 0;
  for (let y = 0; y < height; y += 1) {
    const yRow = y * cY.planeW;
    const cbRow = ((y / cbSy) | 0) * cCb.planeW;
    const crRow = ((y / crSy) | 0) * cCr.planeW;
    for (let x = 0; x < width; x += 1) {
      const Y = cY.plane[yRow + x];
      const Cb = cCb.plane[cbRow + ((x / cbSx) | 0)] - 128;
      const Cr = cCr.plane[crRow + ((x / crSx) | 0)] - 128;
      rgb[dst++] = clampByte(Y + 1.402 * Cr);
      rgb[dst++] = clampByte(Y - 0.344136 * Cb - 0.714136 * Cr);
      rgb[dst++] = clampByte(Y + 1.772 * Cb);
    }
  }
  return { width, height, data: rgb };
}

// Standard ISO/IEC 10918-1 Annex K quantization & Huffman tables for Baseline JPEG encoding
const STD_Y_QUANT = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const STD_UV_QUANT = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

const STD_DC_Y_BITS = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const STD_DC_Y_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_DC_UV_BITS = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const STD_DC_UV_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_AC_Y_BITS = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const STD_AC_Y_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];
const STD_AC_UV_BITS = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const STD_AC_UV_VALS = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

function buildEncodeHuffTable(bits, vals) {
  const codes = new Uint32Array(256);
  const sizes = new Uint8Array(256);
  let k = 0;
  let code = 0;
  for (let len = 1; len <= 16; len += 1) {
    for (let j = 0; j < bits[len]; j += 1) {
      const sym = vals[k++];
      codes[sym] = code++;
      sizes[sym] = len;
    }
    code <<= 1;
  }
  return { codes, sizes };
}

const ENC_DC_Y = buildEncodeHuffTable(STD_DC_Y_BITS, STD_DC_Y_VALS);
const ENC_DC_UV = buildEncodeHuffTable(STD_DC_UV_BITS, STD_DC_UV_VALS);
const ENC_AC_Y = buildEncodeHuffTable(STD_AC_Y_BITS, STD_AC_Y_VALS);
const ENC_AC_UV = buildEncodeHuffTable(STD_AC_UV_BITS, STD_AC_UV_VALS);

function scaleQuant(base, quality) {
  const q = Math.max(1, Math.min(100, quality));
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  const out = new Uint8Array(64);
  for (let i = 0; i < 64; i += 1) {
    out[i] = Math.max(1, Math.min(255, Math.floor((base[i] * scale + 50) / 100)));
  }
  return out;
}

function bitCategory(v) {
  let abs = v < 0 ? -v : v;
  let cat = 0;
  while (abs > 0) {
    abs >>= 1;
    cat += 1;
  }
  return cat;
}

export function encodeJpeg(width, height, rgb, quality = 88) {
  const yQ = scaleQuant(STD_Y_QUANT, quality);
  const uvQ = scaleQuant(STD_UV_QUANT, quality);

  // Header segments
  const header = [];
  const pushBytes = (...arr) => { for (const b of arr) header.push(b); };
  const pushWord = (w) => { header.push((w >> 8) & 0xff, w & 0xff); };

  // SOI + JFIF APP0
  pushBytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00);

  // DQT (tables 0 and 1 in zigzag order)
  for (const [id, qt] of [[0, yQ], [1, uvQ]]) {
    pushBytes(0xff, 0xdb, 0x00, 0x43, id);
    for (let i = 0; i < 64; i += 1) header.push(qt[ZIGZAG[i]]);
  }

  // SOF0 (4:2:0 YCbCr)
  pushBytes(0xff, 0xc0, 0x00, 0x11, 8);
  pushWord(height);
  pushWord(width);
  pushBytes(3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);

  // DHT (DC0, AC0, DC1, AC1)
  for (const [id, bits, vals] of [
    [0x00, STD_DC_Y_BITS, STD_DC_Y_VALS],
    [0x10, STD_AC_Y_BITS, STD_AC_Y_VALS],
    [0x01, STD_DC_UV_BITS, STD_DC_UV_VALS],
    [0x11, STD_AC_UV_BITS, STD_AC_UV_VALS],
  ]) {
    pushBytes(0xff, 0xc4);
    pushWord(19 + vals.length);
    header.push(id);
    for (let i = 1; i <= 16; i += 1) header.push(bits[i]);
    for (const v of vals) header.push(v);
  }

  // SOS
  pushBytes(0xff, 0xda, 0x00, 0x0c, 3, 1, 0x00, 2, 0x11, 3, 0x11, 0x00, 0x3f, 0x00);

  // Entropy-coded scan buffer
  let scanCap = Math.max(4096, Math.floor((width * height) / 2));
  let scanBuf = Buffer.allocUnsafe(scanCap);
  let scanLen = 0;
  const emitByte = (b) => {
    if (scanLen + 2 >= scanCap) {
      scanCap *= 2;
      const next = Buffer.allocUnsafe(scanCap);
      scanBuf.copy(next, 0, 0, scanLen);
      scanBuf = next;
    }
    scanBuf[scanLen++] = b;
    if (b === 0xff) scanBuf[scanLen++] = 0x00;
  };

  let bitBuf = 0;
  let bitCnt = 0;
  const writeBits = (val, len) => {
    bitBuf = (bitBuf << len) | (val & ((1 << len) - 1));
    bitCnt += len;
    while (bitCnt >= 8) {
      bitCnt -= 8;
      emitByte((bitBuf >> bitCnt) & 0xff);
    }
  };

  const fdctOut = new Float64Array(64);
  const qBlock = new Int32Array(64);

  const encodeBlock = (pixels, qt, dcT, acT, prevDc) => {
    fdct8x8(pixels, fdctOut);
    for (let i = 0; i < 64; i += 1) {
      const idx = ZIGZAG[i];
      const v = fdctOut[idx] / qt[idx];
      qBlock[i] = v >= 0 ? (v + 0.5) | 0 : (v - 0.5) | 0;
    }
    const dc = qBlock[0];
    const diff = dc - prevDc;
    const cat = bitCategory(diff);
    writeBits(dcT.codes[cat], dcT.sizes[cat]);
    if (cat > 0) writeBits(diff < 0 ? diff + ((1 << cat) - 1) : diff, cat);

    let lastNonZero = 63;
    while (lastNonZero > 0 && qBlock[lastNonZero] === 0) lastNonZero -= 1;
    let zeroRun = 0;
    for (let i = 1; i <= lastNonZero; i += 1) {
      const val = qBlock[i];
      if (val === 0) {
        zeroRun += 1;
        if (zeroRun === 16) {
          writeBits(acT.codes[0xf0], acT.sizes[0xf0]);
          zeroRun = 0;
        }
      } else {
        const acCat = bitCategory(val);
        const sym = (zeroRun << 4) | acCat;
        writeBits(acT.codes[sym], acT.sizes[sym]);
        writeBits(val < 0 ? val + ((1 << acCat) - 1) : val, acCat);
        zeroRun = 0;
      }
    }
    if (lastNonZero < 63) writeBits(acT.codes[0x00], acT.sizes[0x00]);
    return dc;
  };

  const yBlocks = [new Float64Array(64), new Float64Array(64), new Float64Array(64), new Float64Array(64)];
  const cbBlock = new Float64Array(64);
  const crBlock = new Float64Array(64);
  let prevY = 0;
  let prevCb = 0;
  let prevCr = 0;

  for (let my = 0; my < height; my += 16) {
    for (let mx = 0; mx < width; mx += 16) {
      cbBlock.fill(0);
      crBlock.fill(0);
      for (let dy = 0; dy < 16; dy += 1) {
        const sy = my + dy < height ? my + dy : height - 1;
        const rowOff = sy * width * 3;
        const by = dy >> 3;
        const iy = (dy & 7) * 8;
        const cy = (dy >> 1) * 8;
        for (let dx = 0; dx < 16; dx += 1) {
          const sx = mx + dx < width ? mx + dx : width - 1;
          const p = rowOff + sx * 3;
          const r = rgb[p];
          const g = rgb[p + 1];
          const b = rgb[p + 2];
          const Y = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          const Cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
          const Cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
          yBlocks[(by << 1) | (dx >> 3)][iy + (dx & 7)] = Y;
          const cIdx = cy + (dx >> 1);
          cbBlock[cIdx] += Cb * 0.25;
          crBlock[cIdx] += Cr * 0.25;
        }
      }
      for (let i = 0; i < 4; i += 1) prevY = encodeBlock(yBlocks[i], yQ, ENC_DC_Y, ENC_AC_Y, prevY);
      prevCb = encodeBlock(cbBlock, uvQ, ENC_DC_UV, ENC_AC_UV, prevCb);
      prevCr = encodeBlock(crBlock, uvQ, ENC_DC_UV, ENC_AC_UV, prevCr);
    }
  }

  // Flush final partial byte padded with 1-bits
  if (bitCnt > 0) writeBits((1 << (8 - bitCnt)) - 1, 8 - bitCnt);

  return Buffer.concat([Buffer.from(header), scanBuf.subarray(0, scanLen), Buffer.from([0xff, 0xd9])]);
}

// ── Gamma Transform & Vertical Compare Banner Composer ──────────────────────

export function applyGammaRgb(srcRgb, gamma) {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    lut[i] = clampByte(255 * Math.pow(i / 255, gamma));
  }
  const out = new Uint8Array(srcRgb.length);
  for (let i = 0; i < srcRgb.length; i += 1) out[i] = lut[srcRgb[i]];
  return out;
}

// Compact 5x7 ASCII bitmap font for crisp, dependency-free comparison banners
const FONT_5X7 = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ',': [0, 0, 0, 0, 4, 4, 8],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  '=': [0, 0, 31, 0, 31, 0, 0],
  '_': [0, 0, 0, 0, 0, 0, 31],
  ':': [0, 12, 12, 0, 12, 12, 0],
  '/': [1, 2, 4, 8, 16, 0, 0],
  '|': [4, 4, 4, 4, 4, 4, 4],
  '>': [16, 8, 4, 2, 4, 8, 16],
  '<': [2, 4, 8, 16, 8, 4, 2],
  '%': [25, 26, 4, 4, 11, 19, 0],
  '(': [4, 8, 16, 16, 16, 8, 4],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 6, 8, 16, 31],
  '3': [14, 17, 1, 6, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [28, 18, 17, 17, 17, 18, 28],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [1, 1, 1, 1, 17, 17, 14],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
};

function drawRect(rgb, width, height, x0, y0, w, h, color) {
  const xEnd = Math.min(width, x0 + w);
  const yEnd = Math.min(height, y0 + h);
  for (let y = Math.max(0, y0); y < yEnd; y += 1) {
    let off = (y * width + Math.max(0, x0)) * 3;
    for (let x = Math.max(0, x0); x < xEnd; x += 1) {
      rgb[off++] = color[0];
      rgb[off++] = color[1];
      rgb[off++] = color[2];
    }
  }
}

function drawText(rgb, width, height, text, startX, startY, scale, color) {
  const upper = String(text).toUpperCase();
  let cursorX = startX;
  for (let i = 0; i < upper.length; i += 1) {
    const glyph = FONT_5X7[upper[i]] ?? FONT_5X7[' '];
    for (let row = 0; row < 7; row += 1) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col += 1) {
        if ((bits >> (4 - col)) & 1) {
          drawRect(rgb, width, height, cursorX + col * scale, startY + row * scale, scale, scale, color);
        }
      }
    }
    cursorX += 6 * scale;
  }
}

export function composeCompareRgb(
  width,
  height,
  beforeRgb,
  afterRgb,
  { topLabel, bottomLabel, barHeight, footerLine = '', footerHeight = 28 },
) {
  const hasFooter = Boolean(footerLine);
  const footH = hasFooter ? footerHeight : 0;
  const totalHeight = barHeight * 2 + height * 2 + footH;
  const out = new Uint8Array(width * totalHeight * 3);
  const bg = [20, 26, 36];
  const fg = [238, 242, 248];
  const muted = [203, 213, 225];
  const accentBefore = [100, 116, 139];
  const accentAfter = [34, 197, 94];
  // 5x7 glyphs advance 6*scale px: draw each banner at the largest of 3x / 2x that fits.
  const bannerScale = text => (String(text).length * 18 + 16 <= width ? 3 : 2);
  const bannerY = scale => Math.floor((barHeight - 7 * scale) / 2);
  const topScale = bannerScale(topLabel);
  const bottomScale = bannerScale(bottomLabel);

  // Top banner + baseline image
  drawRect(out, width, totalHeight, 0, 0, width, barHeight, bg);
  drawRect(out, width, totalHeight, 0, 0, 6, barHeight, accentBefore);
  drawText(out, width, totalHeight, topLabel, 16, bannerY(topScale), topScale, fg);
  out.set(beforeRgb, barHeight * width * 3);

  // Middle banner + adjusted image
  const midY = barHeight + height;
  drawRect(out, width, totalHeight, 0, midY, width, barHeight, bg);
  drawRect(out, width, totalHeight, 0, midY, 6, barHeight, accentAfter);
  drawText(out, width, totalHeight, bottomLabel, 16, midY + bannerY(bottomScale), bottomScale, fg);
  out.set(afterRgb, (midY + barHeight) * width * 3);

  if (hasFooter) {
    const footY = midY + barHeight + height;
    drawRect(out, width, totalHeight, 0, footY, width, footH, [16, 22, 32]);
    const scale = footerLine.length * 12 + 28 <= width ? 2 : 1;
    const textH = 7 * scale;
    drawText(out, width, totalHeight, footerLine, 14, footY + Math.floor((footH - textH) / 2), scale, muted);
  }

  return { width, height: totalHeight, data: out };
}

/** Bilinear RGB resizer returning raw RGB Uint8Array (width, height, srcRgb, dstW, dstH). */
export function resizeRgbBilinear(width, height, srcRgb, dstW, dstH) {
  if (dstW <= 0 || dstH <= 0) throw new Error('isp_codec_invalid_resize');
  if (dstW === width && dstH === height) return new Uint8Array(srcRgb);
  const out = new Uint8Array(dstW * dstH * 3);
  const xRatio = (width - 1) / Math.max(1, dstW - 1);
  const yRatio = (height - 1) / Math.max(1, dstH - 1);
  for (let y = 0; y < dstH; y++) {
    const sy = y * yRatio;
    const y0 = Math.floor(sy);
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * width;
    const row1 = y1 * width;
    for (let x = 0; x < dstW; x++) {
      const sx = x * xRatio;
      const x0 = Math.floor(sx);
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = sx - x0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const i00 = (row0 + x0) * 3;
      const i10 = (row0 + x1) * 3;
      const i01 = (row1 + x0) * 3;
      const i11 = (row1 + x1) * 3;
      const o = (y * dstW + x) * 3;
      out[o] = clampByte(srcRgb[i00] * w00 + srcRgb[i10] * w10 + srcRgb[i01] * w01 + srcRgb[i11] * w11);
      out[o + 1] = clampByte(srcRgb[i00 + 1] * w00 + srcRgb[i10 + 1] * w10 + srcRgb[i01 + 1] * w01 + srcRgb[i11 + 1] * w11);
      out[o + 2] = clampByte(srcRgb[i00 + 2] * w00 + srcRgb[i10 + 2] * w10 + srcRgb[i01 + 2] * w01 + srcRgb[i11 + 2] * w11);
    }
  }
  return out;
}

/** Clean bilinear RGB downscaler (even output dimensions, pure JS). */
export function resizeRgb(rgb, srcW, srcH, maxWidth = 840) {
  if (srcW <= maxWidth) return { width: srcW, height: srcH, data: rgb };
  const scale = maxWidth / srcW;
  const dstW = Math.max(2, Math.round(srcW * scale) & ~1);
  const dstH = Math.max(2, Math.round(srcH * scale) & ~1);
  return { width: dstW, height: dstH, data: resizeRgbBilinear(srcW, srcH, rgb, dstW, dstH) };
}

/** Decode PNG or Baseline JPEG automatically by magic header bytes or extension hint (pure JS). */
export function decodeImageBuffer(buf, extHint = '') {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIG)) return decodePng(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return decodeJpeg(bytes);
  const ext = String(extHint).toLowerCase();
  if (ext === '.png' || ext === 'png') return decodePng(bytes);
  if (ext === '.jpg' || ext === '.jpeg' || ext === 'jpg' || ext === 'jpeg') return decodeJpeg(bytes);
  throw new Error('isp_codec_unsupported_format');
}

/** Decode PNG or Baseline JPEG automatically by magic header bytes (pure JS). */
export function decodeImageAuto(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIG)) {
    return { ...decodePng(bytes), format: 'png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ...decodeJpeg(bytes), format: 'jpeg' };
  }
  throw new Error('isp_codec_unsupported_format');
}
