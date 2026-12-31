#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Хост-агент обновлений локальной установки AI Chart Terminal.

Запускается на хосте (не в контейнере), потому что только у хоста есть docker
и файлы вне контейнеров. Протокол с локальным API — через каталог data/:

  data/update_request.json  — запрос на установку (пишет локальный API);
  data/update_status.json   — прогресс/результат (пишет агент);
  data/update_agent.json    — heartbeat агента (пишет агент).

Агент скачивает архив по URL из запроса (поддерживается относительный
/download/... относительно PRO_BILLING_API_URL), проверяет SHA-256 и размер,
безопасно распаковывает, сохраняя .env*, data/, logs/, bot/configs и
пользовательские настройки, пересобирает и перезапускает docker compose,
дожидается healthcheck и возвращает ранее запущенных ботов (live и, если
запущен, testnet). Открытые позиции сохраняются в state-файлах ботов.
"""

from __future__ import annotations

import hashlib
import json
import logging
import logging.handlers
import os
import re
import shutil
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

AGENT_VERSION = "1.1.0"
ARCHIVE_ROOT = "ai-chart-terminal"
DEFAULT_UPDATE_API_URL = "https://ai-chart.duckdns.org/pro-api"
ALLOWED_DOTENV = {".env.example", ".env.live.example", ".env.testnet.example"}
PROTECTED_SUFFIXES = (
    ".db",
    ".db-wal",
    ".db-shm",
    ".db-journal",
    ".sqlite",
    ".sqlite3",
    ".log",
    ".pem",
    ".key",
)
MAX_FILES = 5000
MAX_EXTRACTED_BYTES = 512 * 1024 * 1024
MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024
IN_PROGRESS_STATES = {
    "downloading",
    "verifying",
    "extracting",
    "backup",
    "building",
    "starting",
    "restarting_bots",
}
LIVE_API_PORT = int(os.environ.get("UPDATE_LIVE_API_PORT", "5101"))
TESTNET_API_PORT = int(os.environ.get("UPDATE_TESTNET_API_PORT", "5102"))
LIVE_API_CONTAINER = os.environ.get("UPDATE_LIVE_API_CONTAINER", "trading-ai-bot-api-live")
TESTNET_API_CONTAINER = os.environ.get("UPDATE_TESTNET_API_CONTAINER", "trading-ai-bot-api-testnet")
HEALTH_TIMEOUT_SEC = max(30, int(os.environ.get("UPDATE_HEALTH_TIMEOUT_SEC", "240")))
BUILD_TIMEOUT_SEC = max(60, int(os.environ.get("UPDATE_BUILD_TIMEOUT_SEC", "1800")))
HEARTBEAT_INTERVAL_SEC = 5.0

log = logging.getLogger("update_agent")


class UpdateError(Exception):
    pass


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def write_json_atomic(path: Path, data, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.{os.getpid()}.{time.time_ns()}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    try:
        os.chmod(tmp, mode)
    except OSError:
        pass
    os.replace(tmp, path)


def read_json(path: Path):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def read_env_file_value(root: Path, key: str) -> str:
    for name in (".env.live", ".env.testnet", ".env"):
        path = root / name
        try:
            lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except OSError:
            continue
        for line in reversed(lines):
            s = line.strip()
            if not s or s.startswith("#") or not s.startswith(key + "="):
                continue
            value = s.split("=", 1)[1].strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            return value
    return ""


def read_version(root: Path) -> str:
    try:
        value = (root / "VERSION").read_text(encoding="utf-8").strip()
        if value:
            return value
    except OSError:
        pass
    return os.environ.get("APP_VERSION", "").strip() or "1.0.0"


def update_data_dir(root: Path) -> Path:
    return root / "data"


def update_request_path(root: Path) -> Path:
    return update_data_dir(root) / "update_request.json"


def update_status_path(root: Path) -> Path:
    return update_data_dir(root) / "update_status.json"


def update_agent_path(root: Path) -> Path:
    return update_data_dir(root) / "update_agent.json"


def resolve_download_url(root: Path, request: dict) -> str:
    url = str(request.get("download_url") or "").strip()
    if re.match(r"^https?://", url, re.I):
        return url
    base = (
        os.environ.get("UPDATE_API_URL")
        or os.environ.get("PRO_BILLING_API_URL")
        or read_env_file_value(root, "UPDATE_API_URL")
        or read_env_file_value(root, "PRO_BILLING_API_URL")
        or DEFAULT_UPDATE_API_URL
    ).strip().rstrip("/")
    parsed = urllib.parse.urlsplit(base)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise UpdateError(f"Некорректный URL сервиса обновлений: {base}")
    base_path = parsed.path.rstrip("/")
    if base_path.endswith("/pro-api"):
        base_path = base_path[: -len("/pro-api")]
    suffix = url or "/download/ai-chart-terminal.zip"
    if not suffix.startswith("/"):
        suffix = "/" + suffix
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, base_path + suffix, "", ""))


def setup_logging(root: Path) -> None:
    logs_dir = root / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    handlers: list[logging.Handler] = [
        logging.handlers.RotatingFileHandler(
            logs_dir / "update_agent.log",
            maxBytes=1_000_000,
            backupCount=2,
            encoding="utf-8",
        )
    ]
    if sys.stderr is not None:
        handlers.append(logging.StreamHandler(sys.stderr))
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        handlers=handlers,
        force=True,
    )


class StatusWriter:
    def __init__(self, root: Path):
        self.path = update_status_path(root)
        self._lock = threading.Lock()
        self._current: dict = read_json(self.path) or {
            "state": "idle",
            "request_id": None,
            "progress": 0,
            "message": "",
            "error": None,
        }

    def update(self, **fields) -> dict:
        with self._lock:
            self._current = {
                **self._current,
                **fields,
                "updated_at": utc_now(),
            }
            write_json_atomic(self.path, self._current)
            return dict(self._current)

    def error(self, message: str, **fields) -> dict:
        return self.update(
            state="error",
            error=message,
            message="Ошибка обновления",
            finished_at=utc_now(),
            **fields,
        )


def acquire_single_instance(root: Path) -> bool:
    """Не даём запустить два агента одновременно (heartbeat моложе 15 секунд)."""
    existing = read_json(update_agent_path(root))
    if existing:
        hb = existing.get("heartbeat_at")
        try:
            ts = datetime.fromisoformat(str(hb).replace("Z", "+00:00")).timestamp()
        except (TypeError, ValueError):
            ts = 0.0
        if ts and time.time() - ts < 15.0:
            log.info("Другой агент обновления уже запущен (pid=%s)", existing.get("pid"))
            return False
    return True


def start_heartbeat(root: Path, started_at: str) -> threading.Event:
    stop = threading.Event()

    def _write() -> None:
        write_json_atomic(
            update_agent_path(root),
            {
                "pid": os.getpid(),
                "started_at": started_at,
                "heartbeat_at": utc_now(),
                "version": AGENT_VERSION,
                "current_version": read_version(root),
                "host": os.name,
            },
        )

    _write()

    def _loop() -> None:
        while not stop.wait(HEARTBEAT_INTERVAL_SEC):
            try:
                _write()
            except Exception:  # noqa: BLE001
                log.exception("Не удалось обновить heartbeat агента")

    threading.Thread(target=_loop, name="update-agent-heartbeat", daemon=True).start()
    return stop


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def download_archive(
    url: str,
    dest: Path,
    *,
    max_bytes: int = MAX_DOWNLOAD_BYTES,
    on_progress=None,
) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    try:
        req = urllib.request.Request(
            url,
            headers={"User-Agent": f"ai-chart-terminal-updater/{AGENT_VERSION}"},
        )
        received = 0
        last_report = 0.0
        with urllib.request.urlopen(req, timeout=45) as resp, open(tmp, "wb") as fh:
            if getattr(resp, "status", 200) != 200:
                raise UpdateError(f"Сервер обновлений ответил {resp.status}")
            total_raw = resp.headers.get("Content-Length")
            total = int(total_raw) if total_raw and str(total_raw).isdigit() else 0
            while True:
                chunk = resp.read(64 * 1024)
                if not chunk:
                    break
                received += len(chunk)
                if received > max_bytes:
                    raise UpdateError("Архив обновления слишком большой.")
                fh.write(chunk)
                now = time.monotonic()
                if on_progress and (now - last_report >= 0.5):
                    last_report = now
                    on_progress(received, total)
        if on_progress:
            on_progress(received, max(total, received))
        os.replace(tmp, dest)
        return received
    except urllib.error.HTTPError as exc:
        raise UpdateError(f"Не удалось скачать архив: HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise UpdateError(f"Не удалось скачать архив: {exc.reason}") from exc
    finally:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass


def _member_inner_parts(name: str) -> list[str]:
    if not name or "\\" in name or "\x00" in name:
        raise UpdateError(f"Небезопасное имя в архиве: {name!r}")
    raw = name[:-1] if name.endswith("/") else name
    if raw.startswith("/"):
        raise UpdateError(f"Абсолютный путь в архиве: {name!r}")
    parts = raw.split("/")
    if len(parts) < 2 or parts[0] != ARCHIVE_ROOT:
        raise UpdateError(f"Неожиданный корень архива: {name!r}")
    inner = parts[1:]
    if not inner:
        raise UpdateError(f"Пустой путь в архиве: {name!r}")
    for part in inner:
        if not part or part in (".", "..") or ":" in part:
            raise UpdateError(f"Опасный путь в архиве: {name!r}")
    return inner


def _should_preserve(inner_parts: list[str], dest: Path) -> bool:
    rel = "/".join(inner_parts)
    if inner_parts[0] in ("data", "logs"):
        return True
    if inner_parts[:2] in (["bot", "logs"], ["bot", "data"]):
        return True
    if rel.startswith("bot/configs/disabled/"):
        return True
    name = inner_parts[-1]
    if name == ".env" or name.startswith(".env."):
        if dest.exists():
            return True
        # В архив попадают только шаблоны окружения. Любые другие .env* из
        # архива игнорируем, чтобы не создать/перезаписать секреты.
        return name not in ALLOWED_DOTENV
    if inner_parts[:2] == ["bot", "configs"] and dest.exists():
        # Сохраняем пользовательские конфиги пар; новые пары/файлы добавим.
        return True
    if name.startswith("state_") and name.endswith(".json"):
        return True
    if name.startswith("bot.lock"):
        return True
    if name.endswith(PROTECTED_SUFFIXES) or ".db-" in name:
        return True
    return False


def extract_archive_to_staging(zip_path: Path, staging: Path) -> int:
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True, exist_ok=True)
    total_bytes = 0
    count = 0
    try:
        with zipfile.ZipFile(zip_path) as zf:
            infos = zf.infolist()
            for info in infos:
                inner_parts = _member_inner_parts(info.filename)
                mode = (info.external_attr >> 16) & 0o170000
                if info.is_dir():
                    if mode not in (0, stat.S_IFDIR):
                        raise UpdateError(f"Недопустимый тип записи: {info.filename}")
                    continue
                if mode not in (0, stat.S_IFREG):
                    raise UpdateError(f"Недопустимый тип файла в архиве: {info.filename}")
                if info.file_size < 0:
                    raise UpdateError(f"Некорректный размер в архиве: {info.filename}")
                total_bytes += info.file_size
                count += 1
                if count > MAX_FILES:
                    raise UpdateError("В архиве слишком много файлов.")
                if total_bytes > MAX_EXTRACTED_BYTES:
                    raise UpdateError("Распакованный архив слишком большой.")
                dest = staging.joinpath(*inner_parts)
                dest.parent.mkdir(parents=True, exist_ok=True)
                written = 0
                with zf.open(info, "r") as src, open(dest, "wb") as dst:
                    while True:
                        chunk = src.read(1024 * 1024)
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > info.file_size or total_bytes > MAX_EXTRACTED_BYTES:
                            raise UpdateError("Размер файла в архиве не совпадает с заявленным.")
                        dst.write(chunk)
                if written != info.file_size:
                    raise UpdateError(f"Повреждённый файл в архиве: {info.filename}")
                try:
                    if inner_parts[-1].endswith(".sh") or ((info.external_attr >> 16) & 0o111):
                        os.chmod(dest, 0o755)
                    else:
                        os.chmod(dest, 0o644)
                except OSError:
                    pass
    except zipfile.BadZipFile as exc:
        raise UpdateError("Архив обновления повреждён (не ZIP).") from exc
    return count


def apply_staging(root: Path, staging: Path, request_id: str) -> dict:
    """Переносит файлы из staging в корень, сохраняя данные/конфиги/env."""
    safe_id = re.sub(r"[^A-Za-z0-9._-]", "_", request_id)[:48] or "update"
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    backup_dir: Path | None = None
    written: list[str] = []
    skipped: list[str] = []
    backed_up: list[str] = []

    def ensure_backup_dir() -> Path:
        nonlocal backup_dir
        if backup_dir is None:
            backup_dir = root / "data" / "updates" / f"backup-{stamp}-{safe_id}"
            backup_dir.mkdir(parents=True, exist_ok=True)
        return backup_dir

    files = sorted(p for p in staging.rglob("*") if p.is_file())
    for src in files:
        rel = src.relative_to(staging)
        parts = list(rel.parts)
        dest = root.joinpath(*parts)
        if _should_preserve(parts, dest):
            skipped.append(rel.as_posix())
            continue
        if dest.exists() and dest.is_dir():
            raise UpdateError(f"Конфликт пути обновления (ожидался файл): {rel.as_posix()}")
        if dest.exists():
            bdir = ensure_backup_dir()
            bdest = bdir.joinpath(*parts)
            bdest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(dest, bdest)
            backed_up.append(rel.as_posix())
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.parent / f".{dest.name}.update-tmp-{os.getpid()}"
        shutil.copy2(src, tmp)
        try:
            mode = src.stat().st_mode & 0o777
            if mode:
                os.chmod(tmp, mode)
        except OSError:
            pass
        os.replace(tmp, dest)
        written.append(rel.as_posix())

    return {
        "written": len(written),
        "skipped": len(skipped),
        "backed_up": len(backed_up),
        "backup_dir": str(backup_dir) if backup_dir else None,
    }


def safe_extract_and_apply(zip_path: Path, root: Path, request_id: str) -> dict:
    safe_id = re.sub(r"[^A-Za-z0-9._-]", "_", request_id)[:48] or "update"
    staging = root / "data" / "updates" / f"staging-{safe_id}"
    try:
        files_count = extract_archive_to_staging(zip_path, staging)
        result = apply_staging(root, staging, request_id)
        result["files_in_archive"] = files_count
        return result
    finally:
        try:
            if staging.exists():
                shutil.rmtree(staging)
        except OSError:
            pass


def run_compose(root: Path, extra_args: list[str], log_path: Path) -> None:
    docker = shutil.which("docker") or "docker"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [docker, "compose"] + extra_args
    log.info("Запуск: %s (cwd=%s)", " ".join(cmd), root)
    with open(log_path, "a", encoding="utf-8") as fh:
        fh.write(f"\n=== {utc_now()} {' '.join(cmd)} ===\n")
        fh.flush()
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(root),
                stdout=fh,
                stderr=subprocess.STDOUT,
                timeout=BUILD_TIMEOUT_SEC,
                check=False,
            )
        except FileNotFoundError as exc:
            raise UpdateError("Docker не найден на хосте. Убедитесь, что установлен Docker Desktop/Engine.") from exc
        except subprocess.TimeoutExpired as exc:
            raise UpdateError(f"Команда docker compose не завершилась за {BUILD_TIMEOUT_SEC} с.") from exc
    if proc.returncode != 0:
        tail = ""
        try:
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-1500:].strip()
        except OSError:
            pass
        raise UpdateError(
            f"docker compose завершился с кодом {proc.returncode}."
            + (f" Последние строки лога: {tail}" if tail else "")
        )


def container_running(name: str) -> bool:
    docker = shutil.which("docker") or "docker"
    try:
        proc = subprocess.run(
            [docker, "inspect", "-f", "{{.State.Running}}", name],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return proc.returncode == 0 and proc.stdout.strip().lower() == "true"


def _http_json(url: str, *, method: str = "GET", body: bytes | None = None, timeout: float = 5.0):
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = body
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        payload = json.loads(raw.decode("utf-8") or "{}") if raw else {}
        return resp.status, payload


def fetch_running_bots(port: int) -> list[str]:
    try:
        status, payload = _http_json(f"http://127.0.0.1:{port}/api/bots", timeout=4.0)
        if status != 200 or not isinstance(payload, list):
            return []
    except Exception:  # noqa: BLE001
        return []
    symbols: set[str] = set()
    for item in payload:
        if not isinstance(item, dict):
            continue
        if not item.get("is_running"):
            continue
        symbol = str(item.get("symbol") or "").strip().upper()
        if re.fullmatch(r"[A-Z0-9]{2,30}", symbol):
            symbols.add(symbol)
    return sorted(symbols)


def wait_api_healthy(port: int, timeout_sec: int) -> bool:
    deadline = time.monotonic() + timeout_sec
    url = f"http://127.0.0.1:{port}/api/healthz"
    while time.monotonic() < deadline:
        try:
            status, payload = _http_json(url, timeout=2.5)
            if status == 200 and isinstance(payload, dict) and payload.get("status") == "ok":
                return True
        except Exception:  # noqa: BLE001
            pass
        time.sleep(2.0)
    return False


def start_bot_via_api(port: int, symbol: str) -> tuple[bool, str]:
    url = f"http://127.0.0.1:{port}/api/bots/{urllib.parse.quote(symbol)}/start"
    try:
        status, payload = _http_json(url, method="POST", body=b"{}", timeout=45.0)
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            raw = exc.read().decode("utf-8", errors="replace")
            data = json.loads(raw or "{}")
            detail = str(data.get("error") or data.get("message") or raw)
        except Exception:  # noqa: BLE001
            detail = str(exc)
        return False, detail or f"HTTP {exc.code}"
    except Exception as exc:  # noqa: BLE001
        return False, str(exc)
    if status == 200 and isinstance(payload, dict) and payload.get("success") is True:
        return True, str(payload.get("message") or "")
    msg = payload.get("error") if isinstance(payload, dict) else ""
    if not msg and isinstance(payload, dict):
        msg = payload.get("message") or "start failed"
    return False, str(msg or "start failed")


def sanitize_bots(value) -> list[str]:
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for item in value:
        symbol = str(item or "").strip().upper()
        if re.fullmatch(r"[A-Z0-9]{2,30}", symbol) and symbol not in out:
            out.append(symbol)
    return out


def validate_request(root: Path, request: dict) -> dict:
    if not isinstance(request, dict):
        raise UpdateError("Некорректный запрос обновления.")
    request_id = str(request.get("id") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", request_id):
        raise UpdateError("В запросе обновления отсутствует корректный id.")
    target_version = str(request.get("target_version") or "").strip()
    if not target_version:
        raise UpdateError("В запросе обновления отсутствует версия.")
    sha256 = str(request.get("sha256") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", sha256):
        raise UpdateError("В запросе обновления отсутствует корректный SHA-256.")
    try:
        expected_bytes = int(request.get("bytes") or 0)
    except (TypeError, ValueError):
        expected_bytes = 0
    if expected_bytes <= 0:
        raise UpdateError("В запросе обновления отсутствует корректный размер архива.")
    download_url = resolve_download_url(root, request)
    return {
        "id": request_id,
        "target_version": target_version,
        "sha256": sha256,
        "bytes": expected_bytes,
        "download_url": download_url,
        "restart_bots": sanitize_bots(request.get("restart_bots"))
        if "restart_bots" in request
        else None,
    }


def process_request(root: Path, request: dict, writer: StatusWriter) -> None:
    started_at = utc_now()
    request_id = str(request.get("id") or "").strip()
    from_version = read_version(root)
    restart_bots_field = request.get("restart_bots")
    writer.update(
        state="downloading",
        request_id=request_id or None,
        progress=2,
        message="Скачивание архива обновления…",
        step="download",
        error=None,
        started_at=started_at,
        finished_at=None,
        from_version=from_version,
        to_version=str(request.get("target_version") or ""),
        restart_bots=sanitize_bots(restart_bots_field) if isinstance(restart_bots_field, list) else [],
        restarted_bots=[],
        failed_bots=[],
    )

    try:
        req = validate_request(root, request)
        request_id = req["id"]
        target_version = req["target_version"]
        expected_sha = req["sha256"]
        expected_bytes = req["bytes"]
        download_url = req["download_url"]

        # Снимок запущенных ботов до пересоздания контейнеров. Live-список
        # приходит из локального API (точный, включая bot_key), testnet —
        # определяем сами, если его стек запущен.
        live_bots = req["restart_bots"]
        if live_bots is None:
            live_bots = fetch_running_bots(LIVE_API_PORT)
        testnet_was_running = container_running(TESTNET_API_CONTAINER)
        testnet_bots = fetch_running_bots(TESTNET_API_PORT) if testnet_was_running else []
        writer.update(
            restart_bots=live_bots,
            testnet_restart_bots=testnet_bots,
            testnet_was_running=testnet_was_running,
        )

        updates_dir = root / "data" / "updates"
        updates_dir.mkdir(parents=True, exist_ok=True)
        safe_id = re.sub(r"[^A-Za-z0-9._-]", "_", request_id)[:48] or "update"
        zip_path = updates_dir / f"ai-chart-terminal-{safe_id}.zip"
        build_log = root / "logs" / f"update_build_{safe_id}.log"

        def on_progress(received: int, total: int) -> None:
            pct_total = total if total and total > 0 else expected_bytes
            ratio = received / pct_total if pct_total else 0.0
            progress = 3 + min(32, int(ratio * 32))
            writer.update(
                state="downloading",
                progress=progress,
                message=f"Скачивание архива обновления… {received // 1024} КБ"
                + (f" из {pct_total // 1024} КБ" if pct_total else ""),
            )

        log.info("Скачивание обновления %s: %s", target_version, download_url)
        received = download_archive(download_url, zip_path, on_progress=on_progress)
        writer.update(state="verifying", progress=37, message="Проверка SHA-256 архива…", step="verify")
        if received != expected_bytes:
            raise UpdateError(
                f"Размер архива не совпадает: получено {received} байт, ожидалось {expected_bytes}."
            )
        actual_sha = sha256_file(zip_path)
        if actual_sha != expected_sha:
            raise UpdateError(
                f"Контрольная сумма архива не совпадает (ожидалось {expected_sha[:16]}…, получено {actual_sha[:16]}…)."
            )

        writer.update(state="extracting", progress=42, message="Распаковка и сохранение настроек…", step="extract")
        extract_info = safe_extract_and_apply(zip_path, root, request_id)
        log.info(
            "Архив распакован: файлов=%s записано=%s пропущено(сохранено)=%s backup=%s",
            extract_info.get("files_in_archive"),
            extract_info.get("written"),
            extract_info.get("skipped"),
            extract_info.get("backup_dir"),
        )

        writer.update(
            state="building",
            progress=52,
            message="Сборка и перезапуск docker-стека (1–3 минуты)…",
            step="build",
            backup_dir=extract_info.get("backup_dir"),
            extracted_files=extract_info.get("written"),
            preserved_files=extract_info.get("skipped"),
        )
        run_compose(root, ["up", "-d", "--build", "api-live", "dashboard-live"], build_log)
        if testnet_was_running:
            writer.update(
                state="building",
                progress=65,
                message="Сборка и перезапуск testnet-стека…",
            )
            run_compose(
                root,
                ["--profile", "testnet", "up", "-d", "--build", "api-testnet", "dashboard-testnet"],
                build_log,
            )

        writer.update(
            state="starting",
            progress=75,
            message="Ожидание запуска API…",
            step="health",
        )
        if not wait_api_healthy(LIVE_API_PORT, HEALTH_TIMEOUT_SEC):
            raise UpdateError(
                f"API не ответил на healthcheck за {HEALTH_TIMEOUT_SEC} с. Проверьте логи: docker compose logs api-live"
            )
        warnings: list[str] = []
        if testnet_was_running and not wait_api_healthy(TESTNET_API_PORT, HEALTH_TIMEOUT_SEC):
            warnings.append("Testnet API не ответил на healthcheck — боты testnet не возвращены.")

        restarted: list[str] = []
        failed: list[dict] = []
        if live_bots:
            writer.update(
                state="restarting_bots",
                progress=86,
                message=f"Возврат запущенных ботов ({len(live_bots)})…",
                step="restart_bots",
            )
            for symbol in live_bots:
                ok, msg = start_bot_via_api(LIVE_API_PORT, symbol)
                if ok:
                    restarted.append(symbol)
                else:
                    failed.append({"symbol": symbol, "error": msg})
                time.sleep(1.0)

        testnet_restarted: list[str] = []
        testnet_failed: list[dict] = []
        if testnet_was_running and testnet_bots and not warnings:
            writer.update(
                state="restarting_bots",
                progress=92,
                message=f"Возврат ботов testnet ({len(testnet_bots)})…",
                step="restart_bots",
            )
            for symbol in testnet_bots:
                ok, msg = start_bot_via_api(TESTNET_API_PORT, symbol)
                if ok:
                    testnet_restarted.append(symbol)
                else:
                    testnet_failed.append({"symbol": symbol, "error": msg})
                time.sleep(1.0)

        new_version = read_version(root)
        summary = f"Обновление установлено: {target_version}."
        if live_bots:
            summary += f" Возвращено ботов: {len(restarted)} из {len(live_bots)}."
            if failed:
                summary += f" Не запустились: {', '.join(x['symbol'] for x in failed)}."
        if warnings:
            summary += " " + " ".join(warnings)
        try:
            zip_path.unlink()
        except OSError:
            pass
        writer.update(
            state="done",
            progress=100,
            message=summary,
            step="done",
            error=None,
            finished_at=utc_now(),
            current_version=new_version or target_version,
            restarted_bots=restarted,
            failed_bots=failed,
            testnet_restarted_bots=testnet_restarted,
            testnet_failed_bots=testnet_failed,
            warnings=warnings,
        )
        log.info("%s", summary)
    except Exception as exc:  # noqa: BLE001
        message = str(exc) if isinstance(exc, UpdateError) else f"{type(exc).__name__}: {exc}"
        if not isinstance(exc, UpdateError):
            log.exception("Непредвиденная ошибка обновления")
        else:
            log.error("Ошибка обновления: %s", message)
        writer.error(message)


def recover_interrupted_status(root: Path) -> None:
    raw = read_json(update_status_path(root))
    if raw and str(raw.get("state") or "") in IN_PROGRESS_STATES:
        write_json_atomic(
            update_status_path(root),
            {
                **raw,
                "state": "error",
                "error": "Обновление было прервано (агент обновления перезапущен).",
                "message": "Ошибка обновления",
                "finished_at": utc_now(),
                "updated_at": utc_now(),
            },
        )
    elif raw is None:
        write_json_atomic(
            update_status_path(root),
            {
                "state": "idle",
                "request_id": None,
                "progress": 0,
                "message": "",
                "error": None,
                "updated_at": utc_now(),
            },
        )


def main() -> int:
    root = Path(__file__).resolve().parent
    setup_logging(root)
    data_dir = update_data_dir(root)
    data_dir.mkdir(parents=True, exist_ok=True)
    (root / "logs").mkdir(parents=True, exist_ok=True)

    if not acquire_single_instance(root):
        return 0

    started_at = utc_now()
    recover_interrupted_status(root)
    writer = StatusWriter(root)
    stop_heartbeat = start_heartbeat(root, started_at)
    log.info(
        "Агент обновлений запущен: pid=%s root=%s version=%s текущая=%s",
        os.getpid(),
        root,
        AGENT_VERSION,
        read_version(root),
    )

    req_path = update_request_path(root)
    try:
        while True:
            try:
                if req_path.exists():
                    request = read_json(req_path)
                    safe_id = re.sub(r"[^A-Za-z0-9._-]", "_", str((request or {}).get("id") or "bad"))[:48]
                    try:
                        req_path.unlink()
                    except OSError:
                        pass
                    if request is None:
                        writer.error("Получен повреждённый запрос обновления.")
                        log.error("Повреждённый update_request.json")
                    else:
                        log.info("Получен запрос обновления id=%s", request.get("id"))
                        process_request(root, request, writer)
            except Exception:  # noqa: BLE001
                log.exception("Ошибка в цикле агента обновлений")
            time.sleep(1.0)
    except KeyboardInterrupt:
        log.info("Остановка агента обновлений")
    finally:
        stop_heartbeat.set()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
