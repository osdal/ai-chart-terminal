#!/usr/bin/env bash
# ============================================================
#  Trading AI Bot — установщик локальной версии (Free / PRO)
#  «Ручной терминал для фьючерсов Binance с AI-разбором графика»
#  Free: одна активная пара одновременно, только ручные заявки, без авто-трейда.
#  PRO:  все 66 пар одновременно после активации лицензии в дашборде.
#  Требования: docker, docker compose v2, python3.
#  Ключи Binance и (в PRO) ключи AI вводятся на странице /settings после регистрации через Telegram.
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
APP_DIR="$(pwd -P)"

# Ярлык на рабочем столе создаётся/обновляется при каждой установке, чтобы
# после переустановки в другую папку он указывал на актуальный start.bat/start.sh.
# Запуск хост-агента обновлений. В Git Bash на Windows nohup-процесс
# завершается вместе с консолью установщика, поэтому на Windows агент
# запускается отдельным скрытым процессом через PowerShell.
start_update_agent() {
  [ -f update_agent.py ] || return 0
  local py_cmd="${PY:-python3}" py_win="" app_win=""
  case "$(uname -s 2>/dev/null || true)" in
    MINGW*|MSYS*|CYGWIN*)
      py_win="$(command "$py_cmd" -c "import sys; print(sys.executable)" 2>/dev/null | tr -d '\r')" || true
      if command -v cygpath >/dev/null 2>&1; then
        app_win="$(cygpath -w "$APP_DIR")"
      fi
      [ -n "$app_win" ] || app_win="$APP_DIR"
      if [ -n "$py_win" ] && command -v powershell.exe >/dev/null 2>&1; then
        if UPDATE_AGENT_PY="$py_win" UPDATE_AGENT_DIR="$app_win" powershell.exe -NoProfile -ExecutionPolicy Bypass -Command '
$ErrorActionPreference = "Stop"
Start-Process -FilePath $env:UPDATE_AGENT_PY -ArgumentList "update_agent.py" -WorkingDirectory $env:UPDATE_AGENT_DIR -WindowStyle Hidden
' >/dev/null 2>&1; then
          return 0
        fi
      fi
      ;;
  esac
  nohup "$py_cmd" update_agent.py >/dev/null 2>&1 &
  return 0
}

update_desktop_shortcut() {
  case "$(uname -s 2>/dev/null || true)" in
    MINGW*|MSYS*|CYGWIN*)
      command -v powershell.exe >/dev/null 2>&1 || return 0
      local app_win="$APP_DIR"
      if command -v cygpath >/dev/null 2>&1; then
        app_win="$(cygpath -w "$APP_DIR")"
      fi
      AI_CHART_APP_DIR="$app_win" powershell.exe -NoProfile -ExecutionPolicy Bypass -Command '
$ErrorActionPreference = "Stop"
$app = $env:AI_CHART_APP_DIR
$target = Join-Path $app "start.bat"
if (-not (Test-Path -LiteralPath $target)) { throw "start.bat not found: $target" }
$desktop = [Environment]::GetFolderPath("Desktop")
if ([string]::IsNullOrWhiteSpace($desktop)) { $desktop = Join-Path $env:USERPROFILE "Desktop" }
if (-not (Test-Path -LiteralPath $desktop)) { New-Item -ItemType Directory -Force -Path $desktop | Out-Null }
$lnk = Join-Path $desktop "AI Chart Terminal.lnk"
if (Test-Path -LiteralPath $lnk) { Remove-Item -Force -LiteralPath $lnk -ErrorAction SilentlyContinue }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $target
$s.WorkingDirectory = $app
$s.Description = "AI Chart Terminal"
$s.Save()
# Автозапуск агента обновлений при входе в Windows (скрытый процесс pythonw),
# чтобы кнопка «Обновить» в /settings работала и без запуска ярлыка.
try {
  $startup = [Environment]::GetFolderPath("Startup")
  if ([string]::IsNullOrWhiteSpace($startup)) { $startup = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup" }
  if ((Test-Path -LiteralPath $startup) -and (Test-Path -LiteralPath (Join-Path $app "update_agent.py"))) {
    $python = $null
    foreach ($c in @("python", "python3")) {
      $cmd = Get-Command $c -ErrorAction SilentlyContinue
      if ($cmd -and $cmd.Source) { $python = $cmd.Source; break }
    }
    if ($python) {
      $pythonw = Join-Path (Split-Path $python -Parent) "pythonw.exe"
      $al = Join-Path $startup "AI Chart Terminal Updater.lnk"
      if (Test-Path -LiteralPath $al) { Remove-Item -Force -LiteralPath $al -ErrorAction SilentlyContinue }
      $a = (New-Object -ComObject WScript.Shell).CreateShortcut($al)
      if (Test-Path -LiteralPath $pythonw) {
        $a.TargetPath = $pythonw
      } else {
        $a.TargetPath = $python
        $a.WindowStyle = 7
      }
      $q = [char]34
      $a.Arguments = $q + (Join-Path $app "update_agent.py") + $q
      $a.WorkingDirectory = $app
      $a.Description = "AI Chart Terminal update agent"
      $a.Save()
    }
  }
} catch { }
' >/dev/null 2>&1 || { echo "ВНИМАНИЕ: не удалось обновить ярлык на рабочем столе."; return 0; }
      echo "Ярлык на рабочем столе обновлён: $APP_DIR\\start.bat"
      return 0
      ;;
    Linux*)
      local desktop=""
      if command -v xdg-user-dir >/dev/null 2>&1; then
        desktop="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
      fi
      if [ -z "$desktop" ] || [ ! -d "$desktop" ]; then
        for d in "$HOME/Desktop" "$HOME/Рабочий стол"; do
          if [ -d "$d" ]; then desktop="$d"; break; fi
        done
      fi
      [ -n "$desktop" ] && [ -d "$desktop" ] || return 0
      python3 - "$desktop" "$APP_DIR" <<'PY' || { echo "ВНИМАНИЕ: не удалось обновить ярлык на рабочем столе."; return 0; }
