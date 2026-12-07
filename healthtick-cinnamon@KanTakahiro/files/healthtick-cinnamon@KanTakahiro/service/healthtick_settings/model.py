"""設定視窗的資料模型（純邏輯，不依賴 GTK，可單元測試）。

欄位範圍與上游 Database.configRanges 一致；值一律以字串存入 config 表。
"""
import json

from healthtick_service.i18n import LANGUAGES, SYSTEM, _

DEFAULT_HOTKEY = "<Super>Return"
HOTKEY_KEY = "quick_confirm_hotkey"   # 上游沒有的鍵（macOS 版用自己的快捷鍵機制）；空字串代表停用

# key -> (min, max, default)
RANGES = {
    "work_minutes": (1, 120, 60),
    "break_seconds": (20, 900, 120),
    "daily_goal": (1, 20, 8),
    "long_break_interval": (2, 8, 4),
    "long_break_seconds": (300, 1800, 900),
    "pre_break_notice_seconds": (0, 3600, 60),
    "pre_break_notice_long_seconds": (0, 3600, 120),
}
FLAGS = {  # key -> default
    "break_confirm": True,
    "auto_pause_on_goal": False,
    "long_break_enabled": False,
    "pre_break_notice_enabled": False,
}
POSITIONS = [
    ("menu_window", _("Panel popup menu (default)")),
    ("top_right", _("Top-right card")),
    ("top_left", _("Top-left card")),
    ("center", _("Center-of-screen card")),
    ("fullscreen", _("Fullscreen (blocks all keyboard and mouse input)")),
]
DEFAULT_POSITION = "menu_window"
DEFAULT_REMINDERS = [_("Get up and move around"), _("Look into the distance and rest your eyes"),
                     _("Drink some water and stretch your neck and shoulders")]


def clamp_int(key, raw):
    lo, hi, default = RANGES[key]
    try:
        n = int(raw)
    except (TypeError, ValueError):
        n = default
    return min(max(n, lo), hi)


def read_flag(cfg, key, default=None):
    v = cfg.get(key)
    return (FLAGS.get(key, False) if default is None else default) if v is None else v == "1"


def read_position(cfg):
    p = cfg.get("break_position", "")
    if p not in dict(POSITIONS):
        return DEFAULT_POSITION
    return p


LANGUAGE_KEY = "ui_language"   # 上游沒有的鍵；值：system、en、zh_TW、zh_CN、ja


def read_language(cfg):
    v = cfg.get(LANGUAGE_KEY, SYSTEM)
    return v if v == SYSTEM or v in dict(LANGUAGES) else SYSTEM


PROJECT_URL = "https://gitlab.com/KanTakahiro/health-tick-cinnamon"
ISSUES_URL = PROJECT_URL + "/-/issues"
UPSTREAM_URL = "https://github.com/lifedever/health-tick-release"


def read_version(metadata_path):
    """從 applet 的 metadata.json 讀版本；讀不到回傳空字串（About 頁就不顯示版本）。"""
    try:
        with open(metadata_path, encoding="utf-8") as f:
            v = json.load(f).get("version", "")
        return v if isinstance(v, str) else ""
    except (OSError, ValueError, AttributeError):
        return ""


def read_hotkey(cfg):
    return cfg.get(HOTKEY_KEY, DEFAULT_HOTKEY)


def parse_reminders(raw):
    """config 的 JSON 字串 -> 清單；空或壞掉時回傳空清單（視窗顯示空白，套用預設由 applet 負責）。"""
    try:
        v = json.loads(raw or "[]")
    except ValueError:
        return []
    return [s for s in v if isinstance(s, str)] if isinstance(v, list) else []


def serialize_reminders(text):
    """多行文字 -> JSON 字串；去除空白行與前後空白。"""
    return json.dumps([ln.strip() for ln in text.splitlines() if ln.strip()], ensure_ascii=False)


def is_valid_hotkey(accel):
    """全域熱鍵至少要有一個修飾鍵，避免攔截一般打字；空字串代表停用。"""
    return accel == "" or accel.startswith("<")


# ---------- 統計視窗 ----------
def heat_cells(dates):
    """30 天熱圖的格位：欄＝週、列＝星期（週一在上）。回傳 [(欄, 列)]，與 dates 一一對應；欄數 = 最大欄 + 1。"""
    from datetime import date as _d
    if not dates:
        return []
    first = _d.fromisoformat(dates[0])
    offset = first.weekday()
    return [((offset + i) // 7, (offset + i) % 7) for i in range(len(dates))]


def heat_ratio(value, goal):
    """打卡次數相對目標的比例（上限 1）；目標 <= 0 時有打卡即視為達標。"""
    if value <= 0:
        return 0.0
    return 1.0 if goal <= 0 else min(value / goal, 1.0)


def heat_level(ratio):
    """對應上游四階：0、<0.5、<1、達標。回傳 0..3。"""
    if ratio <= 0:
        return 0
    return 1 if ratio < 0.5 else 2 if ratio < 1.0 else 3


def percent(done, total):
    return round(100 * done / total) if total else 0


# ---------- 工作時間／安靜時段 ----------
import uuid  # noqa: E402

WEEKDAY_ORDER = [(2, _("Mon")), (3, _("Tue")), (4, _("Wed")), (5, _("Thu")), (6, _("Fri")), (7, _("Sat")), (1, _("Sun"))]   # Calendar.weekday：1=週日
DEFAULT_WORK_DAYS = [2, 3, 4, 5, 6]


def parse_hm(s, default=(9, 0)):
    try:
        h, m = str(s).split(":")
        h, m = int(h), int(m)
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h, m
    except ValueError:
        pass
    return default


def format_hm(h, m):
    return f"{int(h):02d}:{int(m):02d}"


def parse_work_days(raw):
    try:
        v = json.loads(raw) if raw else DEFAULT_WORK_DAYS
    except ValueError:
        return list(DEFAULT_WORK_DAYS)
    if not isinstance(v, list):
        return list(DEFAULT_WORK_DAYS)
    return sorted({d for d in v if isinstance(d, int) and 1 <= d <= 7})


def serialize_work_days(days):
    return json.dumps(sorted({d for d in days if 1 <= d <= 7}))


def parse_quiet_periods(raw):
    """-> [{id, start, end, weekdays:[...]}]；壞資料略過。weekdays 空＝每天。"""
    try:
        v = json.loads(raw) if raw else []
    except ValueError:
        return []
    out = []
    for p in v if isinstance(v, list) else []:
        if not isinstance(p, dict) or not isinstance(p.get("start"), str) or not isinstance(p.get("end"), str):
            continue
        days = p.get("weekdays")
        out.append({"id": p.get("id") or str(uuid.uuid4()).upper(), "start": p["start"], "end": p["end"],
                    "weekdays": sorted({d for d in days if isinstance(d, int) and 1 <= d <= 7}) if isinstance(days, list) else []})
    return out


def serialize_quiet_periods(periods):
    """與上游 Codable 相容：weekdays 為空時省略該欄位（nil＝每天）。"""
    out = []
    for p in periods:
        item = {"id": p["id"], "start": p["start"], "end": p["end"]}
        if p.get("weekdays"):
            item["weekdays"] = sorted(p["weekdays"])
        out.append(item)
    return json.dumps(out, ensure_ascii=False)


def new_quiet_period():
    return {"id": str(uuid.uuid4()).upper(), "start": "12:00", "end": "13:00", "weekdays": []}
