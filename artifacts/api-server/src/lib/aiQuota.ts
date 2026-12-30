import fs from "fs";
import path from "path";
import { PROJECT_ROOT, BOT_ENV } from "../botPaths";
import { licenseStatus, type LicenseStatus } from "./license";

/**
 * Квота автоматического ИИ на «бесплатных» провайдерах (Gemini / Groq /
 * OpenRouter-free): 10 использований за каждый оплаченный $1 доната
 * (1 USDT = 1 день, сумма берётся из подписанной лицензии paid_days_total).
 *
 * Счётчик локальный — data/ai_free_usage_<env>.json (клиент может сбросить
 * его вручную; это осознанное упрощение). Списывается только успешный ответ
 * провайдера. На владельческом сайте в PRO-режиме квота безлимитная.
 */

export const FREE_AI_USES_PER_DOLLAR = 10;

export interface AiQuotaInfo {
  /** Автоматический AI-разбор доступен (активный PRO / PRO-режим сайта). */
  automaticAvailable: boolean;
  /** Квота бесплатных провайдеров не ограничена (PRO-режим сайта). */
  unlimited: boolean;
  /** Общий лимит бесплатных использований (limit = оплаченные дни × 10). */
  limit: number;
  used: number;
  remaining: number;
}

interface StoredUsage {
  installation_id?: string | null;
  used?: number;
  updated_at?: string;
}

export function aiFreeUsageFilePath(): string {
  const explicit = String(process.env.AI_FREE_USAGE_FILE || "").trim();
  if (explicit) return path.isAbsolute(explicit) ? explicit : path.join(PROJECT_ROOT, explicit);
  const dir = String(process.env.AI_FREE_USAGE_DIR || "").trim();
  const baseDir = dir
    ? (path.isAbsolute(dir) ? dir : path.join(PROJECT_ROOT, dir))
    : path.join(PROJECT_ROOT, "data");
  return path.join(baseDir, `ai_free_usage_${BOT_ENV}.json`);
}

function readUsageFile(): StoredUsage {
  try {
    const raw = JSON.parse(fs.readFileSync(aiFreeUsageFilePath(), "utf8")) as StoredUsage;
    if (raw && typeof raw === "object") return raw;
  } catch {
    /* файла нет или он повреждён — считаем 0 использований */
  }
  return {};
}

function sanitizeUsed(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.trunc(n);
}

function writeUsageFile(installationId: string | null, used: number): void {
  const file = aiFreeUsageFilePath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const payload: StoredUsage = {
      installation_id: installationId,
      used: Math.max(0, Math.trunc(used)),
      updated_at: new Date().toISOString(),
    };
    fs.writeFileSync(file, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* не критично на Windows */
    }
  } catch {
    /* не удалось записать счётчик — не ломаем запрос */
  }
}

function proAvailable(lic: LicenseStatus): boolean {
  return lic.edition === "pro" && lic.licensed && lic.canStartNewEntries;
}

function unlimitedQuota(): AiQuotaInfo {
  return { automaticAvailable: true, unlimited: true, limit: 0, used: 0, remaining: 0 };
}

/** Квота free-AI для переданного статуса лицензии (без глобального состояния). */
export function aiQuotaForLicense(lic: LicenseStatus): AiQuotaInfo {
  if (!proAvailable(lic)) {
    return { automaticAvailable: false, unlimited: false, limit: 0, used: 0, remaining: 0 };
  }
  // Владельческий сайт в PRO-режиме: донатов/лицензии нет — free-AI без квоты.
  if (lic.hostedSite || lic.demo) return unlimitedQuota();

  const limit =
    Math.max(0, Math.trunc(Number(lic.paidDaysTotal) || 0)) * FREE_AI_USES_PER_DOLLAR;
  const stored = readUsageFile();
  const storedInstall =
    typeof stored.installation_id === "string" && stored.installation_id
      ? stored.installation_id
      : null;
  const currentInstall = lic.installationId || null;
  // Счётчик привязан к установке: при другой установке начинаем с нуля.
  const used =
    storedInstall && currentInstall && storedInstall !== currentInstall
      ? 0
      : sanitizeUsed(stored.used);
  return {
    automaticAvailable: true,
    unlimited: false,
    limit,
    used,
    remaining: Math.max(0, limit - used),
  };
}

export function aiFreeQuotaInfo(): AiQuotaInfo {
  return aiQuotaForLicense(licenseStatus());
}

/** Списывает одно успешное использование бесплатного ИИ для данного статуса. */
export function consumeAiFreeUseFor(lic: LicenseStatus): AiQuotaInfo {
  const before = aiQuotaForLicense(lic);
  if (!before.automaticAvailable || before.unlimited) return before;
  if (before.remaining <= 0) return before;
  const nextUsed = before.used + 1;
  writeUsageFile(lic.installationId || null, nextUsed);
  return {
    ...before,
    used: nextUsed,
    remaining: Math.max(0, before.limit - nextUsed),
  };
}

/** Списывает одно успешное использование бесплатного ИИ. */
export function consumeAiFreeUse(): AiQuotaInfo {
  return consumeAiFreeUseFor(licenseStatus());
}
