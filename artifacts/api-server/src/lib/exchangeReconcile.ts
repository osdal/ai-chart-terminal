import fs from "fs";
import yaml from "js-yaml";
import { and, eq, isNull } from "drizzle-orm";
import {
  db,
  botsTable,
  tradesTable,
  tradeLegsTable,
  manualOrdersTable,
} from "@workspace/db";
import {
  binanceRequest,
  getBinanceEnv,
  syncBinanceTime,
  getExchangeFilters,
  roundStep,
  floorStep,
} from "../grid-orders-lib";
import { statePathForBot, configPathForBot, botKeyOf } from "../botPaths";
import { logger } from "./logger";
import {
  ensureManualOrdersTable,
  effectiveManualTtlSec,
  manualOrderTtlSec,
  manualLimitCancelAt,
  manualOrderCancelAt,
} from "./manualOrders";
import { tryFindAllBotPids } from "../routes/bots";

/**
 * Сверка локального состояния (таблицы trades/bots.position и state-файлы)
 * с реальными позициями Binance Futures при старте API.
 *
 * Раньше позиция, закрытая на бирже (TP/SL/ликвидация/бэкстоп) при мёртвом
 * боте, оставалась в БД как is_open=1 и в bots.position, из-за чего дашборд
 * показывал фантомные позиции. Здесь при старте:
 *  - закрываем открытые сделки в БД, которых нет на бирже, подтягивая
 *    реальные exit_price/PnL/комиссию из userTrades;
 *  - очищаем bots.position и осиротевшие state-файлы для флэт-символов
 *    (state живого процесса не трогаем);
 *  - закрываем зависшие claimed-лимитные заявки, по которым ордер уже
 *    исполнился/отменился на бирже (отдельной периодической функцией).
 *
 * При отсутствии ключей или ошибке сети сверка безопасно пропускается.
 */

export interface ExchangeReconcileResult {
  skipped?: string;
  exchangePositions: string[];
  closedTradeIds: number[];
  clearedBots: string[];
  removedStateFiles: string[];
  errors: string[];
}

export interface ManualOrderReconcileResult {
  skipped?: string;
  updated: Array<{ id: number; status: string; note?: string }>;
  errors: string[];
}

export interface IdleReconcileResult {
  skipped?: string;
  exchangePositions: string[];
  closedTradeIds: number[];
  restoredTradeIds: number[];
  clearedBots: string[];
  removedStateFiles: string[];
  protection: Array<{
    symbol: string;
    placedTp: boolean;
    placedBackstop: boolean;
    errors: string[];
  }>;
  errors: string[];
}

type ExchangePosition = {
  symbol: string;
  amt: number;
  qty: number;
  entryPrice: number;
  markPrice: number;
  upnl: number;
};

type ParsedFill = {
  time: number;
  qty: number;
  price: number;
  side: string;
  realizedPnl: number;
  commission: number;
  commissionAsset: string;
  orderId: number | null;
};

