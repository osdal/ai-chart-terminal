import { logger } from "./logger";
import { licenseStatus } from "./license";
import { PAID_AI_DEFAULT_MODEL, sharedAiEnvValue } from "./settingsStore";
import {
  aiFreeQuotaInfo,
  consumeAiFreeUse,
  FREE_AI_USES_PER_DOLLAR,
  type AiQuotaInfo,
} from "./aiQuota";

/**
 * Автоматический AI-разбор графика для диалога ручного входа.
 *
 * Сервер получает от дашборда уже готовый PNG (data URL) и тот же промпт,
 * который используется в ручном сценарии, и пересылает их одному из
 * vision-провайдеров:
 *  - PRO OpenRouter: ключ PAID_AI_OPENROUTER_API_KEY из /settings, модель из
 *    запроса (по умолчанию google/gemini-2.5-flash), без квоты;
 *  - бесплатные (только PRO): Gemini / OpenRouter-free / Groq, ключи из
 *    /settings, квота 10 успешных использований за каждый $1 доната.
 * В FREE автоматический разбор запрещён (403): остаётся ручной сценарий.
 * Эндпоинт только возвращает текст ответа модели, а дашборд сам разбирает
 * JSON и подставляет поля формы. Ордер автоматически не отправляется.
 */
export type ManualAiProvider = "gemini" | "openrouter" | "groq" | "openrouter_paid";

export interface ManualAiInput {
  prompt: string;
  imageDataUrl: string;
  provider?: string;
  model?: string;
}

export interface ManualAiResult {
  provider: ManualAiProvider;
  model: string;
  text: string;
  /** Состояние квоты бесплатного ИИ после запроса (для отображения в UI). */
  quota: AiQuotaInfo;
}

export class ManualAiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ManualAiError";
    this.status = status;
  }
}

export const MANUAL_AI_FREE_PROVIDERS: ManualAiProvider[] = ["gemini", "openrouter", "groq"];
export const MANUAL_AI_PROVIDERS: ManualAiProvider[] = [
  ...MANUAL_AI_FREE_PROVIDERS,
  "openrouter_paid",
];
export const MANUAL_AI_PAID_MODEL_PRESETS = [
  PAID_AI_DEFAULT_MODEL,
  "google/gemini-2.5-pro",
  "openai/gpt-4o-mini",
  "openai/gpt-4.1-mini",
];
export const MANUAL_AI_MAX_PROMPT_CHARS = 30000;
export const MANUAL_AI_MAX_IMAGE_CHARS = 10 * 1024 * 1024;
export const MANUAL_AI_TIMEOUT_MS = 75000;

const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";

// Актуальная vision-модель Groq (Llama 4 Scout/Maverick отключены Groq
// 17.07.2026 и 09.03.2026 соответственно).
const GROQ_DEFAULT_MODEL = "qwen/qwen3.8-27b";
const GROQ_DEPRECATED_MODELS = new Set([
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "meta-llama/llama-4-maverick-17b-128e-instruct",
]);

export function isDeprecatedGroqModel(model: string): boolean {
  return GROQ_DEPRECATED_MODELS.has(String(model ?? "").trim().toLowerCase());
}

export function manualAiDefaultModel(provider: ManualAiProvider): string {
  if (provider === "gemini") {
    return (process.env.MANUAL_AI_GEMINI_MODEL || "gemini-flash-lite-latest").trim();
  }
  if (provider === "openrouter") {
    return (process.env.MANUAL_AI_OPENROUTER_MODEL || "google/gemma-3-27b-it:free").trim();
  }
  if (provider === "openrouter_paid") {
    return PAID_AI_DEFAULT_MODEL;
  }
  const configured = (process.env.MANUAL_AI_GROQ_MODEL || "").trim();
  return configured && !isDeprecatedGroqModel(configured) ? configured : GROQ_DEFAULT_MODEL;
}

function manualAiEnvKey(provider: ManualAiProvider): string {
  // Ключи общие для live и testnet и читаются из env-файлов на каждый вызов:
  // ключ, сохранённый в одном окружении, сразу виден и во втором контейнере.
  if (provider === "gemini") {
    return (sharedAiEnvValue("GEMINI_API_KEY") || sharedAiEnvValue("GOOGLE_API_KEY")).trim();
  }
  if (provider === "openrouter") {
    return sharedAiEnvValue("OPENROUTER_API_KEY").trim();
  }
  if (provider === "openrouter_paid") {
    return sharedAiEnvValue("PAID_AI_OPENROUTER_API_KEY").trim();
  }
  return sharedAiEnvValue("GROQ_API_KEY").trim();
}