import os, sys
desktop, app_dir = sys.argv[1], sys.argv[2]
path = os.path.join(desktop, "AI Chart Terminal.desktop")
exec_dir = app_dir.replace("%", "%%").replace('"', '\\"')
content = (
    "[Desktop Entry]\n"
    "Type=Application\n"
    "Version=1.0\n"
    "Name=AI Chart Terminal\n"
    "Comment=Trading AI Bot — локальный терминал\n"
    f'Exec=bash "{exec_dir}/start.sh"\n'
    f"Path={app_dir}\n"
    "Terminal=true\n"
    "Icon=utilities-terminal\n"
    "Categories=Finance;\n"
)
with open(path, "w", encoding="utf-8") as f:
    f.write(content)
os.chmod(path, 0o755)
PY
      if command -v gio >/dev/null 2>&1; then
        gio set "$desktop/AI Chart Terminal.desktop" metadata::trusted true >/dev/null 2>&1 || true
      fi
      echo "Ярлык на рабочем столе обновлён: $desktop/AI Chart Terminal.desktop -> $APP_DIR/start.sh"
      return 0
      ;;
  esac
}

EDITION="free"
if grep -qE 'APP_EDITION.*"pro"' artifacts/api-server/src/edition.ts 2>/dev/null; then
  EDITION="pro"
fi

# Windows (Git Bash): Python часто называется python, а его вывод содержит \r
PY=""
for c in python3 python; do "$c" -c "" >/dev/null 2>&1 && { PY="$c"; break; }; done
[ -z "$PY" ] || python3() { command "$PY" "$@" | tr -d '\r'; }

