import zlib from "zlib";

/**
 * Серверный рендерер PNG-графика для авторежима (без браузера и canvas).
 *
 * Строит свечи + EMA20/EMA50 + Bollinger(20,2) + объём и кодирует картинку
 * 1280×720 в PNG (RGB, colorType 2) на чистом JS: zlib.deflateSync + CRC32.
 * Используется планировщиком авторежима: график рисует API-процесс и сразу
 * отправляет PNG vision-провайдеру.
 */

export interface ChartCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema20: number | null;
  ema50: number | null;
  bb_upper: number | null;
  bb_middle: number | null;
  bb_lower: number | null;
}

export interface ChartSummary {
  adx: number | null;
  trend_strength: number | null;
  trend_label: string;
  last_close: number | null;
  last_volume: number | null;
  last_ema20: number | null;
  last_ema50: number | null;
  last_bb_upper: number | null;
  last_bb_middle: number | null;
  last_bb_lower: number | null;
  last_candle: ChartCandle | null;
}

const COLOR_BG: Rgb = [13, 17, 23];
const COLOR_PANEL: Rgb = [22, 27, 34];
const COLOR_GRID: Rgb = [43, 52, 64];
const COLOR_TEXT: Rgb = [230, 237, 243];
const COLOR_MUTED: Rgb = [139, 148, 158];
const COLOR_GREEN: Rgb = [63, 185, 80];
const COLOR_RED: Rgb = [248, 81, 73];
const COLOR_CYAN: Rgb = [88, 166, 255];
const COLOR_PURPLE: Rgb = [188, 140, 255];
const COLOR_YELLOW: Rgb = [240, 185, 11];
const COLOR_GRAY: Rgb = [110, 118, 129];

type Rgb = [number, number, number];

function num(v: unknown, fallback = NaN): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function emaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period || period <= 0) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

/** Свечи из klines Binance Futures (массив [time, open, high, low, close, volume, ...]). */
export function buildChartCandles(klines: any[]): ChartCandle[] {
  const rows = (Array.isArray(klines) ? klines : [])
    .map((k) => ({
      time: num(k?.[0], 0),
      open: num(k?.[1]),
      high: num(k?.[2]),
      low: num(k?.[3]),
      close: num(k?.[4]),
      volume: num(k?.[5], 0),
    }))
    .filter(
      (c) =>
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.close > 0,
    );
  if (rows.length === 0) return [];
  const closes = rows.map((c) => c.close);
  const ema20 = emaSeries(closes, 20);
  const ema50 = emaSeries(closes, 50);
  const bbPeriod = 20;
  return rows.map((c, i) => {
    let bbUpper: number | null = null;
    let bbMiddle: number | null = null;
    let bbLower: number | null = null;
    if (i >= bbPeriod - 1) {
      const slice = closes.slice(i - bbPeriod + 1, i + 1);
      const mean = slice.reduce((a, b) => a + b, 0) / bbPeriod;
      const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / bbPeriod;
      const sd = Math.sqrt(variance);
      bbMiddle = mean;
      bbUpper = mean + 2 * sd;
      bbLower = mean - 2 * sd;
    }
    return {
      ...c,
      ema20: ema20[i],
      ema50: ema50[i],
      bb_upper: bbUpper,
      bb_middle: bbMiddle,
      bb_lower: bbLower,
    };
  });
}

function computeAdx(candles: ChartCandle[], period = 14): number | null {
  const n = candles.length;
  if (n < period + 1) return null;
  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  for (let i = 1; i < n; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const prevClose = candles[i - 1].close;
    const prevHigh = candles[i - 1].high;
    const prevLow = candles[i - 1].low;
    tr.push(Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose)));
    const up = h - prevHigh;
    const down = prevLow - l;
    plusDm.push(up > down && up > 0 ? up : 0);
    minusDm.push(down > up && down > 0 ? down : 0);
  }
  if (tr.length < period) return null;
  const smooth = (arr: number[]): number[] => {
    const out: number[] = new Array(arr.length).fill(NaN);
    let s = 0;
    for (let i = 0; i < period; i++) s += arr[i];
    out[period - 1] = s;
    for (let i = period; i < arr.length; i++) {
      s = s - s / period + arr[i];
      out[i] = s;
    }
    return out;
  };
  const trS = smooth(tr);
  const plusS = smooth(plusDm);
  const minusS = smooth(minusDm);
  const dx: number[] = [];
  for (let i = period - 1; i < tr.length; i++) {
    if (!Number.isFinite(trS[i]) || trS[i] <= 0) continue;
    const pdi = (plusS[i] / trS[i]) * 100;
    const mdi = (minusS[i] / trS[i]) * 100;
    const denom = pdi + mdi;
    dx.push(denom > 0 ? (Math.abs(pdi - mdi) / denom) * 100 : 0);
  }
  if (dx.length === 0) return null;
  if (dx.length < period) {
    return dx.reduce((a, b) => a + b, 0) / dx.length;
  }
  let adx = 0;
  for (let i = 0; i < period; i++) adx += dx[i];
  adx /= period;
  for (let i = period; i < dx.length; i++) {
    adx = (adx * (period - 1) + dx[i]) / period;
  }
  return Number.isFinite(adx) ? Number(adx.toFixed(2)) : null;
}

