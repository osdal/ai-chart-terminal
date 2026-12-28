#!/usr/bin/env bash
# Запуск локального стека и хост-агента обновлений (Linux/macOS/Git Bash).
set -euo pipefail
cd "$(dirname "$0")"

if ! docker info >/dev/null 2>&1; then
  echo "Docker не запущен. Запустите Docker Engine / Docker Desktop и повторите."
  exit 1
fi

mkdir -p data logs
docker compose up -d api-live dashboard-live

if [ -f update_agent.py ]; then
  nohup python3 update_agent.py >/dev/null 2>&1 &
fi

echo "API:       http://localhost:5101"
echo "Dashboard: http://localhost:5276"
echo "Настройки: http://localhost:5276/settings"
echo "Агент обновлений запущен (heartbeat: data/update_agent.json, лог: logs/update_agent.log)."
