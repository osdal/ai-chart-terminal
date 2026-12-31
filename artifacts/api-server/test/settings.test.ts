import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "settings-test-"));
const ENV_FILE = path.join(TMP_DIR, ".env.live");
const SITE_FILE = path.join(TMP_DIR, "site_mode.json");

process.env.SETTINGS_ENV_FILE = ENV_FILE;
process.env.SITE_MODE_FILE = SITE_FILE;
process.env.BOT_ENV = "live";

const DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3P9wAAAABJRU5ErkJggg==";

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test("settingsStore: маскировка, сохранение комментариев и удаление", async () => {
  fs.writeFileSync(
    ENV_FILE,
    [
      "# комментарий должен сохраниться",
      "BOT_ENV=live",
      "BINANCE_API_KEY=oldkey1234567890",
      "OTHER_SETTING=keep-me",
      "",
    ].join("\n"),
  );
  setEnv("BINANCE_API_KEY", "oldkey1234567890");
  setEnv("BINANCE_API_SECRET", "");
  setEnv("GEMINI_API_KEY", "");
  setEnv("GROQ_API_KEY", "old-groq-key");
  setEnv("OPENROUTER_API_KEY", "");
  setEnv("PAID_AI_OPENROUTER_API_KEY", "");
  setEnv("PAID_AI_OPENROUTER_MODEL", "");

  const store = await import("../src/lib/settingsStore.ts");

  const apiKey = "A".repeat(24);
  const apiSecret = "B".repeat(24);
  store.updateEnvValues({
    BINANCE_API_KEY: apiKey,
    BINANCE_API_SECRET: apiSecret,
  });
  let text = fs.readFileSync(ENV_FILE, "utf8");
  assert.match(text, /# комментарий должен сохраниться/);
  assert.match(text, /^BOT_ENV=live$/m);
  assert.match(text, /^OTHER_SETTING=keep-me$/m);
  assert.match(text, new RegExp(`^BINANCE_API_KEY=${apiKey}$`, "m"));
  assert.equal(fs.statSync(ENV_FILE).mode & 0o777, 0o600);

  let view = store.appSettingsView();
  assert.equal(view.binance.apiKey.configured, true);
  assert.equal(view.binance.apiKey.mask, "…AAAA");
  assert.equal(view.binance.apiSecret.mask, "…BBBB");
  assert.ok(!JSON.stringify(view).includes(apiKey));
  assert.ok(!JSON.stringify(view).includes(apiSecret));
  assert.equal(view.paidAi.defaultModel, "google/gemini-2.5-flash");
  assert.equal("model" in view.paidAi, false);

  store.markBinanceKeysChanged();
  assert.equal(store.isBinanceKeysChanged(), true);
  store.clearBinanceKeysChanged();
  assert.equal(store.isBinanceKeysChanged(), false);

  store.updateEnvValues({
    GEMINI_API_KEY: "gemini-test-key-1234",
    OPENROUTER_API_KEY: "sk-or-v1-freekey1234",
    PAID_AI_OPENROUTER_API_KEY: "sk-or-v1-paidkey5678",
    PAID_AI_OPENROUTER_MODEL: "openai/gpt-4o-mini",
  });
  view = store.appSettingsView();
  assert.equal(view.freeAi.gemini.mask, "…1234");
  assert.equal(view.freeAi.openrouter.mask, "…1234");
  assert.equal(view.paidAi.openrouterKey.mask, "…5678");
  assert.equal("model" in view.paidAi, false);
  assert.ok(!JSON.stringify(view).includes("sk-or-v1-"));
  assert.ok(!JSON.stringify(view).includes("openai/gpt-4o-mini"));

  // Удаление значения очищает переменную и в .env.live, и в process.env.
  store.updateEnvValues({ GROQ_API_KEY: "" });
  text = fs.readFileSync(ENV_FILE, "utf8");
  assert.match(text, /^GROQ_API_KEY=$/m);
  assert.equal(process.env.GROQ_API_KEY, undefined);
  view = store.appSettingsView();
  assert.equal(view.freeAi.groq.configured, false);
  assert.equal(view.freeAi.groq.mask, null);

  assert.equal(store.validApiKey("short"), false);
  assert.equal(store.validApiKey("valid_key-123456"), true);
  assert.equal(store.validApiKey("key with spaces"), false);
  assert.equal(store.validModel("-bad-model"), false);
  assert.equal(store.validModel("google/gemini-2.5-flash"), true);
  assert.equal(store.validModel("google/gemini-2.5-flash:free"), true);
  assert.ok(!store.redactSecrets("Bearer sk-or-v1-abcdefghijklmnop").includes("abcdefghijklmnop"));
});

test("AI-ключи общие: сохранение пишет в .env.live и .env.testnet, маска видна из любого окружения", async () => {
  const store = await import("../src/lib/settingsStore.ts");
  const testnetFile = path.join(TMP_DIR, ".env.testnet");
  fs.writeFileSync(ENV_FILE, "BOT_ENV=live\nGEMINI_API_KEY=\n");
  fs.writeFileSync(testnetFile, "BOT_ENV=testnet\n");

  store.updateSharedAiEnvValue("GEMINI_API_KEY", "shared-gemini-key-4321");
  assert.match(fs.readFileSync(ENV_FILE, "utf8"), /^GEMINI_API_KEY=shared-gemini-key-4321$/m);
  assert.match(fs.readFileSync(testnetFile, "utf8"), /^GEMINI_API_KEY=shared-gemini-key-4321$/m);
  assert.equal(process.env.GEMINI_API_KEY, "shared-gemini-key-4321");
  let view = store.appSettingsView();
  assert.equal(view.freeAi.gemini.configured, true);
  assert.equal(view.freeAi.gemini.mask, "…4321");

  // Имитируем второй контейнер: process.env пустой/устаревший, а ключ в файлах есть.
  setEnv("GEMINI_API_KEY", "");
  view = store.appSettingsView();
  assert.equal(view.freeAi.gemini.configured, true);
  assert.equal(view.freeAi.gemini.mask, "…4321");

  // Удаление очищает оба файла и перекрывает устаревший process.env.
  store.updateSharedAiEnvValue("GEMINI_API_KEY", "");
  assert.match(fs.readFileSync(ENV_FILE, "utf8"), /^GEMINI_API_KEY=$/m);
  assert.match(fs.readFileSync(testnetFile, "utf8"), /^GEMINI_API_KEY=$/m);
  assert.equal(process.env.GEMINI_API_KEY, undefined);
  setEnv("GEMINI_API_KEY", "stale-key");
  view = store.appSettingsView();
  assert.equal(view.freeAi.gemini.configured, false);
  assert.equal(view.freeAi.gemini.mask, null);
  setEnv("GEMINI_API_KEY", undefined);
  fs.rmSync(testnetFile, { force: true });
});

test("settingsAuth: админ-токен, cookie-сессия и fail-closed (пароль не принимается)", async () => {
  // Старый SETTINGS_PASSWORD специально оставлен в env: он больше не должен работать.
  setEnv("SETTINGS_PASSWORD", "Test-Password-123");
  setEnv("SETTINGS_ADMIN_TOKEN", "admin-token-abc");
  setEnv("SETTINGS_SESSION_SECRET", undefined);
  setEnv("SETTINGS_SESSION_TTL_SEC", undefined);

  const auth = await import("../src/lib/settingsAuth.ts");

  assert.equal(auth.settingsAdminConfigured(), true);
  assert.equal(auth.settingsAuthConfigured(), true);
  assert.equal(auth.verifyAdminToken("admin-token-abc"), true);
  assert.equal(auth.verifyAdminToken("Test-Password-123"), false);
  assert.equal(auth.verifyAdminToken("wrong-token"), false);
  assert.equal(auth.verifyAdminToken(""), false);

  const req = {
    secure: false,
    headers: {},
    header: (_name: string) => undefined,
  } as any;

  const setHeaders: Record<string, string> = {};
  const res = {
    setHeader: (name: string, value: string) => {
      setHeaders[name.toLowerCase()] = value;
    },
  } as any;

  auth.issueSettingsSession(req, res);
  const cookieHeader = setHeaders["set-cookie"];
  assert.match(cookieHeader, /^settings_session=/);
  assert.match(cookieHeader, /HttpOnly/);
  assert.match(cookieHeader, /SameSite=Strict/);
  assert.match(cookieHeader, /Path=\//);
  assert.match(cookieHeader, /Max-Age=\d+/);
  assert.ok(!/;\s*Secure/i.test(cookieHeader));

  const cookiePair = cookieHeader.split(";")[0];
  const authedReq = {
    secure: false,
    headers: { cookie: cookiePair },
    header: () => undefined,
  } as any;
  assert.equal(auth.isAdminAuthenticated(authedReq), true);

  const rawCookie = decodeURIComponent(cookiePair.slice(cookiePair.indexOf("=") + 1));
  const parts = rawCookie.split(".");
  assert.equal(parts[0], "admin");
  const payload = `${parts[0]}.${parts[1]}`;
  const sig = parts[2];
  const badSig = sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A");
  const tamperedReq = {
    secure: false,
    headers: { cookie: `settings_session=${encodeURIComponent(`${payload}.${badSig}`)}` },
    header: () => undefined,
  } as any;
  assert.equal(auth.isAdminAuthenticated(tamperedReq), false);

  const expiredReq = {
    secure: false,
    headers: { cookie: `settings_session=${encodeURIComponent(`admin.1.${sig}`)}` },
    header: () => undefined,
  } as any;
  assert.equal(auth.isAdminAuthenticated(expiredReq), false);

  const tokenReq = {
    secure: false,
    headers: {},
    header: (name: string) => (name.toLowerCase() === "x-admin-token" ? "admin-token-abc" : undefined),
  } as any;
  assert.equal(auth.isAdminAuthenticated(tokenReq), true);

  const httpsHeaders: Record<string, string> = {};
  const httpsRes = {
    setHeader: (name: string, value: string) => {
      httpsHeaders[name.toLowerCase()] = value;
    },
  } as any;
  auth.issueSettingsSession({ secure: true, headers: {}, header: () => undefined } as any, httpsRes);
  assert.match(httpsHeaders["set-cookie"], /;\s*Secure/);

  function mockRes() {
    const out: any = { statusCode: 200, body: null };
    out.status = (code: number) => {
      out.statusCode = code;
      return out;
    };
    out.json = (body: unknown) => {
      out.body = body;
      return out;
    };
    return out;
  }

  setEnv("SETTINGS_ADMIN_TOKEN", "");
  try {
    let nextCalled = false;
    const notConfigured = mockRes();
    auth.requireSettingsAuth(
      { secure: false, headers: {}, header: () => undefined } as any,
      notConfigured,
      () => {
        nextCalled = true;
      },
    );
    assert.equal(notConfigured.statusCode, 503);
    assert.equal(notConfigured.body.code, "settings_not_configured");
    assert.equal(nextCalled, false);
    // Оставшийся SETTINGS_PASSWORD не даёт доступа.
    assert.equal(auth.verifyAdminToken("Test-Password-123"), false);
  } finally {
    setEnv("SETTINGS_ADMIN_TOKEN", "admin-token-abc");
  }

  let unauthNext = false;
  const unauthRes = mockRes();
  auth.requireSettingsAuth(
    { secure: false, headers: {}, header: () => undefined } as any,
    unauthRes,
    () => {
      unauthNext = true;
    },
  );
  assert.equal(unauthRes.statusCode, 401);
  assert.equal(unauthRes.body.code, "settings_auth_required");
  assert.equal(unauthNext, false);

  let okNext = false;
  auth.requireSettingsAuth(authedReq, mockRes(), () => {
    okNext = true;
  });
  assert.equal(okNext, true);
});

test("режим сайта FREE/PRO и статус hostedSite", async () => {
  fs.rmSync(SITE_FILE, { force: true });
  const siteMode = await import("../src/lib/siteMode.ts");
  const license = await import("../src/lib/license.ts");

  assert.equal(siteMode.hostedSiteModeAvailable(), true);
  assert.equal(siteMode.getSiteMode(), "free");

  let status = license.licenseStatus();
  assert.equal(status.hostedSite, true);
  assert.equal(status.edition, "free");
  assert.equal(status.maxActivePairs, 1);
  assert.equal(status.canStartNewEntries, true);
  assert.equal(status.manageUrl, "/settings");

  assert.equal(siteMode.setSiteMode("pro"), "pro");
  assert.equal(siteMode.getSiteMode(), "pro");
  assert.equal(fs.statSync(SITE_FILE).mode & 0o777, 0o600);
  status = license.licenseStatus();
  assert.equal(status.edition, "pro");
  assert.equal(status.licensed, true);
  assert.equal(status.maxActivePairs, 66);
  assert.equal(status.canStartNewEntries, true);

  assert.equal(siteMode.setSiteMode("free"), "free");
  status = license.licenseStatus();
  assert.equal(status.edition, "free");
  assert.equal(status.maxActivePairs, 1);
});

test("AI-разбор: только в PRO, ключ только серверный, модель из запроса", async () => {
  const siteMode = await import("../src/lib/siteMode.ts");
  const manualAi = await import("../src/lib/manualAi.ts");

  // Ключи в этом тесте задаются через process.env — убираем AI-строки из env-файлов.
  fs.writeFileSync(ENV_FILE, "BOT_ENV=live\n");
  fs.rmSync(path.join(TMP_DIR, ".env.testnet"), { force: true });
  setEnv("PAID_AI_OPENROUTER_API_KEY", "");
  // Старая переменная больше не управляет моделью платного AI.
  setEnv("PAID_AI_OPENROUTER_MODEL", "test/old-env-model");
  setEnv("GEMINI_API_KEY", "server-gemini-key-free-provider");

  const noFetch = (async () => {
    throw new Error("fetch не должен вызываться в FREE или без ключа");
  }) as typeof fetch;

  siteMode.setSiteMode("free");
  try {
    // В FREE запрещены все автоматические провайдеры (только ручной сценарий).
    for (const provider of ["gemini", "openrouter", "groq", "openrouter_paid"]) {
      await assert.rejects(
        () =>
          manualAi.analyzeManualOrderImage(
            { prompt: "разбери график", imageDataUrl: DATA_URL, provider },
            noFetch,
          ),
        (e: unknown) => e instanceof manualAi.ManualAiError && e.status === 403,
      );
    }
    assert.equal(manualAi.resolveManualAiProvider("openrouter_paid"), "openrouter_paid");
    assert.equal(manualAi.manualAiPaidAvailable(), false);
    assert.equal(manualAi.manualAiStatus().automaticAvailable, false);

    siteMode.setSiteMode("pro");
    assert.equal(manualAi.manualAiPaidAvailable(), true);
    const proStatus = manualAi.manualAiStatus();
    assert.equal(proStatus.automaticAvailable, true);
    assert.equal(proStatus.quota.unlimited, true);
    assert.equal(proStatus.paidDefaultModel, "google/gemini-2.5-flash");
    assert.ok(proStatus.paidModelPresets.includes("google/gemini-2.5-flash"));
    assert.ok(manualAi.manualAiStatus().quota.limit === 0);

    await assert.rejects(
      () =>
        manualAi.analyzeManualOrderImage(
          {
            prompt: "разбери график",
            imageDataUrl: DATA_URL,
            provider: "openrouter_paid",
          },
          noFetch,
        ),
      (e: unknown) =>
        e instanceof manualAi.ManualAiError &&
        e.status === 400 &&
        /PAID_AI_OPENROUTER_API_KEY/.test(e.message),
    );

    setEnv("PAID_AI_OPENROUTER_API_KEY", "server-paid-key-123");
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "{\"direction\":\"WAIT\"}" }, finish_reason: "stop" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    // Модель по умолчанию google/gemini-2.5-flash, старый env-параметр игнорируется.
    let result = await manualAi.analyzeManualOrderImage(
      {
        prompt: "разбери график",
        imageDataUrl: DATA_URL,
        provider: "openrouter_paid",
        // Браузер не должен уметь подменить серверный ключ.
        apiKey: "browser-key-should-be-ignored",
      } as any,
      fetchMock,
    );
    assert.equal(result.provider, "openrouter_paid");
    assert.equal(result.model, "google/gemini-2.5-flash");
    assert.equal(result.text, "{\"direction\":\"WAIT\"}");
    assert.match(capturedUrl, /openrouter\.ai\/api\/v1\/chat\/completions$/);
    let headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer server-paid-key-123");
    let body = JSON.parse(String(capturedInit?.body));
    assert.equal(body.model, "google/gemini-2.5-flash");
    assert.ok(!JSON.stringify(capturedInit).includes("browser-key-should-be-ignored"));
    assert.ok(!JSON.stringify(capturedInit).includes("test/old-env-model"));

    // Модель выбирается в диалоге и приходит в запросе.
    result = await manualAi.analyzeManualOrderImage(
      {
        prompt: "разбери график",
        imageDataUrl: DATA_URL,
        provider: "openrouter_paid",
        model: "openai/gpt-4o-mini",
      },
      fetchMock,
    );
    assert.equal(result.model, "openai/gpt-4o-mini");
    body = JSON.parse(String(capturedInit?.body));
    assert.equal(body.model, "openai/gpt-4o-mini");
    assert.equal(manualAi.manualAiDefaultModel("openrouter_paid"), "google/gemini-2.5-flash");

    // Бесплатный провайдер в PRO-режиме сайта доступен без квоты.
    const geminiFetchMock = (async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "{\"direction\":\"LONG\"}" }] }, finishReason: "STOP" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    result = await manualAi.analyzeManualOrderImage(
      {
        prompt: "разбери график",
        imageDataUrl: DATA_URL,
        provider: "gemini",
      },
      geminiFetchMock,
    );
    assert.equal(result.provider, "gemini");
    assert.equal(result.quota.unlimited, true);
  } finally {
    setEnv("PAID_AI_OPENROUTER_API_KEY", undefined);
    setEnv("PAID_AI_OPENROUTER_MODEL", undefined);
    setEnv("GEMINI_API_KEY", undefined);
    siteMode.setSiteMode("free");
  }
});

