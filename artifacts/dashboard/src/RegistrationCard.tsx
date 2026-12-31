import { useEffect, useRef, useState } from "react";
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

const POLL_INTERVAL_MS = 4000;

/**
 * Карточка регистрации через Telegram для локальной установки.
 * Регистрация нужна для доступа к настройкам бота (/settings): после привязки
 * установки к Telegram-аккаунту настройки открываются автоматически, без пароля.
 * Пока установка не зарегистрирована, статус проверяется сама (раз в 4 секунды).
 */
export default function RegistrationCard({
  installationId,
  onRegistered,
  hideWhenRegistered = false,
}: {
  installationId: string | null;
  onRegistered?: () => void;
  hideWhenRegistered?: boolean;
}) {
  const [status, setStatus] = useState<RegistrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const notifiedRef = useRef(false);
  const onRegisteredRef = useRef(onRegistered);
  onRegisteredRef.current = onRegistered;

  useEffect(() => {
    notifiedRef.current = false;
  }, [installationId]);

  useEffect(() => {
    if (!installationId) return;
    let alive = true;
    let timer: number | undefined;

    const load = async () => {
      try {
        const s = await registrationStatus(installationId);
        if (!alive) return;
        setStatus(s);
        setError(null);
        if (s.registered && !notifiedRef.current) {
          notifiedRef.current = true;
          onRegisteredRef.current?.();
        }
      } catch (e) {
        if (alive) setError(errorMessage(e));
      } finally {
        if (alive) setLoading(false);
      }
    };

    void load();
    // Автоопрос, пока установка не зарегистрирована (и периодически после —
    // чтобы подхватить смену аккаунта/лицензии без ручного обновления).
    timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load();
    }, POLL_INTERVAL_MS);

    return () => {
      alive = false;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [installationId]);

  if (!installationId) return null;

  const installId = installationId;
  const registerUrl = `https://osdal.duckdns.org/scalper-register/?install=${encodeURIComponent(installId)}`;

  const refresh = async () => {
    setCheckBusy(true);
    try {
      const s = await registrationStatus(installId);
      setStatus(s);
      setError(null);
      if (s.registered && !notifiedRef.current) {
        notifiedRef.current = true;
        onRegisteredRef.current?.();
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCheckBusy(false);
    }
  };

  const registered = status?.registered ?? false;
  const blocked =
    registered && !!status?.user && status.user.status.toLowerCase() !== "active";
  const username = status?.user?.telegram_username ?? null;
  const licActive = status?.license.active ?? false;
  const daysLeft = status?.license.days_left ?? 0;
  const paidUntil = status?.license.paid_until ?? null;

  if (hideWhenRegistered && registered && !blocked) return null;

  return (
    <Card className="border border-[#2b3440] bg-[#161b22]">
      <CardHeader className="px-4 pb-2 pt-4">
        <CardTitle className="flex items-center gap-2 text-base text-[#e6edf3]">
          <Lock className="h-4 w-4 text-[#f0b90b]" />
          Регистрация для доступа к настройкам бота
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 px-4 pb-4">
        <p className="text-[11px] leading-relaxed text-[#8b949e]">
          Зарегистрируйтесь через Telegram, чтобы открыть настройки бота и ввести ключи
          Binance и AI. После регистрации настройки откроются автоматически — пароль не нужен.
        </p>
        {!registered && (
          <>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={registerUrl}
                className={`${inputCls} text-[11px] font-mono text-[#c9d1d9] cursor-pointer`}
                title="Ссылка на регистрацию"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(registerUrl);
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
                Зарегистрироваться в Telegram <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </>
        )}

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

          {!loading && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
              <span className="flex items-center gap-1">
                {registered && !blocked ? (
                  <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                ) : (
                  <AlertTriangle className={`h-3 w-3 ${blocked ? "text-red-400" : "text-amber-400"}`} />
                )}
                {!registered
                  ? "Ещё не зарегистрирован"
                  : blocked
                    ? "Аккаунт Telegram заблокирован"
                    : username
                      ? `Зарегистрирован через Telegram: @${username}`
                      : "Зарегистрирован через Telegram"}
              </span>
              {status && (
                <span className="flex items-center gap-1">
                  {licActive ? (
                    <span className="text-emerald-300">PRO активно</span>
                  ) : (
                    <span className="text-[#8b949e]">Лицензия не активна</span>
                  )}
                  {paidUntil && licActive && (
                    <span className="text-[#8b949e]">· до {formatKyiv(paidUntil)}</span>
                  )}
                  {licActive && daysLeft ? (
                    <span className="text-[#8b949e]">· {daysLeft} дн.</span>
                  ) : null}
                </span>
              )}
              <span className="flex items-center gap-1 font-mono text-xs text-[#6e7681]">
                ID: {shortInstallation(installId)}
              </span>
            </div>
          )}

          {registered && !blocked && !loading && (
            <div className="mt-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              Регистрация завершена. Доступ к настройкам бота открыт.
            </div>
          )}

          {blocked && !loading && (
            <div className="mt-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              Доступ к настройкам закрыт: аккаунт Telegram заблокирован.
            </div>
          )}

          {!registered && !loading && (
            <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              Нажмите «Зарегистрироваться в Telegram» и подтвердите регистрацию в Telegram.
              После привязки доступ к настройкам откроется автоматически.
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