function adxLabel(adx: number | null): string {
  if (adx == null) return "нет данных";
  if (adx < 20) return "слабый тренд";
  if (adx < 25) return "формирующийся тренд";
  if (adx < 40) return "сильный тренд";
  return "очень сильный тренд";
}

/** Сводка индикаторов для текстовой части промпта ИИ. */
export function summarizeChart(candles: ChartCandle[]): ChartSummary {
  const last = candles.length ? candles[candles.length - 1] : null;
  const adx = computeAdx(candles);
  return {
    adx,
    trend_strength: adx,
    trend_label: adxLabel(adx),
    last_close: last ? last.close : null,
    last_volume: last ? last.volume : null,
    last_ema20: last ? last.ema20 : null,
    last_ema50: last ? last.ema50 : null,
    last_bb_upper: last ? last.bb_upper : null,
    last_bb_middle: last ? last.bb_middle : null,
    last_bb_lower: last ? last.bb_lower : null,
    last_candle: last,
  };
}

// ── 5×7 bitmap font (только заглавные латиница/цифры/пунктуация) ────────────

const FONT: Record<string, string[]> = {
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  ".": ["00000", "00000", "00000", "00000", "00000", "00110", "00110"],
  ",": ["00000", "00000", "00000", "00000", "00110", "00100", "01000"],
  ":": ["00000", "00110", "00110", "00000", "00110", "00110", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "$": ["00100", "01111", "10100", "01110", "00101", "11110", "00100"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "(": ["00010", "00100", "01000", "01000", "01000", "00100", "00010"],
  ")": ["01000", "00100", "00010", "00010", "00010", "00100", "01000"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  "#": ["01010", "01010", "11111", "01010", "11111", "01010", "01010"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  _: ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  "|": ["00100", "00100", "00100", "00100", "00100", "00100", "00100"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
  "*": ["00000", "10101", "01110", "11111", "01110", "10101", "00000"],
};

class Raster {
  readonly width: number;
  readonly height: number;
  readonly pixels: Buffer;

  constructor(width: number, height: number, bg: Rgb) {
    this.width = width;
    this.height = height;
    this.pixels = Buffer.alloc(width * height * 3);
    this.fillRect(0, 0, width, height, bg);
  }

  setPixel(x: number, y: number, color: Rgb): void {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= this.width || yi >= this.height) return;
    const idx = (yi * this.width + xi) * 3;
    this.pixels[idx] = color[0];
    this.pixels[idx + 1] = color[1];
    this.pixels[idx + 2] = color[2];
  }

  fillRect(x: number, y: number, w: number, h: number, color: Rgb): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const idx = (yy * this.width + xx) * 3;
        this.pixels[idx] = color[0];
        this.pixels[idx + 1] = color[1];
        this.pixels[idx + 2] = color[2];
      }
    }
  }

  drawLine(x0: number, y0: number, x1: number, y1: number, color: Rgb): void {
    let ax = Math.round(x0);
    let ay = Math.round(y0);
    const bx = Math.round(x1);
    const by = Math.round(y1);
    const dx = Math.abs(bx - ax);
    const dy = Math.abs(by - ay);
    const sx = ax < bx ? 1 : -1;
    const sy = ay < by ? 1 : -1;
    let err = dx - dy;
    for (let guard = 0; guard < 10000; guard++) {
      this.setPixel(ax, ay, color);
      if (ax === bx && ay === by) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        ax += sx;
      }
      if (e2 < dx) {
        err += dx;
        ay += sy;
      }
    }
  }

  drawText(
    text: string,
    x: number,
    y: number,
    color: Rgb,
    scale = 1,
  ): number {
    const s = Math.max(1, Math.floor(scale));
    let cx = Math.round(x);
    for (const rawCh of String(text ?? "").toUpperCase()) {
      const glyph = FONT[rawCh] ?? FONT["?"];
      for (let gy = 0; gy < 7; gy++) {
        const row = glyph[gy];
        for (let gx = 0; gx < 5; gx++) {
          if (row[gx] === "1") {
            this.fillRect(cx + gx * s, y + gy * s, s, s, color);
          }
        }
      }
      cx += 6 * s;
    }
    return cx;
  }
}

