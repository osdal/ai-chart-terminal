import fs from "fs";
import path from "path";
import { db, botsTable, manualOrdersTable, tradesTable } from "@workspace/db";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { PROJECT_ROOT, BOT_ENV } from "../botPaths";
import { logger } from "./logger";
import { licenseBlockMessage, licenseStatus, type LicenseStatus } from "./license";
import { getSymbolIndicators, type SymbolIndicator } from "./marketIndicators";
import { getKlines } from "../adx-lib";
import {
  buildChartCandles,
  renderChartDataUrl,
  summarizeChart,
  type ChartCandle,
  type ChartSummary,
} from "./chartImage";
import {
  analyzeManualOrderImage,
  manualAiDefaultModel,
  manualAiKeyEnvName,
  manualAiProviderHasKey,
  manualAiStatus,
  type ManualAiProvider,
} from "./manualAi";
import { publicManualOrderDefaults } from "./botSettings";
import { ensureManualOrdersTable, cancelPendingAutoOrders } from "./manualOrders";
import { tradingSlotSnapshot, type TradingSlotSnapshot } from "../routes/trading";
import { startBotProcess } from "../routes/bots";

/**
 * Автоматический режим торговли (только PRO).
 *
 * Планировщик живёт в API-процессе (без браузера): раз в 15 минут выбирает
 * пары по рейтингам (15m), сам рисует PNG-график, спрашивает vision-ИИ и
 * создаёт market-заявки source='auto' в manual_orders. Бот забирает заявку,
 * исполняет вход и сопровождает позицию по SL/TP из ответа ИИ.
 *
 * Два независимых окружения LIVE и TESTNET: у каждого свой API-процесс и свой
 * файл состояния data/auto_mode_<env>.json (в тестах путь переопределяется
 * AUTO_MODE_FILE / AUTO_MODE_DIR).
 */

export type AutoAiProviderSetting = "auto" | ManualAiProvider;
export const AUTO_AI_PROVIDER_CHOICES: AutoAiProviderSetting[] = [
  "auto",
  "openrouter_paid",
  "gemini",
  "openrouter",
  "groq",
];

export const AUTO_MODE_HISTORY_LIMIT = 20;

export interface AutoModeSettings {
  enabled: boolean;
  volume_usd: number;
  ai_provider: AutoAiProviderSetting;
  ai_model: string;
}

export interface AutoPairMetrics {
  recommendation_score: number | null;
  atr_pct: number | null;
  ema_dev_pct: number | null;
  move_pct: number | null;
  price: number | null;
  ema_trend: string | null;
  atr_regime: string | null;
}

export interface AutoPairCandidate {
  symbol: string;
  picked_by: string[];
  metrics: AutoPairMetrics;
}

export interface AutoTickPair {
  symbol: string;
  action: string;
  reason: string | null;
  picked_by: string[];
  metrics: AutoPairMetrics | null;
  direction?: "LONG" | "SHORT" | "WAIT" | null;
  order_type?: "market" | "limit" | null;
  order_id?: number | null;
  entry?: number | null;
  sl?: number | null;
  tp?: number | null;
  base_price?: number | null;
  sl_pct?: number | null;
  tp_pct?: number | null;
  volume_usd?: number | null;
  confidence?: number | null;
  provider?: string | null;
  model?: string | null;
  ai_reason?: string | null;
}

export interface AutoTickRecord {
  at: string;
  trigger: string;
  status: "running" | "ok" | "error" | "disabled";
  selected_count: number;
  analyzed: number;
  orders_created: number;
  pairs: AutoTickPair[];
  error: string | null;
  duration_ms: number;
}

export interface AutoModeState extends AutoModeSettings {
  env: string;
  next_tick_at: string | null;
  last_tick_at: string | null;
  last_tick_status: string | null;
  last_error: string | null;
  updated_at: string;
  history: AutoTickRecord[];
}

export interface AutoAiProviderInfo {
  choice: AutoAiProviderSetting;
  provider: ManualAiProvider;
  model: string;
  configured: boolean;
  reason: string | null;
}

export interface AutoAiRecommendation {
  direction: "LONG" | "SHORT" | "WAIT";
  order_type: "market" | "limit" | null;
  entry: number | null;
  sl: number | null;
  tp: number | null;
  confidence: number | null;
  reason: string;
}

export class AutoModeError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "AutoModeError";
    this.status = status;
    this.code = code;
  }
}

// ── Состояние / настройки ───────────────────────────────────────────────────

function autoModeFile(): string {
  const explicit = String(process.env.AUTO_MODE_FILE || "").trim();
  if (explicit) {
    return path.isAbsolute(explicit) ? explicit : path.join(PROJECT_ROOT, explicit);
  }
  const dirRaw = String(process.env.AUTO_MODE_DIR || "").trim();
  const dir = dirRaw
    ? (path.isAbsolute(dirRaw) ? dirRaw : path.join(PROJECT_ROOT, dirRaw))
    : path.join(PROJECT_ROOT, "data");
  return path.join(dir, `auto_mode_${BOT_ENV}.json`);
}

function isProviderChoice(v: unknown): v is AutoAiProviderSetting {
  return typeof v === "string" && (AUTO_AI_PROVIDER_CHOICES as string[]).includes(v);
}

function defaultVolumeUsd(): number {
  try {
    const v = Number(publicManualOrderDefaults(BOT_ENV).volumeUsd);
    if (Number.isFinite(v) && v > 0) return v;
  } catch {
    /* ignore */
  }
  return 10;
}

function normalizeState(raw: unknown): AutoModeState {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const volRaw = Number(obj.volume_usd);
  const volume = Number.isFinite(volRaw) && volRaw > 0 && volRaw <= 10_000_000
    ? volRaw
    : defaultVolumeUsd();
  const provider = isProviderChoice(obj.ai_provider) ? obj.ai_provider : "auto";
  const model = typeof obj.ai_model === "string" ? obj.ai_model.trim().slice(0, 200) : "";
  const history = Array.isArray(obj.history)
    ? (obj.history as AutoTickRecord[]).slice(0, AUTO_MODE_HISTORY_LIMIT)
    : [];
  return {
    env: BOT_ENV,
    enabled: obj.enabled === true,
    volume_usd: volume,
    ai_provider: provider,
    ai_model: model,
    next_tick_at: typeof obj.next_tick_at === "string" ? obj.next_tick_at : null,
    last_tick_at: typeof obj.last_tick_at === "string" ? obj.last_tick_at : null,
    last_tick_status: typeof obj.last_tick_status === "string" ? obj.last_tick_status : null,
    last_error: typeof obj.last_error === "string" ? obj.last_error : null,
    updated_at:
      typeof obj.updated_at === "string" && obj.updated_at
        ? obj.updated_at
        : new Date().toISOString(),
    history,
  };
}

