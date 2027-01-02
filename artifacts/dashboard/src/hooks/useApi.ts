import { getApiBase, getApiBaseForTradingEnv, type TradingEnv } from "../lib/envMode";

// По умолчанию ходим на ОТНОСИТЕЛЬНЫЙ /api: запрос уходит на тот же vite-сервер,
// который отдаёт дашборд, и проксируется в нужный API (см. vite.config.ts).
// Раньше дефолтом был абсолютный http://localhost:5000/api — из-за этого
// дашборд, открытый через SSH-туннель на нестандартном порту, показывал данные
// ЧУЖОГО стека: тот, что слушал этот порт локально. Относительный путь
// делает дашборд независимым от того, на каком порту он открыт.
//
// При переключении Live/Testnet в /settings (cookie bot_env) getApiBase()
// возвращает /api-alt — vite-прокси направляет его в API другого окружения.
const API = getApiBase();

// Таймаут на запрос. Без него «полуживое» соединение (оборванный SSH-туннель,
// потерянный пакет) оставляло fetch висеть минутами: кнопка Start/Stop
// показывала бесконечный спиннер, а панель LIVE — старые параметры, хотя запрос
// давно никуда не шёл. По таймауту получаем внятную ошибку и освобождаем UI.
const DEFAULT_TIMEOUT_MS = 15000;
// Старт/стоп бота — на сервере это spawn Python-процесса (проверка зависимостей
// кэшируется, но первый запуск может занять пару секунд), поэтому запас больше.
export const ACTION_TIMEOUT_MS = 30000;

type FetchOptions = RequestInit & { timeoutMs?: number };

