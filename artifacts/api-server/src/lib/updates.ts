import crypto from "crypto";
import fs from "fs";
import path from "path";
import { db, botsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { PROJECT_ROOT, BOT_ENV, botKeyOf } from "../botPaths";
import { SITE_ADMIN_MODE } from "../edition";
import { currentAppVersion, isNewerVersion } from "./version";
import { tryFindAllBotPids } from "../routes/bots";

/**
 * Обновления локальной установки.
 *
 * Проверка: локальный API запрашивает публичный /updates/latest у
 * pro-billing и сравнивает версию с VERSION установки. Установку выполняет
 * хост-агент update_agent.py по файловому протоколу через data/ (в контейнере
 * нет Docker-сокета): API пишет data/update_request.json, агент — прогресс в
 * data/update_status.json и heartbeat в data/update_agent.json.
 *
 * Доступно всем локальным установкам, включая FREE. На владельческом сайте
 * (SITE_ADMIN_MODE=true) блок отключён.
 */

const DEFAULT_SERVICE_URL = "https://ai-chart.duckdns.org/pro-api";
const ACTIVE_INSTALL_STATES = new Set([
  "downloading",
  "verifying",
  "extracting",
  "backup",
  "building",
  "starting",
  "restarting_bots",
]);

export class UpdateError extends Error {
  status: number;
  code: string;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "UpdateError";
    this.code = code;
    this.status = status;
  }
}

export interface UpdateLatestInfo {
  version: string;
  builtAt: string | null;
  sha256: string;
  bytes: number;
  files: number;
  downloadPath: string;
  downloadUrl: string;
  licenseKeyId: string;
}

export interface AgentInfo {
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
  restart_bots?: string[];
  restarted_bots?: string[];
  failed_bots?: Array<{ symbol: string; error?: string }>;
  [key: string]: unknown;
}

export interface UpdatesStatus {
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
  agent: AgentInfo;
  install: UpdateInstallStatus;
  installInProgress: boolean;
}

let latestInfo: UpdateLatestInfo | null = null;
let lastCheckAt: string | null = null;
let lastAttemptAt: string | null = null;
let lastCheckError: string | null = null;
let checking = false;
let checkPromise: Promise<UpdateLatestInfo> | null = null;

function envNumber(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name]);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function checkIntervalSec(): number {
  return envNumber("UPDATE_CHECK_INTERVAL_SEC", 6 * 3600, 60, 7 * 24 * 3600);
}

function statusRecheckMinSec(): number {
  return envNumber("UPDATE_STATUS_RECHECK_SEC", 300, 30, 24 * 3600);
}

function heartbeatStaleMs(): number {
  return envNumber("UPDATE_AGENT_STALE_SEC", 45, 10, 600) * 1000;
}

export function updateDataDir(): string {
  return String(process.env.UPDATES_DATA_DIR || "").trim() || path.join(PROJECT_ROOT, "data");
}

export function updateRequestFile(): string {
  return path.join(updateDataDir(), "update_request.json");
}

export function updateStatusFile(): string {
  return path.join(updateDataDir(), "update_status.json");
}

export function updateAgentFile(): string {
  return path.join(updateDataDir(), "update_agent.json");
}

export function updateServiceBaseUrl(): string {
  const raw = String(
    process.env.UPDATE_API_URL ||
      process.env.PRO_BILLING_API_URL ||
      DEFAULT_SERVICE_URL,
  ).trim();
  return raw.replace(/\/+$/, "");
}

/** Куда скачивать архив: /download/... относительно сайта (а не /pro-api). */
export function resolveDownloadUrl(
  downloadPath: string,
  baseUrl: string = updateServiceBaseUrl(),
): string {
  const ref = String(downloadPath || "").trim();
  if (/^https?:\/\//i.test(ref)) return ref;
  const suffix = ref || "/download/ai-chart-terminal.zip";
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new UpdateError(
      "invalid_update_service_url",
      `Некорректный URL сервиса обновлений: ${baseUrl}`,
      500,
    );
  }
  let basePath = base.pathname.replace(/\/+$/, "");
  if (basePath.endsWith("/pro-api")) {
    basePath = basePath.slice(0, -"/pro-api".length);
  }
  base.pathname = `${basePath}${suffix.startsWith("/") ? "" : "/"}${suffix}`;
  base.search = "";
  base.hash = "";
  return base.toString();
}

function readJsonFile<T>(file: string): T | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as T;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeJsonAtomic(file: string, data: unknown, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", {
    encoding: "utf8",
    mode,
  });
  try {
    fs.chmodSync(tmp, mode);
  } catch {
    /* не критично на Windows */
  }
  fs.renameSync(tmp, file);
}

function defaultInstallStatus(): UpdateInstallStatus {
  return {
    state: "idle",
    request_id: null,
    progress: 0,
    message: "",
    error: null,
  };
}

