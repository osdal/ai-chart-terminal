import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { PROJECT_ROOT } from "../botPaths";
import { APP_EDITION, LICENSE_PUBLIC_KEY_PEM, SITE_ADMIN_MODE } from "../edition";
import { getSiteMode } from "./siteMode";

/**
 * Локальная лицензия PRO-версии.
 *
 * Free-редакция всегда ограничена одной активной парой и не требует лицензии.
 * PRO-редакция разблокирует все 66 пар только при действующей подписанной
 * лицензии (Ed25519), привязанной к installation_id этой установки.
 *
 * При истечении/отзыве лицензии блокируются только новые входы и запуск новых
 * пар; управление уже открытыми позициями, Stop/Kill, закрытие и TP/SL
 * продолжают работать, потому что эти маршруты лицензией не ограничиваются.
 */

export type Edition = "free" | "pro";

export type LicenseState =
  | "free"
  | "active"
  | "expired"
  | "unlicensed"
  | "revoked"
  | "invalid";

export interface LicensePayload {
  v: number;
  iss: string;
  edition: "pro";
  sub: number;
  username: string;
  installation_id: string;
  paid_until: string;
  max_active_pairs: number;
  iat: number;
}

interface StoredLicense {
  installation_id: string;
  device_name?: string;
  token?: string;
  payload?: LicensePayload;
  activated_at?: string;
  last_success_at?: string;
  last_check_at?: string;
  last_check_error?: string | null;
  server_payment_required?: boolean;
  revoked_at?: string;
  revoked_reason?: string;
}

export interface LicenseStatus {
  edition: Edition;
  hostedSite: boolean;
  status: LicenseState;
  licensed: boolean;
  canStartNewEntries: boolean;
  maxActivePairs: number;
  paidUntil: string | null;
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

const MANAGE_URL = "https://ai-chart.duckdns.org/pro/";
const DEFAULT_SERVICE_URL = "https://ai-chart.duckdns.org/pro-api";

function serviceUrl(): string {
  return (process.env.LICENSE_API_URL || DEFAULT_SERVICE_URL).replace(/\/+$/, "");
}

function licenseFilePath(): string {
  return (
    process.env.LICENSE_FILE ||
    path.join(PROJECT_ROOT, "data", "license.json")
  );
}

function appVersion(): string {
  return process.env.APP_VERSION || "1.0.0";
}

function checkIntervalSec(): number {
  const n = Number(process.env.LICENSE_CHECK_INTERVAL_SEC);
  if (!Number.isFinite(n) || n <= 0) return 900;
  return Math.max(60, Math.min(24 * 3600, Math.trunc(n)));
}

function newInstallationId(): string {
  return `install-${crypto.randomUUID()}`;
}

function deviceName(): string {
  const host = os.hostname() || "local";
  return `${host} (${process.platform})`.slice(0, 120);
}

function readStored(): StoredLicense {
  const file = licenseFilePath();
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<StoredLicense>;
    if (raw && typeof raw === "object") {
      const installationId =
        typeof raw.installation_id === "string" && raw.installation_id.length >= 8
          ? raw.installation_id
          : newInstallationId();
      return { ...raw, installation_id: installationId } as StoredLicense;
    }
  } catch {
    /* файла нет или он повреждён — создадим новое состояние */
  }
  return { installation_id: newInstallationId() };
}

function writeStored(state: StoredLicense): void {
  const file = licenseFilePath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* не критично на Windows */
    }
  } catch (e) {
    console.warn(`[license] failed to save ${file}: ${String(e)}`);
  }
}

function loadOrInitInstallation(): StoredLicense {
  const file = licenseFilePath();
  const exists = fs.existsSync(file);
  const state = readStored();
  // Для PRO сохраняем installation_id сразу, чтобы он не менялся между
  // перезапусками, даже если пользователь ещё не ввёл код активации.
  if (APP_EDITION === "pro" && !exists) {
    writeStored(state);
  }
  return state;
}

