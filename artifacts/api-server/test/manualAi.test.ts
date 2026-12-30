import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "manual-ai-test-"));
const SITE_FILE = path.join(TMP_DIR, "site_mode_live.json");
const USAGE_FILE = path.join(TMP_DIR, "ai_free_usage_live.json");
const ENV_FILE = path.join(TMP_DIR, ".env.live");
const TESTNET_ENV_FILE = path.join(TMP_DIR, ".env.testnet");
process.env.BOT_ENV = "live";
process.env.SETTINGS_ENV_FILE = ENV_FILE;
process.env.SITE_MODE_FILE = SITE_FILE;
process.env.AI_FREE_USAGE_DIR = TMP_DIR;
process.env.AI_FREE_USAGE_FILE = USAGE_FILE;

fs.rmSync(SITE_FILE, { force: true });
fs.rmSync(USAGE_FILE, { force: true });
fs.rmSync(ENV_FILE, { force: true });
fs.rmSync(TESTNET_ENV_FILE, { force: true });

const DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3P9wAAAABJRU5ErkJggg==";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function loadAll() {
  const manualAi = await import("../src/lib/manualAi.ts");
  const siteMode = await import("../src/lib/siteMode.ts");
  const aiQuota = await import("../src/lib/aiQuota.ts");
  return { manualAi, siteMode, aiQuota };
}

test("разбирает PNG data URL и отклоняет не-картинки", async () => {
  const { manualAi } = await loadAll();
  const img = manualAi.parseManualAiImageDataUrl(DATA_URL);
  assert.equal(img.mimeType, "image/png");
  assert.ok(img.base64.length > 10);
  assert.throws(
    () => manualAi.parseManualAiImageDataUrl("data:text/plain;base64,AAAA"),
    (e: unknown) => e instanceof manualAi.ManualAiError && e.status === 400,
  );
});

test("провайдер по умолчанию и неизвестный провайдер", async () => {
  const { manualAi } = await loadAll();
  assert.equal(manualAi.resolveManualAiProvider("gemini"), "gemini");
  assert.equal(manualAi.resolveManualAiProvider("openrouter"), "openrouter");
  assert.equal(manualAi.resolveManualAiProvider("openrouter_paid"), "openrouter_paid");
  assert.throws(
    () => manualAi.resolveManualAiProvider("unknown"),
    (e: unknown) => e instanceof manualAi.ManualAiError && e.status === 400,
  );
});

test("Groq: модель по умолчанию — актуальная vision-модель, отключённая llama-4-scout заменяется", async () => {
  const { manualAi, siteMode } = await loadAll();
  siteMode.setSiteMode("pro");
  const oldGroqModel = process.env.MANUAL_AI_GROQ_MODEL;
  setEnv("MANUAL_AI_GROQ_MODEL", undefined);
  setEnv("GROQ_API_KEY", "server-groq-key");
  let calledBody: Record<string, unknown> | null = null;
  const fetchMock = (async (_url: string, init?: RequestInit) => {
    calledBody = JSON.parse(String(init?.body));
    return jsonResponse({
      choices: [{ message: { content: "{\"direction\":\"WAIT\"}" }, finish_reason: "stop" }],
    });
  }) as typeof fetch;
  try {
    assert.equal(manualAi.manualAiDefaultModel("groq"), "qwen/qwen3.8-27b");
    const res = await manualAi.analyzeManualOrderImage(
      {
        prompt: "prompt",
        imageDataUrl: DATA_URL,
        provider: "groq",
        model: "meta-llama/llama-4-scout-17b-16e-instruct",
      },
      fetchMock,
    );
    assert.equal(calledBody?.model, "qwen/qwen3.8-27b");
    assert.equal(res.model, "qwen/qwen3.8-27b");
  } finally {
    setEnv("MANUAL_AI_GROQ_MODEL", oldGroqModel);
    setEnv("GROQ_API_KEY", undefined);
    siteMode.setSiteMode("free");
  }
});

