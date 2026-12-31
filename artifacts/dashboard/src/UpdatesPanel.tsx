import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  RefreshCw,
} from "lucide-react";
import {
  checkUpdates,
  fetchUpdateStatus,
  installUpdate,
  type UpdateInstallStatus,
  type UpdateStatus,
} from "./hooks/useApi";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";

const ACTIVE_INSTALL_STATES = new Set([
  "downloading",
  "verifying",
  "extracting",
  "backup",
  "building",
  "starting",
  "restarting_bots",
]);

function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return String(e || "Неизвестная ошибка");
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "medium" });
}

function stateLabel(state: string): string {
  switch (state) {
    case "downloading":
      return "Скачивание архива";
    case "verifying":
      return "Проверка SHA-256";
    case "extracting":
    case "backup":
      return "Распаковка и сохранение настроек";
    case "building":
      return "Сборка и перезапуск стека";
    case "starting":
      return "Запуск API";
    case "restarting_bots":
      return "Возврат запущенных ботов";
    case "done":
      return "Обновление установлено";
    case "error":
      return "Ошибка обновления";
    default:
      return "Подготовка";
  }
}

function isActiveState(state: string | null | undefined): boolean {
  return Boolean(state && ACTIVE_INSTALL_STATES.has(state));
}

export default function UpdatesPanel({ hostedSite }: { hostedSite: boolean }) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [installBusy, setInstallBusy] = useState(false);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const reloadedRef = useRef(false);

  const loadStatus = useCallback(async (silent = false) => {
    if (hostedSite) {
      setLoading(false);
      return null;
    }
    if (!silent) setLoading(true);
    try {
      const s = await fetchUpdateStatus();
      setStatus(s);
      setError(null);
      return s;
    } catch (e) {
      if (!silent) setError(errorMessage(e));
      return null;
    } finally {
      if (!silent) setLoading(false);
    }
  }, [hostedSite]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Пока страница открыта, периодически обновляем статус (версия на сайте,
  // heartbeat агента), чтобы кнопка «Обновить» появлялась без перезагрузки.
  useEffect(() => {
    if (hostedSite) return;
    const timer = window.setInterval(() => void loadStatus(true), 15000);
    return () => window.clearInterval(timer);
  }, [hostedSite, loadStatus]);

  const pollActive = Boolean(
    !hostedSite &&
      (status?.checking ||
        status?.installInProgress ||
        installBusy ||
        activeRequestId),
  );

  useEffect(() => {
    if (!pollActive) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const s = await fetchUpdateStatus();
        if (cancelled) return;
        setStatus(s);
        setError(null);
        const st = s.install;
        if (activeRequestId && st?.request_id === activeRequestId) {
          if (st.state === "done") {
            setInstallBusy(false);
            setActiveRequestId(null);
            setActionError(null);
            setNotice(st.message || "Обновление установлено.");
            if (!reloadedRef.current) {
              reloadedRef.current = true;
              window.setTimeout(() => window.location.reload(), 2500);
            }
          } else if (st.state === "error") {
            setInstallBusy(false);
            setActiveRequestId(null);
            setActionError(st.error || "Ошибка обновления");
          }
        }
      } catch {
        // Во время пересборки API-контейнер недоступен — просто повторяем опрос.
      }
    };
    const timer = window.setInterval(() => void tick(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pollActive, activeRequestId]);

  const doCheck = async () => {
    if (hostedSite) return;
    setCheckBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const s = await checkUpdates();
      setStatus(s);
      if (!s.updateAvailable) {
        setNotice(`Установлена последняя версия (${s.currentVersion}).`);
      }
    } catch (e) {
      setActionError(errorMessage(e));
      try {
        setStatus(await fetchUpdateStatus());
      } catch {
        /* статус обновится при следующем действии */
      }
    } finally {
      setCheckBusy(false);
    }
  };

  const doInstall = async () => {
    if (hostedSite || !status || !status.updateAvailable || !status.agent?.alive) return;
    const target = status.latestVersion || "новую версию";
    if (
      !window.confirm(
        `Скачать и установить обновление ${target}?\n\n` +
          "Запущенные боты будут остановлены и автоматически возвращены после обновления. " +
          "Открытые позиции сохраняются. Дашборд может быть недоступен 1–3 минуты.",
      )
    ) {
      return;
    }
    setInstallBusy(true);
    setActionError(null);
    setNotice(null);
    reloadedRef.current = false;
    try {
      const res = await installUpdate();
      setActiveRequestId(res.request_id);
      setNotice("Запрос передан агенту обновления…");
    } catch (e) {
      setInstallBusy(false);
      setActiveRequestId(null);
      setActionError(errorMessage(e));
    }
  };

  if (hostedSite) {
    return (
      <Card className="border border-[#2b3440] bg-[#161b22]">
        <CardHeader className="px-4 pb-2 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base text-[#e6edf3]">
              <Download className="h-4 w-4 text-[#8b949e]" />
              Обновления
            </CardTitle>
            <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">
              только локально
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="px-4 pb-4">
          <p className="text-xs leading-relaxed text-[#8b949e]">
            На владельческом сайте установка обновлений отключена. Локальные установки
            проверяют и устанавливают обновления самостоятельно на странице{" "}
            <span className="font-mono text-[#c9d1d9]">/settings</span>.
          </p>
        </CardContent>
      </Card>
    );
  }

  const install: UpdateInstallStatus | null = status?.install ?? null;
  const installInProgress = Boolean(
    installBusy ||
      activeRequestId ||
      status?.installInProgress ||
      isActiveState(install?.state),
  );
  const checking = checkBusy || Boolean(status?.checking);
  const agentAlive = Boolean(status?.agent?.alive);
  const requestMatches = Boolean(
    activeRequestId && install?.request_id === activeRequestId,
  );
  const progress = requestMatches
    ? Math.max(0, Math.min(100, Math.round(Number(install?.progress) || 0)))
    : activeRequestId
      ? 2
      : install?.progress ?? 0;
  const progressMessage = activeRequestId && !requestMatches
    ? "Передаю запрос агенту обновления…"
    : install?.message || "Подготовка…";
  const progressState =
    activeRequestId && !requestMatches
      ? "pending"
      : installBusy && !install?.state
        ? "pending"
        : install?.state || "idle";

  return (
    <Card className="border border-[#2b3440] bg-[#161b22]">
      <CardHeader className="px-4 pb-2 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base text-[#e6edf3]">
            <Download className="h-4 w-4 text-[#8b949e]" />
            Обновления
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            {status?.updateAvailable ? (
              <Badge className="border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                <ArrowUpCircle className="mr-1 h-3.5 w-3.5" />
                Есть обновление
              </Badge>
            ) : status &&
              !status.checking &&
              !status.lastCheckError &&
              (status.latestVersion || status.lastCheckAt) ? (
              <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">
                <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                Последняя версия
              </Badge>
            ) : null}
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-[#8b949e]">
          Установка периодически проверяет наличие новой версии. Скачивание и установка
          доступны всем локальным установкам, включая FREE.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 px-4 pb-4">
        {loading && !status && (
          <div className="flex items-center gap-2 text-xs text-[#8b949e]">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            Проверяю статус обновлений…
          </div>
        )}

        {!loading && error && !status && (
          <div className="space-y-2">
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              Не удалось получить статус обновлений: {error}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadStatus()}
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              Повторить
            </Button>
          </div>
        )}

        {status && (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#8b949e]">
              <span>
                Текущая версия:{" "}
                <span className="font-mono text-[#e6edf3]">{status.currentVersion}</span>
              </span>
              {status.latestVersion && (
                <span>
                  На сайте:{" "}
                  <span className="font-mono text-[#e6edf3]">{status.latestVersion}</span>
                </span>
              )}
              {status.lastCheckAt && (
                <span>Проверено: {formatDate(status.lastCheckAt)}</span>
              )}
            </div>

            {status.updateAvailable && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <ArrowUpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Доступна новая версия{" "}
                  <span className="font-mono">{status.latestVersion}</span>
                  {status.latestBuiltAt ? ` (собрана ${formatDate(status.latestBuiltAt)})` : ""}.
                </span>
              </div>
            )}

            {status.lastCheckError && !actionError && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>Не удалось проверить обновления: {status.lastCheckError}</span>
              </div>
            )}

            {!agentAlive && !installInProgress && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Агент обновления не запущен. Запустите{" "}
                  <span className="font-mono">./start.sh</span> (Linux),{" "}
                  <span className="font-mono">start.bat</span> (Windows) или{" "}
                  <span className="font-mono">python3 update_agent.py</span> в папке
                  установки и повторите установку.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void doCheck()}
                disabled={checking || installInProgress}
                className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
              >
                <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} />
                {checking ? "Проверяю…" : "Проверить обновления"}
              </Button>
              {status.updateAvailable && (
                <Button
                  size="sm"
                  onClick={() => void doInstall()}
                  disabled={installInProgress || checking || !agentAlive}
                  title={
                    !agentAlive
                      ? "Агент обновления не запущен"
                      : "Скачать архив и установить обновление"
                  }
                  className="min-h-8 px-3 py-1.5 text-xs"
                >
                  {installInProgress ? (
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {installInProgress
                    ? "Установка…"
                    : status.latestVersion
                      ? `Обновить до ${status.latestVersion}`
                      : "Обновить"}
                </Button>
              )}
            </div>

            {installInProgress && (
              <div className="space-y-1.5 rounded-md border border-[#2b3440] bg-[#0d1117]/60 px-3 py-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-[#e6edf3]">
                    {stateLabel(progressState)}
                  </span>
                  <span className="font-mono text-[11px] text-[#8b949e]">
                    {Math.max(0, Math.min(100, Math.round(progress)))}%
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#21262d]">
                  <div
                    className="h-full rounded-full bg-sky-500 transition-all"
                    style={{
                      width: `${Math.max(2, Math.min(100, Math.round(progress)))}%`,
                    }}
                  />
                </div>
                <div className="text-[11px] text-[#8b949e]">{progressMessage}</div>
              </div>
            )}

            {!installInProgress && install?.state === "done" && install.message && (
              <div className="flex items-start gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{install.message}</span>
              </div>
            )}

            {!installInProgress && install?.state === "error" && install.error && !actionError && (
              <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                Ошибка обновления: {install.error}
              </div>
            )}

            {actionError && (
              <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {actionError}
              </div>
            )}

            {notice && !actionError && (
              <div className="rounded-md border border-[#2b3440] bg-[#21262d] px-3 py-2 text-xs text-[#c9d1d9]">
                {notice}
              </div>
            )}

            <p className="text-[11px] leading-relaxed text-[#6e7681]">
              Перед установкой запущенные боты останавливаются и автоматически возвращаются
              после сборки и запуска стека; открытые позиции сохраняются. Файлы{" "}
              <span className="font-mono">.env*</span>, <span className="font-mono">data/</span>,{" "}
              <span className="font-mono">logs/</span> и настройки пар сохраняются.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
