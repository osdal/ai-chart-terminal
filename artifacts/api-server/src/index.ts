// Загружаем переменные из корневого .env если они не заданы
function loadRootEnv() {
  const rootEnvPath = path.resolve(__dirname, "../../../.env");
  try {
    if (fs.existsSync(rootEnvPath)) {
      const content = fs.readFileSync(rootEnvPath, "utf8");
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const [key, ...rest] = trimmed.split("=");
        if (!key || rest.length === 0) continue;
        const value = rest.join("=").trim();
        if (!process.env[key]) {
          process.env[key] = value;
        }
      }
      logger.info("Loaded env from root .env");
    }
  } catch (e) {
    logger.warn({ err: e }, "Could not load root .env");
  }
}

import "./env";
import app from "./app";
import { logger } from "./lib/logger";
import { db, botsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  reloadConfigsFromYaml,
  reconcileBotRunningStates,
  startBotProcess,
  tryFindAllBotPids,
} from "./routes/bots";
import { configPath, assertEnvMatchesExchange, BOT_DIR, botKeyOf, lockPrefix } from "./botPaths";
import {
  reconcileExchangeOnStartup,
  reconcileIdleSymbols,
  reconcileManualOrders,
} from "./lib/exchangeReconcile";
import { addDesiredBot, readDesiredBots, removeDesiredBot } from "./lib/desiredBots";
import { checkDailyLossLimit, checkDayRollover } from "./routes/live";
import { syncBinanceTime } from "./grid-orders-lib";
import { cleanupStaleGateFiles } from "./lib/banFiles";
import { GATE_DIR, GATE_PREFIX } from "./lib/binanceBan";
import { startBanMonitor } from "./lib/banMonitor";
import { startManualOrderSweep } from "./lib/manualOrders";
import { startLicenseMonitor } from "./lib/license";
import { startUpdateMonitor } from "./lib/updates";
import { startAutoModeScheduler } from "./lib/autoMode";

const execAsync = promisify(exec);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

loadRootEnv();
assertEnvMatchesExchange();

// Очистка мусора от завершённых процессов: gate-файлы Binance старше 24ч.
// Живые процессы обновляют свой файл каждую секунду, поэтому старый файл —
// мусор. Без очистки файл с ban_until_ms > 0 мог бы заблокировать весь флот
// после рестарта (агрегация по максимуму ban_until_ms по всем <prefix>.*).
try {
  const removed = cleanupStaleGateFiles(GATE_DIR, GATE_PREFIX, 24);
  if (removed) logger.info("[GATE] cleaned %d stale gate files", removed);
} catch {
  /* не критично: чтение gate продолжает работать без очистки */
}

// Очистка lock-файлов ботов при СТАРТЕ КОНТЕЙНЕРА.
//
// Боты запускаются внутри контейнера и пишут туда свой PID (namespace
// контейнера). После docker restart namespace обнуляется: старые lock-файлы
// содержат PID'а прошлого контейнера, который в новом может принадлежать
// ДРУГОМУ живому процессу — бот при старте думает, что он уже запущен, и
// падает с «Another bot instance already running».
//
// Очищаем только lock-файлы, у которых PID не принадлежит живущему боту.
// Проверяем через /proc/<pid>/cmdline: живой бот содержит "main.py" и имя
// конфига. Так мы не тронем локи работающих ботов при обычном рестарте API
// внутри контейнера, но уберём мусор от прошлого контейнера, где PID'ы
// переиспользовались другими процессами.
try {
  const prefix = lockPrefix();
  let removed = 0;
  for (const name of fs.readdirSync(BOT_DIR)) {
    if (!name.startsWith(prefix)) continue;
    let alive = false;
    try {
      const pid = Number(fs.readFileSync(path.join(BOT_DIR, name), "utf8").trim());
      if (Number.isFinite(pid) && pid > 0) {
        const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
        alive = cmdline.includes("main.py") && cmdline.includes("configs/");
      }
    } catch {
      alive = false; // процесс не найден — лок мёртвый
    }
    if (alive) continue;
    try {
      fs.unlinkSync(path.join(BOT_DIR, name));
      removed++;
    } catch {
      /* файл уже удалён — ок */
    }
  }
  if (removed) logger.info("[LOCK] cleaned %d stale bot lock files", removed);
} catch {
  /* не критично: боты сами удалят битые локи при захвате */
}

// Идемпотентная миграция схемы для уже существующих БД: новая колонка сайзинга
// (% свободного депозита). Должна выполниться ДО первого SELECT по botsTable,
// иначе drizzle обратится к несуществующей колонке.
try {
  await db.run(sql`ALTER TABLE bots ADD COLUMN position_size_pct REAL NOT NULL DEFAULT 1`);
  logger.info("Added column bots.position_size_pct");
} catch {
  /* колонка уже есть */
}
// Причина завершения reverse-цикла (chain_tp/chain_failed/…) — для разбора сделок.
try {
  await db.run(sql`ALTER TABLE trades ADD COLUMN cycle_close_reason TEXT`);
  logger.info("Added column trades.cycle_close_reason");
} catch {
  /* колонка уже есть */
}
// Кто остановил бота: manual | auto_rating | auto_trend. Нужна авто-режиму,
// чтобы ручная остановка имела приоритет и не отменялась автоматическим запуском.
try {
  await db.run(sql`ALTER TABLE bots ADD COLUMN stop_source TEXT`);
  logger.info("Added column bots.stop_source");
} catch {
  /* колонка уже есть */
}


