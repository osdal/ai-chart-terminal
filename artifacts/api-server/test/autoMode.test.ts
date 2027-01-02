import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "auto-mode-test-"));
const SITE_FILE = path.join(TMP_DIR, "site_mode_live.json");
const AUTO_FILE = path.join(TMP_DIR, "auto_mode_live.json");
const DB_FILE = path.join(TMP_DIR, "bot_test.db");
const ENV_FILE = path.join(TMP_DIR, ".env.live");
const TESTNET_ENV_FILE = path.join(TMP_DIR, ".env.testnet");

process.env.BOT_ENV = "live";
process.env.DATABASE_PATH = DB_FILE;
process.env.SITE_MODE_FILE = SITE_FILE;
process.env.AUTO_MODE_FILE = AUTO_FILE;
process.env.SETTINGS_ENV_FILE = ENV_FILE;
process.env.SETTINGS_ADMIN_TOKEN = "auto-admin-token";
process.env.BOT_SETTINGS_DIR = path.join(TMP_DIR, "data");
process.env.BOT_SETTINGS_SKIP_DB = "1";
process.env.AI_FREE_USAGE_DIR = TMP_DIR;
process.env.AI_FREE_USAGE_FILE = path.join(TMP_DIR, "ai_free_usage_live.json");

fs.rmSync(SITE_FILE, { force: true });
fs.rmSync(AUTO_FILE, { force: true });
fs.rmSync(DB_FILE, { force: true });

function makeCandles(n = 60): number[][] {
  const out: number[][] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const open = price;
    const close = price + (i % 2 === 0 ? 0.8 : -0.4);
    const high = Math.max(open, close) + 0.5;
    const low = Math.min(open, close) - 0.5;
    out.push([1_700_000_000_000 + i * 900_000, open, high, low, close, 100 + i]);
    price = close;
  }
  return out;
}