async function apiFetch(url: string, options: FetchOptions = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, ...init } = options;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      ...init,
      credentials: "same-origin",
      signal: ctrl.signal,
    });
    if (!r.ok) {
      const text = await r.text().catch(() => "Unknown error");
      const err = new Error(`API ${r.status}: ${text}`) as Error & {
        status?: number;
        body?: string;
      };
      err.status = r.status;
      err.body = text;
      throw err;
    }
    return await r.json();
  } catch (e) {
    if ((e as { name?: string } | null)?.name === "AbortError") {
      throw new Error(`API не ответил за ${Math.round(timeoutMs / 1000)} с (таймаут)`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBots() {
  return apiFetch(`${API}/bots`);
}

/** Один бот по символу (с распарсенной позицией) — для опроса активной ноги. */
export async function fetchBot(symbol: string) {
  return apiFetch(`${API}/bots/${encodeURIComponent(symbol.toUpperCase())}`);
}

/** Текущая mark-цена символа с Binance (через кэш API). */
export async function fetchTickerPrice(
  symbol: string,
): Promise<{ symbol: string; price: number | string; source?: string }> {
  return apiFetch(`${API}/ticker/price/${encodeURIComponent(symbol.toUpperCase())}`, { timeoutMs: 10000 });
}

// Глобальный режим флота: "semi_auto" (полуавтоматический — обычные входы
// бота по сигналам), "manual" (ручной — только явные одноразовые заявки из
// диалога) или "auto" (тренд-оркестратор). Локальный для каждого API
// (LIVE и TESTNET — разные контейнеры и разные файлы состояния).
export type FleetMode = "semi_auto" | "manual" | "auto";

export interface AutoModeState {
  mode: FleetMode;
  schema_version?: number;
  updated_at: string;
  last_tick_at?: string | null;
  last_action?: string | null;
  env?: string;
}

export async function fetchAutoMode(): Promise<AutoModeState> {
  return apiFetch(`${API}/mode`);
}

export async function setAutoMode(mode: FleetMode): Promise<AutoModeState> {
  return apiFetch(`${API}/mode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
    timeoutMs: ACTION_TIMEOUT_MS,
  });
}

/**
 * Рыночные свечи для диалога ручной сделки: Binance Futures klines +
 * Bollinger(20,2), EMA20/50, объём и ADX (сила тренда 0..100) на сервере.
 */
export type MarketTimeframe = "5m" | "15m" | "1h" | "4h" | "1d";

export interface MarketCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  bb_upper: number | null;
  bb_middle: number | null;
  bb_lower: number | null;
  ema20: number | null;
  ema50: number | null;
}

export interface MarketCandlesResponse {
  symbol: string;
  timeframe: MarketTimeframe;
  candles: MarketCandle[];
  indicators: {
    adx: number | null;
    trend_strength: number | null;
    bb_period: number;
    bb_stddev: number;
    last_close: number | null;
    last_bb_upper: number | null;
    last_bb_middle: number | null;
    last_bb_lower: number | null;
    last_ema20: number | null;
    last_ema50: number | null;
  };
  updated_at: string;
}

export async function fetchMarketCandles(
  symbol: string,
  timeframe: MarketTimeframe,
): Promise<MarketCandlesResponse> {
  const qs = new URLSearchParams({ symbol, timeframe });
  return apiFetch(`${API}/market/candles?${qs.toString()}`, { timeoutMs: ACTION_TIMEOUT_MS });
}

/** Одноразовая ручная заявка (очередь для бота, только в режиме manual). */
export type ManualOrderSide = "LONG" | "SHORT";
export type ManualOrderType = "market" | "limit";
export type ManualOrderStatus = "pending" | "claimed" | "done" | "failed" | "cancelled";

export type ManualInvalidationType =
  | "close_below"
  | "close_above"
  | "price_below"
  | "price_above";

/** Условие отмены лимитного ордера до исполнения (от Claude). */
export interface ManualInvalidationCondition {
  type: ManualInvalidationType;
  /** Таймфрейм закрытия свечи для close_*; для price_* — null. */
  timeframe: string | null;
  price: number;
}

export interface ManualOrder {
  id: number;
  symbol: string;
  side: ManualOrderSide;
  volume_usd: number;
  sl_pct: number;
  tp_pct: number;
  order_type?: ManualOrderType;
  limit_price?: number | null;
  cancel_requested?: boolean;
  status: ManualOrderStatus;
  note?: string | null;
  result?: Record<string, unknown> | null;
  created_at: string;
  claimed_at?: string | null;
  processed_at?: string | null;
  // Время автоматической отмены по TTL (индивидуальный ttl_sec заявки или
  // env MANUAL_ORDER_TTL_SEC / MANUAL_LIMIT_TTL_SEC; 0/null — TTL выключен).
  ttl_sec?: number | null;
  cancel_at?: string | null;
  limit_ttl_sec?: number | null;
  limit_cancel_at?: string | null;
  /** Текстовое условие отмены от Claude (для отображения). */
  invalidation?: string | null;
  /** Структурированные условия отмены, которые проверяет бот. */
  invalidation_conditions?: ManualInvalidationCondition[] | null;
}

export interface CreateManualOrderPayload {
  symbol: string;
  side: ManualOrderSide;
  volume_usd: number;
  sl_pct: number;
  tp_pct: number;
  order_type?: ManualOrderType;
  limit_price?: number;
  /** Индивидуальный TTL отмены лимита (сек); не задан — глобальный env. */
  ttl_sec?: number;
  invalidation?: string;
  invalidation_conditions?: ManualInvalidationCondition[];
}

export async function createManualOrder(
  payload: CreateManualOrderPayload,
): Promise<{ ok: boolean; order: ManualOrder }> {
  return apiFetch(`${API}/manual-orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: ACTION_TIMEOUT_MS,
  });
}

export async function fetchManualOrder(id: number): Promise<{ ok: boolean; order: ManualOrder }> {
  return apiFetch(`${API}/manual-orders/${id}`);
}

export async function cancelManualOrder(
  id: number,
): Promise<{ ok: boolean; order: ManualOrder; cancelling?: boolean }> {
  return apiFetch(`${API}/manual-orders/${id}/cancel`, {
    method: "POST",
    timeoutMs: ACTION_TIMEOUT_MS,
  });
}

export async function fetchManualOrders(
  symbol?: string,
  limit = 20,
): Promise<{ ok: boolean; orders: ManualOrder[] }> {
  const qs = new URLSearchParams();
  if (symbol) qs.set("symbol", symbol);
  qs.set("limit", String(limit));
  return apiFetch(`${API}/manual-orders?${qs.toString()}`);
}

// ── Открытые LIMIT-ордера на бирже (вкладка Trades → Лимитные ордера) ───────
export interface OpenLimitOrder {
  orderId: number;
  clientOrderId: string;
  symbol: string;
  side: "BUY" | "SELL" | string;
  type: string;
  price: number;
  origQty: number;
  executedQty: number;
  remainingQty: number;
  avgPrice: number;
  status: string;
  reduceOnly: boolean;
  time: number;
  updateTime: number;
  notionalUsd: number;
}

export interface OpenLimitOrdersResponse {
  ok: boolean;
  env?: string;
  orders: OpenLimitOrder[];
  error?: string;
  fetched_at?: string;
  cached?: boolean;
}

export async function fetchOpenLimitOrders(fresh = false): Promise<OpenLimitOrdersResponse> {
  const qs = fresh ? "?fresh=1" : "";
  return apiFetch(`${API}/live/open-orders${qs}`, { timeoutMs: ACTION_TIMEOUT_MS });
}

export async function cancelOpenLimitOrder(
  symbol: string,
  orderId: number,
): Promise<{ ok: boolean; error?: string; canceled?: { symbol: string; orderId: number; status: string } }> {
  return apiFetch(`${API}/live/open-orders/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbol, orderId }),
    timeoutMs: ACTION_TIMEOUT_MS,
  });
}

/** Значения лимитного ордера для предзаполнения стандартного окна с графиком. */
export interface LimitOrderDialogPrefill {
  symbol: string;
  side: ManualOrderSide;
  order_type: "limit";
  limit_price: number;
  volume_usd: number;
  sl_pct: number;
  tp_pct: number;
}

export type ManualAiProvider = "gemini" | "openrouter" | "groq" | "openrouter_paid";

export interface ManualAiQuota {
  automaticAvailable: boolean;
  unlimited: boolean;
  limit: number;
  used: number;
  remaining: number;
}

export interface ManualAiStatus {
  ok: boolean;
  automaticAvailable: boolean;
  freeAiLimitPerDollar: number;
  freeProviders: ManualAiProvider[];
  paidProvider: ManualAiProvider;
  quota: ManualAiQuota;
  paidModelPresets: string[];
  paidDefaultModel: string;
}

export interface AnalyzeManualOrderAiPayload {
  symbol: string;
  prompt: string;
  image_data_url: string;
  provider?: ManualAiProvider;
  model?: string;
}

export interface AnalyzeManualOrderAiResponse {
  ok: boolean;
  provider: ManualAiProvider;
  model: string;
  text: string;
  quota?: ManualAiQuota;
}

export function fetchManualAiStatus(): Promise<ManualAiStatus> {
  return apiFetch(`${API}/manual-orders/ai-status`);
}

/**
 * Автоматический AI-разбор графика через бесплатного vision-провайдера
 * (Gemini / OpenRouter / Groq). Возвращает текст ответа модели; заявку
 * не создаёт — форму заполняет и отправляет пользователь.
 */
export async function analyzeManualOrderAi(
  payload: AnalyzeManualOrderAiPayload,
): Promise<AnalyzeManualOrderAiResponse> {
  return apiFetch(`${API}/manual-orders/ai-analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: 90000,
  });
}

/**
 * Рекомендательные рыночные индикаторы (ATR14%, EMA20) по klines Binance.
 * Считаются на API-сервере и кэшируются; торговую логику не меняют.
 */
export type AtrRegime = "LOW" | "MID" | "HIGH";
export type EmaTrend = "up" | "down" | "flat";

export interface MarketIndicator {
  symbol: string;
  timeframe: string;
  price: number | null;
  atr: number | null;
  atr_pct: number | null;
  atr_avg_pct: number | null;
  atr_percentile: number | null;
  atr_regime: AtrRegime | null;
  ema20: number | null;
  ema_dev_pct: number | null;
  ema_slope_pct: number | null;
  ema_trend: EmaTrend | null;
  move_pct: number | null;
  move_atr: number | null;
  move_efficiency: number | null;
  recommendation_score: number | null;
  bars: number;
  updated_at: string;
  error?: string | null;
}

export async function fetchIndicators(
  symbols: string[],
  timeframe = "5m"
): Promise<{ timeframe: string; indicators: MarketIndicator[] }> {
  const qs = new URLSearchParams();
  if (symbols.length) qs.set("symbols", symbols.join(","));
  qs.set("timeframe", timeframe);
  return apiFetch(`${API}/indicators?${qs.toString()}`, { timeoutMs: ACTION_TIMEOUT_MS });
}

/**
 * Trend-модуль (services/trend): внутридневной тренд 4h + ранние 1h/15m и
 * вероятность разворота. API читает готовый снимок trend_<env>.json.
 */
export interface TrendDecision {
  symbol: string;
  time: string;
  trend: string;
  trend_score: number;
  trend_strength: number;
  reversal_probability: number;
  reversal_direction: string;
  preliminary: boolean;
  signals: string[];
  recommendation: string;
  meta?: Record<string, unknown>;
}

export interface TrendSymbolView extends TrendDecision {
  early?: TrendDecision | null;
}

export interface TrendAutoModeConfig {
  start_score: number;
  start_min_strength: number;
  start_max_reversal: number;
  stop_score: number;
  stop_max_reversal: number;
  allowed_trends: string[];
  allowed_recommendations: string[];
}

export interface TrendResponse {
  env: string;
  available: boolean;
  usable: boolean;
  stale: boolean;
  age_sec: number | null;
  max_age_sec: number;
  status: string | null;
  error: string | null;
  unavailable_reason: string | null;
  updated_at: string | null;
  started_at: string | null;
  preliminary_mode?: string;
  timeframes?: { main?: string; early?: string[]; recompute?: string };
  universe: string[];
  universe_source?: string | null;
  universe_error?: string | null;
  warming_symbols: string[];
  errors: Record<string, Record<string, string>>;
  global_errors: Record<string, string>;
  auto_mode: TrendAutoModeConfig;
  config?: Record<string, unknown>;
  stats?: Record<string, unknown>;
  symbols: Record<string, TrendSymbolView>;
}

export async function fetchTrend(): Promise<TrendResponse> {
  return apiFetch(`${API}/trend`);
}

export async function fetchTrades(symbol?: string, limit = 50) {
  // Собираем query через URLSearchParams, а не через `new URL(...)`: API теперь
  // относительный ("/api"), а `new URL` без базового URL бросает TypeError.
  // Раньше ошибка глушилась в Promise.allSettled, и вкладка Trades оставалась
  // пустой при вполне рабочем API.
  const qs = new URLSearchParams();
  if (symbol) qs.set("symbol", symbol);
  qs.set("limit", String(limit));
  return apiFetch(`${API}/trades?${qs.toString()}`);
}

export async function fetchStats() {
  return apiFetch(`${API}/trades/stats`);
}

export async function startBot(symbol: string) {
  return apiFetch(`${API}/bots/${symbol}/start`, { method: "POST", timeoutMs: ACTION_TIMEOUT_MS });
}

export async function stopBot(symbol: string) {
  return apiFetch(`${API}/bots/${symbol}/stop`, { method: "POST", timeoutMs: ACTION_TIMEOUT_MS });
}

// Жёсткое убийство процесса (экстренная остановка). Позиции на бирже остаются.
export async function killBot(symbol: string) {
  return apiFetch(`${API}/bots/${symbol}/kill`, { method: "POST", timeoutMs: ACTION_TIMEOUT_MS });
}

export async function deleteBot(symbol: string) {
  return apiFetch(`${API}/bots/${symbol}`, { method: "DELETE" });
}

export async function updateConfig(symbol: string, config: Record<string, unknown>) {
  return apiFetch(`${API}/bots/${symbol}/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });
}

// Глобальный лимит ног реверс-цепочки для ВСЕХ ботов (без перезапуска).
export async function fetchGlobalMaxChainLegs(): Promise<{ max_chain_legs: number | null }> {
  return apiFetch(`${API}/bots/config/global/max_chain_legs`);
}

export async function updateGlobalMaxChainLegs(max_chain_legs: number | null) {
  return apiFetch(`${API}/bots/config/global/max_chain_legs`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ max_chain_legs }),
  });
}

export async function runBacktest(symbol: string, payload: Record<string, unknown>) {
  return apiFetch(`${API}/backtest/${symbol}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function syncBinance(): Promise<{ success: boolean; synced: number }> {
  return apiFetch(`${API}/binance-sync`, { method: "POST" });
}

export async function clearTrades(): Promise<{ deleted: number }> {
  return apiFetch(`${API}/trades`, { method: "DELETE" });
}

export async function getRecoveryConfig(): Promise<{ recovery_enabled: boolean; recovery_bonus_pct: number; recovery_max_pct: number }> {
  return apiFetch(`${API}/recovery/config`);
}

export async function syncClosedTrades(): Promise<{ synced: number; total: number }> {
  return apiFetch(`${API}/trades/sync-closed`, { method: "POST" });
}

export async function updateRecoveryConfig(config: { recovery_enabled: boolean; recovery_bonus_pct: number; recovery_max_pct: number }): Promise<{ recovery_enabled: boolean; recovery_bonus_pct: number; recovery_max_pct: number }> {
  return apiFetch(`${API}/recovery/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });
}

export async function healthz(): Promise<boolean> {
  try {
    const r = await fetch(`${API}/healthz`, { method: "GET" });
    return r.ok;
  } catch {
    return false;
  }
}

export async function refreshBots(): Promise<{ success: boolean; message: string }> {
  return apiFetch(`${API}/refresh`, { method: "POST" });
}

export async function stopAllBots(): Promise<{ success: boolean; message: string; bots: { symbol: string; is_running: boolean }[] }> {
  return apiFetch(`${API}/bots/stop-all`, { method: "POST" });
}

export async function closeAllAndReset(): Promise<{ success: boolean; closed_trades: number; message: string }> {
  return apiFetch(`${API}/trading/close-and-reset`, { method: "POST" });
}

export async function clearRecoveryChains(): Promise<{ deleted: number }> {
  return apiFetch(`${API}/recovery/chains`, { method: "DELETE" });
}

export async function armBot(symbol: string) {
  return apiFetch(`${API}/bots/${symbol}/arm`, { method: "POST" });
}

export async function disarmBot(symbol: string) {
  return apiFetch(`${API}/bots/${symbol}/disarm`, { method: "POST" });
}

export async function closeAllLive() {
  return apiFetch(`${API}/live/close-all`, { method: "POST" });
}

export async function fetchDailyLoss(): Promise<{
  bot_env: string;
  day?: string;
  limit: number;
  limit_pct?: number;
  limit_source?: string;
  net: number;
  realized?: number;
  unrealized?: number;
  baseline?: number;
  baseline_source?: string;
  remaining_usd?: number;
  degraded?: boolean;
  tripped: boolean;
}> {
  return apiFetch(`${API}/live/daily-loss`);
}

export async function fetchDrawdown(): Promise<{
  bot_env: string;
  wallet: number;
  upnl: number;
  equity: number;
  reference: number;
  threshold_pct: number;
  default_threshold_pct: number;
  enabled: boolean;
  drawdown_pct: number;
  worst_symbol: string | null;
  positions: Array<{ symbol: string; upnl: number; loss_pct: number; threshold_pct: number }>;
}> {
  return apiFetch(`${API}/live/drawdown`);
}

/** Точное число открытых сделок (не зависит от limit/offset страницы trades). */
export async function fetchOpenTradesCount(): Promise<{ count: number }> {
  return apiFetch(`${API}/trades/count-open`);
}

/** Реальная открытая позиция на бирже Binance Futures (не обязательно из бота). */
export interface ExchangePosition {
  symbol: string;
  side: "LONG" | "SHORT";
  qty: number;
  entry_price: number;
  mark_price: number;
  upnl: number;
  leverage: number;
  notional: number;
  margin: number;
  liquidation_price: number | null;
  roe_pct: number;
}

/** Позиции с биржи: включая открытые вручную в терминале/на сайте Binance. */
export async function fetchExchangePositions(): Promise<{
  ok: boolean;
  env: string;
  positions: ExchangePosition[];
  error?: string;
  fetched_at?: string;
}> {
  return apiFetch(`${API}/live/positions`);
}

export interface TradeLegView {
  id: number;
  trade_id: number;
  leg_index: number;
  direction: string;
  entry_price: number;
  exit_price: number | null;
  qty: number;
  pnl: number | null;
  exit_reason: string | null;
  entry_time: string;
  exit_time: string | null;
  is_open: boolean;
  sl_price: number | null;
  tp1_price: number | null;
}

export interface PositionView {
  id: number;
  symbol: string;
  direction: string;
  entry_price: number;
  qty: number;
  pnl: number | null;
  is_open: boolean;
  status: string;
  exit_reason: string | null;
  entry_time: string;
  exit_time: string | null;
  cycle_pnl: number | null;
  chain_depth: number | null;
  /** "manual" = позиция открыта ручным ордером. */
  preset?: string | null;
  is_manual?: boolean;
  legs: TradeLegView[];
}

/** История позиций с ногами (для админки и кабинета клиента). */
export async function fetchPositions(params: { clientId?: number; symbol?: string; limit?: number } = {}): Promise<{ positions: PositionView[] }> {
  const qs = new URLSearchParams();
  if (params.clientId) qs.set("clientId", String(params.clientId));
  if (params.symbol) qs.set("symbol", params.symbol);
  if (params.limit) qs.set("limit", String(params.limit));
  return apiFetch(`${API}/trades/positions?${qs.toString()}`);
}

// Релей testnet→live: счётчики и последний сигнал.
export async function fetchRelayStats(symbol?: string): Promise<{
  symbol: string | null; pending: number; consumed: number; skipped: number;
  last: any | null; last_consumed: any | null;
}> {
  const url = symbol ? `${API}/signals/stats?symbol=${symbol}` : `${API}/signals/stats`;
  return apiFetch(url);
}

// Тумблер relay-only: пишем в БД (YAML это поле не использует).
export async function setRelayOnly(symbol: string, value: boolean): Promise<unknown> {
  return updateConfig(symbol, { relay_only: value });
}

// Глобальный статус торговли: max_positions, max_positions_with_expired, и др.
export async function fetchTradingStatus(): Promise<{
  max_positions: number;
  max_positions_with_expired: number;
  max_position_loss_pct: number;
}> {
  return apiFetch(`${API}/trading/status`);
}

// ── Внутренний счёт (комиссия платформы 10% с прибыли) ──────────────────────

export interface InternalAccount {
  id: number;
  user_id: number;
  client_id?: number;
  balance_usd: number;
  cum_pnl_usd?: number;
  hwm_pnl_usd?: number;
  high_water_mark_usd: number; // совместимость: дубль hwm_pnl_usd
  created_at: string;
  updated_at: string;
}

export interface InternalTransaction {
  id: number;
  client_id?: number;
  type: "gift" | "topup" | "fee" | "adjustment" | "refund" | string;
  amount_usd: number;
  balance_after_usd: number;
  cum_pnl_after_usd?: number | null;
  related_trade_id: number | null;
  reason?: string | null;
  created_at: string;
}

export interface InternalMe {
  account: InternalAccount;
  transactions: InternalTransaction[];
}

export async function internalMe(): Promise<InternalMe> {
  return apiFetch(`${API}/internal-account/me`);
}

export async function internalStatement(limit = 200) {
  return apiFetch(`${API}/internal-account/statement?limit=${limit}`);
}

export interface BillingClient {
  id: number;
  email: string;
  status: string;
  role: string;
  balance_usd: number;
}

export async function internalClients(): Promise<{ clients: BillingClient[] }> {
  return apiFetch(`${API}/internal-account/clients`);
}

export interface ClientKeyInfo {
  id: number;
  mask: string;
  label: string | null;
  ipWhitelisted: boolean | null;
  status: string;
  updatedAt: string;
}

export interface ClientDetail {
  client: { id: number; email: string; status: string; role: string };
  key: ClientKeyInfo | null;
  masterKeyReady: boolean;
  account: {
    id: number;
    user_id: number;
    client_id: number;
    balance_usd: number;
    cum_pnl_usd: number;
    hwm_pnl_usd: number;
    high_water_mark_usd: number;
    created_at: string;
    updated_at: string;
  };
  transactions: InternalTransaction[];
}

export async function internalClientDetail(clientId: number): Promise<ClientDetail> {
  return apiFetch(`${API}/internal-account/clients/${clientId}`);
}

/** Сохранить ключи Binance клиента (секрет шифруется на сервере). */
export async function internalSaveKeys(
  clientId: number,
  apiKey: string,
  apiSecret: string,
  label?: string,
  ipWhitelisted?: boolean,
): Promise<{ ok: boolean; id: number; mask: string; created: boolean }> {
  return apiFetch(`${API}/internal-account/clients/${clientId}/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey, apiSecret, label, ipWhitelisted }),
  });
}

