import { Router } from "express";
import {
  activateLicenseCode,
  checkLicenseOnline,
  licenseStatus,
} from "../lib/license";

const router = Router();

router.get("/status", (_req, res) => {
  res.json(licenseStatus());
});

router.post("/activate", async (req, res) => {
  try {
    const status = await activateLicenseCode(String(req.body?.code ?? ""));
    res.json({ ok: true, ...status });
  } catch (e: any) {
    res.status(400).json({
      ok: false,
      error: e?.message || "Не удалось активировать лицензию",
    });
  }
});

router.post("/check", async (_req, res) => {
  try {
    const status = await checkLicenseOnline();
    res.json({ ok: true, ...status });
  } catch (e: any) {
    res.status(502).json({
      ok: false,
      error: e?.message || "Не удалось проверить лицензию",
    });
  }
});

export default router;
