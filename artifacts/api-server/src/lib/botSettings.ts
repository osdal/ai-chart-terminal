import fs from "fs";
import path from "path";
import yaml from "js-yaml";
import { BOT_DIR, BOT_CONFIG_DIR, BOT_ENV, PROJECT_ROOT } from "../botPaths";

/**
 * Единые настройки бота для страницы /settings.
 *
 * Пользовательские параметры ботов (размер, SL/TP, лимиты, reverse, комиссии)
 * хранятся в config_<symbol>.yaml и синхронизируются во все 66 пар. Глобальные
 * и runtime-настройки (слоты, дневной лимит, TTL ручных заявок, депозит,
 * reverse-env) хранятся в per-env JSON data/bot_settings_<env>.json и/или в
 * существующих файлах (global_limits_<env>.json, max_chain_legs[_testnet].json).
 *
 * Источник правды для каждой настройки остаётся совместимым с ботами и старым
 * дашбордом: Python-боты читают YAML/global_limits/max_chain_legs, API —
 * runtime JSON с fallback на env/risk_config.yaml.
 */

export type SettingScope = "bot" | "global" | "runtime";
export type SettingKind = "number" | "integer" | "boolean" | "enum";

export interface SettingDef {
  key: string;
  section: "sizing" | "exits" | "risk" | "reverse" | "fees";
  label: string;
  hint?: string;
  kind: SettingKind;
  min?: number;
  max?: number;
  step?: number;
  default: number | boolean | string;
  unit?: string;
  scope: SettingScope;
  restartRequired: boolean;
  options?: string[];
  /** Колонка bots в SQLite, если поле туда синхронизируется. */
  dbColumn?: string;
  /** Переменная окружения, в которую маппится runtime-настройка. */
  envName?: string;
  /** Публичная настройка окна ручной заявки (доступна без входа в /settings). */
  clientVisible?: boolean;
}