export function readInstallStatus(): UpdateInstallStatus {
  const raw = readJsonFile<Record<string, unknown>>(updateStatusFile());
  if (!raw) return defaultInstallStatus();
  const state = typeof raw.state === "string" && raw.state.trim() ? raw.state.trim() : "idle";
  const progressRaw = Number(raw.progress);
  const progress = Number.isFinite(progressRaw)
    ? Math.max(0, Math.min(100, Math.trunc(progressRaw)))
    : 0;
  return {
    ...raw,
    state,
    request_id: typeof raw.request_id === "string" ? raw.request_id : null,
    progress,
    message: typeof raw.message === "string" ? raw.message : "",
    error: typeof raw.error === "string" ? raw.error : null,
  };
}

export function isInstallInProgress(status: UpdateInstallStatus = readInstallStatus()): boolean {
  return ACTIVE_INSTALL_STATES.has(String(status.state || "").toLowerCase());
}

export function getAgentInfo(now = Date.now()): AgentInfo {
  const raw = readJsonFile<Record<string, unknown>>(updateAgentFile());
  if (!raw) {
    return { alive: false, heartbeatAt: null, pid: null, startedAt: null, version: null };
  }
  const heartbeatRaw = raw.heartbeat_at;
  const heartbeatAt = typeof heartbeatRaw === "string" ? heartbeatRaw : null;
  const ts = heartbeatAt ? Date.parse(heartbeatAt) : NaN;
  const alive = Number.isFinite(ts) && now - ts <= heartbeatStaleMs() && now - ts >= -60_000;
  const pid = Number.isFinite(Number(raw.pid)) && Number(raw.pid) > 0 ? Math.trunc(Number(raw.pid)) : null;
  return {
    alive,
    heartbeatAt,
    pid,
    startedAt: typeof raw.started_at === "string" ? raw.started_at : null,
    version: typeof raw.version === "string" ? raw.version : null,
  };
}

