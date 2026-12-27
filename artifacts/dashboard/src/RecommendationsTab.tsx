import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";
import { Badge } from "./components/ui/badge";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "./components/ui/table";
import { RefreshCw, Sparkles } from "lucide-react";
import { startBot, stopBot, type MarketIndicator } from "./hooks/useApi";
import { Button } from "./components/ui/button";
export interface RecommendationBot {
  symbol: string;
  mode: string;
  is_running: boolean;
  stop_requested?: boolean | null;
  timeframe?: string;
  position: { direction: string; entry_price?: number; remaining_qty?: number } | null;
}

interface Props {
  indicators: MarketIndicator[];
  bots: RecommendationBot[];
  loading?: boolean;
  onChanged?: () => void;
  onOpenManual?: (symbol: string) => void;
}

type SortKey = "score" | "atr" | "ema" | "move" | "symbol";
type FilterKey = "all" | "running" | "stopped" | "open" | "flat";

function fmtPct(n: number | null | undefined, d = 2) {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;
}

function fmtPrice(n: number | null | undefined) {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1000) return n.toFixed(2);
  if (abs >= 1) return n.toFixed(4);
  if (abs >= 0.01) return n.toFixed(5);
  return n.toPrecision(6);
}

/**
 * Рекомендательный балл 0..100 — «идёт ли движение на 4h прямо сейчас».
 * Считается на сервере в marketIndicators.ts (единый источник с авто-режимом):
 *
 *   ход 12ч = изменение close за 3 последних закрытых 4h-бара;
 *   сила    = min(|ход 12ч| / (1.0 × ATR%), 1);
 *   чистота = |net| / Σ|Δclose| за те же бары (Kaufman ER, 0..1);
 *   балл    = 100 × сила × чистота.
 *
 * Произведение, а не сумма: большой, но рваный ход (пила) балла не получает.
 * Наклон EMA20 за 40 ч больше не участвует — он держал 95+ ещё 1–2 дня после
 * окончания движения. Состояние бота (запущен/позиция/ждёт флэт) не входит.
 */
export function recommendationScore(ind: MarketIndicator): number | null {
  return ind.recommendation_score ?? null;
}

