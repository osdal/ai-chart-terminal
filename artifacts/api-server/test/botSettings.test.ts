import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "botsettings-test-"));
const CONFIG_DIR = path.join(TMP_DIR, "configs", "live");
const DATA_DIR = path.join(TMP_DIR, "data");

process.env.BOT_ENV = "live";
process.env.BOT_DIR = TMP_DIR;
process.env.BOT_CONFIG_DIR = CONFIG_DIR;
process.env.BOT_SETTINGS_DIR = DATA_DIR;
process.env.SETTINGS_ENV_DIR = TMP_DIR;
process.env.GLOBAL_LIMITS_FILE_PATH = path.join(DATA_DIR, "global_limits_live.json");
process.env.MAX_CHAIN_LEGS_FILE = path.join(DATA_DIR, "max_chain_legs.json");
process.env.BOT_SETTINGS_SKIP_DB = "1";

fs.mkdirSync(CONFIG_DIR, { recursive: true });
fs.writeFileSync(path.join(CONFIG_DIR, "config_btcusdt.yaml"), "symbol: BTCUSDT\nleverage: 10\n");
fs.writeFileSync(path.join(CONFIG_DIR, "config_ethusdt.yaml"), "symbol: ETHUSDT\nleverage: 10\n");

test("validateSettingUpdates: строгая валидация и tp1<=tp2", async () => {
  const bs = await import("../src/lib/botSettings.ts");

  const bad = bs.validateSettingUpdates({ unknown_key: 1 }, "live");
  assert.equal(bad.ok, false);

  const badType = bs.validateSettingUpdates({ leverage: 1.5 }, "live");
  assert.equal(badType.ok, false);

  const badBool = bs.validateSettingUpdates({ daily_loss_mode: "yes" }, "live");
  assert.equal(badBool.ok, false);

  const tpBoth = bs.validateSettingUpdates({ tp1_pct: 5, tp2_pct: 1 }, "live");
  assert.equal(tpBoth.ok, false);

  const tp1Only = bs.validateSettingUpdates({ tp1_pct: 5 }, "live");
  assert.equal(tp1Only.ok, false);

  const tp1Ok = bs.validateSettingUpdates({ tp1_pct: 0.5 }, "live");
  assert.equal(tp1Ok.ok, true);

  const empty = bs.validateSettingUpdates({}, "live");
  assert.equal(empty.ok, false);
});

test("botSettings: bulk-применение ко всем парам YAML и расхождения", async () => {
  const bs = await import("../src/lib/botSettings.ts");

  let view = bs.botSettingsView("live");
  assert.equal(view.totalPairs, 2);
  let leverageDef = view.settings.find((s) => s.key === "leverage");
  assert.ok(leverageDef);
  assert.equal(leverageDef.value, 10);

  fs.writeFileSync(path.join(CONFIG_DIR, "config_ethusdt.yaml"), "symbol: ETHUSDT\nleverage: 20\n");
  view = bs.botSettingsView("live");
  leverageDef = view.settings.find((s) => s.key === "leverage");
  assert.ok(leverageDef);
  // majority 10 -> одна пара (ETHUSDT) считается расхождением.
  assert.equal(leverageDef.differentPairs >= 1, true);
  assert.equal(leverageDef.differentPairs, 1);

  const result = await bs.saveBotSettings({ leverage: 25 });
  assert.equal(result.appliedPairs, 2);
  assert.ok(result.changedKeys.includes("leverage"));
  view = bs.botSettingsView("live");
  leverageDef = view.settings.find((s) => s.key === "leverage");
  assert.ok(leverageDef);
  assert.equal(leverageDef.value, 25);
  assert.equal(leverageDef.differentPairs, 0);

  for (const f of ["config_btcusdt.yaml", "config_ethusdt.yaml"]) {
    const data = fs.readFileSync(path.join(CONFIG_DIR, f), "utf8");
    assert.match(data, /leverage: 25/);
  }
});