export const BOT_SETTING_DEFS: SettingDef[] = [
  // ── Размер позиции и плечо ───────────────────────────────────────────────
  {
    key: "leverage",
    section: "sizing",
    label: "Плечо",
    hint: "Для всех 66 пар. Изменение применяется к ботам после рестарта (Stop → Start).",
    kind: "integer",
    min: 1,
    max: 150,
    step: 1,
    default: 75,
    unit: "x",
    scope: "bot",
    restartRequired: true,
    dbColumn: "leverage",
  },
  {
    key: "position_size_pct",
    section: "sizing",
    label: "Маржа, % свободного депозита",
    hint: "Основной способ сайзинга: margin = availableBalance × pct / 100, позиция = margin × плечо. 0 = выключено.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.01,
    default: 1,
    unit: "%",
    scope: "bot",
    restartRequired: false,
    dbColumn: "position_size_pct",
  },
  {
    key: "position_size_usd",
    section: "sizing",
    label: "Фиксированная маржа",
    hint: "Маржа в USD; позиция = маржа × плечо. 0 = не использовать. Приоритетнее процента свободного депозита.",
    kind: "number",
    min: 0,
    max: 10_000_000,
    step: 0.01,
    default: 0,
    unit: "$",
    scope: "bot",
    restartRequired: false,
    dbColumn: "position_size_usd",
  },
  {
    key: "margin_pct",
    section: "sizing",
    label: "Маржа, % депозита (legacy)",
    hint: "Старый режим: margin = round(balance × pct / 100, 1). 0 = выключено.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.01,
    default: 0,
    unit: "%",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "fixed_notional_usd",
    section: "sizing",
    label: "Фиксированная маржа USD (fixed_notional)",
    hint: "Дополнительный режим сайзинга из Config; 0 = выключено.",
    kind: "number",
    min: 0,
    max: 10_000_000,
    step: 0.01,
    default: 0,
    unit: "$",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "fixed_qty",
    section: "sizing",
    label: "Фиксированное количество (монеты)",
    hint: "0 = выключено.",
    kind: "number",
    min: 0,
    max: 1_000_000_000,
    step: 0.0001,
    default: 0,
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "fixed_risk_usd",
    section: "sizing",
    label: "Фиксированный риск на сделку",
    hint: "Убыток в USD при SL; 0 = не использовать.",
    kind: "number",
    min: 0,
    max: 10_000_000,
    step: 0.01,
    default: 0,
    unit: "$",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "risk_pct",
    section: "sizing",
    label: "Риск на сделку",
    hint: "Процент баланса, которым рискуем при SL. Используется, если не задан фиксированный размер/риск.",
    kind: "number",
    min: 0.01,
    max: 100,
    step: 0.01,
    default: 1,
    unit: "%",
    scope: "bot",
    restartRequired: false,
    dbColumn: "risk_pct",
  },
  {
    key: "live_default_margin_usd",
    section: "sizing",
    label: "Резервная маржа live",
    hint: "LIVE_DEFAULT_MARGIN_USD: маржа в USD, если не заданы position_size_usd/position_size_pct/margin_pct. 0 = выключено. Нужен рестарт ботов.",
    kind: "number",
    min: 0,
    max: 10_000_000,
    step: 0.01,
    default: 0,
    unit: "$",
    scope: "runtime",
    restartRequired: true,
    envName: "LIVE_DEFAULT_MARGIN_USD",
  },
  {
    key: "manual_default_volume_usd",
    section: "sizing",
    label: "Объём ручной заявки по умолчанию",
    hint: "Значение, которое подставляется в окно ручной заявки.",
    kind: "number",
    min: 0.01,
    max: 10_000_000,
    step: 0.01,
    default: 10,
    unit: "$",
    scope: "runtime",
    restartRequired: false,
    clientVisible: true,
  },
  {
    key: "manual_default_sl_pct",
    section: "sizing",
    label: "SL ручной заявки по умолчанию",
    hint: "Подставляется в окно ручной заявки.",
    kind: "number",
    min: 0.01,
    max: 100,
    step: 0.01,
    default: 0.5,
    unit: "%",
    scope: "runtime",
    restartRequired: false,
    clientVisible: true,
  },
  {
    key: "manual_default_tp_pct",
    section: "sizing",
    label: "TP ручной заявки по умолчанию",
    hint: "Подставляется в окно ручной заявки.",
    kind: "number",
    min: 0.01,
    max: 100,
    step: 0.01,
    default: 1,
    unit: "%",
    scope: "runtime",
    restartRequired: false,
    clientVisible: true,
  },

  // ── SL/TP и ведение позиции ───────────────────────────────────────────────
  {
    key: "sl_pct",
    section: "exits",
    label: "SL",
    hint: "Стоп-лосс от цены входа; применяется к новым позициям.",
    kind: "number",
    min: 0.01,
    max: 100,
    step: 0.01,
    default: 0.5,
    unit: "%",
    scope: "bot",
    restartRequired: false,
    dbColumn: "sl_pct",
  },
  {
    key: "tp1_pct",
    section: "exits",
    label: "TP1",
    kind: "number",
    min: 0.01,
    max: 100,
    step: 0.01,
    default: 1,
    unit: "%",
    scope: "bot",
    restartRequired: false,
    dbColumn: "tp1_pct",
  },
  {
    key: "tp2_pct",
    section: "exits",
    label: "TP2",
    kind: "number",
    min: 0.01,
    max: 100,
    step: 0.01,
    default: 1,
    unit: "%",
    scope: "bot",
    restartRequired: false,
    dbColumn: "tp2_pct",
  },
  {
    key: "tp1_close_pct",
    section: "exits",
    label: "Закрытие на TP1",
    hint: "Доля позиции, закрываемая на TP1.",
    kind: "number",
    min: 0.01,
    max: 100,
    step: 0.01,
    default: 100,
    unit: "%",
    scope: "bot",
    restartRequired: false,
    dbColumn: "tp1_close_pct",
  },
  {
    key: "use_fixed_tp_sl",
    section: "exits",
    label: "Фиксированные SL/TP из конфига",
    hint: "true = использовать sl_pct/tp1_pct без ATR-расчёта.",
    kind: "boolean",
    default: false,
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "time_profit_close_hours",
    section: "exits",
    label: "Закрывать прибыльную позицию через",
    hint: "Часы; 0 = выключено.",
    kind: "number",
    min: 0,
    max: 8760,
    step: 0.1,
    default: 0,
    unit: "ч",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "adx_period",
    section: "exits",
    label: "Период ADX",
    hint: "Используется ATR-гейтом reverse x2.",
    kind: "integer",
    min: 1,
    max: 200,
    step: 1,
    default: 14,
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "expired_close_min_profit_usd",
    section: "exits",
    label: "Мин. профит для закрытия протухшей",
    hint: "EXPIRED_CLOSE_MIN_PROFIT_USD: минимальный плюс в USD для закрытия протухшей позиции. Нужен рестарт ботов.",
    kind: "number",
    min: 0,
    max: 100_000,
    step: 0.01,
    default: 0.02,
    unit: "$",
    scope: "runtime",
    restartRequired: true,
    envName: "EXPIRED_CLOSE_MIN_PROFIT_USD",
  },
  {
    key: "expired_hard_close_hours",
    section: "exits",
    label: "Жёсткое закрытие протухшей через",
    hint: "EXPIRED_HARD_CLOSE_HOURS: принудительное закрытие по рынку через N часов. 0 = выключено. Нужен рестарт ботов.",
    kind: "number",
    min: 0,
    max: 8760,
    step: 0.1,
    default: 0,
    unit: "ч",
    scope: "runtime",
    restartRequired: true,
    envName: "EXPIRED_HARD_CLOSE_HOURS",
  },
  {
    key: "expired_after_minutes",
    section: "exits",
    label: "Протухание позиции",
    hint: "Позиция старше N минут перестаёт занимать слот max_positions. 0 = выключено.",
    kind: "integer",
    min: 0,
    max: 10080,
    step: 1,
    default: 120,
    unit: "мин",
    scope: "bot",
    restartRequired: false,
    dbColumn: "expired_after_minutes",
  },
  {
    key: "slot_release_minutes",
    section: "exits",
    label: "Освобождение слота",
    hint: "Через N минут позиция перестаёт занимать слот max_positions, но не закрывается. 0 = никогда.",
    kind: "integer",
    min: 0,
    max: 10080,
    step: 1,
    default: 360,
    unit: "мин",
    scope: "bot",
    restartRequired: false,
    dbColumn: "slot_release_minutes",
  },

  // ── Лимиты и риск ─────────────────────────────────────────────────────────
  {
    key: "max_positions",
    section: "risk",
    label: "Макс. открытых позиций",
    hint: "Глобальный лимит по всем ботам (файл global_limits_<env>.json). 0 = без лимита.",
    kind: "integer",
    min: 0,
    max: 200,
    step: 1,
    default: 3,
    scope: "global",
    restartRequired: false,
  },
  {
    key: "max_positions_with_expired",
    section: "risk",
    label: "Макс. позиций включая протухшие",
    hint: "Жёсткий потолок всех открытых позиций. 0 = без лимита.",
    kind: "integer",
    min: 0,
    max: 200,
    step: 1,
    default: 10,
    scope: "global",
    restartRequired: false,
  },
  {
    key: "max_position_loss_pct",
    section: "risk",
    label: "Макс. убыток одной позиции",
    hint: "Глобальный лимит убытка цикла в % от депозита; бот закрывает цикл при достижении. 0 = выключено.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.1,
    default: 5,
    unit: "%",
    scope: "global",
    restartRequired: false,
  },
  {
    key: "daily_loss_enabled",
    section: "risk",
    label: "Дневной лимит убытка включён",
    hint: "При срабатывании API останавливает ботов и закрывает позиции (live).",
    kind: "boolean",
    default: true,
    scope: "runtime",
    restartRequired: false,
    envName: "DAILY_LOSS_ENABLED",
  },
  {
    key: "daily_loss_mode",
    section: "risk",
    label: "Режим дневного лимита",
    hint: "pct = % от базы на начало дня; usd = фиксированная сумма.",
    kind: "enum",
    options: ["pct", "usd"],
    default: "pct",
    scope: "runtime",
    restartRequired: false,
    envName: "DAILY_LOSS_MODE",
  },
  {
    key: "daily_loss_limit_pct",
    section: "risk",
    label: "Дневной лимит убытка",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.1,
    default: 10,
    unit: "%",
    scope: "runtime",
    restartRequired: false,
    envName: "LIVE_DAILY_LOSS_LIMIT_PCT",
  },
  {
    key: "daily_loss_limit_usd",
    section: "risk",
    label: "Дневной лимит убытка (USD)",
    hint: "Используется при режиме usd.",
    kind: "number",
    min: 0,
    max: 10_000_000,
    step: 0.01,
    default: 8,
    unit: "$",
    scope: "runtime",
    restartRequired: false,
    envName: "DAILY_LOSS_LIMIT_USD",
  },
  {
    key: "daily_loss_auto_restart",
    section: "risk",
    label: "Авто-сброс дневного стопа на смене дня",
    hint: "DAILY_LOSS_AUTO_RESTART: снимать дневной kill-switch при наступлении нового дня.",
    kind: "boolean",
    default: true,
    scope: "runtime",
    restartRequired: false,
    envName: "DAILY_LOSS_AUTO_RESTART",
  },
  {
    key: "auto_restart_bots",
    section: "risk",
    label: "Авто-рестарт упавших ботов",
    hint: "AUTO_RESTART_BOTS: API автоматически поднимает упавших запущенных ботов.",
    kind: "boolean",
    default: true,
    scope: "runtime",
    restartRequired: false,
    envName: "AUTO_RESTART_BOTS",
  },
  {
    key: "loss_streak_trigger",
    section: "risk",
    label: "Серия убытков для паузы",
    hint: "Сколько убыточных сделок подряд включают паузу входов.",
    kind: "integer",
    min: 1,
    max: 100,
    step: 1,
    default: 2,
    scope: "runtime",
    restartRequired: false,
  },
  {
    key: "loss_pause_signals",
    section: "risk",
    label: "Пропустить сигналов на паузе",
    kind: "integer",
    min: 0,
    max: 1000,
    step: 1,
    default: 3,
    scope: "runtime",
    restartRequired: false,
  },
  {
    key: "pause_timeout_minutes",
    section: "risk",
    label: "Автосброс паузы через",
    hint: "0 = не сбрасывать автоматически.",
    kind: "number",
    min: 0,
    max: 10080,
    step: 1,
    default: 120,
    unit: "мин",
    scope: "runtime",
    restartRequired: false,
  },
  {
    key: "max_positions_ignore_after_hours",
    section: "risk",
    label: "Игнорировать старую позицию через",
    hint: "Часы; старая позиция перестаёт занимать слот и может быть закрыта при минимальном плюсе. 0 = выключено.",
    kind: "number",
    min: 0,
    max: 8760,
    step: 0.1,
    default: 2,
    unit: "ч",
    scope: "runtime",
    restartRequired: true,
    envName: "MAX_POSITIONS_IGNORE_AFTER_HOURS",
  },
  {
    key: "manual_order_ttl_sec",
    section: "risk",
    label: "TTL ручной заявки",
    hint: "Автоотмена pending-заявки. 0 = выключено. Для лимитных входов в уже запущенных ботах — после рестарта.",
    kind: "integer",
    min: 0,
    max: 604800,
    step: 1,
    default: 1800,
    unit: "сек",
    scope: "runtime",
    restartRequired: false,
    envName: "MANUAL_ORDER_TTL_SEC",
  },
  {
    key: "manual_limit_ttl_sec",
    section: "risk",
    label: "TTL лимитного входа",
    hint: "Отмена занятого лимитного ордера, если вход не исполнился. 0 = выключено.",
    kind: "integer",
    min: 0,
    max: 604800,
    step: 1,
    default: 1800,
    unit: "сек",
    scope: "runtime",
    restartRequired: true,
    envName: "MANUAL_LIMIT_TTL_SEC",
  },
  {
    key: "max_free_debt_usd",
    section: "risk",
    label: "Лимит свободного долга",
    hint: "Допустимый свободный долг/неиспользованный резерв в USD. 0 = выключено.",
    kind: "number",
    min: 0,
    max: 1_000_000_000,
    step: 0.01,
    default: 0,
    unit: "$",
    scope: "runtime",
    restartRequired: false,
  },
  {
    key: "deposit_usd",
    section: "risk",
    label: "Резервный депозит",
    hint: "Используется в расчётах, если Binance недоступен.",
    kind: "number",
    min: 0.01,
    max: 1_000_000_000,
    step: 0.01,
    default: 10,
    unit: "$",
    scope: "runtime",
    restartRequired: false,
    envName: "DEPOSIT_USD",
  },
  {
    key: "trade_mode",
    section: "risk",
    label: "Режим торговли",
    hint: "manual = только ручные заявки, auto = автостратегия (в free не используется). Требует рестарта бота.",
    kind: "enum",
    options: ["manual", "auto"],
    default: "manual",
    scope: "bot",
    restartRequired: true,
    dbColumn: "trade_mode",
  },

  // ── Reverse-цепочка ──────────────────────────────────────────────────────
  {
    key: "max_chain_legs",
    section: "reverse",
    label: "Максимум ног в reverse-цепочке",
    hint: "Включая исходную: 1 = без реверсов, 0 = без лимита. Глобальный override для всех ботов; применяется на следующем шаге цепочки.",
    kind: "integer",
    min: 0,
    max: 50,
    step: 1,
    default: 1,
    scope: "global",
    restartRequired: false,
    dbColumn: "max_chain_legs",
  },
  {
    key: "reverse_margin_precheck_buffer_pct",
    section: "reverse",
    label: "Буфер маржи reverse precheck",
    hint: "REVERSE_MARGIN_PRECHECK_BUFFER_PCT: запас маржи перед открытием reverse-ноги. Нужен рестарт ботов.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.01,
    default: 3,
    unit: "%",
    scope: "runtime",
    restartRequired: true,
    envName: "REVERSE_MARGIN_PRECHECK_BUFFER_PCT",
  },
  {
    key: "reverse_losscap_enabled",
    section: "reverse",
    label: "Старый reverse loss-cap включён",
    hint: "REVERSE_LOSSCAP_ENABLED: устаревший отдельный лимит убытка reverse. Обычно выключен — основной лимит задаётся выше.",
    kind: "boolean",
    default: false,
    scope: "runtime",
    restartRequired: true,
    envName: "REVERSE_LOSSCAP_ENABLED",
  },
  {
    key: "reverse_losscap_pct",
    section: "reverse",
    label: "Старый reverse loss-cap",
    hint: "REVERSE_LOSSCAP_PCT: процент от референсного депозита. Нужен рестарт ботов.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.1,
    default: 5,
    unit: "%",
    scope: "runtime",
    restartRequired: true,
    envName: "REVERSE_LOSSCAP_PCT",
  },
  {
    key: "reverse_losscap_ref_deposit_usd",
    section: "reverse",
    label: "Референсный депозит reverse loss-cap",
    hint: "REVERSE_LOSSCAP_REF_DEPOSIT_USD: 0 = текущий баланс. Нужен рестарт ботов.",
    kind: "number",
    min: 0,
    max: 1_000_000_000,
    step: 0.01,
    default: 0,
    unit: "$",
    scope: "runtime",
    restartRequired: true,
    envName: "REVERSE_LOSSCAP_REF_DEPOSIT_USD",
  },
  {
    key: "reverse_breakeven_pct",
    section: "reverse",
    label: "Цель reverse-ноги",
    hint: "% от SL, на который ставится TP обратной ноги.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.01,
    default: 0.5,
    unit: "%",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "reverse_sl_pct",
    section: "reverse",
    label: "SL reverse-ноги",
    hint: "Виртуальный SL обратной ноги от её входа.",
    kind: "number",
    min: 0.01,
    max: 100,
    step: 0.01,
    default: 1,
    unit: "%",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "reverse_profit_pct",
    section: "reverse",
    label: "Профит reverse сверх безубытка",
    hint: "0 = ровно безубыток.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.01,
    default: 0.1,
    unit: "%",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "reverse_fee_buffer_pct",
    section: "reverse",
    label: "Доп. буфер комиссий reverse",
    hint: "Дополнительная маржа к окну безубытка сверх явных комиссий.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.01,
    default: 0,
    unit: "%",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "chain_mode",
    section: "reverse",
    label: "Режим цепочки",
    kind: "enum",
    options: ["off", "fee_addon_x2"],
    default: "off",
    scope: "bot",
    restartRequired: false,
    dbColumn: "chain_mode",
  },
  {
    key: "chain_addon_per_10usd",
    section: "reverse",
    label: "Addon цепочки на каждые $10",
    hint: "Для chain_mode=fee_addon_x2: добавка в USD на $10 нотионала позиции.",
    kind: "number",
    min: 0,
    max: 1_000_000,
    step: 0.001,
    default: 0.02,
    unit: "$",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "reverse_step_doubling",
    section: "reverse",
    label: "Удвоение шага reverse",
    hint: "REVERSE_STEP_DOUBLING: цель/шаг reverse растут по шагам. Применяется к новым процессам ботов (нужен рестарт).",
    kind: "boolean",
    default: false,
    scope: "runtime",
    restartRequired: true,
    envName: "REVERSE_STEP_DOUBLING",
  },
  {
    key: "x2_max_atr_mult",
    section: "reverse",
    label: "X2 порог ATR",
    hint: "X2_MAX_ATR_MULT для chain_mode=fee_addon_x2; 0 = гейт выключен. Нужен рестарт ботов.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.1,
    default: 2,
    scope: "runtime",
    restartRequired: true,
    envName: "X2_MAX_ATR_MULT",
  },

  // ── Комиссии и защита на бирже ────────────────────────────────────────────
  {
    key: "taker_fee_pct",
    section: "fees",
    label: "Taker-комиссия",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.001,
    default: 0.05,
    unit: "%",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "maker_fee_pct",
    section: "fees",
    label: "Maker-комиссия",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.001,
    default: 0.02,
    unit: "%",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "commission_pct",
    section: "fees",
    label: "Комиссия для расчёта PnL",
    hint: "Применяется к расчёту PnL; изменение требует рестарта бота.",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.001,
    default: 0.05,
    unit: "%",
    scope: "bot",
    restartRequired: true,
  },
  {
    key: "exchange_sl_backstop_enabled",
    section: "fees",
    label: "Биржевой SL-backstop",
    hint: "Широкий STOP_MARKET на бирже на случай офлайна/бана.",
    kind: "boolean",
    default: true,
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "exchange_sl_backstop_pct",
    section: "fees",
    label: "Backstop шире SL на",
    kind: "number",
    min: 0,
    max: 100,
    step: 0.01,
    default: 2,
    unit: "%",
    scope: "bot",
    restartRequired: false,
  },
  {
    key: "exchange_sl_backstop_working_type",
    section: "fees",
    label: "Тип цены backstop",
    kind: "enum",
    options: ["CONTRACT_PRICE", "MARK_PRICE"],
    default: "CONTRACT_PRICE",
    scope: "bot",
    restartRequired: false,
  },
];

