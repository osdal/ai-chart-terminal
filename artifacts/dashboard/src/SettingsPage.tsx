import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  LogOut,
  Lock,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Users,
} from "lucide-react";
import {
  deleteAiSetting,
  deleteBinanceKeysForEnv,
  fetchGlobalMaxChainLegs,
  fetchSettings,
  fetchSettingsSession,
  loginSettings,
  logoutSettings,
  restartRunningBots,
  saveAiSetting,
  saveBinanceKeysForEnv,
  saveBotSettings,
  setSiteEdition,
  type BotSettingView,
  type LicenseEdition,
  type LicenseStatus,
  type SettingsBinanceView,
  type SettingsMaskedField,
  type SettingsSession,
  type SettingsSnapshot,
  updateGlobalMaxChainLegs,
} from "./hooks/useApi";
import AutoModeCard from "./AutoModeCard";
import LicensePanel from "./LicensePanel";
import RegistrationCard from "./RegistrationCard";
import UpdatesPanel from "./UpdatesPanel";
import { getTradingEnv, setTradingEnv, type TradingEnv } from "./lib/envMode";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";

const inputCls =
  "w-full rounded-md border border-[#2b3440] bg-[#0d1117] px-3 py-1.5 text-sm text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656] disabled:opacity-60";

function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return String(e || "Неизвестная ошибка");
}

function isAuthError(e: unknown): boolean {
  return (e as { status?: number } | null)?.status === 401;
}

function MaskedValue({ field, placeholder = "не задан" }: { field: SettingsMaskedField; placeholder?: string }) {
  if (!field.configured || !field.mask) {
    return <span className="font-mono text-xs text-[#6e7681]">{placeholder}</span>;
  }
  return <span className="font-mono text-xs text-[#e6edf3]">{field.mask}</span>;
}

function ConfiguredBadge({ field }: { field: SettingsMaskedField }) {
  return field.configured ? (
    <Badge className="border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
      задан
    </Badge>
  ) : (
    <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">
      не задан
    </Badge>
  );
}

