import fs from "fs";
import path from "path";
import { PROJECT_ROOT } from "../botPaths";
import { currentInstallationId } from "./license";

/**
 * Доступ к настройкам локальной установки по привязке Telegram.
 *
 * Пароля /settings больше нет: установка считается «залогиненной», если её
 * installation_id зарегистрирован в сервисе регистрации Telegram
 * (/bot-api/registration/status) и пользователь не заблокирован.
 *
 * Ответ сервиса кэшируется в памяти и в data/telegram_registration_cache.json:
 *  - пока кэш свежий (TTL), сервис не опрашивается на каждый запрос;
 *  - если сервис недоступен, используется последний успешный ответ (офлайн);
 *  - если пользователя заблокировали, доступ снимается при следующей
 *    успешной проверке.
 */

export interface TelegramRegistrationUser {
  telegram_id: number | null;
  telegram_username: string | null;
  first_name: string | null;
  last_name: string | null;
  status: string;
  registered_at: string | null;
}

export interface TelegramRegistrationState {
  installation_id: string | null;
  registered: boolean;
  active: boolean;
  user: TelegramRegistrationUser | null;
  checked_at: string | null;
  /** live — свежий ответ сервиса регистрации; cache — сохранённый; none — данных нет. */
  source: "live" | "cache" | "none";
  /** Ошибка последнего обращения к сервису (если была). */
  error: string | null;
}

interface CacheEntry {
  installation_id: string;
  registered: boolean;
  user: TelegramRegistrationUser | null;
  checked_at: string;
}

const DEFAULT_API_URL = "https://osdal.duckdns.org/bot-api/registration";
const DEFAULT_TTL_SEC = 60;
const FETCH_TIMEOUT_MS = 4000;

function apiBase(): string {
  return (process.env.REGISTRATION_API_URL || DEFAULT_API_URL).replace(/\/+$/, "");
}

function cacheFilePath(): string {
  return (
    process.env.TELEGRAM_REGISTRATION_CACHE_FILE ||
    path.join(PROJECT_ROOT, "data", "telegram_registration_cache.json")
  );
}

function ttlMs(): number {
  const raw = process.env.TELEGRAM_REGISTRATION_TTL_SEC;
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_TTL_SEC * 1000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_TTL_SEC * 1000;
  return Math.min(3600, Math.trunc(n)) * 1000;
}

const memoryCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<TelegramRegistrationState>>();

function strOrNull(value: unknown, maxLen = 200): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

function parseUser(raw: unknown): TelegramRegistrationUser | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const tg = Number(obj.telegram_id);
  return {
    telegram_id: Number.isFinite(tg) && tg > 0 ? tg : null,
    telegram_username: strOrNull(obj.telegram_username),
    first_name: strOrNull(obj.first_name),
    last_name: strOrNull(obj.last_name),
    status: strOrNull(obj.status, 32) || "unknown",
    registered_at: strOrNull(obj.registered_at, 64),
  };
}

function parseEntry(raw: unknown, installationId: string): CacheEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.installation_id !== installationId) return null;
  if (typeof obj.registered !== "boolean") return null;
  const checked_at = strOrNull(obj.checked_at, 64);
  if (!checked_at || !Number.isFinite(Date.parse(checked_at))) return null;
  return {
    installation_id: installationId,
    registered: obj.registered,
    user: obj.registered ? parseUser(obj.user) : null,
    checked_at,
  };
}

function memoryKey(file: string, installationId: string): string {
  return `${file}|${installationId}`;
}

function readCache(installationId: string): CacheEntry | null {
  const file = cacheFilePath();
  const key = memoryKey(file, installationId);
  const mem = memoryCache.get(key);
  if (mem) return mem;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const entry = parseEntry(parsed, installationId);
    if (entry) memoryCache.set(key, entry);
    return entry;
  } catch {
    return null;
  }
}

function writeCache(entry: CacheEntry): void {
  const file = cacheFilePath();
  memoryCache.set(memoryKey(file, entry.installation_id), entry);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entry, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmp, file);
  } catch (e) {
    console.warn(`[settings] не удалось сохранить кэш Telegram-регистрации: ${String(e)}`);
  }
}

function toState(
  entry: CacheEntry,
  source: "live" | "cache",
  error: string | null,
): TelegramRegistrationState {
  const active = entry.registered && entry.user?.status === "active";
  return {
    installation_id: entry.installation_id,
    registered: entry.registered,
    active,
    user: entry.user,
    checked_at: entry.checked_at,
    source,
    error,
  };
}

function emptyState(installationId: string | null, error: string | null): TelegramRegistrationState {
  return {
    installation_id: installationId,
    registered: false,
    active: false,
    user: null,
    checked_at: null,
    source: "none",
    error,
  };
}

function describeFetchError(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === "AbortError" || name === "TimeoutError") {
    return "Сервис регистрации не ответил вовремя.";
  }
  if (e instanceof Error && e.message) return e.message;
  return "Сервис регистрации недоступен.";
}

async function fetchRemote(installationId: string): Promise<CacheEntry> {
  const url = `${apiBase()}/status?installation_id=${encodeURIComponent(installationId)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`Сервис регистрации вернул HTTP ${resp.status}.`);
    const data = (await resp.json()) as Record<string, unknown>;
    if (!data || typeof data.registered !== "boolean") {
      throw new Error("Некорректный ответ сервиса регистрации.");
    }
    return {
      installation_id: installationId,
      registered: data.registered,
      user: data.registered ? parseUser(data.user) : null,
      checked_at: new Date().toISOString(),
    };
  } catch (e) {
    if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) {
      throw e;
    }
    if (e instanceof TypeError) {
      throw new Error("Сервис регистрации недоступен (нет связи).");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Проверить привязку установки к Telegram. Никогда не бросает исключений:
 * при недоступности сервиса возвращает последний известный кэш (source=cache)
 * или состояние source=none, если сохранённых данных ещё нет.
 */
export async function checkTelegramRegistration(
  installationIdRaw: string | null | undefined,
  opts: { force?: boolean } = {},
): Promise<TelegramRegistrationState> {
  const installationId = String(installationIdRaw ?? "").trim();
  if (!installationId) {
    return emptyState(null, "Не определён ID установки.");
  }

  const cached = readCache(installationId);
  const ttl = ttlMs();
  const ttlFresh = (() => {
    if (!cached) return false;
    const at = Date.parse(cached.checked_at);
    if (!Number.isFinite(at)) return false;
    const age = Date.now() - at;
    return age >= -60_000 && age < ttl;
  })();

  if (!opts.force && ttlFresh && cached) {
    return toState(cached, "cache", null);
  }

  const key = memoryKey(cacheFilePath(), installationId);
  const running = inflight.get(key);
  if (running) return running;

  const task = (async (): Promise<TelegramRegistrationState> => {
    try {
      const entry = await fetchRemote(installationId);
      writeCache(entry);
      return toState(entry, "live", null);
    } catch (e) {
      const message = describeFetchError(e);
      if (cached) return toState(cached, "cache", message);
      return emptyState(installationId, message);
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, task);
  return task;
}

/** Статус привязки текущей установки (installation_id этой машины). */
export async function getTelegramRegistration(
  opts: { force?: boolean } = {},
): Promise<TelegramRegistrationState> {
  return checkTelegramRegistration(currentInstallationId(), opts);
}