export const SETTING_BY_KEY: Record<string, SettingDef> = Object.fromEntries(
  BOT_SETTING_DEFS.map((d) => [d.key, d]),
);

const GLOBAL_LIMIT_KEYS = new Set([
  "max_positions",
  "max_positions_with_expired",
  "max_position_loss_pct",
]);

const SECRET_LIKE = /password|secret|token|key/i;

function normalizeEnv(env?: string): string {
  return String(env || BOT_ENV || "live").trim().toLowerCase() || BOT_ENV;
}

export function botSettingsDataDir(): string {
  return (
    process.env.BOT_SETTINGS_DIR ||
    path.join(PROJECT_ROOT, "data")
  );
}

export function botSettingsFilePath(env: string = BOT_ENV): string {
  const name = normalizeEnv(env);
  if (name === BOT_ENV && process.env.BOT_SETTINGS_FILE) {
    return process.env.BOT_SETTINGS_FILE;
  }
  return path.join(botSettingsDataDir(), `bot_settings_${name}.json`);
}

export function globalLimitsFilePath(env: string = BOT_ENV): string {
  const name = normalizeEnv(env);
  if (name === BOT_ENV && process.env.GLOBAL_LIMITS_FILE_PATH) {
    return process.env.GLOBAL_LIMITS_FILE_PATH;
  }
  if (name === BOT_ENV && process.env.GLOBAL_LIMITS_FILE) {
    return process.env.GLOBAL_LIMITS_FILE;
  }
  return path.join(botSettingsDataDir(), `global_limits_${name}.json`);
}