/** Есть ли на сервере API-ключ для указанного vision-провайдера. */
export function manualAiProviderHasKey(provider: ManualAiProvider): boolean {
  return manualAiEnvKey(provider).length > 0;
}

/** Имя env-переменной ключа провайдера (для подсказок в UI/ошибках). */
export function manualAiKeyEnvName(provider: ManualAiProvider): string {
  if (provider === "gemini") return "GEMINI_API_KEY";
  if (provider === "openrouter") return "OPENROUTER_API_KEY";
  if (provider === "openrouter_paid") return "PAID_AI_OPENROUTER_API_KEY";
  return "GROQ_API_KEY";
}

export function manualAiPaidAvailable(): boolean {
  const lic = licenseStatus();
  return lic.edition === "pro" && lic.licensed && lic.canStartNewEntries;
}

/**
 * Состояние автоматического AI-разбора для диалога ручной заявки:
 * доступность, список провайдеров, квота бесплатных провайдеров.
 */
export function manualAiStatus() {
  const quota = aiFreeQuotaInfo();
  return {
    automaticAvailable: quota.automaticAvailable,
    freeAiLimitPerDollar: FREE_AI_USES_PER_DOLLAR,
    freeProviders: MANUAL_AI_FREE_PROVIDERS,
    paidProvider: "openrouter_paid" as ManualAiProvider,
    quota,
    paidModelPresets: MANUAL_AI_PAID_MODEL_PRESETS,
    paidDefaultModel: PAID_AI_DEFAULT_MODEL,
  };
}

function isManualAiProvider(v: string): v is ManualAiProvider {
  return (MANUAL_AI_PROVIDERS as string[]).includes(v);
}

/**
 * Провайдер из запроса, либо первый, для которого на сервере задан ключ
 * (gemini → openrouter → groq). Если ключей нет, возвращаем gemini, чтобы
 * ошибка была понятной и предлагала задать ключ в /settings.
 */
export function resolveManualAiProvider(requested?: string): ManualAiProvider {
  const raw = String(requested ?? "").trim().toLowerCase();
  if (raw) {
    if (!isManualAiProvider(raw)) {
      throw new ManualAiError(
        400,
        `Неизвестный провайдер "${raw}". Доступны: ${MANUAL_AI_PROVIDERS.join(", ")}.`,
      );
    }
    return raw;
  }
  for (const p of MANUAL_AI_FREE_PROVIDERS) {
    if (manualAiEnvKey(p)) return p;
  }
  return "gemini";
}

export function parseManualAiImageDataUrl(
  raw: string,
): { mimeType: string; base64: string; dataUrl: string } {
  const value = String(raw ?? "").trim();
  if (!value) {
    throw new ManualAiError(400, "image_data_url обязателен (PNG-скриншот графика в data URL).");
  }
  if (value.length > MANUAL_AI_MAX_IMAGE_CHARS) {
    throw new ManualAiError(413, "Скриншот слишком большой для AI-разбора (лимит ~10 МБ).");
  }
  const m = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(value);
  if (!m) {
    throw new ManualAiError(
      400,
      "image_data_url должен быть data URL вида data:image/png;base64,... (PNG/JPEG/WEBP).",
    );
  }
  const mimeType = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
  const base64 = m[2].replace(/\s+/g, "");
  if (!base64 || base64.length < 16) {
    throw new ManualAiError(400, "Пустые данные изображения в image_data_url.");
  }
  try {
    const buf = Buffer.from(base64, "base64");
    if (!buf.length) throw new Error("empty");
  } catch {
    throw new ManualAiError(400, "Некорректный base64 в image_data_url.");
  }
  return { mimeType, base64, dataUrl: `data:${mimeType};base64,${base64}` };
}

function providerErrorMessage(data: unknown, fallback: string): string {
  if (typeof data === "string") return data.slice(0, 800) || fallback;
  if (!data || typeof data !== "object") return fallback;
  const obj = data as Record<string, any>;
  const err = obj.error;
  if (typeof err === "string") return err.slice(0, 800);
  if (err && typeof err === "object") {
    const msg = err.message ?? err.detail ?? err.code;
    if (typeof msg === "string" && msg.trim()) return msg.trim().slice(0, 800);
  }
  if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim().slice(0, 800);
  if (typeof obj.detail === "string" && obj.detail.trim()) return obj.detail.trim().slice(0, 800);
  return fallback;
}

