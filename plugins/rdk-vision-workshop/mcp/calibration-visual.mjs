import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const CHANNELS = ['R', 'Gr', 'Gb', 'B'];
const CHANNEL_COLORS = {
  R: [225, 29, 72],
  Gr: [22, 163, 74],
  Gb: [13, 148, 136],
  B: [37, 99, 235],
};

// Compact 5x7 uppercase/digits/punctuation bitmap font for crisp zero-dep PNG labels.
const FONT = {
  ' ': [0,0,0,0,0,0,0],
  '0': [14,17,19,21,25,17,14], '1': [4,12,4,4,4,4,14], '2': [14,17,1,6,8,16,31],
  '3': [14,17,1,6,1,17,14], '4': [2,6,10,18,31,2,2], '5': [31,16,30,1,1,17,14],
  '6': [6,8,16,30,17,17,14], '7': [31,1,2,4,8,8,8], '8': [14,17,17,14,17,17,14],
  '9': [14,17,17,15,1,2,12],
  'A': [14,17,17,31,17,17,17], 'B': [30,17,17,30,17,17,30], 'C': [14,17,16,16,16,17,14],
  'D': [30,17,17,17,17,17,30], 'E': [31,16,16,30,16,16,31], 'F': [31,16,16,30,16,16,16],
  'G': [14,17,16,23,17,17,15], 'H': [17,17,17,31,17,17,17], 'I': [14,4,4,4,4,4,14],
  'J': [7,2,2,2,18,18,12], 'K': [17,18,20,24,20,18,17], 'L': [16,16,16,16,16,16,31],
  'M': [17,27,21,21,17,17,17], 'N': [17,25,21,19,17,17,17], 'O': [14,17,17,17,17,17,14],
  'P': [30,17,17,30,16,16,16], 'Q': [14,17,17,17,21,18,13], 'R': [30,17,17,30,20,18,17],
  'S': [15,16,16,14,1,1,30], 'T': [31,4,4,4,4,4,4], 'U': [17,17,17,17,17,17,14],
  'V': [17,17,17,17,17,10,4], 'W': [17,17,17,21,21,27,17], 'X': [17,17,10,4,10,17,17],
  'Y': [17,17,10,4,4,4,4], 'Z': [31,1,2,4,8,16,31],
  '.': [0,0,0,0,0,12,12], ',': [0,0,0,0,4,4,8], ':': [0,4,4,0,4,4,0],
  '-': [0,0,0,31,0,0,0], '+': [0,4,4,31,4,4,0], '/': [1,2,2,4,8,8,16],
  '=': [0,0,31,0,31,0,0], '(': [2,4,8,8,8,4,2], ')': [8,4,2,2,2,4,8],
  '%': [25,25,2,4,8,19,19], '_': [0,0,0,0,0,0,31], 'x': [0,0,17,10,4,10,17],
};

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}
function encodePng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createCanvas(width, height, bg = [248, 250, 252]) {
  const buf = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    buf[i * 3] = bg[0]; buf[i * 3 + 1] = bg[1]; buf[i * 3 + 2] = bg[2];
  }
  const setPx = (x, y, c) => {
    const ix = Math.round(x), iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
    const o = (iy * width + ix) * 3;
    buf[o] = c[0]; buf[o + 1] = c[1]; buf[o + 2] = c[2];
  };
  const rect = (x, y, w, h, c) => {
    const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(width, Math.round(x + w)), y1 = Math.min(height, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const o = (yy * width + xx) * 3;
        buf[o] = c[0]; buf[o + 1] = c[1]; buf[o + 2] = c[2];
      }
    }
  };
  const border = (x, y, w, h, c) => {
    rect(x, y, w, 1, c); rect(x, y + h - 1, w, 1, c);
    rect(x, y, 1, h, c); rect(x + w - 1, y, 1, h, c);
  };
  const text = (str, x, y, c = [15, 23, 42], scale = 2) => {
    let cx = Math.round(x);
    for (const ch of String(str)) {
      const key = ch === 'x' ? 'x' : ch.toUpperCase();
      const rows = FONT[key] ?? FONT[' '];
      for (let r = 0; r < 7; r++) {
        for (let col = 0; col < 5; col++) {
          if (rows[r] & (1 << (4 - col))) rect(cx + col * scale, y + r * scale, scale, scale, c);
        }
      }
      cx += 6 * scale;
    }
  };
  return { width, height, buf, setPx, rect, border, text, toPng: () => encodePng(width, height, buf) };
}

