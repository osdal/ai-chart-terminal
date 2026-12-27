// Редакция приложения. В публичном репозитории и Free-архиве — "free".
// При сборке PRO-архива этот файл заменяется на pro-версию со встроенным
// публичным Ed25519-ключом сервиса лицензий ai-chart.duckdns.org.
export const APP_EDITION: "free" | "pro" = "free";
export const LICENSE_PUBLIC_KEY_PEM = "";

// Признак владельческого сайта (ai-chart.duckdns.org): только здесь админ
// может вручную переключать Free/PRO на странице /settings. В клиентских
// архивах build_archives.py всегда записывает false — там PRO открывается
// только лицензией/донатом.
export const SITE_ADMIN_MODE = true;
