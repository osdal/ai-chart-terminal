#!/usr/bin/env bash
# ============================================================
#  Trading AI Bot — установщик free-версии
#  «Ручной терминал для фьючерсов Binance с AI-разбором графика»
#  Free: одна активная пара одновременно, только ручные заявки, без авто-трейда.
#  Требования: docker, docker compose v2, python3.
#  Ключи Binance вводятся в дашборде после установки.
# ============================================================

# ---------- 0. Риск-предупреждение и подтверждение ----------
ACCEPT_RISK=0
for arg in "$@"; do
  case "$arg" in
    --accept-risk|--accept-risk=*) ACCEPT_RISK=1 ;;
  esac
done

cat <<'RISK'
╔═════════════════════════════════════════════════════════════════════════════════╗
║  ВАЖНО / РИСК: это не инвестиционная рекомендация.                            ║
║  Фьючерсы с плечом — высокорисковый инструмент; можно потерять весь депозит,  ║
║  прибыль не гарантируется. Используйте только средства, потерю которых        ║
║  можете себе позволить. Авторы не несут ответственности за убытки.            ║
║                                                                               ║
║  Решения и ордера — за вами. Программа только помогает разобрать график       ║
║  (AI-разбор) и исполняет ваши ручные заявки. Автотрейда нет.                ║
╚═════════════════════════════════════════════════════════════════════════════════╝
RISK

if [ "$ACCEPT_RISK" -eq 0 ]; then
  printf '\nПродолжить установку? Введите \033[1myes\033[0m для подтверждения: '
  read -r CONFIRM
  case "$CONFIRM" in
    yes|YES|Yes) ;;
    *) echo "Установка отменена."; exit 1 ;;
  esac
fi

set -euo pipefail

cd "$(dirname "$0")"

# Windows (Git Bash): Python часто называется python, а его вывод содержит \r
PY=""
for c in python3 python; do "$c" -c "" >/dev/null 2>&1 && { PY="$c"; break; }; done
[ -z "$PY" ] || python3() { command "$PY" "$@" | tr -d '\r'; }

die() { printf '\033[31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

echo "=== Trading AI Bot — установка (free) ==="

# ---------- 0. Проверки ----------
command -v docker >/dev/null 2>&1 || die "docker не найден. Установите Docker: https://docs.docker.com/get-docker/"
docker compose version >/dev/null 2>&1 || die "нужен docker compose v2 (плагин compose)."
[ -n "$PY" ] || die "python3 не найден (нужен для настройки конфига и .env.live)."

# ---------- 1. Пары ----------
# Доступны все пары; одновременно в free работает одна (проверяет API).
shopt -s nullglob
CONFIGS=(bot/configs/live/config_*.yaml)
shopt -u nullglob
[ "${#CONFIGS[@]}" -gt 0 ] || die "не найдено ни одного конфига в bot/configs/live/"

# ---------- 2. Ручной режим во всех конфигах ----------
for CONFIG in "${CONFIGS[@]}"; do
python3 - "$CONFIG" <<'PY'
import sys

path = sys.argv[1]
lines = open(path, encoding="utf-8").read().splitlines()

def set_scalar(lines, key, value):
    out = []
    found = False
    for ln in lines:
        if ln.startswith(key + ":"):
            out.append(f"{key}: {value}")
            found = True
        else:
            out.append(ln)
    if not found:
        out.append(f"{key}: {value}")
    return out

def replace_list_with_empty(lines, key, add_if_missing=True):
    out = []
    i = 0
    found = False
    while i < len(lines):
        ln = lines[i]
        if ln.startswith(key + ":"):
            found = True
            out.append(f"{key}: []")
            i += 1
            while i < len(lines) and (lines[i].startswith("- ") or lines[i].strip() == "-"):
                i += 1
            continue
        out.append(ln)
        i += 1
    if not found and add_if_missing:
        out.append(f"{key}: []")
    return out

lines = set_scalar(lines, "auto_mode", "false")
lines = set_scalar(lines, "trade_mode", "manual")
lines = replace_list_with_empty(lines, "enabled_presets", add_if_missing=True)
lines = replace_list_with_empty(lines, "presets", add_if_missing=False)
open(path, "w", encoding="utf-8").write("\n".join(lines) + "\n")
PY
done
echo "Пар доступно: ${#CONFIGS[@]}. Одновременно в free работает только одна."

# ---------- 4. .env.live и ключи ----------
if [ ! -f .env.live ]; then
  cp .env.live.example .env.live
  chmod 600 .env.live 2>/dev/null || true
  echo "Создан .env.live из .env.live.example"
fi

get_env() {
  python3 - "$1" <<'PY'
import sys
key = sys.argv[1]
val = ""
try:
    for ln in open(".env.live", encoding="utf-8"):
        s = ln.rstrip("\r\n")
        if s.startswith(key + "="):
            val = s.split("=", 1)[1]
except FileNotFoundError:
    pass
print(val)
PY
}

set_env() {
  python3 - "$1" "$2" <<'PY'
import sys
key, val = sys.argv[1], sys.argv[2]
lines = open(".env.live", encoding="utf-8").read().splitlines()
out = []
seen = False
for ln in lines:
    if ln.startswith(key + "="):
        out.append(f"{key}={val}")
        seen = True
    else:
        out.append(ln)
if not seen:
    out.append(f"{key}={val}")
open(".env.live", "w", encoding="utf-8").write("\n".join(out) + "\n")
PY
}

is_placeholder() {
  case "${1:-}" in
    ""|YOUR_*|your_*|*_HERE|*PLACEHOLDER*|*placeholder*|*CHANGE_ME*|*change_me*) return 0 ;;
    *) return 1 ;;
  esac
}

