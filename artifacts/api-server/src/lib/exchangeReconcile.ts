import fs from "fs";
import { and, eq, isNull } from "drizzle-orm";
import {
  db,
  botsTable,
  tradesTable,
  tradeLegsTable,
  manualOrdersTable,
} from "@workspace/db";
import { binanceRequest, getBinanceEnv, syncBinanceTime } from "../grid-orders-lib";
import { statePathForBot } from "../botPaths";
import { logger } from "./logger";
import { ensureManualOrdersTable } from "./manualOrders";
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
      try {
        const summary = await buildExitSummary(symbol, trade);
        if (!summary) {
          result.errors.push(`trade #${trade.id} ${symbol}: no exchange fills for close`);
          logger.warn(
            { tradeId: trade.id, symbol },
            "[reconcile] no userTrades found to close stale trade — left open",
          );
          continue;
        }
        await db
          .update(tradesTable)
          .set({
            is_open: false,
            status: "closed",
            exit_reason: "exchange_closed",
            exit_price: summary.exitPrice,
            pnl: summary.pnl,
            commission: summary.commission,
            cycle_pnl: summary.pnl,
            leg_pnl: summary.pnl,
            chain_depth: trade.chain_depth ?? 1,
            exit_time: summary.exitTime,
          })
          .where(eq(tradesTable.id, trade.id));
        // Закрываем и открытые ноги сделки, если они есть.
        try {
          await db
            .update(tradeLegsTable)
            .set({
              is_open: false,
              exit_reason: "exchange_closed",
              exit_price: summary.exitPrice,
              pnl: summary.pnl,
              commission: summary.commission,
              exit_time: summary.exitTime,
            })
            .where(and(eq(tradeLegsTable.trade_id, trade.id), eq(tradeLegsTable.is_open, true)));
        } catch (e) {
          logger.debug({ err: String(e), tradeId: trade.id }, "[reconcile] trade_legs close failed");
        }
        result.closedTradeIds.push(trade.id);
        logger.info(
          {
            tradeId: trade.id,
            symbol,
            exitPrice: summary.exitPrice,
            pnl: summary.pnl,
            commission: summary.commission,
          },
          "[reconcile] closed stale trade not present on exchange",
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

/**
 * Закрывает зависшие claimed-лимитные ручные заявки: если бот погиб после
 * размещения лимита, а ордер исполнился/отменился, заявка навсегда остаётся
 * в статусе claimed. Сверяем статус ордера на бирже:
 *  - FILLED + есть открытая сделка по символу -> done с trade_id;
 *  - CANCELED/EXPIRED/REJECTED без исполнения -> cancelled/failed.
 * Заявки без order_id (бот ещё не успел выставить лимит) не трогаем.
 */
export async function reconcileClaimedLimitOrders(): Promise<ManualOrderReconcileResult> {
  const result: ManualOrderReconcileResult = { updated: [], errors: [] };
  const { apiKey, apiSecret } = getBinanceEnv();
  if (!apiKey || !apiSecret) {
    result.skipped = "binance keys not configured";
    return result;
  }
  try {
    await ensureManualOrdersTable();
    await syncBinanceTime();
    const rows = await db
      .select()
      .from(manualOrdersTable)
      .where(eq(manualOrdersTable.status, "claimed"));
    for (const row of rows) {
      if (String(row.order_type || "market").toLowerCase() !== "limit") continue;
      const payload = parseManualOrderResult(row.result);
      if (!payload) continue;
      const orderId = Number(payload.order_id ?? payload.orderId ?? 0);
      if (!Number.isFinite(orderId) || orderId <= 0) continue;
      const symbol = String(row.symbol || "").toUpperCase();
      try {
        const order = await binanceRequest("GET", "/fapi/v1/order", { symbol, orderId });
        const orderStatus = String(order?.status ?? "").toUpperCase();
        const executedQty = parseNumber(order?.executedQty);
        const now = new Date().toISOString();

        if (orderStatus === "FILLED" || (executedQty > 0 && ["CANCELED", "EXPIRED"].includes(orderStatus))) {
          // Ждём, пока бот/сверка заведёт открытую сделку в БД.
          const openTrades = await db
            .select()
            .from(tradesTable)
            .where(and(eq(tradesTable.symbol, symbol), eq(tradesTable.is_open, true)));
          if (openTrades.length === 0) continue;
          const trade = openTrades[openTrades.length - 1];
          const merged = {
            ...payload,
            trade_id: trade.id,
            entry_price: parseNumber(order?.avgPrice) || trade.entry_price,
            qty: executedQty || trade.qty,
            order_status: orderStatus,
            reconciled: true,
          };
          await db
            .update(manualOrdersTable)
            .set({
              status: "done",
              cancel_requested: 0,
              result: JSON.stringify(merged),
              note: "reconciled: limit order filled on exchange",
              processed_at: now,
            })
            .where(and(
              eq(manualOrdersTable.id, row.id),
              eq(manualOrdersTable.status, "claimed"),
            ));
          result.updated.push({ id: row.id, status: "done", note: "limit filled" });
          logger.info(
            { orderId: row.id, symbol, tradeId: trade.id },
            "[reconcile] claimed limit manual order marked done",
          );
        } else if (["CANCELED", "EXPIRED", "REJECTED"].includes(orderStatus) && executedQty <= 0) {
          const finalStatus = orderStatus === "REJECTED" ? "failed" : "cancelled";
          await db
            .update(manualOrdersTable)
            .set({
              status: finalStatus,
              cancel_requested: 0,
              note: `reconciled: exchange order ${orderStatus.toLowerCase()}`,
              processed_at: now,
            })
            .where(and(
              eq(manualOrdersTable.id, row.id),
              eq(manualOrdersTable.status, "claimed"),
            ));
          result.updated.push({ id: row.id, status: finalStatus, note: `order ${orderStatus}` });
          logger.info(
            { orderId: row.id, symbol, orderStatus },
            "[reconcile] claimed limit manual order finalized after exchange cancel/expire",
          );
        }
      } catch (e) {
        const msg = `manual order #${row.id} ${symbol}: ${String(e)}`;
        result.errors.push(msg);
        logger.debug({ err: String(e), orderId: row.id, symbol }, "[reconcile] claimed manual order check failed");
      }
    }
  } catch (e) {
    result.errors.push(`manual orders reconcile failed: ${String(e)}`);
    logger.warn({ err: String(e) }, "[reconcile] claimed manual orders reconcile failed");
  }
  return result;
}