export function maxChainLegsFilePath(env: string = BOT_ENV): string {
  const name = normalizeEnv(env);
  if (name === BOT_ENV && process.env.MAX_CHAIN_LEGS_FILE) {
    return process.env.MAX_CHAIN_LEGS_FILE;
  }
  return path.join(botSettingsDataDir(), `max_chain_legs${name === "testnet" ? "_testnet" : ""}.json`);
}

export function riskConfigPath(): string {
  return process.env.RISK_CONFIG_PATH || path.join(PROJECT_ROOT, "bot", "risk_config.yaml");
}

export function botConfigDirForEnv(env: string = BOT_ENV): string {
  const name = normalizeEnv(env);
  if (name === BOT_ENV) return BOT_CONFIG_DIR;
  return path.join(BOT_DIR, "configs", name);
}

interface StoredSettings {
  version: number;
  updated_at?: string;
  values: Record<string, unknown>;
}

const cache = new Map<string, { mtimeMs: number; size: number; data: StoredSettings }>();

function emptyStored(): StoredSettings {
  return { version: 1, values: {} };
}

function readStored(env: string = BOT_ENV): StoredSettings {
  const file = botSettingsFilePath(env);
  try {
    const st = fs.statSync(file);
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.data;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<StoredSettings>;
    const data: StoredSettings = {
      version: 1,
      updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : undefined,
      values: parsed.values && typeof parsed.values === "object" ? { ...parsed.values } : {},
    };
    cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
  } catch {
    return emptyStored();
  }
}