test("лицензия: paid_days_total и возврат в FREE при истечении/отзыве/неактивной", async () => {
  const crypto = await import("node:crypto");
  const license = await import("../src/lib/license.ts");

  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const installationId = "install-license-test";

  const b64url = (value: Buffer | string) =>
    Buffer.from(value).toString("base64url");

  function makeToken(payloadOverrides: Record<string, unknown> = {}, signKey = privateKey): string {
    const payload = {
      v: 1,
      iss: "ai-chart.duckdns.org",
      edition: "pro",
      sub: 12345,
      username: "tester",
      installation_id: installationId,
      paid_until: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
      max_active_pairs: 66,
      paid_days_total: 7,
      iat: Math.floor(Date.now() / 1000),
      ...payloadOverrides,
    };
    const raw = Buffer.from(JSON.stringify(payload), "utf8");
    const payloadPart = b64url(raw);
    const sig = crypto.sign(null, raw, signKey);
    return `${payloadPart}.${b64url(sig)}`;
  }

  // Нет токена -> FREE-поведение (1 пара, ручные заявки разрешены).
  let st = license.evaluateLicenseSnapshot({ installation_id: installationId }, pubPem);
  assert.equal(st.status, "unlicensed");
  assert.equal(st.licensed, false);
  assert.equal(st.canStartNewEntries, true);
  assert.equal(st.maxActivePairs, 1);
  assert.equal(st.paidDaysTotal, null);

  function stateFor(token: string, extra: Record<string, unknown> = {}) {
    const payload = JSON.parse(
      Buffer.from(token.split(".")[0], "base64url").toString("utf8"),
    );
    return { installation_id: installationId, token, payload, ...extra };
  }

  // Активная лицензия -> PRO, paid_days_total из подписанного токена.
  const activeToken = makeToken();
  st = license.evaluateLicenseSnapshot(stateFor(activeToken), pubPem);
  assert.equal(st.status, "active");
  assert.equal(st.licensed, true);
  assert.equal(st.canStartNewEntries, true);
  assert.equal(st.maxActivePairs, 66);
  assert.equal(st.paidDaysTotal, 7);

  // Истёкшая лицензия -> обычный FREE (1 пара, ручные заявки разрешены).
  st = license.evaluateLicenseSnapshot(
    stateFor(makeToken({ paid_until: "2020-01-01T00:00:00.000Z" })),
    pubPem,
  );
  assert.equal(st.status, "expired");
  assert.equal(st.edition, "pro");
  assert.equal(st.licensed, false);
  assert.equal(st.canStartNewEntries, true);
  assert.equal(st.maxActivePairs, 1);

  // Отозванная установка -> FREE-поведение.
  st = license.evaluateLicenseSnapshot(
    stateFor(activeToken, { revoked_at: new Date().toISOString() }),
    pubPem,
  );
  assert.equal(st.status, "revoked");
  assert.equal(st.licensed, false);
  assert.equal(st.canStartNewEntries, true);
  assert.equal(st.maxActivePairs, 1);

  // Некорректная подпись/чужой installation_id -> invalid + FREE-поведение.
  const otherKey = crypto.generateKeyPairSync("ed25519").privateKey;
  st = license.evaluateLicenseSnapshot(
    stateFor(makeToken({}, otherKey)),
    pubPem,
  );
  assert.equal(st.status, "invalid");
  assert.equal(st.licensed, false);
  assert.equal(st.canStartNewEntries, true);
  assert.equal(st.maxActivePairs, 1);

  st = license.evaluateLicenseSnapshot(
    { ...stateFor(activeToken), installation_id: "install-other" },
    pubPem,
  );
  assert.equal(st.status, "invalid");
  assert.equal(st.licensed, false);
  assert.equal(st.maxActivePairs, 1);

  // Старый токен без paid_days_total -> активен, paidDaysTotal = null (квота 0).
  st = license.evaluateLicenseSnapshot(
    stateFor(makeToken({ paid_days_total: undefined })),
    pubPem,
  );
  assert.equal(st.status, "active");
  assert.equal(st.licensed, true);
  assert.equal(st.paidDaysTotal, null);
});