export async function internalDeleteKeys(clientId: number): Promise<{ ok: boolean; deleted: boolean }> {
  return apiFetch(`${API}/internal-account/clients/${clientId}/keys`, { method: "DELETE" });
}

/** Установить точный баланс клиента (админ-токен добавляет vite-прокси). */
export async function internalSetBalance(clientId: number, balanceUsd: number, reason?: string): Promise<{
  ok: boolean;
  clientId: number;
  balanceBeforeUsd: number;
  balanceAfterUsd: number;
  deltaUsd: number;
  unchanged: boolean;
}> {
  return apiFetch(`${API}/internal-account/clients/${clientId}/balance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ balanceUsd, reason: reason || undefined }),
  });
}

/** Ручное пополнение внутреннего счёта (админ-токен добавляет vite-прокси). */
export async function internalTopUp(amountUsd: number, reason?: string, clientId?: number): Promise<{
  ok: boolean;
  clientId: number;
  amountUsd: number;
  balanceBeforeUsd: number;
  balanceAfterUsd: number;
  alreadyApplied: boolean;
}> {
  return apiFetch(`${API}/internal-account/topup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amountUsd, reason: reason || undefined, clientId }),
  });
}

// ── Регистрация пользователей через Telegram ────────────────────────────────
// Отдельный сервис (127.0.0.1:5100). Через домен путь /bot-api идёт в Caddy →
// сервис регистрации; при прямом доступе к vite работает прокси из vite.config.
const REG_API = "/bot-api/registration";