export function readAutoModeState(): AutoModeState {
  try {
    const raw = JSON.parse(fs.readFileSync(autoModeFile(), "utf8"));
    return normalizeState(raw);
  } catch {
    return normalizeState({});
  }
}

function writeAutoModeState(state: AutoModeState): void {
  const file = autoModeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = JSON.stringify(state, null, 2) + "\n";
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, payload, "utf8");
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    fs.writeFileSync(file, payload, "utf8");
  }
}

/** Активный PRO: edition=pro, действующая лицензия и разрешены новые входы. */
export function autoModeProActive(): boolean {
  const lic = licenseStatus();
  return lic.edition === "pro" && lic.licensed && lic.canStartNewEntries;
}

export function autoModePollMs(): number {
  const n = Number(process.env.AUTO_MODE_POLL_MS ?? "5000");
  if (!Number.isFinite(n) || n <= 0) return 5000;
  return Math.max(10, Math.floor(n));
}

export function autoModeIntervalMs(): number {
  const n = Number(process.env.AUTO_MODE_INTERVAL_MS ?? String(15 * 60 * 1000));
  if (!Number.isFinite(n) || n <= 0) return 15 * 60 * 1000;
  return Math.max(10, Math.floor(n));
}

export function autoModeArmWaitMs(): number {
  const raw = process.env.AUTO_MODE_ARM_WAIT_MS;
  if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  // В bot/main.py _ARM_CACHE кэширует armed на 5 с: если процесс уже был
  // запущен и не был вооружён, ждём чуть больше 5 с перед созданием заявки.
  return 5500;
}

// ── Провайдер ИИ ────────────────────────────────────────────────────────────

/**
 * Выбор vision-провайдера для авторежима.
 *  auto: OpenRouter PRO (если есть ключ), иначе бесплатные по квоте
 *        Gemini → OpenRouter-free → Groq; модель — дефолтная для провайдера.
 *  явный провайдер: поле model используется, если задано, иначе дефолт.
 */
export function resolveAutoAiProvider(
  choiceRaw: unknown,
  modelRaw: unknown,
  hasKey: (provider: ManualAiProvider) => boolean = manualAiProviderHasKey,
): AutoAiProviderInfo {
  const rawChoice = String(choiceRaw ?? "").trim().toLowerCase();
  const choice: AutoAiProviderSetting = isProviderChoice(rawChoice) ? rawChoice : "auto";
  if (choice === "auto") {
    const order: ManualAiProvider[] = ["openrouter_paid", "gemini", "openrouter", "groq"];
    const found = order.find((p) => {
      try {
        return hasKey(p);
      } catch {
        return false;
      }
    });
    const provider: ManualAiProvider = found ?? "gemini";
    return {
      choice,
      provider,
      model: manualAiDefaultModel(provider),
      configured: Boolean(found),
      reason: found
        ? null
        : "Не задан API-ключ ни для одного AI-провайдера. Добавьте OpenRouter PRO или бесплатный ключ (Gemini / OpenRouter-free / Groq) на странице /settings.",
    };
  }
  const provider: ManualAiProvider = choice;
  let configured = false;
  try {
    configured = hasKey(provider);
  } catch {
    configured = false;
  }
  const explicitModel = String(modelRaw ?? "").trim().slice(0, 200);
  return {
    choice,
    provider,
    model: explicitModel || manualAiDefaultModel(provider),
    configured,
    reason: configured
      ? null
      : `Не задан API-ключ для ${provider}. Добавьте ${manualAiKeyEnvName(provider)} на странице /settings.`,
  };
}

// ── Рейтинги пар ────────────────────────────────────────────────────────────

/**
 * Выбор пар на тик: топ-3 по каждому из 4 рейтингов (recommendation_score,
 * atr_pct, |ema_dev_pct|, |move_pct|), дубликаты объединяются. Максимум 12
 * уникальных пар; picked_by показывает, какими рейтингами пара выбрана.
 */
export function selectAutoPairs(indicators: SymbolIndicator[]): AutoPairCandidate[] {
  const list = (Array.isArray(indicators) ? indicators : []).filter(
    (i) => i && typeof i.symbol === "string" && i.symbol.trim(),
  );
  const rankings: Array<{ name: string; get: (i: SymbolIndicator) => number | null }> = [
    { name: "recommendation_score", get: (i) => i.recommendation_score },
    { name: "atr_pct", get: (i) => i.atr_pct },
    { name: "ema_dev_pct", get: (i) => (i.ema_dev_pct == null ? null : Math.abs(i.ema_dev_pct)) },
    { name: "move_pct", get: (i) => (i.move_pct == null ? null : Math.abs(i.move_pct)) },
  ];
  const out = new Map<string, AutoPairCandidate>();
  for (const ranking of rankings) {
    const scored = list
      .map((ind) => ({ ind, value: ranking.get(ind) }))
      .filter((x) => x.value != null && Number.isFinite(x.value as number))
      .sort((a, b) => {
        const diff = (b.value as number) - (a.value as number);
        if (diff !== 0) return diff;
        return a.ind.symbol.localeCompare(b.ind.symbol);
      })
      .slice(0, 3);
    for (const { ind } of scored) {
      const symbol = ind.symbol.trim().toUpperCase();
      let item = out.get(symbol);
      if (!item) {
        item = {
          symbol,
          picked_by: [],
          metrics: {
            recommendation_score: ind.recommendation_score ?? null,
            atr_pct: ind.atr_pct ?? null,
            ema_dev_pct: ind.ema_dev_pct ?? null,
            move_pct: ind.move_pct ?? null,
            price: ind.price ?? null,
            ema_trend: ind.ema_trend ?? null,
            atr_regime: ind.atr_regime ?? null,
          },
        };
        out.set(symbol, item);
      }
      if (!item.picked_by.includes(ranking.name)) item.picked_by.push(ranking.name);
    }
  }
  return Array.from(out.values());
}

// ── Слоты ───────────────────────────────────────────────────────────────────

export interface AvailableSlotsInput {
  max_positions: number;
  occupied: number;
  max_positions_with_expired: number;
  total_open: number;
}

/**
 * Сколько новых входов доступно с учётом обоих лимитов.
 * 0 у лимита = без ограничения; null — оба лимита выключены (без лимита).
 */
