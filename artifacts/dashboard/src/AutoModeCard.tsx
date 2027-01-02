import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Save,
  ShieldCheck,
} from "lucide-react";
import {
  fetchAutoModeStatus,
  saveAutoModeSettings,
  type AutoModeAiProvider,
  type AutoModeSettingsPatch,
  type AutoModeStatus,
  type AutoModeTickPair,
  type AutoModeTickRecord,
} from "./hooks/useApi";
import { fmtKyiv, fmtKyivFull } from "./lib/kyivTime";
import type { TradingEnv } from "./lib/envMode";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";

const inputCls =
  "w-full rounded-md border border-[#2b3440] bg-[#0d1117] px-3 py-1.5 text-sm text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656] disabled:opacity-60";

const PROVIDER_LABELS: Record<string, string> = {
  auto: "Авто (OpenRouter PRO → бесплатные)",
  openrouter_paid: "OpenRouter PRO (платный ключ)",
  gemini: "Gemini (бесплатная квота)",
  openrouter: "OpenRouter Free (бесплатная квота)",
  groq: "Groq (бесплатная квота)",
};

const PICKED_LABELS: Record<string, string> = {
  recommendation_score: "score",
  atr_pct: "ATR%",
  ema_dev_pct: "EMA dev%",
  move_pct: "move%",
};

const ACTION_LABELS: Record<string, string> = {
  order_created: "заявка создана",
  wait: "WAIT",
  skipped: "пропуск",
  error: "ошибка",
};

const REASON_LABELS: Record<string, string> = {
  open_position: "уже открыта позиция",
  active_order: "есть активная заявка",
  no_slots: "нет свободных слотов",
  limit_not_executed: "limit не исполняется в авторежиме",
  missing_order_type: "не указан order_type",
  auto_mode_disabled: "авторежим выключен",
  pro_inactive: "PRO не активен",
};

const TICK_STATUS_LABELS: Record<string, string> = {
  ok: "успешно",
  error: "ошибка",
  disabled: "выключен",
  running: "выполняется",
};

const TRIGGER_LABELS: Record<string, string> = {
  schedule: "по расписанию",
  manual: "вручную",
};

function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return String(e || "Неизвестная ошибка");
}

function errStatus(e: unknown): number | undefined {
  return (e as { status?: number } | null)?.status;
}

function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  return Number(v).toFixed(digits);
}

function fmtPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  const abs = Math.abs(n);
  if (abs >= 1000) return n.toFixed(2);
  if (abs >= 1) return n.toFixed(4);
  return n.toFixed(6);
}