export interface RegistrationLicenseInstallation {
  id: number;
  user_id: number;
  installation_id: string;
  device_name: string | null;
  app_version: string | null;
  status: string;
  activated_at: string | null;
  last_seen_at: string | null;
  revoked_at: string | null;
}

export interface RegistrationLicense {
  exists: boolean;
  pro_user_id: number | null;
  paid_until: string | null;
  active: boolean;
  days_left: number;
  gift_usd: number;
  paid_days_total: number;
  active_installation_id: string | null;
  installation_bound: boolean;
  installations: RegistrationLicenseInstallation[];
}

export interface RegisteredUser {
  id: number;
  email: string;
  role: string;
  status: "active" | "pending" | "blocked" | string;
  source: string;
  telegram_id: number | null;
  telegram_username: string | null;
  first_name: string | null;
  last_name: string | null;
  photo_url: string | null;
  notes: string | null;
  client_id: number | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  balance_usd: number;
  hwm_usd: number;
  bots_count: number;
  consent_messages: boolean;
  consent_at: string | null;
  installation_id: string | null;
  profile_slug: string;
  profile_url: string;
  license: RegistrationLicense | null;
}

export interface RegistrationStats {
  total: number;
  telegram: number;
  active: number;
  blocked: number;
  registered_today: number;
  total_balance_usd: number;
}

export interface RegistrationStatus {
  installation_id: string;
  registered: boolean;
  user: {
    telegram_id: number | null;
    telegram_username: string | null;
    first_name: string | null;
    last_name: string | null;
    status: string;
    registered_at: string;
  } | null;
  license: {
    active: boolean;
    paid_until: string | null;
    days_left: number;
    installation_bound: boolean;
  };
}