# Ключи вводятся позже в дашборде; шаблонные значения очищаем
for name in BINANCE_API_KEY BINANCE_API_SECRET GEMINI_API_KEY; do
  if is_placeholder "$(get_env "$name")"; then set_env "$name" ""; fi
done

# ---------- 5. env-файлы дашборда ----------
[ -f artifacts/dashboard/.env ] || cp artifacts/dashboard/.env.example artifacts/dashboard/.env
[ -f artifacts/dashboard/.env.live ] || cp artifacts/dashboard/.env.live.example artifacts/dashboard/.env.live

# ---------- 6. Данные/логи и глобальный ручной режим ----------
mkdir -p data logs
if [ ! -f data/auto_mode_live.json ]; then
  python3 - <<'PY'
import json, datetime
state = {
    "mode": "manual",
    "schema_version": 2,
    "updated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
}
with open("data/auto_mode_live.json", "w", encoding="utf-8") as f:
    json.dump(state, f, indent=2)
    f.write("\n")
PY
  echo "Глобальный режим: Ручной (manual)"
else
  MODE="$(python3 -c "import json; print(json.load(open('data/auto_mode_live.json', encoding='utf-8')).get('mode', ''))" 2>/dev/null || true)"
  echo "data/auto_mode_live.json уже существует (режим: ${MODE:-неизвестен})"
  if [ "$MODE" != "manual" ]; then
    echo "ВНИМАНИЕ: ручные заявки исполняются только в режиме «Ручной» (manual)."
    echo "Переключите режим в дашборде или удалите data/auto_mode_live.json и перезапустите install.sh."
  fi
fi

# ---------- 7. Запуск ----------
echo "Сборка и запуск стека (docker compose up -d --build api-live dashboard-live)..."
docker compose up -d --build api-live dashboard-live

echo ""
echo "=== Готово ==="
echo "  API:       http://localhost:5101"
echo "  Dashboard: http://localhost:5276"
echo "  Пар:       ${#CONFIGS[@]} (free: одна активная, только ручные заявки, без авто-трейда)"
echo ""
echo "Дальше:"
echo "  0. В дашборде введите ключи Binance (кнопка «Ключи Binance»)."
echo "  1. Открой дашборд: http://localhost:5276"
echo "  2. Убедись, что режим — «Ручной: только разовые ручные входы»."
echo "  3. Нажми Start у нужной пары и затем Arm (разрешить торговлю)."
echo "  4. Создавай ручную заявку в дашборде."
echo ""
echo "Логи:    ./logs/  или  docker compose logs -f api-live"
echo "Остановка: docker compose down"
