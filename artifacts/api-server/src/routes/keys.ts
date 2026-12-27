import { Router } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { requireSettingsAuth } from "../lib/settingsAuth";

const router = Router();

// Старый роут ключей оставлен для совместимости, но теперь защищён тем же
// паролем настроек, что и /api/settings/*.
router.use(requireSettingsAuth);
const dir = path.dirname(fileURLToPath(import.meta.url));
const envName = (process.env.BOT_ENV || "testnet").trim().toLowerCase();
const envPath = path.resolve(dir, `../../../../.env.${envName}`);

const real = (v?: string) => !!v && !/^YOUR_|_HERE$/i.test(v);

function status() {
  const key = process.env.BINANCE_API_KEY;
  const configured = real(key) && real(process.env.BINANCE_API_SECRET);
  return { configured, mask: configured ? `…${key!.slice(-4)}` : null };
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
    const lines = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8").split(/\r?\n/) : [];
    for (const [name, value] of Object.entries(values)) {
      const i = lines.findIndex(l => l.startsWith(`${name}=`));
      if (i >= 0) lines[i] = `${name}=${value}`; else lines.push(`${name}=${value}`);
    }
    fs.writeFileSync(envPath, lines.join("\n"));
  } catch {
    res.status(500).json({ error: "Не удалось записать файл с ключами" }); return;
  }
  Object.assign(process.env, values);
  res.json(status());
});

export default router;
