import { Router } from "express";
import { licenseStatus } from "../lib/license";
import { SITE_ADMIN_MODE } from "../edition";
import { setSiteMode, type SiteEdition } from "../lib/siteMode";
import {
  AI_FIELD_ENV,
  appSettingsView,
  clearBinanceKeysChanged,
  markBinanceKeysChanged,
  updateEnvValuesForEnv,
  updateSharedAiEnvValue,
  validApiKey,
  type AiSettingField,
} from "../lib/settingsStore";
import {
  assertNoSecretsInSettings,
  botSettingsView,
  publicManualOrderDefaults,
  saveBotSettings,
} from "../lib/botSettings";
import { BOT_ENV } from "../botPaths";
import { restartRunningBots } from "./bots";
import {
  clearSettingsSession,
  isAdminAuthenticated,
  issueSettingsSession,
  requireSettingsAuth,
  settingsAdminConfigured,
  verifyAdminToken,
} from "../lib/settingsAuth";
import { getTelegramRegistration } from "../lib/telegramRegistration";

const router = Router();

function settingsSnapshot() {
  const lic = licenseStatus();
  return {
    hostedSite: SITE_ADMIN_MODE,
    env: BOT_ENV,
    mode: {
      edition: lic.edition,
      hostedSite: lic.hostedSite,
      status: lic.status,
      licensed: lic.licensed,
      canSwitch: SITE_ADMIN_MODE,
      canStartNewEntries: lic.canStartNewEntries,
      maxActivePairs: lic.maxActivePairs,
      message: lic.message,
    },
    license: lic,
    ...appSettingsView(),
    botSettings: botSettingsView(BOT_ENV),
  };
}

function binanceEnvName(raw: unknown): "live" | "testnet" | null {
  const name = String(raw ?? "").trim().toLowerCase();
  if (name === "live" || name === "testnet") return name;
  return null;
}

function jsonOnly(req: any, res: any): boolean {
  if (!req.is("application/json")) {
    res.status(415).json({ ok: false, error: "Только JSON-запросы." });
    return false;
  }
  return true;
}

function clientKey(req: any): string {
  const forwarded = String(req.headers?.["x-forwarded-for"] ?? "")
    .split(",")[0]
    .trim();
  return forwarded || String(req.ip || req.socket?.remoteAddress || "unknown");
}

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;

function loginBlocked(key: string): boolean {
  const now = Date.now();
  const item = loginAttempts.get(key);
  if (!item) return false;
  if (item.resetAt <= now) {
    loginAttempts.delete(key);
    return false;
  }
  return item.count >= LOGIN_MAX_ATTEMPTS;
}

function recordLoginFailure(key: string): void {
  const now = Date.now();
  const item = loginAttempts.get(key);
  if (!item || item.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    item.count += 1;
  }
}

router.get("/session", async (req, res) => {
  if (SITE_ADMIN_MODE) {
    const configured = settingsAdminConfigured();
    res.json({
      configured,
      authenticated: configured && isAdminAuthenticated(req),
      hostedSite: true,
      mode: "admin",
      env: BOT_ENV,
    });
    return;
  }
  // Локальная установка: доступ определяется привязкой installation_id к
  // Telegram в сервисе регистрации. ?refresh=1 — принудительно обновить статус.
  const force = req.query?.refresh === "1" || req.query?.refresh === "true";
  const access = await getTelegramRegistration({ force });
  res.json({
    configured: true,
    authenticated: access.active,
    hostedSite: false,
    mode: "telegram",
    env: BOT_ENV,
    registration: {
      installation_id: access.installation_id,
      registered: access.registered,
      active: access.active,
      username: access.user?.telegram_username ?? null,
      first_name: access.user?.first_name ?? null,
      telegram_id: access.user?.telegram_id ?? null,
      status: access.user?.status ?? null,
      checked_at: access.checked_at,
      source: access.source,
      error: access.error,
    },
  });
});

