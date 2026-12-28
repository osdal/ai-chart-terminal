import fs from "fs";
import path from "path";
import { PROJECT_ROOT } from "../botPaths";

/**
 * Версия приложения хранится в файле VERSION в корне установки (его пишет
 * сборка архива). Для старых сборок без файла остаётся fallback на APP_VERSION.
 */
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;

export function versionFilePath(): string {
  return process.env.APP_VERSION_FILE || path.join(PROJECT_ROOT, "VERSION");
}

export function currentAppVersion(): string {
  try {
    const raw = fs.readFileSync(versionFilePath(), "utf8").trim();
    if (VERSION_RE.test(raw)) return raw;
  } catch {
    /* файла нет — fallback ниже */
  }
  const env = String(process.env.APP_VERSION ?? "").trim();
  if (VERSION_RE.test(env)) return env;
  return "1.0.0";
}

function versionSegments(value: string): Array<number | string> {
  return String(value || "")
    .trim()
    .replace(/^v/i, "")
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((part) => (/^\d+$/.test(part) ? Number(part) : part.toLowerCase()));
}

/** Сравнение версий: >0 если a новее b, <0 если старше, 0 если равны. */
export function compareVersions(a: string, b: string): number {
  const left = versionSegments(a);
  const right = versionSegments(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const x = left[i];
    const y = right[i];
    if (x === undefined && y === undefined) return 0;
    if (x === undefined) return typeof y === "number" ? (y === 0 ? 0 : -1) : -1;
    if (y === undefined) return typeof x === "number" ? (x === 0 ? 0 : 1) : 1;
    if (typeof x === "number" && typeof y === "number") {
      if (x !== y) return x < y ? -1 : 1;
    } else {
      const xs = String(x);
      const ys = String(y);
      if (xs !== ys) return xs < ys ? -1 : 1;
    }
  }
  return 0;
}

export function isNewerVersion(latest: string, current: string): boolean {
  if (!latest || !current) return false;
  return compareVersions(latest, current) > 0;
}