function friendlyProviderHttpError(
  provider: ManualAiProvider,
  status: number,
  detail: string,
): ManualAiError {
  const providerName = provider === "gemini"
    ? "Gemini"
    : provider === "openrouter"
      ? "OpenRouter"
      : provider === "openrouter_paid"
        ? "OpenRouter PRO"
        : "Groq";
  if (status === 429) {
    return new ManualAiError(
      429,
      `${providerName}: превышен лимит запросов (429). Повторите позже или выберите другого провайдера. ${detail}`.trim(),
    );
  }
  if (status === 401 || status === 403) {
    return new ManualAiError(
      401,
      `${providerName}: ключ API не принят (${status}). Проверьте ключ на странице /settings. ${detail}`.trim(),
    );
  }
  if (status === 404) {
    return new ManualAiError(
      400,
      `${providerName}: модель не найдена (404). Проверьте название модели. ${detail}`.trim(),
    );
  }
  return new ManualAiError(
    502,
    `${providerName}: ошибка API (${status}). ${detail}`.trim(),
  );
}

async function providerFetchJson(
  provider: ManualAiProvider,
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MANUAL_AI_TIMEOUT_MS);
  let resp: Response;
  try {
    resp = await fetchImpl(url, { ...init, signal: ctrl.signal });
  } catch (e: any) {
    if (e?.name === "AbortError" || ctrl.signal.aborted) {
      throw new ManualAiError(
        504,
        `${provider}: провайдер не ответил за ${Math.round(MANUAL_AI_TIMEOUT_MS / 1000)} с. Повторите попытку.`,
      );
    }
    throw new ManualAiError(
      502,
      `${provider}: не удалось связаться с провайдером (${e?.message || "network error"}).`,
    );
  } finally {
    clearTimeout(timer);
  }

  const rawText = await resp.text().catch(() => "");
  let data: unknown = rawText;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = rawText;
    }
  }
  if (!resp.ok) {
    const detail = providerErrorMessage(data, resp.statusText || "request failed");
    // Не логируем тело запроса/ключи, только статус и провайдера.
    logger.warn({ provider, status: resp.status }, "[manual-ai] provider request failed");
    throw friendlyProviderHttpError(provider, resp.status, detail);
  }
  return data;
}

function extractGeminiText(data: unknown): string {
  const obj = (data ?? {}) as Record<string, any>;
  const blockReason = obj.promptFeedback?.blockReason;
  if (blockReason) {
    throw new ManualAiError(422, `Gemini отклонил запрос (blockReason: ${blockReason}).`);
  }
  const candidate = Array.isArray(obj.candidates) ? obj.candidates[0] : null;
  const parts = candidate?.content?.parts;
  if (Array.isArray(parts)) {
    const text = parts
      .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
      .join("")
      .trim();
    if (text) return text;
  }
  const finishReason = candidate?.finishReason;
  if (finishReason && finishReason !== "STOP") {
    throw new ManualAiError(
      422,
      `Gemini не вернул текст (finishReason: ${finishReason}). Попробуйте другую модель или повторите запрос.`,
    );
  }
  throw new ManualAiError(502, "Gemini вернул пустой ответ.");
}

function extractOpenAiText(data: unknown, provider: ManualAiProvider): string {
  const obj = (data ?? {}) as Record<string, any>;
  const content = obj.choices?.[0]?.message?.content;
  let text = "";
  if (typeof content === "string") {
    text = content.trim();
  } else if (Array.isArray(content)) {
    text = content
      .map((part: any) => {
        if (typeof part === "string") return part;
        if (typeof part?.text === "string") return part.text;
        if (typeof part?.content === "string") return part.content;
        return "";
      })
      .join("")
      .trim();
  }
  if (!text) {
    const finishReason = obj.choices?.[0]?.finish_reason;
    throw new ManualAiError(
      502,
      `${provider} вернул пустой ответ${finishReason ? ` (finish_reason: ${finishReason})` : ""}.`,
    );
  }
  return text;
}

async function callGemini(
  model: string,
  apiKey: string,
  prompt: string,
  image: { mimeType: string; base64: string },
  fetchImpl: typeof fetch,
): Promise<string> {
  const url = `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`;
  const data = await providerFetchJson(
    "gemini",
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Ключ передаём заголовком, а не в URL, чтобы он не попадал в логи.
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              { inline_data: { mime_type: image.mimeType, data: image.base64 } },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
        },
      }),
    },
    fetchImpl,
  );
  return extractGeminiText(data);
}

