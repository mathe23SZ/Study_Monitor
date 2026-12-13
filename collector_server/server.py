from __future__ import annotations

import hmac
import ipaddress
import json
import logging
import secrets
import sqlite3
import threading
import uuid
import base64
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse


ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "server_config.json"
DB_PATH = ROOT / "data" / "study_monitor.sqlite3"
DASHBOARD_DIR = ROOT / "dashboard"
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
}
DEFAULT_CONFIG: dict[str, Any] = {
    "host": "0.0.0.0",
    "port": 8765,
    "allowed_domains": ["mvnigma.com.br", "estudativa.com.br", "pt.duolingo.com"],
}
MAX_BODY_BYTES = 512_000
MAX_BATCH_SIZE = 500
MAX_SECONDS_PER_EVENT = 30
DEFAULT_DAILY_GOAL_MINUTES = 60
MAX_DAILY_GOAL_MINUTES = 1440
CONFIG_LOCK = threading.Lock()
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
LOG = logging.getLogger("study-monitor")


def load_config() -> dict[str, Any]:
    with CONFIG_LOCK:
        credentials_created = False
        if not CONFIG_PATH.exists():
            config = dict(DEFAULT_CONFIG)
            config["token"] = secrets.token_urlsafe(32)
            credentials_created = True
        else:
            try:
                config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                raise RuntimeError(f"Cannot read {CONFIG_PATH}: {exc}") from exc
            if not isinstance(config, dict):
                raise RuntimeError("server_config.json must contain a JSON object.")
            config = {**DEFAULT_CONFIG, **config}

        merged = {**DEFAULT_CONFIG, **config}
        if not isinstance(merged.get("token"), str) or len(merged["token"]) < 32:
            if CONFIG_PATH.exists():
                raise RuntimeError("server_config.json must contain a token with at least 32 characters.")
            merged["token"] = secrets.token_urlsafe(32)
        if not isinstance(merged.get("dashboard_user"), str) or not merged["dashboard_user"].strip():
            merged["dashboard_user"] = "admin"
            credentials_created = True
        if not isinstance(merged.get("dashboard_password"), str) or len(merged["dashboard_password"]) < 24:
            merged["dashboard_password"] = secrets.token_urlsafe(24)
            credentials_created = True
        if (not isinstance(merged.get("allowed_domains"), list) or not merged["allowed_domains"]
                or any(not isinstance(domain, str) or not domain.strip() for domain in merged["allowed_domains"])):
            raise RuntimeError("server_config.json allowed_domains must be a non-empty list of domain names.")
        try:
            port = int(merged["port"])
        except (TypeError, ValueError) as exc:
            raise RuntimeError("server_config.json port must be an integer from 1 to 65535.") from exc
        if not 1 <= port <= 65535:
            raise RuntimeError("server_config.json port must be an integer from 1 to 65535.")
        if not CONFIG_PATH.exists() or credentials_created:
            temporary_path = CONFIG_PATH.with_suffix(".tmp")
            temporary_path.write_text(json.dumps(merged, indent=2) + "\n", encoding="utf-8")
            temporary_path.replace(CONFIG_PATH)
            LOG.warning("Updated %s. Keep this file private; it contains access credentials.", CONFIG_PATH)
        merged["dashboard_credentials_created"] = credentials_created
        return merged


def connect_db() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA busy_timeout=10000")
    return connection


