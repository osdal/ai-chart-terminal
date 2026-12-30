import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "settings-http-"));
const ENV_DIR = path.join(TMP_DIR, "env");
const CONFIG_DIR = path.join(TMP_DIR, "configs");

process.env.BOT_ENV = "live";
process.env.SETTINGS_ENV_DIR = ENV_DIR;
process.env.BOT_CONFIG_DIR = CONFIG_DIR;
process.env.BOT_SETTINGS_DIR = path.join(TMP_DIR, "data");
process.env.GLOBAL_LIMITS_FILE_PATH = path.join(TMP_DIR, "data", "global_limits_live.json");
process.env.MAX_CHAIN_LEGS_FILE = path.join(TMP_DIR, "data", "max_chain_legs.json");
process.env.BOT_SETTINGS_SKIP_DB = "1";
const SITE_FILE = path.join(TMP_DIR, "site_mode_live.json");
process.env.SITE_MODE_FILE = SITE_FILE;
process.env.SETTINGS_PASSWORD = "Test-Password-123";
process.env.SETTINGS_ADMIN_TOKEN = "admin-token-abc";
delete process.env.SETTINGS_SESSION_SECRET;
delete process.env.SETTINGS_SESSION_TTL_SEC;

fs.mkdirSync(ENV_DIR, { recursive: true });
fs.mkdirSync(CONFIG_DIR, { recursive: true });
fs.writeFileSync(path.join(CONFIG_DIR, "config_dummy.yaml"), "symbol: DUMMY\nleverage: 10\n");
fs.rmSync(SITE_FILE, { force: true });

test("HTTP /api/settings: manual-defaults публичный, bots, binance/:env", async () => {
  const express = (await import("express")).default;
  const settingsRouter = (await import("../src/routes/settings.ts")).default;

  const app = express();
  app.use(express.json());
  app.use("/api/settings", settingsRouter);

  const server = await new Promise<any>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(urlPath: string, init: RequestInit = {}) {
    const r = await fetch(`${base}${urlPath}`, init);
    const text = await r.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { status: r.status, body, text };
  }

  const authed = {
    "Content-Type": "application/json",
    "x-admin-token": "admin-token-abc",
  };

  try {
    // Публичный эндпоинт дефолтов ручной заявки.
    let r = await request("/api/settings/public/manual-defaults");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { volumeUsd: 10, slPct: 0.5, tpPct: 1 });

    // Секреты в /bots запрещены.
    r = await request("/api/settings/bots", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ settings: { apiKey: "leak" } }),
    });
    assert.equal(r.status, 400);
    assert.match(r.text, /Ключи и секреты/);

    // Сохранение runtime-настройки через /bots.
    r = await request("/api/settings/bots", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ settings: { manual_default_volume_usd: 42 } }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(Array.isArray(r.body.botSettings.settings));
    assert.ok(r.body.botSettings.settings.some((s: any) => s.key === "manual_default_volume_usd"));

    r = await request("/api/settings/public/manual-defaults");
    assert.equal(r.body.volumeUsd, 42);

    // Ключи Binance testnet пишутся в .env.testnet, не в .env.live.
    r = await request("/api/settings/binance/testnet", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ apiKey: "ABCDEFGHIJKLMNOPQRST", apiSecret: "SECRETSECRETSECRET1234" }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.binanceEnvs.testnet.apiKey.configured, true);
    assert.equal(r.body.binanceEnvs.live.apiKey.configured, false);
    const testnetEnv = path.join(ENV_DIR, ".env.testnet");
    assert.ok(fs.existsSync(testnetEnv));
    const testnetText = fs.readFileSync(testnetEnv, "utf8");
    assert.match(testnetText, /^BINANCE_API_KEY=ABCDEFGHIJKLMNOPQRST$/m);
    const liveEnv = path.join(ENV_DIR, ".env.live");
    assert.ok(!fs.existsSync(liveEnv) || !fs.readFileSync(liveEnv, "utf8").includes("ABCDEFGHIJKLMNOPQRST"));

    // Удаление ключей testnet.
    r = await request("/api/settings/binance/testnet", { method: "DELETE", headers: authed });
    assert.equal(r.status, 200);
    assert.equal(r.body.binanceEnvs.testnet.apiKey.configured, false);

    // POST /restart-bots требует аутентификации.
    r = await request("/api/settings/restart-bots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(r.status, 401);

    // С аутентификацией: без инициализированной БД (нет таблицы bots)
    // обработчик должен ответить 500 с ok:false, а не упасть.
    r = await request("/api/settings/restart-bots", {
      method: "POST",
      headers: authed,
      body: JSON.stringify({}),
    });
    assert.ok([200, 500].includes(r.status));
    if (r.status === 200) {
      assert.equal(r.body.ok, true);
      assert.ok(Array.isArray(r.body.restarted));
    } else {
      assert.equal(r.body.ok, false);
    }

    // Неверный env в пути.
    r = await request("/api/settings/binance/prod", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ apiKey: "ABCDEFGHIJKLMNOPQRST", apiSecret: "SECRETSECRETSECRET1234" }),
    });
    assert.equal(r.status, 400);

    // Неизвестная настройка в /bots.
    r = await request("/api/settings/bots", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ settings: { no_such_key: 1 } }),
    });
    assert.equal(r.status, 400);

    // AI-настройки в FREE заблокированы (только в PRO).
    r = await request("/api/settings/ai/gemini", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ value: "GeminiKey_Test_1234" }),
    });
    assert.equal(r.status, 403);
    r = await request("/api/settings/ai/gemini", {
      method: "DELETE",
      headers: authed,
    });
    assert.equal(r.status, 403);

    // В PRO(saved через переключатель сайта) AI-ключи сохраняются, а поля модели нет.
    r = await request("/api/settings/mode", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ edition: "pro" }),
    });
    assert.equal(r.status, 200);

    r = await request("/api/settings/ai/paid_model", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ value: "openai/gpt-4o-mini" }),
    });
    assert.equal(r.status, 404);

    r = await request("/api/settings/ai/gemini", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ value: "GeminiKey_Test_1234" }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.freeAi.gemini.mask, "…1234");
    assert.ok(!r.text.includes("GeminiKey_Test_1234"));
    // AI-ключ общий: записан и в live, и в testnet.
    assert.match(
      fs.readFileSync(path.join(ENV_DIR, ".env.live"), "utf8"),
      /^GEMINI_API_KEY=GeminiKey_Test_1234$/m,
    );
    assert.match(
      fs.readFileSync(path.join(ENV_DIR, ".env.testnet"), "utf8"),
      /^GEMINI_API_KEY=GeminiKey_Test_1234$/m,
    );

    r = await request("/api/settings/ai/gemini", {
      method: "DELETE",
      headers: authed,
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.freeAi.gemini.configured, false);
    assert.match(fs.readFileSync(path.join(ENV_DIR, ".env.live"), "utf8"), /^GEMINI_API_KEY=$/m);
    assert.match(fs.readFileSync(path.join(ENV_DIR, ".env.testnet"), "utf8"), /^GEMINI_API_KEY=$/m);

    r = await request("/api/settings/mode", {
      method: "PUT",
      headers: authed,
      body: JSON.stringify({ edition: "free" }),
    });
    assert.equal(r.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
