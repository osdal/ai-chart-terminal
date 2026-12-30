import crypto from "crypto";
import fs from "fs";
import path from "path";
import { PROJECT_ROOT, BOT_ENV } from "../botPaths";

/**
 * Настройки ключей в .env.<BOT_ENV>.
 *
 * Файл смонтирован в контейнер как отдельный bind-mount, поэтому пишем его
 * на месте (без rename поверх файла — иначе EBUSY). Остальные строки и
 * комментарии сохраняются, значения в API всегда маскируются.
 *
 * AI-ключи (Gemini/Groq/OpenRouter free/paid) общие для live и testnet:
 * сохраняем/удаляем их в обоих .env.* и читаем из файлов, чтобы второй
 * контейнер видел изменение сразу, без перезапуска и без дублирования ключей.
 */

export const AI_FIELD_ENV = {
  gemini: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  openrouter_free: "OPENROUTER_API_KEY",
  openrouter_paid: "PAID_AI_OPENROUTER_API_KEY",
} as const;

export type AiSettingField = keyof typeof AI_FIELD_ENV;

export const PAID_AI_DEFAULT_MODEL = "google/gemini-2.5-flash";

/** Окружения, между которыми общие AI-ключи. */
export const SHARED_AI_ENVS = ["live", "testnet"] as const;

function envNameOf(env?: string): string {
  return String(env || BOT_ENV).trim().toLowerCase() || BOT_ENV;
}

export function envFilePathForEnv(env: string): string {
  const name = envNameOf(env);
  const dir = String(process.env.SETTINGS_ENV_DIR || "").trim();
  if (dir) return path.join(dir, `.env.${name}`);
  const explicitFile = String(process.env.SETTINGS_ENV_FILE || "").trim();
  if (explicitFile) {
    if (name === envNameOf(BOT_ENV)) return explicitFile;
    // В тестах/изолированном запуске второй env-файл — сосед текущего,
    // чтобы не трогать реальный .env.<другое окружение> в корне проекта.
    return path.join(path.dirname(explicitFile), `.env.${name}`);
  }
  return path.join(PROJECT_ROOT, `.env.${name}`);
}

export function envFilePath(): string {
  return envFilePathForEnv(BOT_ENV);
}

export function isRealValue(value: string | undefined | null): boolean {
  const v = String(value ?? "").trim();
  if (!v) return false;
  return !/^YOUR_|_HERE$/i.test(v);
}

export function maskSecret(value: string | undefined | null): string | null {
  if (!isRealValue(value)) return null;
  const v = String(value).trim();
  return v.length <= 4 ? "••••" : `…${v.slice(-4)}`;
}

function currentValue(envName: string): string {
  return String(process.env[envName] ?? "").trim();
}

export function readEnvFileEntry(
  file: string,
  name: string,
): { present: boolean; value: string } {
  try {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith(`${name}=`)) {
        let value = line.slice(name.length + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        return { present: true, value };
      }
    }
  } catch {
    /* файла нет */
  }
  return { present: false, value: "" };
}

export function readEnvFileValue(file: string, name: string): string {
  return readEnvFileEntry(file, name).value;
}

function readEnvLines(file: string = envFilePath()): string[] {
  try {
    return fs.readFileSync(file, "utf8").split(/\r?\n/);
  } catch {
    return [];
  }
}