test("FREE: автоматический AI-разбор запрещён (403), остаётся ручной сценарий", async () => {
  const { manualAi, siteMode } = await loadAll();
  siteMode.setSiteMode("free");
  setEnv("GEMINI_API_KEY", "free-gemini-key-123");
  setEnv("PAID_AI_OPENROUTER_API_KEY", "free-paid-key-123");
  const noFetch = (async () => {
    throw new Error("fetch не должен вызываться в FREE");
  }) as typeof fetch;
  try {
    for (const provider of ["gemini", "openrouter_paid"]) {
      await assert.rejects(
        () =>
          manualAi.analyzeManualOrderImage(
            { prompt: "разбери график", imageDataUrl: DATA_URL, provider },
            noFetch,
          ),
        (e: unknown) => e instanceof manualAi.ManualAiError && e.status === 403 && /PRO/.test(e.message),
      );
    }
    assert.equal(manualAi.manualAiPaidAvailable(), false);
    const status = manualAi.manualAiStatus();
    assert.equal(status.automaticAvailable, false);
    assert.equal(status.quota.automaticAvailable, false);
    assert.deepEqual(status.freeProviders, ["gemini", "openrouter", "groq"]);
    assert.equal(status.paidProvider, "openrouter_paid");
  } finally {
    setEnv("PAID_AI_OPENROUTER_API_KEY", undefined);
    setEnv("GEMINI_API_KEY", undefined);
  }
});

test("PRO (сайт): Gemini отправляет inline_data, ключ только серверный, квота безлимитна", async () => {
  const { manualAi, siteMode } = await loadAll();
  siteMode.setSiteMode("pro");
  setEnv("GEMINI_API_KEY", "server-gemini-key");
  let calledUrl = "";
  let calledInit: RequestInit | undefined;
  const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => {
    calledUrl = String(url);
    calledInit = init;
    return jsonResponse({
      candidates: [{ content: { parts: [{ text: "{\"direction\":\"LONG\"}" }] }, finishReason: "STOP" }],
    });
  }) as typeof fetch;

  try {
    const status = manualAi.manualAiStatus();
    assert.equal(status.automaticAvailable, true);
    assert.equal(status.quota.unlimited, true);
    assert.equal(status.paidDefaultModel, "google/gemini-2.5-flash");
    assert.ok(status.paidModelPresets.includes("google/gemini-2.5-flash"));

    const res = await manualAi.analyzeManualOrderImage(
      {
        prompt: "разбери график",
        imageDataUrl: DATA_URL,
        provider: "gemini",
        model: "gemini-test-model",
        apiKey: "browser-key-should-be-ignored",
      } as any,
      fetchMock,
    );
    assert.equal(res.provider, "gemini");
    assert.equal(res.model, "gemini-test-model");
    assert.equal(res.text, "{\"direction\":\"LONG\"}");
    assert.equal(res.quota.unlimited, true);
    assert.match(calledUrl, /models\/gemini-test-model:generateContent$/);
    assert.ok(!calledUrl.includes("server-gemini-key"));
    const headers = calledInit?.headers as Record<string, string>;
    assert.equal(headers["x-goog-api-key"], "server-gemini-key");
    const body = JSON.parse(String(calledInit?.body));
    assert.equal(body.contents[0].parts[0].text, "разбери график");
    assert.equal(body.contents[0].parts[1].inline_data.mime_type, "image/png");
    assert.equal(body.contents[0].parts[1].inline_data.data.includes("base64,"), false);
    assert.ok(!JSON.stringify(calledInit).includes("browser-key-should-be-ignored"));
  } finally {
    setEnv("GEMINI_API_KEY", undefined);
    siteMode.setSiteMode("free");
  }
});

test("PRO (сайт): OpenRouter-free — OpenAI-совместимый vision-запрос с image_url", async () => {
  const { manualAi, siteMode } = await loadAll();
  siteMode.setSiteMode("pro");
  setEnv("OPENROUTER_API_KEY", "server-openrouter-free-key");
  let calledUrl = "";
  let calledInit: RequestInit | undefined;
  const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => {
    calledUrl = String(url);
    calledInit = init;
    return jsonResponse({
      choices: [{ message: { content: "{\"direction\":\"WAIT\"}" }, finish_reason: "stop" }],
    });
  }) as typeof fetch;
  try {
    const res = await manualAi.analyzeManualOrderImage(
      {
        prompt: "prompt text",
        imageDataUrl: DATA_URL,
        provider: "openrouter",
        model: "vendor/model:free",
      },
      fetchMock,
    );
    assert.match(calledUrl, /openrouter\.ai\/api\/v1\/chat\/completions$/);
    assert.equal(res.text, "{\"direction\":\"WAIT\"}");
    const headers = calledInit?.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer server-openrouter-free-key");
    const body = JSON.parse(String(calledInit?.body));
    assert.equal(body.model, "vendor/model:free");
    const content = body.messages[0].content;
    assert.equal(content[0].text, "prompt text");
    assert.equal(content[1].image_url.url, DATA_URL);
  } finally {
    setEnv("OPENROUTER_API_KEY", undefined);
    siteMode.setSiteMode("free");
  }
});

