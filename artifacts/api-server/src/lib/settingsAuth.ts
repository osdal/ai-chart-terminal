import crypto from "crypto";
import type { Request, Response, NextFunction } from "express";

const COOKIE_NAME = "settings_session";
const DEFAULT_SESSION_SECONDS = 12 * 3600;
const MAX_SESSION_SECONDS = 7 * 24 * 3600;

function passwordValue(): string {
  return String(process.env.SETTINGS_PASSWORD ?? "");
}

function adminTokenValue(): string {
  return String(process.env.SETTINGS_ADMIN_TOKEN ?? "").trim();
}

export function settingsAuthConfigured(): boolean {
  return Boolean(passwordValue() || adminTokenValue());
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

export function verifySettingsCredential(input: string): boolean {
  const value = String(input ?? "");
  if (!value) return false;
  const password = passwordValue();
  const token = adminTokenValue();
  let ok = false;
  if (password && safeEqual(value, password)) ok = true;
  if (token && safeEqual(value.trim(), token)) ok = true;
  return ok;
}

function sessionKey(): Buffer {
  const explicit = String(process.env.SETTINGS_SESSION_SECRET ?? "").trim();
  if (explicit) return crypto.createHash("sha256").update(explicit, "utf8").digest();
  const base = passwordValue() || adminTokenValue();
  return crypto
    .createHash("sha256")
    .update(`settings-session|${base}`, "utf8")
    .digest();
}

function signExp(exp: number): string {
  return crypto
    .createHmac("sha256", sessionKey())
    .update(String(exp), "utf8")
    .digest("base64url");
}

function cookieValue(exp: number): string {
  return `${exp}.${signExp(exp)}`;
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

export function issueSettingsSession(req: Request, res: Response): void {
  const exp = Math.floor(Date.now() / 1000) + sessionTtlSeconds();
  res.setHeader(
    "Set-Cookie",
    sessionCookie(req, cookieValue(exp), sessionTtlSeconds()),
  );
}

export function clearSettingsSession(req: Request, res: Response): void {
  res.setHeader("Set-Cookie", sessionCookie(req, "", 0));
}

function validSessionCookie(cookie: string | undefined): boolean {
  if (!cookie) return false;
  const [expRaw, sig] = cookie.split(".");
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
  if (!sig) return false;
  const expected = signExp(exp);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function isSettingsAuthenticated(req: Request): boolean {
  const headerToken = String(req.header("x-admin-token") ?? "");
  const adminToken = adminTokenValue();
  if (adminToken && headerToken && safeEqual(headerToken, adminToken)) return true;
  const cookies = parseCookies(req.headers.cookie);
  return validSessionCookie(cookies[COOKIE_NAME]);
}

export function requireSettingsAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!settingsAuthConfigured()) {
    res.status(503).json({
      ok: false,
      error:
        "Пароль настроек не задан. Добавьте SETTINGS_PASSWORD в .env.live и перезапустите API.",
      code: "settings_not_configured",
    });
    return;
  }
  if (!isSettingsAuthenticated(req)) {
    res.status(401).json({
      ok: false,
      error: "Требуется вход в настройки.",
      code: "settings_auth_required",
    });
    return;
  }
  next();
}