function decodeBase64Url(value: string): Buffer {
  return Buffer.from(String(value || ""), "base64url");
}

function verifyLicenseToken(token: string, installationId: string): LicensePayload | null {
  if (!LICENSE_PUBLIC_KEY_PEM || !token || token.split(".").length !== 2) return null;
  const [payloadPart, sigPart] = token.split(".");
  try {
    const publicKey = crypto.createPublicKey(LICENSE_PUBLIC_KEY_PEM);
    const ok = crypto.verify(
      null,
      decodeBase64Url(payloadPart),
      publicKey,
      decodeBase64Url(sigPart),
    );
    if (!ok) return null;
    const payload = JSON.parse(decodeBase64Url(payloadPart).toString("utf8")) as LicensePayload;
    if (!payload || typeof payload !== "object") return null;
    if (Number(payload.v) !== 1 || payload.edition !== "pro") return null;
    if (typeof payload.installation_id !== "string" || payload.installation_id !== installationId) {
      return null;
    }
    if (typeof payload.paid_until !== "string" || !Number.isFinite(Date.parse(payload.paid_until))) {
      return null;
    }
    const maxPairs = Number(payload.max_active_pairs);
    if (!Number.isFinite(maxPairs) || maxPairs < 1) return null;
    return payload;
  } catch {
    return null;
  }
}

function freeStatus(hostedSite = false): LicenseStatus {
  return {
    edition: "free",
    hostedSite,
    status: "free",
    licensed: false,
    canStartNewEntries: true,
    maxActivePairs: 1,
    paidUntil: null,
    telegramId: null,
    username: "",
    installationId: null,
    deviceName: null,
    activatedAt: null,
    lastCheckAt: null,
    lastSuccessfulCheckAt: null,
    lastCheckError: null,
    manageUrl: hostedSite ? "/settings" : MANAGE_URL,
    serviceUrl: serviceUrl(),
    message: hostedSite
      ? "Free-режим сайта: одновременно доступна одна активная пара. Переключить режим можно в настройках."
      : "Free-версия: одновременно доступна одна активная пара.",
  };
}

function hostedProStatus(): LicenseStatus {
  return {
    edition: "pro",
    hostedSite: true,
    status: "active",
    licensed: true,
    canStartNewEntries: true,
    maxActivePairs: 66,
    paidUntil: null,
    telegramId: null,
    username: "",
    installationId: null,
    deviceName: null,
    activatedAt: null,
    lastCheckAt: null,
    lastSuccessfulCheckAt: null,
    lastCheckError: null,
    manageUrl: "/settings",
    serviceUrl: serviceUrl(),
    message: "PRO-режим сайта включён в настройках: доступны все 66 пар одновременно.",
  };
}