test("HTTP /api/settings: защита, маскировка, ключи и переключатель режима", async () => {
  setEnv("SETTINGS_PASSWORD", "Test-Password-123");
  setEnv("SETTINGS_ADMIN_TOKEN", "admin-token-abc");
  setEnv("SETTINGS_SESSION_SECRET", undefined);
  setEnv("SETTINGS_SESSION_TTL_SEC", undefined);
  setEnv("BINANCE_API_KEY", "");
  setEnv("BINANCE_API_SECRET", "");
  setEnv("GEMINI_API_KEY", "");
  setEnv("PAID_AI_OPENROUTER_API_KEY", "");
  setEnv("PAID_AI_OPENROUTER_MODEL", "");
  const testnetEnvFile = path.join(TMP_DIR, ".env.testnet");
  fs.writeFileSync(ENV_FILE, "BOT_ENV=live\n");
  fs.writeFileSync(testnetEnvFile, "BOT_ENV=testnet\n");
  fs.rmSync(SITE_FILE, { force: true });

  const express = (await import("express")).default;
  const settingsRouter = (await import("../src/routes/settings.ts")).default;
  const licenseRouter = (await import("../src/routes/license.ts")).default;

  const app = express();
  app.use(express.json());
  app.use("/api/settings", settingsRouter);
  app.use("/api/license", licenseRouter);

  const server = await new Promise<any>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;

  async function request(
    urlPath: string,
    init: RequestInit = {},
  ): Promise<{ status: number; body: any; headers: Headers; text: string }> {
    const r = await fetch(`${base}${urlPath}`, init);
    const text = await r.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: r.status, body, headers: r.headers, text };
  }

  try {
    let r = await request("/api/settings/session");
    assert.equal(r.status, 200);
    assert.equal(r.body.configured, true);
    assert.equal(r.body.authenticated, false);
    assert.equal(r.body.hostedSite, true);
    assert.equal(r.body.mode, "admin");

    r = await request("/api/settings");
    assert.equal(r.status, 401);
    assert.equal(r.body.code, "settings_auth_required");

    r = await request("/api/settings", { headers: { "x-admin-token": "admin-token-abc" } });
    assert.equal(r.status, 200);
    assert.equal(r.body.hostedSite, true);
    assert.equal(r.body.mode.canSwitch, true);

    // Старый пароль SETTINGS_PASSWORD больше не принимается.
    r = await request("/api/settings/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.79" },
      body: JSON.stringify({ password: "Test-Password-123" }),
    });
    assert.equal(r.status, 401);

    // JSON-only и rate-limit по неверному токену администратора.
    r = await request("/api/settings/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.77" },
      body: JSON.stringify({ token: "wrong" }),
    });
    assert.equal(r.status, 401);

    for (let i = 0; i < 7; i += 1) {
      const fail = await request("/api/settings/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.77" },
        body: JSON.stringify({ token: "wrong" }),
      });
      assert.equal(fail.status, 401);
    }
    const blocked = await request("/api/settings/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.77" },
      body: JSON.stringify({ token: "admin-token-abc" }),
    });
    assert.equal(blocked.status, 429);

    r = await request("/api/settings/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.78" },
      body: JSON.stringify({ token: "admin-token-abc" }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    const setCookie = r.headers.get("set-cookie") || "";
    assert.match(setCookie, /settings_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const cookie = setCookie.split(";")[0];

    const authHeaders = { Cookie: cookie, "Content-Type": "application/json" };

    r = await request("/api/settings", { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    assert.equal(r.body.mode.edition, "free");
    assert.equal(r.body.mode.maxActivePairs, 1);
    assert.equal(r.body.binance.apiKey.configured, false);

    // PUT требует JSON.
    r = await request("/api/settings/binance", {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "text/plain" },
      body: "apiKey=x",
    });
    assert.equal(r.status, 415);

    // Невалидные ключи отклоняются.
    r = await request("/api/settings/binance", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ apiKey: "short", apiSecret: "short" }),
    });
    assert.equal(r.status, 400);

    const rawBinanceKey = "ABCDEFGHIJKLMNOPQRST1234";
    const rawBinanceSecret = "SECRETSECRETSECRET1234";
    r = await request("/api/settings/binance", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ apiKey: rawBinanceKey, apiSecret: rawBinanceSecret }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.binance.apiKey.configured, true);
    assert.equal(r.body.binance.apiKey.mask, "…1234");
    assert.equal(r.body.binance.apiSecret.mask, "…1234");
    assert.equal(r.body.binance.keysChanged, true);
    assert.ok(!r.text.includes(rawBinanceKey));
    assert.ok(!r.text.includes(rawBinanceSecret));
    assert.match(fs.readFileSync(ENV_FILE, "utf8"), new RegExp(`^BINANCE_API_KEY=${rawBinanceKey}$`, "m"));

    r = await request("/api/settings/binance", {
      method: "DELETE",
      headers: { Cookie: cookie },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.binance.apiKey.configured, false);

    // AI-ключи: в FREE неизвестное поле 404, известные поля 403 (только в PRO).
    r = await request("/api/settings/ai/unknown", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ value: "x" }),
    });
    assert.equal(r.status, 404);

    r = await request("/api/settings/ai/gemini", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ value: "GeminiKey_Test_1234" }),
    });
    assert.equal(r.status, 403);

    r = await request("/api/settings/ai/gemini", {
      method: "DELETE",
      headers: { Cookie: cookie },
    });
    assert.equal(r.status, 403);

    // Переключение Free/PRO сразу отражается в /api/license/status.
    r = await request("/api/settings/mode", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ edition: "pro" }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.mode.edition, "pro");
    assert.equal(r.body.mode.maxActivePairs, 66);
    let lic = await request("/api/license/status");
    assert.equal(lic.body.edition, "pro");
    assert.equal(lic.body.maxActivePairs, 66);

    // В PRO: валидация 400, сохранение/удаление, поля модели больше нет (404).
    r = await request("/api/settings/ai/gemini", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ value: "bad key with spaces" }),
    });
    assert.equal(r.status, 400);

    const rawGemini = "GeminiKey_Test_1234";
    r = await request("/api/settings/ai/gemini", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ value: rawGemini }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.freeAi.gemini.mask, "…1234");
    assert.ok(!r.text.includes(rawGemini));
    // Ключ записан в оба окружения (live и testnet).
    assert.match(fs.readFileSync(ENV_FILE, "utf8"), new RegExp(`^GEMINI_API_KEY=${rawGemini}$`, "m"));
    assert.match(
      fs.readFileSync(testnetEnvFile, "utf8"),
      new RegExp(`^GEMINI_API_KEY=${rawGemini}$`, "m"),
    );

    r = await request("/api/settings/ai/paid_model", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ value: "openai/gpt-4o-mini" }),
    });
    assert.equal(r.status, 404);

    r = await request("/api/settings/ai/openrouter_paid", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ value: "sk-or-v1-paidkey1234" }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.paidAi.openrouterKey.mask, "…1234");
    assert.equal("model" in r.body.paidAi, false);

    r = await request("/api/settings/ai/gemini", {
      method: "DELETE",
      headers: { Cookie: cookie },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.freeAi.gemini.configured, false);
    assert.match(fs.readFileSync(ENV_FILE, "utf8"), /^GEMINI_API_KEY=$/m);
    assert.match(fs.readFileSync(testnetEnvFile, "utf8"), /^GEMINI_API_KEY=$/m);

    r = await request("/api/settings/mode", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ edition: "free" }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.mode.edition, "free");
    assert.equal(r.body.mode.maxActivePairs, 1);
    lic = await request("/api/license/status");
    assert.equal(lic.body.edition, "free");
    assert.equal(lic.body.maxActivePairs, 1);

    r = await request("/api/settings/mode", {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ edition: "gold" }),
    });
    assert.equal(r.status, 400);

    // Logout очищает cookie на клиенте.
    r = await request("/api/settings/logout", {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("set-cookie") || "", /Max-Age=0/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(ENV_FILE, { force: true });
    fs.rmSync(testnetEnvFile, { force: true });
    fs.rmSync(SITE_FILE, { force: true });
  }
});