test("Groq: 429 превращается в понятную ошибку про лимит", async () => {
  const { manualAi, siteMode } = await loadAll();
  siteMode.setSiteMode("pro");
  setEnv("GROQ_API_KEY", "server-groq-key");
  const fetchMock = (async () => jsonResponse({ error: { message: "rate limit exceeded" } }, 429)) as typeof fetch;
  try {
    await assert.rejects(
      () =>
        manualAi.analyzeManualOrderImage(
          {
            prompt: "prompt",
            imageDataUrl: DATA_URL,
            provider: "groq",
            model: "vision-model",
          },
          fetchMock,
        ),
      (e: unknown) => e instanceof manualAi.ManualAiError && e.status === 429 && /лимит/i.test(e.message),
    );
  } finally {
    setEnv("GROQ_API_KEY", undefined);
    siteMode.setSiteMode("free");
  }
});

test("общие AI-ключи: ключ из env-файла другого окружения используется сразу", async () => {
  const { manualAi, siteMode } = await loadAll();
  siteMode.setSiteMode("pro");
  const oldGemini = process.env.GEMINI_API_KEY;
  setEnv("GEMINI_API_KEY", "stale-process-key");
  let calledInit: RequestInit | undefined;
  const fetchMock = (async (_url: string, init?: RequestInit) => {
    calledInit = init;
    return jsonResponse({
      candidates: [{ content: { parts: [{ text: "{\"direction\":\"WAIT\"}" }] }, finishReason: "STOP" }],
    });
  }) as typeof fetch;
  try {
    // live-файл с пустым значением, ключ лежит только в .env.testnet
    // (имитация: ключ сохранили из testnet-контейнера, live не перезапускался).
    fs.writeFileSync(ENV_FILE, "BOT_ENV=live\nGEMINI_API_KEY=\n");
    fs.writeFileSync(TESTNET_ENV_FILE, "BOT_ENV=testnet\nGEMINI_API_KEY=shared-from-testnet\n");
    await manualAi.analyzeManualOrderImage(
      { prompt: "prompt", imageDataUrl: DATA_URL, provider: "gemini" },
      fetchMock,
    );
    let headers = calledInit?.headers as Record<string, string>;
    assert.equal(headers["x-goog-api-key"], "shared-from-testnet");

    // Удаление ключа в обоих файлах перекрывает устаревший process.env.
    fs.writeFileSync(ENV_FILE, "BOT_ENV=live\nGEMINI_API_KEY=\n");
    fs.writeFileSync(TESTNET_ENV_FILE, "BOT_ENV=testnet\nGEMINI_API_KEY=\n");
    await assert.rejects(
      () =>
        manualAi.analyzeManualOrderImage(
          { prompt: "prompt", imageDataUrl: DATA_URL, provider: "gemini" },
          fetchMock,
        ),
      (e: unknown) =>
        e instanceof manualAi.ManualAiError && e.status === 400 && /API-ключ/.test(e.message),
    );
  } finally {
    fs.rmSync(ENV_FILE, { force: true });
    fs.rmSync(TESTNET_ENV_FILE, { force: true });
    setEnv("GEMINI_API_KEY", oldGemini);
    siteMode.setSiteMode("free");
  }
});

