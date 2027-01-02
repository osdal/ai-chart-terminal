// Режим торговли дашборда: Live (реальные деньги) или Testnet (виртуальные).
//
// Выбор хранится в cookie `bot_env` (её же читает vite-прокси /api в
// vite.config.ts и направляет запросы в api-live или api-testnet). Поэтому
// переключение в /settings действует на ВЕСЬ дашборд без пересборки образа:
// достаточно выставить cookie и перезагрузить страницу.

export type TradingEnv = "live" | "testnet";

const COOKIE_NAME = "bot_env";
const ONE_YEAR_SEC = 365 * 24 * 60 * 60;

/** Режим по умолчанию для этой сборки дашборда (VITE_THEME из .env.live/.env.testnet). */
export function defaultTradingEnv(): TradingEnv {
  return import.meta.env.VITE_THEME === "testnet" ? "testnet" : "live";
}

/** Текущий выбранный режим из cookie (или режим по умолчанию для сборки). */
export function getTradingEnv(): TradingEnv {
  if (typeof document === "undefined") return defaultTradingEnv();
  const m = /(?:^|;\s*)bot_env=(live|testnet)(?:;|$)/.exec(document.cookie || "");
  return m ? (m[1] as TradingEnv) : defaultTradingEnv();
}

/**
 * Переключить режим. Для режима по умолчанию cookie очищается, чтобы
 * поведение совпадало с исходной сборкой (dashboard-live → live,
 * dashboard-testnet → testnet).
 */
export function setTradingEnv(env: TradingEnv): void {
  if (typeof document === "undefined") return;
  if (env === defaultTradingEnv()) {
    document.cookie = `${COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`;
    return;
  }
  document.cookie = `${COOKIE_NAME}=${env}; path=/; max-age=${ONE_YEAR_SEC}; SameSite=Lax`;
}

/**
 * База для запросов к API конкретного окружения (live/testnet), независимо
 * от выбранного в cookie режима. В обычном режиме (совпадает с VITE_THEME) —
 * /api (проксируется в свой стек), в другом — /api-alt (vite-прокси ведёт
 * его в API другого окружения, см. vite.config.ts).
 */
export function getApiBaseForTradingEnv(env: TradingEnv): string {
  const configured = ((import.meta.env.VITE_API_URL as string | undefined) || "/api").replace(/\/+$/, "");
  if (/^https?:\/\//i.test(configured)) return configured;
  return env === defaultTradingEnv() ? configured : `${configured}-alt`;
}

/**
 * База для запросов к API текущего выбранного режима. В обычном режиме
 * (совпадает с VITE_THEME) — /api (проксируется в свой стек), в переключённом —
 * /api-alt (vite-прокси ведёт его в API другого окружения, см. vite.config.ts).
 */
export function getApiBase(): string {
  return getApiBaseForTradingEnv(getTradingEnv());
}
