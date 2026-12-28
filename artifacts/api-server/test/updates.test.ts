import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "updates-test-"));
const DATA_DIR = path.join(TMP_DIR, "data");
const VERSION_FILE = path.join(TMP_DIR, "VERSION");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(VERSION_FILE, "2026.12.28.100000\n");
process.env.UPDATES_DATA_DIR = DATA_DIR;
process.env.APP_VERSION_FILE = VERSION_FILE;
process.env.SETTINGS_PASSWORD = "Test-Password-123";
process.env.SETTINGS_ADMIN_TOKEN = "admin-token-abc";
delete process.env.UPDATE_API_URL;
delete process.env.PRO_BILLING_API_URL;

test("version: чтение VERSION, сравнение версий", async () => {
  const v = await import("../src/lib/version.ts");
  assert.equal(v.currentAppVersion(), "2026.12.28.100000");
  assert.equal(v.isNewerVersion("2026.12.29.000001", "2026.12.28.100000"), true);
  assert.equal(v.isNewerVersion("2026.12.28.100000", "2026.12.28.100000"), false);
  assert.equal(v.isNewerVersion("2026.12.28.099999", "2026.12.28.100000"), false);
  assert.equal(v.compareVersions("1.10.0", "1.9.9") > 0, true);
  assert.equal(v.compareVersions("1.0.0", "1.0.0"), 0);
  fs.writeFileSync(VERSION_FILE, "v1.2.3-beta\n");
  assert.equal(v.currentAppVersion(), "v1.2.3-beta");
  fs.writeFileSync(VERSION_FILE, "2026.12.28.100000\n");
});

test("updates: URL архива, статус агента и статус установки из data/", async () => {
  const updates = await import("../src/lib/updates.ts");
  assert.equal(
    updates.resolveDownloadUrl("/download/ai-chart-terminal.zip", "https://ai-chart.duckdns.org/pro-api"),
    "https://ai-chart.duckdns.org/download/ai-chart-terminal.zip",
  );
  assert.equal(
    updates.resolveDownloadUrl("download/a.zip", "http://127.0.0.1:5110/pro-api/"),
    "http://127.0.0.1:5110/download/a.zip",
  );
  assert.equal(
    updates.resolveDownloadUrl("https://cdn.example/a.zip", "https://x.example/pro-api"),
    "https://cdn.example/a.zip",
  );

  // нет файлов — idle, агент не жив
  let st = updates.getUpdatesStatus();
  assert.equal(st.currentVersion, "2026.12.28.100000");
  assert.equal(st.install.state, "idle");
  assert.equal(st.installInProgress, false);
  assert.equal(st.agent.alive, false);
  assert.equal(st.enabled, false, "в этом репозитории SITE_ADMIN_MODE=true");

  // heartbeat свежий -> alive, старый -> not alive
  const now = new Date().toISOString();
  fs.writeFileSync(
    updates.updateAgentFile(),
    JSON.stringify({ pid: 123, heartbeat_at: now, started_at: now, version: "1.0.0" }),
  );
  assert.equal(updates.getAgentInfo().alive, true);
  fs.writeFileSync(
    updates.updateAgentFile(),
    JSON.stringify({ pid: 123, heartbeat_at: "2020-01-01T00:00:00Z" }),
  );
  assert.equal(updates.getAgentInfo().alive, false);

  // статус установки: in_progress / done / error
  fs.writeFileSync(
    updates.updateStatusFile(),
    JSON.stringify({ state: "building", request_id: "r1", progress: 150, message: "build" }),
  );
  st = updates.getUpdatesStatus();
  assert.equal(st.install.progress, 100);
  assert.equal(st.installInProgress, true);
  fs.writeFileSync(
    updates.updateStatusFile(),
    JSON.stringify({ state: "error", request_id: "r1", progress: 37, error: "sha mismatch" }),
  );
  st = updates.getUpdatesStatus();
  assert.equal(st.install.error, "sha mismatch");
  assert.equal(st.installInProgress, false);
});

test("HTTP /api/settings/updates: авторизация и hosted-режим", async () => {
  const express = (await import("express")).default;
  const updatesRouter = (await import("../src/routes/updates.ts")).default;
  const app = express();
  app.use(express.json());
  app.use("/api/settings/updates", updatesRouter);
  const server = await new Promise<any>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const authed = { "Content-Type": "application/json", "x-admin-token": "admin-token-abc" };
  try {
    let r = await fetch(`${base}/api/settings/updates/status`);
    assert.equal(r.status, 401);
    r = await fetch(`${base}/api/settings/updates/status`, { headers: authed });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.hostedSite, true);
    assert.equal(body.enabled, false);
    assert.equal(body.currentVersion, "2026.12.28.100000");

    r = await fetch(`${base}/api/settings/updates/check`, { method: "POST", headers: authed, body: "{}" });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "hosted_site");

    r = await fetch(`${base}/api/settings/updates/install`, { method: "POST", headers: authed, body: "{}" });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "hosted_site");

    r = await fetch(`${base}/api/settings/updates/progress`, { headers: authed });
    assert.equal(r.status, 200);
    const prog = await r.json();
    assert.equal(prog.in_progress, false);
    assert.equal(prog.currentVersion, "2026.12.28.100000");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