export function availableEntrySlots(snapshot: AvailableSlotsInput): number | null {
  let limit = Number.POSITIVE_INFINITY;
  if (snapshot.max_positions > 0) {
    limit = Math.min(limit, Math.max(0, snapshot.max_positions - snapshot.occupied));
  }
  if (snapshot.max_positions_with_expired > 0) {
    limit = Math.min(
      limit,
      Math.max(0, snapshot.max_positions_with_expired - snapshot.total_open),
    );
  }
  return Number.isFinite(limit) ? Math.floor(limit) : null;
}

// ── Парсер ответа ИИ (схема ManualTradeDialog) ──────────────────────────────

function extractJsonBlock(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function toAiNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  let s = v.trim().replace(/[\s\u00a0$]/g, "");
  if (s === "") return null;
  if (s.includes(",") && s.includes(".")) s = s.replace(/,/g, "");
  else s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function normalizeAiDirection(v: unknown): "LONG" | "SHORT" | "WAIT" | null {
  const raw = String(v ?? "").trim().toUpperCase();
  if (!raw) return null;
  if (["LONG", "BUY", "UP", "БЫЧИЙ", "ПОКУПКА", "ЛОНГ"].includes(raw)) return "LONG";
  if (["SHORT", "SELL", "DOWN", "МЕДВЕЖИЙ", "ПРОДАЖА", "ШОРТ"].includes(raw)) return "SHORT";
  if (["WAIT", "NONE", "NO_TRADE", "NO TRADE", "HOLD", "FLAT", "ЖДАТЬ", "НЕТ"].includes(raw)) {
    return "WAIT";
  }
  if (raw.includes("WAIT") || raw.includes("ЖДАТЬ") || raw.includes("ВОЗДЕРЖ")) return "WAIT";
  if (raw.includes("LONG") || raw.includes("BUY") || raw.includes("ПОКУП") || raw.includes("ЛОНГ")) {
    return "LONG";
  }
  if (raw.includes("SHORT") || raw.includes("SELL") || raw.includes("ПРОДАЖ") || raw.includes("ШОРТ")) {
    return "SHORT";
  }
  return null;
}

function normalizeAiOrderType(v: unknown): "market" | "limit" | null {
  const raw = String(v ?? "").trim().toLowerCase();
  if (!raw) return null;
  if (["limit", "limit_order", "лимит", "лимитный", "лимитная", "отложенный"].includes(raw)) {
    return "limit";
  }
  if (
    ["market", "market_order", "mkt", "рынок", "рыночный", "рыночная", "рыночная заявка", "по рынку"].includes(
      raw,
    )
  ) {
    return "market";
  }
  if (raw.includes("limit") || raw.includes("лимит") || raw.includes("отложен")) return "limit";
  if (raw.includes("market") || raw.includes("рын") || raw.includes("mkt")) return "market";
  return null;
}

function parseAutoAiPlainText(
  raw: string,
): { rec: AutoAiRecommendation | null; error: string | null } {
  const upper = raw.toUpperCase();
  let direction: "LONG" | "SHORT" | "WAIT" | null = null;
  if (/\b(WAIT|HOLD|FLAT|ЖДАТЬ|ВОЗДЕРЖАТЬСЯ)\b/.test(upper) || /НЕ\s+ВХОДИТЬ/.test(upper)) {
    direction = "WAIT";
  } else {
    const isLong = /\b(LONG|BUY|ПОКУПКА|ЛОНГ|БЫЧИЙ)\b/.test(upper);
    const isShort = /\b(SHORT|SELL|ПРОДАЖА|ШОРТ|МЕДВЕЖИЙ)\b/.test(upper);
    if (isLong && !isShort) direction = "LONG";
    else if (isShort && !isLong) direction = "SHORT";
  }
  if (!direction) {
    return {
      rec: null,
      error:
        "В ответе не найден JSON, и не удалось определить направление (LONG/SHORT/WAIT).",
    };
  }
  const num = "([0-9]+(?:[.,][0-9]+)?)";
  const findLabeled = (labels: string): number | null => {
    const re = new RegExp(
      `(?:^|[^A-Za-zА-Яа-я])(?:${labels})[^0-9\\n]{0,20}${num}(?![\\s]*%)`,
      "i",
    );
    const m = raw.match(re);
    if (!m) return null;
    const n = toAiNumber(m[1]);
    return n != null && n > 0 ? n : null;
  };
  const sl = findLabeled("стоп[- ]?лосс|стоп|stop[- ]?loss|stop|sl_price|slprice|sl");
  const tp = findLabeled("тейк[- ]?профит|тейк|take[- ]?profit|take|tp_price|tpprice|tp1|tp");
  const entry = findLabeled("цена\\s+входа|точка\\s+входа|entry_price|entryprice|вход|entry");
  const limitPrice = findLabeled("цена\\s+лимита|лимитная\\s+цена|limit\\s+price|limit_price|limitprice");
  const typeLabeled = raw.match(
    /(?:тип\s+ордера|тип\s+заявки|order[_ ]?type)\s*[:=\-—]?\s*[*`"' ]*(лимит\w*|limit\w*|рынок|рыночн\w*|market\w*)/i,
  );
  let orderType = normalizeAiOrderType(typeLabeled?.[1] ?? null);
  if (!orderType && direction !== "WAIT") {
    const hasLimit = /(?:^|[^A-Za-zА-Яа-я])(?:лимит\w*|limit\w*)/i.test(raw);
    const hasMarket = /(?:^|[^A-Za-zА-Яа-я])(?:рынок|рыночн\w*|market\w*|по\s+рынку)/i.test(raw);
    if (hasLimit && !hasMarket) orderType = "limit";
    else if (hasMarket && !hasLimit) orderType = "market";
  }
  if (direction !== "WAIT" && (sl == null || tp == null)) {
    return {
      rec: null,
      error: "В ответе не найден JSON, а в тексте не удалось найти абсолютные цены SL/TP.",
    };
  }
  if (direction !== "WAIT" && orderType === "limit" && (limitPrice ?? entry) == null) {
    return {
      rec: null,
      error: "ИИ выбрал лимитный ордер, но в ответе нет цены лимита/entry.",
    };
  }
  const reason = raw.replace(/\s+/g, " ").trim().slice(0, 600);
  return {
    rec: {
      direction,
      order_type: direction === "WAIT" ? null : orderType,
      entry,
      sl,
      tp,
      confidence: null,
      reason: direction === "WAIT" ? reason : reason || "",
    },
    error: null,
  };
}

/** Разбор ответа ИИ: JSON (с fallback на plain text) по схеме ManualTradeDialog. */
export function parseAutoAiRecommendation(
  raw: string,
): { rec: AutoAiRecommendation | null; error: string | null } {
  const text = String(raw ?? "").trim();
  if (!text) return { rec: null, error: "Пустой ответ ИИ." };
  const block = extractJsonBlock(text);
  if (!block) return parseAutoAiPlainText(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(block);
  } catch {
    try {
      const loose = block
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/,\s*([}\]])/g, "$1");
      parsed = JSON.parse(loose);
    } catch {
      const fallback = parseAutoAiPlainText(text);
      if (fallback.rec) return fallback;
      return {
        rec: null,
        error: "Не удалось разобрать JSON из ответа ИИ (ожидался валидный JSON по схеме).",
      };
    }
  }
  if (!parsed || typeof parsed !== "object") return parseAutoAiPlainText(text);
  const rawObj = parsed as Record<string, unknown>;
  let obj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawObj)) {
    obj[k.trim().toLowerCase().replace(/[\s-]+/g, "_")] = v;
  }
  const nested = obj.recommendation ?? obj.result ?? obj.signal_data;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const merged: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(nested as Record<string, unknown>)) {
      merged[k.trim().toLowerCase().replace(/[\s-]+/g, "_")] = v;
    }
    obj = { ...obj, ...merged };
  }
  const direction = normalizeAiDirection(obj.direction ?? obj.side ?? obj.signal ?? obj.bias);
  if (!direction) {
    const rawDir = String(obj.direction ?? obj.side ?? obj.signal ?? obj.bias ?? "").trim();
    return {
      rec: null,
      error: `Не распознано направление: "${rawDir || "пусто"}". Ожидается LONG, SHORT или WAIT.`,
    };
  }
  const entry = (() => {
    const n = toAiNumber(obj.entry ?? obj.entry_price ?? obj.entryprice ?? obj.price);
    return n != null && n > 0 ? n : null;
  })();
  const orderType = direction === "WAIT"
    ? null
    : normalizeAiOrderType(
        obj.order_type ?? obj.ordertype ?? obj.order ?? obj.type ?? obj.entry_type ?? obj.execution_type,
      );
  const limitPrice = (() => {
    const n = toAiNumber(obj.limit_price ?? obj.limitprice ?? obj.entry_limit ?? obj.limit);
    return n != null && n > 0 ? n : null;
  })();
  const sl = toAiNumber(obj.sl ?? obj.stop_loss ?? obj.stoploss ?? obj.sl_price ?? obj.slprice ?? obj.stop);
  const tp = toAiNumber(
    obj.tp ?? obj.take_profit ?? obj.takeprofit ?? obj.tp_price ?? obj.tpprice ?? obj.tp1 ?? obj.target,
  );
  let confidence = toAiNumber(obj.confidence ?? obj.conf);
  if (confidence != null && confidence > 1 && confidence <= 100) confidence /= 100;
  const reasonRaw = obj.reason ?? obj.reasons ?? obj.rationale ?? obj.comment ?? "";
  const reason = (Array.isArray(reasonRaw) ? reasonRaw.map(String).join("; ") : String(reasonRaw ?? ""))
    .trim()
    .slice(0, 600);
  if (direction !== "WAIT") {
    if (sl == null || sl <= 0 || tp == null || tp <= 0) {
      return { rec: null, error: "Для LONG/SHORT нужны положительные абсолютные цены sl и tp." };
    }
    if (orderType === "limit" && (limitPrice ?? entry) == null) {
      return {
        rec: null,
        error: "ИИ выбрал лимитный ордер, но не указал цену лимита/entry.",
      };
    }
  }
  return {
    rec: {
      direction,
      order_type: orderType,
      entry,
      sl: sl != null && sl > 0 ? sl : null,
      tp: tp != null && tp > 0 ? tp : null,
      confidence: confidence != null && Number.isFinite(confidence) ? confidence : null,
      reason,
    },
    error: null,
  };
}

// ── SL/TP из абсолютных цен ИИ ──────────────────────────────────────────────

export interface SlTpPctResult {
  ok: boolean;
  base: number | null;
  sl_pct: number | null;
  tp_pct: number | null;
  error: string | null;
}

/**
 * Пересчёт абсолютных SL/TP из ответа ИИ в проценты от базы (entry, иначе
 * текущая цена) с проверкой правильной стороны для LONG/SHORT и диапазона
 * (0,100)%.
 */
export function computeSlTpPct(input: {
  direction: "LONG" | "SHORT" | "WAIT";
  entry?: number | null;
  currentPrice?: number | null;
  sl: number | null | undefined;
  tp: number | null | undefined;
}): SlTpPctResult {
  const fail = (error: string): SlTpPctResult => ({
    ok: false,
    base: null,
    sl_pct: null,
    tp_pct: null,
    error,
  });
  if (input.direction !== "LONG" && input.direction !== "SHORT") {
    return fail("Нет направления LONG/SHORT.");
  }
  const entry = Number(input.entry);
  const current = Number(input.currentPrice);
  const base = Number.isFinite(entry) && entry > 0
    ? entry
    : Number.isFinite(current) && current > 0
      ? current
      : null;
  if (base == null) return fail("Не удалось определить цену входа/текущую цену.");
  const sl = Number(input.sl);
  const tp = Number(input.tp);
  if (!Number.isFinite(sl) || sl <= 0 || !Number.isFinite(tp) || tp <= 0) {
    return fail("Нужны положительные абсолютные цены SL и TP.");
  }
  let slPct: number;
  let tpPct: number;
  if (input.direction === "LONG") {
    if (!(sl < base)) return fail("Для LONG SL должен быть ниже цены входа.");
    if (!(tp > base)) return fail("Для LONG TP должен быть выше цены входа.");
    slPct = ((base - sl) / base) * 100;
    tpPct = ((tp - base) / base) * 100;
  } else {
    if (!(sl > base)) return fail("Для SHORT SL должен быть выше цены входа.");
    if (!(tp < base)) return fail("Для SHORT TP должен быть ниже цены входа.");
    slPct = ((sl - base) / base) * 100;
    tpPct = ((base - tp) / base) * 100;
  }
  const roundedSl = Number(slPct.toFixed(4));
  const roundedTp = Number(tpPct.toFixed(4));
  if (!(slPct > 0 && slPct < 100) || !(roundedSl > 0 && roundedSl < 100)) {
    return { ok: false, base, sl_pct: null, tp_pct: null, error: "SL% должен быть в диапазоне (0,100)." };
  }
  if (!(tpPct > 0 && tpPct < 100) || !(roundedTp > 0 && roundedTp < 100)) {
    return { ok: false, base, sl_pct: null, tp_pct: null, error: "TP% должен быть в диапазоне (0,100)." };
  }
  return { ok: true, base, sl_pct: roundedSl, tp_pct: roundedTp, error: null };
}

// ── Промпт ИИ ───────────────────────────────────────────────────────────────

function fmtPromptPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1000) return v.toFixed(2);
  if (abs >= 1) return v.toFixed(4);
  return v.toFixed(6);
}

export function buildAutoAiPrompt(params: {
  symbol: string;
  timeframe: string;
  currentPrice: number | null;
  candles: ChartCandle[];
  summary: ChartSummary;
  metrics?: AutoPairMetrics | null;
}): string {
  const { symbol, timeframe, currentPrice, candles, summary, metrics } = params;
  const last = candles.length ? candles[candles.length - 1] : null;
  const fmt = fmtPromptPrice;
  const adx = summary.adx;
  const lines = [
    "Ты — опытный трейдер-аналитик. Проанализируй скриншот моего графика и дай конкретную рекомендацию по сделке.",
    "",
    `Пара: ${symbol}`,
    `Таймфрейм графика: ${timeframe}`,
    `Текущая цена (mark price): $${fmt(currentPrice)}`,
    "",
    `Данные по графику (${timeframe}):`,
    `- ADX: ${adx != null ? adx.toFixed(1) : "—"} — ${summary.trend_label}`,
    `- EMA20: $${fmt(summary.last_ema20)} / EMA50: $${fmt(summary.last_ema50)}`,
    `- Bollinger(20,2): upper $${fmt(summary.last_bb_upper)} / middle $${fmt(summary.last_bb_middle)} / lower $${fmt(summary.last_bb_lower)}`,
    last
      ? `- Последняя свеча: O $${fmt(last.open)} · H $${fmt(last.high)} · L $${fmt(last.low)} · C $${fmt(last.close)} · V ${Math.round(last.volume)}`
      : "- Последняя свеча: нет данных",
  ];
  if (metrics) {
    lines.push(
      "",
      "Рекомендательные метрики пары (15m):",
      `- recommendation_score: ${metrics.recommendation_score ?? "—"}`,
      `- atr_pct: ${metrics.atr_pct ?? "—"}`,
      `- ema_dev_pct: ${metrics.ema_dev_pct ?? "—"}`,
      `- move_pct: ${metrics.move_pct ?? "—"}`,
    );
  }
  lines.push(
    "",
    "На скриншоте: свечи, EMA20 (голубая), EMA50 (фиолетовая), Bollinger (жёлтые полосы и серая средняя), объёмы. Это чистый график без моих линий SL/TP и лимитов.",
    "",
    "Что нужно:",
    "1. Направление: LONG (покупка), SHORT (продажа) или WAIT (входить не стоит).",
    "2. Тип ордера order_type: market (вход сразу по текущей цене) или limit (отложенный вход по цене entry).",
    "3. Конкретные абсолютные цены: entry (точка входа), sl (стоп-лосс), tp (тейк-профит).",
    "4. Для limit цена entry должна быть конкретной ценой лимита. Для market entry может совпадать с текущей ценой.",
    "5. Уровни должны соответствовать видимой структуре графика и цене входа. Для LONG: sl < entry < tp. Для SHORT: tp < entry < sl.",
    "6. Если входить не стоит — direction WAIT, order_type/entry/sl/tp null.",
    "7. В авторежиме исполняются только рыночные (market) сигналы; limit/WAIT не исполняются.",
    "",
    "Ответь СТРОГО одним JSON без markdown и без пояснений вокруг:",
    '{"direction":"LONG|SHORT|WAIT","order_type":"market|limit|null","entry":123.45,"sl":120.0,"tp":130.0,"confidence":0.0,"reason":"кратко почему"}',
    "Числа — обычные числа (не строки и не проценты). confidence — от 0 до 1.",
  );
  return lines.join("\n");
}

// ── Проверка позиций/заявок, создание auto-заявки ──────────────────────────

function botPositionActive(position: unknown): boolean {
  if (!position) return false;
  let pos: any = position;
  if (typeof pos === "string") {
    try {
      pos = JSON.parse(pos);
    } catch {
      return false;
    }
  }
  if (!pos || typeof pos !== "object") return false;
  const remaining = Number(pos.remaining_qty ?? pos.qty ?? pos.total_qty ?? 0);
  const hasDirection = String(pos.direction ?? "").trim().length > 0;
  const hasEntry = Number(pos.entry_price ?? 0) > 0;
  return (
    remaining > 0 ||
    (hasDirection && hasEntry && remaining === 0 && pos.remaining_qty == null)
  );
}

async function symbolBlockState(
  symbol: string,
): Promise<{ blocked: boolean; reason: string | null }> {
  const sym = String(symbol || "").trim().toUpperCase();
  if (!sym) return { blocked: false, reason: null };
  try {
    const openTrades = await db
      .select({ id: tradesTable.id })
      .from(tradesTable)
      .where(
        and(
          eq(tradesTable.symbol, sym),
          eq(tradesTable.is_open, true),
          isNull(tradesTable.reject_reason),
          ne(tradesTable.status, "rejected"),
        ),
      )
      .limit(1);
    if (openTrades.length > 0) return { blocked: true, reason: "open_position" };
  } catch (e: any) {
    logger.warn({ err: e?.message || String(e), symbol: sym }, "[auto-mode] open trade check failed");
  }
  try {
    const activeOrders = await db
      .select({ id: manualOrdersTable.id })
      .from(manualOrdersTable)
      .where(
        and(
          eq(manualOrdersTable.symbol, sym),
          inArray(manualOrdersTable.status, ["pending", "claimed"]),
        ),
      )
      .limit(1);
    if (activeOrders.length > 0) return { blocked: true, reason: "active_order" };
  } catch (e: any) {
    logger.warn({ err: e?.message || String(e), symbol: sym }, "[auto-mode] active order check failed");
  }
  try {
    const bots = await db
      .select({ position: botsTable.position })
      .from(botsTable)
      .where(eq(botsTable.symbol, sym));
    for (const b of bots) {
      if (botPositionActive(b.position)) return { blocked: true, reason: "open_position" };
    }
  } catch (e: any) {
    logger.warn({ err: e?.message || String(e), symbol: sym }, "[auto-mode] bot position check failed");
  }
  return { blocked: false, reason: null };
}

function sleep(ms: number): Promise<void> {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function basePairRecord(candidate: AutoPairCandidate): AutoTickPair {
  return {
    symbol: candidate.symbol,
    action: "skipped",
    reason: null,
    picked_by: [...candidate.picked_by],
    metrics: { ...candidate.metrics },
  };
}

async function tickStillAllowed(): Promise<boolean> {
  const fresh = readAutoModeState();
  return fresh.enabled && autoModeProActive();
}

// ── Тик авторежима ──────────────────────────────────────────────────────────

let activeTick: Promise<AutoTickRecord | null> | null = null;
let schedulerTimer: ReturnType<typeof setInterval> | null = null;

async function executeAutoModeTick(trigger: string): Promise<AutoTickRecord | null> {
  const startedAt = Date.now();
  const at = new Date(startedAt).toISOString();
  const state0 = readAutoModeState();
  const rec: AutoTickRecord = {
    at,
    trigger,
    status: "running",
    selected_count: 0,
    analyzed: 0,
    orders_created: 0,
    pairs: [],
    error: null,
    duration_ms: 0,
  };
  if (!state0.enabled) {
    rec.status = "disabled";
    rec.error = "Авторежим выключен.";
    rec.duration_ms = Date.now() - startedAt;
    return rec;
  }

  // Потеря/истечение/отзыв PRO: новых входов нет, режим выключается сам,
  // pending auto-заявки отменяются (claimed и открытые позиции не трогаем).
  if (!autoModeProActive()) {
    const lic = licenseStatus();
    const err = licenseBlockMessage(lic);
    rec.status = "disabled";
    rec.error = err;
    rec.duration_ms = Date.now() - startedAt;
    const fresh = readAutoModeState();
    const wasEnabled = fresh.enabled;
    fresh.enabled = false;
    fresh.next_tick_at = null;
    fresh.last_tick_at = rec.at;
    fresh.last_tick_status = rec.status;
    fresh.last_error = err;
    fresh.updated_at = new Date().toISOString();
    fresh.history = [rec, ...fresh.history].slice(0, AUTO_MODE_HISTORY_LIMIT);
    writeAutoModeState(fresh);
    if (wasEnabled) {
      await cancelPendingAutoOrders("cancelled: PRO inactive").catch(() => {});
    }
    return rec;
  }

  const provider = resolveAutoAiProvider(state0.ai_provider, state0.ai_model);
  const volumeUsd = state0.volume_usd;

  try {
    await ensureManualOrdersTable();
    const botRows = await db.select({ symbol: botsTable.symbol }).from(botsTable);
    const symbols = Array.from(
      new Set(
        botRows
          .map((r) => String(r.symbol || "").trim().toUpperCase())
          .filter(Boolean),
      ),
    );
    const indicators = await getSymbolIndicators(symbols, "15m");
    const selected = selectAutoPairs(indicators);
    rec.selected_count = selected.length;
    const indicatorBySymbol = new Map<string, SymbolIndicator>();
    for (const ind of indicators) {
      indicatorBySymbol.set(String(ind.symbol || "").toUpperCase(), ind);
    }

    const slotSnapshot: TradingSlotSnapshot = await tradingSlotSnapshot();
    let available = availableEntrySlots(slotSnapshot);

    for (let idx = 0; idx < selected.length; idx++) {
      const candidate = selected[idx];
      const pair = basePairRecord(candidate);
      rec.pairs.push(pair);

      if (!(await tickStillAllowed())) {
        const reason = readAutoModeState().enabled ? "pro_inactive" : "auto_mode_disabled";
        pair.action = "skipped";
        pair.reason = reason;
        for (let j = idx + 1; j < selected.length; j++) {
          const skipped = basePairRecord(selected[j]);
          skipped.reason = reason;
          rec.pairs.push(skipped);
        }
        break;
      }

      if (available !== null && available <= 0) {
        pair.action = "skipped";
        pair.reason = "no_slots";
        continue;
      }

      try {
        const blocked = await symbolBlockState(candidate.symbol);
        if (blocked.blocked) {
          pair.action = "skipped";
          pair.reason = blocked.reason;
          continue;
        }

        if (!provider.configured) {
          pair.action = "error";
          pair.reason = provider.reason || "AI-провайдер не настроен";
          continue;
        }

        const symbol = candidate.symbol;
        const indicator = indicatorBySymbol.get(symbol) ?? null;
        const klines = await getKlines(symbol, "15m", 160);
        const candles = buildChartCandles(klines);
        if (candles.length < 20) {
          pair.action = "error";
          pair.reason = `Недостаточно свечей для графика (${candles.length}).`;
          continue;
        }
        const summary = summarizeChart(candles);
        const currentPrice =
          (indicator?.price != null && Number.isFinite(indicator.price) ? indicator.price : null) ??
          summary.last_close;
        if (currentPrice == null || !Number.isFinite(currentPrice) || currentPrice <= 0) {
          pair.action = "error";
          pair.reason = "Не удалось определить текущую цену.";
          continue;
        }
        const imageDataUrl = renderChartDataUrl({
          symbol,
          timeframe: "15m",
          candles,
        });
        const prompt = buildAutoAiPrompt({
          symbol,
          timeframe: "15m",
          currentPrice,
          candles,
          summary,
          metrics: candidate.metrics,
        });

        let aiResult;
        try {
          aiResult = await analyzeManualOrderImage({
            prompt,
            imageDataUrl,
            provider: provider.provider,
            model: provider.model,
          });
        } catch (e: any) {
          pair.action = "error";
          pair.reason = e?.message || String(e);
          continue;
        }
        rec.analyzed += 1;
        pair.provider = aiResult.provider;
        pair.model = aiResult.model;

        const parsed = parseAutoAiRecommendation(aiResult.text);
        if (!parsed.rec) {
          pair.action = "error";
          pair.reason = parsed.error || "Не удалось разобрать ответ ИИ.";
          continue;
        }
        const recAi = parsed.rec;
        pair.direction = recAi.direction;
        pair.order_type = recAi.order_type;
        pair.entry = recAi.entry;
        pair.sl = recAi.sl;
        pair.tp = recAi.tp;
        pair.confidence = recAi.confidence;
        pair.ai_reason = recAi.reason;

        if (recAi.direction === "WAIT") {
          pair.action = "wait";
          pair.reason = recAi.reason || "WAIT";
          continue;
        }
        if (recAi.order_type === "limit") {
          pair.action = "skipped";
          pair.reason = "limit_not_executed";
          continue;
        }
        if (recAi.order_type !== "market") {
          // Отсутствующий/неизвестный order_type не исполняем.
          pair.action = "skipped";
          pair.reason = "missing_order_type";
          continue;
        }

        const slTp = computeSlTpPct({
          direction: recAi.direction,
          entry: recAi.entry,
          currentPrice,
          sl: recAi.sl,
          tp: recAi.tp,
        });
        pair.base_price = slTp.base;
        pair.sl_pct = slTp.sl_pct;
        pair.tp_pct = slTp.tp_pct;
        if (!slTp.ok || slTp.sl_pct == null || slTp.tp_pct == null) {
          pair.action = "error";
          pair.reason = slTp.error || "Некорректные SL/TP.";
          continue;
        }

        if (!(await tickStillAllowed())) {
          const reason = readAutoModeState().enabled ? "pro_inactive" : "auto_mode_disabled";
          pair.action = "skipped";
          pair.reason = reason;
          for (let j = idx + 1; j < selected.length; j++) {
            const skipped = basePairRecord(selected[j]);
            skipped.reason = reason;
            rec.pairs.push(skipped);
          }
          break;
        }
        if (available !== null && available <= 0) {
          pair.action = "skipped";
          pair.reason = "no_slots";
          continue;
        }
        const blockedAgain = await symbolBlockState(symbol);
        if (blockedAgain.blocked) {
          pair.action = "skipped";
          pair.reason = blockedAgain.reason;
          continue;
        }

        const [bot] = await db
          .select()
          .from(botsTable)
          .where(eq(botsTable.symbol, symbol))
          .limit(1);
        if (!bot) {
          pair.action = "error";
          pair.reason = `Bot ${symbol} not found`;
          continue;
        }
        const wasArmed = Boolean(bot.armed);
        const armNow = new Date().toISOString();
        await db
          .update(botsTable)
          .set({ armed: true, updated_at: armNow })
          .where(eq(botsTable.symbol, symbol));

        const startRes = await startBotProcess(symbol);
        if (!startRes.ok) {
          const msg = String(startRes.message ?? "");
          if (!/already running/i.test(msg)) {
            if (!wasArmed) {
              await db
                .update(botsTable)
                .set({ armed: false, updated_at: new Date().toISOString() })
                .where(eq(botsTable.symbol, symbol))
                .catch(() => {});
            }
            pair.action = "error";
            pair.reason = startRes.error || msg || "failed to start bot";
            continue;
          }
        }
        const alreadyRunning = /already running/i.test(String(startRes.message ?? ""));
        if (alreadyRunning && !wasArmed) {
          await sleep(autoModeArmWaitMs());
        }

        if (!(await tickStillAllowed())) {
          const reason = readAutoModeState().enabled ? "pro_inactive" : "auto_mode_disabled";
          pair.action = "skipped";
          pair.reason = reason;
          for (let j = idx + 1; j < selected.length; j++) {
            const skipped = basePairRecord(selected[j]);
            skipped.reason = reason;
            rec.pairs.push(skipped);
          }
          break;
        }

        const now = new Date().toISOString();
        const [orderRow] = await db
          .insert(manualOrdersTable)
          .values({
            symbol,
            side: recAi.direction,
            volume_usd: volumeUsd,
            sl_pct: slTp.sl_pct,
            tp_pct: slTp.tp_pct,
            order_type: "market",
            limit_price: null,
            status: "pending",
            source: "auto",
            created_at: now,
          })
          .returning();
        rec.orders_created += 1;
        if (available !== null) available = Math.max(0, available - 1);
        pair.action = "order_created";
        pair.reason = null;
        pair.order_id = orderRow.id;
        pair.volume_usd = volumeUsd;
        logger.info(
          {
            orderId: orderRow.id,
            symbol,
            side: recAi.direction,
            volumeUsd,
            slPct: slTp.sl_pct,
            tpPct: slTp.tp_pct,
            provider: aiResult.provider,
            model: aiResult.model,
          },
          "[auto-mode] order queued",
        );
      } catch (e: any) {
        pair.action = "error";
        pair.reason = e?.message || String(e);
        logger.warn({ err: pair.reason, symbol: candidate.symbol }, "[auto-mode] pair processing failed");
      }
    }
  } catch (e: any) {
    rec.error = e?.message || String(e);
    logger.warn({ err: rec.error }, "[auto-mode] tick failed");
  }

  rec.duration_ms = Date.now() - startedAt;
  rec.status = rec.error ? "error" : "ok";

  // Финализация: перечитываем состояние, чтобы не перезаписать настройки,
  // которые пользователь мог изменить во время тика.
  const fresh = readAutoModeState();
  let licenseLost = false;
  if (!autoModeProActive()) {
    licenseLost = true;
    if (fresh.enabled) {
      fresh.enabled = false;
      fresh.next_tick_at = null;
      fresh.last_error = licenseBlockMessage(licenseStatus());
    }
    rec.status = "disabled";
    // Сбрасываем error после того, как licenseBlockMessage уже мог измениться.
    rec.error = rec.error ?? fresh.last_error;
  } else if (fresh.enabled) {
    fresh.next_tick_at = new Date(Date.now() + autoModeIntervalMs()).toISOString();
  } else {
    fresh.next_tick_at = null;
  }
  if (!fresh.enabled && !licenseLost) {
    // Режим выключили прямо во время тика — отменяем pending auto, созданные
    // в этом тике до выключения.
    await cancelPendingAutoOrders("cancelled: auto mode disabled").catch(() => {});
  }
  if (licenseLost) {
    await cancelPendingAutoOrders("cancelled: PRO inactive").catch(() => {});
  }
  fresh.last_tick_at = rec.at;
  fresh.last_tick_status = rec.status;
  if (!licenseLost) fresh.last_error = rec.error;
  fresh.updated_at = new Date().toISOString();
  fresh.history = [rec, ...fresh.history].slice(0, AUTO_MODE_HISTORY_LIMIT);
  writeAutoModeState(fresh);
  return rec;
}

/**
 * Запускает один тик авторежима. Single-flight: параллельный вызов вернёт
 * тот же promise, пока текущий тик не завершён.
 */
export function runAutoModeTick(trigger = "manual"): Promise<AutoTickRecord | null> {
  if (activeTick) return activeTick;
  const p = executeAutoModeTick(trigger).finally(() => {
    if (activeTick === p) activeTick = null;
  });
  activeTick = p;
  return p;
}

// ── Планировщик ─────────────────────────────────────────────────────────────

async function schedulerPoll(): Promise<void> {
  if (activeTick) return;
  let state = readAutoModeState();
  if (!state.enabled) return;
  if (!autoModeProActive()) {
    state = readAutoModeState();
    if (!state.enabled) return;
    const message = licenseBlockMessage(licenseStatus());
    state.enabled = false;
    state.next_tick_at = null;
    state.last_error = message;
    state.last_tick_status = "disabled";
    state.updated_at = new Date().toISOString();
    writeAutoModeState(state);
    await cancelPendingAutoOrders("cancelled: PRO inactive").catch(() => {});
    logger.warn({ err: message }, "[auto-mode] PRO inactive — auto mode disabled");
    return;
  }
  const due = !state.next_tick_at || Date.parse(state.next_tick_at) <= Date.now();
  if (!due) return;
  try {
    await runAutoModeTick("schedule");
  } catch (e: any) {
    logger.warn({ err: e?.message || String(e) }, "[auto-mode] scheduler tick failed");
  }
}

/** Запускает фоновый планировщик в API-процессе (без браузера). */
export function startAutoModeScheduler(): () => void {
  if (schedulerTimer) {
    return () => {
      if (schedulerTimer) clearInterval(schedulerTimer);
      schedulerTimer = null;
    };
  }
  const poll = () => {
    void schedulerPoll().catch((e) => {
      logger.warn({ err: e?.message || String(e) }, "[auto-mode] scheduler poll failed");
    });
  };
  poll();
  const timer = setInterval(poll, autoModePollMs());
  if (typeof (timer as { unref?: () => void }).unref === "function") {
    (timer as { unref?: () => void }).unref?.();
  }
  schedulerTimer = timer;
  logger.info(
    { env: BOT_ENV, intervalMs: autoModeIntervalMs(), pollMs: autoModePollMs() },
    "[auto-mode] scheduler started",
  );
  return () => {
    if (schedulerTimer) clearInterval(schedulerTimer);
    schedulerTimer = null;
  };
}

// ── Публичный API настроек/статуса ──────────────────────────────────────────

function publicLicense(lic: LicenseStatus) {
  return {
    edition: lic.edition,
    hostedSite: lic.hostedSite,
    status: lic.status,
    licensed: lic.licensed,
    demo: Boolean((lic as { demo?: boolean }).demo),
    canStartNewEntries: lic.canStartNewEntries,
    maxActivePairs: lic.maxActivePairs,
    paidUntil: lic.paidUntil,
    paidDaysTotal: lic.paidDaysTotal,
    message: lic.message,
  };
}

export interface AutoModeStatusView {
  env: string;
  enabled: boolean;
  volume_usd: number;
  ai_provider: AutoAiProviderSetting;
  ai_model: string;
  provider_choices: AutoAiProviderSetting[];
  next_tick_at: string | null;
  last_tick_at: string | null;
  last_tick_status: string | null;
  last_error: string | null;
  updated_at: string;
  pro_active: boolean;
  license: ReturnType<typeof publicLicense>;
  resolved_ai: AutoAiProviderInfo;
  ai_status: ReturnType<typeof manualAiStatus>;
  interval_ms: number;
  history: AutoTickRecord[];
}

export function getAutoModeStatus(): AutoModeStatusView {
  const state = readAutoModeState();
  const lic = licenseStatus();
  const proActive = lic.edition === "pro" && lic.licensed && lic.canStartNewEntries;
  return {
    env: BOT_ENV,
    enabled: state.enabled,
    volume_usd: state.volume_usd,
    ai_provider: state.ai_provider,
    ai_model: state.ai_model,
    provider_choices: [...AUTO_AI_PROVIDER_CHOICES],
    next_tick_at: state.enabled ? state.next_tick_at : null,
    last_tick_at: state.last_tick_at,
    last_tick_status: state.last_tick_status,
    last_error: state.last_error,
    updated_at: state.updated_at,
    pro_active: proActive,
    license: publicLicense(lic),
    resolved_ai: resolveAutoAiProvider(state.ai_provider, state.ai_model),
    ai_status: manualAiStatus(),
    interval_ms: autoModeIntervalMs(),
    history: state.history,
  };
}

export function getAutoModeHistory(): AutoTickRecord[] {
  return readAutoModeState().history;
}

export async function updateAutoModeSettings(
  patch: Record<string, unknown>,
): Promise<AutoModeStatusView> {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new AutoModeError(400, "Ожидается JSON-объект настроек авторежима.");
  }
  const cur = readAutoModeState();
  const next: AutoModeState = { ...cur, history: [...cur.history] };
  let disabling = false;

  if ("enabled" in patch) {
    if (typeof patch.enabled !== "boolean") {
      throw new AutoModeError(400, "enabled должен быть boolean.");
    }
    if (patch.enabled && !autoModeProActive()) {
      throw new AutoModeError(
        403,
        "Авторежим доступен только при активном PRO. В FREE или при истёкшей/отозванной лицензии включение недоступно.",
        "pro_required",
      );
    }
    if (!patch.enabled) disabling = true;
    next.enabled = patch.enabled;
  }

  if ("volume_usd" in patch) {
    const n = Number(patch.volume_usd);
    if (!Number.isFinite(n) || n <= 0 || n > 10_000_000) {
      throw new AutoModeError(400, "volume_usd должен быть числом больше 0.");
    }
    next.volume_usd = n;
  }

  if ("ai_provider" in patch) {
    const raw = String(patch.ai_provider ?? "").trim().toLowerCase();
    if (!isProviderChoice(raw)) {
      throw new AutoModeError(
        400,
        `Неизвестный AI-провайдер. Доступны: ${AUTO_AI_PROVIDER_CHOICES.join(", ")}.`,
      );
    }
    next.ai_provider = raw;
  }

  if ("ai_model" in patch) {
    const raw = patch.ai_model == null ? "" : String(patch.ai_model).trim();
    if (raw.length > 200) {
      throw new AutoModeError(400, "ai_model слишком длинное (максимум 200 символов).");
    }
    next.ai_model = raw;
  }

  const wasEnabled = cur.enabled;
  if (next.enabled) {
    if (!wasEnabled || !next.next_tick_at) {
      // Включение — тик должен сработать сразу (планировщик подхватит за ~5 с).
      next.next_tick_at = new Date().toISOString();
    }
  } else {
    next.next_tick_at = null;
  }
  next.updated_at = new Date().toISOString();
  writeAutoModeState(next);

  if (disabling) {
    await cancelPendingAutoOrders("cancelled: auto mode disabled").catch(() => {});
  }
  return getAutoModeStatus();
}
