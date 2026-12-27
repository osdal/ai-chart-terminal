import fs from "fs";
import path from "path";
import { PROJECT_ROOT, BOT_ENV } from "../botPaths";
import { SITE_ADMIN_MODE } from "../edition";

/**
 * Режим владельческого сайта: Free/PRO переключается вручную в /settings.
 * В клиентских сборках SITE_ADMIN_MODE=false, поэтому этот файл не влияет
 * на лицензирование локальной версии.
 */
export type SiteEdition = "free" | "pro";

export function hostedSiteModeAvailable(): boolean {
  return SITE_ADMIN_MODE;
}

function siteModeFile(): string {
  return (
    process.env.SITE_MODE_FILE ||
    path.join(PROJECT_ROOT, "data", `site_mode_${BOT_ENV}.json`)
  );
}

export function getSiteMode(): SiteEdition {
  if (!SITE_ADMIN_MODE) return "free";
  try {
    const raw = JSON.parse(fs.readFileSync(siteModeFile(), "utf8")) as { mode?: unknown };
    return raw?.mode === "pro" ? "pro" : "free";
  } catch {
    return "free";
  }
}

export function setSiteMode(mode: SiteEdition): SiteEdition {
  if (!SITE_ADMIN_MODE) {
    throw new Error("Переключение режима доступно только на сайте.");
  }
  const normalized: SiteEdition = mode === "pro" ? "pro" : "free";
  const file = siteModeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify(
      { mode: normalized, updated_at: new Date().toISOString() },
      null,
      2,
    ) + "\n",
    { encoding: "utf8", mode: 0o600 },
  );
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* не критично на Windows */
  }
  return normalized;
}