function evaluatePro(): LicenseStatus {
  const state = loadOrInitInstallation();
  const base: LicenseStatus = {
    edition: "pro",
    hostedSite: false,
    status: "unlicensed",
    licensed: false,
    canStartNewEntries: false,
    maxActivePairs: 0,
    paidUntil: null,
    telegramId: null,
    username: "",
    installationId: state.installation_id,
    deviceName: state.device_name || null,
    activatedAt: state.activated_at || null,
    lastCheckAt: state.last_check_at || null,
    lastSuccessfulCheckAt: state.last_success_at || null,
    lastCheckError: state.last_check_error || null,
    manageUrl: MANAGE_URL,
    serviceUrl: serviceUrl(),
    message: null,
  };

  if (!state.token || !state.payload) {
    if (state.revoked_at) {
      return {
        ...base,
        status: "revoked",
        message:
          "Лицензия PRO отвязана от этой установки. Получите новый код активации в кабинете /pro и активируйте его.",
      };
    }
    return {
      ...base,
      status: "unlicensed",
      message:
        "PRO-версия не активирована. Получите код активации в кабинете /pro и введите его в панели «Лицензия».",
    };
  }

  const payload = verifyLicenseToken(state.token, state.installation_id);
  if (!payload) {
    return {
      ...base,
      status: "invalid",
      message:
        "Файл лицензии повреждён или подпись не совпадает. Активируйте PRO заново новым кодом из /pro.",
    };
  }

  const paidUntil = payload.paid_until;
  const paidUntilMs = Date.parse(paidUntil);
  const activeBase = {
    ...base,
    paidUntil,
    telegramId: Number.isFinite(Number(payload.sub)) ? Number(payload.sub) : null,
    username: String(payload.username || ""),
    maxActivePairs: Math.max(1, Math.min(66, Math.trunc(Number(payload.max_active_pairs) || 66))),
  };

  if (state.revoked_at) {
    return {
      ...activeBase,
      status: "revoked",
      maxActivePairs: 0,
      message:
        "Установка отвязана в кабинете /pro. Новые входы и запуск пар заблокированы; управление открытыми позициями, Stop/Kill, закрытие и TP/SL продолжают работать.",
    };
  }

  if (state.server_payment_required || paidUntilMs <= Date.now()) {
    return {
      ...activeBase,
      status: "expired",
      licensed: false,
      canStartNewEntries: false,
      maxActivePairs: 0,
      message:
        "Срок лицензии PRO истёк. Новые входы и запуск пар заблокированы; открытые позиции, Stop/Kill, закрытие и TP/SL продолжают работать. Продлите доступ в /pro.",
    };
  }

  return {
    ...activeBase,
    status: "active",
    licensed: true,
    canStartNewEntries: true,
    message: `Лицензия PRO активна до ${paidUntil}. Доступно пар одновременно: ${activeBase.maxActivePairs}.`,
  };
}

export function licenseStatus(): LicenseStatus {
  if (SITE_ADMIN_MODE) {
    return getSiteMode() === "pro" ? hostedProStatus() : freeStatus(true);
  }
  if (APP_EDITION !== "pro") return freeStatus();
  return evaluatePro();
}

export function canOpenNewEntries(): boolean {
  return licenseStatus().canStartNewEntries;
}