function writeEnvLines(lines: string[], file: string = envFilePath()): void {
  const content = lines.join("\n");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content.endsWith("\n") ? content : `${content}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* не критично на Windows */
  }
}

/**
 * Обновляет/очищает переменные в конкретном env-файле. process.env меняется
 * только при updateProcessEnv=true (для live-стека это позволяет писать
 * testnet-ключи, не затрагивая рабочие ключи live-процесса).
 */
export function updateEnvFileValues(
  file: string,
  updates: Record<string, string>,
  opts: { updateProcessEnv?: boolean } = {},
): void {
  const lines = readEnvLines(file);
  for (const [name, rawValue] of Object.entries(updates)) {
    const value = String(rawValue ?? "").trim();
    const line = `${name}=${value}`;
    const idx = lines.findIndex((l) => l.startsWith(`${name}=`));
    if (idx >= 0) lines[idx] = line;
    else lines.push(line);
  }
  writeEnvLines(lines, file);
  if (opts.updateProcessEnv) {
    for (const [name, rawValue] of Object.entries(updates)) {
      const value = String(rawValue ?? "").trim();
      if (value) process.env[name] = value;
      else delete process.env[name];
    }
  }
}

/**
 * Обновляет/очищает перечисленные переменные в .env.<BOT_ENV> и в process.env.
 * Пустая строка означает «удалить ключ» (строка остаётся с пустым значением).
 */
export function updateEnvValues(updates: Record<string, string>): void {
  updateEnvFileValues(envFilePath(), updates, { updateProcessEnv: true });
}

export function updateEnvValuesForEnv(env: string, updates: Record<string, string>): void {
  const name = envNameOf(env);
  updateEnvFileValues(envFilePathForEnv(name), updates, {
    updateProcessEnv: name === envNameOf(BOT_ENV),
  });
}

/**
 * Сохраняет/очищает AI-переменную сразу в .env.live и .env.testnet.
 * process.env обновляется только у текущего окружения; второй контейнер
 * подхватит значение из файла при следующем чтении (см. sharedAiEnvValue).
 * Отсутствующий файл другого окружения не создаём, чтобы не получить
 * неполный .env.testnet без BOT_ENV/Binance-ключей.
 */
export function updateSharedAiEnvValue(envName: string, rawValue: string): void {
  const updates = { [envName]: String(rawValue ?? "").trim() };
  const current = envNameOf(BOT_ENV);
  let currentUpdated = false;
  for (const env of SHARED_AI_ENVS) {
    const isCurrent = env === current;
    const file = envFilePathForEnv(env);
    if (!isCurrent && !fs.existsSync(file)) continue;
    updateEnvFileValues(file, updates, { updateProcessEnv: isCurrent });
    if (isCurrent) currentUpdated = true;
  }
  if (!currentUpdated) updateEnvValues(updates);
}

/**
 * Значение AI-переменной из env-файлов (общих для live и testnet).
 * Сначала текущее окружение, затем соседнее; пустое значение в файле
 * считается удалением ключа и перекрывает устаревший process.env.
 * process.env используется только если переменной нет ни в одном файле.
 */
export function sharedAiEnvValue(envName: string): string {
  const current = envNameOf(BOT_ENV);
  const order = [current, ...SHARED_AI_ENVS.filter((e) => e !== current)];
  let sawEntry = false;
  for (const env of order) {
    const entry = readEnvFileEntry(envFilePathForEnv(env), envName);
    if (!entry.present) continue;
    sawEntry = true;
    if (isRealValue(entry.value)) return entry.value.trim();
  }
  if (sawEntry) return "";
  return currentValue(envName);
}

export interface MaskedField {
  configured: boolean;
  mask: string | null;
}

export function maskedField(envName: string): MaskedField {
  const value = currentValue(envName);
  const configured = isRealValue(value);
  return { configured, mask: configured ? maskSecret(value) : null };
}

export function maskedSharedAiField(envName: string): MaskedField {
  const value = sharedAiEnvValue(envName);
  const configured = isRealValue(value);
  return { configured, mask: configured ? maskSecret(value) : null };
}

export function maskedFieldInEnv(env: string, envName: string): MaskedField {
  const value = readEnvFileValue(envFilePathForEnv(env), envName);
  const configured = isRealValue(value);
  return { configured, mask: configured ? maskSecret(value) : null };
}

export interface BinanceSettingsView {
  apiKey: MaskedField;
  apiSecret: MaskedField;
  keysChanged: boolean;
  env: string;
  envFile: string;
  testnet: boolean;
}

export interface BinanceEnvironmentsView {
  live: BinanceSettingsView;
  testnet: BinanceSettingsView;
}

export interface AiSettingsView {
  gemini: MaskedField;
  groq: MaskedField;
  openrouter: MaskedField;
}

export interface PaidAiSettingsView {
  openrouterKey: MaskedField;
  defaultModel: string;
}

export interface AppSettingsView {
  binance: BinanceSettingsView;
  binanceEnvs: BinanceEnvironmentsView;
  freeAi: AiSettingsView;
  paidAi: PaidAiSettingsView;
}

// Флаги «ключи Binance обновлены в этом процессе API, но запущенные боты
// могли стартовать со старыми» — по одному на окружение, живут до рестарта.
const binanceKeysChangedByEnv = new Set<string>();
export function markBinanceKeysChanged(env: string = BOT_ENV): void {
  binanceKeysChangedByEnv.add(String(env || BOT_ENV).trim().toLowerCase() || BOT_ENV);
}
export function isBinanceKeysChanged(env: string = BOT_ENV): boolean {
  return binanceKeysChangedByEnv.has(String(env || BOT_ENV).trim().toLowerCase() || BOT_ENV);
}
export function clearBinanceKeysChanged(env?: string): void {
  if (env) binanceKeysChangedByEnv.delete(String(env).trim().toLowerCase());
  else binanceKeysChangedByEnv.clear();
}

export function binanceSettingsViewForEnv(env: string): BinanceSettingsView {
  const name = String(env || BOT_ENV).trim().toLowerCase() || BOT_ENV;
  return {
    apiKey: maskedFieldInEnv(name, "BINANCE_API_KEY"),
    apiSecret: maskedFieldInEnv(name, "BINANCE_API_SECRET"),
    keysChanged: isBinanceKeysChanged(name),
    env: name,
    envFile: `.env.${name}`,
    testnet: name === "testnet",
  };
}

export function binanceEnvironmentsView(): BinanceEnvironmentsView {
  return {
    live: binanceSettingsViewForEnv("live"),
    testnet: binanceSettingsViewForEnv("testnet"),
  };
}

export function appSettingsView(): AppSettingsView {
  const binanceEnvs = binanceEnvironmentsView();
  const current = BOT_ENV === "testnet" ? binanceEnvs.testnet : binanceEnvs.live;
  return {
    binance: current,
    binanceEnvs,
    freeAi: {
      gemini: maskedSharedAiField(AI_FIELD_ENV.gemini),
      groq: maskedSharedAiField(AI_FIELD_ENV.groq),
      openrouter: maskedSharedAiField(AI_FIELD_ENV.openrouter_free),
    },
    paidAi: {
      openrouterKey: maskedSharedAiField(AI_FIELD_ENV.openrouter_paid),
      defaultModel: PAID_AI_DEFAULT_MODEL,
    },
  };
}

export function validApiKey(value: string): boolean {
  return /^[A-Za-z0-9._\-]{8,512}$/.test(value);
}

export function validModel(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:\/@+\-]{1,199}$/.test(value);
}

export function redactSecrets(text: string): string {
  // Страховка для сообщений об ошибках: не даём ключам попасть в лог/ответ.
  return String(text)
    .replace(/(sk-or-v1-)[A-Za-z0-9_-]+/g, "$1***")
    .replace(/(AIza)[A-Za-z0-9_-]{12,}/g, "$1***")
    .replace(/(gsk_)[A-Za-z0-9_-]{12,}/g, "$1***");
}

export function digestSecret(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}