async function fetchLatestFromService(): Promise<UpdateLatestInfo> {
  const base = updateServiceBaseUrl();
  const url = `${base}/updates/latest`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const r = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!r.ok) {
      let detail = "";
      try {
        const body = (await r.json()) as { message?: string; error?: string };
        detail = body?.message || body?.error || "";
      } catch {
        /* тело не JSON */
      }
      throw new Error(
        `Сервис обновлений ответил ${r.status}${detail ? `: ${detail}` : ""}`,
      );
    }
    const data = (await r.json()) as Record<string, any>;
    const version = String(data?.version ?? "").trim();
    if (!version) throw new Error("Сервис обновлений не вернул версию.");
    const archive = data?.archive && typeof data.archive === "object" ? data.archive : {};
    const sha256 = String(data?.sha256 ?? archive?.sha256 ?? "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error("Сервис обновлений не вернул корректный SHA-256 архива.");
    }
    const bytes = Number(data?.bytes ?? archive?.bytes ?? 0);
    if (!Number.isFinite(bytes) || bytes <= 0) {
      throw new Error("Сервис обновлений не вернул размер архива.");
    }
    const filesRaw = Number(data?.files ?? archive?.files ?? 0);
    const files = Number.isFinite(filesRaw) && filesRaw > 0 ? Math.trunc(filesRaw) : 0;
    const downloadPath = String(
      data?.download_path || "/download/ai-chart-terminal.zip",
    ).trim();
    return {
      version,
      builtAt: typeof data?.built_at === "string" ? data.built_at : null,
      sha256,
      bytes: Math.trunc(bytes),
      files,
      downloadPath,
      downloadUrl: resolveDownloadUrl(downloadPath, base),
      licenseKeyId: String(data?.license_key_id ?? ""),
    };
  } catch (e) {
    if ((e as { name?: string } | null)?.name === "AbortError") {
      throw new Error("Сервис обновлений не ответил вовремя.");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function checkForUpdates(): Promise<UpdateLatestInfo> {
  if (SITE_ADMIN_MODE) {
    return Promise.reject(
      new UpdateError("hosted_site", "Обновления недоступны на владельческом сайте.", 403),
    );
  }
  if (checkPromise) return checkPromise;
  checking = true;
  lastAttemptAt = new Date().toISOString();
  const p = fetchLatestFromService()
    .then((info) => {
      latestInfo = info;
      lastCheckAt = new Date().toISOString();
      lastCheckError = null;
      return info;
    })
    .catch((e) => {
      lastCheckError = e instanceof Error && e.message ? e.message : String(e);
      throw e;
    })
    .finally(() => {
      checking = false;
      checkPromise = null;
    });
  checkPromise = p;
  return p;
}

/** Тихая проверка в фоне: при старте, по таймеру и при открытии /settings. */
export function maybeCheckUpdatesInBackground(force = false): void {
  if (SITE_ADMIN_MODE || checking) return;
  const last = lastAttemptAt ? Date.parse(lastAttemptAt) : 0;
  if (!force && Number.isFinite(last) && Date.now() - last < statusRecheckMinSec() * 1000) {
    return;
  }
  void checkForUpdates().catch(() => {
    /* ошибка сохраняется в lastCheckError и отображается в статусе */
  });
}

export function startUpdateMonitor(): () => void {
  if (SITE_ADMIN_MODE) return () => {};
  const initial = setTimeout(() => {
    maybeCheckUpdatesInBackground(true);
  }, 5000);
  if (typeof initial.unref === "function") initial.unref();
  const timer = setInterval(() => {
    maybeCheckUpdatesInBackground(true);
  }, checkIntervalSec() * 1000);
  if (typeof timer.unref === "function") timer.unref();
  return () => {
    clearTimeout(initial);
    clearInterval(timer);
  };
}

export function getUpdatesStatus(): UpdatesStatus {
  const currentVersion = currentAppVersion();
  const install = readInstallStatus();
  const agent = getAgentInfo();
  const latest = latestInfo;
  const latestVersion = latest?.version ?? null;
  return {
    enabled: !SITE_ADMIN_MODE,
    hostedSite: SITE_ADMIN_MODE,
    currentVersion,
    latestVersion,
    latestBuiltAt: latest?.builtAt ?? null,
    latestSha256: latest?.sha256 ?? null,
    latestBytes: latest?.bytes ?? null,
    updateAvailable: Boolean(
      latestVersion && isNewerVersion(latestVersion, currentVersion),
    ),
    checking,
    lastCheckAt,
    lastAttemptAt,
    lastCheckError,
    agent,
    install,
    installInProgress: isInstallInProgress(install),
  };
}

export async function collectRunningBotSymbols(): Promise<string[]> {
  try {
    const rows = await db.select().from(botsTable);
    let pids: Map<string, number> | null = null;
    try {
      pids = await tryFindAllBotPids();
    } catch {
      pids = null;
    }
    if (pids) {
      return rows
        .filter((row) => pids!.has(botKeyOf(String(row.symbol), row.bot_key)))
        .map((row) => String(row.symbol).toUpperCase())
        .sort();
    }
    return rows
      .filter((row) => Boolean(row.is_running))
      .map((row) => String(row.symbol).toUpperCase())
      .sort();
  } catch {
    try {
      const rows = await db
        .select()
        .from(botsTable)
        .where(eq(botsTable.is_running, true));
      return rows.map((row) => String(row.symbol).toUpperCase()).sort();
    } catch {
      return [];
    }
  }
}

export async function beginUpdateInstall(): Promise<{
  ok: true;
  request_id: string;
  target_version: string;
  restart_bots: string[];
  agent_restart_hint: string;
}> {
  if (SITE_ADMIN_MODE) {
    throw new UpdateError(
      "hosted_site",
      "Обновления доступны только в локальной установке.",
      403,
    );
  }

  // Статус агента и текущее обновление берём до сетевой проверки, чтобы не
  // запускать второй запрос поверх идущего обновления.
  const currentInstall = readInstallStatus();
  if (isInstallInProgress(currentInstall)) {
    throw new UpdateError(
      "update_in_progress",
      "Обновление уже выполняется. Дождитесь завершения.",
      409,
    );
  }
  const pending = readJsonFile<Record<string, unknown>>(updateRequestFile());
  if (pending) {
    const requestedAt = typeof pending.requested_at === "string" ? Date.parse(pending.requested_at) : 0;
    if (Number.isFinite(requestedAt) && Date.now() - requestedAt < 120_000) {
      throw new UpdateError(
        "update_in_progress",
        "Запрос на обновление уже передан агенту. Дождитесь начала установки.",
        409,
      );
    }
  }

  const agent = getAgentInfo();
  if (!agent.alive) {
    throw new UpdateError(
      "agent_not_running",
      "Агент обновления не запущен. Запустите ./start.sh (Linux), start.bat (Windows) или команду python3 update_agent.py в папке установки.",
      503,
    );
  }

  let info: UpdateLatestInfo;
  try {
    info = await checkForUpdates();
  } catch (e) {
    if (e instanceof UpdateError) throw e;
    throw new UpdateError(
      "update_check_failed",
      e instanceof Error && e.message ? e.message : String(e),
      502,
    );
  }

  const currentVersion = currentAppVersion();
  if (!isNewerVersion(info.version, currentVersion)) {
    throw new UpdateError(
      "no_update",
      `Установлена последняя версия (${currentVersion}).`,
      409,
    );
  }

  const restartBots = await collectRunningBotSymbols();
  const requestId = crypto.randomUUID();
  const request = {
    id: requestId,
    requested_at: new Date().toISOString(),
    from_version: currentVersion,
    target_version: info.version,
    sha256: info.sha256,
    bytes: info.bytes,
    download_url: info.downloadUrl,
    restart_bots: restartBots,
    bot_env: BOT_ENV,
  };
  // data/ — bind-mount с хоста; файл должен быть читаем хост-агентом,
  // который может работать под обычным пользователем (не root контейнера).
  writeJsonAtomic(updateRequestFile(), request, 0o644);

  return {
    ok: true,
    request_id: requestId,
    target_version: info.version,
    restart_bots: restartBots,
    agent_restart_hint: "Запущенные боты будут автоматически возвращены после обновления.",
  };
}