router.post("/login", (req, res) => {
  if (!jsonOnly(req, res)) return;
  if (!SITE_ADMIN_MODE) {
    res.status(410).json({
      ok: false,
      code: "password_login_disabled",
      error:
        "Вход по паролю отключён. Доступ к настройкам открывается после регистрации через Telegram.",
    });
    return;
  }
  if (!settingsAdminConfigured()) {
    res.status(503).json({
      ok: false,
      code: "settings_not_configured",
      error:
        "Токен администратора не задан. Добавьте SETTINGS_ADMIN_TOKEN в .env.live и перезапустите API.",
    });
    return;
  }
  const key = clientKey(req);
  if (loginBlocked(key)) {
    res.status(429).json({
      ok: false,
      error: "Слишком много попыток входа. Повторите через 10 минут.",
    });
    return;
  }
  const credential =
    typeof req.body?.token === "string"
      ? req.body.token
      : typeof req.body?.password === "string"
        ? req.body.password
        : "";
  if (!verifyAdminToken(credential)) {
    recordLoginFailure(key);
    res.status(401).json({ ok: false, error: "Неверный токен администратора." });
    return;
  }
  loginAttempts.delete(key);
  issueSettingsSession(req, res);
  res.json({ ok: true });
});

router.post("/logout", (req, res) => {
  clearSettingsSession(req, res);
  res.json({ ok: true });
});

// Публичные дефолты окна ручной заявки (без секретов) — доступны дашборду
// без входа в /settings.
router.get("/public/manual-defaults", (_req, res) => {
  res.json(publicManualOrderDefaults(BOT_ENV));
});

router.use(requireSettingsAuth);

router.get("/", (_req, res) => {
  res.json(settingsSnapshot());
});

router.put("/bots", async (req, res) => {
  if (!jsonOnly(req, res)) return;
  const settings = req.body?.settings;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    res.status(400).json({ ok: false, error: "Ожидается объект settings с настройками бота." });
    return;
  }
  try {
    assertNoSecretsInSettings(settings as Record<string, unknown>);
    const applyToAll = req.body?.applyToAll !== false;
    const result = await saveBotSettings(settings as Record<string, unknown>, {
      applyToAll,
      env: BOT_ENV,
    });
    res.json({ ok: true, result, ...settingsSnapshot() });
  } catch (e: any) {
    res.status(400).json({ ok: false, error: e?.message || String(e) });
  }
});

