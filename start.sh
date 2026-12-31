#!/usr/bin/env bash
# Запуск локального стека и хост-агента обновлений (Linux/macOS/Git Bash).
set -euo pipefail
cd "$(dirname "$0")"

if ! docker info >/dev/null 2>&1; then
  echo "Docker не запущен. Запустите Docker Engine / Docker Desktop и повторите."
  exit 1
fi

mkdir -p data logs
# api-testnet запускаем вместе с live: в /settings есть переключатель Live/Testnet,
# и дашборд проксирует /api в выбранный стек (api-live или api-testnet).
docker compose --profile testnet up -d api-live dashboard-live api-testnet

# Хост-агент обновлений: по кнопке «Обновить» в /settings скачивает и применяет
# обновление. В Git Bash на Windows nohup-процесс завершается вместе с консолью,
# поэтому там агент запускается отдельным скрытым процессом через PowerShell.
start_update_agent() {
  [ -f update_agent.py ] || return 0
  local py_cmd="" c py_win="" app_win=""
  for c in python3 python; do
    if command -v "$c" >/dev/null 2>&1; then py_cmd="$c"; break; fi
  done
  if [ -z "$py_cmd" ]; then
    echo "Python не найден — агент обновлений не запущен." >&2
    return 0
  fi
  case "$(uname -s 2>/dev/null || true)" in
    MINGW*|MSYS*|CYGWIN*)
      py_win="$("$py_cmd" -c "import sys; print(sys.executable)" 2>/dev/null | tr -d '\r')" || true
      if command -v cygpath >/dev/null 2>&1; then
        app_win="$(cygpath -w "$PWD")"
      fi
      [ -n "$app_win" ] || app_win="$PWD"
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

start_update_agent

echo "API:       http://localhost:5101"
echo "Dashboard: http://localhost:5276"
echo "Настройки: http://localhost:5276/settings  (там же переключатель Live / Testnet)"
echo "Агент обновлений запущен (heartbeat: data/update_agent.json, лог: logs/update_agent.log)."