function actionBadgeClass(action: string): string {
  if (action === "order_created") {
    return "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  }
  if (action === "error") {
    return "border border-red-500/40 bg-red-500/15 text-red-300";
  }
  if (action === "skipped") {
    return "border border-amber-500/40 bg-amber-500/10 text-amber-200";
  }
  return "border border-[#2b3440] bg-[#21262d] text-[#8b949e]";
}

function directionClass(direction: string | null | undefined): string {
  if (direction === "LONG") {
    return "border border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  }
  if (direction === "SHORT") {
    return "border border-red-500/40 bg-red-500/10 text-red-300";
  }
  return "border border-[#2b3440] bg-[#21262d] text-[#8b949e]";
}

function PairRow({ pair }: { pair: AutoModeTickPair }) {
  const reasonText = pair.reason
    ? REASON_LABELS[pair.reason] || pair.reason
    : null;
  const metrics = pair.metrics;
  return (
    <div className="rounded-md border border-[#2b3440] bg-[#0d1117]/60 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs font-semibold text-[#e6edf3]">{pair.symbol}</span>
        <Badge className={`px-2 py-0.5 text-[10px] font-semibold ${actionBadgeClass(pair.action)}`}>
          {ACTION_LABELS[pair.action] || pair.action}
        </Badge>
        {pair.direction && (
          <Badge className={`px-2 py-0.5 text-[10px] font-semibold ${directionClass(pair.direction)}`}>
            {pair.direction}
          </Badge>
        )}
        {pair.order_type && (
          <span className="font-mono text-[10px] text-[#8b949e]">{pair.order_type}</span>
        )}
        {pair.order_id != null && (
          <span className="font-mono text-[10px] text-emerald-300">#{pair.order_id}</span>
        )}
        {reasonText && (
          <span className="text-[11px] text-[#8b949e]">{reasonText}</span>
        )}
        {pair.picked_by.length > 0 && (
          <span className="ml-auto text-[10px] text-[#6e7681]">
            выбрана: {pair.picked_by.map((p) => PICKED_LABELS[p] || p).join(", ")}
          </span>
        )}
      </div>
      {metrics && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-[#6e7681]">
          <span>score {fmtNum(metrics.recommendation_score, 1)}</span>
          <span>ATR {fmtNum(metrics.atr_pct, 2)}%</span>
          <span>EMA dev {fmtNum(metrics.ema_dev_pct, 2)}%</span>
          <span>move {fmtNum(metrics.move_pct, 2)}%</span>
          {metrics.price != null && <span>price ${fmtPrice(metrics.price)}</span>}
        </div>
      )}
      {pair.order_type === "market" && pair.direction !== "WAIT" && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-[#8b949e]">
          {pair.entry != null && <span>entry ${fmtPrice(pair.entry)}</span>}
          {pair.sl != null && <span>SL ${fmtPrice(pair.sl)}</span>}
          {pair.tp != null && <span>TP ${fmtPrice(pair.tp)}</span>}
          {pair.base_price != null && <span>база ${fmtPrice(pair.base_price)}</span>}
          {pair.sl_pct != null && <span>SL {fmtNum(pair.sl_pct, 3)}%</span>}
          {pair.tp_pct != null && <span>TP {fmtNum(pair.tp_pct, 3)}%</span>}
          {pair.volume_usd != null && <span>объём ${fmtNum(pair.volume_usd, 2)}</span>}
          {pair.confidence != null && <span>conf {fmtNum(pair.confidence, 2)}</span>}
        </div>
      )}
      {(pair.provider || pair.model) && (
        <div className="mt-1 font-mono text-[10px] text-[#6e7681]">
          {pair.provider || "—"} · {pair.model || "—"}
        </div>
      )}
      {pair.ai_reason && (
        <div className="mt-1 text-[11px] leading-snug text-[#8b949e]">
          ИИ: {pair.ai_reason}
        </div>
      )}
    </div>
  );
}

function TickDetails({ tick }: { tick: AutoModeTickRecord }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#8b949e]">
        <span className="font-mono text-[#c9d1d9]">{fmtKyivFull(tick.at)}</span>
        <span>{TRIGGER_LABELS[tick.trigger] || tick.trigger}</span>
        <Badge
          className={
            tick.status === "ok"
              ? "border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
              : tick.status === "error"
                ? "border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-300"
                : "border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]"
          }
        >
          {TICK_STATUS_LABELS[tick.status] || tick.status}
        </Badge>
        <span>выбрано: {tick.selected_count}</span>
        <span>проанализировано: {tick.analyzed}</span>
        <span>заявок: {tick.orders_created}</span>
        <span>{tick.duration_ms} мс</span>
      </div>
      {tick.error && (
        <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {tick.error}
        </div>
      )}
      {tick.pairs.length === 0 ? (
        <div className="text-[11px] text-[#6e7681]">Пары не выбирались.</div>
      ) : (
        <div className="space-y-1.5">
          {tick.pairs.map((pair, idx) => (
            <PairRow key={`${pair.symbol}-${idx}`} pair={pair} />
          ))}
        </div>
      )}
    </div>
  );
}

function AutoModeEnvPanel({
  env,
  onAuthError,
}: {
  env: TradingEnv;
  onAuthError?: (e: unknown) => void;
}) {
  const [status, setStatus] = useState<AutoModeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [volume, setVolume] = useState("");
  const [provider, setProvider] = useState<AutoModeAiProvider>("auto");
  const [model, setModel] = useState("");
  const dirtyRef = useRef(false);
  const aliveRef = useRef(true);

  const markDirty = () => {
    dirtyRef.current = true;
  };

  const applyStatus = useCallback((s: AutoModeStatus) => {
    setStatus(s);
    if (!dirtyRef.current) {
      setVolume(String(s.volume_usd));
      setProvider(s.ai_provider);
      setModel(s.ai_model || "");
    }
  }, []);

  const refresh = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const s = await fetchAutoModeStatus(env);
        if (!aliveRef.current) return;
        applyStatus(s);
        setError(null);
      } catch (e) {
        if (!aliveRef.current) return;
        if (errStatus(e) === 401) onAuthError?.(e);
        setError(errorMessage(e));
      } finally {
        if (aliveRef.current && !silent) setLoading(false);
      }
    },
    [env, applyStatus, onAuthError],
  );

  useEffect(() => {
    aliveRef.current = true;
    void refresh(false);
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refresh(true);
    }, 5000);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  const save = async (patch: AutoModeSettingsPatch, successText: string) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const s = await saveAutoModeSettings(env, patch);
      dirtyRef.current = false;
      applyStatus(s);
      setMessage(successText);
    } catch (e) {
      if (errStatus(e) === 401) onAuthError?.(e);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const parsedVolume = Number(String(volume).replace(",", "."));
  const volumeValid =
    String(volume).trim() !== "" && Number.isFinite(parsedVolume) && parsedVolume > 0;

  const saveSettings = async () => {
    if (!volumeValid) {
      setError("Объём входа должен быть числом больше 0 USD.");
      setMessage(null);
      return;
    }
    await save(
      {
        volume_usd: parsedVolume,
        ai_provider: provider,
        ai_model: provider === "auto" ? "" : model.trim(),
      },
      "Настройки авторежима сохранены.",
    );
  };

  const toggleEnabled = async () => {
    if (!status) return;
    const next = !status.enabled;
    if (next) {
      if (!status.pro_active) return;
      if (!volumeValid) {
        setError("Объём входа должен быть числом больше 0 USD.");
        setMessage(null);
        return;
      }
      const label = env === "live" ? "LIVE (реальные деньги)" : "TESTNET (виртуальные деньги)";
      if (
        !window.confirm(
          `Включить авторежим ${label}?\n\n` +
            `Раз в ${Math.round(status.interval_ms / 60000) || 15} минут сервер будет сам выбирать пары, ` +
            `анализировать график через ИИ и создавать рыночные заявки объёмом $${parsedVolume}. ` +
            `Открытые позиции сопровождаются по SL/TP из ответа ИИ.`,
        )
      ) {
        return;
      }
      await save(
        {
          enabled: true,
          volume_usd: parsedVolume,
          ai_provider: provider,
          ai_model: provider === "auto" ? "" : model.trim(),
        },
        `Авторежим ${env.toUpperCase()} включён. Первый тик начнётся в ближайшие секунды.`,
      );
      return;
    }
    if (volumeValid) {
      await save(
        {
          enabled: false,
          volume_usd: parsedVolume,
          ai_provider: provider,
          ai_model: provider === "auto" ? "" : model.trim(),
        },
        `Авторежим ${env.toUpperCase()} выключен.`,
      );
    } else {
      await save({ enabled: false }, `Авторежим ${env.toUpperCase()} выключен.`);
    }
  };

  const isLive = env === "live";
  const proActive = status?.pro_active === true;
  const canToggle = !!status && !busy && (status.enabled || proActive);
  const resolved = status?.resolved_ai ?? null;
  const quota = status?.ai_status?.quota ?? null;
  const latestTick = status?.history?.[0] ?? null;
  const license = status?.license ?? null;
  const licenseProblem = status && !proActive;

  return (
    <div className="space-y-3 rounded-lg border border-[#2b3440] bg-[#0d1117]/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            className={
              isLive
                ? "border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold text-red-300"
                : "border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300"
            }
          >
            {isLive ? "LIVE · реальные деньги" : "TESTNET · виртуальные деньги"}
          </Badge>
          <span className="text-sm font-semibold text-[#e6edf3]">
            Auto {isLive ? "LIVE" : "TESTNET"}
          </span>
          {status && (
            <Badge
              className={
                status.enabled
                  ? "border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                  : "border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]"
              }
            >
              {status.enabled ? "включён" : "выключен"}
            </Badge>
          )}
          {loading && !status && (
            <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#8b949e]" />
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refresh(false)}
            disabled={loading || busy}
            className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            title="Обновить статус авторежима"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </Button>
          {status && (
            <button
              type="button"
              role="switch"
              aria-checked={status.enabled}
              aria-label={`Auto ${isLive ? "LIVE" : "TESTNET"}`}
              onClick={() => void toggleEnabled()}
              disabled={!canToggle}
              title={
                !status.enabled && !proActive
                  ? "Авторежим доступен только при активном PRO"
                  : status.enabled
                    ? "Выключить авторежим"
                    : "Включить авторежим"
              }
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-50 ${
                status.enabled
                  ? "border-emerald-500/60 bg-emerald-500/30"
                  : "border-[#2b3440] bg-[#21262d]"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-[#e6edf3] shadow transition ${
                  status.enabled ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          )}
        </div>
      </div>

      {!status && !loading && error && (
        <div className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {status && (
        <>
          {licenseProblem && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="space-y-1">
                <div>
                  Авторежим доступен только при активном PRO.
                  {license?.edition === "free"
                    ? " Сейчас активен FREE."
                    : license?.message
                      ? ` ${license.message}`
                      : " Лицензия PRO не активна."}
                </div>
                {status.enabled && (
                  <div>
                    Режим помечен как включённый, но планировщик сам выключит его и отменит
                    ожидающие auto-заявки. Открытые позиции и уже взятые ботом заявки
                    продолжают сопровождаться.
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#8b949e]">
                Объём входа (USD)
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={volume}
                onChange={(e) => {
                  markDirty();
                  setVolume(e.target.value);
                }}
                disabled={busy}
                className={inputCls}
                placeholder="10"
              />
              <div className="mt-1 text-[10px] text-[#6e7681]">
                Объём каждой auto-заявки. SL/TP берутся из ответа ИИ.
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#8b949e]">
                ИИ-провайдер
              </label>
              <select
                value={provider}
                onChange={(e) => {
                  markDirty();
                  setProvider(e.target.value as AutoModeAiProvider);
                }}
                disabled={busy}
                className={inputCls}
              >
                {(status.provider_choices || []).map((p) => (
                  <option key={p} value={p}>
                    {PROVIDER_LABELS[p] || p}
                  </option>
                ))}
              </select>
              <div className="mt-1 text-[10px] text-[#6e7681]">
                «Авто»: OpenRouter PRO при наличии ключа, иначе бесплатные по квоте
                (Gemini → OpenRouter-free → Groq).
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#8b949e]">
              Модель (для явного провайдера)
            </label>
            <input
              type="text"
              value={model}
              onChange={(e) => {
                markDirty();
                setModel(e.target.value);
              }}
              disabled={busy || provider === "auto"}
              className={inputCls}
              placeholder={
                provider === "auto"
                  ? "модель по умолчанию"
                  : resolved?.provider === provider
                    ? resolved.model
                    : "модель по умолчанию"
              }
            />
            <div className="mt-1 text-[10px] text-[#6e7681]">
              При выборе «Авто» используется модель по умолчанию для выбранного провайдера.
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void saveSettings()}
              disabled={busy || loading}
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              {busy ? (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="mr-1.5 h-3.5 w-3.5" />
              )}
              Сохранить настройки
            </Button>
            {status.enabled && (
              <span className="text-[11px] text-emerald-300">
                Авторежим активен: новые входы каждые{" "}
                {Math.round(status.interval_ms / 60000) || 15} мин.
              </span>
            )}
            {!status.enabled && !proActive && (
              <span className="text-[11px] text-[#6e7681]">
                Включение недоступно без активного PRO.
              </span>
            )}
          </div>

          {error && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}
          {message && !error && (
            <div className="flex items-start gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{message}</span>
            </div>
          )}

          <div className="space-y-1.5 rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#8b949e]" />
              <span className="text-[#8b949e]">Провайдер ИИ:</span>
              {resolved ? (
                <>
                  <span className="font-semibold text-[#e6edf3]">{resolved.provider}</span>
                  <span className="font-mono text-[10px] text-[#8b949e]">{resolved.model}</span>
                  <Badge
                    className={
                      resolved.configured
                        ? "border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                        : "border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                    }
                  >
                    {resolved.configured ? "ключ задан" : "нет ключа"}
                  </Badge>
                </>
              ) : (
                <span className="text-[#6e7681]">—</span>
              )}
            </div>
            {resolved && !resolved.configured && resolved.reason && (
              <div className="flex items-start gap-2 text-[11px] text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{resolved.reason}</span>
              </div>
            )}
            {status.ai_status && quota && (
              <div className="text-[11px] text-[#8b949e]">
                Бесплатный ИИ-лимит:{" "}
                {quota.unlimited ? (
                  <span className="text-emerald-300">без ограничения</span>
                ) : (
                  <span className="font-mono text-[#c9d1d9]">
                    использовано {quota.used} из {quota.limit}, осталось {quota.remaining}
                  </span>
                )}{" "}
                <span className="text-[10px] text-[#6e7681]">
                  ({status.ai_status.freeAiLimitPerDollar} использований за каждый $1 доната;{" "}
                  {status.ai_status.freeProviders.join(" / ")})
                </span>
              </div>
            )}
          </div>

          <div className="grid gap-2 rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2 text-[11px] sm:grid-cols-2">
            <div>
              <div className="text-[#6e7681]">Ближайший тик</div>
              <div className="font-mono text-[#e6edf3]">
                {status.enabled
                  ? status.next_tick_at
                    ? fmtKyiv(status.next_tick_at)
                    : "сразу после включения"
                  : "—"}
              </div>
            </div>
            <div>
              <div className="text-[#6e7681]">Последний тик</div>
              <div className="font-mono text-[#e6edf3]">
                {fmtKyivFull(status.last_tick_at)}
                {status.last_tick_status && (
                  <span className="ml-2 font-sans text-[#8b949e]">
                    ({TICK_STATUS_LABELS[status.last_tick_status] || status.last_tick_status})
                  </span>
                )}
              </div>
            </div>
            {status.last_error && (
              <div className="sm:col-span-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {status.last_error}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[#8b949e]">
              Последний тик
            </div>
            {latestTick ? (
              <div className="rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2">
                <TickDetails tick={latestTick} />
              </div>
            ) : (
              <div className="rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2 text-[11px] text-[#6e7681]">
                Тиков ещё не было. После включения авторежим запустит первый тик сразу.
              </div>
            )}
          </div>

          {status.history.length > 0 && (
            <details className="rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2">
              <summary className="cursor-pointer select-none text-[11px] font-semibold uppercase tracking-wide text-[#8b949e]">
                История тиков ({status.history.length})
              </summary>
              <div className="mt-2 space-y-1.5">
                {status.history.map((tick, idx) => (
                  <details
                    key={`${tick.at}-${idx}`}
                    className="rounded-md border border-[#2b3440] bg-[#0d1117]/50 px-2.5 py-1.5"
                  >
                    <summary className="cursor-pointer select-none text-[11px] text-[#c9d1d9]">
                      <span className="font-mono">{fmtKyiv(tick.at)}</span>{" "}
                      <span className="text-[#8b949e]">
                        · {TICK_STATUS_LABELS[tick.status] || tick.status} · выбрано{" "}
                        {tick.selected_count} · проанализировано {tick.analyzed} · заявок{" "}
                        {tick.orders_created}
                      </span>
                    </summary>
                    <div className="mt-2">
                      <TickDetails tick={tick} />
                    </div>
                  </details>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

export default function AutoModeCard({
  env,
  onAuthError,
}: {
  env: TradingEnv;
  onAuthError?: (e: unknown) => void;
}) {
  const isLive = env === "live";
  return (
    <Card className="border border-[#2b3440] bg-[#161b22]">
      <CardHeader className="px-4 pb-2 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base text-[#e6edf3]">
            Авторежим торговли — {isLive ? "LIVE" : "TESTNET"}
          </CardTitle>
          {isLive ? (
            <Badge className="border border-[#f0b90b]/40 bg-[#f0b90b]/10 px-2 py-0.5 text-[10px] font-semibold text-[#f0b90b]">
              только PRO
            </Badge>
          ) : (
            <Badge className="border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              ДЕМО PRO · доступно всегда
            </Badge>
          )}
        </div>
        <p className="text-[11px] leading-relaxed text-[#8b949e]">
          Сервер сам раз в 15 минут выбирает пары по рейтингам (15m), рисует график,
          спрашивает ИИ и создаёт рыночные заявки. Показаны настройки выбранного режима
          ({isLive ? "LIVE" : "TESTNET"}); переключить окружение можно переключателем Live / Testnet.
          Ручные заявки не блокируются. При выключении или окончании PRO открытые позиции
          продолжают сопровождаться, новые входы не создаются.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 px-4 pb-4">
        <AutoModeEnvPanel key={env} env={env} onAuthError={onAuthError} />
      </CardContent>
    </Card>
  );
}