// ── PNG encoder ─────────────────────────────────────────────────────────────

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

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

export function encodePngRgb(width: number, height: number, rgb: Buffer): Buffer {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    rgb.copy(raw, rowStart + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: Truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function fmtPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1000) return v.toFixed(1);
  if (abs >= 100) return v.toFixed(2);
  if (abs >= 1) return v.toFixed(4);
  return v.toFixed(6);
}

export interface RenderChartInput {
  symbol: string;
  timeframe: string;
  candles: ChartCandle[];
  width?: number;
  height?: number;
}

/** Рисует график и возвращает PNG Buffer. */
export function renderChartPng(input: RenderChartInput): Buffer {
  const width = Math.max(640, Math.floor(input.width ?? 1280));
  const height = Math.max(360, Math.floor(input.height ?? 720));
  const img = new Raster(width, height, COLOR_BG);
  const symbol = String(input.symbol || "").toUpperCase();
  const timeframe = String(input.timeframe || "15m").toUpperCase();
  const candles = Array.isArray(input.candles) ? input.candles : [];

  const padL = 20;
  const axisW = 96;
  const plotR = width - axisW - 12;
  const mainTop = 64;
  const mainBottom = Math.round(height * 0.72);
  const volTop = mainBottom + 28;
  const volBottom = height - 58;

  // Заголовок
  img.drawText(`${symbol}  ${timeframe}  AI CHART`, padL, 14, COLOR_TEXT, 2);
  img.drawText("EMA20", padL + 470, 14, COLOR_CYAN, 1);
  img.drawText("EMA50", padL + 548, 14, COLOR_PURPLE, 1);
  img.drawText("BB(20,2)", padL + 626, 14, COLOR_YELLOW, 1);
  img.drawText("VOL", padL, 14, COLOR_MUTED, 1);

  // Панели
  img.fillRect(padL, mainTop, plotR - padL, mainBottom - mainTop, COLOR_PANEL);
  img.fillRect(padL, volTop, plotR - padL, volBottom - volTop, COLOR_PANEL);

  if (candles.length === 0) {
    img.drawText("NO DATA", padL + 20, mainTop + 20, COLOR_RED, 2);
    return encodePngRgb(width, height, img.pixels);
  }

  let minPrice = Number.POSITIVE_INFINITY;
  let maxPrice = Number.NEGATIVE_INFINITY;
  for (const c of candles) {
    if (Number.isFinite(c.low)) minPrice = Math.min(minPrice, c.low);
    if (Number.isFinite(c.high)) maxPrice = Math.max(maxPrice, c.high);
    if (c.bb_upper != null && Number.isFinite(c.bb_upper)) {
      maxPrice = Math.max(maxPrice, c.bb_upper);
    }
    if (c.bb_lower != null && Number.isFinite(c.bb_lower)) {
      minPrice = Math.min(minPrice, c.bb_lower);
    }
  }
  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || maxPrice <= minPrice) {
    const last = candles[candles.length - 1];
    const base = Number.isFinite(last.close) && last.close > 0 ? last.close : 1;
    minPrice = base * 0.99;
    maxPrice = base * 1.01;
  }
  const span = maxPrice - minPrice;
  minPrice -= span * 0.04;
  maxPrice += span * 0.04;
  const priceSpan = maxPrice - minPrice || 1;

  const yPrice = (p: number): number =>
    mainTop + ((maxPrice - p) / priceSpan) * (mainBottom - mainTop);
  const n = candles.length;
  const plotW = plotR - padL;
  const barW = plotW / n;
  const xCenter = (i: number): number => padL + (i + 0.5) * barW;

  // Горизонтальная сетка и цены справа
  const hLines = 6;
  for (let i = 0; i <= hLines; i++) {
    const y = mainTop + ((mainBottom - mainTop) * i) / hLines;
    img.drawLine(padL, y, plotR, y, COLOR_GRID);
    const price = maxPrice - (priceSpan * i) / hLines;
    img.drawText(fmtPrice(price), plotR + 8, Math.max(mainTop - 3, y - 3), COLOR_MUTED, 1);
  }
  const vLines = 8;
  for (let i = 0; i <= vLines; i++) {
    const x = padL + (plotW * i) / vLines;
    img.drawLine(x, mainTop, x, mainBottom, COLOR_GRID);
  }

  // Bollinger bands (жёлтые/серая средняя)
  const drawSeries = (getter: (c: ChartCandle) => number | null, color: Rgb): void => {
    let prev: { x: number; y: number } | null = null;
    for (let i = 0; i < n; i++) {
      const v = getter(candles[i]);
      if (v == null || !Number.isFinite(v)) {
        prev = null;
        continue;
      }
      const cur = { x: xCenter(i), y: yPrice(v) };
      if (prev) img.drawLine(prev.x, prev.y, cur.x, cur.y, color);
      prev = cur;
    }
  };
  drawSeries((c) => c.bb_upper, COLOR_YELLOW);
  drawSeries((c) => c.bb_lower, COLOR_YELLOW);
  drawSeries((c) => c.bb_middle, COLOR_GRAY);

  // Объём
  let maxVol = 0;
  for (const c of candles) {
    if (Number.isFinite(c.volume)) maxVol = Math.max(maxVol, c.volume);
  }
  if (maxVol <= 0) maxVol = 1;
  const volH = volBottom - volTop;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const h = Math.max(1, Math.round((Math.max(0, c.volume) / maxVol) * (volH - 4)));
    const color: Rgb = c.close >= c.open ? COLOR_GREEN : COLOR_RED;
    const w = Math.max(1, Math.min(10, Math.floor(barW * 0.7)));
    img.fillRect(xCenter(i) - w / 2, volBottom - h, w, h, color);
  }
  img.drawLine(padL, volBottom, plotR, volBottom, COLOR_GRID);

  // Свечи
  const bodyW = Math.max(1, Math.min(9, Math.floor(barW * 0.68)));
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const x = xCenter(i);
    const up = c.close >= c.open;
    const color: Rgb = up ? COLOR_GREEN : COLOR_RED;
    const yHigh = yPrice(c.high);
    const yLow = yPrice(c.low);
    img.drawLine(x, yHigh, x, yLow, color);
    const yOpen = yPrice(c.open);
    const yClose = yPrice(c.close);
    const top = Math.min(yOpen, yClose);
    const h = Math.max(1, Math.abs(yClose - yOpen));
    img.fillRect(x - bodyW / 2, top, bodyW, h, color);
  }

  // EMA20/EMA50 поверх свечей
  drawSeries((c) => c.ema20, COLOR_CYAN);
  drawSeries((c) => c.ema50, COLOR_PURPLE);

  // Линия последней цены + подпись на оси
  const last = candles[n - 1];
  const lastY = yPrice(last.close);
  img.drawLine(padL, lastY, plotR, lastY, [90, 100, 115]);
  const label = fmtPrice(last.close);
  const labelColor: Rgb = last.close >= last.open ? COLOR_GREEN : COLOR_RED;
  img.fillRect(plotR + 2, lastY - 8, axisW - 4, 16, labelColor);
  img.drawText(label, plotR + 6, lastY - 3, COLOR_BG, 1);

  // Нижние подписи OHLC
  const ohlc = `O ${fmtPrice(last.open)}  H ${fmtPrice(last.high)}  L ${fmtPrice(last.low)}  C ${fmtPrice(last.close)}  V ${Math.round(last.volume)}`;
  img.drawText(ohlc, padL, height - 30, COLOR_TEXT, 1);
  img.drawText(
    `${symbol} ${timeframe} · server-rendered · ${n} candles`,
    padL,
    height - 16,
    COLOR_MUTED,
    1,
  );

  return encodePngRgb(width, height, img.pixels);
}

/** PNG в data URL для vision-провайдеров. */
export function renderChartDataUrl(input: RenderChartInput): string {
  const png = renderChartPng(input);
  return `data:image/png;base64,${png.toString("base64")}`;
}