function heatColor(t) {
  const u = Math.max(0, Math.min(1, t));
  return [
    Math.round(28 + 224 * u),
    Math.round(62 + 112 * u),
    Math.round(116 - 61 * u),
  ];
}

const fmt = (v, d = 3) => (Number.isFinite(v) ? Number(v).toFixed(d) : '--');

export function renderCalibrationResultPng(result) {
  if (!result || typeof result !== 'object') return null;
  const op = result.operation;
  const params = result.parameters ?? {};
  const values = params.values;
  const engine = String(result.executor ?? 'offline').replace(/^cpu-offline-/, '');
  const W = 720, H = 400;
  const canvas = createCanvas(W, H, [248, 250, 252]);
  canvas.rect(0, 0, W, 56, [15, 23, 42]);
  canvas.border(0, 0, W, H, [203, 213, 225]);
  let label = '';

  if (op === 'blc' && CHANNELS.every(c => Number.isFinite(values?.[c]) && values[c] >= 0)) {
    label = `离线黑电平标定结果 (BLC · ${engine})`;
    canvas.text(`BLC RESULT  ENGINE:${engine}`, 24, 21, [248, 250, 252], 2);
    const maxVal = Math.max(1, ...CHANNELS.map(c => values[c]));
    CHANNELS.forEach((ch, idx) => {
      const y = 84 + idx * 66;
      const val = values[ch];
      const spread = params.statistics?.[ch]?.frameMeanSpreadCodes ?? params.statistics?.[ch]?.frameMedianSpreadCodes;
      canvas.rect(24, y, W - 48, 52, [255, 255, 255]);
      canvas.border(24, y, W - 48, 52, [226, 232, 240]);
      canvas.text(ch, 40, y + 18, CHANNEL_COLORS[ch], 2);
      const barX = 96, barW = 340, fillW = Math.max(4, Math.round((val / maxVal) * barW));
      canvas.rect(barX, y + 16, barW, 20, [241, 245, 249]);
      canvas.rect(barX, y + 16, fillW, 20, CHANNEL_COLORS[ch]);
      canvas.text(`${fmt(val, 2)} DN`, 452, y + 12, [15, 23, 42], 2);
      if (Number.isFinite(spread)) canvas.text(`SPREAD ${fmt(spread, 2)}`, 452, y + 34, [100, 116, 139], 1);
    });
    canvas.text('UNIT: RAW DN CODES   UNVERIFIED ON DEVICE', 24, H - 28, [100, 116, 139], 1);
  } else if (op === 'lsc' && Number.isInteger(params.grid?.rows) && Number.isInteger(params.grid?.cols) &&
      CHANNELS.every(c => Array.isArray(values?.[c]) && values[c].length === params.grid.rows)) {
    const { rows, cols } = params.grid;
    label = `离线镜头阴影增益热力图 (LSC ${rows}x${cols} · ${engine})`;
    canvas.text(`LSC GAIN MAP ${rows}x${cols}  ENGINE:${engine}`, 24, 21, [248, 250, 252], 2);
    const flat = CHANNELS.flatMap(c => values[c].flat()).filter(Number.isFinite);
    const low = Math.min(...flat), high = Math.max(...flat);
    const tileW = 152, tileH = 152, gap = 16, startX = 32, startY = 82;
    CHANNELS.forEach((ch, idx) => {
      const tx = startX + idx * (tileW + gap);
      canvas.rect(tx - 4, startY - 4, tileW + 8, tileH + 54, [255, 255, 255]);
      canvas.border(tx - 4, startY - 4, tileW + 8, tileH + 54, [226, 232, 240]);
      const map = values[ch];
      const cellW = tileW / cols, cellH = tileH / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const g = map[r][c];
          const t = high === low ? 0 : (g - low) / (high - low);
          canvas.rect(tx + c * cellW, startY + r * cellH, Math.ceil(cellW), Math.ceil(cellH), heatColor(t));
        }
      }
      const chVals = map.flat();
      const chMin = Math.min(...chVals), chMax = Math.max(...chVals);
      canvas.text(ch, tx + 4, startY + tileH + 8, CHANNEL_COLORS[ch], 2);
      canvas.text(`${fmt(chMin, 2)}-${fmt(chMax, 2)}x`, tx + 38, startY + tileH + 14, [51, 65, 85], 1);
      canvas.text(`CORNER/CTR`, tx + 4, startY + tileH + 30, [100, 116, 139], 1);
    });
    // Shared colorbar
    const barX = 110, barY = 322, barW = 500, barH = 18;
    for (let i = 0; i < barW; i++) canvas.rect(barX + i, barY, 1, barH, heatColor(i / (barW - 1)));
    canvas.border(barX, barY, barW, barH, [148, 163, 184]);
    canvas.text(`${fmt(low, 2)}x`, 32, barY + 2, [15, 23, 42], 2);
    canvas.text(`${fmt(high, 2)}x`, barX + barW + 14, barY + 2, [15, 23, 42], 2);
    canvas.text('WARMER COLOR = HIGHER SHADING COMPENSATION GAIN', 110, 356, [100, 116, 139], 1);
  } else if (op === 'ccm' && Array.isArray(values) && values.length === 3 && values.every(r => Array.isArray(r) && r.length === 3)) {
    label = `离线色彩矩阵标定结果 (CCM 3x3 · ${engine})`;
    canvas.text(`CCM 3x3 MATRIX  ENGINE:${engine}`, 24, 21, [248, 250, 252], 2);
    const rgbNames = ['R', 'G', 'B'];
    const cellW = 160, cellH = 68, startX = 140, startY = 96;
    rgbNames.forEach((n, c) => canvas.text(`IN ${n}`, startX + c * (cellW + 12) + 46, 74, [71, 85, 105], 2));
    for (let r = 0; r < 3; r++) {
      const y = startY + r * (cellH + 12);
      canvas.text(`OUT ${rgbNames[r]}`, 32, y + 26, [71, 85, 105], 2);
      for (let c = 0; c < 3; c++) {
        const v = values[r][c];
        const x = startX + c * (cellW + 12);
        const bg = r === c ? [219, 234, 254] : v < 0 ? [254, 243, 199] : [241, 245, 249];
        canvas.rect(x, y, cellW, cellH, bg);
        canvas.border(x, y, cellW, cellH, r === c ? [59, 130, 246] : [203, 213, 225]);
        canvas.text((v >= 0 ? '+' : '') + fmt(v, 4), x + 20, y + 26, [15, 23, 42], 2);
      }
    }
    const tr = params.statistics?.trainRmseLinear;
    const ho = params.statistics?.heldoutRmseLinear;
    canvas.text(`TRAIN RMSE: ${fmt(tr, 5)}   HELDOUT RMSE: ${fmt(ho, 5)}`, 32, H - 36, [51, 65, 85], 2);
  } else if (op === 'awb' && Array.isArray(values) && values.length > 0) {
    label = `离线白平衡多光源增益结果 (AWB · ${engine})`;
    canvas.text(`AWB GAINS BY CCT  ENGINE:${engine}`, 24, 21, [248, 250, 252], 2);
    const rows = [...values].sort((a, b) => a.colorTemperatureK - b.colorTemperatureK).slice(0, 5);
    const maxGain = Math.max(2, ...rows.flatMap(r => [r.redGain, r.greenGain, r.blueGain]).filter(Number.isFinite));
    rows.forEach((light, idx) => {
      const y = 78 + idx * 58;
      canvas.rect(24, y, W - 48, 48, [255, 255, 255]);
      canvas.border(24, y, W - 48, 48, [226, 232, 240]);
      canvas.text(`${String(light.illuminantId).slice(0, 6)} ${Math.round(light.colorTemperatureK)}K`, 36, y + 16, [15, 23, 42], 2);
      const bx = 250, bw = 280;
      const rg = Math.max(4, Math.round((light.redGain / maxGain) * bw));
      const bg = Math.max(4, Math.round((light.blueGain / maxGain) * bw));
      canvas.rect(bx, y + 8, rg, 12, CHANNEL_COLORS.R);
      canvas.rect(bx, y + 26, bg, 12, CHANNEL_COLORS.B);
      canvas.text(`R:${fmt(light.redGain, 2)}x`, bx + bw + 14, y + 8, CHANNEL_COLORS.R, 1);
      canvas.text(`B:${fmt(light.blueGain, 2)}x`, bx + bw + 14, y + 28, CHANNEL_COLORS.B, 1);
    });
    canvas.text('GREEN GAIN = 1.00x BASELINE   UNVERIFIED ON DEVICE', 24, H - 24, [100, 116, 139], 1);
  } else {
    return null;
  }

  const bytes = canvas.toPng();
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), label };
}
