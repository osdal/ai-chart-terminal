import { Router } from "express";
import { requireSettingsAuth } from "../lib/settingsAuth";
import {
  AutoModeError,
  getAutoModeHistory,
  getAutoModeStatus,
  updateAutoModeSettings,
} from "../lib/autoMode";

const router = Router();

// Те же правила доступа, что и у /settings (cookie-сессия / Telegram-регистрация).
router.use(requireSettingsAuth);

router.get("/", (_req, res) => {
  res.json(getAutoModeStatus());
});

router.get("/history", (_req, res) => {
  res.json({ history: getAutoModeHistory() });
});

router.put("/", async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    res.status(400).json({
      ok: false,
      error: "Ожидается JSON-объект настроек авторежима.",
    });
    return;
  }
  try {
    const status = await updateAutoModeSettings(body as Record<string, unknown>);
    res.json({ ok: true, ...status });
  } catch (e) {
    if (e instanceof AutoModeError) {
      res.status(e.status).json({
        ok: false,
        ...(e.code ? { code: e.code } : {}),
        error: e.message,
      });
      return;
    }
    res.status(500).json({
      ok: false,
      error: e instanceof Error && e.message ? e.message : String(e),
    });
  }
});

export default router;
