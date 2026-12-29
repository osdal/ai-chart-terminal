import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Lock, RefreshCw } from "lucide-react";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";
import { registrationStatus, type RegistrationStatus } from "./hooks/useApi";

const inputCls =
  "w-full rounded-md border border-[#2b3440] bg-[#0d1117] px-3 py-1.5 text-sm text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656]";

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e || "Неизвестная ошибка");
}

/**
 * Карточка регистрации через Telegram для клиентской локальной установки.
 * Вставляется в Dashboard, когда у клиента есть installation_id и нет хост-сайта.
 * Даёт ссылку на https://osdal.duckdns.org/scalper-register/?install=<installationId>
 * и показывает статус привязки установки (регистрация + лицензия).
 */
export default function RegistrationCard({ installationId }: { installationId: string | null }) {
  if (!installationId) return null;
  return <RegistrationCardInner installationId={installationId} />;
}

/**
 * Внутренний компонент с хуками: вынесен отдельно, чтобы не нарушать
 * Rules of Hooks при раннем return null выше.
 */
function RegistrationCardInner({ installationId }: { installationId: string }) {
  const [status, setStatus] = useState<RegistrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);

  const registerUrl = `https://osdal.duckdns.org/scalper-register/?install=${encodeURIComponent(installationId)}`;

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        const s = await registrationStatus(installationId);
        if (alive) setStatus(s);
      } catch (e) {
        if (alive) setError(errorMessage(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [installationId]);

  const refresh = async () => {
    setCheckBusy(true);
    try {
      setError(null);
      const s = await registrationStatus(installationId);
      setStatus(s);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCheckBusy(false);
    }
  };

  const registered = status?.registered ?? false;
  const licActive = status?.license.active ?? false;
  const daysLeft = status?.license.days_left ?? 0;
  const paidUntil = status?.license.paid_until ?? null;
  const installationBound = status?.license.installation_bound ?? false;

  return (
    <Card className="border border-[#2b3440] bg-[#161b22]">
      <CardHeader className="px-4 pb-2 pt-4">
        <CardTitle className="flex items-center gap-2 text-base text-[#e6edf3]">
          <Lock className="h-4 w-4 text-[#f0b90b]" />
          Привязка установки к Telegram
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 px-4 pb-4">
        <p className="text-[11px] leading-relaxed text-[#8b949e]">
          После установки бота зарегистрируйтесь через Telegram, чтобы я видел ваши данные и лицензию.
          Перейдите по ссылке ниже (она содержит ID вашей установки):
        </p>
        <div className="flex items-center gap-2">
          <input
            type="text"
            readOnly
            value={registerUrl}
            className={`${inputCls} text-[11px] font-mono text-[#c9d1d9] cursor-pointer`}
            title="Ссылка на регистрацию"
          />
          <Button
            size="sm"
            onClick={() => {
              navigator.clipboard.writeText(registerUrl);
            }}
            className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            title="Скопировать ссылку"
          >
            <ExternalLink className="mr-1 h-3 w-3" />Копировать
          </Button>
          <a
            href={registerUrl}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 rounded border border-[#f0b90b] bg-[#f0b90b] px-2.5 py-1.5 text-xs font-semibold text-[#0d1117] hover:bg-[#f0b90b]/90"
          >
            Открыть регистрацию <ExternalLink className="h-3 w-3" />
          </a>
        </div>

        <div className="border-t border-[#2b3440] pt-3">
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-[11px] text-[#8b949e]">Статус установки:</span>
            {checkBusy ? (
              <RefreshCw className="h-3 w-3 animate-spin" />
            ) : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void refresh()}
                className="text-[10px] p-0.5 text-[#8b949e] hover:text-[#c9d1d9]"
                title="Обновить статус"
              >
                <RefreshCw className="h-3 w-3" />
              </Button>
            )}
          </div>

          {loading && (
            <div className="flex items-center gap-2 text-xs text-[#8b949e]">
              <RefreshCw className="h-3 w-3 animate-spin" /> Проверяю статус…
            </div>
          )}

          {!loading && error && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          {!loading && !error && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
              <span className="flex items-center gap-1">
                {registered ? (
                  <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-3 w-3 text-amber-400" />
                )}
                {registered
                  ? "Зарегистрирован через Telegram"
                  : "Ещё не зарегистрирован"}
              </span>
              <span className="flex items-center gap-1">
                {licActive ? (
                  <span className="text-emerald-300">PRO активно</span>
                ) : (
                  <span className="text-[#8b949e]">Лицензия не активна</span>
                )}
                {paidUntil && licActive && (
                  <span className="text-[#8b949e]">· до {formatKyiv(paidUntil)}</span>
                )}
                {licActive && daysLeft && (
                  <span className="text-[#8b949e]">· {daysLeft} дн.</span>
                )}
              </span>
              <span className="flex items-center gap-1">
                {installationBound ? (
                  <span className="text-emerald-300">установка привязана</span>
                ) : (
                  <span className="text-[#8b949e]">установка не привязана</span>
                )}
              </span>
              <span className="flex items-center gap-1 font-mono text-xs text-[#6e7681]">
                ID: {shortInstallation(installationId)}
              </span>
            </div>
          )}

          {!registered && !loading && !error && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              Пройдите регистрацию по ссылке выше — после привязки ваша установка и лицензия
              будут видны на админ-странице <span className="font-mono">/users</span>.
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function shortInstallation(id: string): string {
  if (!id) return "—";
  return id.length > 22 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
}

function formatKyiv(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso.endsWith("Z") ? iso : iso + "Z");
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString("ru-RU", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  } catch {
    return "—";
  }
}