/**
 * Помечает is_running=0 у ботов, чей процесс не найден, и возвращает список
 * символов, которые были запущены и не остановлены намеренно, — их затем
 * восстанавливает startup-восстановление после рестарта API/контейнера.
 * Учитывает is_running и persisted-список data/desired_bots_<env>.json.
 */
async function resetStaleRunningBots(): Promise<string[]> {
  const staleSymbols: string[] = [];
  try {
    // ОДИН перебор процессов на весь проход. Раньше PowerShell запускался
    // ВНУТРИ цикла — по одному разу на каждого бота, т.е. O(n) вызовов
    // Get-CimInstance (≈4с на бота → минуты простоя на старте API).
    const aliveMap = await tryFindAllBotPids();
    if (aliveMap === null) {
      logger.warn("Could not enumerate bot processes — skipping stale reset");
      return staleSymbols;
    }
    const desired = readDesiredBots();
    const bots = await db.select().from(botsTable);
    for (const bot of bots) {
      const symbol = String(bot.symbol || "").toUpperCase();
      const wanted = bot.is_running || desired.has(symbol);
      if (!wanted) continue;
      // tryFindAllBotPids возвращает ключи bot_key (lowercase), а не symbol.
      const isAlive = aliveMap.has(botKeyOf(bot.symbol, bot.bot_key));
      if (isAlive) {
        if (!bot.is_running) {
          await db.update(botsTable)
            .set({ is_running: true, updated_at: new Date().toISOString() })
            .where(eq(botsTable.id, bot.id));
        }
        // Процесс жив (например, рестарт только API) — сохраняем желание.
        addDesiredBot(symbol);
        continue;
      }
      if (bot.stop_requested) {
        // Пока бот доводил мягкую остановку, процесс умер (чаще всего —
        // вместе с api-server). Считаем остановку выполненной: НЕ поднимаем
        // бота обратно и снимаем флаг, иначе остановка молча отменяется и бот
        // снова начинает торговать.
        await db.update(botsTable)
          .set({
            is_running: false,
            stop_requested: false,
            stop_reason: bot.stop_reason || "graceful_stop_process_exited",
            updated_at: new Date().toISOString(),
          })
          .where(eq(botsTable.id, bot.id));
        removeDesiredBot(symbol);
        logger.info({ symbol }, "Graceful stop completed after process exit — not auto-restarting");
        continue;
      }
      await db.update(botsTable)
        .set({ is_running: false, updated_at: new Date().toISOString() })
        .where(eq(botsTable.id, bot.id));
      addDesiredBot(symbol);
      logger.info({ symbol }, "Reset stale bot status to stopped — queued for startup restore");
      staleSymbols.push(symbol);
    }
  } catch (e) {
    logger.warn({ err: e }, "Could not reset stale bot statuses");
  }
  return staleSymbols;
}

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// При старте: сброс "мёртвых" is_running + persisted desired-список ->
// подтягиваем конфиги из YAML -> слушаем порт -> в фоне сверяем БД/state с
// биржей и восстанавливаем ранее запущенных ботов. Намеренно остановленные
// боты не поднимаются.
let stopBanMonitor: (() => void) | null = null;
let stopLicenseMonitor: (() => void) | null = null;
let stopUpdateMonitor: (() => void) | null = null;
let stopAutoModeScheduler: (() => void) | null = null;