export async function registrationUsers(limit = 500): Promise<{ users: RegisteredUser[] }> {
  return apiFetch(`${REG_API}/users?limit=${limit}`);
}

export async function registrationStats(): Promise<RegistrationStats> {
  return apiFetch(`${REG_API}/stats`);
}

/** Публичный статус установки: регистрация через Telegram и лицензия. */
export async function registrationStatus(installationId: string): Promise<RegistrationStatus> {
  return apiFetch(
    `${REG_API}/status?installation_id=${encodeURIComponent(installationId)}`,
    { timeoutMs: 10000 },
  );
}

/** Выдать/продлить PRO-лицензию пользователю (админ, дни 1..3650). */
export async function registrationGrantLicense(
  id: number,
  days: number,
  note = "",
): Promise<{ ok: boolean; user: RegisteredUser; license: RegistrationLicense }> {
  return apiFetch(`${REG_API}/users/${id}/license/grant`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ days, note }),
    timeoutMs: 20000,
  });
}

/** Назначить подаренную оплату в USD (1 USD = 1 день) конкретному пользователю (админ). 0 — снять подарок. */
export async function registrationSetGiftPayment(
  id: number,
  amountUsd: number,
  note = "",
): Promise<{ ok: boolean; user: RegisteredUser; license: RegistrationLicense }> {
  return apiFetch(`${REG_API}/users/${id}/license/gift`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount_usd: amountUsd, note }),
    timeoutMs: 20000,
  });
}

/** Отвязать активную установку от PRO-лицензии пользователя (админ). */
export async function registrationUnbindLicense(
  id: number,
): Promise<{ ok: boolean; user: RegisteredUser; license: RegistrationLicense }> {
  return apiFetch(`${REG_API}/users/${id}/license/unbind`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    timeoutMs: 20000,
  });
}

export async function registrationSetStatus(id: number, status: "active" | "blocked") {
  return apiFetch(`${REG_API}/users/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
}

/** Удалить зарегистрированного пользователя (вместе с его счётом). */
export async function registrationDeleteUser(id: number): Promise<{
  ok: boolean;
  deleted: boolean;
  user_id: number;
  client_id: number | null;
}> {
  return apiFetch(`${REG_API}/users/${id}`, { method: "DELETE" });
}

export async function registrationSettings(): Promise<{ default_gift_usd: number }> {
  return apiFetch(`${REG_API}/settings`);
}

export async function registrationSetGift(default_gift_usd: number): Promise<{
  ok: boolean;
  default_gift_usd: number;
}> {
  return apiFetch(`${REG_API}/settings`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ default_gift_usd }),
  });
}

// ── Связь клиент ↔ администратор через официального Telegram-бота ───────────

export interface SupportMessage {
  id: number;
  direction: "client" | "admin" | string;
  message: string;
  created_at: string;
  telegram_delivered: boolean;
  telegram_error: string | null;
  admin_read: boolean;
  client_read: boolean;
}

export interface SupportUser {
  id: number;
  telegram_id: number | null;
  telegram_username: string | null;
  first_name: string | null;
  last_name: string | null;
  status: string;
  installation_id: string | null;
  profile_slug?: string;
}

export interface SupportThread {
  ok: boolean;
  user: SupportUser;
  messages: SupportMessage[];
  unread_admin: number;
  unread_client: number;
}

export interface SupportThreadListItem extends SupportUser {
  user_id: number;
  profile_slug: string;
  unread: number;
  last_message: SupportMessage | null;
}

export interface SupportSettings {
  admin_chat_id: string;
  configured: boolean;
  source: string;
  env_override: boolean;
  bot_username: string;
  bot_ready: boolean;
}

/** Клиент: история переписки с администратором (по installation_id). */
export async function supportClientThread(
  installationId: string,
  markRead = false,
): Promise<SupportThread> {
  return apiFetch(
    `${REG_API}/support/thread?installation_id=${encodeURIComponent(installationId)}${markRead ? "&mark_read=1" : ""}`,
    { timeoutMs: 10000 },
  );
}

/** Клиент: отправить сообщение администратору через бота. */
export async function supportClientSend(
  installationId: string,
  text: string,
): Promise<{
  ok: boolean;
  message: SupportMessage;
  delivered_to_admin: boolean;
  delivery_error: string | null;
}> {
  return apiFetch(`${REG_API}/support/message`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ installation_id: installationId, text }),
    timeoutMs: 20000,
  });
}

/** Админ: список диалогов. */
export async function supportThreads(): Promise<{ threads: SupportThreadListItem[] }> {
  return apiFetch(`${REG_API}/support/threads`, { timeoutMs: 10000 });
}

/** Админ: история диалога с пользователем (помечает входящие прочитанными). */
export async function supportAdminThread(userId: number): Promise<SupportThread> {
  return apiFetch(`${REG_API}/support/threads/${userId}`, { timeoutMs: 10000 });
}

/** Админ: ответить клиенту через бота. */
export async function supportAdminReply(
  userId: number,
  text: string,
): Promise<{
  ok: boolean;
  delivered: boolean;
  delivery_error: string | null;
  message: SupportMessage;
}> {
  return apiFetch(`${REG_API}/support/threads/${userId}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    timeoutMs: 20000,
  });
}

export async function supportSettings(): Promise<SupportSettings> {
  return apiFetch(`${REG_API}/support/settings`, { timeoutMs: 10000 });
}

export async function supportSaveSettings(
  admin_chat_id: string,
): Promise<SupportSettings & { ok: boolean }> {
  return apiFetch(`${REG_API}/support/settings`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ admin_chat_id }),
  });
}

