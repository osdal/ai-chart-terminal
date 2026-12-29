import { useEffect, useState } from "react";
import { getApiBase } from "./lib/envMode";

const API = `${getApiBase()}/keys`;

export default function KeysPanel() {
  const [mask, setMask] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [apiKey, setKey] = useState("");
  const [apiSecret, setSecret] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    fetch(API).then(r => r.json())
      .then(s => { setMask(s.mask); setOpen(!s.configured); })
      .catch(() => setMsg("API недоступен"));
  }, []);

  async function save() {
    try {
      const r = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey, apiSecret }),
      });
      const s = await r.json();
      if (!r.ok) { setMsg(s.error); return; }
      setMask(s.mask); setKey(""); setSecret(""); setOpen(false);
      setMsg("Сохранено. Если бот был запущен, нажмите Stop и Start.");
    } catch {
      setMsg("Не удалось сохранить");
    }
  }

  const input = "border rounded px-2 py-1 bg-transparent min-w-0 flex-1";
  return (
    <div className="p-3 border-b text-sm flex flex-wrap items-center gap-2">
      <button className="border rounded px-3 py-1" onClick={() => setOpen(!open)}>
        Ключи Binance {mask ?? "не заданы"}
      </button>
      {open && <>
        <input className={input} placeholder="API key" autoComplete="off" value={apiKey} onChange={e => setKey(e.target.value)} />
        <input className={input} placeholder="API secret" type="password" autoComplete="new-password" value={apiSecret} onChange={e => setSecret(e.target.value)} />
        <button className="border rounded px-3 py-1" onClick={save}>Сохранить</button>
        <span>Право на вывод у ключа отключите.</span>
      </>}
      {msg && <span>{msg}</span>}
    </div>
  );
}