test("runtime и manual defaults: сохранение через /settings", async () => {
  const bs = await import("../src/lib/botSettings.ts");
  const result = await bs.saveBotSettings({ manual_default_volume_usd: 55, manual_default_sl_pct: 0.7, manual_default_tp_pct: 1.5 });
  assert.deepEqual([...result.changedKeys].sort(), ["manual_default_sl_pct", "manual_default_tp_pct", "manual_default_volume_usd"]);
  const defaults = bs.publicManualOrderDefaults("live");
  assert.deepEqual(defaults, { volumeUsd: 55, slPct: 0.7, tpPct: 1.5 });
  const stored = bs.storedBotSetting("live", "manual_default_volume_usd");
  assert.equal(stored, 55);
  // Дефолты без сохранённых значений (другое окружение).
  assert.deepEqual(bs.publicManualOrderDefaults("other-env"), { volumeUsd: 10, slPct: 0.5, tpPct: 1 });
});

test("глобальные настройки: max_positions и max_position_loss_pct записываются в файл", async () => {
  const bs = await import("../src/lib/botSettings.ts");
  await bs.saveBotSettings({ max_positions: 5, max_position_loss_pct: 2 });
  const limits = JSON.parse(fs.readFileSync(bs.globalLimitsFilePath("live"), "utf8"));
  assert.equal(limits.max_positions, 5);
  assert.equal(limits.max_position_loss_pct, 2);
  const view = bs.botSettingsView("live");
  const maxPos = view.settings.find((s) => s.key === "max_positions");
  assert.ok(maxPos);
  assert.equal(maxPos.value, 5);
});

test("assertNoSecretsInSettings блокирует секретные ключи", async () => {
  const bs = await import("../src/lib/botSettings.ts");
  assert.throws(() => bs.assertNoSecretsInSettings({ apiKey: "x" }), /Ключи и секреты/);
  assert.doesNotThrow(() => bs.assertNoSecretsInSettings({ leverage: 5 }));
});

test("settingsStore: ключи Binance пишутся в .env.<env>, отдельно для live и testnet", async () => {
  const store = await import("../src/lib/settingsStore.ts");
  const livePath = store.envFilePathForEnv("live");
  const testnetPath = store.envFilePathForEnv("testnet");
  fs.writeFileSync(livePath, "BOT_ENV=live\n");
  fs.writeFileSync(testnetPath, "BOT_ENV=testnet\n");

  store.updateEnvValuesForEnv("testnet", { BINANCE_API_KEY: "TESTNETKEY123456", BINANCE_API_SECRET: "TESTNETSECRET1234" });
  const liveText = fs.readFileSync(livePath, "utf8");
  assert.ok(!liveText.includes("TESTNETKEY"));
  const testnetText = fs.readFileSync(testnetPath, "utf8");
  assert.match(testnetText, /^BINANCE_API_KEY=TESTNETKEY123456$/m);
  assert.match(testnetText, /^BINANCE_API_SECRET=TESTNETSECRET1234$/m);

  const view = store.binanceEnvironmentsView();
  assert.equal(view.live.apiKey.configured, false);
  assert.equal(view.testnet.apiKey.configured, true);
  assert.ok(!JSON.stringify(view).includes("TESTNETKEY"));
  assert.ok(view.testnet.apiKey.mask?.includes("3456"));

  store.updateEnvValuesForEnv("testnet", { BINANCE_API_KEY: "", BINANCE_API_SECRET: "" });
  const view2 = store.binanceEnvironmentsView();
  assert.equal(view2.testnet.apiKey.configured, false);
  assert.equal(view2.live.apiKey.configured, false);
});

test("manual defaults: публичный эндпоинт без секретов", async () => {
  const bs = await import("../src/lib/botSettings.ts");
  const defaults = bs.publicManualOrderDefaults("fresh-env");
  assert.deepEqual(defaults, { volumeUsd: 10, slPct: 0.5, tpPct: 1 });
});