export async function supportSendTest(): Promise<{
  ok: boolean;
  error?: string | null;
  message?: string;
}> {
  return apiFetch(`${REG_API}/support/settings/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    timeoutMs: 20000,
  });
}

// Обновление глобальных лимитов позиций (max_position_loss_pct — убыток всей
// позиции в % от депозита; один порог на всех ботов)
export async function updateGlobalLimits(
  max_positions: number,
  max_positions_with_expired: number,
  max_position_loss_pct?: number,
): Promise<{
  success: boolean;
  max_positions: number;
  max_positions_with_expired: number;
  max_position_loss_pct: number;
}> {
  return apiFetch(`${API}/trading/global-limits`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ max_positions, max_positions_with_expired, max_position_loss_pct }),
  });
}

// ── Добавление объёма к открытой позиции (README §26) ────────────────────────
// Отдельный сервис на 127.0.0.1:5200, наружу отдаётся Caddy по /scale-api/*.
// Он лишь передаёт команду процессу бота через файл и ждёт ответ: уровни
// (SL/TP/объём) живут в памяти бота, поэтому исполняет их сам бот.
const SCALE_API = (import.meta.env.VITE_SCALE_URL as string | undefined) || "/scale-api";

export interface ScaleLevelView {
  direction?: string;
  is_reverse?: boolean;
  chain_step?: number;
  qty?: number;
  entry?: number;
  mark?: number;
  sl?: number;
  sl_backstop?: number | null;
  tp?: number;
  risk_usd?: number | null;
  leg_loss_usd?: number | null;
  position_loss_usd?: number | null;
  upnl?: number;
  cycle_pnl?: number;
  wallet?: number;
  cap_pct?: number;
  cap_usd?: number;
  cap_left_usd?: number;
  sl_dist_pct?: number | null;
  tp_dist_pct?: number | null;
  cap_dist_pct?: number | null;
  notional_usd?: number;
}

export interface ScalePlanView {
  add_usdt?: number;
  add_qty?: number;
  reduce_usdt?: number;
  reduce_qty?: number;
  fill_price_est?: number;
  margin_usd?: number;
  new_qty?: number;
  new_entry?: number;
  new_sl?: number;
  new_sl_backstop?: number;
  new_tp?: number;
  new_risk_usd?: number;
  new_leg_loss_usd?: number;
  new_position_loss_usd?: number;
  new_sl_dist_pct?: number | null;
  new_tp_dist_pct?: number | null;
  new_cap_dist_pct?: number | null;
  new_notional_usd?: number;
}

export interface ScaleAfterView {
  qty?: number;
  entry?: number;
  mark?: number;
  sl?: number;
  sl_backstop?: number;
  tp?: number;
  risk_usd?: number;
  leg_loss_usd?: number;
  position_loss_usd?: number;
  filled_qty?: number;
  vwap?: number;
  chunks?: number;
  tp_placed?: boolean;
  backstop_algo_id?: number | null;
  sl_dist_pct?: number | null;
  tp_dist_pct?: number | null;
}

export interface ScaleResult {
  id?: string;
  symbol?: string;
  action?: string;
  ok: boolean;
  error?: string | null;
  before?: ScaleLevelView;
  plan?: ScalePlanView;
  after?: ScaleAfterView;
  warnings?: string[];
}

async function scaleRequest(
  action: "preview" | "execute" | "reduce_preview" | "reduce_execute",
  symbol: string,
  addUsdt: number,
  reduceUsdt: number,
): Promise<ScaleResult> {
  return apiFetch(`${SCALE_API}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      symbol,
      add_usdt: addUsdt,
      reduce_usdt: reduceUsdt,
    }),
    // preview — быстрый расчёт; execute включает MARKET-ордер и постановку TP/SL.
    timeoutMs: action === "preview" || action === "reduce_preview" ? 35000 : 130000,
  });
}

export function scalePreview(symbol: string, addUsdt: number): Promise<ScaleResult> {
  return scaleRequest("preview", symbol, addUsdt, 0);
}

export function scaleExecute(symbol: string, addUsdt: number): Promise<ScaleResult> {
  return scaleRequest("execute", symbol, addUsdt, 0);
}

export function scaleReducePreview(symbol: string, reduceUsdt: number): Promise<ScaleResult> {
  // /scale-api принимает только /preview и /execute; action=reduce_preview
  // сервис выбирает сам по полю reduce_usdt. Отдельных путей нет.
  return scaleRequest("preview", symbol, 0, reduceUsdt);
}

export function scaleReduceExecute(symbol: string, reduceUsdt: number): Promise<ScaleResult> {
  // Аналогично: /execute + reduce_usdt → action=reduce_execute на стороне бота.
  return scaleRequest("execute", symbol, 0, reduceUsdt);
}

// ── Лицензия локальной версии ────────────────────────────────────────────────

export type LicenseEdition = "free" | "pro";
export type LicenseState =
  | "free"
  | "active"
  | "expired"
  | "unlicensed"
  | "revoked"
  | "invalid";

export interface LicenseStatus {
  edition: LicenseEdition;
  hostedSite?: boolean;
  /** TESTNET всегда работает как ДЕМО PRO: без лицензии и квоты. */
  demo?: boolean;
  status: LicenseState;
  licensed: boolean;
  canStartNewEntries: boolean;
  maxActivePairs: number;
  paidUntil: string | null;
  paidDaysTotal?: number | null;
  telegramId: number | null;
  username: string;
  installationId: string | null;
  deviceName: string | null;
  activatedAt: string | null;
  lastCheckAt: string | null;
  lastSuccessfulCheckAt: string | null;
  lastCheckError: string | null;
  manageUrl: string;
  serviceUrl: string;
  message: string | null;
}

