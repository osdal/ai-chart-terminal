import crypto from "crypto";
import type { Request, Response, NextFunction } from "express";
import { SITE_ADMIN_MODE } from "../edition";
import {
  getTelegramRegistration,
  type TelegramRegistrationState,
} from "./telegramRegistration";

/**
 * Авторизация /settings и служебных разделов.
 *
 * Два режима:
 *  1. Локальная (клиентская) установка — SITE_ADMIN_MODE=false.
 *     Пароля нет. Доступ открыт, пока установка зарегистрирована в Telegram
 *     (см. telegramRegistration.ts) и аккаунт не заблокирован.
 *  2. Серверная админка (хостинг) — SITE_ADMIN_MODE=true.
 *     Доступ по серверному секрету SETTINGS_ADMIN_TOKEN: заголовок
 *     x-admin-token или HttpOnly-cookie после входа токеном. В клиентскую
 *     сборку этот секрет не попадает.
 */

const COOKIE_NAME = "settings_session";
const DEFAULT_SESSION_SECONDS = 12 * 3600;
const MAX_SESSION_SECONDS = 7 * 24 * 3600;

function adminTokenValue(): string {
  return String(process.env.SETTINGS_ADMIN_TOKEN ?? "").trim();
}

/** Серверный секрет админки настроен (актуально только для SITE_ADMIN_MODE). */
export function settingsAdminConfigured(): boolean {
  return Boolean(adminTokenValue());
}

/** Настройки вообще доступны: на клиенте — всегда (через Telegram), на сервере — при заданном токене. */
export function settingsAuthConfigured(): boolean {
  return SITE_ADMIN_MODE ? settingsAdminConfigured() : true;
}

function sessionTtlSeconds(): number {
  const n = Number(process.env.SETTINGS_SESSION_TTL_SEC);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_SESSION_SECONDS;
  return Math.max(300, Math.min(MAX_SESSION_SECONDS, Math.trunc(n)));
}

function safeEqual(a: string, b: string): boolean {
  const da = crypto.createHash("sha256").update(a, "utf8").digest();
  const db = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(da, db);
}

/** Проверка серверного токена администратора (только SITE_ADMIN_MODE). */
export function verifyAdminToken(input: string): boolean {
  const value = String(input ?? "").trim();
  const token = adminTokenValue();
  if (!value || !token) return false;
  return safeEqual(value, token);
}

function sessionKey(): Buffer {
  const explicit = String(process.env.SETTINGS_SESSION_SECRET ?? "").trim();
  if (explicit) return crypto.createHash("sha256").update(explicit, "utf8").digest();
  return crypto
    .createHash("sha256")
    .update(`settings-admin-session|${adminTokenValue()}`, "utf8")
    .digest();
}

function signPayload(payload: string): string {
  return crypto
    .createHmac("sha256", sessionKey())
    .update(payload, "utf8")
    .digest("base64url");
}

function cookieValue(exp: number): string {
  const payload = `admin.${exp}`;
  return `${payload}.${signPayload(payload)}`;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(header ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[name] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function requestIsHttps(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers["x-forwarded-proto"] ?? "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  return proto === "https";
}

function sessionCookie(
  req: Request,
  value: string,
  maxAge: number,
): string {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAge}`,
  ];
  if (requestIsHttps(req)) parts.push("Secure");
  return parts.join("; ");
}

/** Выдать админскую cookie-сессию (только серверный режим). */
export function issueSettingsSession(req: Request, res: Response): void {
  const maxAge = sessionTtlSeconds();
  const exp = Math.floor(Date.now() / 1000) + maxAge;
  res.setHeader("Set-Cookie", sessionCookie(req, cookieValue(exp), maxAge));
}

export function clearSettingsSession(req: Request, res: Response): void {
  res.setHeader("Set-Cookie", sessionCookie(req, "", 0));
}

function validAdminCookie(cookie: string | undefined): boolean {
  if (!cookie) return false;
  // Без токена администратора и без явного секрета сессии cookie недействительна
  // (ключ подписи был бы общеизвестен) — fail-closed.
  if (!adminTokenValue() && !String(process.env.SETTINGS_SESSION_SECRET ?? "").trim()) {
    return false;
  }
  const idx = cookie.lastIndexOf(".");
  if (idx <= 0) return false;
  const payload = cookie.slice(0, idx);
  const sig = cookie.slice(idx + 1);
  const m = /^admin\.(\d+)$/.exec(payload);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
  const expected = signPayload(payload);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Админ-доступ к /settings на серверной установке (токен в заголовке или cookie). */
export function isAdminAuthenticated(req: Request): boolean {
  const headerToken = String(req.header("x-admin-token") ?? "");
  const adminToken = adminTokenValue();
  if (adminToken && headerToken && safeEqual(headerToken, adminToken)) return true;
  const cookies = parseCookies(req.headers.cookie);
  return validAdminCookie(cookies[COOKIE_NAME]);
}

/** Синхронная проверка админ-доступа (серверный режим). */
export function requireAdminAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!settingsAdminConfigured()) {
    res.status(503).json({
      ok: false,
      code: "settings_not_configured",
      error:
        "Токен администратора не задан. Добавьте SETTINGS_ADMIN_TOKEN в .env.live и перезапустите API.",
    });
    return;
  }
  if (!isAdminAuthenticated(req)) {
    res.status(401).json({
      ok: false,
      code: "settings_auth_required",
      error: "Требуется вход администратора.",
    });
    return;
  }
  next();
}

export type TelegramAccessProvider = () => Promise<TelegramRegistrationState>;

/**
 * Доступ к настройкам локальной установки по Telegram-регистрации.
 * Возвращает middleware; провайдер можно подменить в тестах.
 */
export function createTelegramAccessMiddleware(
  provider: TelegramAccessProvider = getTelegramRegistration,
) {
  return async function requireTelegramAccess(
    _req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    let access: TelegramRegistrationState;
    try {
      access = await provider();
    } catch {
      access = {
        installation_id: null,
        registered: false,
        active: false,
        user: null,
        checked_at: null,
        source: "none",
        error: "Сервис регистрации недоступен.",
      };
    }
    if (access.active) {
      next();
      return;
    }
    if (access.registered && !access.active) {
      res.status(403).json({
        ok: false,
        code: "telegram_account_blocked",
        error: "Доступ к настройкам закрыт: аккаунт Telegram заблокирован.",
      });
      return;
    }
    if (access.source === "none" && access.error) {
      res.status(503).json({
        ok: false,
        code: "registration_service_unavailable",
        error:
          "Сервис регистрации недоступен. Проверьте подключение к интернету и повторите.",
      });
      return;
    }
    res.status(401).json({
      ok: false,
      code: "telegram_registration_required",
      error: "Настройки доступны после регистрации через Telegram.",
    });
  };
}

export const requireTelegramAccess = createTelegramAccessMiddleware();

/**
 * Единая точка защиты /settings и смежных маршрутов:
 *  - серверная админка (SITE_ADMIN_MODE) — по SETTINGS_ADMIN_TOKEN;
 *  - локальная установка — по регистрации установки в Telegram (без пароля).
 */
export function requireSettingsAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (SITE_ADMIN_MODE) {
    requireAdminAuth(req, res, next);
    return;
  }
  void requireTelegramAccess(req, res, next);
}
