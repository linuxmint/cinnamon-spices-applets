"""HealthTick 資料層：與上游 v1.6.32 的 SQLite schema 相容（upstream/Sources/Database.swift）。

- 預設路徑 ~/.health-tick/data.db，WAL 模式。
- 時間戳與上游一致：UTC ISO8601、秒精度、結尾 Z（ISO8601DateFormatter 預設）；日期為本地時區 YYYY-MM-DD。
- 與上游不同：一律使用參數化查詢，不拼接 SQL。
"""
import os
import sqlite3
from datetime import date, datetime, timezone

DEFAULT_CONFIG = {
    "work_minutes": "60",
    "break_seconds": "120",
    "eye_care_mode": "0",
    "saved_work_minutes": "60",
    "saved_break_seconds": "120",
    "saved_break_confirm": "1",
    "daily_goal": "8",
    "reminders": "[]",
    "sound_enabled": "1",
    "break_detect_sound": "0",
    "break_position": "menu_window",
    "break_confirm": "1",
    "alert_sound": "Glass",
    "alert_sound_repeat_count": "1",
    "break_detect_sound_name": "Tink",
    "language": "system",
    "appearance": "system",
    "quiet_hours": "[]",
    "work_days": "[2,3,4,5,6]",
    "onboarding_completed": "0",
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    date TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_records_date ON records(date);
CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    work_start TEXT NOT NULL,
    work_end TEXT,
    work_minutes INTEGER NOT NULL,
    break_start TEXT,
    break_end TEXT,
    break_minutes INTEGER NOT NULL,
    break_actual_seconds INTEGER,
    skipped INTEGER NOT NULL DEFAULT 0,
    daily_goal INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(date);
CREATE TABLE IF NOT EXISTS config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""

TIMER_KEYS = ("timer_phase", "timer_target_time", "timer_paused_remaining", "timer_save_date")


def default_path():
    return os.path.join(os.path.expanduser("~"), ".health-tick", "data.db")


def iso(dt):
    """UTC、秒精度、Z 結尾，等同 Swift ISO8601DateFormatter 預設輸出。"""
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s):
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


class Database:
    def __init__(self, path=None, clock=None):
        """clock：回傳「現在」(aware datetime) 的函式，測試用。"""
        self.path = path or default_path()
        self._clock = clock or (lambda: datetime.now().astimezone())
        d = os.path.dirname(self.path)
        if d:
            os.makedirs(d, exist_ok=True)
        self._db = sqlite3.connect(self.path)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA busy_timeout=3000")
        self._create_tables()

    def close(self):
        self._db.close()

    def _now(self):
        return iso(self._clock())

    def today(self):
        return self._clock().astimezone().strftime("%Y-%m-%d")

    def _create_tables(self):
        with self._db:
            self._db.executescript(SCHEMA)
            self._db.executemany("INSERT OR IGNORE INTO config (key, value) VALUES (?, ?)",
                                 DEFAULT_CONFIG.items())

    # ---- config ----
    def get_config(self, key, default=None):
        r = self._db.execute("SELECT value FROM config WHERE key = ?", (key,)).fetchone()
        return r["value"] if r else default

    def set_config(self, key, value):
        with self._db:
            self._db.execute("INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)", (key, str(value)))

    def all_config(self):
        return {r["key"]: r["value"] for r in self._db.execute("SELECT key, value FROM config")}

    def load_flag(self, key):
        return self.get_config(key) == "1"

    def save_flag(self, key, value):
        self.set_config(key, "1" if value else "0")

    def is_onboarding_completed(self):
        return self.load_flag("onboarding_completed")

    # ---- records ----
    def add_record(self, for_date=None):
        with self._db:
            self._db.execute("INSERT INTO records (timestamp, date) VALUES (?, ?)",
                             (self._now(), for_date or self.today()))

    def count_for_date(self, d):
        return self._db.execute("SELECT COUNT(*) FROM records WHERE date = ?", (d,)).fetchone()[0]

    def today_count(self):
        return self.count_for_date(self.today())

    # ---- sessions ----
    def start_session(self, work_minutes, break_seconds, daily_goal):
        with self._db:
            cur = self._db.execute(
                "INSERT INTO sessions (date, work_start, work_minutes, break_minutes, daily_goal) "
                "VALUES (?, ?, ?, ?, ?)",
                (self.today(), self._now(), work_minutes, max(1, break_seconds // 60), daily_goal))
        return cur.lastrowid

    def end_work(self, session_id):
        with self._db:
            self._db.execute("UPDATE sessions SET work_end = ? WHERE id = ?", (self._now(), session_id))

    def start_break(self, session_id):
        with self._db:
            self._db.execute("UPDATE sessions SET break_start = ? WHERE id = ?", (self._now(), session_id))

    def end_break(self, session_id, actual_seconds=None, skipped=False):
        with self._db:
            self._db.execute(
                "UPDATE sessions SET break_end = ?, break_actual_seconds = ?, skipped = ? WHERE id = ?",
                (self._now(), actual_seconds, 1 if skipped else 0, session_id))

    def close_orphan_sessions(self, before_date):
        """前幾天未結束的 session：work_end = work_start（工作分鐘為 0）。"""
        with self._db:
            self._db.execute("UPDATE sessions SET work_end = work_start WHERE date < ? AND work_end IS NULL",
                             (before_date,))

    def close_today_orphan_sessions(self):
        with self._db:
            self._db.execute("UPDATE sessions SET work_end = ? WHERE date = ? AND work_end IS NULL",
                             (self._now(), self.today()))

    def get_session(self, session_id):
        r = self._db.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        return dict(r) if r else None

    def today_skip_count(self):
        return self._db.execute("SELECT COUNT(*) FROM sessions WHERE date = ? AND skipped = 1",
                                (self.today(),)).fetchone()[0]

    # ---- timer state ----
    def save_timer_state(self, phase, target_time=None, paused_remaining=None):
        self.set_config("timer_phase", phase)
        self.set_config("timer_target_time", iso(target_time) if target_time else "")
        self.set_config("timer_paused_remaining", "" if paused_remaining is None else paused_remaining)
        self.set_config("timer_save_date", self.today())

    def load_timer_state(self):
        phase = self.get_config("timer_phase", "")
        t = self.get_config("timer_target_time", "")
        p = self.get_config("timer_paused_remaining", "")
        return phase, (parse_iso(t) if t else None), (int(p) if p else None)

    def clear_timer_state(self):
        with self._db:
            self._db.execute("DELETE FROM config WHERE key IN (?, ?, ?, ?)", TIMER_KEYS)