async function startup(): Promise<void> {
  const staleSymbols = await resetStaleRunningBots();
  try {
    await reloadConfigsFromYaml();
  } catch (e) {
    logger.warn({ err: e }, "reloadConfigsFromYaml failed at startup — continuing with existing DB configs");
  }
  app.listen(port, (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }
    logger.info({ port }, "Server listening");
    // Авто-отмена простых ручных заявок по времени (env MANUAL_ORDER_TTL_SEC).
    startManualOrderSweep();
    // PRO: периодическая онлайн-проверка лицензии (Free — no-op).
    stopLicenseMonitor = startLicenseMonitor();
    // Локальная установка: периодическая проверка обновлений (на сайте — no-op).
    stopUpdateMonitor = startUpdateMonitor();
    // Авторежим торговли (Auto LIVE / Auto TESTNET; TESTNET — демо PRO, LIVE — только PRO): планировщик живёт в API-процессе без браузера.
    stopAutoModeScheduler = startAutoModeScheduler();
    // Мониторинг бана Binance: одно Telegram-уведомление на каждый новый ban_until_ms.
    // Без TELEGRAM_BOT_TOKEN событие пишется в data/binance_ban_events_<env>.log.
    stopBanMonitor = startBanMonitor();
    // Дневной лимит убытка (только live) — проверяем раз в минуту.
    // Тот же тик снимает дневной стоп на смене дня по Киеву и поднимает ботов.
    void checkDayRollover();
    setInterval(() => { void checkDailyLossLimit(); }, 60_000);
    // Лимит просадки позиции убран из API: единственный ограничитель —
    // глобальный max_position_loss_pct, который применяет сам бот
    // (bot/cum_loss_cap.py). Интервал не нужен, чтобы не плодить второй порог.
    // Синк часов с Binance (иначе подписанные запросы падают с -1021).
    void syncBinanceTime();
    setInterval(() => { void syncBinanceTime(); }, 300_000);
    // Сверяем is_running с реальными процессами ботов, чтобы дашборд всегда
    // показывал актуальный статус и давал нажать Start после падения/самостопа,
    // даже если событие exit процесса было потеряно.
    setInterval(() => { void reconcileBotRunningStates(); }, 30_000);
    // Сверка с биржей и восстановление ранее запущенных ботов — после того как
    // порт открыт, чтобы стартующие боты сразу видели API.
    void (async () => {
      try {
        const rec = await reconcileExchangeOnStartup();
        logger.info(
          {
            closedTrades: rec.closedTradeIds,
            clearedBots: rec.clearedBots,
            removedStates: rec.removedStateFiles.length,
            errors: rec.errors.length,
            skipped: rec.skipped,
          },
          "[reconcile] startup exchange reconcile finished",
        );
      } catch (e) {
        logger.warn({ err: e }, "[reconcile] startup exchange reconcile failed");
      }
      if (staleSymbols.length === 0) return;
      logger.info({ symbols: staleSymbols }, "[startup] restoring previously running bots");
      for (const symbol of staleSymbols) {
        try {
          const r = await startBotProcess(symbol);
          if (r.ok) {
            logger.info({ symbol, pid: r.pid }, "[startup] bot restored");
          } else {
            logger.warn({ symbol, error: r.error, message: r.message }, "[startup] bot restore failed");
          }
        } catch (e) {
          logger.warn({ symbol, err: String(e) }, "[startup] bot restore error");
        }
      }
    })();
    // Периодическая сверка: ручные заявки (включая зависшие при выключенном
    // боте) и простаивающие символы (фантомные сделки/позиции + биржевая
    // защита открытой позиции при выключенном боте).
    const rawReconcileSec = Number(process.env.EXCHANGE_RECONCILE_SEC ?? "60");
    const reconcileSec = Number.isFinite(rawReconcileSec) && rawReconcileSec >= 10
      ? rawReconcileSec
      : 60;
    const runPeriodicReconcile = async () => {
      try {
        const manual = await reconcileManualOrders();
        if (manual.updated.length > 0 || manual.errors.length > 0) {
          logger.info(
            { updated: manual.updated, errors: manual.errors.length },
            "[reconcile] periodic manual orders reconcile finished",
          );
        }
      } catch (e) {
        logger.warn({ err: e }, "[reconcile] periodic manual orders reconcile failed");
      }
      try {
        const idle = await reconcileIdleSymbols();
        if (
          idle.closedTradeIds.length > 0
          || idle.restoredTradeIds.length > 0
          || idle.clearedBots.length > 0
          || idle.removedStateFiles.length > 0
          || idle.protection.some((p) => p.placedTp || p.placedBackstop)
          || idle.errors.length > 0
        ) {
          logger.info(
            {
              closedTrades: idle.closedTradeIds,
              restoredTrades: idle.restoredTradeIds,
              clearedBots: idle.clearedBots,
              removedStates: idle.removedStateFiles.length,
              protection: idle.protection.filter((p) => p.placedTp || p.placedBackstop || p.errors.length > 0),
              errors: idle.errors.length,
              skipped: idle.skipped,
            },
            "[reconcile] periodic idle symbols reconcile finished",
          );
        }
      } catch (e) {
        logger.warn({ err: e }, "[reconcile] periodic idle symbols reconcile failed");
      }
    };
    let periodicReconcileBusy = false;
    const schedulePeriodicReconcile = () => {
      if (periodicReconcileBusy) return;
      periodicReconcileBusy = true;
      void runPeriodicReconcile().finally(() => {
        periodicReconcileBusy = false;
      });
    };
    setTimeout(schedulePeriodicReconcile, 20_000);
    const periodicReconcileTimer = setInterval(schedulePeriodicReconcile, reconcileSec * 1000);
    if (typeof (periodicReconcileTimer as { unref?: () => void }).unref === "function") {
      (periodicReconcileTimer as { unref?: () => void }).unref?.();
    }
  });
}
void startup();

function shutdown(signal: string): void {
  logger.info({ signal }, "Shutting down");
  if (stopBanMonitor) stopBanMonitor();
  if (stopLicenseMonitor) stopLicenseMonitor();
  if (stopUpdateMonitor) stopUpdateMonitor();
  if (stopAutoModeScheduler) stopAutoModeScheduler();
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));