function writeStored(env: string, data: StoredSettings): void {
  const file = botSettingsFilePath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
  cache.delete(file);
}

export function storedBotSetting(env: string, key: string): unknown {
  return readStored(env).values[key];
}

export function storedBotSettingNumber(
  key: string,
  env: string = BOT_ENV,
  fallback = 0,
): number {
  const raw = storedBotSetting(env, key);
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function storedBotSettingBool(
  key: string,
  env: string = BOT_ENV,
  fallback = false,
): boolean {
  const raw = storedBotSetting(env, key);
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw === "boolean") return raw;
  return !["0", "false", "no", "off"].includes(String(raw).trim().toLowerCase());
}

/** Значение runtime-настройки из /settings, иначе переданный env-fallback. */
export function runtimeSettingNumber(
  key: string,
  fallback: number,
  env: string = BOT_ENV,
): number {
  const raw = storedBotSetting(env, key);
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function runtimeSettingBool(
  key: string,
  fallback: boolean,
  env: string = BOT_ENV,
): boolean {
  return storedBotSettingBool(key, env, fallback);
}

function parseBoolEnv(raw: unknown, fallback: boolean): boolean {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw === "boolean") return raw;
  return !["0", "false", "no", "off"].includes(String(raw).trim().toLowerCase());
}