async function callOpenAiCompatible(
  provider: "openrouter" | "openrouter_paid" | "groq",
  endpoint: string,
  model: string,
  apiKey: string,
  prompt: string,
  imageDataUrl: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };
  if (provider === "openrouter" || provider === "openrouter_paid") {
    // OpenRouter рекомендует указывать источник запроса.
    headers["HTTP-Referer"] = "https://trading-bot.local";
    headers["X-Title"] = provider === "openrouter_paid"
      ? "Trading Bot Manual AI PRO"
      : "Trading Bot Manual AI";
  }
  const data = await providerFetchJson(
    provider,
    endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: imageDataUrl } },
            ],
          },
        ],
      }),
    },
    fetchImpl,
  );
  return extractOpenAiText(data, provider);
}

/**
 * Отправляет промпт + изображение выбранному vision-провайдеру.
 * Доступен только при активном PRO (лицензия или PRO-режим сайта):
 *  - openrouter_paid: ключ только из /settings (PAID_AI_OPENROUTER_API_KEY),
 *    модель из запроса (по умолчанию google/gemini-2.5-flash), без квоты;
 *  - gemini / openrouter / groq: ключи только из /settings, квота
 *    10 успешных использований за каждый оплаченный $1 доната.
 * В FREE автоматический разбор запрещён — остаётся ручной сценарий.
 */
export async function analyzeManualOrderImage(
  input: ManualAiInput,
  fetchImpl: typeof fetch = fetch,
): Promise<ManualAiResult> {
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) {
    throw new ManualAiError(400, "prompt обязателен.");
  }
  if (prompt.length > MANUAL_AI_MAX_PROMPT_CHARS) {
    throw new ManualAiError(413, "prompt слишком длинный.");
  }
  const image = parseManualAiImageDataUrl(input.imageDataUrl);
  const provider = resolveManualAiProvider(input.provider);
  const status = aiFreeQuotaInfo();
  if (!status.automaticAvailable) {
    throw new ManualAiError(
      403,
      "Автоматический AI-разбор доступен только в PRO. В FREE используйте ручной сценарий: скопируйте промпт и скриншот в свой ИИ и вставьте ответ. PRO подключается донатом USDT BEP20 и кодом активации из /pro.",
    );
  }
  const isFreeProvider = provider !== "openrouter_paid";
  if (isFreeProvider && !status.unlimited && status.remaining <= 0) {
    throw new ManualAiError(
      403,
      `Лимит бесплатного ИИ исчерпан (${status.used} из ${status.limit}; 10 использований за каждый $1 доната). Используйте OpenRouter PRO со своим ключом в /settings или ручной сценарий.`,
    );
  }
  // Ключи берутся только из настроек сервера (/settings); браузер их не подменяет.
  const apiKey = manualAiEnvKey(provider);
  if (!apiKey) {
    const envName = provider === "gemini"
      ? "GEMINI_API_KEY"
      : provider === "openrouter"
        ? "OPENROUTER_API_KEY"
        : provider === "openrouter_paid"
          ? "PAID_AI_OPENROUTER_API_KEY"
          : "GROQ_API_KEY";
    throw new ManualAiError(
      400,
      `Не задан API-ключ для ${provider}. Добавьте ${envName} на странице /settings.`,
    );
  }
  const requestedModel = String(input.model ?? "").trim();
  // Старые клиенты/сохранённые настройки могут присылать отключённую модель
  // Groq (llama-4-scout) — заменяем на актуальную vision-модель.
  const model = provider === "groq" && isDeprecatedGroqModel(requestedModel)
    ? manualAiDefaultModel(provider)
    : (requestedModel || manualAiDefaultModel(provider));
  if (!model || model.length > 200) {
    throw new ManualAiError(400, "Некорректное имя модели.");
  }

  let text: string;
  if (provider === "gemini") {
    text = await callGemini(model, apiKey, prompt, image, fetchImpl);
  } else if (provider === "openrouter" || provider === "openrouter_paid") {
    text = await callOpenAiCompatible(
      provider,
      OPENROUTER_ENDPOINT,
      model,
      apiKey,
      prompt,
      image.dataUrl,
      fetchImpl,
    );
  } else {
    text = await callOpenAiCompatible(
      "groq",
      GROQ_ENDPOINT,
      model,
      apiKey,
      prompt,
      image.dataUrl,
      fetchImpl,
    );
  }
  // Списываем квоту только за успешный ответ провайдера.
  const quota = isFreeProvider ? consumeAiFreeUse() : aiFreeQuotaInfo();
  return { provider, model, text, quota };
}