router.post("/restart-bots", async (req, res) => {
  if (!jsonOnly(req, res)) return;
  try {
    const result = await restartRunningBots();
    if (result.restarted.length > 0) clearBinanceKeysChanged(BOT_ENV);
    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

function saveBinanceForEnv(req: any, res: any, env: "live" | "testnet") {
  if (!jsonOnly(req, res)) return;
  const apiKey = String(req.body?.apiKey ?? "").trim();
  const apiSecret = String(req.body?.apiSecret ?? "").trim();
  if (
    !/^[A-Za-z0-9]{16,128}$/.test(apiKey) ||
    !/^[A-Za-z0-9]{16,128}$/.test(apiSecret)
  ) {
    res.status(400).json({
      ok: false,
      error: "Проверьте API key и secret: только латиница и цифры, длина 16–128.",
    });
    return;
  }
  try {
    updateEnvValuesForEnv(env, {
      BINANCE_API_KEY: apiKey,
      BINANCE_API_SECRET: apiSecret,
    });
    markBinanceKeysChanged(env);
    res.json(settingsSnapshot());
  } catch {
    res.status(500).json({
      ok: false,
      error: `Не удалось записать ключи в .env.${env}.`,
    });
  }
}

function deleteBinanceForEnv(res: any, env: "live" | "testnet") {
  try {
    updateEnvValuesForEnv(env, {
      BINANCE_API_KEY: "",
      BINANCE_API_SECRET: "",
    });
    markBinanceKeysChanged(env);
    res.json(settingsSnapshot());
  } catch {
    res.status(500).json({
      ok: false,
      error: `Не удалось удалить ключи из .env.${env}.`,
    });
  }
}

// Совместимость: /binance без :env работает с текущим окружением API.
router.put("/binance", (req, res) => {
  saveBinanceForEnv(req, res, BOT_ENV === "testnet" ? "testnet" : "live");
});

router.delete("/binance", (_req, res) => {
  deleteBinanceForEnv(res, BOT_ENV === "testnet" ? "testnet" : "live");
});

router.put("/binance/:env", (req, res) => {
  const env = binanceEnvName(req.params.env);
  if (!env) {
    res.status(400).json({ ok: false, error: "Окружение должно быть live или testnet." });
    return;
  }
  saveBinanceForEnv(req, res, env);
});

router.delete("/binance/:env", (req, res) => {
  const env = binanceEnvName(req.params.env);
  if (!env) {
    res.status(400).json({ ok: false, error: "Окружение должно быть live или testnet." });
    return;
  }
  deleteBinanceForEnv(res, env);
});

function parseAiField(raw: unknown): AiSettingField | null {
  const field = String(raw ?? "");
  return Object.prototype.hasOwnProperty.call(AI_FIELD_ENV, field)
    ? (field as AiSettingField)
    : null;
}

function aiSettingsAllowed(): boolean {
  const lic = licenseStatus();
  return lic.edition === "pro" && lic.licensed && lic.canStartNewEntries;
}

router.put("/ai/:field", (req, res) => {
  if (!jsonOnly(req, res)) return;
  const field = parseAiField(req.params.field);
  if (!field) {
    res.status(404).json({ ok: false, error: "Неизвестное поле настроек AI." });
    return;
  }
  if (!aiSettingsAllowed()) {
    res.status(403).json({
      ok: false,
      error: "Настройки AI доступны только в PRO (активная лицензия или PRO-режим сайта).",
    });
    return;
  }
  const value = String(req.body?.value ?? "").trim();
  if (!value) {
    res.status(400).json({ ok: false, error: "Значение не может быть пустым." });
    return;
  }
  if (!validApiKey(value)) {
    res.status(400).json({
      ok: false,
      error:
        "Некорректный API-ключ: допустимы латиница, цифры, точка, дефис и подчёркивание (8–512 символов).",
    });
    return;
  }
  try {
    // AI-ключи общие для live и testnet: пишем в оба env-файла.
    updateSharedAiEnvValue(AI_FIELD_ENV[field], value);
    res.json(settingsSnapshot());
  } catch {
    res.status(500).json({
      ok: false,
      error: "Не удалось записать настройку AI в .env.live и .env.testnet.",
    });
  }
});

router.delete("/ai/:field", (req, res) => {
  const field = parseAiField(req.params.field);
  if (!field) {
    res.status(404).json({ ok: false, error: "Неизвестное поле настроек AI." });
    return;
  }
  if (!aiSettingsAllowed()) {
    res.status(403).json({
      ok: false,
      error: "Настройки AI доступны только в PRO (активная лицензия или PRO-режим сайта).",
    });
    return;
  }
  try {
    // Удаляем AI-ключ сразу из обоих окружений.
    updateSharedAiEnvValue(AI_FIELD_ENV[field], "");
    res.json(settingsSnapshot());
  } catch {
    res.status(500).json({
      ok: false,
      error: "Не удалось удалить настройку AI из .env.live и .env.testnet.",
    });
  }
});

router.put("/mode", (req, res) => {
  if (!jsonOnly(req, res)) return;
  if (!SITE_ADMIN_MODE) {
    res.status(403).json({
      ok: false,
      error: "Режим Free/PRO в локальной версии включается только через лицензию в /pro.",
    });
    return;
  }
  if (req.body?.edition !== "free" && req.body?.edition !== "pro") {
    res.status(400).json({ ok: false, error: 'edition должен быть "free" или "pro".' });
    return;
  }
  try {
    const edition = setSiteMode(req.body.edition as SiteEdition);
    res.json({ ok: true, edition, ...settingsSnapshot() });
  } catch (e: any) {
    res.status(500).json({
      ok: false,
      error: e?.message || "Не удалось переключить режим.",
    });
  }
});

export default router;