function parseNumber(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseFills(raw: unknown): ParsedFill[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedFill[] = [];
  for (const item of raw as Array<Record<string, unknown>>) {
    const time = parseNumber(item?.time);
    const price = parseNumber(item?.price);
    const qty = parseNumber(item?.qty);
    if (time <= 0 || price <= 0 || qty <= 0) continue;
    out.push({
      time,
      qty,
      price,
      side: String(item?.side ?? "").toUpperCase(),
      realizedPnl: parseNumber(item?.realizedPnl),
      commission: parseNumber(item?.commission),
      commissionAsset: String(item?.commissionAsset ?? ""),
      orderId: item?.orderId == null ? null : parseNumber(item?.orderId),
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

async function fetchExchangePositions(): Promise<Map<string, ExchangePosition>> {
  const raw = await binanceRequest("GET", "/fapi/v2/positionRisk", {});
  const list = Array.isArray(raw) ? raw : [];
  const map = new Map<string, ExchangePosition>();
  for (const p of list as Array<Record<string, unknown>>) {
    const amt = parseNumber(p?.positionAmt);
    if (Math.abs(amt) < 1e-12) continue;
    const symbol = String(p?.symbol ?? "").toUpperCase();
    if (!symbol) continue;
    map.set(symbol, {
      symbol,
      amt,
      qty: Math.abs(amt),
      entryPrice: parseNumber(p?.entryPrice),
      markPrice: parseNumber(p?.markPrice),
      upnl: parseNumber(p?.unRealizedProfit),
    });
  }
  return map;
}

type ExitSummary = {
  exitPrice: number;
  exitTime: string;
  pnl: number;
  commission: number;
};

/**
 * Считает итог закрытия по userTrades: взвешенная цена закрывающих филлов,
 * время последнего закрывающего филла, net PnL = сумма realizedPnl - комиссия
 * (USDT). Окно начинается от фактического входа (или entry_time сделки) и
 * заканчивается последним закрывающим филлом, чтобы не захватить следующий цикл.
 */
async function buildExitSummary(
  symbol: string,
  trade: typeof tradesTable.$inferSelect,
): Promise<ExitSummary | null> {
  const entryMs = Date.parse(trade.entry_time);
  const positionSide = String(trade.direction || "LONG").toUpperCase() === "SHORT" ? "SELL" : "BUY";
  const closeSide = positionSide === "BUY" ? "SELL" : "BUY";
  const params: Record<string, string | number> = { symbol, limit: 1000 };
  if (Number.isFinite(entryMs) && entryMs > 0) {
    params.startTime = Math.max(0, Math.floor(entryMs) - 120_000);
  }
  const fills = parseFills(await binanceRequest("GET", "/fapi/v1/userTrades", params));
  if (fills.length === 0) return null;

  // Начало окна: фактический вход. Если entry_time записан сразу после филла,
  // ищем подходящий входной филл чуть раньше/рядом; иначе берём entry_time.
  let startMs = Number.isFinite(entryMs) && entryMs > 0 ? entryMs : fills[0].time;
  if (Number.isFinite(entryMs) && entryMs > 0) {
    const refPrice = parseNumber(trade.entry_price);
    const tol = Math.max(refPrice * 0.01, 1e-9);
    let best: ParsedFill | null = null;
    let bestDist = Infinity;
    for (const f of fills) {
      if (f.side !== positionSide) continue;
      const dist = Math.abs(f.time - entryMs);
      if (dist > 120_000) continue;
      if (refPrice > 0 && Math.abs(f.price - refPrice) > tol) continue;
      if (trade.qty > 0 && f.qty > trade.qty * 1.5 + 1e-9) continue;
      if (dist < bestDist) {
        best = f;
        bestDist = dist;
      }
    }
    if (best) startMs = Math.min(startMs, best.time);
  }

  // Последний входной филл после startMs — отсекает филлы предыдущих ног.
  let lastOpenMs = 0;
  for (const f of fills) {
    if (f.side !== positionSide) continue;
    if (f.time < startMs) continue;
    if (f.time > lastOpenMs) lastOpenMs = f.time;
  }

  let flatMs = 0;
  for (const f of fills) {
    if (f.side !== closeSide) continue;
    if (f.time < startMs) continue;
    if (lastOpenMs && f.time < lastOpenMs) continue;
    if (f.time > flatMs) flatMs = f.time;
  }

  // Если закрывающих филлов нет (например, позиция закрыта ликвидацией с
  // нестандартной записью), берём последний филл после входа как ориентир.
  if (flatMs <= 0) {
    const afterEntry = fills.filter((f) => f.time >= startMs);
    if (afterEntry.length === 0) return null;
    flatMs = afterEntry[afterEntry.length - 1].time;
  }

  let realized = 0;
  let commission = 0;
  let closeQty = 0;
  let closeNotional = 0;
  let lastPrice = 0;
  for (const f of fills) {
    if (f.time < startMs || f.time > flatMs) continue;
    realized += f.realizedPnl;
    if (f.commissionAsset === "USDT") commission += f.commission;
    if (f.side === closeSide && (!lastOpenMs || f.time >= lastOpenMs)) {
      closeQty += f.qty;
      closeNotional += f.qty * f.price;
      lastPrice = f.price;
    }
  }
  const exitPrice = closeQty > 0 && closeNotional > 0
    ? closeNotional / closeQty
    : lastPrice || parseNumber(trade.entry_price);
  if (!(exitPrice > 0)) return null;
  const pnl = realized - commission;
  return {
    exitPrice: Number(exitPrice.toFixed(8)),
    exitTime: new Date(flatMs).toISOString(),
    pnl: Number(pnl.toFixed(4)),
    commission: Number(commission.toFixed(6)),
  };
}

async function closeStaleTradeInDb(
  trade: typeof tradesTable.$inferSelect,
): Promise<{ closed: boolean; exitPrice: number; pnl: number; fallback: boolean }> {
  const symbol = String(trade.symbol || "").toUpperCase();
  const summary = await buildExitSummary(symbol, trade);
  const fallback = !summary;
  const final = summary ?? {
    exitPrice: parseNumber(trade.entry_price),
    exitTime: new Date().toISOString(),
    pnl: 0,
    commission: 0,
  };
  if (!(final.exitPrice > 0)) {
    return { closed: false, exitPrice: 0, pnl: 0, fallback: true };
  }
  await db
    .update(tradesTable)
    .set({
      is_open: false,
      status: "closed",
      exit_reason: "exchange_closed",
      exit_price: final.exitPrice,
      pnl: final.pnl,
      commission: final.commission,
      cycle_pnl: final.pnl,
      leg_pnl: final.pnl,
      chain_depth: trade.chain_depth ?? 1,
      exit_time: final.exitTime,
    })
    .where(eq(tradesTable.id, trade.id));
  try {
    await db
      .update(tradeLegsTable)
      .set({
        is_open: false,
        exit_reason: "exchange_closed",
        exit_price: final.exitPrice,
        pnl: final.pnl,
        commission: final.commission,
        exit_time: final.exitTime,
      })
      .where(and(eq(tradeLegsTable.trade_id, trade.id), eq(tradeLegsTable.is_open, true)));
  } catch (e) {
    logger.debug({ err: String(e), tradeId: trade.id }, "[reconcile] trade_legs close failed");
  }
  return {
    closed: true,
    exitPrice: final.exitPrice,
    pnl: final.pnl,
    fallback,
  };
}

export async function reconcileExchangeOnStartup(): Promise<ExchangeReconcileResult> {
  const result: ExchangeReconcileResult = {
    exchangePositions: [],
    closedTradeIds: [],
    clearedBots: [],
    removedStateFiles: [],
    errors: [],
  };
  const { apiKey, apiSecret } = getBinanceEnv();
  if (!apiKey || !apiSecret) {
    result.skipped = "binance keys not configured";
    return result;
  }

  let exchange: Map<string, ExchangePosition>;
  try {
    await syncBinanceTime();
    exchange = await fetchExchangePositions();
  } catch (e) {
    const msg = `exchange positionRisk failed: ${String(e)}`;
    result.errors.push(msg);
    logger.warn({ err: String(e) }, "[reconcile] exchange positionRisk failed — skipping startup reconcile");
    return result;
  }
  result.exchangePositions = Array.from(exchange.keys()).sort();

  // 1. Закрываем открытые сделки, которых нет на бирже.
  try {
    const openTrades = await db
      .select()
      .from(tradesTable)
      .where(and(eq(tradesTable.is_open, true), isNull(tradesTable.reject_reason)));
    for (const trade of openTrades) {
      const symbol = String(trade.symbol || "").toUpperCase();
      if (!symbol || exchange.has(symbol)) continue;
      // Paper-сделки живут только в БД (на бирже их нет) — их закрывает бот.
      if (String(trade.mode || "").toLowerCase() === "paper") continue;
      try {
        const closeRes = await closeStaleTradeInDb(trade);
        if (!closeRes.closed) {
          result.errors.push(`trade #${trade.id} ${symbol}: no exchange fills for close`);
          logger.warn(
            { tradeId: trade.id, symbol },
            "[reconcile] no userTrades found to close stale trade — left open",
          );
          continue;
        }
        result.closedTradeIds.push(trade.id);
        logger.info(
          {
            tradeId: trade.id,
            symbol,
            exitPrice: closeRes.exitPrice,
            pnl: closeRes.pnl,
            fallback: closeRes.fallback,
          },
          closeRes.fallback
            ? "[reconcile] closed stale trade without fills (neutral fallback)"
            : "[reconcile] closed stale trade not present on exchange",
        );
      } catch (e) {
        const msg = `trade #${trade.id} ${symbol}: ${String(e)}`;
        result.errors.push(msg);
        logger.warn({ err: String(e), tradeId: trade.id, symbol }, "[reconcile] stale trade close failed");
      }
    }
  } catch (e) {
    result.errors.push(`trades query failed: ${String(e)}`);
    logger.warn({ err: String(e) }, "[reconcile] open trades query failed");
  }

  // 2. Чистим bots.position и state-файлы для символов, которых нет на бирже.
  let aliveKeys: Set<string> | null = null;
  try {
    const alive = await tryFindAllBotPids();
    if (alive) aliveKeys = new Set(alive.keys());
  } catch {
    aliveKeys = null;
  }
  try {
    const bots = await db.select().from(botsTable);
    const now = new Date().toISOString();
    for (const bot of bots) {
      const symbol = String(bot.symbol || "").toUpperCase();
      if (!symbol || exchange.has(symbol)) continue;
      const hasPosition = bot.position != null && String(bot.position).trim() !== "" && bot.position !== "null";
      let cleared = false;
      if (hasPosition) {
        await db
          .update(botsTable)
          .set({ position: null, updated_at: now })
          .where(eq(botsTable.symbol, bot.symbol));
        result.clearedBots.push(bot.symbol);
        cleared = true;
      }
      // State-файл живого процесса не удаляем: он может быть в процессе старта.
      const alive = aliveKeys ? aliveKeys.has(String(bot.bot_key || symbol).toLowerCase()) : false;
      if (alive) continue;
      try {
        const stateFile = statePathForBot(bot.symbol, bot.bot_key);
        if (fs.existsSync(stateFile)) {
          fs.unlinkSync(stateFile);
          result.removedStateFiles.push(stateFile);
          logger.info({ symbol, stateFile }, "[reconcile] removed stale bot state file");
        }
      } catch (e) {
        logger.debug({ err: String(e), symbol }, "[reconcile] state file removal failed");
      }
      if (cleared) {
        logger.info({ symbol }, "[reconcile] cleared bots.position for flat symbol");
      }
    }
  } catch (e) {
    result.errors.push(`bots reconcile failed: ${String(e)}`);
    logger.warn({ err: String(e) }, "[reconcile] bots clean-up failed");
  }

  return result;
}

function parseManualOrderResult(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

// ── Периодическая сверка простаивающих символов и биржевая защита ──────────

type BotLike = {
  id?: number | null;
  symbol: string;
  bot_key?: string | null;
  client_id?: number | null;
  leverage?: number | null;
  sl_pct?: number | null;
  tp1_pct?: number | null;
  tp2_pct?: number | null;
};

type PositionLevels = {
  direction: "LONG" | "SHORT";
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  tpTarget: number;
  tp1Hit: boolean;
  fullTpClose: boolean;
  preset: string;
};

type ManualLevels = {
  slPrice?: number;
  tp1Price?: number;
  tp2Price?: number;
  slPct?: number;
  tpPct?: number;
  preset?: string;
  fullTpClose?: boolean;
  entryTime?: string;
  tradeId?: number | null;
};

type ProtectionCfg = {
  enabled: boolean;
  pct: number;
  workingType: "MARK_PRICE" | "CONTRACT_PRICE";
  leverage: number;
  slPct: number;
  tp1Pct: number;
  tp2Pct: number;
};

function readBotYaml(bot: BotLike): Record<string, unknown> {
  try {
    const file = configPathForBot(bot);
    if (!fs.existsSync(file)) return {};
    const parsed = yaml.load(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseCfgBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (v === undefined || v === null || v === "") return fallback;
  return !["0", "false", "no", "off"].includes(String(v).trim().toLowerCase());
}

function protectionCfgFor(bot: BotLike): ProtectionCfg {
  const y = readBotYaml(bot);
  const num = (v: unknown, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const wt = String(y.exchange_sl_backstop_working_type ?? "CONTRACT_PRICE").trim().toUpperCase();
  return {
    enabled: parseCfgBool(y.exchange_sl_backstop_enabled, true),
    pct: num(y.exchange_sl_backstop_pct, 2),
    workingType: wt === "MARK_PRICE" ? "MARK_PRICE" : "CONTRACT_PRICE",
    leverage: Math.max(1, num(y.leverage, num(bot.leverage, 10))),
    slPct: num(y.sl_pct, num(bot.sl_pct, 0.5)),
    tp1Pct: num(y.tp1_pct, num(bot.tp1_pct, 1)),
    tp2Pct: num(y.tp2_pct, num(bot.tp2_pct, 2)),
  };
}

function stateFileFor(bot: BotLike): string {
  return statePathForBot(bot.symbol, bot.bot_key);
}

function readBotState(bot: BotLike): Record<string, unknown> | null {
  try {
    const file = stateFileFor(bot);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function toIsoOrFallback(v: unknown, fallback: string): string {
  if (typeof v === "string" && v.trim()) {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  }
  return fallback;
}

function validLevels(
  direction: "LONG" | "SHORT",
  entry: number,
  sl: number,
  tp1: number,
  tp2: number,
): boolean {
  if (!(entry > 0 && sl > 0 && tp1 > 0 && tp2 > 0)) return false;
  if (direction === "LONG") return sl < entry && tp1 > entry && tp2 > entry;
  return sl > entry && tp1 < entry && tp2 < entry;
}

function derivePositionLevels(
  pos: ExchangePosition,
  bot: BotLike,
  trade: typeof tradesTable.$inferSelect | undefined,
  state: Record<string, unknown> | null,
  manual?: ManualLevels,
  preferManual = false,
): PositionLevels {
  const direction: "LONG" | "SHORT" = pos.amt > 0 ? "LONG" : "SHORT";
  let entry = pos.entryPrice > 0 ? pos.entryPrice : 0;
  if (!(entry > 0) && state) entry = parseNumber(state.entry_price);
  if (!(entry > 0) && trade) entry = parseNumber(trade.entry_price);
  if (!(entry > 0)) entry = parseNumber(trade?.entry_price);

  const cfg = protectionCfgFor(bot);
  const cfgLevels = () => {
    if (!(entry > 0)) return null;
    if (direction === "LONG") {
      return {
        sl: entry * (1 - cfg.slPct / 100),
        tp1: entry * (1 + cfg.tp1Pct / 100),
        tp2: entry * (1 + cfg.tp2Pct / 100),
      };
    }
    return {
      sl: entry * (1 + cfg.slPct / 100),
      tp1: entry * (1 - cfg.tp1Pct / 100),
      tp2: entry * (1 - cfg.tp2Pct / 100),
    };
  };

  const fromManual = (): { sl: number; tp1: number; tp2: number } | null => {
    if (!manual) return null;
    if (
      manual.slPrice && manual.slPrice > 0
      && manual.tp1Price && manual.tp1Price > 0
    ) {
      const tp2 = manual.tp2Price && manual.tp2Price > 0 ? manual.tp2Price : manual.tp1Price;
      if (validLevels(direction, entry, manual.slPrice, manual.tp1Price, tp2)) {
        return { sl: manual.slPrice, tp1: manual.tp1Price, tp2 };
      }
    }
    if (!(entry > 0) || !(manual.slPct && manual.slPct > 0) || !(manual.tpPct && manual.tpPct > 0)) {
      return null;
    }
    const mul = direction === "LONG" ? 1 : -1;
    const sl = entry * (1 - mul * manual.slPct / 100);
    const tp = entry * (1 + mul * manual.tpPct / 100);
    return { sl, tp1: tp, tp2: tp };
  };

  const fromState = (): { sl: number; tp1: number; tp2: number } | null => {
    if (!state) return null;
    if (String(state.direction ?? "").toUpperCase() !== direction) return null;
    const sl = parseNumber(state.sl_price);
    const tp1 = parseNumber(state.tp1_price);
    const tp2 = parseNumber(state.tp2_price);
    return validLevels(direction, entry, sl, tp1, tp2) ? { sl, tp1, tp2 } : null;
  };

  const fromTrade = (): { sl: number; tp1: number; tp2: number } | null => {
    if (!trade || String(trade.direction ?? "").toUpperCase() !== direction) return null;
    const sl = parseNumber(trade.sl_price);
    const tp1 = parseNumber(trade.tp1_price);
    const tp2 = parseNumber(trade.tp2_price);
    return validLevels(direction, entry, sl, tp1, tp2) ? { sl, tp1, tp2 } : null;
  };

  const getters = preferManual
    ? [fromManual, fromState, fromTrade, fromManual, cfgLevels]
    : [fromState, fromTrade, fromManual, cfgLevels];
  let chosen = cfgLevels() ?? { sl: entry * 0.995, tp1: entry * 1.01, tp2: entry * 1.02 };
  for (const getter of getters) {
    const candidate = getter();
    if (candidate && validLevels(direction, entry, candidate.sl, candidate.tp1, candidate.tp2)) {
      chosen = candidate;
      break;
    }
  }

  const tp1Hit = Boolean(state?.tp1_hit ?? false);
  const fullTpClose = Boolean(manual?.fullTpClose ?? state?.full_tp_close ?? false);
  const tpTarget = tp1Hit ? chosen.tp2 : (fullTpClose ? chosen.tp1 : chosen.tp1);
  return {
    direction,
    entry,
    sl: chosen.sl,
    tp1: chosen.tp1,
    tp2: chosen.tp2,
    tpTarget: tpTarget > 0 ? tpTarget : chosen.tp1,
    tp1Hit,
    fullTpClose,
    preset: String(state?.preset || manual?.preset || "recovered"),
  };
}

async function ensureTradeForPosition(
  symbol: string,
  pos: ExchangePosition,
  levels: PositionLevels,
  bot: BotLike | null,
  state: Record<string, unknown> | null,
  opts?: { manual?: ManualLevels; preferManual?: boolean },
): Promise<{ trade: typeof tradesTable.$inferSelect; created: boolean }> {
  const symbolUp = symbol.toUpperCase();
  const direction = levels.direction;
  const entry = pos.entryPrice > 0 ? pos.entryPrice : levels.entry;
  const openTrades = await db
    .select()
    .from(tradesTable)
    .where(and(eq(tradesTable.symbol, symbolUp), eq(tradesTable.is_open, true)));
  let trade = openTrades.length > 0 ? openTrades[openTrades.length - 1] : undefined;

  if (trade) {
    const patch: Record<string, unknown> = {};
    if (String(trade.direction || "").toUpperCase() !== direction) patch.direction = direction;
    if (entry > 0 && Math.abs(Number(trade.entry_price || 0) - entry) > Math.max(1e-12, entry * 1e-4)) {
      patch.entry_price = entry;
    }
    if (Math.abs(Number(trade.qty || 0) - pos.qty) > Math.max(1e-12, pos.qty * 1e-6)) {
      patch.qty = pos.qty;
    }
    if (Math.abs(Number(trade.sl_price || 0) - levels.sl) > Math.max(1e-12, levels.sl * 1e-6)) {
      patch.sl_price = levels.sl;
    }
    if (Math.abs(Number(trade.tp1_price || 0) - levels.tp1) > Math.max(1e-12, levels.tp1 * 1e-6)) {
      patch.tp1_price = levels.tp1;
    }
    if (Math.abs(Number(trade.tp2_price || 0) - levels.tp2) > Math.max(1e-12, levels.tp2 * 1e-6)) {
      patch.tp2_price = levels.tp2;
    }
    if (Object.keys(patch).length > 0) {
      const [updated] = await db
        .update(tradesTable)
        .set(patch)
        .where(eq(tradesTable.id, trade.id))
        .returning();
      if (updated) trade = updated;
    }
    return { trade, created: false };
  }

  const now = new Date().toISOString();
  const entryTime = opts?.manual?.entryTime
    || toIsoOrFallback(state?.opened_at, toIsoOrFallback(state?.entry_timestamp, now));
  const [inserted] = await db
    .insert(tradesTable)
    .values({
      bot_id: bot?.id ?? null,
      symbol: symbolUp,
      direction,
      entry_price: entry > 0 ? entry : levels.entry,
      qty: pos.qty,
      sl_price: levels.sl,
      tp1_price: levels.tp1,
      tp2_price: levels.tp2,
      entry_time: entryTime,
      is_open: true,
      mode: "live",
      status: "open",
      preset: opts?.manual?.preset || (opts?.preferManual ? "manual" : levels.preset),
      chain_depth: 1,
    })
    .returning();
  return { trade: inserted, created: true };
}

function writeStateIfMissing(
  bot: BotLike,
  pos: ExchangePosition,
  levels: PositionLevels,
  tradeId: number | null,
  state: Record<string, unknown> | null,
  opts?: { manual?: ManualLevels },
): void {
  try {
    const file = stateFileFor(bot);
    if (fs.existsSync(file)) return;
    const now = new Date().toISOString();
    const openedAt = opts?.manual?.entryTime
      || toIsoOrFallback(state?.opened_at, toIsoOrFallback(state?.entry_timestamp, now));
    const entryTimestamp = opts?.manual?.entryTime
      || (typeof state?.entry_timestamp === "string" ? state.entry_timestamp : openedAt);
    const payload = {
      direction: levels.direction,
      entry_price: pos.entryPrice > 0 ? pos.entryPrice : levels.entry,
      sl_price: levels.sl,
      tp1_price: levels.tp1,
      tp2_price: levels.tp2,
      total_qty: pos.qty,
      remaining_qty: pos.qty,
      tp1_hit: levels.tp1Hit,
      full_tp_close: levels.fullTpClose,
      realized_pnl: 0,
      entry_timestamp: entryTimestamp,
      preset: opts?.manual?.preset || (opts?.preferManual ? "manual" : levels.preset),
      is_recovery: false,
      recovery_chain_id: null,
      trade_id: tradeId,
      opened_at: openedAt,
      mode: "live",
      reject_reason: null,
      backstop_algo_id: null,
      exchange_tp_price: 0,
      entry_fill_ms: null,
      is_reverse: false,
      reverse_chain_step: 0,
    };
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf8");
    logger.info({ symbol: bot.symbol, file }, "[reconcile] restored bot state file for open position");
  } catch (e) {
    logger.warn({ err: String(e), symbol: bot.symbol }, "[reconcile] state file write failed");
  }
}

function updateStateBackstop(bot: BotLike, algoId: number | null): void {
  try {
    const file = stateFileFor(bot);
    if (!fs.existsSync(file)) return;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object") return;
    parsed.backstop_algo_id = algoId;
    fs.writeFileSync(file, JSON.stringify(parsed, null, 2), "utf8");
  } catch (e) {
    logger.debug({ err: String(e), symbol: bot.symbol }, "[reconcile] state backstop update failed");
  }
}

async function publishBotsPosition(
  bot: BotLike,
  pos: ExchangePosition,
  levels: PositionLevels,
  state: Record<string, unknown> | null,
): Promise<void> {
  if (bot.id == null) return;
  const qty = pos.qty;
  const savedTotal = parseNumber(state?.total_qty);
  const payload = {
    direction: levels.direction,
    entry_price: pos.entryPrice > 0 ? pos.entryPrice : levels.entry,
    sl_price: levels.sl,
    tp1_price: levels.tp1,
    tp2_price: levels.tp2,
    total_qty: Math.max(qty, savedTotal > 0 ? savedTotal : qty),
    remaining_qty: qty,
    tp1_hit: levels.tp1Hit,
    realized_pnl: parseNumber(state?.realized_pnl),
  };
  const patch: Record<string, unknown> = {
    position: JSON.stringify(payload),
    updated_at: new Date().toISOString(),
  };
  if (pos.markPrice > 0) patch.current_price = pos.markPrice;
  try {
    await db.update(botsTable).set(patch).where(eq(botsTable.id, bot.id));
  } catch (e) {
    logger.debug({ err: String(e), symbol: bot.symbol }, "[reconcile] bots.position update failed");
  }
}

function effectiveBackstopPct(configured: number, leverage: number, slPct: number): number {
  const mmrPct = 0.5;
  const room = (100 / Math.max(1, leverage)) - mmrPct - slPct;
  if (!(room > 0)) return 0;
  const cap = 0.6 * room;
  if (!(configured > 0)) return cap;
  return Math.min(configured, cap);
}

type OpenOrderLite = Record<string, unknown>;

function boolish(v: unknown): boolean {
  return v === true || String(v ?? "").toLowerCase() === "true";
}

async function ensureExchangeProtection(
  symbol: string,
  pos: ExchangePosition,
  levels: PositionLevels,
  cfg: ProtectionCfg,
  bot: BotLike,
  state: Record<string, unknown> | null,
): Promise<{ placedTp: boolean; placedBackstop: boolean; errors: string[] }> {
  const out = { placedTp: false, placedBackstop: false, errors: [] as string[] };
  if (pos.qty <= 0) return out;
  let filters;
  try {
    filters = await getExchangeFilters(symbol);
  } catch (e) {
    out.errors.push(`filters: ${String(e)}`);
    return out;
  }
  if (!filters) {
    out.errors.push("filters: symbol not found");
    return out;
  }
  const { qStep, tTick } = filters;
  const qty = floorStep(pos.qty, qStep);
  if (!(qty > 0)) {
    out.errors.push(`qty below stepSize (qty=${pos.qty}, step=${qStep})`);
    return out;
  }
  const expectedSide = levels.direction === "LONG" ? "SELL" : "BUY";
  const closeKey = levels.direction === "LONG" ? "long" : "short";

  let openOrders: OpenOrderLite[] = [];
  let algoOrders: OpenOrderLite[] = [];
  try {
    const raw = await binanceRequest("GET", "/fapi/v1/openOrders", { symbol });
    openOrders = Array.isArray(raw) ? raw : [];
  } catch (e) {
    out.errors.push(`openOrders: ${String(e)}`);
  }
  try {
    const raw = await binanceRequest("GET", "/fapi/v1/openAlgoOrders", { symbol });
    algoOrders = Array.isArray(raw) ? raw : raw ? [raw as OpenOrderLite] : [];
  } catch (e) {
    out.errors.push(`openAlgoOrders: ${String(e)}`);
  }

  // --- TP limit reduceOnly, соответствующий текущей стадии позиции ---
  const targetTp = levels.tpTarget > 0 ? levels.tpTarget : levels.tp1;
  if (targetTp > 0) {
    const tpRounded = roundStep(targetTp, tTick);
    const tickRoundedDiff = Math.abs(targetTp - tpRounded);
    const tpTol = Math.max(tTick * 1.5, tickRoundedDiff + tTick + 1e-9, targetTp * 1e-7);
    let tpPresent = false;
    for (const o of openOrders) {
      const type = String(o.type ?? "").toUpperCase();
      const side = String(o.side ?? "").toUpperCase();
      if (type !== "LIMIT" || side !== expectedSide || !boolish(o.reduceOnly)) continue;
      const px = parseNumber(o.price);
      const oqty = parseNumber(o.origQty ?? o.quantity);
      if (px > 0 && Math.abs(px - targetTp) <= tpTol && oqty > 0) {
        tpPresent = true;
        break;
      }
    }
    if (!tpPresent) {
      for (const a of algoOrders) {
        const type = String(a.orderType ?? a.type ?? "").toUpperCase();
        const side = String(a.side ?? "").toUpperCase();
        if (type !== "TAKE_PROFIT_MARKET" || side !== expectedSide || !boolish(a.closePosition)) continue;
        const trig = parseNumber(a.triggerPrice);
        if (trig > 0 && Math.abs(trig - targetTp) <= tpTol) {
          tpPresent = true;
          break;
        }
      }
    }
    if (!tpPresent) {
      try {
        await binanceRequest("POST", "/fapi/v1/order", {}, {
          symbol,
          side: expectedSide,
          type: "LIMIT",
          timeInForce: "GTC",
          quantity: qty,
          price: tpRounded,
          reduceOnly: "true",
        });
        out.placedTp = true;
        logger.info(
          { symbol, side: expectedSide, price: tpRounded, qty },
          "[reconcile] placed missing exchange TP limit for idle position",
        );
      } catch (e) {
        const msg = String(e);
        out.errors.push(`tp: ${msg}`);
        if (!msg.includes("-2022")) {
          logger.warn({ symbol, err: msg }, "[reconcile] TP limit placement failed");
        }
      }
    }
  }

  // --- Биржевой STOP_MARKET backstop ---
  if (!cfg.enabled) return out;
  if (!(levels.sl > 0)) {
    out.errors.push("backstop: invalid SL");
    return out;
  }
  const expectedCid = `botsl_${symbol.slice(0, 10)}_${closeKey}`;
  const savedAlgoId = parseNumber(state?.backstop_algo_id);
  let liveAlgoId = 0;
  let liveWorkingType = "";
  for (const a of algoOrders) {
    const cid = String(a.clientAlgoId ?? "");
    const rawId = parseNumber(a.algoId ?? a.orderId);
    const savedMatches = savedAlgoId > 0 && rawId === savedAlgoId;
    if (cid === expectedCid || savedMatches) {
      liveAlgoId = rawId;
      liveWorkingType = String(a.workingType ?? "").toUpperCase();
      break;
    }
  }
  if (liveAlgoId > 0 && liveWorkingType && liveWorkingType !== cfg.workingType) {
    try {
      await binanceRequest("DELETE", "/fapi/v1/algoOrder", { algoId: liveAlgoId });
      algoOrders = algoOrders.filter((a) => parseNumber(a.algoId ?? a.orderId) !== liveAlgoId);
      liveAlgoId = 0;
    } catch (e) {
      out.errors.push(`backstop cancel old: ${String(e)}`);
      logger.warn(
        { symbol, algoId: liveAlgoId, err: String(e) },
        "[reconcile] could not cancel old backstop with wrong workingType",
      );
    }
  }
  if (liveAlgoId > 0) {
    updateStateBackstop(bot, liveAlgoId);
    return out;
  }

  const pct = effectiveBackstopPct(cfg.pct, cfg.leverage, cfg.slPct);
  if (!(pct > 0)) {
    out.errors.push("backstop: no safe distance before liquidation");
    return out;
  }
  const triggerRaw = levels.direction === "LONG"
    ? levels.sl * (1 - pct / 100)
    : levels.sl * (1 + pct / 100);
  const triggerPrice = roundStep(triggerRaw, tTick);
  if (!(triggerPrice > 0)) {
    out.errors.push("backstop: computed trigger <= 0");
    return out;
  }

  // Биржа держит только один closePosition-ордер на направление: снимаем
  // осиротевшие условные TP/стопы, иначе свой STOP_MARKET не встанет (-4130).
  for (const a of [...algoOrders]) {
    const side = String(a.side ?? "").toUpperCase();
    if (side !== expectedSide || !boolish(a.closePosition)) continue;
    const algoId = parseNumber(a.algoId ?? a.orderId);
    if (!(algoId > 0)) continue;
    try {
      await binanceRequest("DELETE", "/fapi/v1/algoOrder", { algoId });
      algoOrders = algoOrders.filter((x) => parseNumber(x.algoId ?? x.orderId) !== algoId);
    } catch (e) {
      logger.warn(
        { symbol, algoId, err: String(e) },
        "[reconcile] could not cancel conflicting closePosition order",
      );
    }
  }

  try {
    const resp = await binanceRequest("POST", "/fapi/v1/algoOrder", {}, {
      algoType: "CONDITIONAL",
      symbol,
      side: expectedSide,
      type: "STOP_MARKET",
      triggerPrice,
      closePosition: "true",
      workingType: cfg.workingType,
      clientAlgoId: expectedCid,
    });
    const algoId = parseNumber(resp?.algoId ?? resp?.orderId);
    out.placedBackstop = true;
    updateStateBackstop(bot, algoId > 0 ? algoId : null);
    logger.info(
      { symbol, side: expectedSide, triggerPrice, workingType: cfg.workingType, algoId },
      "[reconcile] placed missing exchange backstop for idle position",
    );
  } catch (e) {
    const msg = String(e);
    out.errors.push(`backstop: ${msg}`);
    logger.warn({ symbol, err: msg }, "[reconcile] backstop placement failed");
  }
  return out;
}

async function reconcileOpenPositionForTarget(
  target: BotLike,
  pos: ExchangePosition,
  state: Record<string, unknown> | null,
  opts?: { manual?: ManualLevels; preferManual?: boolean; existingTrade?: typeof tradesTable.$inferSelect },
): Promise<{
  tradeId: number;
  created: boolean;
  protection: { placedTp: boolean; placedBackstop: boolean; errors: string[] };
}> {
  const symbol = target.symbol.toUpperCase();
  const levels = derivePositionLevels(
    pos,
    target,
    opts?.existingTrade,
    state,
    opts?.manual,
    opts?.preferManual,
  );
  const { trade, created } = await ensureTradeForPosition(symbol, pos, levels, target, state, opts);
  writeStateIfMissing(target, pos, levels, trade.id, state, opts);
  if (opts?.manual?.tradeId && trade.id !== opts.manual.tradeId) {
    logger.debug(
      { symbol, expectedTradeId: opts.manual.tradeId, actualTradeId: trade.id },
      "[reconcile] manual order trade id mismatch — using live open trade",
    );
  }
  await publishBotsPosition(target, pos, levels, state);
  const protection = await ensureExchangeProtection(
    symbol,
    pos,
    levels,
    protectionCfgFor(target),
    target,
    state,
  );
  return { tradeId: trade.id, created, protection };
}

export async function reconcileIdleSymbols(): Promise<IdleReconcileResult> {
  const result: IdleReconcileResult = {
    exchangePositions: [],
    closedTradeIds: [],
    restoredTradeIds: [],
    clearedBots: [],
    removedStateFiles: [],
    protection: [],
    errors: [],
  };
  const { apiKey, apiSecret } = getBinanceEnv();
  if (!apiKey || !apiSecret) {
    result.skipped = "binance keys not configured";
    return result;
  }
  let aliveMap: Map<string, number> | null = null;
  try {
    aliveMap = await tryFindAllBotPids();
  } catch {
    aliveMap = null;
  }
  if (!aliveMap) {
    result.skipped = "bot process list unavailable";
    return result;
  }
  let exchange: Map<string, ExchangePosition>;
  try {
    await syncBinanceTime();
    exchange = await fetchExchangePositions();
  } catch (e) {
    result.errors.push(`exchange positionRisk failed: ${String(e)}`);
    logger.warn({ err: String(e) }, "[reconcile] idle positionRisk failed — skipping idle reconcile");
    return result;
  }
  result.exchangePositions = Array.from(exchange.keys()).sort();

  try {
    const bots = await db.select().from(botsTable);
    const aliveSymbols = new Set<string>();
    for (const bot of bots) {
      if (aliveMap.has(botKeyOf(bot.symbol, bot.bot_key))) {
        aliveSymbols.add(String(bot.symbol).toUpperCase());
      }
    }
    for (const key of aliveMap.keys()) {
      const direct = String(key).toUpperCase();
      if (direct.endsWith("USDT")) aliveSymbols.add(direct);
    }

    // 1. Фантомные открытые сделки простаивающих символов закрываем по бирже.
    const openTrades = await db
      .select()
      .from(tradesTable)
      .where(and(eq(tradesTable.is_open, true), isNull(tradesTable.reject_reason)));
    const openTradesBySymbol = new Map<string, typeof openTrades>();
    for (const tr of openTrades) {
      const sym = String(tr.symbol || "").toUpperCase();
      if (!sym) continue;
      const arr = openTradesBySymbol.get(sym) ?? [];
      arr.push(tr);
      openTradesBySymbol.set(sym, arr);
    }
    for (const tr of openTrades) {
      const sym = String(tr.symbol || "").toUpperCase();
      if (!sym || aliveSymbols.has(sym) || exchange.has(sym)) continue;
      if (String(tr.mode || "").toLowerCase() === "paper") continue;
      try {
        const closeRes = await closeStaleTradeInDb(tr);
        if (closeRes.closed) {
          result.closedTradeIds.push(tr.id);
          logger.info(
            { tradeId: tr.id, symbol: sym, exitPrice: closeRes.exitPrice, pnl: closeRes.pnl, fallback: closeRes.fallback },
            "[reconcile] idle reconcile closed phantom trade",
          );
        } else {
          result.errors.push(`trade #${tr.id} ${sym}: exit price unresolved`);
        }
      } catch (e) {
        result.errors.push(`trade #${tr.id} ${sym}: ${String(e)}`);
        logger.warn({ err: String(e), tradeId: tr.id, symbol: sym }, "[reconcile] idle trade close failed");
      }
    }

    // 2. Простаивающие боты без позиции на бирже: чистим position/state.
    const now = new Date().toISOString();
    const botsBySymbol = new Map<string, BotLike[]>();
    for (const bot of bots) {
      const sym = String(bot.symbol || "").toUpperCase();
      if (!sym) continue;
      const arr = botsBySymbol.get(sym) ?? [];
      arr.push(bot as BotLike);
      botsBySymbol.set(sym, arr);
      if (aliveSymbols.has(sym) || exchange.has(sym)) continue;
      const hasPosition = bot.position != null
        && String(bot.position).trim() !== ""
        && bot.position !== "null";
      if (hasPosition) {
        await db
          .update(botsTable)
          .set({ position: null, updated_at: now })
          .where(eq(botsTable.id, bot.id));
        result.clearedBots.push(bot.symbol);
      }
      try {
        const stateFile = stateFileFor(bot as BotLike);
        if (fs.existsSync(stateFile)) {
          fs.unlinkSync(stateFile);
          result.removedStateFiles.push(stateFile);
          logger.info({ symbol: sym, stateFile }, "[reconcile] idle reconcile removed stale state file");
        }
      } catch (e) {
        logger.debug({ err: String(e), symbol: sym }, "[reconcile] state removal failed");
      }
    }

    // 3. Открытые позиции простаивающих символов: трейд + state + биржевая защита.
    for (const [symbol, pos] of exchange) {
      if (aliveSymbols.has(symbol)) continue;
      const targets = botsBySymbol.get(symbol) ?? [];
      const target: BotLike = targets[0] ?? {
        id: null,
        symbol,
        bot_key: symbol.toLowerCase(),
        client_id: 1,
      };
      try {
        const state = readBotState(target);
        const tradesForSymbol = openTradesBySymbol.get(symbol) ?? [];
        const existingTrade = tradesForSymbol.length > 0
          ? tradesForSymbol[tradesForSymbol.length - 1]
          : undefined;
        const out = await reconcileOpenPositionForTarget(target, pos, state, { existingTrade });
        if (out.created) {
          result.restoredTradeIds.push(out.tradeId);
          logger.info(
            { symbol, tradeId: out.tradeId, direction: pos.amt > 0 ? "LONG" : "SHORT", qty: pos.qty },
            "[reconcile] restored open trade for idle exchange position",
          );
        }
        result.protection.push({
          symbol,
          placedTp: out.protection.placedTp,
          placedBackstop: out.protection.placedBackstop,
          errors: out.protection.errors,
        });
        if (out.protection.errors.length > 0) {
          result.errors.push(`${symbol}: ${out.protection.errors.join("; ")}`);
        }
      } catch (e) {
        result.errors.push(`${symbol}: ${String(e)}`);
        logger.warn({ err: String(e), symbol }, "[reconcile] idle position reconcile failed");
      }
    }
  } catch (e) {
    result.errors.push(`idle reconcile failed: ${String(e)}`);
    logger.warn({ err: String(e) }, "[reconcile] idle reconcile failed");
  }
  return result;
}

// ── Ручные заявки: зависшие claimed/pending при выключенном боте ───────────

const IDLE_MANUAL_GRACE_DEFAULT_SEC = 300;

function idleManualGraceMs(): number {
  const raw = Number(process.env.IDLE_MANUAL_GRACE_SEC ?? IDLE_MANUAL_GRACE_DEFAULT_SEC);
  const sec = Number.isFinite(raw) && raw >= 0 ? raw : IDLE_MANUAL_GRACE_DEFAULT_SEC;
  return sec * 1000;
}

function isOlderThan(iso: string | null | undefined, nowMs: number, ageMs: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return false;
  return nowMs - t >= ageMs;
}

/**
 * Расширенная сверка ручных заявок:
 *  - claimed limit с order_id: FILLED -> done (с восстановлением сделки при
 *    наличии позиции на бирже); CANCELED/EXPIRED/REJECTED -> cancelled/failed;
 *    NEW/PARTIALLY_FILLED у простаивающего бота (или по cancel_requested/TTL) —
 *    остаток снимается на бирже, заявка закрывается с учётом частичного филла;
 *  - claimed без order_id при простое бота дольше grace: done (если есть
 *    сделка/позиция) или failed;
 *  - pending при длительном простое бота отменяется.
 */
export async function reconcileManualOrders(): Promise<ManualOrderReconcileResult> {
  const result: ManualOrderReconcileResult = { updated: [], errors: [] };
  const { apiKey, apiSecret } = getBinanceEnv();
  if (!apiKey || !apiSecret) {
    result.skipped = "binance keys not configured";
    return result;
  }
  try {
    await ensureManualOrdersTable();
    await syncBinanceTime();

    let aliveMap: Map<string, number> | null = null;
    try {
      aliveMap = await tryFindAllBotPids();
    } catch {
      aliveMap = null;
    }
    const bots = await db.select().from(botsTable);
    const aliveSymbols = new Set<string>();
    if (aliveMap) {
      for (const bot of bots) {
        if (aliveMap.has(botKeyOf(bot.symbol, bot.bot_key))) {
          aliveSymbols.add(String(bot.symbol).toUpperCase());
        }
      }
      for (const key of aliveMap.keys()) {
        const direct = String(key).toUpperCase();
        if (direct.endsWith("USDT")) aliveSymbols.add(direct);
      }
    }
    let exchange: Map<string, ExchangePosition> | null = null;
    const getExchange = async (): Promise<Map<string, ExchangePosition>> => {
      if (!exchange) exchange = await fetchExchangePositions();
      return exchange;
    };

    const rows = await db.select().from(manualOrdersTable);
    const nowMs = Date.now();
    const graceMs = idleManualGraceMs();
    const nowIso = new Date().toISOString();

    const findTarget = (symbol: string): BotLike => {
      const row = bots.find((b) => String(b.symbol || "").toUpperCase() === symbol);
      return (row as BotLike | undefined) ?? {
        id: null,
        symbol,
        bot_key: symbol.toLowerCase(),
        client_id: 1,
      };
    };

    const markOrder = async (
      row: typeof manualOrdersTable.$inferSelect,
      status: string,
      note: string,
      resultPayload?: Record<string, unknown> | null,
    ): Promise<boolean> => {
      const [updated] = await db
        .update(manualOrdersTable)
        .set({
          status,
          cancel_requested: 0,
          ...(resultPayload ? { result: JSON.stringify(resultPayload) } : {}),
          note,
          processed_at: nowIso,
        })
        .where(and(
          eq(manualOrdersTable.id, row.id),
          eq(manualOrdersTable.status, "claimed"),
        ))
        .returning();
      if (!updated) return false;
      result.updated.push({ id: row.id, status, note });
      logger.info(
        { orderId: row.id, symbol: row.symbol, status, note },
        "[reconcile] manual order reconciled",
      );
      return true;
    };

    const restoreManualPosition = async (
      row: typeof manualOrdersTable.$inferSelect,
      symbol: string,
      payload: Record<string, unknown>,
      entryPrice: number,
      qty: number,
      orderStatus: string,
      isPartial: boolean,
    ): Promise<{ tradeId: number | null; restored: boolean }> => {
      const ex = await getExchange();
      const pos = ex.get(symbol);
      if (!pos) return { tradeId: null, restored: false };
      const target = findTarget(symbol);
      const state = readBotState(target);
      const resultEntry = parseNumber(payload.entry_price);
      const resultSl = parseNumber(payload.sl_price);
      const resultTp = parseNumber(payload.tp1_price);
      const manual: ManualLevels = {
        slPrice: resultSl > 0 ? resultSl : undefined,
        tp1Price: resultTp > 0 ? resultTp : undefined,
        tp2Price: parseNumber(payload.tp2_price) > 0 ? parseNumber(payload.tp2_price) : resultTp > 0 ? resultTp : undefined,
        slPct: Number(row.sl_pct) > 0 ? Number(row.sl_pct) : undefined,
        tpPct: Number(row.tp_pct) > 0 ? Number(row.tp_pct) : undefined,
        preset: "manual",
        fullTpClose: true,
        entryTime: row.claimed_at ?? row.created_at,
      };
      const out = await reconcileOpenPositionForTarget(target, pos, state, {
        manual,
        preferManual: true,
      });
      void entryPrice;
      void qty;
      logger.info(
        { orderId: row.id, symbol, tradeId: out.tradeId, orderStatus, isPartial },
        "[reconcile] restored trade for filled manual order",
      );
      return { tradeId: out.tradeId, restored: true };
    };

    for (const row of rows) {
      const symbol = String(row.symbol || "").toUpperCase();
      const orderType = String(row.order_type || "market").toLowerCase();

      if (row.status === "pending") {
        // Ждём дольше grace только если бот жив: при рестарте/обновлении
        // заявка не должна теряться, но и висеть вечно при выключенном боте — тоже.
        if (aliveSymbols.has(symbol)) continue;
        if (!isOlderThan(row.created_at, nowMs, graceMs)) continue;
        await db
          .update(manualOrdersTable)
          .set({
            status: "cancelled",
            note: row.note ?? "cancelled: bot not running",
            processed_at: nowIso,
          })
          .where(and(eq(manualOrdersTable.id, row.id), eq(manualOrdersTable.status, "pending")));
        result.updated.push({ id: row.id, status: "cancelled", note: "bot not running" });
        continue;
      }
      if (row.status !== "claimed") continue;

      const payload = parseManualOrderResult(row.result) ?? {};
      const orderId = Number(payload.order_id ?? payload.orderId ?? 0);
      const alive = aliveSymbols.has(symbol);
      const override = row.ttl_sec != null && row.ttl_sec > 0 ? Number(row.ttl_sec) : null;
      const limitTtlCancelAt = manualLimitCancelAt(row.claimed_at ?? row.created_at, override);
      const orderTtlCancelAt = manualOrderCancelAt(row.created_at, override);
      const limitTtlExpired = Boolean(
        limitTtlCancelAt && Number.isFinite(Date.parse(limitTtlCancelAt)) && Date.parse(limitTtlCancelAt) <= nowMs,
      );
      const orderTtlExpired = Boolean(
        orderTtlCancelAt && Number.isFinite(Date.parse(orderTtlCancelAt)) && Date.parse(orderTtlCancelAt) <= nowMs,
      );
      const claimedOldEnough = isOlderThan(row.claimed_at ?? row.created_at, nowMs, graceMs);
      const shouldCancelIdle = !alive && claimedOldEnough;
      const shouldCancelRequested = Boolean(row.cancel_requested) && claimedOldEnough;

      if (orderType === "limit" && Number.isFinite(orderId) && orderId > 0) {
        try {
          let order = await binanceRequest("GET", "/fapi/v1/order", { symbol, orderId });
          let orderStatus = String(order?.status ?? "").toUpperCase();
          let executedQty = parseNumber(order?.executedQty);
          const avgPrice = parseNumber(order?.avgPrice);

          const needCancelRemainder = ["NEW", "PARTIALLY_FILLED"].includes(orderStatus) && (
            shouldCancelIdle || shouldCancelRequested || limitTtlExpired || orderTtlExpired
          );
          if (needCancelRemainder) {
            try {
              await binanceRequest("DELETE", "/fapi/v1/order", { symbol, orderId });
              logger.info(
                { orderId: row.id, exchangeOrderId: orderId, symbol, alive },
                "[reconcile] cancelled hanging exchange limit order",
              );
            } catch (e) {
              const msg = String(e);
              // -2011: ордер уже не существует (исполнился/снят) — перечитаем статус.
              if (!msg.includes("-2011")) result.errors.push(`manual order #${row.id} ${symbol} cancel: ${msg}`);
            }
            try {
              order = await binanceRequest("GET", "/fapi/v1/order", { symbol, orderId });
              orderStatus = String(order?.status ?? orderStatus).toUpperCase();
              executedQty = parseNumber(order?.executedQty, executedQty);
            } catch {
              // оставляем статус/объём, полученные до отмены
            }
          }

          if (orderStatus === "FILLED") {
            const openTrades = await db
              .select()
              .from(tradesTable)
              .where(and(eq(tradesTable.symbol, symbol), eq(tradesTable.is_open, true)));
            let tradeId: number | null = openTrades.length > 0
              ? openTrades[openTrades.length - 1].id
              : null;
            if (tradeId == null) {
              const restored = await restoreManualPosition(
                row, symbol, payload, avgPrice, executedQty, orderStatus, false,
              );
              tradeId = restored.tradeId;
            } else {
              const ex = await getExchange().catch(() => null);
              const pos = ex?.get(symbol);
              if (pos && !alive) {
                const target = findTarget(symbol);
                const state = readBotState(target);
                await reconcileOpenPositionForTarget(target, pos, state, {
                  manual: {
                    slPct: Number(row.sl_pct) > 0 ? Number(row.sl_pct) : undefined,
                    tpPct: Number(row.tp_pct) > 0 ? Number(row.tp_pct) : undefined,
                    preset: "manual",
                    fullTpClose: true,
                  },
                  preferManual: true,
                  existingTrade: openTrades[openTrades.length - 1],
                }).catch(() => {});
              }
            }
            const merged = {
              ...payload,
              trade_id: tradeId,
              entry_price: avgPrice || parseNumber(payload.entry_price),
              qty: executedQty || parseNumber(payload.qty),
              order_status: orderStatus,
              reconciled: true,
            };
            await markOrder(
              row,
              "done",
              tradeId != null
                ? "reconciled: limit order filled on exchange"
                : "reconciled: limit order filled; position already closed",
              merged,
            );
          } else if (["CANCELED", "EXPIRED", "REJECTED"].includes(orderStatus)) {
            if (executedQty > 0) {
              // Частичный филл + снятие остатка: позиция остаётся, сделку
              // восстанавливаем, но заявку закрываем как cancelled.
              const ex = await getExchange().catch(() => null);
              const pos = ex?.get(symbol);
              let tradeId: number | null = null;
              if (pos) {
                const restored = await restoreManualPosition(
                  row, symbol, payload, avgPrice, executedQty, orderStatus, true,
                );
                tradeId = restored.tradeId;
              }
              const merged = {
                ...payload,
                trade_id: tradeId,
                entry_price: avgPrice || parseNumber(payload.entry_price),
                qty: executedQty,
                order_status: orderStatus,
                partial_fill: true,
                reconciled: true,
              };
              await markOrder(
                row,
                "cancelled",
                consumedPartialNote(orderStatus, executedQty),
                merged,
              );
            } else {
              const finalStatus = orderStatus === "REJECTED" ? "failed" : "cancelled";
              await markOrder(
                row,
                finalStatus,
                `reconciled: exchange order ${orderStatus.toLowerCase()}`,
              );
            }
          }
          // NEW/PARTIALLY_FILLED и отменять не нужно — оставляем боту/до TTL.
        } catch (e) {
          const msg = `manual order #${row.id} ${symbol}: ${String(e)}`;
          result.errors.push(msg);
          logger.debug({ err: String(e), orderId: row.id, symbol }, "[reconcile] claimed manual order check failed");
        }
        continue;
      }

      // Заявки без order_id на бирже: market либо limit, который бот не успел
      // выставить. Разбираем по сделке/позиции на бирже.
      try {
        const openTrades = await db
          .select()
          .from(tradesTable)
          .where(and(eq(tradesTable.symbol, symbol), eq(tradesTable.is_open, true)));
        const ex = await getExchange().catch(() => null);
        const pos = ex?.get(symbol);
        if (openTrades.length > 0) {
          const trade = openTrades[openTrades.length - 1];
          const merged = {
            ...payload,
            trade_id: trade.id,
            entry_price: trade.entry_price,
            qty: trade.qty,
            reconciled: true,
          };
          await markOrder(row, "done", "reconciled: open trade exists", merged);
          continue;
        }
        if (pos) {
          const restored = await restoreManualPosition(
            row, symbol, payload, pos.entryPrice, pos.qty, "POSITION", false,
          );
          const merged = {
            ...payload,
            trade_id: restored.tradeId,
            entry_price: pos.entryPrice,
            qty: pos.qty,
            reconciled: true,
          };
          await markOrder(row, "done", "reconciled: restored from exchange position", merged);
          continue;
        }
        // Ни сделки, ни позиции: при живом боте оставляем grace, иначе закрываем.
        if (alive && !claimedOldEnough) continue;
        if (!alive && !claimedOldEnough) continue;
        if (!shouldCancelRequested && !shouldCancelIdle && !limitTtlExpired && !orderTtlExpired) continue;
        const finalStatus = row.cancel_requested ? "cancelled" : "failed";
        await markOrder(
          row,
          finalStatus,
          finalStatus === "cancelled"
            ? "reconciled: cancelled while bot not running"
            : "reconciled: bot finished without open position",
        );
      } catch (e) {
        const msg = `manual order #${row.id} ${symbol}: ${String(e)}`;
        result.errors.push(msg);
        logger.debug({ err: String(e), orderId: row.id, symbol }, "[reconcile] manual order fallback failed");
      }
    }
  } catch (e) {
    result.errors.push(`manual orders reconcile failed: ${String(e)}`);
    logger.warn({ err: String(e) }, "[reconcile] manual orders reconcile failed");
  }
  return result;
}

function consumedPartialNote(orderStatus: string, executedQty: number): string {
  return `reconciled: partial fill qty=${executedQty}, exchange order ${orderStatus.toLowerCase()}`;
}

/** Совместимость со старым именем (index.ts/импорты). */
export const reconcileClaimedLimitOrders = reconcileManualOrders;
