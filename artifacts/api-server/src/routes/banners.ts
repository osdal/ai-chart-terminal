import { Router } from "express";
import { requireSettingsAuth } from "../lib/settingsAuth";
import { getLicenseToken } from "../lib/license";
import { SITE_ADMIN_MODE } from "../edition";

// Центральный сервис баннеров: pro-billing.
//  - показ баннеров (сайт и все локальные установки) — общий: все активные
//    баннеры пользователей с оплатой через публичные /banners/public/*;
//  - управление и статистика — только свои баннеры через /banners/* с токеном
//    лицензии из локального хранилища (на сайте управление отключено).
const BILLING_API_URL = (
  process.env.PRO_BILLING_API_URL ||
  "https://ai-chart.duckdns.org/pro-api"
).replace(/\/+$/, "");

function proxyToBilling(path: string, init: RequestInit = {}, token?: string | null): Promise<Response> {
  const hdrs: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  const lic = token === undefined ? getLicenseToken() : token;
  if (lic) hdrs["X-License-Token"] = lic;
  return fetch(`${BILLING_API_URL}${path}`, { ...init, headers: hdrs });
}

async function sendJson(res: import("express").Response, r: Response): Promise<void> {
  const text = await r.text();
  if (!r.ok) {
    res
      .status(r.status)
      .set("Content-Type", r.headers.get("content-type") || "application/json; charset=utf-8")
      .send(text);
    return;
  }
  res.status(r.status).json(JSON.parse(text));
}

async function copyResponse(res: import("express").Response, r: Response): Promise<void> {
  if (r.status >= 300 && r.status < 400) {
    res.setHeader("Location", r.headers.get("location") || "/");
    res.status(r.status);
    return;
  }
  const contentType = r.headers.get("content-type") || "application/json";
  if (contentType.startsWith("image/")) {
    const buf = Buffer.from(await r.arrayBuffer());
    res.status(r.status).set("Content-Type", contentType).send(buf);
    return;
  }
  const text = await r.text();
  res.status(r.status).set("Content-Type", contentType).send(text);
}

const router = Router();

// ── публичные маршруты (без настройки /settings) ────────────────────────────

router.get("/active", async (_req, res) => {
  try {
    const r = await proxyToBilling("/banners/public", {}, null);
    await sendJson(res, r);
  } catch {
    res.status(502).json({ ok: false, error: "central_service_unavailable" });
  }
});

router.post("/impression", async (req, res) => {
  try {
    const r = await proxyToBilling(
      "/banners/public/impression",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req.body || {}),
      },
      null,
    );
    await sendJson(res, r);
  } catch {
    res.status(502).json({ ok: false, error: "central_service_unavailable" });
  }
});

router.get("/click/:id", async (req, res) => {
  try {
    const r = await proxyToBilling(
      `/banners/public/click/${req.params.id}`,
      { redirect: "manual" },
      null,
    );
    await copyResponse(res, r);
  } catch {
    res.status(502).json({ ok: false, error: "central_service_unavailable" });
  }
});

router.get("/file/:id/:filename", async (req, res) => {
  try {
    const r = await proxyToBilling(
      `/banners/public/file/${req.params.id}/${req.params.filename}`,
      {},
      null,
    );
    await copyResponse(res, r);
  } catch {
    res.status(502).json({ ok: false, error: "central_service_unavailable" });
  }
});

// ── управление баннерами: защищено настройками /settings ─────────────────────
router.use(requireSettingsAuth);

router.use("/manage", (_req, res, next) => {
  if (SITE_ADMIN_MODE) {
    res.status(403).json({
      ok: false,
      error: "hosted_site",
      message: "Управление баннерами доступно только в локальном дашборде с активной PRO-лицензией.",
    });
    return;
  }
  if (!getLicenseToken()) {
    res.status(403).json({
      ok: false,
      error: "license_required",
      message: "Управление баннерами доступно в локальном дашборде с активной PRO-лицензией.",
    });
    return;
  }
  next();
});

router.get("/manage", async (_req, res) => {
  try {
    const r = await proxyToBilling("/banners");
    await sendJson(res, r);
  } catch {
    res.status(502).json({ ok: false, error: "central_service_unavailable" });
  }
});

router.post("/manage", async (req, res) => {
  try {
    const r = await proxyToBilling("/banners", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body || {}),
    });
    await sendJson(res, r);
  } catch {
    res.status(502).json({ ok: false, error: "central_service_unavailable" });
  }
});

router.put("/manage/:id", async (req, res) => {
  try {
    const r = await proxyToBilling(`/banners/${req.params.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body || {}),
    });
    await sendJson(res, r);
  } catch {
    res.status(502).json({ ok: false, error: "central_service_unavailable" });
  }
});

router.delete("/manage/:id", async (req, res) => {
  try {
    const r = await proxyToBilling(`/banners/${req.params.id}`, { method: "DELETE" });
    await sendJson(res, r);
  } catch {
    res.status(502).json({ ok: false, error: "central_service_unavailable" });
  }
});

export default router;