test("chartImage: сборка свечей с EMA/BB и корректный PNG 1280×720", async () => {
  const chart = await import("../src/lib/chartImage.ts");
  const candles = chart.buildChartCandles(makeCandles(60));
  assert.equal(candles.length, 60);
  assert.equal(candles[19].ema20 != null, true);
  assert.equal(candles[18].ema20, null);
  assert.equal(candles[49].ema50 != null, true);
  assert.equal(candles[48].ema50, null);
  assert.ok(candles[59].bb_upper! > candles[59].bb_lower!);

  const summary = chart.summarizeChart(candles);
  assert.ok(summary.last_close != null && summary.last_close > 0);
  assert.ok(summary.adx != null && summary.adx > 0);

  const png = chart.renderChartPng({
    symbol: "BTCUSDT",
    timeframe: "15m",
    candles,
  });
  assert.ok(Buffer.isBuffer(png));
  assert.deepEqual(
    Array.from(png.subarray(0, 8)),
    [137, 80, 78, 71, 13, 10, 26, 10],
  );
  // IHDR: width/height идут сразу после сигнатуры (8) + длина (4) + тип (4).
  assert.equal(png.readUInt32BE(16), 1280);
  assert.equal(png.readUInt32BE(20), 720);

  const url = chart.renderChartDataUrl({
    symbol: "BTCUSDT",
    timeframe: "15m",
    candles,
  });
  assert.match(url, /^data:image\/png;base64,/);
  const decoded = Buffer.from(url.split(",")[1], "base64");
  assert.equal(decoded.readUInt32BE(16), 1280);
  assert.equal(decoded.readUInt32BE(20), 720);

  // Пустой график тоже валидный PNG.
  const empty = chart.renderChartPng({ symbol: "ETHUSDT", timeframe: "15m", candles: [] });
  assert.deepEqual(Array.from(empty.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
});

test("selectAutoPairs: топ-3 по каждому из 4 рейтингов, дедупликация и объединение picked_by", async () => {
  const { selectAutoPairs } = await import("../src/lib/autoMode.ts");
  const indicators: any[] = [
    { symbol: "AAAUSDT", recommendation_score: 90, atr_pct: 1, ema_dev_pct: 10, move_pct: 1, price: 1 },
    { symbol: "BBBUSDT", recommendation_score: 80, atr_pct: 5, ema_dev_pct: -1, move_pct: 2, price: 1 },
    { symbol: "CCCUSDT", recommendation_score: 70, atr_pct: 2, ema_dev_pct: 2, move_pct: 9, price: 1 },
    { symbol: "DDDUSDT", recommendation_score: 60, atr_pct: 4, ema_dev_pct: -8, move_pct: 3, price: 1 },
    { symbol: "EEEUSDT", recommendation_score: 50, atr_pct: 3, ema_dev_pct: 1, move_pct: 4, price: 1 },
    { symbol: "FFFUSDT", recommendation_score: 40, atr_pct: 6, ema_dev_pct: 3, move_pct: -7, price: 1 },
  ];
  const selected = selectAutoPairs(indicators);
  const bySymbol = new Map(selected.map((c: any) => [c.symbol, c]));
  // score top3: AAA, BBB, CCC
  assert.ok(bySymbol.has("AAAUSDT"));
  assert.ok(bySymbol.has("BBBUSDT"));
  assert.ok(bySymbol.has("CCCUSDT"));
  // atr top3: FFF(6), BBB(5), DDD(4)
  assert.ok(bySymbol.has("FFFUSDT"));
  assert.ok(bySymbol.has("DDDUSDT"));
  // |ema_dev| top3: AAA(10), DDD(8), FFF(3)
  assert.ok(bySymbol.get("AAAUSDT")!.picked_by.includes("recommendation_score"));
  assert.ok(bySymbol.get("AAAUSDT")!.picked_by.includes("ema_dev_pct"));
  // |move| top3: CCC(9), FFF(7), EEE(4)
  assert.ok(bySymbol.has("EEEUSDT"));
  assert.equal(selected.length, 6);
  assert.equal(
    selected.filter((c: any) => c.symbol === "AAAUSDT").length,
    1,
    "дубликаты объединяются",
  );
  // Максимум 12 уникальных пар: 4 рейтинга × топ-3 без пересечений.
  const many: any[] = [];
  for (let i = 0; i < 3; i++) {
    many.push({
      symbol: `R${i}USDT`,
      recommendation_score: 100 - i,
      atr_pct: 0.1,
      ema_dev_pct: 0.1,
      move_pct: 0.1,
    });
    many.push({
      symbol: `A${i}USDT`,
      recommendation_score: 1,
      atr_pct: 10 - i,
      ema_dev_pct: 0.1,
      move_pct: 0.1,
    });
    many.push({
      symbol: `E${i}USDT`,
      recommendation_score: 1,
      atr_pct: 0.1,
      ema_dev_pct: 100 - i,
      move_pct: 0.1,
    });
    many.push({
      symbol: `M${i}USDT`,
      recommendation_score: 1,
      atr_pct: 0.1,
      ema_dev_pct: 0.1,
      move_pct: 100 - i,
    });
  }
  const maxSelected = selectAutoPairs(many);
  assert.equal(maxSelected.length, 12);
  for (const symbol of ["R0USDT", "A1USDT", "E2USDT", "M2USDT"]) {
    assert.ok(maxSelected.some((c: any) => c.symbol === symbol));
  }
});

test("parseAutoAiRecommendation: JSON-схема, отсутствующий order_type и plain-text fallback", async () => {
  const { parseAutoAiRecommendation } = await import("../src/lib/autoMode.ts");

  const ok = parseAutoAiRecommendation(
    '```json\n{"direction":"LONG","order_type":"market","entry":100,"sl":95,"tp":110,"confidence":0.72,"reason":"пробой"}\n```',
  );
  assert.equal(ok.error, null);
  assert.equal(ok.rec?.direction, "LONG");
  assert.equal(ok.rec?.order_type, "market");
  assert.equal(ok.rec?.sl, 95);
  assert.equal(ok.rec?.tp, 110);
  assert.equal(ok.rec?.confidence, 0.72);

  const plain = parseAutoAiRecommendation(
    "SHORT\nТип ордера: limit\nЦена входа: 105\nSL: 110\nTP: 90",
  );
  assert.equal(plain.error, null);
  assert.equal(plain.rec?.direction, "SHORT");
  assert.equal(plain.rec?.order_type, "limit");
  assert.equal(plain.rec?.entry, 105);
  assert.equal(plain.rec?.sl, 110);
  assert.equal(plain.rec?.tp, 90);

  const wait = parseAutoAiRecommendation(
    '{"direction":"WAIT","order_type":null,"entry":null,"sl":null,"tp":null,"confidence":0.1,"reason":"нет сетапа"}',
  );
  assert.equal(wait.rec?.direction, "WAIT");
  assert.equal(wait.rec?.order_type, null);

  const noOrderType = parseAutoAiRecommendation(
    '{"direction":"LONG","entry":100,"sl":95,"tp":110,"confidence":0.5,"reason":"test"}',
  );
  assert.equal(noOrderType.error, null);
  assert.equal(noOrderType.rec?.order_type, null, "без order_type сигнал не исполняется");

  const noSl = parseAutoAiRecommendation(
    '{"direction":"LONG","order_type":"market","entry":100,"tp":110}',
  );
  assert.equal(noSl.rec, null);
  assert.match(noSl.error || "", /sl и tp/i);

  const textMarket = parseAutoAiRecommendation(
    "LONG\nSL: 95\nTP: 110\nВход по рынку (market)",
  );
  assert.equal(textMarket.rec?.direction, "LONG");
  assert.equal(textMarket.rec?.order_type, "market");
  assert.equal(textMarket.rec?.sl, 95);
  assert.equal(textMarket.rec?.tp, 110);
});

test("computeSlTpPct: пересчёт абсолютных SL/TP в проценты и проверка стороны/диапазона", async () => {
  const { computeSlTpPct } = await import("../src/lib/autoMode.ts");

  let r = computeSlTpPct({ direction: "LONG", entry: 100, sl: 95, tp: 110 });
  assert.equal(r.ok, true);
  assert.equal(r.base, 100);
  assert.equal(r.sl_pct, 5);
  assert.equal(r.tp_pct, 10);

  r = computeSlTpPct({ direction: "SHORT", entry: 100, sl: 105, tp: 90 });
  assert.equal(r.ok, true);
  assert.equal(r.sl_pct, 5);
  assert.equal(r.tp_pct, 10);

  // Без entry база — текущая цена.
  r = computeSlTpPct({ direction: "LONG", entry: null, currentPrice: 200, sl: 190, tp: 220 });
  assert.equal(r.ok, true);
  assert.equal(r.base, 200);
  assert.equal(r.sl_pct, 5);
  assert.equal(r.tp_pct, 10);

  // Неправильная сторона.
  r = computeSlTpPct({ direction: "LONG", entry: 100, sl: 105, tp: 110 });
  assert.equal(r.ok, false);
  assert.match(r.error || "", /LONG SL/i);
  r = computeSlTpPct({ direction: "SHORT", entry: 100, sl: 95, tp: 90 });
  assert.equal(r.ok, false);
  assert.match(r.error || "", /SHORT SL/i);

  // Выход за диапазон (0,100)%.
  r = computeSlTpPct({ direction: "LONG", entry: 100, sl: 95, tp: 500 });
  assert.equal(r.ok, false);
  assert.match(r.error || "", /TP%/);

  // Нет базы/некорректные цены.
  r = computeSlTpPct({ direction: "LONG", entry: null, currentPrice: null, sl: 95, tp: 110 });
  assert.equal(r.ok, false);
  r = computeSlTpPct({ direction: "LONG", entry: 100, sl: 0, tp: 110 });
  assert.equal(r.ok, false);
});

test("resolveAutoAiProvider: auto-выбор и явный провайдер с моделью", async () => {
  const { resolveAutoAiProvider } = await import("../src/lib/autoMode.ts");

  const keysOf =
    (set: string[]) =>
    (p: string): boolean =>
      set.includes(p);

  let r = resolveAutoAiProvider("auto", "ignored", keysOf(["openrouter_paid", "gemini"]) as any);
  assert.equal(r.provider, "openrouter_paid");
  assert.equal(r.configured, true);
  assert.equal(r.model, "google/gemini-2.5-flash");

  r = resolveAutoAiProvider("auto", "ignored", keysOf(["gemini", "openrouter", "groq"]) as any);
  assert.equal(r.provider, "gemini");

  r = resolveAutoAiProvider("auto", "", keysOf([]) as any);
  assert.equal(r.configured, false);
  assert.ok(r.reason && /API-ключ/.test(r.reason));

  r = resolveAutoAiProvider("groq", "my-model", keysOf(["groq"]) as any);
  assert.equal(r.provider, "groq");
  assert.equal(r.model, "my-model");
  assert.equal(r.configured, true);

  r = resolveAutoAiProvider("gemini", "", keysOf(["gemini"]) as any);
  assert.equal(r.provider, "gemini");
  assert.ok(r.model.length > 0);
  assert.equal(r.configured, true);

  r = resolveAutoAiProvider("openrouter_paid", "", keysOf([]) as any);
  assert.equal(r.configured, false);
  assert.match(r.reason || "", /PAID_AI_OPENROUTER_API_KEY/);
});

test("availableEntrySlots: учитывает оба лимита и 0 как без ограничения", async () => {
  const { availableEntrySlots } = await import("../src/lib/autoMode.ts");
  assert.equal(
    availableEntrySlots({
      max_positions: 5,
      occupied: 3,
      max_positions_with_expired: 10,
      total_open: 7,
    }),
    2,
  );
  assert.equal(
    availableEntrySlots({
      max_positions: 5,
      occupied: 3,
      max_positions_with_expired: 6,
      total_open: 5,
    }),
    1,
  );
  assert.equal(
    availableEntrySlots({
      max_positions: 0,
      occupied: 50,
      max_positions_with_expired: 4,
      total_open: 2,
    }),
    2,
  );
  assert.equal(
    availableEntrySlots({
      max_positions: 5,
      occupied: 5,
      max_positions_with_expired: 0,
      total_open: 50,
    }),
    0,
  );
  assert.equal(
    availableEntrySlots({
      max_positions: 0,
      occupied: 5,
      max_positions_with_expired: 0,
      total_open: 5,
    }),
    null,
  );
});

test("cancelPendingAutoOrders: отменяет только pending auto, не трогая manual и claimed", async () => {
  const { db, manualOrdersTable } = await import("@workspace/db");
  const { ensureManualOrdersTable, cancelPendingAutoOrders } = await import(
    "../src/lib/manualOrders.ts"
  );
  await ensureManualOrdersTable();
  const now = new Date().toISOString();
  const base = {
    symbol: "TESTUSDT",
    side: "LONG",
    volume_usd: 10,
    sl_pct: 1,
    tp_pct: 2,
    order_type: "market",
    created_at: now,
  };
  await db.insert(manualOrdersTable).values([
    { ...base, symbol: "MANUALUSDT", status: "pending", source: "manual" },
    { ...base, symbol: "AUTOOLDUSDT", status: "pending", source: "auto" },
    { ...base, symbol: "AUTOCLAIMUSDT", status: "claimed", source: "auto" },
    { ...base, symbol: "AUTODONEUSDT", status: "done", source: "auto" },
  ]);
  const cancelled = await cancelPendingAutoOrders("cancelled: test");
  assert.equal(cancelled, 1);
  const rows = await db.select().from(manualOrdersTable);
  const bySymbol = new Map(rows.map((r) => [r.symbol, r]));
  assert.equal(bySymbol.get("MANUALUSDT")?.status, "pending");
  assert.equal(bySymbol.get("AUTOOLDUSDT")?.status, "cancelled");
  assert.equal(bySymbol.get("AUTOOLDUSDT")?.note, "cancelled: test");
  assert.equal(bySymbol.get("AUTOCLAIMUSDT")?.status, "claimed");
  assert.equal(bySymbol.get("AUTODONEUSDT")?.status, "done");
});

test("HTTP /api/auto-mode: PUT включения запрещён без активного PRO, настройки сохраняются", async () => {
  const express = (await import("express")).default;
  const siteMode = await import("../src/lib/siteMode.ts");
  const autoMode = await import("../src/lib/autoMode.ts");
  const autoModeRouter = (await import("../src/routes/auto-mode.ts")).default;

  const app = express();
  app.use(express.json());
  app.use("/api/auto-mode", autoModeRouter);
  const server = await new Promise<any>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    "Content-Type": "application/json",
    "x-admin-token": "auto-admin-token",
  };
  async function request(urlPath: string, init: RequestInit = {}) {
    const r = await fetch(`${base}${urlPath}`, init);
    const text = await r.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: r.status, body, text };
  }

  try {
    // Без авторизации доступа нет.
    let r = await request("/api/auto-mode");
    assert.equal(r.status, 401);

    siteMode.setSiteMode("free");
    r = await request("/api/auto-mode", { headers });
    assert.equal(r.status, 200);
    assert.equal(r.body.pro_active, false);
    assert.equal(r.body.enabled, false);

    // Включение в FREE запрещено (403 pro_required).
    r = await request("/api/auto-mode", {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.code, "pro_required");

    // Остальные настройки можно сохранить заранее.
    r = await request("/api/auto-mode", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        volume_usd: 25,
        ai_provider: "gemini",
        ai_model: "gemini-test",
      }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.volume_usd, 25);
    assert.equal(r.body.ai_provider, "gemini");
    assert.equal(r.body.ai_model, "gemini-test");
    assert.equal(r.body.enabled, false);

    // В PRO включение разрешено, next_tick_at назначается сразу.
    siteMode.setSiteMode("pro");
    r = await request("/api/auto-mode", {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, true);
    assert.equal(r.body.pro_active, true);
    assert.ok(r.body.next_tick_at);
    assert.ok(Math.abs(Date.parse(r.body.next_tick_at) - Date.now()) < 5000);

    // Валидация объёма и провайдера.
    r = await request("/api/auto-mode", {
      method: "PUT",
      headers,
      body: JSON.stringify({ volume_usd: 0 }),
    });
    assert.equal(r.status, 400);
    r = await request("/api/auto-mode", {
      method: "PUT",
      headers,
      body: JSON.stringify({ ai_provider: "unknown" }),
    });
    assert.equal(r.status, 400);

    // Выключение очищает next_tick_at и сохраняет настройки.
    r = await request("/api/auto-mode", {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, false);
    assert.equal(r.body.next_tick_at, null);
    assert.equal(r.body.volume_usd, 25);
    const persisted = JSON.parse(fs.readFileSync(AUTO_FILE, "utf8"));
    assert.equal(persisted.enabled, false);
    assert.equal(persisted.volume_usd, 25);
    assert.equal(autoMode.autoModeProActive(), true);
  } finally {
    siteMode.setSiteMode("free");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("POST /api/manual-orders/claim: auto-заявка не выдаётся в FREE и отменяется, в PRO забирается", async () => {
  const express = (await import("express")).default;
  const siteMode = await import("../src/lib/siteMode.ts");
  const { db, manualOrdersTable } = await import("@workspace/db");
  const { ensureManualOrdersTable } = await import("../src/lib/manualOrders.ts");
  const manualOrdersRouter = (await import("../src/routes/manual-orders.ts")).default;
  await ensureManualOrdersTable();

  const app = express();
  app.use(express.json());
  app.use("/api/manual-orders", manualOrdersRouter);
  const server = await new Promise<any>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function claim(symbol: string) {
    const r = await fetch(`${base}/api/manual-orders/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol, claim_token: "tok-test", supports_limit: true }),
    });
    return { status: r.status, body: await r.json() };
  }
  const now = new Date().toISOString();
  const baseOrder = {
    side: "LONG",
    volume_usd: 10,
    sl_pct: 1,
    tp_pct: 2,
    order_type: "market",
    status: "pending",
    created_at: now,
  };
  try {
    // FREE: pending auto отменяется, manual остаётся доступной.
    siteMode.setSiteMode("free");
    await db.insert(manualOrdersTable).values([
      { ...baseOrder, symbol: "AUTOFREEUSDT", source: "auto" },
      { ...baseOrder, symbol: "MANUALFREEUSDT", source: "manual" },
    ]);
    let r = await claim("AUTOFREEUSDT");
    assert.equal(r.status, 200);
    assert.equal(r.body.order, null);
    const rows = await db.select().from(manualOrdersTable);
    const autoFree = rows.find((row) => row.symbol === "AUTOFREEUSDT")!;
    assert.equal(autoFree.status, "cancelled");
    r = await claim("MANUALFREEUSDT");
    assert.equal(r.body.order?.source, "manual");

    // PRO: pending auto забирается и получает статус claimed.
    siteMode.setSiteMode("pro");
    await db
      .insert(manualOrdersTable)
      .values({ ...baseOrder, symbol: "AUTOPROUSDT", source: "auto" });
    r = await claim("AUTOPROUSDT");
    assert.equal(r.status, 200);
    assert.equal(r.body.order?.symbol, "AUTOPROUSDT");
    assert.equal(r.body.order?.source, "auto");
    assert.equal(r.body.order?.status, "claimed");
  } finally {
    siteMode.setSiteMode("free");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("TESTNET (BOT_ENV=testnet, BINANCE_TESTNET=true) — демо PRO: лицензия не нужна, авторежим доступен", async () => {
  const license = await import("../src/lib/license.ts");
  const autoMode = await import("../src/lib/autoMode.ts");
  const aiQuota = await import("../src/lib/aiQuota.ts");
  const manualAi = await import("../src/lib/manualAi.ts");
  const oldBotEnv = process.env.BOT_ENV;
  const oldBinanceTestnet = process.env.BINANCE_TESTNET;
  process.env.BOT_ENV = "testnet";
  process.env.BINANCE_TESTNET = "true";
  try {
    const st = license.licenseStatus();
    assert.equal(st.edition, "pro");
    assert.equal(st.licensed, true);
    assert.equal(st.canStartNewEntries, true);
    assert.equal(st.maxActivePairs, 66);
    assert.equal(st.demo, true);
    assert.equal(autoMode.autoModeProActive(), true);
    const status = autoMode.getAutoModeStatus();
    assert.equal(status.pro_active, true);
    // ДЕМО PRO: автоматический ИИ доступен без квоты.
    const quota = aiQuota.aiQuotaForLicense(st);
    assert.equal(quota.automaticAvailable, true);
    assert.equal(quota.unlimited, true);
    assert.equal(manualAi.manualAiStatus().quota.unlimited, true);
  } finally {
    if (oldBotEnv === undefined) delete process.env.BOT_ENV;
    else process.env.BOT_ENV = oldBotEnv;
    if (oldBinanceTestnet === undefined) delete process.env.BINANCE_TESTNET;
    else process.env.BINANCE_TESTNET = oldBinanceTestnet;
  }
});
