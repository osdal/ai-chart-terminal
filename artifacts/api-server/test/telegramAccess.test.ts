import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-access-test-"));
const CACHE_FILE = path.join(TMP_DIR, "telegram_registration_cache.json");
process.env.TELEGRAM_REGISTRATION_CACHE_FILE = CACHE_FILE;
process.env.TELEGRAM_REGISTRATION_TTL_SEC = "60";

interface MockResponse {
  status: number;
  body: unknown;
  delayMs?: number;
}

test("telegramRegistration: доступ по привязке Telegram, кэш и офлайн-fallback", async () => {
  let current: MockResponse = { status: 200, body: {} };
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    const send = () => {
      res.writeHead(current.status, { "Content-Type": "application/json" });
      res.end(typeof current.body === "string" ? current.body : JSON.stringify(current.body));
    };
    if (current.delayMs) setTimeout(send, current.delayMs);
    else send();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  process.env.REGISTRATION_API_URL = `http://127.0.0.1:${port}/bot-api/registration`;

  const reg = await import("../src/lib/telegramRegistration.ts");

  const activeBody = {
    installation_id: "install-test-0001",
    registered: true,
    user: {
      telegram_id: 123456789,
      telegram_username: "client_user",
      first_name: "Иван",
      last_name: null,
      status: "active",
      registered_at: "2026-12-31T10:00:00Z",
    },
    license: { active: true, paid_until: null, days_left: 0, installation_bound: true },
  };

  try {
    // 1. Свежий ответ сервиса: пользователь активен — доступ открыт.
    current = { status: 200, body: activeBody };
    let st = await reg.checkTelegramRegistration("install-test-0001");
    assert.equal(st.active, true);
    assert.equal(st.registered, true);
    assert.equal(st.source, "live");
    assert.equal(st.user?.telegram_username, "client_user");
    assert.equal(st.error, null);
    assert.equal(hits, 1);
    assert.equal(fs.existsSync(CACHE_FILE), true);
    const cachedJson = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    assert.equal(cachedJson.installation_id, "install-test-0001");
    assert.equal(cachedJson.registered, true);

    // 2. В пределах TTL сервис повторно не опрашивается.
    st = await reg.checkTelegramRegistration("install-test-0001");
    assert.equal(st.active, true);
    assert.equal(st.source, "cache");
    assert.equal(hits, 1);

    // 3. Блокировка пользователя: при обновлении доступ закрывается.
    current = {
      status: 200,
      body: {
        ...activeBody,
        user: { ...activeBody.user, status: "blocked" },
      },
    };
    st = await reg.checkTelegramRegistration("install-test-0001", { force: true });
    assert.equal(st.registered, true);
    assert.equal(st.active, false);
    assert.equal(st.source, "live");
    assert.equal(hits, 2);

    // 4. Возврат в active.
    current = { status: 200, body: activeBody };
    st = await reg.checkTelegramRegistration("install-test-0001", { force: true });
    assert.equal(st.active, true);
    assert.equal(st.source, "live");
    assert.equal(hits, 3);

    // 5. Сервис недоступен (HTTP 500): используется последний успешный кэш.
    current = { status: 500, body: { error: "boom" } };
    st = await reg.checkTelegramRegistration("install-test-0001", { force: true });
    assert.equal(st.active, true);
    assert.equal(st.registered, true);
    assert.equal(st.source, "cache");
    assert.ok(st.error && st.error.length > 0);

    // 6. Сервис недоступен, кэша для этой установки нет: fail-closed.
    current = { status: 500, body: { error: "boom" } };
    st = await reg.checkTelegramRegistration("install-test-unknown");
    assert.equal(st.active, false);
    assert.equal(st.registered, false);
    assert.equal(st.source, "none");
    assert.ok(st.error);

    // 7. Незарегистрированная установка: доступ закрыт.
    current = {
      status: 200,
      body: {
        installation_id: "install-test-0002",
        registered: false,
        user: null,
        license: { active: false, paid_until: null, days_left: 0, installation_bound: false },
      },
    };
    st = await reg.checkTelegramRegistration("install-test-0002");
    assert.equal(st.registered, false);
    assert.equal(st.active, false);
    assert.equal(st.source, "live");
    assert.equal(st.user, null);

    // 8. Битый ответ сервиса не пускает и не ломает обработчик.
    current = { status: 200, body: "not-json" };
    st = await reg.checkTelegramRegistration("install-test-0003");
    assert.equal(st.active, false);
    assert.equal(st.source, "none");
    assert.ok(st.error);

    // 9. Пустой ID установки.
    st = await reg.checkTelegramRegistration("");
    assert.equal(st.active, false);
    assert.equal(st.source, "none");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("requireTelegramAccess: коды ответов для active / blocked / unregistered / offline", async () => {
  const auth = await import("../src/lib/settingsAuth.ts");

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

  function state(patch: Record<string, unknown>) {
    return {
      installation_id: "install-test",
      registered: false,
      active: false,
      user: null,
      checked_at: null,
      source: "live",
      error: null,
      ...patch,
    } as any;
  }

  async function run(provider: () => Promise<any>) {
    const mw = auth.createTelegramAccessMiddleware(provider);
    const res = mockRes();
    let nextCalled = false;
    await mw({} as any, res as any, () => {
      nextCalled = true;
    });
    return { res, nextCalled };
  }

  // Активная привязка Telegram — пускаем.
  let r = await run(async () =>
    state({
      registered: true,
      active: true,
      user: { telegram_id: 1, telegram_username: "u", first_name: null, last_name: null, status: "active", registered_at: null },
    }),
  );
  assert.equal(r.nextCalled, true);
  assert.equal(r.res.statusCode, 200);

  // Заблокированный пользователь — 403.
  r = await run(async () =>
    state({
      registered: true,
      active: false,
      user: { telegram_id: 1, telegram_username: "u", first_name: null, last_name: null, status: "blocked", registered_at: null },
    }),
  );
  assert.equal(r.nextCalled, false);
  assert.equal(r.res.statusCode, 403);
  assert.equal(r.res.body.code, "telegram_account_blocked");

  // Не зарегистрирована — 401 с понятным кодом.
  r = await run(async () => state({ registered: false, active: false }));
  assert.equal(r.nextCalled, false);
  assert.equal(r.res.statusCode, 401);
  assert.equal(r.res.body.code, "telegram_registration_required");

  // Сервис недоступен и кэша нет — 503.
  r = await run(async () =>
    state({ source: "none", error: "Сервис регистрации недоступен." }),
  );
  assert.equal(r.nextCalled, false);
  assert.equal(r.res.statusCode, 503);
  assert.equal(r.res.body.code, "registration_service_unavailable");

  // Провайдер бросил исключение — fail-closed 503.
  r = await run(async () => {
    throw new Error("network down");
  });
  assert.equal(r.nextCalled, false);
  assert.equal(r.res.statusCode, 503);
});
