import { Router } from "express";
import { requireSettingsAuth } from "../lib/settingsAuth";
import { SITE_ADMIN_MODE } from "../edition";
import {
  UpdateError,
  beginUpdateInstall,
  checkForUpdates,
  getAgentInfo,
  getUpdatesStatus,
  isInstallInProgress,
  maybeCheckUpdatesInBackground,
  readInstallStatus,
} from "../lib/updates";
import { currentAppVersion } from "../lib/version";

const router = Router();

// Те же правила доступа, что и у /settings (HttpOnly cookie / админ-токен).
router.use(requireSettingsAuth);

router.get("/status", (_req, res) => {
  if (!SITE_ADMIN_MODE) maybeCheckUpdatesInBackground();
  res.json(getUpdatesStatus());
});

router.post("/check", async (_req, res) => {
  if (SITE_ADMIN_MODE) {
    res.status(403).json({
      ok: false,
      code: "hosted_site",
      error: "Обновления доступны только в локальной установке.",
    });
    return;
  }
  try {
    await checkForUpdates();
    res.json({ ok: true, ...getUpdatesStatus() });
  } catch (e) {
    res.status(502).json({
      ok: false,
      code: e instanceof UpdateError ? e.code : "update_check_failed",
      error: e instanceof Error && e.message ? e.message : String(e),
    });
  }
});

router.post("/install", async (_req, res) => {
  if (SITE_ADMIN_MODE) {
    res.status(403).json({
      ok: false,
      code: "hosted_site",
      error: "Обновления доступны только в локальной установке.",
    });
    return;
  }
  try {
    const result = await beginUpdateInstall();
    res.json(result);
  } catch (e) {
    if (e instanceof UpdateError) {
      res.status(e.status).json({ ok: false, code: e.code, error: e.message });
      return;
    }
    res.status(500).json({
      ok: false,
      error: e instanceof Error && e.message ? e.message : String(e),
    });
  }
});

router.get("/progress", (_req, res) => {
  const install = readInstallStatus();
  res.json({
    ok: true,
    agent: getAgentInfo(),
    status: install,
    in_progress: isInstallInProgress(install),
    currentVersion: currentAppVersion(),
  });
});

export default router;