function modeOf<T>(values: T[]): T | undefined {
  if (!values.length) return undefined;
  const counts = new Map<string, { value: T; count: number }>();
  for (const value of values) {
    const k = JSON.stringify(value);
    const hit = counts.get(k);
    if (hit) hit.count += 1;
    else counts.set(k, { value, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)[0]?.value;
}

interface BotConfigFile {
  file: string;
  symbol: string;
  data: Record<string, unknown>;
}

function readBotConfigFiles(env: string): BotConfigFile[] {
  const dir = botConfigDirForEnv(env);
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((f) => /^config_\w+\.yaml$/.test(f) && f !== "config.yaml");
  } catch {
    return [];
  }
  const out: BotConfigFile[] = [];
  for (const f of names.sort()) {
    try {
      const data = yaml.load(fs.readFileSync(path.join(dir, f), "utf8")) as Record<string, unknown>;
      if (!data || typeof data !== "object") continue;
      out.push({
        file: path.join(dir, f),
        symbol: String(data.symbol || f.replace(/^config_/, "").replace(/\.yaml$/, "").toUpperCase()),
        data,
      });
    } catch {
      /* битый YAML пропускаем */
    }
  }
  return out;
}

interface GlobalLimitsFile {
  max_positions?: number;
  max_positions_with_expired?: number;
  max_position_loss_pct?: number;
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

function readRiskYaml(): Record<string, unknown> {
  try {
    const raw = yaml.load(fs.readFileSync(riskConfigPath(), "utf8")) as Record<string, unknown>;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function envDefaultValue(def: SettingDef, env: string): number | boolean | string {
  const name = normalizeEnv(env);
  if (def.key === "daily_loss_mode") return name === "live" ? "pct" : "usd";
  return def.default;
}

function deriveBotCommon(env: string, key: string, def: SettingDef): number | boolean | string {
  const configs = readBotConfigFiles(env);
  const values = configs
    .map((c) => c.data[key])
    .filter((v) => v !== undefined && v !== null)
    .map((v) => coerceValue(def, v))
    .filter((v): v is number | boolean | string => v !== null);
  if (values.length) {
    const common = modeOf(values);
    if (common !== undefined) return common;
  }
  return envDefaultValue(def, env);
}

function deriveRuntimeEffective(env: string, def: SettingDef): number | boolean | string {
  const stored = readStored(env).values[def.key];
  if (stored !== undefined && stored !== null) {
    const coerced = coerceValue(def, stored);
    if (coerced !== null) return coerced;
  }
  const risk = readRiskYaml();
  if (["loss_streak_trigger", "loss_pause_signals", "pause_timeout_minutes", "max_positions_ignore_after_hours"].includes(def.key)) {
    const fromYaml = coerceValue(def, risk[def.key]);
    if (fromYaml !== null) return fromYaml;
  }
  if (def.key === "daily_loss_limit_usd") {
    const raw = risk.daily_loss_limit_usd;
    const fromYaml = coerceValue(def, raw);
    if (fromYaml !== null) return fromYaml;
  }
  if (def.key === "daily_loss_enabled") {
    const raw = normalizeEnv(env) === BOT_ENV ? process.env.DAILY_LOSS_ENABLED : undefined;
    if (raw === undefined || raw === "") return true;
    return parseBoolEnv(raw, true);
  }
  if (def.key === "daily_loss_mode") {
    const raw = normalizeEnv(env) === BOT_ENV ? process.env.DAILY_LOSS_MODE : undefined;
    return String(raw || "").trim().toLowerCase() === "usd" ? "usd"
      : String(raw || "").trim().toLowerCase() === "pct" ? "pct"
      : (normalizeEnv(env) === "live" ? "pct" : "usd");
  }
  if (def.envName) {
    const raw = normalizeEnv(env) === BOT_ENV ? process.env[def.envName] : undefined;
    if (raw !== undefined && raw !== "") {
      const coerced = coerceValue(def, raw);
      if (coerced !== null) return coerced;
    }
    if (def.key === "daily_loss_limit_usd" && normalizeEnv(env) === BOT_ENV) {
      const liveRaw = process.env.LIVE_DAILY_LOSS_LIMIT_USD;
      const liveCoerced = coerceValue(def, liveRaw);
      if (liveCoerced !== null) return liveCoerced;
    }
    if (def.key === "daily_loss_limit_pct" && normalizeEnv(env) === BOT_ENV) {
      const fromBot = coerceValue(def, process.env.LIVE_DAILY_LOSS_LIMIT_PCT);
      if (fromBot !== null) return fromBot;
    }
  }
  return envDefaultValue(def, env);
}

function deriveGlobalEffective(env: string, def: SettingDef): number | boolean | string {
  const stored = readStored(env).values[def.key];
  if (stored !== undefined && stored !== null) {
    const coerced = coerceValue(def, stored);
    if (coerced !== null) return coerced;
  }
  if (def.key === "max_chain_legs") {
    const fileData = readJsonFile<{ max_chain_legs?: number }>(maxChainLegsFilePath(env));
    const fileVal = coerceValue(def, fileData?.max_chain_legs);
    if (fileVal !== null) return fileVal;
    return deriveBotCommon(env, def.key, def);
  }
  if (GLOBAL_LIMIT_KEYS.has(def.key)) {
    const fileData = readJsonFile<GlobalLimitsFile>(globalLimitsFilePath(env));
    if (fileData && (fileData as Record<string, unknown>)[def.key] !== undefined) {
      const coerced = coerceValue(def, (fileData as Record<string, unknown>)[def.key]);
      if (coerced !== null) return coerced;
    }
    if (normalizeEnv(env) === BOT_ENV) {
      if (def.key === "max_positions") {
        const fromEnv = coerceValue(def, process.env.MAX_POSITIONS);
        if (fromEnv !== null) return fromEnv;
      }
      if (def.key === "max_positions_with_expired") {
        const fromEnv = coerceValue(def, process.env.MAX_POSITIONS_WITH_EXPIRED);
        if (fromEnv !== null) return fromEnv;
      }
      if (def.key === "max_position_loss_pct") {
        const fromEnv = coerceValue(def, process.env.MAX_POSITION_LOSS_PCT ?? process.env.REVERSE_CUM_LOSS_PCT);
        if (fromEnv !== null) return fromEnv;
      }
    }
    return envDefaultValue(def, env);
  }
  return envDefaultValue(def, env);
}

export function effectiveBotSetting(env: string, def: SettingDef): number | boolean | string {
  if (def.scope === "bot") {
    // Фактические значения живут в config_*.yaml: если дашборд поменял
    // отдельные пары, /settings должен видеть большинство и расхождения,
    // а не устаревшую копию в JSON.
    const configs = readBotConfigFiles(env);
    const values = configs
      .map((c) => c.data[def.key])
      .filter((v) => v !== undefined && v !== null)
      .map((v) => coerceValue(def, v))
      .filter((v): v is number | boolean | string => v !== null);
    if (values.length) {
      const common = modeOf(values);
      if (common !== undefined) return common;
    }
    const stored = readStored(env).values[def.key];
    if (stored !== undefined && stored !== null) {
      const coerced = coerceValue(def, stored);
      if (coerced !== null) return coerced;
    }
    return envDefaultValue(def, env);
  }
  if (def.scope === "global") {
    if (def.key === "max_chain_legs") {
      const fileData = readJsonFile<{ max_chain_legs?: number }>(maxChainLegsFilePath(env));
      const fileVal = coerceValue(def, fileData?.max_chain_legs);
      if (fileVal !== null) return fileVal;
      const stored = readStored(env).values[def.key];
      if (stored !== undefined && stored !== null) {
        const coerced = coerceValue(def, stored);
        if (coerced !== null) return coerced;
      }
      return deriveBotCommon(env, def.key, def);
    }
    if (GLOBAL_LIMIT_KEYS.has(def.key)) {
      const fileData = readJsonFile<GlobalLimitsFile>(globalLimitsFilePath(env));
      if (fileData && (fileData as Record<string, unknown>)[def.key] !== undefined) {
        const coerced = coerceValue(def, (fileData as Record<string, unknown>)[def.key]);
        if (coerced !== null) return coerced;
      }
      const stored = readStored(env).values[def.key];
      if (stored !== undefined && stored !== null) {
        const coerced = coerceValue(def, stored);
        if (coerced !== null) return coerced;
      }
    }
    return deriveGlobalEffective(env, def);
  }
  return deriveRuntimeEffective(env, def);
}

function coerceValue(def: SettingDef, raw: unknown): number | boolean | string | null {
  if (raw === undefined || raw === null) return null;
  if (def.kind === "boolean") {
    if (typeof raw === "boolean") return raw;
    const s = String(raw).trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(s)) return true;
    if (["0", "false", "no", "off"].includes(s)) return false;
    return null;
  }
  if (def.kind === "number" || def.kind === "integer") {
    if (typeof raw === "string" && raw.trim() === "") return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    if (def.kind === "integer" && !Number.isInteger(n)) return null;
    const v = n;
    if (def.min !== undefined && v < def.min) return null;
    if (def.max !== undefined && v > def.max) return null;
    return v;
  }
  if (def.kind === "enum") {
    const s = String(raw).trim();
    return def.options?.includes(s) ? s : null;
  }
  return String(raw);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (typeof a === "number" || typeof b === "number") {
    const na = Number(a);
    const nb = Number(b);
    return Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) < 1e-9;
  }
  if (typeof a === "boolean" || typeof b === "boolean") {
    return parseBoolEnv(a, false) === parseBoolEnv(b, false);
  }
  return String(a ?? "") === String(b ?? "");
}

export interface SettingView {
  key: string;
  section: SettingDef["section"];
  label: string;
  hint?: string;
  kind: SettingKind;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: string[];
  value: number | boolean | string;
  default: number | boolean | string;
  scope: SettingScope;
  restartRequired: boolean;
  unitLabel?: string;
  differentPairs: number;
  totalPairs: number;
}

export interface BotSettingsView {
  env: string;
  totalPairs: number;
  updatedAt: string | null;
  settings: SettingView[];
}

export function botSettingsView(env: string = BOT_ENV): BotSettingsView {
  const name = normalizeEnv(env);
  const configs = readBotConfigFiles(name);
  const stored = readStored(name);
  const settings: SettingView[] = BOT_SETTING_DEFS.map((def) => {
    const value = effectiveBotSetting(name, def);
    let differentPairs = 0;
    if (def.scope === "bot") {
      for (const c of configs) {
        const raw = c.data[def.key];
        const v = coerceValue(def, raw);
        if (raw === undefined || v === null || !valuesEqual(v, value)) differentPairs += 1;
      }
    } else if (def.key === "max_chain_legs") {
      // Для глобального override сравниваем с per-bot YAML: если файл уже
      // задан, пары могут отличаться, но фактически действует глобальное.
      const fileData = readJsonFile<{ max_chain_legs?: number }>(maxChainLegsFilePath(name));
      if (!fileData || fileData.max_chain_legs === undefined) {
        for (const c of configs) {
          const raw = c.data[def.key];
          if (raw === undefined) continue;
          const v = coerceValue(def, raw);
          if (v === null || !valuesEqual(v, value)) differentPairs += 1;
        }
      }
    }
    return {
      key: def.key,
      section: def.section,
      label: def.label,
      hint: def.hint,
      kind: def.kind,
      min: def.min,
      max: def.max,
      step: def.step,
      unit: def.unit,
      options: def.options,
      value,
      default: envDefaultValue(def, name),
      scope: def.scope,
      restartRequired: def.restartRequired,
      differentPairs,
      totalPairs: configs.length,
    };
  });
  return {
    env: name,
    totalPairs: configs.length,
    updatedAt: stored.updated_at ?? null,
    settings,
  };
}

export interface ValidatedUpdate {
  def: SettingDef;
  value: number | boolean | string;
}

export function validateSettingUpdates(
  raw: Record<string, unknown>,
  env: string = BOT_ENV,
): { ok: true; updates: ValidatedUpdate[] } | { ok: false; error: string } {
  const updates: ValidatedUpdate[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Ожидается объект с настройками." };
  }
  for (const [key, rawValue] of Object.entries(raw)) {
    const def = SETTING_BY_KEY[key];
    if (!def) return { ok: false, error: `Неизвестная настройка: ${key}.` };
    const value = coerceValue(def, rawValue);
    if (value === null) {
      const range = def.min !== undefined || def.max !== undefined
        ? ` (${def.min ?? "…"}–${def.max ?? "…"})`
        : "";
      const opts = def.options ? `: ${def.options.join(", ")}` : "";
      const type = def.kind === "boolean" ? "true/false" : def.kind;
      return { ok: false, error: `Некорректное значение ${key}: ожидается ${type}${range}${opts}.` };
    }
    updates.push({ def, value });
  }
  if (!updates.length) return { ok: false, error: "Нет настроек для сохранения." };
  // Совместимость с Config.__post_init__: tp1 <= tp2. При частичном
  // обновлении сверяем с текущим эффективным значением второй границы.
  const byKey = Object.fromEntries(updates.map((u) => [u.def.key, u.value]));
  const tp1 = byKey.tp1_pct !== undefined
    ? Number(byKey.tp1_pct)
    : Number(effectiveBotSetting(env, SETTING_BY_KEY.tp1_pct));
  const tp2 = byKey.tp2_pct !== undefined
    ? Number(byKey.tp2_pct)
    : Number(effectiveBotSetting(env, SETTING_BY_KEY.tp2_pct));
  if (byKey.tp1_pct !== undefined || byKey.tp2_pct !== undefined) {
    if (tp1 > tp2) {
      return { ok: false, error: "TP1 не может быть больше TP2." };
    }
  }
  return { ok: true, updates };
}

export interface SaveSettingsOptions {
  applyToAll?: boolean;
  env?: string;
}

export interface SaveSettingsResult {
  appliedPairs: number;
  appliedFields: string[];
  changedKeys: string[];
}

/**
 * Сохраняет настройки и синхронизирует их.
 *  - bot-поля пишутся во все config_*.yaml и (если есть) колонки bots;
 *  - global_limits / max_chain_legs пишутся в соответствующие JSON-файлы;
 *  - runtime-поля остаются в data/bot_settings_<env>.json и читаются API/при
 *    спавне ботов (env-only значения пробрасываются в дочерний process.env).
 */
export async function saveBotSettings(
  raw: Record<string, unknown>,
  opts: SaveSettingsOptions = {},
): Promise<SaveSettingsResult> {
  const env = normalizeEnv(opts.env);
  const applyToAll = opts.applyToAll !== false;
  const validated = validateSettingUpdates(raw, env);
  if (!validated.ok) throw new Error(validated.error);
  const updates = validated.updates;

  // Сохраняем в per-env JSON (для истории/эффективных значений и runtime).
  const stored = readStored(env);
  const nextValues: Record<string, unknown> = { ...stored.values };
  for (const u of updates) nextValues[u.def.key] = u.value;
  writeStored(env, {
    version: 1,
    updated_at: new Date().toISOString(),
    values: nextValues,
  });

  const appliedFields: string[] = [];
  const changedKeys = updates.map((u) => u.def.key);
  let appliedPairs = 0;

  // 1) Глобальные файлы.
  const globalUpdates = updates.filter((u) => u.def.scope === "global");
  if (globalUpdates.length) {
    const limitsUpdates = globalUpdates.filter((u) => GLOBAL_LIMIT_KEYS.has(u.def.key));
    if (limitsUpdates.length) {
      const file = globalLimitsFilePath(env);
      const current = readJsonFile<GlobalLimitsFile>(file) || {};
      const next: Record<string, unknown> = { ...current };
      for (const u of limitsUpdates) next[u.def.key] = u.value;
      writeJsonAtomic(file, next);
      appliedFields.push(...limitsUpdates.map((u) => u.def.key));
    }
    const chain = globalUpdates.find((u) => u.def.key === "max_chain_legs");
    if (chain) {
      writeJsonAtomic(maxChainLegsFilePath(env), { max_chain_legs: Number(chain.value) });
      appliedFields.push("max_chain_legs");
    }
  }

  // 2) YAML всех пар.
  const botUpdates = updates.filter(
    (u) =>
      u.def.scope === "bot" ||
      u.def.key === "max_chain_legs" ||
      u.def.key === "max_positions" ||
      u.def.key === "max_positions_with_expired",
  );
  if (applyToAll && botUpdates.length) {
    const dir = botConfigDirForEnv(env);
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((f) => /^config_\w+\.yaml$/.test(f) && f !== "config.yaml");
    } catch {
      names = [];
    }
    for (const name of names.sort()) {
      const file = path.join(dir, name);
      let data: Record<string, unknown>;
      try {
        data = (yaml.load(fs.readFileSync(file, "utf8")) as Record<string, unknown>) || {};
      } catch {
        continue;
      }
      let changed = false;
      for (const u of botUpdates) {
        if (!valuesEqual(data[u.def.key], u.value)) {
          data[u.def.key] = u.value;
          changed = true;
        }
      }
      if (changed) {
        const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmp, yaml.dump(data, { noRefs: true, lineWidth: 1000, sortKeys: false }), "utf8");
        fs.renameSync(tmp, file);
      }
    }
    appliedPairs = names.length;
    appliedFields.push(...botUpdates.map((u) => u.def.key));
  }

  // 3) Колонки БД (для per-pair отображения в дашборде и total_loss_pct).
  if (process.env.BOT_SETTINGS_SKIP_DB !== "1") {
    try {
      const dbUpdates: Record<string, unknown> = {};
      for (const u of updates) {
        if (u.def.dbColumn) dbUpdates[u.def.dbColumn] = u.value;
      }
      if (updates.some((u) => u.def.key === "daily_loss_limit_pct")) {
        dbUpdates.total_loss_pct = Number(updates.find((u) => u.def.key === "daily_loss_limit_pct")!.value);
      }
      if (Object.keys(dbUpdates).length) {
        const { db, botsTable } = await import("@workspace/db");
        const { ne } = await import("drizzle-orm");
        const setObj = { ...dbUpdates };
        if (applyToAll) {
          await db.update(botsTable).set(setObj).where(ne(botsTable.id, -1));
        }
      }
    } catch (e) {
      // Не роняем сохранение YAML/JSON из-за временной проблемы БД — данные
      // ботов уже записаны; предупреждаем в лог.
      console.warn("[botSettings] DB sync skipped:", String(e));
    }
  }

  return {
    appliedPairs,
    appliedFields: Array.from(new Set(appliedFields)),
    changedKeys,
  };
}