die() { printf '\033[31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

# Docker Desktop при bind-mount отсутствующего файла .env* создаёт на его месте
# каталог. Тогда cp кладёт шаблон внутрь каталога, а Python не может открыть
# .env.live как файл (PermissionError/IsADirectoryError). Убираем такой каталог
# в резервную копию, чтобы установщик создал нормальный файл.
backup_env_dir() {
  local path="$1"
  if [ -d "$path" ]; then
    local backup="${path}.dir-backup"
    rm -rf "$backup"
    if ! mv "$path" "$backup" 2>/dev/null; then
      rm -rf "$path"
    fi
    echo "ВНИМАНИЕ: $path был каталогом (создан Docker при отсутствии файла), перенесён в $backup"
  fi
}

echo "=== Trading AI Bot — установка (${EDITION}) ==="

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

# ---------- 1b. Тестnet-конфигы (копия live, те же правки) ----------
mkdir -p bot/configs/testnet
cp -f bot/configs/live/config_*.yaml bot/configs/testnet/ 2>/dev/null || true

# ---------- 2. Ручной режим во всех конфигах ----------
shopt -s nullglob
ALL_CONFIGS=("${CONFIGS[@]}" bot/configs/testnet/config_*.yaml)
shopt -u nullglob
for CONFIG in "${ALL_CONFIGS[@]}"; do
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
if [ "$EDITION" = "pro" ]; then
  echo "Пар доступно: ${#CONFIGS[@]}. После активации PRO-лицензии доступны все пары одновременно."
else
  echo "Пар доступно: ${#CONFIGS[@]}. Одновременно в free работает только одна."
fi

# ---------- 4. .env.live и ключи ----------
backup_env_dir .env.live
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

# Пароля для /settings больше нет (доступ открывается после регистрации
# установки через Telegram). Убираем устаревшую строку из старых .env.
sed -i '/^SETTINGS_PASSWORD=/d' .env.live

# .env.testnet: копия .env.live с тестnet-путями (ключи уже обработаны).
backup_env_dir .env.testnet
if [ ! -f .env.testnet ]; then
  cp .env.live .env.testnet
  chmod 600 .env.testnet 2>/dev/null || true
  echo "Создан .env.testnet (по .env.live, с тестnet-путями)"
fi
# Всегда приводим testnet-пути и флаг BINANCE_TESTNET к testnet (в т.ч. для
# уже существующего .env.testnet): api-server с BOT_ENV=testnet отказывается
# стартовать, если BINANCE_TESTNET != true, а .env.live содержит false.
sed -i -e 's/^BOT_ENV=.*/BOT_ENV=testnet/' \
     -e 's/^BINANCE_TESTNET=.*/BINANCE_TESTNET=true/' \
     -e 's#^BOT_CONFIG_DIR=.*#BOT_CONFIG_DIR=./bot/configs/testnet#' \
     -e 's#^DATABASE_PATH=.*#DATABASE_PATH=./data/bot_testnet.db#' \
     -e '/^SETTINGS_PASSWORD=/d' .env.testnet
if ! grep -q '^BINANCE_TESTNET=' .env.testnet; then
  echo 'BINANCE_TESTNET=true' >> .env.testnet
fi
if ! grep -q '^BOT_ENV=' .env.testnet; then
  echo 'BOT_ENV=testnet' >> .env.testnet
fi

# ---------- 5. env-файлы дашборда ----------
backup_env_dir artifacts/dashboard/.env
backup_env_dir artifacts/dashboard/.env.live
backup_env_dir artifacts/dashboard/.env.testnet
[ -f artifacts/dashboard/.env ] || cp artifacts/dashboard/.env.example artifacts/dashboard/.env
[ -f artifacts/dashboard/.env.live ] || cp artifacts/dashboard/.env.live.example artifacts/dashboard/.env.live
[ -f artifacts/dashboard/.env.testnet ] || cp artifacts/dashboard/.env.testnet.example artifacts/dashboard/.env.testnet 2>/dev/null || true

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
# api-testnet поднимаем сразу: в /settings есть переключатель Live/Testnet, и
# дашборд проксирует /api в api-live или api-testnet (см. docker-compose.yml).
echo "Сборка и запуск стека (api-live, dashboard-live, api-testnet)..."
docker compose --profile testnet up -d --build api-live dashboard-live api-testnet

# Хост-агент обновлений: скачивает/проверяет/распаковывает обновления и
# пересобирает compose. Пишет свой лог logs/update_agent.log; повторный запуск
# не создаёт второй экземпляр (проверка по heartbeat).
if [ -f update_agent.py ]; then
  echo "Запуск агента обновлений (logs/update_agent.log)..."
  start_update_agent
fi

update_desktop_shortcut

echo ""
echo "=== Готово ==="
echo "  API:       http://localhost:5101"
echo "  Dashboard: http://localhost:5276"
echo "  Настройки: http://localhost:5276/settings  (после регистрации через Telegram; Live / Testnet)"
echo "  Testnet API: http://localhost:5102 (запущен; переключение — в /settings)"
echo "  Testnet Dashboard: http://localhost:5277 (опционально: docker compose --profile testnet up -d dashboard-testnet)"
if [ "$EDITION" = "pro" ]; then
  echo "  Редакция:  PRO (все пары одновременно после активации лицензии)"
  echo "  Пар:       ${#CONFIGS[@]} (лицензия активируется в панели «Лицензия» или на /settings)"
else
  echo "  Редакция:  Free (одна активная пара, только ручные заявки, без авто-трейда)"
  echo "  Пар:       ${#CONFIGS[@]} (одновременно доступна одна)"
fi
echo ""
echo "Дальше:"
echo "  0. Открой http://localhost:5276 и зарегистрируй установку через Telegram (карточка регистрации)."
echo "     После регистрации автоматически откроется доступ к настройкам бота: http://localhost:5276/settings"
echo "     Там задаются ключи Binance; ключи AI (Gemini/Groq/OpenRouter-free и OpenRouter PRO) доступны в PRO."
echo "  1. Ключи Binance применяются к ботам после перезапуска (Stop/Start или «Перезапустить всех»)."
if [ "$EDITION" = "pro" ]; then
  echo "  2. Оплатите доступ USDT BEP20 на https://ai-chart.duckdns.org/pro/, получите код"
  echo "     активации и введите его в дашборде в панели «Лицензия» или на /settings."
else
  echo "  2. Free-версия: PRO включается только через донат USDT BEP20 и код на"
  echo "     https://ai-chart.duckdns.org/pro/ (ручного переключателя в локальной версии нет)."
fi
echo "  3. Открой дашборд http://localhost:5276 и убедись, что режим — «Ручной: только разовые ручные входы»."
echo "  4. Нажми Start у нужной пары и затем Arm (разрешить торговлю)."
echo "  5. Создавай ручную заявку в дашборде."
echo ""
echo "Логи:    ./logs/  или  docker compose logs -f api-live"
echo "Остановка: docker compose down"