async function licenseRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const r = await fetch(`${API}/license${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      signal: ctrl.signal,
    });
    let data: any = null;
    try {
      data = await r.json();
    } catch {
      data = null;
    }
    if (!r.ok) {
      throw new Error(String(data?.error || data?.message || `API ${r.status}`));
    }
    return data as T;
  } catch (e) {
    if ((e as { name?: string } | null)?.name === "AbortError") {
      throw new Error("Сервис лицензий не ответил вовремя (таймаут)");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchLicenseStatus(): Promise<LicenseStatus> {
  return licenseRequest<LicenseStatus>("/status");
}

export function activateLicense(code: string): Promise<LicenseStatus & { ok?: boolean }> {
  return licenseRequest<LicenseStatus & { ok?: boolean }>("/activate", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export function checkLicense(): Promise<LicenseStatus & { ok?: boolean }> {
  return licenseRequest<LicenseStatus & { ok?: boolean }>("/check", {
    method: "POST",
    body: "{}",
  });
}

// ── Настройки /settings ──────────────────────────────────────────────────────
// Локальная установка: доступ по регистрации в Telegram (без пароля).
// Серверная админка (hostedSite): вход по токену администратора (cookie-сессия).

export interface SettingsRegistrationInfo {
  installation_id: string | null;
  registered: boolean;
  active: boolean;
  username: string | null;
  first_name: string | null;
  telegram_id?: number | null;
  status?: string | null;
  checked_at: string | null;
  source: "live" | "cache" | "none";
  error: string | null;
}

export interface SettingsSession {
  configured: boolean;
  authenticated: boolean;
  hostedSite: boolean;
  mode?: "admin" | "telegram";
  env?: string;
  registration?: SettingsRegistrationInfo;
}

export interface SettingsMaskedField {
  configured: boolean;
  mask: string | null;
}

export interface SettingsBinanceView {
  apiKey: SettingsMaskedField;
  apiSecret: SettingsMaskedField;
  keysChanged: boolean;
  env: string;
  envFile: string;
  testnet: boolean;
}

export interface BotSettingView {
  key: string;
  section: "sizing" | "exits" | "risk" | "reverse" | "fees";
  label: string;
  hint?: string;
  kind: "number" | "integer" | "boolean" | "enum";
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: string[];
  value: number | boolean | string;
  default: number | boolean | string;
  scope: "bot" | "global" | "runtime";
  restartRequired: boolean;
  differentPairs: number;
  totalPairs: number;
}

export interface BotSettingsView {
  env: string;
  totalPairs: number;
  updatedAt: string | null;
  settings: BotSettingView[];
}

export interface ManualOrderDefaults {
  volumeUsd: number;
  slPct: number;
  tpPct: number;
}

export interface SettingsSnapshot {
  hostedSite: boolean;
  /** Окружение API, который ответил: "live" или "testnet". */
  env: string;
  mode: {
    edition: LicenseEdition;
    hostedSite: boolean;
    status: LicenseState;
    licensed: boolean;
    canSwitch: boolean;
    canStartNewEntries: boolean;
    maxActivePairs: number;
    message: string | null;
  };
  license: LicenseStatus;
  binance: SettingsBinanceView;
  binanceEnvs: {
    live: SettingsBinanceView;
    testnet: SettingsBinanceView;
  };
  freeAi: {
    gemini: SettingsMaskedField;
    groq: SettingsMaskedField;
    openrouter: SettingsMaskedField;
  };
  paidAi: {
    openrouterKey: SettingsMaskedField;
    defaultModel: string;
  };
  botSettings: BotSettingsView;
}

export type AiSettingFieldName =
  | "gemini"
  | "groq"
  | "openrouter_free"
  | "openrouter_paid";

async function settingsRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  const hasJsonBody = init.body !== undefined;
  try {
    const r = await fetch(`${API}/settings${path}`, {
      ...init,
      credentials: "same-origin",
      headers: {
        ...(hasJsonBody ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
      signal: ctrl.signal,
    });
    let data: any = null;
    try {
      data = await r.json();
    } catch {
      data = null;
    }
    if (!r.ok) {
      const err = new Error(String(data?.error || data?.message || `API ${r.status}`));
      (err as Error & { status?: number; code?: string }).status = r.status;
      (err as Error & { code?: string }).code = data?.code;
      throw err;
    }
    return data as T;
  } catch (e) {
    if ((e as { name?: string } | null)?.name === "AbortError") {
      throw new Error("API настроек не ответил вовремя (таймаут)");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchSettingsSession(refresh = false): Promise<SettingsSession> {
  return settingsRequest<SettingsSession>(refresh ? "/session?refresh=1" : "/session");
}

/** Вход в серверную админку (hostedSite) по токену SETTINGS_ADMIN_TOKEN. */
export function loginSettings(token: string): Promise<{ ok: boolean }> {
  return settingsRequest<{ ok: boolean }>("/login", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export function logoutSettings(): Promise<{ ok: boolean }> {
  return settingsRequest<{ ok: boolean }>("/logout", {
    method: "POST",
    body: "{}",
  });
}

export function fetchSettings(): Promise<SettingsSnapshot> {
  return settingsRequest<SettingsSnapshot>("");
}

export function saveBinanceKeys(apiKey: string, apiSecret: string): Promise<SettingsSnapshot> {
  return settingsRequest<SettingsSnapshot>("/binance", {
    method: "PUT",
    body: JSON.stringify({ apiKey, apiSecret }),
  });
}

export function deleteBinanceKeys(): Promise<SettingsSnapshot> {
  return settingsRequest<SettingsSnapshot>("/binance", { method: "DELETE" });
}

export function saveBinanceKeysForEnv(
  env: "live" | "testnet",
  apiKey: string,
  apiSecret: string,
): Promise<SettingsSnapshot> {
  return settingsRequest<SettingsSnapshot>(`/binance/${env}`, {
    method: "PUT",
    body: JSON.stringify({ apiKey, apiSecret }),
  });
}

export function deleteBinanceKeysForEnv(env: "live" | "testnet"): Promise<SettingsSnapshot> {
  return settingsRequest<SettingsSnapshot>(`/binance/${env}`, { method: "DELETE" });
}

export function saveBotSettings(
  settings: Record<string, number | boolean | string>,
  applyToAll = true,
): Promise<SettingsSnapshot & { ok: boolean; result: { appliedPairs: number; appliedFields: string[]; changedKeys: string[] } }> {
  return settingsRequest<SettingsSnapshot & { ok: boolean; result: { appliedPairs: number; appliedFields: string[]; changedKeys: string[] } }>("/bots", {
    method: "PUT",
    body: JSON.stringify({ settings, applyToAll }),
  });
}

export function restartRunningBots(): Promise<{
  ok: boolean;
  restarted: string[];
  failed: Array<{ symbol: string; error?: string; message?: string }>;
  stopped: string[];
}> {
  return settingsRequest("/restart-bots", {
    method: "POST",
    body: "{}",
  });
}

export function fetchManualOrderDefaults(): Promise<ManualOrderDefaults> {
  return settingsRequest<ManualOrderDefaults>("/public/manual-defaults");
}

export function saveAiSetting(
  field: AiSettingFieldName,
  value: string,
): Promise<SettingsSnapshot> {
  return settingsRequest<SettingsSnapshot>(`/ai/${encodeURIComponent(field)}`, {
    method: "PUT",
    body: JSON.stringify({ value }),
  });
}

export function deleteAiSetting(field: AiSettingFieldName): Promise<SettingsSnapshot> {
  return settingsRequest<SettingsSnapshot>(`/ai/${encodeURIComponent(field)}`, {
    method: "DELETE",
  });
}

export function setSiteEdition(
  edition: LicenseEdition,
): Promise<SettingsSnapshot & { ok: boolean; edition: LicenseEdition }> {
  return settingsRequest<SettingsSnapshot & { ok: boolean; edition: LicenseEdition }>("/mode", {
    method: "PUT",
    body: JSON.stringify({ edition }),
  });
}

// ── Обновления локальной установки ──────────────────────────────────────────

export interface UpdateAgentInfo {
  alive: boolean;
  heartbeatAt: string | null;
  pid: number | null;
  startedAt: string | null;
  version: string | null;
}

export interface UpdateInstallStatus {
  state: string;
  request_id: string | null;
  progress: number;
  message: string;
  step?: string;
  error: string | null;
  started_at?: string | null;
  updated_at?: string | null;
  from_version?: string | null;
  to_version?: string | null;
  current_version?: string | null;
  restart_bots?: string[];
  restarted_bots?: string[];
  failed_bots?: Array<{ symbol: string; error?: string }>;
  testnet_restart_bots?: string[];
  testnet_restarted_bots?: string[];
  testnet_failed_bots?: Array<{ symbol: string; error?: string }>;
  warnings?: string[];
  [key: string]: unknown;
}

export interface UpdateStatus {
  enabled: boolean;
  hostedSite: boolean;
  currentVersion: string;
  latestVersion: string | null;
  latestBuiltAt: string | null;
  latestSha256: string | null;
  latestBytes: number | null;
  updateAvailable: boolean;
  checking: boolean;
  lastCheckAt: string | null;
  lastAttemptAt: string | null;
  lastCheckError: string | null;
  agent: UpdateAgentInfo;
  install: UpdateInstallStatus;
  installInProgress: boolean;
}

export interface UpdateProgressResponse {
  ok: boolean;
  agent: UpdateAgentInfo;
  status: UpdateInstallStatus;
  in_progress: boolean;
  currentVersion: string;
}

export function fetchUpdateStatus(): Promise<UpdateStatus> {
  return settingsRequest<UpdateStatus>("/updates/status");
}

export function checkUpdates(): Promise<UpdateStatus & { ok: boolean }> {
  return settingsRequest<UpdateStatus & { ok: boolean }>("/updates/check", {
    method: "POST",
    body: "{}",
  });
}

export function installUpdate(): Promise<{
  ok: boolean;
  request_id: string;
  target_version: string;
  restart_bots: string[];
  agent_restart_hint?: string;
}> {
  return settingsRequest("/updates/install", {
    method: "POST",
    body: "{}",
  });
}

export function fetchUpdateProgress(): Promise<UpdateProgressResponse> {
  return settingsRequest<UpdateProgressResponse>("/updates/progress");
}

// ── Рекламные баннеры (центральный сервис pro-billing) ──────────────────────

export interface BannerImageView {
  file: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
}

export interface BannerDailyStat {
  day: string;
  impressions: number;
  clicks: number;
}

export interface BannerView {
  id: number;
  link_url: string;
  pc: BannerImageView;
  mobile: BannerImageView;
  created_at: string;
  updated_at: string;
  stats: {
    impressions: number;
    clicks: number;
    daily: BannerDailyStat[];
  };
}

export interface BannerManageResponse {
  banners: BannerView[];
  limit: number;
}

export interface BannerImageInput {
  data: string;
  mime: string;
}

export interface BannerCreatePayload {
  link: string;
  pc: BannerImageInput;
  mobile: BannerImageInput;
}

export async function fetchBannerActive(): Promise<{ banners: BannerView[] }> {
  return apiFetch(`${API}/banners/active`);
}

export async function recordBannerImpression(bannerId: number): Promise<{ ok: boolean }> {
  return apiFetch(`${API}/banners/impression`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ banner_id: bannerId }),
  });
}

export function bannerFileUrl(banner: BannerView, kind: "pc" | "mobile"): string {
  return `/api/banners/file/${banner.id}/${banner[kind].file}`;
}

// Запросы к /api/banners/manage защищены той же настройкой /settings
// (cookie-сессия), поэтому нужен отдельный fetch без префикса /settings.
async function bannerManageRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const r = await fetch(`${API}${path}`, {
      ...init,
      credentials: "same-origin",
      headers: {
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
      signal: ctrl.signal,
    });
    let data: any = null;
    try {
      data = await r.json();
    } catch {
      data = null;
    }
    if (!r.ok) {
      const err = new Error(String(data?.error || data?.message || `API ${r.status}`));
      (err as Error & { status?: number }).status = r.status;
      throw err;
    }
    return data as T;
  } catch (e) {
    if ((e as { name?: string })?.name === "AbortError") {
      throw new Error("API баннеров не ответил за время (таймаут)");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBannerManage(): Promise<BannerManageResponse> {
  return bannerManageRequest<BannerManageResponse>("/banners/manage");
}

export async function createBanner(payload: BannerCreatePayload): Promise<BannerView> {
  return bannerManageRequest<BannerView>("/banners/manage", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateBannerLink(id: number, link: string): Promise<BannerView> {
  return bannerManageRequest<BannerView>(`/banners/manage/${id}`, {
    method: "PUT",
    body: JSON.stringify({ link }),
  });
}

export async function deleteBanner(id: number): Promise<{ ok: boolean; deleted: number }> {
  return bannerManageRequest<{ ok: boolean; deleted: number }>(`/banners/manage/${id}`, {
    method: "DELETE",
  });
}

// ── Авторежим торговли (Auto LIVE / Auto TESTNET; TESTNET — демо PRO, LIVE — только PRO) ──
// Управление идёт независимо для LIVE и TESTNET через явный base окружения:
// getApiBaseForTradingEnv(env) → /api для своего стека, /api-alt для другого.

export type AutoModeAiProvider =
  | "auto"
  | "openrouter_paid"
  | "gemini"
  | "openrouter"
  | "groq";

export interface AutoModeQuotaInfo {
  automaticAvailable: boolean;
  unlimited: boolean;
  limit: number;
  used: number;
  remaining: number;
}

export interface AutoModeAiStatus {
  automaticAvailable: boolean;
  freeAiLimitPerDollar: number;
  freeProviders: string[];
  paidProvider: string;
  quota: AutoModeQuotaInfo;
  paidModelPresets: string[];
  paidDefaultModel: string;
}

export interface AutoModeResolvedAi {
  choice: AutoModeAiProvider;
  provider: string;
  model: string;
  configured: boolean;
  reason: string | null;
}

export interface AutoModeLicenseView {
  edition: "free" | "pro";
  hostedSite: boolean;
  status: string;
  licensed: boolean;
  demo?: boolean;
  canStartNewEntries: boolean;
  maxActivePairs: number;
  paidUntil: string | null;
  paidDaysTotal: number | null;
  message: string | null;
}

export interface AutoModePairMetrics {
  recommendation_score: number | null;
  atr_pct: number | null;
  ema_dev_pct: number | null;
  move_pct: number | null;
  price: number | null;
  ema_trend: string | null;
  atr_regime: string | null;
}

export interface AutoModeTickPair {
  symbol: string;
  action: string;
  reason: string | null;
  picked_by: string[];
  metrics: AutoModePairMetrics | null;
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

export interface AutoModeTickRecord {
  at: string;
  trigger: string;
  status: "running" | "ok" | "error" | "disabled";
  selected_count: number;
  analyzed: number;
  orders_created: number;
  pairs: AutoModeTickPair[];
  error: string | null;
  duration_ms: number;
}

export interface AutoModeStatus {
  env: string;
  enabled: boolean;
  volume_usd: number;
  ai_provider: AutoModeAiProvider;
  ai_model: string;
  provider_choices: AutoModeAiProvider[];
  next_tick_at: string | null;
  last_tick_at: string | null;
  last_tick_status: string | null;
  last_error: string | null;
  updated_at: string;
  pro_active: boolean;
  license: AutoModeLicenseView;
  resolved_ai: AutoModeResolvedAi;
  ai_status: AutoModeAiStatus;
  interval_ms: number;
  history: AutoModeTickRecord[];
}

export interface AutoModeSettingsPatch {
  enabled?: boolean;
  volume_usd?: number;
  ai_provider?: AutoModeAiProvider;
  ai_model?: string;
}

async function autoModeRequest<T>(
  env: TradingEnv,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  const base = getApiBaseForTradingEnv(env);
  const hasJsonBody = init.body !== undefined;
  try {
    const r = await fetch(`${base}/auto-mode${path}`, {
      ...init,
      credentials: "same-origin",
      headers: {
        ...(hasJsonBody ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
      signal: ctrl.signal,
    });
    let data: any = null;
    try {
      data = await r.json();
    } catch {
      data = null;
    }
    if (!r.ok) {
      const err = new Error(
        String(data?.error || data?.message || `API авторежима ${r.status}`),
      ) as Error & { status?: number; code?: string };
      err.status = r.status;
      err.code = data?.code;
      throw err;
    }
    return data as T;
  } catch (e) {
    if ((e as { name?: string } | null)?.name === "AbortError") {
      throw new Error(`API авторежима (${env}) не ответил вовремя (таймаут)`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchAutoModeStatus(env: TradingEnv): Promise<AutoModeStatus> {
  return autoModeRequest<AutoModeStatus>(env, "");
}

export function saveAutoModeSettings(
  env: TradingEnv,
  patch: AutoModeSettingsPatch,
): Promise<AutoModeStatus & { ok?: boolean }> {
  return autoModeRequest<AutoModeStatus & { ok?: boolean }>(env, "", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}