export function publicManualOrderDefaults(env: string = BOT_ENV): {
  volumeUsd: number;
  slPct: number;
  tpPct: number;
} {
  return {
    volumeUsd: storedBotSettingNumber("manual_default_volume_usd", env, 10),
    slPct: storedBotSettingNumber("manual_default_sl_pct", env, 0.5),
    tpPct: storedBotSettingNumber("manual_default_tp_pct", env, 1),
  };
}

/** Env-переменные для дочернего процесса бота из runtime-настроек. */
export function runtimeEnvOverrides(env: string = BOT_ENV): Record<string, string> {
  const out: Record<string, string> = {};
  const stored = readStored(env).values;
  for (const def of BOT_SETTING_DEFS) {
    if (def.scope !== "runtime" || !def.envName) continue;
    if (stored[def.key] === undefined) continue;
    const v = coerceValue(def, stored[def.key]);
    if (v === null) continue;
    if (def.kind === "boolean") out[def.envName] = v ? "true" : "false";
    else out[def.envName] = String(v);
  }
  // Служебные runtime-переключатели вне BOT_SETTING_DEFS.
  const autoRestart = stored.auto_restart_bots;
  if (autoRestart !== undefined) {
    out.AUTO_RESTART_BOTS = parseBoolEnv(autoRestart, true) ? "true" : "false";
  }
  const dailyAuto = stored.daily_loss_auto_restart;
  if (dailyAuto !== undefined) {
    out.DAILY_LOSS_AUTO_RESTART = parseBoolEnv(dailyAuto, true) ? "true" : "false";
  }
  return out;
}

/** Человекочитаемые значения для env-файла при сохранении (не секреты). */
export function settingEnvName(key: string): string | undefined {
  const def = SETTING_BY_KEY[key];
  return def?.scope === "runtime" ? def.envName : undefined;
}

export function assertNoSecretsInSettings(raw: Record<string, unknown>): void {
  for (const key of Object.keys(raw)) {
    if (SECRET_LIKE.test(key)) {
      throw new Error("Ключи и секреты задаются в отдельном разделе настроек.");
    }
  }
}