test("без ключа на сервере возвращает понятную ошибку 400", async () => {
  const { manualAi, siteMode } = await loadAll();
  siteMode.setSiteMode("pro");
  const oldGemini = process.env.GEMINI_API_KEY;
  const oldGoogle = process.env.GOOGLE_API_KEY;
  setEnv("GEMINI_API_KEY", undefined);
  setEnv("GOOGLE_API_KEY", undefined);
  try {
    await assert.rejects(
      () => manualAi.analyzeManualOrderImage({
        prompt: "prompt",
        imageDataUrl: DATA_URL,
        provider: "gemini",
        model: "gemini-test-model",
      }),
      (e: unknown) => e instanceof manualAi.ManualAiError && e.status === 400 && /API-ключ/.test(e.message),
    );
  } finally {
    setEnv("GEMINI_API_KEY", oldGemini);
    setEnv("GOOGLE_API_KEY", oldGoogle);
    siteMode.setSiteMode("free");
  }
});

test("квота free-AI: лимит paidDaysTotal × 10, локальный счётчик, привязка к установке", async () => {
  const { aiQuota } = await loadAll();
  fs.rmSync(USAGE_FILE, { force: true });
  const baseLicense: any = {
    edition: "pro",
    hostedSite: false,
    status: "active",
    licensed: true,
    canStartNewEntries: true,
    maxActivePairs: 66,
    paidUntil: "2099-01-01T00:00:00.000Z",
    paidDaysTotal: 3,
    telegramId: 1,
    username: "tester",
    installationId: "install-test-aaaa",
    deviceName: null,
    activatedAt: null,
    lastCheckAt: null,
    lastSuccessfulCheckAt: null,
    lastCheckError: null,
    manageUrl: "",
    serviceUrl: "",
    message: null,
  };

  // Неактивная лицензия — авто-ИИ недоступен.
  const free = aiQuota.aiQuotaForLicense({ ...baseLicense, edition: "free", licensed: false, paidDaysTotal: null });
  assert.equal(free.automaticAvailable, false);
  assert.equal(free.remaining, 0);
  const unlicensed = aiQuota.aiQuotaForLicense({ ...baseLicense, licensed: false });
  assert.equal(unlicensed.automaticAvailable, false);

  // 3 оплаченных дня = 30 использований.
  let q = aiQuota.aiQuotaForLicense(baseLicense);
  assert.equal(q.automaticAvailable, true);
  assert.equal(q.unlimited, false);
  assert.equal(q.limit, 30);
  assert.equal(q.used, 0);
  assert.equal(q.remaining, 30);

  // Списывается только успешное использование (вызов consume).
  q = aiQuota.consumeAiFreeUseFor(baseLicense);
  assert.equal(q.used, 1);
  assert.equal(q.remaining, 29);
  const stored = JSON.parse(fs.readFileSync(USAGE_FILE, "utf8"));
  assert.equal(stored.installation_id, "install-test-aaaa");
  assert.equal(stored.used, 1);
  assert.equal(fs.statSync(USAGE_FILE).mode & 0o777, 0o600);

  // Счётчик другой установки не переносится.
  const otherInstall = { ...baseLicense, installationId: "install-test-bbbb" };
  const otherQ = aiQuota.aiQuotaForLicense(otherInstall);
  assert.equal(otherQ.used, 0);
  assert.equal(otherQ.remaining, 30);

  // Исчерпание: 29 оставшихся списаний, затем не растёт.
  for (let i = 0; i < 29; i += 1) q = aiQuota.consumeAiFreeUseFor(baseLicense);
  assert.equal(q.used, 30);
  assert.equal(q.remaining, 0);
  q = aiQuota.consumeAiFreeUseFor(baseLicense);
  assert.equal(q.used, 30);
  assert.equal(q.remaining, 0);

  // Старый токен без paid_days_total -> квота 0.
  const noDays = aiQuota.aiQuotaForLicense({ ...baseLicense, paidDaysTotal: null });
  assert.equal(noDays.limit, 0);
  assert.equal(noDays.remaining, 0);

  // Владельческий сайт в PRO — безлимитно, файл не меняется.
  const hosted = aiQuota.aiQuotaForLicense({ ...baseLicense, hostedSite: true });
  assert.equal(hosted.unlimited, true);
  assert.equal(hosted.automaticAvailable, true);
  const before = fs.readFileSync(USAGE_FILE, "utf8");
  const after = aiQuota.consumeAiFreeUseFor({ ...baseLicense, hostedSite: true });
  assert.equal(after.unlimited, true);
  assert.equal(fs.readFileSync(USAGE_FILE, "utf8"), before);
});