def initialize_db() -> None:
    with connect_db() as db:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS study_events (
                event_id TEXT PRIMARY KEY,
                device_id TEXT NOT NULL,
                observed_at TEXT NOT NULL,
                study_date TEXT NOT NULL,
                domain TEXT NOT NULL,
                gross_seconds INTEGER NOT NULL CHECK(gross_seconds BETWEEN 0 AND 30),
                net_seconds INTEGER NOT NULL CHECK(net_seconds BETWEEN 0 AND gross_seconds),
                state TEXT NOT NULL CHECK(state IN ('active', 'idle')),
                received_at TEXT NOT NULL
            )
            """
        )
        db.execute("CREATE INDEX IF NOT EXISTS idx_events_date ON study_events(study_date)")
        db.execute("CREATE INDEX IF NOT EXISTS idx_events_device_date ON study_events(device_id, study_date)")
        db.execute(
            "CREATE TABLE IF NOT EXISTS app_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL)"
        )
        db.execute(
            "INSERT OR IGNORE INTO app_settings (setting_key, setting_value) VALUES ('daily_goal_minutes', ?)",
            (str(DEFAULT_DAILY_GOAL_MINUTES),),
        )


def get_daily_goal_minutes(db: sqlite3.Connection) -> int:
    row = db.execute(
        "SELECT setting_value FROM app_settings WHERE setting_key = 'daily_goal_minutes'"
    ).fetchone()
    try:
        value = int(row["setting_value"]) if row else DEFAULT_DAILY_GOAL_MINUTES
    except (TypeError, ValueError):
        value = DEFAULT_DAILY_GOAL_MINUTES
    return min(max(value, 1), MAX_DAILY_GOAL_MINUTES)


def build_dashboard_data(range_name: str) -> dict[str, Any]:
    today = datetime.now().astimezone().date()
    if range_name == "day":
        first_day = last_day = today
    else:
        first_day = today - timedelta(days=today.weekday())
        last_day = first_day + timedelta(days=6)
    dates = [first_day + timedelta(days=offset) for offset in range((last_day - first_day).days + 1)]
    date_strings = [item.isoformat() for item in dates]

    with connect_db() as db:
        daily_goal_minutes = get_daily_goal_minutes(db)
        rows = db.execute(
            "SELECT study_date, COALESCE(SUM(net_seconds), 0) AS net_seconds "
            "FROM study_events WHERE study_date BETWEEN ? AND ? GROUP BY study_date",
            (first_day.isoformat(), last_day.isoformat()),
        ).fetchall()

    totals = {row["study_date"]: int(row["net_seconds"]) for row in rows}
    goal_seconds = daily_goal_minutes * 60
    days = [
        {
            "date": day_string,
            "net_seconds": totals.get(day_string, 0),
            "goal_met": totals.get(day_string, 0) >= goal_seconds,
        }
        for day_string in date_strings
    ]
    total_net_seconds = sum(item["net_seconds"] for item in days)

    if range_name == "day":
        net_seconds = days[0]["net_seconds"]
        return {
            "range": "day",
            "date": today.isoformat(),
            "net_seconds": net_seconds,
            "daily_goal_minutes": daily_goal_minutes,
            "daily_goal_seconds": goal_seconds,
            "progress_percent": min(round(net_seconds * 100 / goal_seconds), 100),
            "remaining_seconds": max(goal_seconds - net_seconds, 0),
        }

    return {
        "range": "week",
        "period_start": first_day.isoformat(),
        "period_end": last_day.isoformat(),
        "net_seconds": total_net_seconds,
        "daily_goal_minutes": daily_goal_minutes,
        "daily_goal_seconds": goal_seconds,
        "days_goal_met": sum(1 for item in days if item["goal_met"]),
        "days_in_period": len(days),
        "days_goal_percent": round(sum(1 for item in days if item["goal_met"]) * 100 / len(days)),
        "days": days,
    }


def is_allowed_domain(domain: str, allowed_domains: list[str]) -> bool:
    normalized = domain.rstrip(".").lower()
    return any(normalized == base.lower() or normalized.endswith("." + base.lower()) for base in allowed_domains)


def parse_event(raw: Any, config: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError("Each event must be an object.")
    try:
        event_id = str(uuid.UUID(str(raw["event_id"])))
        device_id = str(raw["device_id"]).strip()
        domain = str(raw["domain"]).strip().lower().rstrip(".")
        state = str(raw["state"])
        gross_seconds = raw["gross_seconds"]
        net_seconds = raw["net_seconds"]
        observed = datetime.fromisoformat(str(raw["observed_at"]).replace("Z", "+00:00"))
    except (KeyError, ValueError, TypeError) as exc:
        raise ValueError("Event has a missing or invalid field.") from exc
    if observed.tzinfo is None:
        raise ValueError("observed_at must include a timezone.")
    if not device_id or len(device_id) > 100:
        raise ValueError("device_id must contain 1 to 100 characters.")
    if not is_allowed_domain(domain, config["allowed_domains"]):
        raise ValueError("domain is not on the allowlist.")
    if type(gross_seconds) is not int or type(net_seconds) is not int:
        raise ValueError("Durations must be integer seconds.")
    if not (0 <= net_seconds <= gross_seconds <= MAX_SECONDS_PER_EVENT):
        raise ValueError("Event durations are outside the permitted range.")
    if gross_seconds == 0:
        raise ValueError("An event must account for at least one second.")
    if state not in ("active", "idle"):
        raise ValueError("state must be 'active' or 'idle'.")
    if (state == "idle" and net_seconds != 0) or (state == "active" and net_seconds != gross_seconds):
        raise ValueError("Durations do not match the reported state.")
    observed_utc = observed.astimezone(timezone.utc)
    # Convert each event with the server OS timezone so delayed offline events
    # still land on the correct local calendar day (including DST changes).
    local_day = datetime.fromtimestamp(observed_utc.timestamp()).astimezone().date().isoformat()
    return {
        "event_id": event_id,
        "device_id": device_id,
        "observed_at": observed_utc.isoformat(timespec="seconds"),
        "study_date": local_day,
        "domain": domain,
        "gross_seconds": gross_seconds,
        "net_seconds": net_seconds,
        "state": state,
        "received_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def client_is_private(address: str) -> bool:
    try:
        parsed = ipaddress.ip_address(address.split("%", 1)[0])
        return parsed.is_private or parsed.is_loopback
    except ValueError:
        return False


class MonitorHandler(BaseHTTPRequestHandler):
    server_version = "StudyMonitor/1.0"
    sys_version = ""

    def log_message(self, fmt: str, *args: Any) -> None:
        # Do not include request headers (which contain the bearer token).
        LOG.info("%s - %s", self.client_address[0], fmt % args)

    def send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def send_static(self, filename: str, content_type: str) -> None:
        try:
            body = (DASHBOARD_DIR / filename).read_bytes()
        except OSError:
            self.send_json(500, {"error": "Dashboard asset unavailable."})
            return
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def authorized(self) -> bool:
        if not client_is_private(self.client_address[0]):
            self.send_json(403, {"error": "LAN clients only."})
            return False
        supplied = self.headers.get("Authorization", "")
        expected = "Bearer " + self.server.config["token"]  # type: ignore[attr-defined]
        if not hmac.compare_digest(supplied, expected):
            self.send_json(401, {"error": "Invalid token."})
            return False
        return True

    def dashboard_authorized(self) -> bool:
        if not client_is_private(self.client_address[0]):
            self.send_json(403, {"error": "LAN clients only."})
            return False
        scheme, _, encoded = self.headers.get("Authorization", "").partition(" ")
        if scheme.lower() != "basic" or not encoded:
            self.send_json(401, {"error": "Dashboard login required."})
            return False
        try:
            decoded = base64.b64decode(encoded, validate=True).decode("utf-8")
            username, separator, password = decoded.partition(":")
        except (ValueError, UnicodeDecodeError):
            self.send_json(401, {"error": "Invalid dashboard credentials."})
            return False
        config = self.server.config  # type: ignore[attr-defined]
        try:
            valid_user = hmac.compare_digest(username, config["dashboard_user"])
            valid_password = hmac.compare_digest(password, config["dashboard_password"])
        except (TypeError, ValueError):
            valid_user = valid_password = False
        if not separator or not (valid_user and valid_password):
            self.send_json(401, {"error": "Invalid dashboard credentials."})
            return False
        return True

    def do_GET(self) -> None:
        route = urlparse(self.path)
        if route.path == "/health":
            self.send_json(200, {"status": "ok", "service": "study-monitor"})
            return
        if route.path in STATIC_FILES:
            if not client_is_private(self.client_address[0]):
                self.send_json(403, {"error": "LAN clients only."})
                return
            filename, content_type = STATIC_FILES[route.path]
            self.send_static(filename, content_type)
            return
        if route.path == "/api/v1/dashboard":
            if not self.dashboard_authorized():
                return
            range_name = parse_qs(route.query).get("range", ["day"])[0]
            if range_name not in ("day", "week"):
                self.send_json(400, {"error": "range must be 'day' or 'week'."})
                return
            self.send_json(200, build_dashboard_data(range_name))
            return
        if route.path != "/api/v1/summary":
            self.send_json(404, {"error": "Not found."})
            return
        if not self.authorized():
            return
        requested_date = parse_qs(route.query).get("date", [None])[0]
        if requested_date:
            try:
                datetime.strptime(requested_date, "%Y-%m-%d")
            except ValueError:
                self.send_json(400, {"error": "date must use YYYY-MM-DD."})
                return
        else:
            requested_date = datetime.now().astimezone().date().isoformat()
        with connect_db() as db:
            row = db.execute(
                "SELECT COALESCE(SUM(gross_seconds), 0) AS gross, "
                "COALESCE(SUM(net_seconds), 0) AS net, COUNT(DISTINCT device_id) AS devices "
                "FROM study_events WHERE study_date = ?",
                (requested_date,),
            ).fetchone()
            by_domain = db.execute(
                "SELECT domain, SUM(gross_seconds) AS gross_seconds, "
                "SUM(net_seconds) AS net_seconds FROM study_events "
                "WHERE study_date = ? GROUP BY domain ORDER BY net_seconds DESC",
                (requested_date,),
            ).fetchall()
        self.send_json(200, {
            "date": requested_date,
            "gross_seconds": row["gross"],
            "net_seconds": row["net"],
            "devices": row["devices"],
            "domains": [dict(item) for item in by_domain],
        })

    def do_POST(self) -> None:
        if urlparse(self.path).path != "/api/v1/pulses":
            self.send_json(404, {"error": "Not found."})
            return
        if not self.authorized():
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid content length."})
            return
        if length <= 0 or length > MAX_BODY_BYTES:
            self.send_json(413, {"error": "Request body is empty or too large."})
            return
        try:
            payload = json.loads(self.rfile.read(length))
            events = payload["events"]
            if not isinstance(events, list) or not 1 <= len(events) <= MAX_BATCH_SIZE:
                raise ValueError("events must be a list containing 1 to 500 items.")
            parsed_events = [parse_event(event, self.server.config) for event in events]  # type: ignore[attr-defined]
        except (json.JSONDecodeError, UnicodeDecodeError, KeyError, TypeError, ValueError) as exc:
            self.send_json(400, {"error": str(exc) or "Invalid JSON."})
            return

        inserted = 0
        with connect_db() as db:
            for event in parsed_events:
                cursor = db.execute(
                    "INSERT OR IGNORE INTO study_events "
                    "(event_id, device_id, observed_at, study_date, domain, gross_seconds, net_seconds, state, received_at) "
                    "VALUES (:event_id, :device_id, :observed_at, :study_date, :domain, :gross_seconds, :net_seconds, :state, :received_at)",
                    event,
                )
                inserted += cursor.rowcount
        self.send_json(200, {"accepted": inserted, "received": len(parsed_events)})

    def do_PUT(self) -> None:
        if urlparse(self.path).path != "/api/v1/settings/daily-goal":
            self.send_json(404, {"error": "Not found."})
            return
        if not self.dashboard_authorized():
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid content length."})
            return
        if length <= 0 or length > 4096:
            self.send_json(413, {"error": "Request body is empty or too large."})
            return
        try:
            payload = json.loads(self.rfile.read(length))
            minutes = payload["daily_goal_minutes"]
            if type(minutes) is not int or not 1 <= minutes <= MAX_DAILY_GOAL_MINUTES:
                raise ValueError(f"daily_goal_minutes must be an integer from 1 to {MAX_DAILY_GOAL_MINUTES}.")
        except (json.JSONDecodeError, UnicodeDecodeError, KeyError, TypeError, ValueError) as exc:
            self.send_json(400, {"error": str(exc) or "Invalid JSON."})
            return
        with connect_db() as db:
            db.execute(
                "INSERT INTO app_settings (setting_key, setting_value) VALUES ('daily_goal_minutes', ?) "
                "ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value",
                (str(minutes),),
            )
        self.send_json(200, {"daily_goal_minutes": minutes, "daily_goal_seconds": minutes * 60})


class MonitorServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], config: dict[str, Any]):
        super().__init__(address, MonitorHandler)
        self.config = config


def main() -> None:
    config = load_config()
    initialize_db()
    host, port = str(config["host"]), int(config["port"])
    server = MonitorServer((host, port), config)
    LOG.info("Study Monitor receiver listening on %s:%s", host, port)
    LOG.info("Local network only; set the extension server URL to http://<server-LAN-IP>:%s", port)
    LOG.info("API token (enter it in the extension settings): %s", config["token"])
    if config.get("dashboard_credentials_created"):
        LOG.info("Dashboard login: %s / %s", config["dashboard_user"], config["dashboard_password"])
    else:
        LOG.info("Dashboard credentials are stored in %s", CONFIG_PATH)
    LOG.info("SQLite data file: %s", DB_PATH)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        LOG.info("Stopping receiver.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
