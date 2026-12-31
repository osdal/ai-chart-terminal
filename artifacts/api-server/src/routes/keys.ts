import { Router } from "express";
import { requireSettingsAuth } from "../lib/settingsAuth";
import { getBinanceEnv } from "../grid-orders-lib";
import { isRealValue, updateEnvValues } from "../lib/settingsStore";

const router = Router();

// Старый роут ключей оставлен для совместимости, но теперь защищён тем же
// паролем настроек, что и /api/settings/*.
router.use(requireSettingsAuth);

function status() {
  const { apiKey, apiSecret } = getBinanceEnv();
  const configured = isRealValue(apiKey) && isRealValue(apiSecret);
  return { configured, mask: configured ? `…${apiKey.slice(-4)}` : null };
}

router.get("/", (_req, res) => { res.json(status()); });

router.post("/", (req, res) => {
  // Только JSON: чужой сайт не сможет отправить ключи обычной формой.
  if (!req.is("application/json")) { res.status(415).json({ error: "JSON only" }); return; }
  const values: Record<string, string> = {
    BINANCE_API_KEY: String(req.body?.apiKey ?? "").trim(),
    BINANCE_API_SECRET: String(req.body?.apiSecret ?? "").trim(),
  };
  if (!Object.values(values).every(v => /^[A-Za-z0-9]{16,128}$/.test(v))) {
    res.status(400).json({ error: "Проверьте ключ и secret: только латиница и цифры" }); return;
  }
  try {
    updateEnvValues(values);
  } catch {
    res.status(500).json({ error: "Не удалось записать файл с ключами" }); return;
  }
  res.json(status());
});

export default router;