function SecretSettingRow({
  title,
  hint,
  envName,
  field,
  inputPlaceholder,
  disabled = false,
  onSave,
  onDelete,
  onUpdated,
  onAuthError,
}: {
  title: string;
  hint?: string;
  envName: string;
  field: SettingsMaskedField;
  inputPlaceholder?: string;
  disabled?: boolean;
  onSave: (value: string) => Promise<SettingsSnapshot>;
  onDelete: () => Promise<SettingsSnapshot>;
  onUpdated: (snapshot: SettingsSnapshot) => void;
  onAuthError: (e: unknown) => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    if (disabled) return;
    const v = value.trim();
    if (!v) {
      setError("Введите значение ключа.");
      setMessage(null);
      return;
    }
    setBusy("save");
    setError(null);
    setMessage(null);
    try {
      const snap = await onSave(v);
      onUpdated(snap);
      setValue("");
      setMessage("Сохранено.");
    } catch (e) {
      if (isAuthError(e)) onAuthError(e);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (disabled) return;
    if (!window.confirm(`Удалить ключ ${title} (${envName})?`)) return;
    setBusy("delete");
    setError(null);
    setMessage(null);
    try {
      const snap = await onDelete();
      onUpdated(snap);
      setMessage("Ключ удалён.");
    } catch (e) {
      if (isAuthError(e)) onAuthError(e);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`rounded-lg border border-[#2b3440] bg-[#0d1117]/40 p-3 ${disabled ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-[#e6edf3]">{title}</span>
            <ConfiguredBadge field={field} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#8b949e]">
            <span className="font-mono">{envName}</span>
            <span>·</span>
            <MaskedValue field={field} />
          </div>
          {hint && <p className="mt-1 text-[11px] text-[#6e7681]">{hint}</p>}
        </div>
      </div>

      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="password"
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && busy === null) void save();
          }}
          disabled={busy !== null || disabled}
          placeholder={
            inputPlaceholder ??
            (field.configured ? `Новый ключ (текущий ${field.mask ?? "…"})` : "Вставьте API-ключ")
          }
          className={`${inputCls} font-mono text-xs sm:flex-1`}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => void save()}
            disabled={busy !== null || disabled || !value.trim()}
          >
            {busy === "save" ? (
              <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="mr-1.5 h-3.5 w-3.5" />
            )}
            {field.configured ? "Заменить" : "Сохранить"}
          </Button>
          {field.configured && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void remove()}
              disabled={busy !== null || disabled}
            >
              {busy === "delete" ? (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              )}
              Удалить
            </Button>
          )}
        </div>
      </div>
      {error && (
        <div className="mt-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}
      {message && !error && (
        <div className="mt-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {message}
        </div>
      )}
    </div>
  );
}

const BOT_SECTION_TITLES: Record<BotSettingView["section"], string> = {
  sizing: "Размер позиции и плечо",
  exits: "SL/TP и ведение позиции",
  risk: "Лимиты и риск",
  reverse: "Reverse-цепочка",
  fees: "Комиссии и защита на бирже",
};

const BOT_SECTION_ORDER: BotSettingView["section"][] = [
  "sizing",
  "exits",
  "risk",
  "reverse",
  "fees",
];

function BinanceEnvCard({
  envKey,
  title,
  hint,
  view,
  onSave,
  onDelete,
  onUpdated,
  onAuthError,
}: {
  envKey: "live" | "testnet";
  title: string;
  hint: string;
  view: SettingsBinanceView;
  onSave: (apiKey: string, apiSecret: string) => Promise<SettingsSnapshot>;
  onDelete: () => Promise<SettingsSnapshot>;
  onUpdated: (snapshot: SettingsSnapshot) => void;
  onAuthError: (e: unknown) => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const envFile = view.envFile || `.env.${envKey}`;

  const save = async () => {
    const key = apiKey.trim();
    const secret = apiSecret.trim();
    if (!key || !secret) {
      setError("Укажите и API key, и API secret — ключи сохраняются парой.");
      setMessage(null);
      return;
    }
    setBusy("save");
    setError(null);
    setMessage(null);
    try {
      const snap = await onSave(key, secret);
      onUpdated(snap);
      setApiKey("");
      setApiSecret("");
      setMessage(
        envKey === "live"
          ? `Ключи Binance сохранены в ${envFile}. Перезапустите запущенных ботов, чтобы применить их.`
          : `Ключи Binance Testnet сохранены в ${envFile}. Они применятся к testnet-ботам после перезапуска testnet-стека.`,
      );
    } catch (e) {
      if (isAuthError(e)) onAuthError(e);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (
      !window.confirm(
        `Удалить ключи Binance API key и secret из ${envFile}? Запущенные боты продолжат работать со старыми ключами до перезапуска.`,
      )
    ) {
      return;
    }
    setBusy("delete");
    setError(null);
    setMessage(null);
    try {
      const snap = await onDelete();
      onUpdated(snap);
      setApiKey("");
      setApiSecret("");
      setMessage(`Ключи Binance удалены из ${envFile}. Перезапустите ботов, чтобы изменения применились.`);
    } catch (e) {
      if (isAuthError(e)) onAuthError(e);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-lg border border-[#2b3440] bg-[#0d1117]/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-[#e6edf3]">{title}</span>
            <ConfiguredBadge field={view.apiKey} />
            {envKey === "live" ? (
              <Badge className="border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold text-red-300">
                реальные деньги
              </Badge>
            ) : (
              <Badge className="border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                testnet
              </Badge>
            )}
          </div>
          <p className="mt-1 text-[11px] text-[#6e7681]">
            {hint} Файл: <span className="font-mono text-[#8b949e]">{envFile}</span>
          </p>
        </div>
      </div>

      <div className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2">
          <span className="text-[#8b949e]">API Key</span>
          <MaskedValue field={view.apiKey} />
        </div>
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2">
          <span className="text-[#8b949e]">API Secret</span>
          <MaskedValue field={view.apiSecret} />
        </div>
      </div>

      {view.keysChanged && (
        <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Ключи {envKey === "live" ? "Live" : "Testnet"} обновлены в {envFile}, но запущенные боты
            могли стартовать со старыми. Нужен перезапуск ботов.
          </span>
        </div>
      )}

      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className="block text-xs text-[#8b949e]">
          Новый API Key
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            disabled={busy !== null}
            placeholder={
              view.apiKey.configured
                ? `Заменить (текущий ${view.apiKey.mask ?? "…"})`
                : "Введите Binance API key"
            }
            className={`${inputCls} mt-1 font-mono text-xs`}
          />
        </label>
        <label className="block text-xs text-[#8b949e]">
          Новый API Secret
          <input
            type="password"
            autoComplete="off"
            value={apiSecret}
            onChange={(e) => setApiSecret(e.target.value)}
            disabled={busy !== null}
            placeholder={
              view.apiSecret.configured
                ? `Заменить (текущий ${view.apiSecret.mask ?? "…"})`
                : "Введите Binance API secret"
            }
            className={`${inputCls} mt-1 font-mono text-xs`}
          />
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={() => void save()}
          disabled={busy !== null || !apiKey.trim() || !apiSecret.trim()}
        >
          {busy === "save" ? (
            <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="mr-1.5 h-3.5 w-3.5" />
          )}
          {view.apiKey.configured ? "Заменить ключи" : "Сохранить ключи"}
        </Button>
        {view.apiKey.configured && (
          <Button
            variant="destructive"
            size="sm"
            onClick={() => void remove()}
            disabled={busy !== null}
          >
            {busy === "delete" ? (
              <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
            )}
            Удалить ключи
          </Button>
        )}
      </div>
      {error && (
        <div className="mt-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}
      {message && !error && (
        <div className="mt-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {message}
        </div>
      )}
    </div>
  );
}

function fieldInputValue(setting: BotSettingView): string {
  if (setting.kind === "boolean") return setting.value ? "true" : "false";
  return String(setting.value ?? "");
}

function BotSettingsPanel({
  snapshot,
  onUpdated,
  onAuthError,
  onReload,
}: {
  snapshot: SettingsSnapshot;
  onUpdated: (snapshot: SettingsSnapshot) => void;
  onAuthError: (e: unknown) => void;
  onReload: () => Promise<void>;
}) {
  const botSettings = snapshot.botSettings;
  const [dirty, setDirty] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"save" | "restart" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [needRestart, setNeedRestart] = useState(false);
  const [restartMessage, setRestartMessage] = useState<string | null>(null);
  const [fieldBusy, setFieldBusy] = useState<Set<string>>(new Set());
  const [fieldError, setFieldError] = useState<Record<string, string>>({});
  const [fieldMessage, setFieldMessage] = useState<Record<string, string>>({});

  useEffect(() => {
    setDirty({});
    setNeedRestart(false);
  }, [botSettings.env, botSettings.updatedAt]);

  const dirtyKeys = Object.keys(dirty);
  const byKey = new Map(botSettings.settings.map((s) => [s.key, s]));

  const normalizeValue = (def: BotSettingView, raw: string): number | boolean | string | null => {
    if (def.kind === "boolean") {
      return raw === "true";
    }
    if (def.kind === "enum") {
      if (!def.options?.includes(raw)) return null;
      return raw;
    }
    const normalized = raw.replace(",", ".").trim();
    const n = Number(normalized);
    if (!normalized || !Number.isFinite(n)) return null;
    if (def.kind === "integer" && !Number.isInteger(n)) return null;
    return n;
  };

  const save = async () => {
    if (dirtyKeys.length === 0) {
      setError("Измените хотя бы одну настройку.");
      setMessage(null);
      return;
    }
    const payload: Record<string, number | boolean | string> = {};
    for (const key of dirtyKeys) {
      const def = byKey.get(key);
      if (!def) continue;
      const val = normalizeValue(def, dirty[key]);
      if (val === null) {
        setError(`«${def.label}»: введите корректное значение.`);
        return;
      }
      payload[key] = val as string | number | boolean;
    }
    if (
      !window.confirm(
        `Применить выбранные поля (${dirtyKeys.length}) ко всем ${botSettings.totalPairs} парам? ` +
          "Индивидуальные параметры, которые вы не меняли, останутся без изменений.",
      )
    ) {
      return;
    }
    setBusy("save");
    setError(null);
    setMessage(null);
    setRestartMessage(null);
    try {
      const res = await saveBotSettings(payload, true);
      onUpdated(res);
      setDirty({});
      setMessage(`Сохранено и применено ко всем ${res.result.appliedPairs || botSettings.totalPairs} парам.`);
      const requiresRestart = dirtyKeys.some((k) => byKey.get(k)?.restartRequired);
      if (requiresRestart) setNeedRestart(true);
    } catch (e) {
      if (isAuthError(e)) onAuthError(e);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const saveField = async (key: string, label: string) => {
    const def = byKey.get(key);
    if (!def) return;
    const raw = dirty[key];
    if (raw === undefined) return;
    const val = normalizeValue(def, raw);
    if (val === null) {
      setFieldError((prev) => ({ ...prev, [key]: `«${label}»: введите корректное значение.` }));
      return;
    }
    setFieldBusy((prev) => new Set([...prev, key]));
    setFieldError((prev) => { const next = { ...prev }; delete next[key]; return next; });
    setFieldMessage((prev) => { const next = { ...prev }; delete next[key]; return next; });
    try {
      const res = await saveBotSettings({ [key]: val as string | number | boolean }, true);
      onUpdated(res);
      setDirty((prev) => { const next = { ...prev }; delete next[key]; return next; });
      setFieldMessage((prev) => ({ ...prev, [key]: `«${label}» сохранено.` }));
      if (def.restartRequired) setNeedRestart(true);
    } catch (e) {
      if (isAuthError(e)) onAuthError(e);
      setFieldError((prev) => ({ ...prev, [key]: errorMessage(e) }));
    } finally {
      setFieldBusy((prev) => { const next = new Set(prev); next.delete(key); return next; });
    }
  };

  const restart = async () => {
    if (
      !window.confirm(
        "Перезапустить запущенных ботов? Будут перезапущены только текущие запущенные боты; state-файлы сохранены, позиции не закрываются.",
      )
    ) {
      return;
    }
    setBusy("restart");
    setError(null);
    setRestartMessage(null);
    try {
      const res = await restartRunningBots();
      if (res.stopped.length === 0) {
        setRestartMessage("Запущенных ботов нет — перезапускать нечего.");
      } else {
        const failedText = res.failed.length
          ? ` Не удалось: ${res.failed.map((f) => `${f.symbol}${f.error || f.message ? ` (${f.error || f.message})` : ""}`).join(", ")}.`
          : ".";
        setRestartMessage(
          `Перезапущено ботов: ${res.restarted.length} из ${res.stopped.length}.${failedText}`,
        );
      }
      setNeedRestart(false);
      await onReload();
    } catch (e) {
      if (isAuthError(e)) onAuthError(e);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const sections = BOT_SECTION_ORDER.map((section) => ({
    section,
    settings: botSettings.settings.filter((s) => s.section === section),
  })).filter((g) => g.settings.length > 0);
  const anyDifferent = botSettings.settings.some((s) => s.scope === "bot" && s.differentPairs > 0);
  const anyRestart = botSettings.settings.some((s) => s.restartRequired);

  return (
    <>
      <Card className="border border-[#2b3440] bg-[#161b22]">
        <CardHeader className="px-4 pb-2 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base text-[#e6edf3]">
              Настройки бота — все пары ({botSettings.totalPairs})
            </CardTitle>
            {dirtyKeys.length > 0 && (
              <Badge className="border border-[#f0b90b]/40 bg-[#f0b90b]/10 px-2 py-0.5 text-[10px] font-semibold text-[#f0b90b]">
                изменено: {dirtyKeys.length}
              </Badge>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-[#8b949e]">
            Значения из формы применяются общим значением ко всем {botSettings.totalPairs} парам
            после подтверждения; индивидуальные параметры, которые вы не выбирали, не
            затрагиваются. Hot-reload-поля применяются к новым входам сразу, структурные поля —
            только после перезапуска ботов. Окружение:{" "}
            <span className="font-mono text-[#c9d1d9]">{botSettings.env}</span>.
          </p>
          {anyDifferent && (
            <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                У части пар значения отличаются от общих (в списке ниже отмечено «отличается у N из
                {` ${botSettings.totalPairs}`}»). При сохранении выбранного поля оно перезапишет
                значение у всех пар.
              </span>
            </div>
          )}
        </CardHeader>
        <CardContent className="space-y-3 px-4 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={() => void save()}
              disabled={busy !== null || dirtyKeys.length === 0}
            >
              {busy === "save" ? (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="mr-1.5 h-3.5 w-3.5" />
              )}
              Сохранить и применить
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setDirty({});
                setError(null);
                setMessage(null);
              }}
              disabled={busy !== null || dirtyKeys.length === 0}
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              Сбросить изменения
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void restart()}
              disabled={busy !== null}
              className={
                needRestart || anyRestart
                  ? "border-amber-500/50 text-amber-200 hover:bg-amber-500/10"
                  : "border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
              }
            >
              {busy === "restart" ? (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              )}
              Перезапустить запущенных ботов
            </Button>
          </div>
          {needRestart && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Сохранены поля, требующие рестарта (плечо, комиссия PnL, trade_mode или
                env-параметры reverse/лимитов). Нажмите «Перезапустить запущенных ботов», чтобы
                применить их к работающим процессам. Автоматически боты не перезапускаются.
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
          {restartMessage && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              {restartMessage}
            </div>
          )}
        </CardContent>
      </Card>

      {sections.map(({ section, settings }) => (
        <Card key={section} className="border border-[#2b3440] bg-[#161b22]">
          <CardHeader className="px-4 pb-2 pt-4">
            <CardTitle className="text-base text-[#e6edf3]">
              {BOT_SECTION_TITLES[section]}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 px-4 pb-4">
            {settings.map((setting) => {
              const current = dirty[setting.key] ?? fieldInputValue(setting);
              const restartBadge = setting.restartRequired;
              return (
                <div
                  key={setting.key}
                  className="rounded-lg border border-[#2b3440] bg-[#0d1117]/40 p-3"
                >
                  <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_190px] md:items-start">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-[#e6edf3]">
                          {setting.label}
                        </span>
                        <span className="font-mono text-[10px] text-[#6e7681]">
                          {setting.key}
                        </span>
                        {restartBadge && (
                          <Badge className="border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                            нужен рестарт
                          </Badge>
                        )}
                        {setting.scope === "global" && (
                          <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">
                            глобально
                          </Badge>
                        )}
                        {setting.scope === "runtime" && (
                          <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">
                            API/runtime
                          </Badge>
                        )}
                        {setting.scope === "bot" && setting.differentPairs > 0 && (
                          <Badge className="border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                            отличается у {setting.differentPairs} из {setting.totalPairs}
                          </Badge>
                        )}
                      </div>
                      {setting.hint && (
                        <p className="mt-1 text-[11px] leading-relaxed text-[#6e7681]">
                          {setting.hint}
                        </p>
                      )}
                      <p className="mt-1 text-[10px] text-[#6e7681]">
                        По умолчанию:{" "}
                        <span className="font-mono text-[#8b949e]">
                          {String(setting.default)}
                        </span>
                        {setting.unit ? ` ${setting.unit}` : ""}
                        {setting.scope === "bot"
                          ? " · применяется ко всем парам (YAML + БД)"
                          : setting.scope === "global"
                            ? " · общий файл global_limits/max_chain_legs"
                            : " · runtime-настройка API/ботов"}
                      </p>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                      <div className="flex-1 min-w-0">
                        {setting.kind === "boolean" ? (
                          <select
                            value={current}
                            onChange={(e) =>
                              setDirty((prev) => ({ ...prev, [setting.key]: e.target.value }))
                            }
                            disabled={busy !== null}
                            className={`${inputCls} font-mono text-xs`}
                          >
                            <option value="true">Включено (true)</option>
                            <option value="false">Выключено (false)</option>
                          </select>
                        ) : setting.kind === "enum" ? (
                          <select
                            value={current}
                            onChange={(e) =>
                              setDirty((prev) => ({ ...prev, [setting.key]: e.target.value }))
                            }
                            disabled={busy !== null}
                            className={`${inputCls} font-mono text-xs`}
                          >
                            {(setting.options ?? []).map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            inputMode={setting.kind === "integer" ? "numeric" : "decimal"}
                            value={current}
                            onChange={(e) =>
                              setDirty((prev) => ({ ...prev, [setting.key]: e.target.value }))
                            }
                            disabled={busy !== null}
                            className={`${inputCls} font-mono text-xs`}
                          />
                        )}
                        {setting.unit && setting.kind !== "boolean" && setting.kind !== "enum" && (
                          <div className="mt-1 text-right text-[10px] text-[#6e7681]">
                            {setting.unit}
                            {setting.min !== undefined || setting.max !== undefined
                              ? ` · ${setting.min ?? "…"}–${setting.max ?? "…"}`
                              : ""}
                          </div>
                        )}
                      </div>
                      <div className="flex items-end gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void saveField(setting.key, setting.label)}
                          disabled={
                            busy !== null ||
                            fieldBusy.has(setting.key) ||
                            dirty[setting.key] === undefined
                          }
                          className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
                        >
                          {fieldBusy.has(setting.key) ? (
                            <RefreshCw className="mr-1 h-3 w-3 animate-spin" />
                          ) : (
                            <Save className="mr-1 h-3 w-3" />
                          )}
                          Сохранить
                        </Button>
                        {fieldError[setting.key] && (
                          <span className="text-[10px] text-red-400">{fieldError[setting.key]}</span>
                        )}
                        {fieldMessage[setting.key] && (
                          <span className="text-[10px] text-emerald-400">{fieldMessage[setting.key]}</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ))}
    </>
  );
}

export default function SettingsPage() {
  const [session, setSession] = useState<SettingsSession | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [adminToken, setAdminToken] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [modeBusy, setModeBusy] = useState<LicenseEdition | null>(null);
  const [modeError, setModeError] = useState<string | null>(null);
  const [modeMessage, setModeMessage] = useState<string | null>(null);

  const [globalMaxChainLegs, setGlobalMaxChainLegsState] = useState<number | null>(null);
  const [globalMaxChainLegsLoading, setGlobalMaxChainLegsLoading] = useState(false);
  const [globalMaxChainLegsBusy, setGlobalMaxChainLegsBusy] = useState(false);
  const [globalMaxChainLegsError, setGlobalMaxChainLegsError] = useState<string | null>(null);
  const [globalMaxChainLegsMessage, setGlobalMaxChainLegsMessage] = useState<string | null>(null);

  const loadGlobalMaxChainLegs = useCallback(async () => {
    setGlobalMaxChainLegsLoading(true);
    setGlobalMaxChainLegsError(null);
    try {
      const r = await fetchGlobalMaxChainLegs();
      setGlobalMaxChainLegsState(r.max_chain_legs ?? null);
    } catch (e) {
      setGlobalMaxChainLegsError(errorMessage(e));
    } finally {
      setGlobalMaxChainLegsLoading(false);
    }
  }, []);

  const saveGlobalMaxChainLegs = useCallback(async (value: number | null) => {
    setGlobalMaxChainLegsBusy(true);
    setGlobalMaxChainLegsError(null);
    setGlobalMaxChainLegsMessage(null);
    try {
      await updateGlobalMaxChainLegs(value);
      setGlobalMaxChainLegsState(value);
      setGlobalMaxChainLegsMessage(
        value === null
          ? "Глобальный лимит ног сброшен — используются per-bot значения из YAML."
          : `Глобальный лимит ног реверса установлен: ${value} (0 = без лимита).`,
      );
    } catch (e) {
      setGlobalMaxChainLegsError(errorMessage(e));
    } finally {
      setGlobalMaxChainLegsBusy(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    setSnapshotLoading(true);
    setLoadError(null);
    try {
      const snap = await fetchSettings();
      setSnapshot(snap);
    } catch (e) {
      if (isAuthError(e)) {
        setSnapshot(null);
        setSession((prev) => (prev ? { ...prev, authenticated: false } : prev));
      } else {
        setLoadError(errorMessage(e));
      }
    } finally {
      setSnapshotLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await fetchSettingsSession();
        if (!alive) return;
        setSession(s);
        if (s.authenticated) {
          await loadSettings();
          await loadGlobalMaxChainLegs();
        }
      } catch (e) {
        if (alive) setSessionError(errorMessage(e));
      } finally {
        if (alive) setSessionLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [loadSettings, loadGlobalMaxChainLegs]);

  const isTelegramMode = session?.mode === "telegram" || (!!session && !session.hostedSite);

  // Локальная установка: пока нет доступа, периодически проверяем статус
  // регистрации (после привязки Telegram настройки откроются сами).
  useEffect(() => {
    if (!isTelegramMode || session?.authenticated) return;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void (async () => {
        try {
          const s = await fetchSettingsSession();
          setSession(s);
          if (s.authenticated) {
            await loadSettings();
            await loadGlobalMaxChainLegs();
          }
        } catch {
          /* следующая попытка через интервал */
        }
      })();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isTelegramMode, session?.authenticated, loadSettings, loadGlobalMaxChainLegs]);

  const onTelegramRegistered = useCallback(() => {
    void (async () => {
      try {
        const s = await fetchSettingsSession(true);
        setSession(s);
        if (s.authenticated) {
          await loadSettings();
          await loadGlobalMaxChainLegs();
        }
      } catch {
        /* следующая попытка по таймеру */
      }
    })();
  }, [loadSettings, loadGlobalMaxChainLegs]);

  const handleAuthError = useCallback((e: unknown) => {
    if (!isAuthError(e)) return;
    setSnapshot(null);
    setSession((prev) => (prev ? { ...prev, authenticated: false } : prev));
    setLoginError(
      "Доступ к настройкам закрыт. Обновите страницу или проверьте регистрацию через Telegram.",
    );
  }, []);

  const doLogin = async () => {
    if (!adminToken) {
      setLoginError("Введите токен администратора.");
      return;
    }
    setLoginBusy(true);
    setLoginError(null);
    try {
      await loginSettings(adminToken);
      setAdminToken("");
      setSession((prev) => (prev ? { ...prev, authenticated: true } : prev));
      await loadSettings();
    } catch (e) {
      setLoginError(errorMessage(e));
    } finally {
      setLoginBusy(false);
    }
  };

  const doLogout = async () => {
    try {
      await logoutSettings();
    } catch {
      /* cookie всё равно будет очищена на следующем входе */
    }
    setSnapshot(null);
    setAdminToken("");
    setLoginError(null);
    setModeError(null);
    setModeMessage(null);
    setSession((prev) => (prev ? { ...prev, authenticated: false } : prev));
  };

  const updateSnapshot = useCallback((snap: SettingsSnapshot) => {
    setSnapshot(snap);
  }, []);

  const switchMode = async (next: LicenseEdition) => {
    if (!snapshot || snapshot.mode.edition === next) return;
    const labelNext = next === "pro" ? "PRO (все 66 пар)" : "FREE (одна активная пара)";
    if (
      !window.confirm(
        `Переключить режим сайта на ${labelNext}? Изменение сразу влияет на новые запуски пар и ручные заявки; запущенные боты не останавливаются.`,
      )
    ) {
      return;
    }
    setModeBusy(next);
    setModeError(null);
    setModeMessage(null);
    try {
      const res = await setSiteEdition(next);
      updateSnapshot(res);
      setModeMessage(
        next === "pro"
          ? "Включён PRO-режим: новые запуски пар и ручные заявки доступны для всех 66 пар."
          : "Включён FREE-режим: новые запуски ограничены одной активной парой.",
      );
    } catch (e) {
      handleAuthError(e);
      setModeError(errorMessage(e));
    } finally {
      setModeBusy(null);
    }
  };

  const applyLocalLicense = (next: LicenseStatus) => {
    setSnapshot((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        license: next,
        mode: {
          ...prev.mode,
          edition: next.edition,
          status: next.status,
          licensed: next.licensed,
          canStartNewEntries: next.canStartNewEntries,
          maxActivePairs: next.maxActivePairs,
          message: next.message,
        },
      };
    });
  };

  const tradingEnv = getTradingEnv();
  const switchTradingEnv = (next: TradingEnv) => {
    if (next === tradingEnv) return;
    const labelNext =
      next === "testnet"
        ? "TESTNET (Binance Futures Testnet, виртуальные деньги)"
        : "LIVE (Binance Futures, реальные деньги)";
    if (
      !window.confirm(
        `Переключить дашборд в режим ${labelNext}?\n\n` +
          `Страница перезагрузится и будет работать с ${next}-стеком: свои ключи Binance, боты, позиции и база. ` +
          `Боты другого режима не останавливаются.`,
      )
    ) {
      return;
    }
    setTradingEnv(next);
    window.location.reload();
  };

  const edition: LicenseEdition = snapshot?.mode.edition ?? "free";
  const hostedSite = snapshot?.hostedSite ?? session?.hostedSite ?? false;
  const isProActive =
    !!snapshot &&
    snapshot.mode.edition === "pro" &&
    snapshot.mode.licensed &&
    snapshot.mode.canStartNewEntries;

  return (
    <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
      <div className="mx-auto w-full max-w-4xl space-y-5 px-3 py-4 sm:px-6 sm:py-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              asChild
              variant="outline"
              size="sm"
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              <a href="/" title="Вернуться в дашборд">
                <ArrowLeft className="h-4 w-4" />
                Дашборд
              </a>
            </Button>
            {hostedSite && (
              <Button asChild variant="outline" size="sm" className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]">
                <a href="/users" title="Управление пользователями и лицензиями (админ-сайт)">
                  <Users className="w-4 h-4 mr-2" />Пользователи
                </a>
              </Button>
            )}
            <div className="min-w-0">
              <h1 className="text-lg font-semibold tracking-tight text-[#e6edf3] sm:text-xl">
                Настройки
              </h1>
              <p className="text-[11px] text-[#8b949e] sm:text-xs">
                {isTelegramMode
                  ? "Ключи Binance и AI, режим Live/Testnet и Free/PRO. Доступ открывается после регистрации через Telegram."
                  : "Ключи Binance и AI, режим Live/Testnet и Free/PRO. Доступ только после входа администратора."}
              </p>
            </div>
          </div>
          {session?.authenticated && (
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                className={
                  tradingEnv === "live"
                    ? "border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold text-red-300"
                    : "border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300"
                }
              >
                {tradingEnv === "live" ? "LIVE" : "TESTNET"}
              </Badge>
              <Badge
                className={
                  edition === "pro"
                    ? "border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                    : "border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]"
                }
              >
                {edition === "pro" ? "PRO" : "FREE"}
              </Badge>
              {isTelegramMode && session.registration?.username && (
                <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#c9d1d9]">
                  Telegram: @{session.registration.username}
                </Badge>
              )}
              {!isTelegramMode && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void doLogout()}
                  className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
                >
                  <LogOut className="mr-1.5 h-3.5 w-3.5" />
                  Выйти
                </Button>
              )}
            </div>
          )}
        </header>

        {sessionLoading && (
          <Card className="border border-[#2b3440] bg-[#161b22]">
            <CardContent className="flex items-center gap-2 px-4 py-6 text-sm text-[#8b949e]">
              <RefreshCw className="h-4 w-4 animate-spin" />
              Проверяю доступ к настройкам…
            </CardContent>
          </Card>
        )}

        {!sessionLoading && sessionError && (
          <Card className="border border-red-500/40 bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-red-300">
                <AlertTriangle className="h-4 w-4" />
                Не удалось проверить доступ
              </div>
              <p className="text-xs text-[#8b949e]">{sessionError}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => window.location.reload()}
                className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
              >
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                Повторить
              </Button>
            </CardContent>
          </Card>
        )}

        {!sessionLoading && !sessionError && isTelegramMode && session && !session.authenticated && (
          <div className="mx-auto w-full max-w-xl space-y-3">
            <RegistrationCard
              installationId={session.registration?.installation_id ?? null}
              onRegistered={onTelegramRegistered}
            />
            {session.registration?.error && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                Сервис регистрации: {session.registration.error}
              </div>
            )}
          </div>
        )}

        {!sessionLoading && !sessionError && session && !isTelegramMode && !session.configured && (
          <Card className="mx-auto w-full max-w-md border border-amber-500/40 bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-amber-300">
                <Lock className="h-4 w-4" />
                Админ-доступ к настройкам не настроен
              </div>
              <p className="text-xs leading-relaxed text-[#8b949e]">
                На серверной установке доступ к настройкам закрыт, пока в{" "}
                <span className="font-mono">.env.live</span> не задан токен администратора. Добавьте
                строку{" "}
                <span className="font-mono text-[#e6edf3]">SETTINGS_ADMIN_TOKEN=&lt;токен&gt;</span>{" "}
                и перезапустите API-сервис.
              </p>
            </CardContent>
          </Card>
        )}

        {!sessionLoading && !sessionError && session && !isTelegramMode && session.configured && !session.authenticated && (
          <Card className="mx-auto w-full max-w-md border border-[#2b3440] bg-[#161b22]">
            <CardHeader className="px-4 pb-2 pt-4">
              <CardTitle className="flex items-center gap-2 text-base text-[#e6edf3]">
                <ShieldCheck className="h-4 w-4 text-[#f0b90b]" />
                Вход администратора
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 px-4 pb-4">
              <p className="text-xs leading-relaxed text-[#8b949e]">
                Введите токен администратора из{" "}
                <span className="font-mono text-[#c9d1d9]">SETTINGS_ADMIN_TOKEN</span>. Сессия
                хранится в защищённой HttpOnly cookie.
              </p>
              <label className="block text-xs text-[#8b949e]">
                Токен администратора
                <input
                  type="password"
                  autoComplete="off"
                  value={adminToken}
                  onChange={(e) => setAdminToken(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !loginBusy) void doLogin();
                  }}
                  disabled={loginBusy}
                  placeholder="Токен администратора"
                  className={`${inputCls} mt-1`}
                />
              </label>
              {loginError && (
                <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {loginError}
                </div>
              )}
              <Button
                className="w-full"
                onClick={() => void doLogin()}
                disabled={loginBusy || !adminToken}
              >
                {loginBusy ? (
                  <RefreshCw className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <KeyRound className="mr-1.5 h-4 w-4" />
                )}
                {loginBusy ? "Проверка…" : "Войти"}
              </Button>
            </CardContent>
          </Card>
        )}

        {!sessionLoading && !sessionError && session?.authenticated && (
          <>
            <UpdatesPanel hostedSite={hostedSite} />

            {snapshotLoading && !snapshot && (
              <Card className="border border-[#2b3440] bg-[#161b22]">
                <CardContent className="flex items-center gap-2 px-4 py-6 text-sm text-[#8b949e]">
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  Загружаю настройки…
                </CardContent>
              </Card>
            )}

            {loadError && !snapshot && (
              <Card className="border border-red-500/40 bg-[#161b22]">
                <CardContent className="space-y-2 px-4 py-4">
                  <div className="flex items-center gap-2 text-sm font-medium text-red-300">
                    <AlertTriangle className="h-4 w-4" />
                    Не удалось загрузить настройки
                  </div>
                  <p className="text-xs text-[#8b949e]">{loadError}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void loadSettings()}
                    className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
                  >
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                    Повторить
                  </Button>
                </CardContent>
              </Card>
            )}

            {snapshot && (
              <>
                {/* Режим торговли: Live / Testnet */}
                <Card className="border border-[#2b3440] bg-[#161b22]">
                  <CardHeader className="px-4 pb-2 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-base text-[#e6edf3]">
                        Режим торговли: Live / Testnet
                      </CardTitle>
                      <Badge
                        className={
                          tradingEnv === "live"
                            ? "border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold text-red-300"
                            : "border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300"
                        }
                      >
                        {tradingEnv === "live"
                          ? "LIVE · реальные деньги"
                          : "TESTNET · виртуальные деньги"}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-[#8b949e]">
                      Переключатель меняет окружение всего дашборда: в Live работают ключи{" "}
                      <span className="font-mono">.env.live</span>, live-боты и база{" "}
                      <span className="font-mono">bot_live.db</span>; в Testnet — ключи{" "}
                      <span className="font-mono">.env.testnet</span>, testnet-боты и база{" "}
                      <span className="font-mono">bot_testnet.db</span>. У каждого режима свои боты,
                      позиции и настройки.
                    </p>
                  </CardHeader>
                  <CardContent className="space-y-3 px-4 pb-4">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => switchTradingEnv("live")}
                        disabled={tradingEnv === "live"}
                        className={`rounded-lg border px-3 py-2.5 text-left transition disabled:opacity-70 ${
                          tradingEnv === "live"
                            ? "border-red-500/50 bg-red-500/10"
                            : "border-[#2b3440] bg-[#0d1117]/40 hover:border-red-500/40"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-red-300">LIVE</span>
                          {tradingEnv === "live" ? (
                            <CheckCircle2 className="h-4 w-4 text-red-300" />
                          ) : (
                            <span className="text-[10px] uppercase tracking-wide text-[#6e7681]">
                              переключить
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#8b949e]">
                          Реальные деньги · Binance Futures Live
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => switchTradingEnv("testnet")}
                        disabled={tradingEnv === "testnet"}
                        className={`rounded-lg border px-3 py-2.5 text-left transition disabled:opacity-70 ${
                          tradingEnv === "testnet"
                            ? "border-sky-500/50 bg-sky-500/10"
                            : "border-[#2b3440] bg-[#0d1117]/40 hover:border-sky-500/40"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-sky-300">TESTNET</span>
                          {tradingEnv === "testnet" ? (
                            <CheckCircle2 className="h-4 w-4 text-sky-300" />
                          ) : (
                            <span className="text-[10px] uppercase tracking-wide text-[#6e7681]">
                              переключить
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#8b949e]">
                          Виртуальные деньги · Binance Futures Testnet
                        </div>
                      </button>
                    </div>
                    {snapshot.env && snapshot.env !== tradingEnv && (
                      <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>
                          Выбран режим {tradingEnv.toUpperCase()}, но API отвечает из{" "}
                          {snapshot.env.toUpperCase()}. Проверьте, что контейнер API этого режима
                          запущен, и перезагрузите страницу.
                        </span>
                      </div>
                    )}
                    <p className="text-[11px] text-[#6e7681]">
                      API сейчас:{" "}
                      <span className="font-mono text-[#8b949e]">{snapshot.env || "—"}</span>.
                      Переключение не останавливает ботов другого режима и не закрывает открытые
                      позиции.
                    </p>
                  </CardContent>
                </Card>

                <AutoModeCard env={tradingEnv} onAuthError={handleAuthError} />

                {/* Binance: ключи только выбранного окружения */}
                <Card className="border border-[#2b3440] bg-[#161b22]">
                  <CardHeader className="px-4 pb-2 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-2 text-base text-[#e6edf3]">
                        <KeyRound className="h-4 w-4 text-[#8b949e]" />
                        Ключи Binance Futures — {tradingEnv === "live" ? "Live" : "Testnet"}
                      </CardTitle>
                      <div className="flex flex-wrap items-center gap-2">
                        <ConfiguredBadge field={snapshot.binanceEnvs[tradingEnv].apiKey} />
                        {tradingEnv === "live" ? (
                          <Badge className="border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold text-red-300">
                            LIVE · реальные деньги
                          </Badge>
                        ) : (
                          <Badge className="border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                            TESTNET · виртуальные деньги
                          </Badge>
                        )}
                      </div>
                    </div>
                    <p className="text-[11px] text-[#8b949e]">
                      Показаны ключи выбранного режима; они пишутся в <span className="font-mono">.env.{tradingEnv}</span>. Функционал
                      одинаковый в Free и PRO. Значения никогда не возвращаются полностью — только
                      маска последних 4 символов.
                    </p>
                    <p className="text-[11px] text-[#8b949e]">
                      Регистрация: <a href="https://www.binance.com/register?ref=F8XZ4UVQ" target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-[#2b3440] underline-offset-2">binance.com/register</a>
                      {tradingEnv === "live" ? (
                        <>
                          {" · Ключи API (Live): "}
                          <a href="https://www.binance.com/en/futures/account/api-management" target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-[#2b3440] underline-offset-2">binance.com/futures/account/api-management</a>
                        </>
                      ) : (
                        <>
                          {" · Ключи API (Testnet): "}
                          <a href="https://testnet.binancefuture.com/" target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-[#2b3440] underline-offset-2">testnet.binancefuture.com</a>
                        </>
                      )}
                    </p>
                  </CardHeader>
                  <CardContent className="space-y-3 px-4 pb-4">
                    <BinanceEnvCard
                      key={tradingEnv}
                      envKey={tradingEnv}
                      title={
                        tradingEnv === "live"
                          ? "Binance Futures Live (реальные деньги)"
                          : "Binance Futures Testnet (виртуальные деньги)"
                      }
                      hint={
                        tradingEnv === "live"
                          ? "Используются live-ботами и live-стеком."
                          : "Используются отдельным testnet-стеком и testnet-ботами."
                      }
                      view={snapshot.binanceEnvs[tradingEnv]}
                      onSave={(key, secret) => saveBinanceKeysForEnv(tradingEnv, key, secret)}
                      onDelete={() => deleteBinanceKeysForEnv(tradingEnv)}
                      onUpdated={updateSnapshot}
                      onAuthError={handleAuthError}
                    />
                  </CardContent>
                </Card>

                {/* Бесплатный AI */}
                <Card className="border border-[#2b3440] bg-[#161b22]">
                  <CardHeader className="px-4 pb-2 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-base text-[#e6edf3]">
                        Бесплатный ИИ для AI-разбора
                      </CardTitle>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#c9d1d9]">
                          общий ключ для Live и Testnet
                        </Badge>
                        <Badge
                          className={
                            isProActive
                              ? "border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                              : "border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]"
                          }
                        >
                          {isProActive ? "доступен" : "только в PRO"}
                        </Badge>
                      </div>
                    </div>
                    <p className="text-[11px] text-[#8b949e]">
                      Один ключ на установку, общий для Live и Testnet: сохраняется сразу в{" "}
                      <span className="font-mono">.env.live</span> и{" "}
                      <span className="font-mono">.env.testnet</span>. Gemini, Groq и
                      OpenRouter-free доступны только в PRO (в TESTNET — ДЕМО PRO без лицензии): 10
                      использований за каждый $1 доната (оплаченные дни × 10). Ключ вводится здесь,
                      в браузере не хранится.
                    </p>
                    <p className="text-[11px] text-[#8b949e]">
                      Регистрация: <a href="https://aistudio.google.com/" target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-[#2b3440] underline-offset-2">aistudio.google.com</a> · <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-[#2b3440] underline-offset-2">openrouter.ai/keys</a> · <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-[#2b3440] underline-offset-2">console.groq.com/keys</a>
                    </p>
                  </CardHeader>
                  <CardContent className="space-y-2 px-4 pb-4">
                    {!isProActive && (
                      <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        Сейчас активен FREE — автоматический AI-разбор недоступен, в окне ручной
                        заявки остаётся только ручной сценарий (промпт + скриншот в свой ИИ).
                      </div>
                    )}
                    <SecretSettingRow
                      title="Gemini (Google AI Studio)"
                      envName="GEMINI_API_KEY"
                      field={snapshot.freeAi.gemini}
                      disabled={!isProActive}
                      onSave={(v) => saveAiSetting("gemini", v)}
                      onDelete={() => deleteAiSetting("gemini")}
                      onUpdated={updateSnapshot}
                      onAuthError={handleAuthError}
                    />
                    <SecretSettingRow
                      title="Groq (vision)"
                      envName="GROQ_API_KEY"
                      field={snapshot.freeAi.groq}
                      disabled={!isProActive}
                      onSave={(v) => saveAiSetting("groq", v)}
                      onDelete={() => deleteAiSetting("groq")}
                      onUpdated={updateSnapshot}
                      onAuthError={handleAuthError}
                    />
                    <SecretSettingRow
                      title="OpenRouter (free vision)"
                      envName="OPENROUTER_API_KEY"
                      field={snapshot.freeAi.openrouter}
                      disabled={!isProActive}
                      onSave={(v) => saveAiSetting("openrouter_free", v)}
                      onDelete={() => deleteAiSetting("openrouter_free")}
                      onUpdated={updateSnapshot}
                      onAuthError={handleAuthError}
                    />
                  </CardContent>
                </Card>

                {/* Платный AI */}
                <Card className="border border-[#2b3440] bg-[#161b22]">
                  <CardHeader className="px-4 pb-2 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-base text-[#e6edf3]">
                        Платный ИИ — OpenRouter PRO
                      </CardTitle>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge className="border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#c9d1d9]">
                          общий ключ для Live и Testnet
                        </Badge>
                        <Badge
                          className={
                            isProActive
                              ? "border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                              : "border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]"
                          }
                        >
                          {isProActive ? "доступен" : "только в PRO"}
                        </Badge>
                      </div>
                    </div>
                    <p className="text-[11px] text-[#8b949e]">
                      Один ключ на установку, общий для Live и Testnet: сохраняется сразу в{" "}
                      <span className="font-mono">.env.live</span> и{" "}
                      <span className="font-mono">.env.testnet</span>. Ключ OpenRouter используется
                      только при активном PRO (на сайте — переключатель режима ниже, локально —
                      действующая лицензия; в TESTNET — ДЕМО PRO без лицензии). Модель выбирается в
                      окне ручной заявки при заказе анализа. Ключ не принимается из браузера — только
                      из настроек сервера.
                    </p>
                    <p className="text-[11px] text-[#8b949e]">
                      Регистрация: <a href="https://openrouter.ai" target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-[#2b3440] underline-offset-2">openrouter.ai</a>
                    </p>
                  </CardHeader>
                  <CardContent className="space-y-2 px-4 pb-4">
                    {!isProActive && (
                      <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        Сейчас активен FREE — платный AI-разбор в окне ручной заявки недоступен.
                        Настройки можно заполнить заранее.
                      </div>
                    )}
                    <SecretSettingRow
                      title="OpenRouter API-ключ (платный)"
                      envName="PAID_AI_OPENROUTER_API_KEY"
                      field={snapshot.paidAi.openrouterKey}
                      disabled={!isProActive}
                      onSave={(v) => saveAiSetting("openrouter_paid", v)}
                      onDelete={() => deleteAiSetting("openrouter_paid")}
                      onUpdated={updateSnapshot}
                      onAuthError={handleAuthError}
                    />
                  </CardContent>
                </Card>

                {/* Режим сайта / лицензия */}
                <Card className="border border-[#2b3440] bg-[#161b22]">
                  <CardHeader className="px-4 pb-2 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-base text-[#e6edf3]">
                        {hostedSite && snapshot.mode.canSwitch
                          ? "Режим сайта FREE / PRO"
                          : "Лицензия локальной версии"}
                      </CardTitle>
                      <Badge
                        className={
                          edition === "pro"
                            ? "border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                            : "border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]"
                        }
                      >
                        {edition === "pro" ? "PRO · 66 пар" : "FREE · 1 пара"}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 px-4 pb-4">
                    {hostedSite && snapshot.mode.canSwitch ? (
                      <>
                        <p className="text-xs leading-relaxed text-[#8b949e]">
                          Переключатель действует вручную без оплаты и применяется сразу к новым
                          действиям: запуску новых пар и новым ручным заявкам. Уже запущенные
                          боты не останавливаются. Переключатель касается только LIVE; на
                          TESTNET всегда работает ДЕМО PRO: 66 пар, авторежим и автоматический
                          ИИ доступны без лицензии.
                        </p>
                        <div className="grid gap-2 sm:grid-cols-2">
                          <button
                            type="button"
                            onClick={() => void switchMode("free")}
                            disabled={modeBusy !== null}
                            className={`rounded-lg border px-3 py-2.5 text-left transition disabled:opacity-60 ${
                              edition === "free"
                                ? "border-[#3b4656] bg-[#21262d]"
                                : "border-[#2b3440] bg-[#0d1117]/40 hover:border-[#3b4656]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-[#e6edf3]">FREE</span>
                              {edition === "free" ? (
                                <CheckCircle2 className="h-4 w-4 text-[#c9d1d9]" />
                              ) : modeBusy === "free" ? (
                                <RefreshCw className="h-4 w-4 animate-spin text-[#8b949e]" />
                              ) : null}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#8b949e]">
                              Одновременно активна 1 пара (на LIVE)
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void switchMode("pro")}
                            disabled={modeBusy !== null}
                            className={`rounded-lg border px-3 py-2.5 text-left transition disabled:opacity-60 ${
                              edition === "pro"
                                ? "border-emerald-500/50 bg-emerald-500/10"
                                : "border-[#2b3440] bg-[#0d1117]/40 hover:border-emerald-500/40"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-emerald-300">PRO</span>
                              {edition === "pro" ? (
                                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                              ) : modeBusy === "pro" ? (
                                <RefreshCw className="h-4 w-4 animate-spin text-[#8b949e]" />
                              ) : null}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#8b949e]">
                              Все 66 пар одновременно + платный AI (на LIVE)
                            </div>
                          </button>
                        </div>
                        {modeError && (
                          <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                            {modeError}
                          </div>
                        )}
                        {modeMessage && !modeError && (
                          <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                            {modeMessage}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <LicensePanel license={snapshot.license} onChange={applyLocalLicense} />
                        <p className="text-[11px] leading-relaxed text-[#6e7681]">
                          Локальная версия: PRO включается только через донат USDT BEP20 и
                          одноразовый код активации на сайте{" "}
                          <a
                            href="https://ai-chart.duckdns.org/pro"
                            target="_blank"
                            rel="noreferrer"
                            className="text-[#c9d1d9] underline decoration-[#3b4656] underline-offset-2 hover:text-white"
                          >
                            ai-chart.duckdns.org/pro
                          </a>
                          . Ручного переключателя тарифа в локальной сборке нет.
                        </p>
                      </>
                    )}
                  </CardContent>
                </Card>

                <BotSettingsPanel
                  snapshot={snapshot}
                  onUpdated={updateSnapshot}
                  onAuthError={handleAuthError}
                  onReload={loadSettings}
                />

                {/* Глобальный лимит ног реверса (max_chain_legs) для всех пар */}
                <Card className="border border-[#2b3440] bg-[#161b22]">
                  <CardHeader className="px-4 pb-2 pt-4">
                    <CardTitle className="text-base text-[#e6edf3]">
                      Глобальный лимит ног реверса (max_chain_legs)
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 px-4 pb-4">
                    <p className="text-[11px] text-[#6e7681]">
                      Ограничивает максимальную длину reverse-цепочки для всех ботов
                      выбранного окружения (Live/Testnet). 0 = без лимита. Пустое значение сбросит
                      глобальный override — используются per-bot значения из YAML.
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={globalMaxChainLegs === null ? "" : String(globalMaxChainLegs)}
                        onChange={(e) =>
                          setGlobalMaxChainLegsState(
                            e.target.value === "" ? null : Number(e.target.value),
                          )
                        }
                        disabled={globalMaxChainLegsBusy || globalMaxChainLegsLoading}
                        className={inputCls}
                        placeholder="не задан"
                      />
                      <span className="text-[10px] text-[#6e7681]">
                        {globalMaxChainLegs === null
                          ? "не задан (per-bot из YAML)"
                          : globalMaxChainLegs === 0
                            ? "без лимита"
                            : `${globalMaxChainLegs} ног`}
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void saveGlobalMaxChainLegs(globalMaxChainLegs)}
                      disabled={globalMaxChainLegsBusy || globalMaxChainLegsLoading}
                      className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
                    >
                      {globalMaxChainLegsBusy ? (
                        <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      Сохранить глобально
                    </Button>
                    {globalMaxChainLegsError && (
                      <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                        {globalMaxChainLegsError}
                      </div>
                    )}
                    {globalMaxChainLegsMessage && (
                      <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                        {globalMaxChainLegsMessage}
                      </div>
                    )}
                  </CardContent>
                </Card>

              </>
            )}
          </>
        )}

        <footer className="pb-4 text-center text-[11px] text-[#6e7681]">
          Настройки применяются к новым действиям сразу. Ключи Binance — после перезапуска ботов.
        </footer>
      </div>
    </div>
  );
}
