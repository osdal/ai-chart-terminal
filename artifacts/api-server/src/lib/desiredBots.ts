import fs from "fs";
import path from "path";
import { BOT_ENV, PROJECT_ROOT } from "../botPaths";
import { logger } from "./logger";

/**
 * Желаемое состояние запуска ботов (переживает рестарт API/контейнера).
 *
 * Храним в файле data/desired_bots_<env>.json, а не в БД: схема SQLite
 * обновляется миграциями, а файл доступен и в контейнере, и в локальной
 * установке (каталог data смонтирован/лежит рядом). Символ попадает сюда при
 * запуске бота и удаляется при намеренной остановке (Stop/Kill/Stop All).
 * При старте API символы отсюда автоматически поднимаются обратно.
 */
function desiredBotsFile(): string {
  return path.join(PROJECT_ROOT, "data", `desired_bots_${BOT_ENV}.json`);
}

function normalize(symbol: string): string {
  return String(symbol || "").trim().toUpperCase();
}

export function readDesiredBots(): Set<string> {
  const out = new Set<string>();
  try {
    const file = desiredBotsFile();
    if (!fs.existsSync(file)) return out;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(raw?.symbols) ? raw.symbols : Array.isArray(raw) ? raw : [];
    for (const item of list) {
      const s = normalize(String(item || ""));
      if (s) out.add(s);
    }
  } catch (e) {
    logger.debug({ err: String(e) }, "[desired-bots] read failed");
  }
  return out;
}

function writeDesiredBots(symbols: Set<string>): void {
  try {
    const file = desiredBotsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ symbols: Array.from(symbols).sort(), updated_at: new Date().toISOString() }, null, 2),
      "utf8",
    );
    fs.renameSync(tmp, file);
  } catch (e) {
    logger.warn({ err: String(e) }, "[desired-bots] write failed");
  }
}

export function addDesiredBot(symbol: string): void {
  const s = normalize(symbol);
  if (!s) return;
  const cur = readDesiredBots();
  if (cur.has(s)) return;
  cur.add(s);
  writeDesiredBots(cur);
}

export function removeDesiredBot(symbol: string): void {
  const s = normalize(symbol);
  if (!s) return;
  const cur = readDesiredBots();
  if (!cur.delete(s)) return;
  writeDesiredBots(cur);
}

export function clearDesiredBots(): void {
  writeDesiredBots(new Set());
}