export function licenseBlockMessage(status: LicenseStatus = licenseStatus()): string {
  if (status.edition === "free") {
    return "В бесплатной версии работает только одна активная пара.";
  }
  return status.message || "Лицензия PRO не активна. Активируйте или продлите её в /pro.";
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
): Promise<{ status: number; data: any }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    let data: any = null;
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
    return { status: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function savePayload(state: StoredLicense, token: string, payload: LicensePayload): void {
  state.token = token;
  state.payload = payload;
  state.revoked_at = undefined;
  state.revoked_reason = undefined;
  state.server_payment_required = false;
  state.last_check_error = null;
}

export async function activateLicenseCode(codeRaw: string): Promise<LicenseStatus> {
  if (APP_EDITION !== "pro") {
    throw new Error(
      "Это Free-версия. PRO-версия с доступом ко всем 66 парам доступна на ai-chart.duckdns.org/pro.",
    );
  }
  const code = String(codeRaw || "").trim();
  if (!code) throw new Error("Введите код активации из кабинета /pro.");
  const state = loadOrInitInstallation();
  state.device_name = state.device_name || deviceName();
  let res: { status: number; data: any };
  try {
    res = await postJson(`${serviceUrl()}/license/activate`, {
      code,
      installation_id: state.installation_id,
      device_name: state.device_name,
      app_version: appVersion(),
    });
  } catch (e: any) {
    const err =
      e?.name === "AbortError"
        ? "Сервис лицензий не ответил вовремя. Проверьте интернет и повторите."
        : "Не удалось связаться с сервисом лицензий. Проверьте интернет и повторите.";
    state.last_check_error = err;
    state.last_check_at = new Date().toISOString();
    writeStored(state);
    throw new Error(err);
  }
  if (res.status < 200 || res.status >= 300 || !res.data?.token) {
    const message =
      (typeof res.data?.message === "string" && res.data.message) ||
      (typeof res.data?.error === "string" && res.data.error) ||
      `Сервис лицензий отклонил активацию (HTTP ${res.status}).`;
    state.last_check_error = message;
    state.last_check_at = new Date().toISOString();
    writeStored(state);
    throw new Error(message);
  }
  const token = String(res.data.token);
  const payload = verifyLicenseToken(token, state.installation_id);
  if (!payload) {
    const message = "Сервер вернул токен лицензии с некорректной подписью.";
    state.last_check_error = message;
    writeStored(state);
    throw new Error(message);
  }
  const now = new Date().toISOString();
  savePayload(state, token, payload);
  state.activated_at = now;
  state.last_success_at = now;
  state.last_check_at = now;
  writeStored(state);
  return licenseStatus();
}

let checkInFlight: Promise<LicenseStatus> | null = null;

export async function checkLicenseOnline(): Promise<LicenseStatus> {
  if (APP_EDITION !== "pro") return licenseStatus();
  if (checkInFlight) return checkInFlight;
  checkInFlight = (async () => {
    const state = loadOrInitInstallation();
    if (!state.token) return licenseStatus();
    const now = new Date().toISOString();
    state.last_check_at = now;
    let res: { status: number; data: any };
    try {
      res = await postJson(`${serviceUrl()}/license/check`, {
        installation_id: state.installation_id,
        token: state.token,
        app_version: appVersion(),
      });
    } catch (e: any) {
      state.last_check_error =
        e?.name === "AbortError"
          ? "Сервис лицензий не ответил вовремя."
          : "Нет связи с сервисом лицензий — используется локальная подписанная лицензия.";
      writeStored(state);
      return licenseStatus();
    }
    if (res.status >= 200 && res.status < 300 && res.data?.token) {
      const token = String(res.data.token);
      const payload = verifyLicenseToken(token, state.installation_id);
      if (payload) {
        savePayload(state, token, payload);
        state.last_success_at = now;
        state.last_check_at = now;
        writeStored(state);
        return licenseStatus();
      }
      state.last_check_error = "Сервер вернул токен с некорректной подписью.";
      writeStored(state);
      return licenseStatus();
    }
    const errCode = String(res.data?.error || "");
    const message =
      (typeof res.data?.message === "string" && res.data.message) ||
      errCode ||
      `HTTP ${res.status}`;
    state.last_check_error = message;
    if (errCode === "payment_required") {
      state.server_payment_required = true;
    } else if (
      errCode === "installation_revoked" ||
      errCode === "installation_not_found" ||
      errCode === "invalid_token" ||
      errCode === "invalid_installation_id"
    ) {
      state.revoked_at = now;
      state.revoked_reason = errCode;
      state.server_payment_required = false;
    }
    writeStored(state);
    return licenseStatus();
  })();
  try {
    return await checkInFlight;
  } finally {
    checkInFlight = null;
  }
}

export function startLicenseMonitor(): () => void {
  if (SITE_ADMIN_MODE) {
    const s = licenseStatus();
    console.log(
      `[license] hostedSite=true edition=${s.edition} maxActivePairs=${s.maxActivePairs} (managed in /settings)`,
    );
    return () => {};
  }
  if (APP_EDITION !== "pro") {
    const s = licenseStatus();
    console.log(`[license] edition=${s.edition} maxActivePairs=${s.maxActivePairs}`);
    return () => {};
  }
  const tick = () => {
    void checkLicenseOnline()
      .then((s) => {
        if (s.lastCheckError && s.status === "active") {
          console.warn(`[license] online check warning: ${s.lastCheckError}`);
        }
      })
      .catch((e) => console.warn(`[license] online check failed: ${String(e)}`));
  };
  const s0 = licenseStatus();
  console.log(
    `[license] edition=${s0.edition} status=${s0.status} maxActivePairs=${s0.maxActivePairs} ` +
      `installation=${s0.installationId || "-"}`,
  );
  tick();
  const timer = setInterval(tick, checkIntervalSec() * 1000);
  if (typeof timer.unref === "function") timer.unref();
  return () => clearInterval(timer);
}