function verdict(score: number): { label: string; cls: string } {
  if (score >= 70) return { label: "сильное", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40" };
  if (score >= 50) return { label: "умеренное", cls: "bg-yellow-500/15 text-yellow-300 border-yellow-500/40" };
  return { label: "слабое", cls: "bg-red-500/15 text-red-300 border-red-500/40" };
}

function atrCls(regime: MarketIndicator["atr_regime"]) {
  if (regime === "LOW") return "bg-sky-500/15 text-sky-300 border-sky-500/40";
  if (regime === "MID") return "bg-emerald-500/15 text-emerald-300 border-emerald-500/40";
  if (regime === "HIGH") return "bg-amber-500/15 text-amber-300 border-amber-500/40";
  return "bg-[#21262d] text-[#8b949e] border-[#2b3440]";
}


export default function RecommendationsTab({ indicators, bots, loading, onChanged, onOpenManual }: Props) {
  const [sortKey, setSortKey] = useState<SortKey>("score");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [busyBot, setBusyBot] = useState<string | null>(null);

  async function handleBotAction(symbol: string, action: "start" | "stop") {
    setBusyBot(symbol);
    try {
      if (action === "start") {
        const res = await startBot(symbol);
        if (res?.success === false) window.alert(res.message);
        else onChanged?.();
      } else {
        await stopBot(symbol);
      }
      // Не вызываем refreshBots() здесь — он может иметь побочные эффекты на
      // все боты. Список обновится сам через обычный интервал опроса (15с).
    } catch (e) {
      console.error(`[Recommendations] ${action} ${symbol} failed:`, e);
    } finally {
      setBusyBot(null);
    }
  }

  const botBySymbol = useMemo(() => {
    const m = new Map<string, RecommendationBot>();
    for (const b of bots) m.set(b.symbol, b);
    return m;
  }, [bots]);

  const rows = useMemo(() => {
    return indicators
      .map((ind) => {
        const bot = botBySymbol.get(ind.symbol);
        return { ind, bot, score: recommendationScore(ind) };
      })
      .filter(({ bot }) => {
        if (filter === "running") return !!bot?.is_running;
        if (filter === "stopped") return !bot?.is_running;
        if (filter === "open") return !!bot?.position;
        if (filter === "flat") return !bot?.position;
        return true;
      })
      .sort((a, b) => {
        if (sortKey === "score") {
          // При равном балле (оба 100) первыми идут те, у кого больше ход
          // за 12 ч в ATR и чище движение.
          return (b.score ?? -1) - (a.score ?? -1)
            || (b.ind.move_atr ?? 0) - (a.ind.move_atr ?? 0)
            || (b.ind.move_efficiency ?? 0) - (a.ind.move_efficiency ?? 0)
            || a.ind.symbol.localeCompare(b.ind.symbol);
        }
        if (sortKey === "atr") return (b.ind.atr_pct ?? -1) - (a.ind.atr_pct ?? -1) || a.ind.symbol.localeCompare(b.ind.symbol);
        if (sortKey === "ema") return Math.abs(b.ind.ema_dev_pct ?? 0) - Math.abs(a.ind.ema_dev_pct ?? 0) || a.ind.symbol.localeCompare(b.ind.symbol);
        if (sortKey === "move") return (b.ind.move_atr ?? -1) - (a.ind.move_atr ?? -1) || a.ind.symbol.localeCompare(b.ind.symbol);
        return a.ind.symbol.localeCompare(b.ind.symbol);
      });
  }, [indicators, botBySymbol, sortKey, filter]);

  const strong = rows.filter((r) => (r.score ?? -1) >= 70).length;
  const moderate = rows.filter((r) => (r.score ?? -1) >= 50 && (r.score ?? -1) < 70).length;
  const weak = rows.filter((r) => (r.score ?? -1) < 50).length;
  const updatedAt = indicators.reduce<string | null>((acc, i) => {
    if (!i.updated_at) return acc;
    return !acc || i.updated_at > acc ? i.updated_at : acc;
  }, null);

  return (
    <Card className="border border-[#2b3440] bg-[#161b22] text-white">
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base text-[#e6edf3]">
          <Sparkles className="h-4 w-4 text-amber-300" />
          Рекомендации по символам
          <span className="text-xs font-normal text-[#6e7681]">
            справочно · торговая логика ботов не изменяется
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
            сильное: {strong}
          </span>
          <span className="rounded-full border border-yellow-500/40 bg-yellow-500/15 px-2 py-0.5 text-yellow-300">
            умеренное: {moderate}
          </span>
          <span className="rounded-full border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-red-300">
            слабое: {weak}
          </span>
          <span className="text-[#6e7681]">всего: {rows.length}</span>
          {updatedAt && (
            <span className="text-[#6e7681]">
              обновлено: {new Date(updatedAt).toLocaleTimeString("ru-RU")}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1 text-[#8b949e]">
              Сортировка:
              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as SortKey)}
                className="rounded border border-[#2b3440] bg-[#161b22] px-2 py-1 text-[#e6edf3] focus:outline-none focus:ring-1 focus:ring-[#3b4656]"
              >
                <option value="score">по баллу (убывание)</option>
                <option value="atr">по ATR% (убывание)</option>
                <option value="ema">по отклонению от EMA20 (убывание)</option>
                <option value="move">по ходу за 12ч (×ATR, убывание)</option>
                <option value="symbol">по символу (А–Я)</option>
              </select>
            </label>
            <label className="flex items-center gap-1 text-[#8b949e]">
              Фильтр:
              <select
                value={filter}
                onChange={(e) => setFilter(e.target.value as FilterKey)}
                className="rounded border border-[#2b3440] bg-[#161b22] px-2 py-1 text-[#e6edf3] focus:outline-none focus:ring-1 focus:ring-[#3b4656]"
              >
                <option value="all">все</option>
                <option value="running">запущенные боты</option>
                <option value="stopped">остановленные боты</option>
                <option value="flat">без открытой позиции</option>
                <option value="open">с открытой позицией</option>
              </select>
            </label>
          </div>
          <div className="text-xs text-[#6e7681]">
            ATR14%, ход 12ч и чистота — по закрытым 4h klines, кэш ~2 мин
          </div>
        </div>

        {loading && rows.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#6e7681]">Загрузка индикаторов…</div>
        ) : rows.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#6e7681]">Нет данных для отображения.</div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-[#2b3440]">
            <Table>
              <TableHeader>
                <TableRow className="border-[#2b3440] hover:bg-transparent">
                  <TableHead className="w-8 text-[#6e7681]">#</TableHead>
                  <TableHead className="text-[#8b949e]">Символ</TableHead>
                  <TableHead className="text-[#8b949e]">Балл</TableHead>
                  <TableHead className="text-right text-[#8b949e]">Цена</TableHead>
                  <TableHead className="text-right text-[#8b949e]">ATR 14</TableHead>
                  <TableHead className="text-right text-[#8b949e]">EMA20</TableHead>
                  <TableHead className="text-right text-[#8b949e]">Цена / EMA20</TableHead>
                  <TableHead className="text-right text-[#8b949e]">Ход 12ч</TableHead>
                  <TableHead className="text-[#8b949e]">Бот</TableHead>
                  <TableHead className="text-[#8b949e]">Позиция</TableHead>
                  <TableHead className="text-[#8b949e]">Управление</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ ind, bot, score }, idx) => {
                  const v = score != null ? verdict(score) : null;
                  return (
                    <TableRow key={`${ind.symbol}-${ind.timeframe}`} className="border-[#2b3440]">
                      <TableCell className="text-xs text-[#6e7681]">{idx + 1}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenManual?.(ind.symbol)}
                            className="rounded px-1 py-0.5 -mx-1 font-semibold text-[#e6edf3] transition hover:bg-[#21262d] hover:text-sky-300"
                            title={onOpenManual ? "Открыть график и ручной одноразовый вход" : undefined}
                          >
                            {ind.symbol}
                          </button>
                          <span className="rounded bg-[#21262d] px-1.5 py-0.5 text-[10px] text-[#8b949e]">
                            {ind.timeframe}
                          </span>
                          {bot && (
                            <span className={`rounded px-1.5 py-0.5 text-[10px] ${bot.mode === "live" ? "bg-red-500/15 text-red-300" : "bg-[#21262d] text-[#8b949e]"}`}>
                              {bot.mode.toUpperCase()}
                            </span>
                          )}
                        </div>
                        {ind.error && (
                          <div className="mt-0.5 max-w-[220px] truncate text-[10px] text-red-400" title={ind.error}>
                            {ind.error}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold">{score ?? "—"}</span>
                          {v && (
                            <span className={`rounded border px-1.5 py-0.5 text-[10px] ${v.cls}`}>{v.label}</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-mono text-[#c9d1d9]">
                        ${fmtPrice(ind.price)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <span className="font-mono text-[#e6edf3]">
                            {ind.atr_pct != null ? `${ind.atr_pct.toFixed(2)}%` : "—"}
                          </span>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${atrCls(ind.atr_regime)}`}>
                            {ind.atr_regime ?? "—"}
                          </span>
                        </div>
                        {ind.atr_percentile != null && (
                          <div className="text-[10px] text-[#6e7681]">
                            перцентиль {(ind.atr_percentile * 100).toFixed(0)}%
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right font-mono text-[#c9d1d9]">
                        ${fmtPrice(ind.ema20)}
                      </TableCell>
                      <TableCell className="text-right">
                        <span className={`font-mono ${ind.ema_dev_pct == null ? "text-[#6e7681]" : ind.ema_dev_pct >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                          {fmtPct(ind.ema_dev_pct)}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-col items-end">
                          <span
                            className={`font-mono ${
                              ind.move_pct == null
                                ? "text-[#6e7681]"
                                : ind.move_pct >= 0
                                  ? "text-emerald-400"
                                  : "text-red-400"
                            }`}
                          >
                            {fmtPct(ind.move_pct)}
                          </span>
                          <span className="text-[10px] text-[#6e7681]">
                            {ind.move_atr != null ? `${ind.move_atr.toFixed(2)}× ATR` : "—"}
                            {ind.move_efficiency != null
                              ? ` · чистота ${Math.round(ind.move_efficiency * 100)}%`
                              : ""}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        {bot ? (
                          <div className="flex flex-col gap-0.5">
                            <span className={bot.is_running ? "text-emerald-300" : "text-[#6e7681]"}>
                              {bot.is_running ? "● RUNNING" : "○ STOPPED"}
                            </span>
                            {bot.is_running && bot.stop_requested && (
                              <span className="text-[10px] text-amber-300">⏳ ждёт флэт</span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#6e7681]">нет в bots</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {bot?.position ? (
                          <Badge variant={bot.position.direction === "LONG" ? "default" : "destructive"} className="text-[10px]">
                            {bot.position.direction}
                          </Badge>
                        ) : (
                          <span className="text-[#6e7681]">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {bot ? (
                          <div className="flex gap-1">
                            {bot.is_running ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyBot === bot.symbol}
                                onClick={() => void handleBotAction(bot.symbol, "stop")}
                              >
                                {busyBot === bot.symbol ? <RefreshCw className="w-3 h-3 mr-1 animate-spin" /> : null}
                                Стоп
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyBot === bot.symbol}
                                onClick={() => void handleBotAction(bot.symbol, "start")}
                              >
                                {busyBot === bot.symbol ? <RefreshCw className="w-3 h-3 mr-1 animate-spin" /> : null}
                                Старт
                              </Button>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#6e7681] text-xs">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}

        <details className="rounded-lg border border-[#2b3440] bg-[#0d1117]/40 px-3 py-2 text-xs text-[#8b949e]">
          <summary className="cursor-pointer text-[#c9d1d9]">Как считается балл (0–100)</summary>
          <div className="mt-2 space-y-1">
            <div>• балл = 100 × сила × чистота, где считается только последние 12 часов (3 закрытых 4h-бара);</div>
            <div>• сила = |ход за 12ч| / ATR: ход на 1 ATR и больше = максимум; ATR — знаменатель «шума», а не бонус за волатильность;</div>
            <div>• чистота = |итоговый ход| / сумма всех движений внутри окна (0..1): 100% = без откатов, низкая = пила;</div>
            <div>• наклон EMA20 за 40 часов больше не участвует: он держал балл высоким ещё 1–2 дня после окончания движения;</div>
            <div>• состояние бота (запущен/остановлен, позиция) в балл не входит;</div>
            <div className="pt-1 text-[#6e7681]">
              Это рекомендательная эвристика для сортировки, а не сигнал к входу. Она не влияет на решения ботов.
            </div>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
