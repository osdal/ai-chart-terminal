import { useState } from "react";
import {
  activateLicense,
  checkLicense,
  type LicenseStatus,
} from "./hooks/useApi";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card, CardContent } from "./components/ui/card";
import { fmtKyiv } from "./lib/kyivTime";
import { AlertTriangle, CheckCircle2, ExternalLink, KeyRound, RefreshCw } from "lucide-react";

function shortInstallation(id: string | null): string {
  if (!id) return "—";
  return id.length > 22 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
}

function statusBadge(license: LicenseStatus) {
  if (license.edition === "free") {
    return (
      <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">
        FREE
      </Badge>
    );
  }
  if (license.status === "active") {
    return (
      <Badge className="border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
        PRO · ACTIVE
      </Badge>
    );
  }
  if (license.status === "expired") {
    return (
      <Badge className="border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-300">
        PRO · EXPIRED
      </Badge>
    );
  }
  if (license.status === "revoked" || license.status === "invalid") {
    return (
      <Badge className="border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-300">
        PRO · {license.status === "revoked" ? "REVOKED" : "INVALID"}
      </Badge>
    );
  }
  return (
    <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#c9d1d9]">
      PRO · NOT ACTIVATED
    </Badge>
  );
}

export default function LicensePanel({
  license,
  onChange,
}: {
  license: LicenseStatus | null;
  onChange: (next: LicenseStatus) => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"activate" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  if (!license) return null;

  if (license.demo) {
    return (
      <Card className="border border-[#2b3440] bg-[#161b22]">
        <CardContent className="flex flex-wrap items-center gap-2 px-4 py-3">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <span className="text-sm font-semibold text-[#e6edf3]">TESTNET</span>
          <Badge className="border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
            ДЕМО PRO
          </Badge>
          <span className="text-xs text-emerald-300">лицензия не нужна</span>
          <span className="text-xs text-[#8b949e]">
            66 пар, авторежим и автоматический ИИ доступны без оплаты. На LIVE нужна лицензия PRO.
          </span>
        </CardContent>
      </Card>
    );
  }

  if (license.hostedSite) {
    const pro = license.edition === "pro";
    return (
      <Card className="border border-[#2b3440] bg-[#161b22]">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {pro ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <KeyRound className="h-4 w-4 text-[#8b949e]" />
            )}
            <span className="text-sm font-semibold text-[#e6edf3]">Режим сайта</span>
            {statusBadge(license)}
            <span className="text-xs text-[#8b949e]">
              {pro ? "доступны все 66 пар одновременно" : "одновременно активна 1 пара"}
            </span>
          </div>
          <a
            href="/settings"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#2b3440] px-2.5 py-1.5 text-xs text-[#c9d1d9] transition hover:bg-[#21262d]"
            title="Переключение Free/PRO и ключи — на защищённой странице настроек"
          >
            Переключить в настройках
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </CardContent>
      </Card>
    );
  }

  const isPro = license.edition === "pro";
  const active = license.status === "active";
  const blocked = isPro && !license.canStartNewEntries;

  const doActivate = async () => {
    const value = code.trim();
    if (!value) {
      setError("Введите код активации из кабинета /pro.");
      return;
    }
    setBusy("activate");
    setError(null);
    setMessage(null);
    try {
      const res = await activateLicense(value);
      onChange(res);
      setCode("");
      if (res.status === "active") {
        setMessage(`Лицензия PRO активирована. Доступно пар одновременно: ${res.maxActivePairs}.`);
      } else {
        setMessage(res.message || "Лицензия активирована.");
      }
    } catch (e: any) {
      setError(String(e?.message || "Не удалось активировать лицензию"));
    } finally {
      setBusy(null);
    }
  };

  const doCheck = async () => {
    setBusy("check");
    setError(null);
    setMessage(null);
    try {
      const res = await checkLicense();
      onChange(res);
      if (res.status === "active") {
        setMessage(`Лицензия активна до ${fmtKyiv(res.paidUntil)} (Киев).`);
      } else if (res.lastCheckError) {
        setError(res.lastCheckError);
      } else {
        setMessage(res.message || "Проверка лицензии выполнена.");
      }
    } catch (e: any) {
      setError(String(e?.message || "Не удалось проверить лицензию"));
    } finally {
      setBusy(null);
    }
  };

  if (!isPro) {
    return (
      <Card className="border border-[#2b3440] bg-[#161b22]">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#8b949e]" />
            <span className="text-sm font-semibold text-[#e6edf3]">Лицензия</span>
            {statusBadge(license)}
            <span className="text-xs text-[#8b949e]">
              одновременно активна <b className="font-mono text-[#e6edf3]">1</b> пара
            </span>
          </div>
          <a
            href={license.manageUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#2b3440] px-2.5 py-1.5 text-xs text-[#c9d1d9] transition hover:bg-[#21262d]"
            title="PRO-версия: все 66 пар одновременно, лицензия активируется кодом"
          >
            PRO · 66 пар на ai-chart.duckdns.org/pro
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className={`border ${blocked ? "border-red-500/40" : "border-[#2b3440]"} bg-[#161b22]`}>
      <CardContent className="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {blocked ? (
              <AlertTriangle className="h-4 w-4 text-red-400" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            )}
            <span className="text-sm font-semibold text-[#e6edf3]">Лицензия</span>
            {statusBadge(license)}
            {active && (
              <span className="text-xs text-[#8b949e]">
                до <b className="font-mono text-[#e6edf3]">{fmtKyiv(license.paidUntil)}</b> (Киев)
                {" · "}пар одновременно:{" "}
                <b className="font-mono text-emerald-300">{license.maxActivePairs}</b>
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={doCheck}
              disabled={busy !== null}
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${busy === "check" ? "animate-spin" : ""}`} />
              {busy === "check" ? "Проверка..." : "Проверить"}
            </Button>
            <a
              href={license.manageUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2b3440] px-2.5 py-1.5 text-xs text-[#c9d1d9] transition hover:bg-[#21262d]"
            >
              {active ? "Продлить в /pro" : "Кабинет /pro"}
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#8b949e]">
          {license.username && (
            <span>
              Telegram: <b className="font-mono text-[#c9d1d9]">@{license.username}</b>
            </span>
          )}
          <span>
            Installation ID:{" "}
            <b className="font-mono text-[#c9d1d9]" title={license.installationId || ""}>
              {shortInstallation(license.installationId)}
            </b>
          </span>
          {license.lastCheckAt && (
            <span>
              Проверка: <b className="font-mono text-[#c9d1d9]">{fmtKyiv(license.lastCheckAt)}</b>
            </span>
          )}
        </div>

        {blocked && (
          <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {license.message ||
              "Лицензия PRO не активна. Новые входы и запуск пар заблокированы; управление открытыми позициями, Stop/Kill, закрытие и TP/SL продолжают работать."}
          </div>
        )}

        {!active && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === "Enter") void doActivate();
              }}
              placeholder="PRO-XXXX-XXXX-XXXX"
              disabled={busy !== null}
              className="w-full rounded-md border border-[#2b3440] bg-[#0d1117] px-3 py-1.5 font-mono text-sm tracking-wider text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656] sm:max-w-xs"
            />
            <Button
              size="sm"
              onClick={doActivate}
              disabled={busy !== null}
              className="bg-[#f0b90b] font-semibold text-[#0d1117] hover:bg-[#f0b90b]/90"
            >
              <KeyRound className="mr-1.5 h-3.5 w-3.5" />
              {busy === "activate" ? "Активация..." : "Активировать"}
            </Button>
            <span className="text-[11px] text-[#6e7681]">
              Код активации — в кабинете /pro после оплаты USDT BEP20
            </span>
          </div>
        )}

        {error && (
          <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}
        {message && !error && (
          <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {message}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
