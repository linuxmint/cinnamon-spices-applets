#!/usr/bin/env python3
"""
Helper process for the AI Search Box Cinnamon applet.

Reads one JSON request from stdin and writes newline-delimited JSON events to
stdout.  It is intentionally stateless: the applet spawns it per request and
kills it to cancel long-running work (streaming answers, web searches).
"""

import ast
import base64
import collections
import configparser
import datetime
import hashlib
import json
import math
import operator
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from html.parser import HTMLParser
from zoneinfo import ZoneInfo

DEFAULT_OLLAMA = "http://127.0.0.1:11434"
DEFAULT_EXCLUDES = [
    ".cache", ".git", "node_modules", ".local/share/Trash", ".local/share/flatpak",
    ".var", "venv", ".venv", "__pycache__", ".Trash-1000", "$RECYCLE.BIN",
    ".dtrash", "System Volume Information",
]
SYSTEM_ASSET_ROOTS = [
    "/usr/share/backgrounds/linuxmint",
    "/usr/share/backgrounds/linuxmint-wallpapers",
    "/usr/share/backgrounds",
    "/usr/share/themes",
    "/usr/share/icons",
]
SYSTEM_EXCLUDE_PREFIXES = [
    "/proc", "/sys", "/dev", "/run", "/tmp", "/boot", "/lost+found",
    "/var/cache", "/var/lib/docker", "/var/lib/containers", "/var/lib/snapd",
    "/snap", "/timeshift", "/var/lib/timeshift",
]
SYSTEM_EXCLUDE_SUBSTRINGS = (
    "/timeshift/snapshots/", "/.cache/", "/lost+found/",
)
DEFAULT_SYSTEM_PROMPT = (
    "You are a concise desktop assistant in the user's Cinnamon panel. Answer in the user's "
    "language. Use the provided read-only tools only when needed for local apps, files, "
    "current time, weather, calendar, holidays, moon phase, or local system status. For "
    "Linux Mint, Cinnamon, or Windows-switcher help, use included built-in help or "
    "search_mint_help when available. When an answer involves an app, file, or folder, use "
    "suggest_open when available to offer a clickable Open button; suggest_open never opens "
    "anything itself. Never invent tools, output tool calls as plain text, or claim you "
    "opened or searched something unless a tool did. If no tool is needed, answer directly. "
    "Be brief unless detail is needed."
)
WEB_SUMMARY_SYSTEM = (
    "You are a helpful assistant. Answer the user's question using ONLY the web search "
    "results and page excerpts provided below; do not use outside knowledge. Cite the "
    "sources inline with bracketed numbers matching the numbered sources, for example "
    "[1] or [2], after every factual sentence. Never invent facts or URLs. If the "
    "excerpts do not contain enough information to answer, reply exactly: 'The sources "
    "do not answer this question.' Be concise."
)
UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0.0.0 Safari/537.36"
)
HISTORY_LIMIT = 6
HISTORY_CHARS = 1200


class HelperError(Exception):
    def __init__(self, message, fallback=None):
        super().__init__(message)
        self.fallback = fallback


def emit(obj):
    try:
        sys.stdout.write(json.dumps(obj, ensure_ascii=True) + "\n")
        sys.stdout.flush()
    except (BrokenPipeError, OSError):
        # The applet cancelled the request and closed the pipe.
        raise SystemExit(0)


def clean_text(text):
    return re.sub(r"\s+", " ", text or "").strip()


def home_dir():
    return os.path.expanduser("~")


# ---------------------------------------------------------------------------
# Paths and configuration
# ---------------------------------------------------------------------------

def parse_list(value):
    if value is None:
        return []
    if isinstance(value, str):
        return [x.strip() for x in re.split(r"[,\n]", value) if x.strip()]
    return [str(x).strip() for x in value if str(x).strip()]


def parse_roots(payload):
    raw = parse_list(payload.get("roots"))
    if not raw:
        raw = [home_dir()]
    roots = []
    for item in raw:
        item = os.path.expandvars(os.path.expanduser(item))
        if not os.path.isabs(item):
            item = os.path.join(home_dir(), item)
        item = os.path.abspath(item)
        if item not in roots and os.path.isdir(item):
            roots.append(item)
    if not roots:
        roots = [home_dir()]
    return roots


def parse_excludes(payload):
    raw = parse_list(payload.get("excludes"))
    if not raw:
        raw = list(DEFAULT_EXCLUDES)
    return raw


def is_under_roots(path, roots):
    for root in roots:
        if path == root:
            return True
        prefix = root if root.endswith(os.sep) else root + os.sep
        if path.startswith(prefix):
            return True
    return False


def is_system_excluded(path):
    path = os.path.abspath(path or "")
    for prefix in SYSTEM_EXCLUDE_PREFIXES:
        if path == prefix or path.startswith(prefix + os.sep):
            return True
    for needle in SYSTEM_EXCLUDE_SUBSTRINGS:
        if needle in path + os.sep:
            return True
    return False


def name_search_roots(payload):
    """Return (user_roots, name_roots, whole_system_search_enabled)."""
    user_roots = parse_roots(payload)
    roots = list(user_roots)
    scope = payload.get("scope")
    if scope not in ("home", "mint", "system"):
        scope = "system" if payload.get("system", True) else "home"
    if scope in ("mint", "system"):
        # Prefer the system locate index when it covers "/". It is fast and
        # already omits virtual filesystems and /tmp. If locate is missing or
        # has no root coverage, still make Mint asset folders searchable with a
        # bounded find rather than scanning the whole filesystem recursively.
        if scope == "system" and root_in_locate_db("/"):
            if "/" not in roots:
                roots.append("/")
        # Always include Mint asset roots as explicit roots too, so they still
        # work when a custom/small locate database does not cover them.
        for asset in SYSTEM_ASSET_ROOTS:
            if os.path.isdir(asset) and asset not in roots and not is_under_roots(asset, user_roots):
                roots.append(asset)
    return user_roots, roots, scope == "system" and "/" in roots


def is_excluded(path, roots, excludes):
    parts = [p for p in path.split(os.sep) if p]
    for ex in excludes:
        ex = ex.strip().strip("/")
        if not ex:
            continue
        if "/" in ex:
            for root in roots:
                full = os.path.join(root, ex)
                if path == full or path.startswith(full + os.sep):
                    return True
            # Also match the tail anywhere below a root
            tail = os.sep + ex + os.sep
            if tail in path + os.sep:
                return True
        else:
            if ex in parts:
                return True
    return False


def shorten_home(path):
    home = home_dir()
    if path == home:
        return "~"
    if path.startswith(home + os.sep):
        return "~" + path[len(home):]
    return path


# ---------------------------------------------------------------------------
# Calculator
# ---------------------------------------------------------------------------

_CALC_FUNCS = {
    "sqrt": math.sqrt, "sin": math.sin, "cos": math.cos, "tan": math.tan,
    "asin": math.asin, "acos": math.acos, "atan": math.atan,
    "log": math.log10, "ln": math.log, "abs": abs, "round": round,
    "floor": math.floor, "ceil": math.ceil, "min": min, "max": max,
}
_CALC_CONSTS = {"pi": math.pi, "e": math.e}

_CALC_BINOPS = {
    ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
    ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod, ast.Pow: operator.pow,
}
_CALC_UNARY = {ast.UAdd: operator.pos, ast.USub: operator.neg}


def _eval_node(node):
    if isinstance(node, ast.Expression):
        return _eval_node(node.body)
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.BinOp) and type(node.op) in _CALC_BINOPS:
        left = _eval_node(node.left)
        right = _eval_node(node.right)
        if isinstance(node.op, ast.Pow) and abs(right) > 1000:
            raise ValueError("exponent too large")
        result = _CALC_BINOPS[type(node.op)](left, right)
        if isinstance(result, complex) or abs(result) > 1e100:
            raise ValueError("result too large")
        return result
    if isinstance(node, ast.UnaryOp) and type(node.op) in _CALC_UNARY:
        return _CALC_UNARY[type(node.op)](_eval_node(node.operand))
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
        name = node.func.id
        if name not in _CALC_FUNCS or node.keywords:
            raise ValueError("unknown function")
        args = [_eval_node(a) for a in node.args]
        if len(args) > 4:
            raise ValueError("too many arguments")
        return _CALC_FUNCS[name](*args)
    if isinstance(node, ast.Name) and node.id in _CALC_CONSTS:
        return _CALC_CONSTS[node.id]
    raise ValueError("not a math expression")


def safe_calc(expr):
    original = (expr or "").strip()
    if not original or len(original) > 140:
        return None
    s = original.rstrip("=").strip()
    s = s.replace("×", "*").replace("÷", "/").replace("−", "-").replace("^", "**")
    if not re.fullmatch(r"[0-9a-zA-Z_+\-*/().,%\s]+", s):
        return None
    if not re.search(r"\d", s):
        return None
    has_op = bool(re.search(r"[+\-*/%]", s.replace("**", "*"))) or bool(
        re.search(r"\b(sqrt|sin|cos|tan|asin|acos|atan|log|ln|abs|round|floor|ceil|min|max|pi|e)\b", s)
    )
    if not has_op:
        return None
    # Allow a trailing percent sign as "x/100" only when it is at the end.
    s = re.sub(r"(\d+(?:\.\d+)?)\s*%$", r"(\1/100)", s)
    try:
        tree = ast.parse(s, mode="eval")
        value = _eval_node(tree)
    except Exception:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        if abs(value - round(value)) < 1e-9 and abs(value) < 1e15:
            value = int(round(value))
    if isinstance(value, int):
        return str(value)
    return format(value, ".10g")


_LENGTH_UNITS = {
    "mm": ("length", 0.001), "millimeter": ("length", 0.001), "millimeters": ("length", 0.001),
    "cm": ("length", 0.01), "centimeter": ("length", 0.01), "centimeters": ("length", 0.01),
    "m": ("length", 1.0), "meter": ("length", 1.0), "meters": ("length", 1.0),
    "km": ("length", 1000.0), "kilometer": ("length", 1000.0), "kilometers": ("length", 1000.0),
    "in": ("length", 0.0254), "inch": ("length", 0.0254), "inches": ("length", 0.0254),
    "ft": ("length", 0.3048), "foot": ("length", 0.3048), "feet": ("length", 0.3048),
    "yd": ("length", 0.9144), "yard": ("length", 0.9144), "yards": ("length", 0.9144),
    "mi": ("length", 1609.344), "mile": ("length", 1609.344), "miles": ("length", 1609.344),
    "nmi": ("length", 1852.0), "nautical mile": ("length", 1852.0),
    "mg": ("mass", 0.000001), "milligram": ("mass", 0.000001), "milligrams": ("mass", 0.000001),
    "g": ("mass", 0.001), "gram": ("mass", 0.001), "grams": ("mass", 0.001),
    "kg": ("mass", 1.0), "kilogram": ("mass", 1.0), "kilograms": ("mass", 1.0),
    "oz": ("mass", 0.028349523125), "ounce": ("mass", 0.028349523125), "ounces": ("mass", 0.028349523125),
    "lb": ("mass", 0.45359237), "lbs": ("mass", 0.45359237), "pound": ("mass", 0.45359237), "pounds": ("mass", 0.45359237),
    "stone": ("mass", 6.35029318), "st": ("mass", 6.35029318),
    "ml": ("volume", 0.001), "milliliter": ("volume", 0.001), "milliliters": ("volume", 0.001),
    "l": ("volume", 1.0), "liter": ("volume", 1.0), "liters": ("volume", 1.0),
    "litre": ("volume", 1.0), "litres": ("volume", 1.0),
    "tsp": ("volume", 0.00492892159375), "teaspoon": ("volume", 0.00492892159375), "teaspoons": ("volume", 0.00492892159375),
    "tbsp": ("volume", 0.01478676478125), "tablespoon": ("volume", 0.01478676478125), "tablespoons": ("volume", 0.01478676478125),
    "fl oz": ("volume", 0.0295735295625), "floz": ("volume", 0.0295735295625), "fluid ounce": ("volume", 0.0295735295625),
    "cup": ("volume", 0.2365882365), "cups": ("volume", 0.2365882365),
    "pint": ("volume", 0.473176473), "pints": ("volume", 0.473176473),
    "quart": ("volume", 0.946352946), "quarts": ("volume", 0.946352946),
    "gallon": ("volume", 3.785411784), "gallons": ("volume", 3.785411784),
    "gal": ("volume", 3.785411784),
    "m/s": ("speed", 1.0), "km/h": ("speed", 0.2777777778), "kph": ("speed", 0.2777777778),
    "mph": ("speed", 0.44704), "knot": ("speed", 0.5144444444), "knots": ("speed", 0.5144444444), "kn": ("speed", 0.5144444444),
    "b": ("data", 1.0), "byte": ("data", 1.0), "bytes": ("data", 1.0),
    "kb": ("data", 1000.0), "mb": ("data", 1000000.0), "gb": ("data", 1000000000.0), "tb": ("data", 1000000000000.0),
    "kib": ("data", 1024.0), "mib": ("data", 1048576.0), "gib": ("data", 1073741824.0), "tib": ("data", 1099511627776.0),
    "sec": ("duration", 1.0), "second": ("duration", 1.0), "seconds": ("duration", 1.0),
    "min": ("duration", 60.0), "minute": ("duration", 60.0), "minutes": ("duration", 60.0),
    "hour": ("duration", 3600.0), "hours": ("duration", 3600.0), "hr": ("duration", 3600.0), "hrs": ("duration", 3600.0),
    "day": ("duration", 86400.0), "days": ("duration", 86400.0),
    "week": ("duration", 604800.0), "weeks": ("duration", 604800.0),
}
_TEMP_UNITS = {
    "c": "c", "celsius": "c", "centigrade": "c", "°c": "c",
    "f": "f", "fahrenheit": "f", "°f": "f",
    "k": "k", "kelvin": "k",
}
_TZ_FIXED_OFFSETS = {
    "utc": 0, "gmt": 0, "z": 0,
    "est": -5, "edt": -4, "cst": -6, "cdt": -5,
    "mst": -7, "mdt": -6, "pst": -8, "pdt": -7,
    "akst": -9, "akdt": -8, "hst": -10,
    "cet": 1, "cest": 2, "eet": 2, "eest": 3,
    "ist": 5.5, "jst": 9, "aest": 10, "aedt": 11,
}


def _format_number(value):
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        if abs(value - round(value)) < 1e-9 and abs(value) < 1e15:
            value = int(round(value))
    if isinstance(value, int):
        return str(value)
    return format(value, ".10g")


def _normalize_unit(unit):
    u = (unit or "").strip().lower().replace("°", "").replace("º", "")
    u = re.sub(r"\s+", " ", u)
    if u in ("°c", "degc"):
        u = "c"
    if u in ("°f", "degf"):
        u = "f"
    return u


def _temp_to_c(value, unit):
    if unit == "c":
        return value
    if unit == "f":
        return (value - 32.0) * 5.0 / 9.0
    return value - 273.15


def _temp_from_c(value, unit):
    if unit == "c":
        return value
    if unit == "f":
        return value * 9.0 / 5.0 + 32.0
    return value + 273.15


def _parse_simple_date_token(text, today):
    t = text.strip().lower().strip(",.")
    if not t:
        return None
    if t in ("today", "now"):
        return today
    if t == "tomorrow":
        return today + datetime.timedelta(days=1)
    if t == "yesterday":
        return today - datetime.timedelta(days=1)
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", t):
        try:
            return datetime.date.fromisoformat(t)
        except ValueError:
            return None
    m = re.fullmatch(r"([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?", t)
    if m:
        month_name, day_s, year_s = m.groups()
        for fmt in ("%B %d %Y", "%b %d %Y"):
            try:
                probe = datetime.datetime.strptime(
                    "%s %s %s" % (month_name, day_s, year_s or str(today.year)),
                    fmt,
                )
                day = probe.date()
                if not year_s and day < today - datetime.timedelta(days=180):
                    day = day.replace(year=day.year + 1)
                return day
            except ValueError:
                pass
    digits = re.fullmatch(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?", t)
    if digits:
        month, day, year = digits.groups()
        if year:
            if len(year) == 2:
                year = "20" + year
            try:
                return datetime.date(int(year), int(month), int(day))
            except ValueError:
                return None
        try:
            result = datetime.date(today.year, int(month), int(day))
            if result < today - datetime.timedelta(days=180):
                result = result.replace(year=result.year + 1)
            return result
        except ValueError:
            return None
    return None


def _parse_tz(name):
    n = (name or "").strip().lower()
    if n in _TZ_FIXED_OFFSETS:
        return datetime.timezone(datetime.timedelta(hours=_TZ_FIXED_OFFSETS[n]), n.upper())
    try:
        from zoneinfo import ZoneInfoNotFoundError
        return ZoneInfo(name.strip())
    except Exception:
        return None


def safe_conversion(expr):
    original = (expr or "").strip()
    if not original or len(original) > 140:
        return None
    # "25% of 84"
    m = re.fullmatch(r"([-+]?\d+(?:\.\d+)?)\s*%\s*of\s*([-+]?\d+(?:\.\d+)?)", original, re.I)
    if m:
        pct, value = float(m.group(1)), float(m.group(2))
        return "%s%% of %s = %s" % (_format_number(pct), _format_number(value), _format_number(pct * value / 100.0))
    # Base conversions such as "0xff in decimal".
    m = re.fullmatch(r"0x([0-9a-f]+)\s+(?:in|to)\s+(?:decimal|base\s*10)", original, re.I)
    if m:
        return "0x%s = %d" % (m.group(1), int(m.group(1), 16))
    m = re.fullmatch(r"0b([01]+)\s+(?:in|to)\s+(?:decimal|base\s*10)", original, re.I)
    if m:
        return "0b%s = %d" % (m.group(1), int(m.group(1), 2))

    # Timezone conversion: "3pm EST in PST" / "15:30 UTC to America/New_York".
    m = re.fullmatch(
        r"(?:convert\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s+([A-Za-z0-9_+\-/]+)\s+(?:in|to)\s+([A-Za-z0-9_+\-/]+)",
        original,
        re.I,
    )
    if m and (m.group(2) or m.group(3)):
        hour = int(m.group(1))
        minute = int(m.group(2) or 0)
        meridiem = (m.group(3) or "").lower()
        if meridiem:
            if hour < 1 or hour > 12:
                return None
            hour = hour % 12 + (12 if meridiem == "pm" else 0)
        if hour > 23 or minute > 59:
            return None
        src = _parse_tz(m.group(4))
        dst = _parse_tz(m.group(5))
        if src and dst:
            now = datetime.datetime.now().astimezone()
            dt = datetime.datetime(now.year, now.month, now.day, hour, minute, tzinfo=src)
            converted = dt.astimezone(dst)
            return "%s %s = %s %s" % (
                dt.strftime("%-I:%M %p").strip(),
                m.group(4).strip().upper() if m.group(4).strip().lower() in _TZ_FIXED_OFFSETS else m.group(4).strip(),
                converted.strftime("%-I:%M %p").strip(),
                m.group(5).strip().upper() if m.group(5).strip().lower() in _TZ_FIXED_OFFSETS else m.group(5).strip(),
            )

    m = re.fullmatch(
        r"(?:convert\s+)?([-+]?\d+(?:\.\d+)?)\s*([a-zA-Z°/]+)\s+(?:in|to|=)\s+([a-zA-Z°/]+)",
        original,
        re.I,
    )
    if not m:
        return None
    value = float(m.group(1))
    src_raw, dst_raw = m.group(2), m.group(3)
    src = _normalize_unit(src_raw)
    dst = _normalize_unit(dst_raw)
    if src in _TEMP_UNITS and dst in _TEMP_UNITS:
        converted = _temp_from_c(_temp_to_c(value, _TEMP_UNITS[src]), _TEMP_UNITS[dst])
        label_src = ("°" + src.upper()) if _TEMP_UNITS[src] in ("c", "f") else "K"
        label_dst = ("°" + dst.upper()) if _TEMP_UNITS[dst] in ("c", "f") else "K"
        return "%s %s = %s %s" % (
            _format_number(value), label_src, _format_number(converted), label_dst,
        )
    if src in _LENGTH_UNITS and dst in _LENGTH_UNITS:
        cat_s, factor_s = _LENGTH_UNITS[src]
        cat_d, factor_d = _LENGTH_UNITS[dst]
        if cat_s == cat_d:
            converted = value * factor_s / factor_d
            out_src = src_raw.strip()
            out_dst = dst_raw.strip()
            return "%s %s = %s %s" % (
                _format_number(value), out_src, _format_number(converted), out_dst,
            )
    return None


def safe_date_math(expr):
    original = (expr or "").strip().lower()
    if not original or len(original) > 160:
        return None
    today = datetime.date.today()
    m = re.fullmatch(
        r"(?:how many\s+)?days?\s+between\s+(.+?)\s+(?:and|to)\s+(.+)",
        original,
    )
    if not m or not re.search(r"\d", original):
        return None
    start = _parse_simple_date_token(m.group(1), today)
    end = _parse_simple_date_token(m.group(2), today)
    if start and end:
        days = (end - start).days
        return "%s to %s = %d day%s" % (
            start.strftime("%b %d, %Y"), end.strftime("%b %d, %Y"),
            abs(days), "" if abs(days) == 1 else "s",
        )
    return None


def safe_local_result(expr):
    return safe_date_math(expr) or safe_conversion(expr) or safe_calc(expr)


# ---------------------------------------------------------------------------
# Installed applications
# ---------------------------------------------------------------------------

def application_dirs():
    dirs = []
    data_home = os.environ.get("XDG_DATA_HOME") or os.path.join(home_dir(), ".local", "share")
    dirs.append(os.path.join(data_home, "applications"))
    data_dirs = os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share"
    for d in data_dirs.split(":"):
        if d.strip():
            dirs.append(os.path.join(d.strip(), "applications"))
    dirs += [
        os.path.join(home_dir(), ".local/share/flatpak/exports/share/applications"),
        "/var/lib/flatpak/exports/share/applications",
        "/var/lib/snapd/desktop/applications",
    ]
    seen = set()
    result = []
    for d in dirs:
        d = os.path.abspath(os.path.expanduser(d))
        if d not in seen and os.path.isdir(d):
            seen.add(d)
            result.append(d)
    return result


def parse_desktop_file(path, desktop_id):
    cp = configparser.ConfigParser(interpolation=None, strict=False)
    cp.optionxform = str
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as fh:
            cp.read_file(fh)
    except Exception:
        return None
    if not cp.has_section("Desktop Entry"):
        return None
    d = dict(cp.items("Desktop Entry"))
    if (d.get("Type") or "").strip() != "Application":
        return None
    if (d.get("Hidden") or "").strip().lower() == "true":
        return None
    if (d.get("NoDisplay") or "").strip().lower() == "true":
        return None
    name = clean_text(d.get("Name"))
    if not name:
        return None
    try_exec = (d.get("TryExec") or "").strip()
    if try_exec:
        try_path = os.path.expanduser(try_exec)
        if not (os.path.isabs(try_path) and os.access(try_path, os.X_OK)) and not shutil.which(try_exec):
            return None
    return {
        "id": desktop_id,
        "name": name,
        "generic": clean_text(d.get("GenericName")),
        "comment": clean_text(d.get("Comment")),
        "keywords": clean_text(d.get("Keywords", "").replace(";", " ")),
        "icon": (d.get("Icon") or "").strip(),
        "path": path,
        "terminal": (d.get("Terminal") or "").strip().lower() == "true",
        "categories": clean_text(d.get("Categories", "").replace(";", " ")),
    }


def list_apps():
    apps = {}
    for directory in application_dirs():
        for dirpath, dirnames, filenames in os.walk(directory):
            dirnames.sort()
            for filename in sorted(filenames):
                if not filename.endswith(".desktop"):
                    continue
                full = os.path.join(dirpath, filename)
                rel = os.path.relpath(full, directory)
                desktop_id = rel[:-len(".desktop")].replace(os.sep, "-") + ".desktop"
                if desktop_id in apps:
                    continue
                app = parse_desktop_file(full, desktop_id)
                if app:
                    apps[desktop_id] = app
    return sorted(apps.values(), key=lambda a: a["name"].lower())


def filter_apps(apps, query):
    tokens = [t for t in (query or "").lower().split() if t]
    if not tokens:
        return []
    scored = []
    for app in apps:
        hay = " ".join([
            app.get("name", ""), app.get("generic", ""), app.get("comment", ""),
            app.get("keywords", ""), app.get("id", ""), app.get("categories", ""),
        ]).lower()
        name = app.get("name", "").lower()
        if not all(t in hay for t in tokens):
            continue
        score = 0
        if name == " ".join(tokens):
            score += 1000
        elif all(t in name for t in tokens):
            score += 600
        if name.startswith(tokens[0]):
            score += 300
        if name.startswith(tokens[0]) and len(tokens) > 1:
            score += 100
        score -= len(name) * 0.1
        scored.append((score, app))
    scored.sort(key=lambda item: (-item[0], item[1]["name"].lower()))
    return [a for _, a in scored]


# ---------------------------------------------------------------------------
# File search
# ---------------------------------------------------------------------------

def query_tokens(query):
    return [t for t in re.split(r"\s+", (query or "").lower().strip()) if t]


_INDEXED_ROOT_CACHE = {}


def root_in_locate_db(root, timeout=1.0):
    """Best-effort check whether the system locate database contains a root."""
    cached = _INDEXED_ROOT_CACHE.get(root)
    if cached is not None:
        return cached
    locate = shutil.which("locate")
    if not locate:
        _INDEXED_ROOT_CACHE[root] = False
        return False
    prefix = root.rstrip(os.sep) + os.sep
    indexed = False
    try:
        res = subprocess.run(
            [locate, "-i", "-w", "-l", "1", "--", prefix],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout,
        )
        indexed = res.returncode == 0 and bool(res.stdout.strip())
    except (subprocess.TimeoutExpired, OSError):
        indexed = False
    _INDEXED_ROOT_CACHE[root] = indexed
    return indexed


def unindexed_roots(roots):
    return [root for root in roots if not root_in_locate_db(root)]


def locate_key(query):
    tokens = query_tokens(query)
    if not tokens:
        return ""
    # plocate matches patterns; the longest token gives the smallest candidate set.
    key = max(tokens, key=lambda t: (len(t), -tokens.index(t)))
    return key.replace("[", "?").replace("*", "?").replace("?", "?")


def plocate_candidates(query, timeout=3.0):
    """Return candidate paths from the system locate database only."""
    key = locate_key(query)
    if not key:
        return []
    locate = shutil.which("locate")
    if not locate:
        return []
    cmd = [locate, "-i", "-0", "-b", "-l", "8000", "--", key]
    try:
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             timeout=timeout)
        if res.returncode == 0 and res.stdout:
            return [p for p in res.stdout.decode("utf-8", "replace").split("\0") if p]
    except (subprocess.TimeoutExpired, OSError):
        pass
    return []


def find_name_candidates(root, key, excludes, timeout=2.5, limit=4000):
    """Bounded breadth-first filename search for roots not in locate's DB.

    Breadth-first traversal checks top-level folders before descending into a
    huge media tree, so a very large external drive still yields useful matches
    within the short local-search budget.
    """
    if not key or not os.path.isdir(root):
        return []
    key_low = key.lower()
    exclude_names = set()
    for ex in excludes or []:
        ex = ex.strip().strip("/")
        if ex and "/" not in ex:
            exclude_names.add(ex)
    results = []
    queue = collections.deque([root])
    deadline = time.monotonic() + max(0.2, timeout)
    while queue and len(results) < limit and time.monotonic() < deadline:
        directory = queue.popleft()
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    if len(results) >= limit or time.monotonic() >= deadline:
                        break
                    try:
                        name_low = entry.name.lower()
                        if key_low in name_low:
                            results.append(entry.path)
                        if entry.name in exclude_names:
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            queue.append(entry.path)
                    except OSError:
                        continue
        except OSError:
            continue
    return results


def extra_file_candidates(query, roots, excludes, timeout=2.5):
    key = locate_key(query)
    if not key:
        return []
    paths = []
    for root in roots:
        paths.extend(find_name_candidates(root, key, excludes, timeout=timeout))
    return paths


_IMAGE_EXTS = {"png", "jpg", "jpeg", "webp", "bmp", "gif", "svg", "tif", "tiff", "avif", "heic"}
_DOC_EXTS = {"pdf", "doc", "docx", "odt", "rtf", "txt", "md", "xls", "xlsx", "ods", "csv", "ppt", "pptx", "odp", "epub"}
_EXTRACT_DOC_EXTS = {"pdf", "docx", "odt", "rtf", "pptx", "xlsx", "epub", "doc", "xls", "ppt"}
_AUDIO_EXTS = {"mp3", "flac", "wav", "ogg", "opus", "m4a", "aac", "wma"}
_VIDEO_EXTS = {"mp4", "mkv", "webm", "avi", "mov", "m4v", "wmv", "flv"}
_RECENT_FILES_CACHE = {"mtime": None, "map": {}}
_SKIP_FSTYPES = {
    "autofs", "binfmt_misc", "bpf", "cgroup", "cgroup2", "configfs", "debugfs",
    "devfs", "devpts", "devtmpfs", "efivarfs", "fusectl", "hugetlbfs", "mqueue",
    "nsfs", "overlay", "proc", "pstore", "ramfs", "rpc_pipefs", "securityfs",
    "squashfs", "sysfs", "tracefs", "tmpfs",
}
_GTK_BOOKMARK_CACHE = {"mtime": None, "paths": []}


def gtk_bookmark_paths():
    path = os.path.join(
        os.environ.get("XDG_CONFIG_HOME") or os.path.join(home_dir(), ".config"),
        "gtk-3.0", "bookmarks",
    )
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return []
    if _GTK_BOOKMARK_CACHE.get("mtime") == mtime:
        return _GTK_BOOKMARK_CACHE["paths"]
    paths = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                raw = line.strip().split(" ", 1)[0]
                if not raw:
                    continue
                if raw.startswith("file://"):
                    try:
                        local = urllib.parse.unquote(urllib.parse.urlparse(raw).path)
                    except Exception:
                        continue
                else:
                    local = os.path.expanduser(raw)
                local = os.path.abspath(local)
                if os.path.isdir(local) and local not in paths:
                    paths.append(local)
    except OSError:
        paths = []
    _GTK_BOOKMARK_CACHE["mtime"] = mtime
    _GTK_BOOKMARK_CACHE["paths"] = paths
    return paths


def recent_file_scores():
    """Map recently opened file paths to a 0-based recency rank."""
    path = os.path.join(
        os.environ.get("XDG_DATA_HOME") or os.path.join(home_dir(), ".local", "share"),
        "recently-used.xbel",
    )
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return {}
    if _RECENT_FILES_CACHE.get("mtime") == mtime:
        return _RECENT_FILES_CACHE["map"]
    entries = []
    try:
        tree = ET.parse(path)
        for elem in tree.getroot().iter():
            if not elem.tag.endswith("bookmark"):
                continue
            href = elem.attrib.get("href") or ""
            if not href.startswith("file://"):
                continue
            try:
                parsed = urllib.parse.urlparse(href)
                local = urllib.parse.unquote(parsed.path)
            except Exception:
                continue
            if not local:
                continue
            stamp = elem.attrib.get("modified") or elem.attrib.get("added") or ""
            entries.append((stamp, local))
    except Exception:
        entries = []
    entries.sort(key=lambda item: item[0], reverse=True)
    result = {}
    for idx, (_, local) in enumerate(entries):
        if local not in result:
            result[local] = idx
    _RECENT_FILES_CACHE["mtime"] = mtime
    _RECENT_FILES_CACHE["map"] = result
    return result


def _parse_modified_filter(value):
    text = (value or "").strip().lower()
    if not text:
        return None
    now = time.time()
    m = re.fullmatch(r"(\d+)\s*([smhdw])", text)
    if m:
        amount = int(m.group(1))
        unit = m.group(2)
        seconds = {
            "s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800,
        }[unit]
        return now - amount * seconds
    if text == "today":
        today = datetime.date.today()
        return datetime.datetime.combine(today, datetime.time.min).timestamp()
    if text == "yesterday":
        day = datetime.date.today() - datetime.timedelta(days=1)
        return datetime.datetime.combine(day, datetime.time.min).timestamp()
    try:
        day = datetime.date.fromisoformat(text)
        return datetime.datetime.combine(day, datetime.time.min).timestamp()
    except ValueError:
        pass
    for fmt in ("%m/%d/%Y", "%Y/%m/%d"):
        try:
            day = datetime.datetime.strptime(text, fmt).date()
            return datetime.datetime.combine(day, datetime.time.min).timestamp()
        except ValueError:
            continue
    return None


def parse_file_filters(query):
    """Extract ext:, in:, modified:, type:, size:, older:, recent, and bookmark filters."""
    tokens = (query or "").strip().split()
    remaining = []
    exts = []
    in_terms = []
    modified_after = None
    older_than = None
    type_filter = ""
    size_min = None
    size_max = None
    bookmark = False
    for token in tokens:
        low = token.lower()
        if low.startswith("ext:"):
            val = low[4:].lstrip(".")
            for item in val.split(","):
                item = item.strip().lstrip(".")
                if item and item not in exts:
                    exts.append(item)
            continue
        if low.startswith("in:"):
            val = token[3:].strip().strip("\"'")
            if val:
                in_terms.append(val.lower())
            continue
        if low.startswith("modified:"):
            cutoff = _parse_modified_filter(low[9:])
            if cutoff is not None:
                modified_after = cutoff
            continue
        if low.startswith("older:"):
            cutoff = _parse_modified_filter(low[6:])
            if cutoff is not None:
                older_than = cutoff
            continue
        if low == "recent":
            if modified_after is None:
                modified_after = time.time() - 7 * 86400
            continue
        if low == "bookmark":
            bookmark = True
            continue
        if low.startswith("size:"):
            m = re.fullmatch(
                r"(>=|<=|>|<)?\s*(\d+(?:\.\d+)?)\s*(b|k|kb|m|mb|g|gb|t|tb)?",
                low[5:].strip(),
            )
            if m:
                op = m.group(1) or ">="
                amount = float(m.group(2))
                unit = m.group(3) or "b"
                mult = {
                    "b": 1, "k": 1024, "kb": 1024,
                    "m": 1024 ** 2, "mb": 1024 ** 2,
                    "g": 1024 ** 3, "gb": 1024 ** 3,
                    "t": 1024 ** 4, "tb": 1024 ** 4,
                }.get(unit, 1)
                limit = amount * mult
                if op in (">", ">="):
                    size_min = limit
                    if op == ">":
                        size_min = limit + 1
                else:
                    size_max = limit
                    if op == "<":
                        size_max = max(0, limit - 1)
            continue
        if low.startswith("type:"):
            val = low[5:].strip().lower()
            if val in ("folder", "folders", "dir", "directory", "directories"):
                type_filter = "folder"
            elif val in ("file", "files"):
                type_filter = "file"
            elif val in ("image", "images", "photo", "photos"):
                type_filter = "image"
            elif val in ("doc", "docs", "document", "documents"):
                type_filter = "document"
            elif val in ("audio", "music"):
                type_filter = "audio"
            elif val in ("video", "videos", "movie", "movies"):
                type_filter = "video"
            continue
        remaining.append(token)
    filters = {
        "exts": exts,
        "in": in_terms,
        "modified_after": modified_after,
        "older_than": older_than,
        "type": type_filter,
        "size_min": size_min,
        "size_max": size_max,
        "bookmark": bookmark,
    }
    if not any(v is not None and v != [] and v != "" and v is not False for v in filters.values()):
        filters = {}
    return " ".join(remaining), filters


def matches_file_filters(path, is_dir, mtime, filters, size=None):
    if not filters:
        return True
    type_filter = filters.get("type") or ""
    if type_filter == "folder" and not is_dir:
        return False
    if type_filter == "file" and is_dir:
        return False
    if type_filter in ("image", "document", "audio", "video"):
        if is_dir:
            return False
        ext = os.path.splitext(path)[1].lstrip(".").lower()
        mapping = {
            "image": _IMAGE_EXTS,
            "document": _DOC_EXTS,
            "audio": _AUDIO_EXTS,
            "video": _VIDEO_EXTS,
        }
        if ext not in mapping[type_filter]:
            return False
    exts = filters.get("exts") or []
    if exts:
        ext = os.path.splitext(path)[1].lstrip(".").lower()
        if ext not in exts:
            return False
    in_terms = filters.get("in") or []
    if in_terms:
        low_path = path.lower().replace("\\", "/")
        if not all(term.replace("\\", "/") in low_path for term in in_terms):
            return False
    modified_after = filters.get("modified_after")
    if modified_after is not None:
        if mtime is None or mtime < modified_after:
            return False
    older_than = filters.get("older_than")
    if older_than is not None:
        if mtime is None or mtime > older_than:
            return False
    size_min = filters.get("size_min")
    size_max = filters.get("size_max")
    if size_min is not None or size_max is not None:
        if is_dir:
            return False
        if size is None:
            try:
                size = os.path.getsize(path)
            except OSError:
                return False
        if size_min is not None and size < size_min:
            return False
        if size_max is not None and size > size_max:
            return False
    if filters.get("bookmark"):
        marks = gtk_bookmark_paths()
        if not marks or not is_under_roots(path, marks):
            return False
    return True


def filter_content_results(results, filters):
    if not filters:
        return results
    out = []
    for item in results:
        path = item.get("path") or ""
        try:
            st = os.stat(path)
            mtime = st.st_mtime
            size = st.st_size
        except OSError:
            mtime = None
            size = None
        if matches_file_filters(path, False, mtime, filters, size=size):
            out.append(item)
    return out


def _xml_paragraphs(data, para_suffixes, text_suffix=None):
    if isinstance(para_suffixes, str):
        para_suffixes = (para_suffixes,)
    try:
        root = ET.fromstring(data)
    except Exception:
        return []
    paragraphs = []
    for elem in root.iter():
        if not any(elem.tag.endswith(suffix) for suffix in para_suffixes):
            continue
        if text_suffix:
            parts = [t.text for t in elem.iter() if t.tag.endswith(text_suffix) and t.text]
        else:
            parts = [t.strip() for t in elem.itertext() if t and t.strip()]
        text = clean_text(" ".join(parts))
        if text:
            paragraphs.append(text)
    return paragraphs


def _extract_zip_document_text(path, ext):
    try:
        if os.path.getsize(path) > 30 * 1024 * 1024:
            return ""
    except OSError:
        return ""
    try:
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
            if ext == "docx":
                if "word/document.xml" not in names:
                    return ""
                return "\n".join(_xml_paragraphs(zf.read("word/document.xml"), "}p", "}t"))
            if ext == "odt":
                if "content.xml" not in names:
                    return ""
                return "\n".join(_xml_paragraphs(zf.read("content.xml"), ("}p", "}h")))
            if ext == "pptx":
                slides = sorted(
                    [n for n in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)],
                    key=lambda n: int(re.search(r"(\d+)\.xml$", n).group(1)),
                )
                chunks = []
                for slide in slides:
                    try:
                        root = ET.fromstring(zf.read(slide))
                    except Exception:
                        continue
                    texts = [t.text for t in root.iter() if t.tag.endswith("}t") and t.text]
                    if texts:
                        chunks.append(clean_text(" ".join(texts)))
                return "\n".join(chunks)
            if ext == "xlsx":
                chunks = []
                for name in ["xl/sharedStrings.xml"] + sorted(n for n in names if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n)):
                    if name not in names:
                        continue
                    try:
                        root = ET.fromstring(zf.read(name))
                    except Exception:
                        continue
                    texts = [t.text for t in root.iter() if t.tag.endswith("}t") and t.text]
                    if texts:
                        chunks.append(" ".join(texts))
                return "\n".join(chunks)
    except Exception:
        return ""
    return ""


def _extract_rtf_text(path):
    try:
        if os.path.getsize(path) > 10 * 1024 * 1024:
            return ""
        with open(path, "rb") as fh:
            raw = fh.read().decode("latin-1", "replace")
    except OSError:
        return ""
    text = re.sub(r"\\par[d]?\b", "\n", raw)

    def _hex_char(match):
        try:
            return bytes.fromhex(match.group(1)).decode("cp1252", "ignore")
        except Exception:
            return ""

    text = re.sub(r"\\'([0-9a-fA-F]{2})", _hex_char, text)
    text = re.sub(r"\\[a-zA-Z]+(-?\d+)? ?", "", text)
    text = text.replace("{", "").replace("}", "").replace("\\", "")
    lines = [clean_text(line) for line in text.splitlines()]
    return "\n".join(line for line in lines if line)


class _HTMLTextExtractor(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_data(self, data):
        text = clean_text(data)
        if text:
            self.parts.append(text)


def _extract_epub_text(path):
    try:
        if os.path.getsize(path) > 60 * 1024 * 1024:
            return ""
        chunks = []
        with zipfile.ZipFile(path) as zf:
            names = [
                n for n in zf.namelist()
                if n.lower().endswith((".xhtml", ".html", ".htm"))
            ]
            names.sort()
            for name in names[:120]:
                try:
                    raw = zf.read(name)[:512 * 1024]
                except Exception:
                    continue
                try:
                    html = raw.decode("utf-8", "replace")
                except Exception:
                    continue
                parser = _HTMLTextExtractor()
                try:
                    parser.feed(html)
                except Exception:
                    continue
                text = clean_text(" ".join(parser.parts))
                if text:
                    chunks.append(text)
                if sum(len(c) for c in chunks) > 1500000:
                    break
        return "\n".join(chunks)
    except Exception:
        return ""


def _ocr_pdf_text(path, max_pages=2):
    tesseract = shutil.which("tesseract")
    pdftoppm = shutil.which("pdftoppm")
    if not tesseract or not pdftoppm:
        return ""
    tmp_dir = ""
    try:
        tmp_dir = tempfile.mkdtemp(prefix="ai-search-ocr-")
        prefix = os.path.join(tmp_dir, "page")
        subprocess.run(
            [pdftoppm, "-f", "1", "-l", str(max_pages), "-r", "150", "-png", path, prefix],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3.0,
        )
        texts = []
        for name in sorted(os.listdir(tmp_dir)):
            if not name.lower().endswith(".png"):
                continue
            res = subprocess.run(
                [tesseract, os.path.join(tmp_dir, name), "stdout"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=4.0,
            )
            if res.returncode == 0 and res.stdout:
                text = res.stdout.decode("utf-8", "replace").strip()
                if text:
                    texts.append(text)
        return "\f".join(texts)
    except Exception:
        return ""
    finally:
        if tmp_dir:
            shutil.rmtree(tmp_dir, ignore_errors=True)


def _extract_legacy_office_text(path, ext):
    tool = None
    if ext == "doc":
        tool = shutil.which("antiword") or shutil.which("catdoc")
    elif ext == "xls":
        tool = shutil.which("xls2csv") or shutil.which("catdoc")
    elif ext == "ppt":
        tool = shutil.which("catppt") or shutil.which("catdoc")
    if not tool:
        return ""
    try:
        res = subprocess.run(
            [tool, path],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=1.5,
        )
        if res.returncode == 0 and res.stdout:
            return res.stdout.decode("utf-8", "replace")
    except Exception:
        return ""
    return ""


def _document_cache_path(path, ext):
    try:
        st = os.stat(path)
    except OSError:
        return ""
    base = os.environ.get("XDG_CACHE_HOME") or os.path.join(home_dir(), ".cache")
    cache_dir = os.path.join(base, "ai-search-box@dale", "documents")
    key = hashlib.sha1(
        ("%s|%d|%d|%s" % (path, st.st_mtime_ns, st.st_size, ext)).encode("utf-8", "replace")
    ).hexdigest()
    return os.path.join(cache_dir, key + ".txt")


def _extract_document_text_uncached(path, ext):
    if ext in ("docx", "odt", "pptx", "xlsx"):
        return _extract_zip_document_text(path, ext)
    if ext == "epub":
        return _extract_epub_text(path)
    if ext in ("doc", "xls", "ppt"):
        return _extract_legacy_office_text(path, ext)
    if ext == "rtf":
        return _extract_rtf_text(path)
    if ext == "pdf":
        pdftotext = shutil.which("pdftotext")
        if not pdftotext:
            return ""
        try:
            if os.path.getsize(path) > 60 * 1024 * 1024:
                return ""
            res = subprocess.run(
                [pdftotext, "-layout", path, "-"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=1.5,
            )
            if res.returncode == 0 and res.stdout:
                text = res.stdout.decode("utf-8", "replace")
                if text.strip():
                    return text
        except Exception:
            pass
        return _ocr_pdf_text(path)
    return ""


def extract_document_text(path, ext):
    ext = (ext or "").lower().lstrip(".")
    if ext not in _EXTRACT_DOC_EXTS:
        return ""
    cache_path = _document_cache_path(path, ext)
    if cache_path:
        try:
            with open(cache_path, "r", encoding="utf-8", errors="replace") as fh:
                return fh.read()
        except OSError:
            pass
    text = _extract_document_text_uncached(path, ext)
    if len(text) > 2000000:
        text = text[:2000000]
    if cache_path and text:
        try:
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            fd, tmp_path = tempfile.mkstemp(prefix="doc-", dir=os.path.dirname(cache_path))
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    fh.write(text)
                os.replace(tmp_path, cache_path)
            except Exception:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
        except OSError:
            pass
    return text


def _document_matches(path, ext, tokens):
    text = extract_document_text(path, ext)
    if not text:
        return None
    pages = text.split("\f") if ext == "pdf" else [text]
    for page_idx, page_text in enumerate(pages, start=1):
        lines = page_text.splitlines()
        for line_idx, line in enumerate(lines, start=1):
            low = line.lower()
            if all(t in low for t in tokens):
                snippet = clean_text(line)[:240]
                if snippet:
                    return {
                        "line": snippet,
                        "line_no": line_idx,
                        "page": page_idx if ext == "pdf" else None,
                        "kind": ext.upper(),
                    }
    # Fallback: all query words may appear on different lines of the document.
    low_text = text.lower()
    if all(t in low_text for t in tokens):
        for line_idx, line in enumerate(text.splitlines(), start=1):
            low = line.lower()
            if any(t in low for t in tokens) and clean_text(line):
                return {
                    "line": clean_text(line)[:240],
                    "line_no": line_idx,
                    "page": 1 if ext == "pdf" else None,
                    "kind": ext.upper(),
                }
    return None


def search_document_contents(query, roots, excludes, max_results=5, timeout=2.5, filters=None):
    tokens = query_tokens(query)
    if not tokens:
        return []
    filters = filters or {}
    wanted = set(_EXTRACT_DOC_EXTS)
    if filters.get("exts"):
        wanted &= {e.lower() for e in filters["exts"]}
    if filters.get("type") == "image" or filters.get("type") == "folder":
        return []
    if not wanted:
        return []
    deadline = time.monotonic() + max(0.4, timeout)
    results = []
    seen = set()
    scanned = 0
    exclude_names = set()
    for ex in excludes or []:
        ex = ex.strip().strip("/")
        if ex and "/" not in ex:
            exclude_names.add(ex)
    for root in roots:
        if not root or not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            if time.monotonic() >= deadline or len(results) >= max_results:
                break
            dirnames[:] = [
                d for d in dirnames
                if d not in exclude_names and not is_excluded(os.path.join(dirpath, d), roots, excludes)
            ]
            for filename in sorted(filenames):
                if time.monotonic() >= deadline or len(results) >= max_results:
                    break
                ext = os.path.splitext(filename)[1].lstrip(".").lower()
                if ext not in wanted:
                    continue
                path = os.path.join(dirpath, filename)
                if is_excluded(path, roots, excludes):
                    continue
                try:
                    st = os.stat(path)
                    mtime = st.st_mtime
                    size = st.st_size
                except OSError:
                    continue
                if not matches_file_filters(path, False, mtime, filters, size=size):
                    continue
                scanned += 1
                if scanned > 120:
                    return results
                match = _document_matches(path, ext, tokens)
                if not match:
                    continue
                key = path
                if key in seen:
                    continue
                seen.add(key)
                results.append({
                    "path": path,
                    "name": os.path.basename(path),
                    "dir": os.path.dirname(path),
                    "line": match["line"],
                    "line_no": match["line_no"],
                    "page": match.get("page"),
                    "kind": match.get("kind") or ext.upper(),
                })
    return results


def rank_file_results(
    candidates, query, roots, excludes, max_results=10,
    preferred_roots=None, folders_only=False, system_search=False,
    filters=None, recent_files=None,
):
    tokens = query_tokens(query)
    if not tokens:
        return []
    q = " ".join(tokens)
    preferred_roots = preferred_roots or []
    scored = []
    seen = set()
    for path in candidates:
        if path in seen:
            continue
        seen.add(path)
        if not is_under_roots(path, roots):
            continue
        if is_excluded(path, roots, excludes):
            continue
        if system_search and is_system_excluded(path):
            continue
        low = path.lower()
        base = os.path.basename(path).lower()
        if not all(t in low for t in tokens):
            continue
        try:
            st = os.stat(path)
            is_dir = os.path.isdir(path)
        except OSError:
            continue
        if folders_only and not is_dir:
            continue
        size = None if is_dir else st.st_size
        mtime = st.st_mtime
        if not matches_file_filters(path, is_dir, mtime, filters, size=size):
            continue
        score = 0
        if base == q:
            score += 2000
        elif base.startswith(q):
            score += 1200
        elif q in base:
            score += 900
        if q in low and q not in base:
            score += 250
        for t in tokens:
            if t in base:
                score += 120
            if t in low:
                score += 40
        if is_dir:
            score += 450
        if preferred_roots and is_under_roots(path, preferred_roots):
            score += 450
        elif is_under_roots(path, SYSTEM_ASSET_ROOTS):
            score += 360
        elif system_search:
            score -= 120
        if recent_files is not None:
            recent_rank = recent_files.get(path)
            if recent_rank is not None:
                score += max(120, 320 - recent_rank * 3)
        if mtime:
            age_days = max(0.0, (time.time() - mtime) / 86400.0)
            if age_days < 30:
                score += (30.0 - age_days) * 0.6
        if base.startswith("."):
            score -= 80
        score -= min(low.count(os.sep), 20) * 4
        score -= min(len(base), 80) * 0.3
        scored.append((score, path, is_dir, size, mtime))
    scored.sort(key=lambda item: (-item[0], len(item[1]), item[1]))
    results = []
    for _, path, is_dir, size, mtime in scored:
        if len(results) >= max_results:
            break
        local_scope = bool(preferred_roots and is_under_roots(path, preferred_roots))
        results.append({
            "path": path,
            "name": os.path.basename(path) or path,
            "dir": os.path.dirname(path),
            "is_dir": bool(is_dir),
            "size": size,
            "mtime": mtime,
            "scope": "local" if local_scope else "system",
        })
    return results


def search_files_names(
    query, roots, excludes, max_results=10, extra_candidates=None,
    preferred_roots=None, folders_only=False, system_search=False,
    filters=None,
):
    tokens = query_tokens(query)
    if not tokens:
        return []
    candidates = plocate_candidates(query)
    if extra_candidates:
        candidates.extend(extra_candidates)
    return rank_file_results(
        candidates, query, roots, excludes, max_results,
        preferred_roots=preferred_roots, folders_only=folders_only,
        system_search=system_search, filters=filters,
        recent_files=recent_file_scores(),
    )


def search_file_contents(query, roots, excludes, max_results=5, timeout=2.5):
    """Search text file contents with bounded, literal grep."""
    tokens = query_tokens(query)
    if not tokens:
        return []
    # A single phrase for single words; longest token for multi-word queries.
    pattern = " ".join(tokens) if len(tokens) == 1 else max(tokens, key=len)
    if len(pattern) < 2:
        return []
    grep = shutil.which("grep")
    if not grep:
        return []
    exclude_names = set()
    for ex in excludes:
        ex = ex.strip().strip("/")
        if not ex:
            continue
        exclude_names.add(ex.split("/")[-1])
    grep_args = [grep, "-rInI", "-m", "1", "-F", "--exclude-dir=.*"]
    for name in sorted(exclude_names):
        grep_args += ["--exclude-dir=" + name]
    grep_args += ["--", pattern] + list(roots)
    timeout_bin = shutil.which("timeout")
    if timeout_bin:
        cmd = [timeout_bin, "-k", "1", str(timeout)] + grep_args
    else:
        cmd = grep_args
    results = []
    seen_paths = set()
    proc = None
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                text=True, encoding="utf-8", errors="replace")
        for line in proc.stdout:
            if len(results) >= max_results:
                break
            line = line.rstrip("\n")
            parts = line.split(":", 2)
            if len(parts) < 3:
                continue
            path, lineno, text = parts[0], parts[1], parts[2]
            if not os.path.isabs(path):
                continue
            if not is_under_roots(path, roots):
                continue
            if is_excluded(path, roots, excludes):
                continue
            if path in seen_paths:
                continue
            seen_paths.add(path)
            try:
                line_no = int(lineno)
            except ValueError:
                line_no = 0
            results.append({
                "path": path,
                "name": os.path.basename(path),
                "dir": os.path.dirname(path),
                "line": clean_text(text)[:240],
                "line_no": line_no,
            })
    except OSError:
        pass
    finally:
        if proc is not None:
            try:
                if proc.poll() is None:
                    proc.terminate()
            except OSError:
                pass
    return results


def handle_local(payload):
    query = (payload.get("query") or "").strip()
    mode = payload.get("mode") or "all"
    max_results = int(payload.get("max_results") or 10)
    max_results = max(1, min(max_results, 50))
    user_roots, name_roots, system_search = name_search_roots(payload)
    excludes = parse_excludes(payload)
    search_query, file_filters = parse_file_filters(query)
    folders_only = mode == "folders" or file_filters.get("type") == "folder"
    if not query:
        emit({"type": "done"})
        return
    if payload.get("calc", True) and mode == "all":
        result = safe_local_result(query)
        if result is not None:
            emit({"type": "calc", "query": query, "result": result})
    if mode in ("all", "files", "folders"):
        # Indexed roots answer instantly from plocate. External drives that are
        # not in the locate database are probed with a bounded find in parallel
        # with the content grep, and a second files event updates the list.
        files = search_files_names(
            search_query, name_roots, excludes, max_results,
            preferred_roots=user_roots, folders_only=folders_only,
            system_search=system_search, filters=file_filters,
        )
        emit({"type": "files", "results": files})
        missing_roots = unindexed_roots(name_roots)
        want_content = (
            not folders_only
            and mode != "folders"
            and not (file_filters.get("type") in ("folder", "image", "audio", "video"))
            and bool(payload.get("content", True))
            and len(search_query.strip()) >= 2
        )
        doc_exts = {e.lower() for e in (file_filters.get("exts") or [])}
        should_search_docs = want_content and (
            bool(doc_exts & _EXTRACT_DOC_EXTS)
            or file_filters.get("type") == "document"
        )
        if missing_roots or want_content or should_search_docs:
            if should_search_docs:
                emit({"type": "status", "text": "Searching inside documents…"})
                wants_pdf = "pdf" in doc_exts or file_filters.get("type") == "document"
                if wants_pdf and not shutil.which("pdftotext"):
                    emit({
                        "type": "notice",
                        "text": "PDF text search needs pdftotext (install poppler-utils).",
                    })
            with ThreadPoolExecutor(max_workers=3) as pool:
                find_future = None
                content_future = None
                doc_future = None
                if missing_roots and search_query.strip():
                    find_future = pool.submit(
                        extra_file_candidates, search_query, missing_roots, excludes, 2.5
                    )
                if want_content:
                    # File contents stay limited to the user's configured roots.
                    content_future = pool.submit(
                        search_file_contents, search_query, user_roots, excludes, 5, 2.5
                    )
                if should_search_docs:
                    doc_future = pool.submit(
                        search_document_contents, search_query, user_roots, excludes, 5, 2.5,
                        file_filters,
                    )
                if find_future is not None:
                    extra = find_future.result()
                    if extra:
                        merged = search_files_names(
                            search_query, name_roots, excludes, max_results,
                            extra_candidates=extra, preferred_roots=user_roots,
                            folders_only=folders_only, system_search=system_search,
                            filters=file_filters,
                        )
                        if [f["path"] for f in merged] != [f["path"] for f in files]:
                            emit({"type": "files", "results": merged})
                if content_future is not None or doc_future is not None:
                    content = content_future.result() if content_future is not None else []
                    if doc_future is not None:
                        content.extend(doc_future.result())
                    content = filter_content_results(content, file_filters)
                    deduped = []
                    seen_results = set()
                    for item in content:
                        key = (item.get("path"), item.get("line_no"), item.get("line"))
                        if key in seen_results:
                            continue
                        seen_results.add(key)
                        deduped.append(item)
                    emit({"type": "content", "results": deduped})
    emit({"type": "done"})


# ---------------------------------------------------------------------------
# Ollama
# ---------------------------------------------------------------------------

WMO_WEATHER_CODES = {
    0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Fog", 48: "Depositing rime fog",
    51: "Light drizzle", 53: "Moderate drizzle", 55: "Dense drizzle",
    56: "Light freezing drizzle", 57: "Dense freezing drizzle",
    61: "Slight rain", 63: "Moderate rain", 65: "Heavy rain",
    66: "Light freezing rain", 67: "Heavy freezing rain",
    71: "Slight snow", 73: "Moderate snow", 75: "Heavy snow", 77: "Snow grains",
    80: "Slight rain showers", 81: "Moderate rain showers", 82: "Violent rain showers",
    85: "Slight snow showers", 86: "Heavy snow showers",
    95: "Thunderstorm", 96: "Thunderstorm with slight hail", 99: "Thunderstorm with heavy hail",
}


def weather_description(code):
    try:
        return WMO_WEATHER_CODES.get(int(code), "Unknown conditions")
    except Exception:
        return "Unknown conditions"


def weather_temp(celsius):
    try:
        c = float(celsius)
    except Exception:
        return "unknown"
    return "%.1f °C (%.1f °F)" % (c, c * 9.0 / 5.0 + 32.0)


def weather_geocode(requests, location):
    resp = requests.get(
        "https://geocoding-api.open-meteo.com/v1/search",
        params={"name": location, "count": 1, "language": "en", "format": "json"},
        headers={"User-Agent": UA},
        timeout=8,
    )
    if resp.status_code != 200:
        raise HelperError("Weather location search failed (HTTP %s)." % resp.status_code)
    results = resp.json().get("results") or []
    if not results:
        raise HelperError("Could not find a location named '%s'." % location)
    place = results[0]
    label = ", ".join(part for part in [place.get("name"), place.get("admin1"), place.get("country")] if part)
    return place.get("latitude"), place.get("longitude"), label or location


def weather_detect_location(requests):
    endpoints = [
        ("https://ipwho.is/", "success"),
        ("https://ipapi.co/json/", None),
    ]
    last_error = None
    for url, success_key in endpoints:
        try:
            resp = requests.get(url, headers={"User-Agent": UA}, timeout=7)
            if resp.status_code != 200:
                last_error = HelperError("HTTP %s" % resp.status_code)
                continue
            data = resp.json()
            if success_key and not data.get(success_key):
                last_error = HelperError(str(data.get("message") or "location lookup failed"))
                continue
            lat = data.get("latitude")
            lon = data.get("longitude")
            if lat is None or lon is None:
                last_error = HelperError("location lookup returned no coordinates")
                continue
            label = ", ".join(part for part in [data.get("city"), data.get("region"), data.get("country")] if part)
            return lat, lon, label or "your location"
        except Exception as exc:
            last_error = exc
    raise HelperError(
        "Could not detect your location automatically (%s). Set Weather location in the applet settings."
        % last_error
    )


def weather_report(requests, location, configured_location=""):
    location = (location or configured_location or "").strip()
    if location:
        lat, lon, label = weather_geocode(requests, location)
    else:
        lat, lon, label = weather_detect_location(requests)
    params = {
        "latitude": lat,
        "longitude": lon,
        "current": (
            "temperature_2m,relative_humidity_2m,apparent_temperature,"
            "precipitation,weather_code,cloud_cover,wind_speed_10m"
        ),
        "daily": (
            "temperature_2m_max,temperature_2m_min,"
            "precipitation_probability_max,weather_code"
        ),
        "timezone": "auto",
        "forecast_days": 3,
        "temperature_unit": "celsius",
        "wind_speed_unit": "kmh",
    }
    resp = requests.get(
        "https://api.open-meteo.com/v1/forecast",
        params=params,
        headers={"User-Agent": UA},
        timeout=10,
    )
    if resp.status_code != 200:
        raise HelperError("Weather service returned HTTP %s." % resp.status_code)
    data = resp.json()
    current = data.get("current") or {}
    lines = [
        "Weather for %s (observation time %s):" % (label, current.get("time") or "unknown"),
        "- Conditions: %s" % weather_description(current.get("weather_code")),
        "- Temperature: %s; feels like %s" % (
            weather_temp(current.get("temperature_2m")),
            weather_temp(current.get("apparent_temperature")),
        ),
        "- Humidity: %s%%; cloud cover: %s%%; precipitation: %s mm" % (
            current.get("relative_humidity_2m", "unknown"),
            current.get("cloud_cover", "unknown"),
            current.get("precipitation", "unknown"),
        ),
        "- Wind: %s km/h" % current.get("wind_speed_10m", "unknown"),
    ]
    daily = data.get("daily") or {}
    dates = daily.get("time") or []
    for i, day in enumerate(dates[:3]):
        try:
            high = weather_temp((daily.get("temperature_2m_max") or [])[i])
            low = weather_temp((daily.get("temperature_2m_min") or [])[i])
            precip = (daily.get("precipitation_probability_max") or [])[i]
            code = (daily.get("weather_code") or [])[i]
            lines.append(
                "- %s: %s, high %s, low %s, precipitation chance %s%%"
                % (day, weather_description(code), high, low, precip)
            )
        except Exception:
            continue
    return "\n".join(lines)


def normalize_holiday_name(name):
    text = re.sub(r"[^a-z0-9]+", " ", str(name or "").lower()).strip()
    return text


def nth_weekday(year, month, weekday, n):
    first = datetime.date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return datetime.date(year, month, 1 + offset + 7 * (n - 1))


def last_weekday(year, month, weekday):
    if month == 12:
        last = datetime.date(year + 1, 1, 1) - datetime.timedelta(days=1)
    else:
        last = datetime.date(year, month + 1, 1) - datetime.timedelta(days=1)
    offset = (last.weekday() - weekday) % 7
    return last - datetime.timedelta(days=offset)


def easter_sunday(year):
    a = year % 19
    b = year // 100
    c = year % 100
    d = b // 4
    e = b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i = c // 4
    k = c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = ((h + l - 7 * m + 114) % 31) + 1
    return datetime.date(year, month, day)


FIXED_HOLIDAYS = {
    "new year": (1, 1), "new years day": (1, 1), "new year s day": (1, 1),
    "new years eve": (12, 31), "new year s eve": (12, 31),
    "valentines day": (2, 14), "valentine s day": (2, 14),
    "st patricks day": (3, 17), "saint patricks day": (3, 17),
    "groundhog day": (2, 2), "earth day": (4, 22), "flag day": (6, 14),
    "juneteenth": (6, 19), "independence day": (7, 4), "fourth of july": (7, 4),
    "july 4": (7, 4), "july 4th": (7, 4), "halloween": (10, 31),
    "veterans day": (11, 11), "christmas eve": (12, 24),
    "christmas": (12, 25), "christmas day": (12, 25),
}


def holiday_date(name, year):
    key = normalize_holiday_name(name)
    if key in FIXED_HOLIDAYS:
        month, day = FIXED_HOLIDAYS[key]
        return datetime.date(year, month, day), "fixed date"
    if key in ("mlk day", "martin luther king jr day", "martin luther king day"):
        return nth_weekday(year, 1, 0, 3), "third Monday in January"
    if key in ("presidents day", "president s day", "washington s birthday", "washington birthday"):
        return nth_weekday(year, 2, 0, 3), "third Monday in February"
    if key in ("mothers day", "mother s day"):
        return nth_weekday(year, 5, 6, 2), "second Sunday in May"
    if key in ("memorial day",):
        return last_weekday(year, 5, 0), "last Monday in May"
    if key in ("fathers day", "father s day"):
        return nth_weekday(year, 6, 6, 3), "third Sunday in June"
    if key in ("labor day",):
        return nth_weekday(year, 9, 0, 1), "first Monday in September"
    if key in ("columbus day", "indigenous peoples day"):
        return nth_weekday(year, 10, 0, 2), "second Monday in October"
    if key in ("thanksgiving", "thanksgiving day"):
        return nth_weekday(year, 11, 3, 4), "fourth Thursday in November"
    if key in ("easter", "easter sunday"):
        return easter_sunday(year), "Easter Sunday"
    if key in ("good friday",):
        return easter_sunday(year) - datetime.timedelta(days=2), "Friday before Easter"
    return None, None


HOLIDAY_SEARCH_TERMS = [
    "New Year's Day", "MLK Day", "Presidents' Day", "Valentine's Day",
    "St. Patrick's Day", "Earth Day", "Mother's Day", "Memorial Day",
    "Flag Day", "Father's Day", "Juneteenth", "Independence Day",
    "Labor Day", "Columbus Day / Indigenous Peoples' Day", "Halloween",
    "Veterans Day", "Thanksgiving", "Christmas Eve", "Christmas",
    "New Year's Eve", "Easter", "Good Friday", "Groundhog Day",
]


def holidays_in_year(year):
    found = []
    for term in HOLIDAY_SEARCH_TERMS:
        d, rule = holiday_date(term, year)
        if d:
            found.append((d, term))
    found.sort()
    return found


def parse_calendar_date(value):
    if value is None or str(value).strip() == "":
        return datetime.date.today(), True
    text = str(value).strip()
    try:
        return datetime.date.fromisoformat(text), False
    except ValueError:
        pass
    for fmt in ("%m/%d/%Y", "%B %d, %Y", "%b %d, %Y", "%B %d %Y", "%b %d %Y"):
        try:
            return datetime.datetime.strptime(text, fmt).date(), False
        except ValueError:
            continue
    raise HelperError("Could not understand the date '%s'. Use YYYY-MM-DD." % text)


def calendar_report(value):
    day, is_today = parse_calendar_date(value)
    today = datetime.date.today()
    lines = ["Date: %s" % day.strftime("%A, %B %d, %Y")]
    if is_today:
        lines.append("This is today's date.")
    else:
        days = (day - today).days
        if days > 0:
            lines.append("That is %d day%s from today (%s)." % (days, "" if days == 1 else "s", today.isoformat()))
        elif days < 0:
            lines.append("That was %d day%s ago (today is %s)." % (-days, "" if days == -1 else "s", today.isoformat()))
        else:
            lines.append("That is today (%s)." % today.isoformat())
    lines.append("Day of year: %d; ISO week: %d." % (day.timetuple().tm_yday, day.isocalendar()[1]))
    matches = [name for d, name in holidays_in_year(day.year) if d == day]
    if matches:
        lines.append("Recognized holiday: " + ", ".join(matches) + ".")
    return "\n".join(lines)


def local_datetime_report():
    now = datetime.datetime.now().astimezone()
    offset = now.strftime("%z")
    if len(offset) == 5:
        offset = offset[:3] + ":" + offset[3:]
    tz = now.tzname() or "local time"
    return (
        "Current local date and time: %s, %s. Timezone: %s (UTC%s)."
        % (now.strftime("%A, %B %d, %Y"), now.strftime("%I:%M:%S %p").lstrip("0"), tz, offset)
    )


def local_date_context():
    today = datetime.date.today()
    yesterday = today - datetime.timedelta(days=1)
    tomorrow = today + datetime.timedelta(days=1)
    return (
        "%s\nToday: %s (%s). Tomorrow: %s (%s). Yesterday: %s (%s). "
        "Use these local dates to answer questions about today, the current time, or simple dates."
        % (
            local_datetime_report(),
            today.isoformat(), today.strftime("%A"),
            tomorrow.isoformat(), tomorrow.strftime("%A"),
            yesterday.isoformat(), yesterday.strftime("%A"),
        )
    )


SYNODIC_MONTH_DAYS = 29.530588853
KNOWN_NEW_MOON_UTC = datetime.datetime(2000, 1, 6, 18, 14, tzinfo=datetime.timezone.utc)


def moon_phase_report(value):
    day, is_today = parse_calendar_date(value)
    local_tz = datetime.datetime.now().astimezone().tzinfo
    if is_today:
        local_dt = datetime.datetime.now().astimezone()
    else:
        local_dt = datetime.datetime(day.year, day.month, day.day, 21, 0, tzinfo=local_tz)
    utc_dt = local_dt.astimezone(datetime.timezone.utc)
    days = (utc_dt - KNOWN_NEW_MOON_UTC).total_seconds() / 86400.0
    age = days % SYNODIC_MONTH_DAYS
    phase = age / SYNODIC_MONTH_DAYS
    illumination = (1.0 - math.cos(2.0 * math.pi * phase)) / 2.0 * 100.0
    if phase < 0.033 or phase >= 0.967:
        name = "New Moon"
    elif phase < 0.216:
        name = "Waxing Crescent"
    elif phase < 0.283:
        name = "First Quarter"
    elif phase < 0.466:
        name = "Waxing Gibbous"
    elif phase < 0.534:
        name = "Full Moon"
    elif phase < 0.716:
        name = "Waning Gibbous"
    elif phase < 0.783:
        name = "Last Quarter"
    else:
        name = "Waning Crescent"
    next_full = (SYNODIC_MONTH_DAYS / 2.0 - age) % SYNODIC_MONTH_DAYS
    next_new = (SYNODIC_MONTH_DAYS - age) % SYNODIC_MONTH_DAYS
    if next_new < 0.01:
        next_new = SYNODIC_MONTH_DAYS
    full_date = (local_dt + datetime.timedelta(days=next_full)).strftime("%B %d, %Y")
    new_date = (local_dt + datetime.timedelta(days=next_new)).strftime("%B %d, %Y")
    return (
        "Moon phase for %s: %s, approximately %.0f%% illuminated (lunar age %.1f days). "
        "Next full moon: around %s. Next new moon: around %s. Phase times are approximate."
        % (local_dt.strftime("%A, %B %d, %Y"), name, illumination, age, full_date, new_date)
    )



# ---------------------------------------------------------------------------
# Built-in Linux Mint help
# ---------------------------------------------------------------------------

_MINT_HELP_CACHE = None
_HELP_STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "could", "do", "does",
    "for", "from", "how", "i", "if", "in", "is", "it", "its", "me", "my", "of", "on",
    "or", "should", "so", "that", "the", "their", "them", "then", "there", "these",
    "this", "to", "use", "using", "want", "was", "we", "what", "when", "where", "which",
    "who", "why", "will", "with", "would", "you", "your", "please", "help", "mint",
}


def mint_help_topics():
    global _MINT_HELP_CACHE
    if _MINT_HELP_CACHE is not None:
        return _MINT_HELP_CACHE
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mint-help.json")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        topics = data.get("topics") if isinstance(data, dict) else data
        if not isinstance(topics, list):
            topics = []
        _MINT_HELP_CACHE = [t for t in topics if isinstance(t, dict) and t.get("title")]
    except Exception:
        _MINT_HELP_CACHE = []
    return _MINT_HELP_CACHE


def mint_help_words(text):
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    return [w for w in words if w not in _HELP_STOPWORDS and len(w) > 1]


def mint_help_ranked(query):
    topics = mint_help_topics()
    raw = clean_text(query)
    query_words = mint_help_words(raw)
    if not raw or not query_words or not topics:
        return []
    raw_l = raw.lower()
    scored = []
    for topic in topics:
        title = str(topic.get("title") or "")
        title_l = title.lower()
        title_words = set(mint_help_words(title))
        kw_list = topic.get("keywords") or []
        if isinstance(kw_list, str):
            kw_list = [kw_list]
        kw_l = " ".join(str(x) for x in kw_list).lower()
        kw_words = set(mint_help_words(kw_l))
        content_l = str(topic.get("content") or "").lower()
        id_l = str(topic.get("id") or "").replace("-", " ").lower()
        score = 0.0
        if raw_l and raw_l in title_l:
            score += 30.0
        if raw_l and raw_l in kw_l:
            score += 18.0
        if raw_l and raw_l in id_l:
            score += 10.0
        for word in query_words:
            if word in title_words:
                score += 7.0
            if word in kw_words:
                score += 5.0
            if word in id_l:
                score += 2.0
            if word in content_l:
                score += 1.25
        matched = sum(1 for w in set(query_words) if w in title_l or w in kw_l or w in content_l)
        if matched >= 2:
            score += matched * 1.5
        if score > 0:
            scored.append((score, title, topic))
    scored.sort(key=lambda item: (-item[0], item[1]))
    return scored


def search_mint_help(query, limit=3):
    topics = mint_help_topics()
    if not topics:
        return "The built-in Linux Mint help file is unavailable."
    raw = clean_text(query)
    if not raw:
        lines = ["Built-in Linux Mint help topics:"]
        for t in topics:
            lines.append("- %s" % t.get("title"))
        return "\n".join(lines)
    scored = mint_help_ranked(raw)
    if not scored:
        titles = ", ".join(str(t.get("title") or "") for t in topics[:12])
        return (
            "No built-in Linux Mint help topic matched '%s'. You can answer from general "
            "knowledge about Linux Mint and Cinnamon, and mention these available topics: %s."
            % (raw, titles)
        )
    parts = ["Built-in Linux Mint / Cinnamon help (offline):"]
    for score, title, topic in scored[:max(1, int(limit or 3))]:
        parts.append("\n## %s\n%s" % (title, str(topic.get("content") or "").strip()))
    return "\n".join(parts)


_HELP_INTENT_WORDS = {
    "how", "where", "open", "install", "uninstall", "remove", "use", "using", "change",
    "set", "make", "create", "fix", "restart", "switch", "connect", "print", "update",
    "upgrade", "backup", "configure", "setup", "why", "help", "troubleshoot", "mount",
    "format", "dual", "boot", "recover", "find", "access", "enable", "disable", "run",
    "play", "record", "copy", "move", "delete", "share", "pair", "scale", "resize",
    "rotate", "reload", "getting", "start", "stop", "turn",
}


def _is_simple_open_command(text):
    return bool(
        re.match(r"^(?:please\s+)?(?:open|launch|start|run)\b", text)
        and not re.search(r"\b(?:how|where|why|help|what|which|find|fix|change)\b", text)
    )


def mint_help_for_prompt(query):
    scored = mint_help_ranked(query)
    if not scored:
        return ""
    best_score, best_title, best_topic = scored[0]
    if best_score < 4.0:
        return ""
    raw_l = clean_text(query).lower()
    raw_words = set(re.findall(r"[a-z0-9]+", raw_l))
    help_intent = bool(raw_words & _HELP_INTENT_WORDS) or any(
        term in raw_l for term in ("linux mint", "cinnamon", "windows")
    )
    # Avoid injecting Mint help into direct time/date/moon questions unless the
    # user is actually asking how to change or use something.
    if not help_intent and best_score < 20.0:
        return ""
    fact_intents = query_tool_intents(raw_l) & {"time", "weather", "calendar", "holiday", "moon"}
    if (
        fact_intents
        and not help_intent
        and not any(term in raw_l for term in ("linux mint", "cinnamon", "windows"))
    ):
        return ""
    # Plain local file-search and open-app commands do not need the Mint
    # guide injected; that only wastes prompt tokens.
    if _is_simple_open_command(raw_l):
        return ""
    if (
        _FILE_WORD_RE.search(raw_l)
        and re.search(r"\b(?:where is|where are|find|locate|search for)\b", raw_l)
        and not any(term in raw_l for term in ("linux mint", "cinnamon", "windows", "how "))
        and not re.search(r"\b(?:help|guide|steps|manage|organize)\b", raw_l)
    ):
        return ""
    chosen = []
    for score, title, topic in scored[:2]:
        if score >= max(4.0, best_score * 0.55):
            chosen.append((title, topic))
    parts = [
        "Built-in Linux Mint / Cinnamon help is already retrieved below for this question. "
        "Use it directly for accurate concrete steps, do not merely tell the user to click "
        "an Open button, and do not call search_mint_help again:"
    ]
    for title, topic in chosen:
        parts.append("\n## %s\n%s" % (title, str(topic.get("content") or "").strip()))
    return "\n".join(parts)


# ---------------------------------------------------------------------------
# Opening apps/files on the user's behalf (offer a button; never auto-open)
# ---------------------------------------------------------------------------

APP_ALIASES = {
    "task manager": ["System Monitor", "task manager"],
    "taskmanager": ["System Monitor"],
    "file explorer": ["Files", "Nemo"],
    "windows explorer": ["Files", "Nemo"],
    "explorer": ["Files", "Nemo"],
    "control panel": ["System Settings"],
    "command prompt": ["Terminal"],
    "cmd": ["Terminal"],
    "powershell": ["Terminal"],
    "notepad": ["Text Editor"],
    "word": ["LibreOffice Writer"],
    "microsoft word": ["LibreOffice Writer"],
    "excel": ["LibreOffice Calc"],
    "microsoft excel": ["LibreOffice Calc"],
    "powerpoint": ["LibreOffice Impress"],
    "microsoft powerpoint": ["LibreOffice Impress"],
    "app store": ["Software Manager"],
    "software store": ["Software Manager"],
    "device manager": ["Driver Manager"],
    "disk management": ["Disks", "GParted"],
    "disk cleanup": ["Disk Usage Analyzer"],
}


def _plain_words(text):
    return re.findall(r"[a-z0-9]+", (text or "").lower())


def resolve_app(apps, name):
    raw = clean_text(name)
    if not raw:
        return None
    words = _plain_words(raw)
    if not words:
        return None
    key = " ".join(words)
    queries = [raw]
    if key in APP_ALIASES:
        queries.extend(APP_ALIASES[key])
    # Also try dropping generic suffixes for names like "System Monitor app".
    trimmed = [w for w in words if w not in ("app", "application", "program", "the")]
    if trimmed and trimmed != words:
        queries.append(" ".join(trimmed))
    best = None
    best_score = -1e9
    for query in queries:
        qwords = _plain_words(query)
        if not qwords:
            continue
        qkey = " ".join(qwords)
        for app in apps:
            name_text = clean_text(app.get("name"))
            name_words = _plain_words(name_text)
            name_key = " ".join(name_words)
            generic_l = (app.get("generic") or "").lower()
            kw_l = (app.get("keywords") or "").lower()
            comment_l = (app.get("comment") or "").lower()
            id_l = (app.get("id") or "").lower()
            id_words = _plain_words(id_l)
            hay = " ".join([name_text.lower(), generic_l, kw_l, comment_l, id_l])
            if not all(w in hay for w in qwords):
                continue
            score = 0.0
            if name_key == qkey:
                score += 1000.0
            if qkey and qkey in name_key:
                score += 420.0
            if all(w in name_words for w in qwords):
                score += 220.0
            if qkey in kw_l:
                score += 130.0
            if qkey in generic_l:
                score += 110.0
            if qkey in id_l:
                score += 60.0
            if all(w in id_words for w in qwords):
                score += 25.0
            score -= len(name_key) * 0.1
            if id_l.startswith("kde4-") or "-kde" in id_l:
                score -= 15.0
            if score > best_score:
                best_score = score
                best = app
        if best_score >= 900.0:
            break
    return best


def _looks_like_path(text):
    text = str(text or "").strip()
    return bool(text) and (
        text.startswith("~/") or text.startswith("/") or text.startswith("./") or
        text.startswith("../") or "/" in text or text.startswith("~")
    )


def suggest_open_target(args, payload, apps_cache, roots, excludes, suggestions):
    args = args or {}
    kind = str(args.get("kind") or "").strip().lower()
    raw_path = str(args.get("path") or "").strip()
    name = str(args.get("name") or args.get("app") or "").strip()
    target = str(args.get("target") or "").strip()
    if not raw_path and not name and target:
        if _looks_like_path(target):
            raw_path = target
        else:
            name = target
    if not raw_path and name and _looks_like_path(name):
        raw_path = name
        name = ""
    if not raw_path and not name:
        return "No app name or file/folder path was provided."

    option = None
    if raw_path:
        expanded = os.path.expandvars(os.path.expanduser(raw_path))
        if not os.path.isabs(expanded):
            expanded = os.path.join(home_dir(), expanded)
        path = os.path.realpath(os.path.abspath(expanded))
        real_roots = [os.path.realpath(r) for r in roots]
        is_dir = os.path.exists(path) and os.path.isdir(path)
        system_dir_allowed = (
            is_dir
            and bool(payload.get("system", True))
            and not is_system_excluded(path)
        )
        if not is_under_roots(path, real_roots) and not system_dir_allowed:
            return (
                "Cannot offer to open %s: that path is outside the configured search folders."
                % shorten_home(path)
            )
        if is_excluded(path, real_roots, excludes) or (system_dir_allowed and is_system_excluded(path)):
            return "Cannot offer to open %s: that folder is excluded." % shorten_home(path)
        if not os.path.exists(path):
            return "Cannot offer to open %s: that file or folder does not exist." % shorten_home(path)
        is_dir = os.path.isdir(path)
        base = os.path.basename(path.rstrip(os.sep)) or shorten_home(path)
        option = {
            "kind": "folder" if is_dir else "file",
            "name": base,
            "path": path,
            "label": "Open " + base,
        }
    else:
        apps = apps_cache if apps_cache is not None else list_apps()
        app = resolve_app(apps, name)
        if app is None:
            if kind in ("file", "folder"):
                return "Cannot offer to open '%s': the path does not exist." % name
            return (
                "No installed application matched '%s'. Ask for the file path if the user "
                "meant a file, or suggest installing it from Software Manager." % name
            )
        option = {
            "kind": "app",
            "name": app.get("name") or name,
            "path": app.get("path") or "",
            "id": app.get("id") or "",
            "icon": app.get("icon") or "",
            "label": "Open " + (app.get("name") or name),
        }

    key = (option["kind"], option.get("id") if option["kind"] == "app" else option.get("path"))
    for existing in suggestions:
        ekey = (existing.get("kind"), existing.get("id") if existing.get("kind") == "app" else existing.get("path"))
        if ekey == key:
            return "The open option for %s is already offered to the user." % option.get("name")
    if len(suggestions) >= 4:
        return "The maximum of 4 open options is already offered for this answer."
    suggestions.append(option)
    if option["kind"] == "app":
        what = "the installed application %s" % option["name"]
    else:
        what = "the %s %s" % (option["kind"], shorten_home(option["path"]))
    return (
        "Added a clickable open button for %s. It is only an option; nothing was opened. "
        "Continue answering the user's actual question with useful instructions (do not just "
        "tell them to click the button), and mention that they can click the button to open it. "
        "If the user asked how to use this app, also use search_mint_help for accurate steps."
        % what
    )

def _read_small_file(path, max_bytes=65536):
    try:
        with open(path, "rb") as fh:
            return fh.read(max_bytes).decode("utf-8", "replace")
    except OSError:
        return ""


def _format_bytes(num):
    try:
        value = float(num)
    except Exception:
        return "unknown"
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if abs(value) < 1024.0 or unit == "TiB":
            if unit == "B":
                return "%d B" % int(value)
            return "%.1f %s" % (value, unit)
        value /= 1024.0
    return "unknown"


def _system_uptime():
    text = _read_small_file("/proc/uptime")
    try:
        seconds = int(float(text.split()[0]))
    except Exception:
        return ""
    days, rem = divmod(seconds, 86400)
    hours, rem = divmod(rem, 3600)
    minutes = rem // 60
    parts = []
    if days:
        parts.append("%d day%s" % (days, "" if days == 1 else "s"))
    if hours:
        parts.append("%d hour%s" % (hours, "" if hours == 1 else "s"))
    parts.append("%d minute%s" % (minutes, "" if minutes == 1 else "s"))
    return " ".join(parts)


def _system_memory_report():
    info = {}
    for line in _read_small_file("/proc/meminfo").splitlines():
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        parts = value.strip().split()
        try:
            info[key] = int(parts[0]) * 1024
        except Exception:
            continue
    lines = []
    if "MemTotal" in info:
        total = info["MemTotal"]
        available = info.get("MemAvailable", info.get("MemFree", 0))
        used = max(0, total - available)
        pct = (used / total * 100.0) if total else 0.0
        lines.append("RAM: %s total, %s available, %s used (%.0f%%)." % (
            _format_bytes(total), _format_bytes(available), _format_bytes(used), pct,
        ))
    if info.get("SwapTotal"):
        total = info["SwapTotal"]
        free = info.get("SwapFree", 0)
        lines.append("Swap: %s total, %s used." % (_format_bytes(total), _format_bytes(max(0, total - free))))
    ps = shutil.which("ps")
    if ps:
        try:
            res = subprocess.run(
                [ps, "-eo", "comm,%mem,%cpu", "--sort=-%mem"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", timeout=2.0,
            )
            top = []
            for line in res.stdout.splitlines()[1:7]:
                parts = line.split()
                if len(parts) >= 3:
                    top.append("%s (%s%% RAM, %s%% CPU)" % (parts[0], parts[1], parts[2]))
            if top:
                lines.append("Top memory processes: " + "; ".join(top) + ".")
        except Exception:
            pass
    return lines


def _system_disk_report(payload=None):
    roots = []
    if payload:
        try:
            roots.extend(parse_roots(payload))
        except Exception:
            pass
    roots.extend([home_dir(), "/"])
    seen_paths = set()
    lines = []
    for path in roots:
        if not path or not os.path.isdir(path):
            continue
        if path in seen_paths:
            continue
        seen_paths.add(path)
        try:
            usage = shutil.disk_usage(path)
            pct = usage.used / usage.total * 100.0 if usage.total else 0
            lines.append("%s: %s free of %s (%.0f%% used)." % (
                shorten_home(path), _format_bytes(usage.free), _format_bytes(usage.total), pct,
            ))
        except OSError:
            continue
    # Add mounted filesystems not already represented by the configured roots.
    seen_dev = set()
    extra = []
    for line in _read_small_file("/proc/mounts", 65536).splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        dev, mount, fstype = parts[0], parts[1].replace("\\040", " "), parts[2]
        if fstype in _SKIP_FSTYPES or not mount.startswith("/"):
            continue
        if not dev.startswith("/dev/") and not fstype.startswith("fuse"):
            continue
        if dev in seen_dev or mount in seen_paths or mount == "/":
            continue
        seen_dev.add(dev)
        seen_paths.add(mount)
        try:
            usage = shutil.disk_usage(mount)
            if usage.total <= 0:
                continue
            pct = usage.used / usage.total * 100.0 if usage.total else 0
            extra.append("%s (%s): %s free of %s (%.0f%% used)." % (
                shorten_home(mount), fstype, _format_bytes(usage.free), _format_bytes(usage.total), pct,
            ))
        except OSError:
            continue
        if len(extra) >= 6:
            break
    lines.extend(extra)
    return lines[:12]


def _read_temperature_c():
    temps = []
    for pattern in ("/sys/class/thermal/thermal_zone*/temp", "/sys/class/hwmon/hwmon*/temp*_input"):
        import glob
        for path in sorted(glob.glob(pattern)):
            raw = _read_small_file(path, 128).strip()
            try:
                val = float(raw)
            except Exception:
                continue
            if val > 200:
                val /= 1000.0
            if -40 <= val <= 150:
                label = os.path.basename(os.path.dirname(path)) or "sensor"
                if "hwmon" in path:
                    label_path = path[:-len("_input")] + "_label"
                    lbl = _read_small_file(label_path, 128).strip()
                    if lbl:
                        label = lbl
                temps.append("%s %.0f°C" % (label, val))
    return temps[:6]


def _system_cpu_report():
    lines = []
    try:
        count = os.cpu_count()
        load = os.getloadavg()
        lines.append("CPU: %s logical core%s; load average: %.2f, %.2f, %.2f." % (
            count or "unknown", "" if count == 1 else "s", load[0], load[1], load[2],
        ))
    except Exception:
        pass
    temps = _read_temperature_c()
    if temps:
        lines.append("Temperatures: " + "; ".join(temps) + ".")
    ps = shutil.which("ps")
    if ps:
        try:
            res = subprocess.run(
                [ps, "-eo", "comm,%cpu,%mem", "--sort=-%cpu"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", timeout=2.0,
            )
            top = []
            for line in res.stdout.splitlines()[1:7]:
                parts = line.split()
                if len(parts) >= 3:
                    top.append("%s (%s%% CPU, %s%% RAM)" % (parts[0], parts[1], parts[2]))
            if top:
                lines.append("Top CPU processes: " + "; ".join(top) + ".")
        except Exception:
            pass
    return lines


def _system_battery_report():
    import glob
    lines = []
    for bat in sorted(glob.glob("/sys/class/power_supply/BAT*")):
        status = _read_small_file(os.path.join(bat, "status"), 64).strip() or "unknown"
        capacity = _read_small_file(os.path.join(bat, "capacity"), 64).strip()
        parts = ["%s: %s%% (%s)" % (os.path.basename(bat), capacity or "?", status)]
        power = _read_small_file(os.path.join(bat, "power_now"), 64).strip()
        if not power:
            power = _read_small_file(os.path.join(bat, "current_now"), 64).strip()
            voltage = _read_small_file(os.path.join(bat, "voltage_now"), 64).strip()
            if power and voltage:
                try:
                    power = str(int(power) * int(voltage) / 1000000)
                except Exception:
                    power = ""
        if power and capacity:
            try:
                p = float(power) / 1e6
                c = float(capacity) / 100.0
                energy = _read_small_file(os.path.join(bat, "energy_full"), 64).strip()
                if energy and p > 0:
                    hours = (float(energy) / 1e6) * c / p
                    parts.append("about %.1f h remaining" % hours)
            except Exception:
                pass
        full = _read_small_file(os.path.join(bat, "energy_full"), 64).strip() or _read_small_file(os.path.join(bat, "charge_full"), 64).strip()
        design = _read_small_file(os.path.join(bat, "energy_full_design"), 64).strip() or _read_small_file(os.path.join(bat, "charge_full_design"), 64).strip()
        if full and design:
            try:
                health = float(full) / float(design) * 100.0
                if 0 < health <= 200:
                    parts.append("health %.0f%%" % health)
            except Exception:
                pass
        cycles = _read_small_file(os.path.join(bat, "cycle_count"), 64).strip()
        if cycles:
            try:
                parts.append("%d cycles" % int(cycles))
            except Exception:
                pass
        lines.append(", ".join(parts) + ".")
    if not lines:
        return ["Battery: no battery detected (or battery information is unavailable)."]
    return lines


def _system_network_report():
    lines = []
    nmcli = shutil.which("nmcli")
    if nmcli:
        try:
            res = subprocess.run(
                [nmcli, "-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", timeout=2.0,
            )
            active = []
            for line in res.stdout.splitlines():
                parts = line.split(":", 3)
                if len(parts) < 4:
                    continue
                device, dev_type, state, connection = parts
                if state == "connected" and dev_type in ("wifi", "ethernet"):
                    label = "Wi-Fi" if dev_type == "wifi" else "Ethernet"
                    active.append("%s %s (%s)" % (label, connection or "connected", device))
            if active:
                lines.append("Active connection: " + "; ".join(active) + ".")
        except Exception:
            pass
    ip_bin = shutil.which("ip")
    if ip_bin:
        try:
            res = subprocess.run(
                [ip_bin, "-o", "-4", "addr", "show", "scope", "global"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", timeout=2.0,
            )
            addrs = []
            for line in res.stdout.splitlines():
                parts = line.split()
                if len(parts) >= 4:
                    iface = parts[1].split("@")[0]
                    if "inet" in parts:
                        idx = parts.index("inet")
                        if idx + 1 < len(parts):
                            addrs.append("%s: %s" % (iface, parts[idx + 1]))
            if addrs:
                lines.append("Network addresses: " + "; ".join(addrs) + ".")
        except Exception:
            pass
        try:
            res = subprocess.run(
                [ip_bin, "route", "show", "default"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", timeout=2.0,
            )
            for line in res.stdout.splitlines():
                parts = line.split()
                if "via" in parts:
                    idx = parts.index("via")
                    dev = ""
                    if "dev" in parts:
                        di = parts.index("dev")
                        if di + 1 < len(parts):
                            dev = parts[di + 1]
                    gateway = parts[idx + 1] if idx + 1 < len(parts) else ""
                    lines.append("Default gateway: %s%s." % (gateway, (" via " + dev) if dev else ""))
                    break
        except Exception:
            pass
    if not lines:
        return ["Network: could not read network addresses."]
    return lines


def _system_gpu_report():
    lspci = shutil.which("lspci")
    if lspci:
        try:
            res = subprocess.run(
                [lspci, "-nnk"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", timeout=1.5,
            )
            blocks = []
            current = []
            for raw_line in (res.stdout or "").splitlines():
                if raw_line and not raw_line[0].isspace():
                    if current:
                        blocks.append(current)
                    current = [raw_line.strip()]
                elif current and raw_line.strip():
                    current.append(raw_line.strip())
            if current:
                blocks.append(current)
            lines = []
            for block_lines in blocks:
                if not block_lines:
                    continue
                first = block_lines[0]
                if not re.match(r"^\S+\s+(?:VGA compatible controller|3D controller|Display controller)(?:\s+\[[^\]]+\])?:", first):
                    continue
                title = re.sub(r"^\S+\s+[^:]+:\s*", "", first)
                driver = ""
                modules = ""
                for line in block_lines[1:]:
                    if line.startswith("Kernel driver in use:"):
                        driver = line.split(":", 1)[1].strip()
                    elif line.startswith("Kernel modules:"):
                        modules = line.split(":", 1)[1].strip()
                info = "GPU: " + title
                if driver:
                    info += "; driver: " + driver
                elif modules:
                    info += "; modules: " + modules
                lines.append(info + ".")
            if lines:
                return lines[:4]
        except Exception:
            pass
    return []


def _system_smart_report():
    smartctl = shutil.which("smartctl")
    if not smartctl:
        return []
    lines = []
    try:
        import glob
        devices = [
            os.path.basename(p) for p in sorted(glob.glob("/sys/class/block/sd*"))
            if re.fullmatch(r"sd[a-z]+", os.path.basename(p))
        ]
    except Exception:
        devices = []
    for dev in devices[:2]:
        try:
            res = subprocess.run(
                [smartctl, "-H", "-n", "standby", "/dev/" + dev],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", timeout=1.5,
            )
            status = ""
            for line in res.stdout.splitlines():
                if "SMART overall-health" in line or "SMART Health Status" in line:
                    status = line.strip()
                    break
            if status:
                lines.append("SMART /dev/%s: %s" % (dev, status))
        except Exception:
            continue
    return lines


def _system_updates_report():
    for path in (
        "/var/lib/update-notifier/updates-available",
        "/var/lib/update-notifier/updates-available-apt",
    ):
        text = _read_small_file(path, 4096).strip()
        if not text:
            continue
        lines = [clean_text(line) for line in text.splitlines() if clean_text(line)]
        count_line = ""
        for line in lines:
            if re.search(r"\bupdates?\b.*\b(?:can be applied|available)\b|\b\d+\s+updates?\b", line, re.I):
                count_line = line
                break
        if count_line:
            return ["Updates: " + count_line[:240]]
        if lines:
            return ["Updates: " + lines[0][:240]]
    return ["Updates: could not read a pending-update count. Open Update Manager to check."]


def _system_os_report():
    lines = []
    os_release = {}
    for line in _read_small_file("/etc/os-release").splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            os_release[k.strip()] = v.strip().strip('"')
    pretty = os_release.get("PRETTY_NAME")
    if pretty:
        lines.append("OS: " + pretty)
    try:
        uname = os.uname()
        lines.append("Kernel: %s (%s)." % (uname.release, uname.machine))
    except Exception:
        pass
    uptime = _system_uptime()
    if uptime:
        lines.append("Uptime: " + uptime + ".")
    desktop = os.environ.get("XDG_CURRENT_DESKTOP") or ""
    session = os.environ.get("XDG_SESSION_TYPE") or ""
    if desktop or session:
        lines.append("Session: %s%s." % (
            desktop or "desktop", (" / " + session) if session else "",
        ))
    return lines


def diagnostic_open_options(query, answer=""):
    text = str(query or "").lower()
    wanted = []
    if re.search(r"\b(?:disk|disks|storage|space|partition|partitions|drive|drives|filesystem|file system)\b", text):
        wanted.extend(["System Monitor", "Disks"])
    if re.search(r"\b(?:ram|memory|cpu|processor|process|processes|slow|frozen|freeze|load average|task manager)\b", text):
        wanted.append("System Monitor")
    if re.search(r"\b(?:updates?|upgrade|upgradable|update manager)\b", text):
        wanted.append("Update Manager")
    if re.search(r"\b(?:driver|drivers|nvidia|amdgpu)\b", text):
        wanted.append("Driver Manager")
    if re.search(r"\b(?:network|wifi|wi-fi|ip address|gateway|internet connection|ethernet)\b", text):
        wanted.extend(["Network", "Advanced Network Configuration"])
    if not wanted:
        return []
    apps = list_apps()
    options = []
    seen = set()
    for name in wanted:
        app = resolve_app(apps, name)
        if not app:
            continue
        key = app.get("id") or app.get("name")
        if key in seen:
            continue
        seen.add(key)
        options.append({
            "kind": "app",
            "name": app.get("name") or name,
            "path": app.get("path") or "",
            "id": app.get("id") or "",
            "icon": app.get("icon") or "",
            "label": "Open " + (app.get("name") or name),
        })
        if len(options) >= 3:
            break
    return options


_APP_RECOMMENDATION_RE = re.compile(
    r"(?:\b(?:what|which|best|recommend(?:ed)?)\b.*\b(?:program|apps?|applications?|software|tools?|browser|editor|viewer|player|suite)\b|"
    r"\b(?:program|apps?|applications?|software|tools?)\b.*\b(?:should i use|recommend|best)\b|"
    r"^what should i use\b|\bwhat\b.*\bshould i use\b|\brecommend\b.*\b(?:use|using)\b)",
    re.I,
)

_APP_DOMAIN_GROUPS = (
    (
        r"\b(?:paper|essay|document|documents|write|writing|word|report|letter|resume|"
        r"office|docx|odt|rtf|text)\b",
        ("document", "documents", "text", "word", "office", "writer", "write",
         "report", "letter", "resume", "docx", "odt", "rtf"),
    ),
    (
        r"\b(?:spreadsheet|spreadsheets|excel|calc|budget|ledger|csv|xlsx)\b",
        ("spreadsheet", "spreadsheets", "excel", "calc", "xlsx", "csv", "office"),
    ),
    (
        r"\b(?:presentation|presentations|slides?|powerpoint|deck|pptx|impress)\b",
        ("presentation", "slides", "impress", "powerpoint", "pptx", "office"),
    ),
    (
        r"\b(?:pdf|pdfs|scan|scanner)\b",
        ("pdf", "document", "viewer", "editor", "scan"),
    ),
    (
        r"\b(?:browser|web|website|internet|surf)\b",
        ("browser", "web", "internet", "firefox", "chrome", "chromium"),
    ),
    (
        r"\b(?:email|mail|outlook|thunderbird)\b",
        ("email", "mail", "outlook", "thunderbird"),
    ),
    (
        r"\b(?:image|images|photo|photos|picture|gimp|photoshop|graphics)\b",
        ("image", "photo", "graphics", "paint", "gimp", "photoshop"),
    ),
    (
        r"\b(?:video|videos|movie|movies|player|premiere)\b",
        ("video", "movie", "player", "editor"),
    ),
    (
        r"\b(?:music|audio|podcast|recording|sound)\b",
        ("music", "audio", "sound", "player", "recorder"),
    ),
    (
        r"\b(?:code|coding|programming|ide|developer|develop)\b",
        ("code", "coding", "programming", "ide", "editor", "developer"),
    ),
    (
        r"\b(?:terminal|command|shell|console)\b",
        ("terminal", "console", "shell"),
    ),
    (
        r"\b(?:notes?|notepad)\b",
        ("text", "editor", "notes", "notepad"),
    ),
)


def _format_app_usage(stats):
    if not isinstance(stats, dict):
        return "no recorded launches in this applet"
    count = int(stats.get("count") or 0)
    last_ms = stats.get("last")
    try:
        last_ms = float(last_ms) if last_ms else 0
    except Exception:
        last_ms = 0
    if not count and not last_ms:
        return "no recorded launches in this applet"
    parts = []
    if count:
        parts.append("launched %d time%s" % (count, "" if count == 1 else "s"))
    if last_ms:
        age = max(0, time.time() - last_ms / 1000.0)
        if age < 3600:
            ago = "%d minute%s" % (max(1, int(age // 60)), "" if int(age // 60) == 1 else "s")
        elif age < 86400:
            ago = "%d hour%s" % (int(age // 3600), "" if int(age // 3600) == 1 else "s")
        else:
            ago = "%d day%s" % (int(age // 86400), "" if int(age // 86400) == 1 else "s")
        parts.append("last used %s ago" % ago)
    return ", ".join(parts)


def app_recommendation_context(query, payload=None):
    q = clean_text(query or "").lower()
    if not q or not _APP_RECOMMENDATION_RE.search(q):
        return ""
    expanded = set()
    writing_domain = False
    for pattern, words in _APP_DOMAIN_GROUPS:
        if re.search(pattern, q):
            expanded.update(words)
            if "writer" in words:
                writing_domain = True
    weak_words = {"document", "documents"} if writing_domain else set()
    if not expanded:
        # Broad recommendation question: still list the most recently used apps.
        expanded.update(query_tokens(q))
    apps = list_apps()
    usage = (payload or {}).get("app_usage") or {}
    if not isinstance(usage, dict):
        usage = {}
    stop_words = {
        "what", "which", "should", "use", "using", "best", "program", "programs",
        "app", "apps", "application", "applications", "software", "tool", "tools",
        "recommend", "recommended", "for", "and", "the", "with", "can", "could",
        "you", "me", "my", "to", "of", "in", "on", "is", "are", "it", "do", "i",
    }
    tokens = [t for t in query_tokens(q) if len(t) >= 3 and t not in stop_words]
    scored = []
    for app in apps:
        hay = " ".join([
            app.get("name", ""), app.get("generic", ""), app.get("comment", ""),
            app.get("keywords", ""), app.get("categories", ""), app.get("id", ""),
        ]).lower()
        score = 0
        for t in tokens:
            if re.search(r"\b" + re.escape(t) + r"\b", hay):
                score += 12
        for kw in expanded:
            if re.search(r"\b" + re.escape(kw) + r"\b", hay):
                score += 1 if kw in weak_words else 4
        if score < 8:
            continue
        stats = usage.get(app.get("id")) or usage.get(app.get("name")) or usage.get(app.get("path"))
        if isinstance(stats, dict):
            count = int(stats.get("count") or 0)
            last_ms = float(stats.get("last") or 0) if stats.get("last") else 0
            if count > 0:
                score += min(count, 20)
            if last_ms:
                age = max(0, time.time() - last_ms / 1000.0)
                if age < 7 * 86400:
                    score += 12
                if age < 86400:
                    score += 8
        scored.append((score, app, stats))
    if not scored:
        return ""
    scored.sort(key=lambda item: (-item[0], item[1].get("name", "").lower()))
    unique = []
    seen_names = set()
    for item in scored:
        key = (item[1].get("name") or item[1].get("id") or "").lower()
        if key in seen_names:
            continue
        seen_names.add(key)
        unique.append(item)
    lines = [
        "Installed apps relevant to this question (from the desktop entries on this computer; "
        "usage is recorded when launched through this applet):"
    ]
    for _, app, stats in unique[:6]:
        lines.append("- %s — %s; usage: %s" % (
            app.get("name") or app.get("id"),
            clean_text(app.get("comment") or app.get("generic") or ""),
            _format_app_usage(stats),
        ))
    lines.append(
        "Recommend only from these installed apps when applicable, preferring the most recently/"
        "frequently used app if it fits the task; mention the alternative installed options when "
        "they are reasonable. If the user asks about Microsoft Office compatibility, compare the "
        "installed options and explain tradeoffs. Do not invent apps that are not installed."
    )
    return "\n".join(lines)


def wallpaper_open_options(query, answer=""):
    text = (str(query or "") + " " + str(answer or "")).lower()
    if not re.search(r"\b(?:wallpapers?|backgrounds?)\b", text):
        return []
    options = []
    for path, label in (
        ("/usr/share/backgrounds/linuxmint", "Open Linux Mint wallpapers"),
        ("/usr/share/backgrounds/linuxmint-wallpapers", "Open Linux Mint extra wallpapers"),
    ):
        if os.path.isdir(path):
            options.append({
                "kind": "folder",
                "name": os.path.basename(path),
                "path": path,
                "label": label,
            })
    return options


def system_info_report(topic, payload=None):
    t = clean_text(topic or "").lower()
    if not t or t in ("all", "system", "overview", "info"):
        topics = ["system", "disk", "memory", "cpu", "gpu", "battery", "network", "updates"]
    elif "disk" in t or "space" in t or "storage" in t or "drive" in t:
        topics = ["disk"]
    elif "ram" in t or "memory" in t or "swap" in t:
        topics = ["memory"]
    elif "gpu" in t or "graphics" in t or "video card" in t:
        topics = ["gpu"]
    elif "cpu" in t or "processor" in t or "load" in t or "temp" in t or "thermal" in t or "process" in t:
        topics = ["cpu"]
    elif "battery" in t or "charge" in t or "power" in t:
        topics = ["battery"]
    elif "network" in t or "wifi" in t or "wi-fi" in t or "ip" in t or "network" in t or "gateway" in t:
        topics = ["network"]
    elif "update" in t or "upgrade" in t or "apt" in t:
        topics = ["updates"]
    elif "system" in t or "kernel" in t or "os" in t or "uptime" in t or "session" in t:
        topics = ["system"]
    else:
        topics = ["all"]
        t = "all"
    # Recompute with the original empty/all fallback semantics.
    if t == "all":
        topics = ["system", "disk", "memory", "cpu", "gpu", "battery", "network", "updates"]
    lines = []
    if "system" in topics:
        lines.extend(_system_os_report())
    if "disk" in topics:
        lines.extend(_system_disk_report(payload))
        lines.extend(_system_smart_report())
    if "memory" in topics:
        lines.extend(_system_memory_report())
    if "cpu" in topics:
        lines.extend(_system_cpu_report())
    if "gpu" in topics:
        lines.extend(_system_gpu_report())
    if "battery" in topics:
        lines.extend(_system_battery_report())
    if "network" in topics:
        lines.extend(_system_network_report())
    if "updates" in topics:
        lines.extend(_system_updates_report())
    return "\n".join(lines) if lines else "No system information was available."


TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "search_files",
            "description": (
                "Search the user's local files by file name or path. Returns matching "
                "paths with whether each is a folder. Use this when asked where a file "
                "or folder is located."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "File name or words to find in the path"}
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_file_contents",
            "description": (
                "Search inside text files in the user's search folders for a word or phrase "
                "and return matching lines with file paths. Use this to find which documents "
                "mention something."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Word or phrase to search for"}
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_apps",
            "description": (
                "List installed desktop applications whose name, description, or keywords "
                "match a query. Use this for questions about installed apps."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "App name or words describing the app"}
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_text_file",
            "description": (
                "Read the beginning of a text file from inside the user's search folders. "
                "Only use a path returned by search_files or search_file_contents."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Absolute path to a text file"},
                    "max_chars": {"type": "integer", "description": "Maximum characters to read (default 4000)"},
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_current_time",
            "description": (
                "Get the user's current local date, time, day of week, and timezone. "
                "Use this whenever the user asks what time or date it is."
            ),
            "parameters": {
                "type": "object",
                "properties": {},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_system_info",
            "description": (
                "Read local system status such as disk space, RAM, CPU/load/temperature, "
                "battery, network addresses, pending updates, kernel, and uptime. "
                "Use this for questions about the computer's hardware, storage, memory, "
                "battery, network status, or why it is slow or full. Read-only."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "topic": {
                        "type": "string",
                        "description": "One of: disk, memory, cpu, gpu, battery, network, updates, system, or all",
                    }
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_weather",
            "description": (
                "Get the current weather and short forecast for the user's location or a "
                "named city. Use this whenever the user asks about the weather, temperature, "
                "rain, or forecast."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "location": {
                        "type": "string",
                        "description": "Optional city or place name. Omit to use the configured location or detect it automatically.",
                    }
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_calendar_info",
            "description": (
                "Get calendar facts for a date: day of the week, day of year, ISO week, "
                "days from today, and any recognized holiday. Use this for calendar date questions."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "date": {
                        "type": "string",
                        "description": "Date in YYYY-MM-DD format. Omit for today.",
                    }
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_holiday",
            "description": (
                "Find the date of a common US or cultural holiday in a given year, such as "
                "Thanksgiving, Easter, Christmas, Halloween, Mother's Day, or Labor Day."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "holiday": {"type": "string", "description": "Holiday name, such as Thanksgiving"},
                    "year": {"type": "integer", "description": "Four-digit year (defaults to the current year)"},
                },
                "required": ["holiday"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_moon_phase",
            "description": (
                "Get the moon phase, illumination percentage, lunar age, and next full/new "
                "moon dates. Use this whenever the user asks about the moon phase tonight or "
                "on a date."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "date": {
                        "type": "string",
                        "description": "Optional date in YYYY-MM-DD format. Omit for tonight/today.",
                    }
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_mint_help",
            "description": (
                "Search the built-in Linux Mint and Cinnamon guide, including Windows-to-Mint "
                "equivalents, System Monitor, updates, software, drivers, terminal, backups, "
                "drives, gaming, troubleshooting, and common settings. Use this first for any "
                "question about how to use Linux Mint or Cinnamon."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "What the user wants help with, such as 'task manager' or 'how to install software'",
                    }
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "suggest_open",
            "description": (
                "Offer the user a clickable Open button for an installed application, file, "
                "or folder. This does not open anything itself; the user clicks the button. "
                "Use this after answering when the question involves a specific app or file "
                "(for example 'How do I use System Monitor?' or a file returned by search_files)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "Installed app name to offer opening, such as System Monitor or Files",
                    },
                    "path": {
                        "type": "string",
                        "description": "Existing file or folder path inside the configured search folders, as returned by search_files",
                    },
                    "kind": {
                        "type": "string",
                        "description": "Optional: app, file, or folder",
                    },
                },
            },
        },
    },
]


TOOL_NAMES = {tool["function"]["name"] for tool in TOOLS}
TOOL_BY_NAME = {tool["function"]["name"]: tool for tool in TOOLS}

_FILE_WORD_RE = re.compile(
    r"\b(?:file|files|folder|folders|document|documents|directory|directories|path|"
    r"downloads?|desktop|spreadsheet|spreadsheets|resume|invoice|pdf|docx?|xlsx?|"
    r"pptx?|txt|csv|note|notes)\b"
)
_FILE_LOOKUP_RE = re.compile(r"\b(?:where is|where are|find|locate|search for)\b")
_APP_HINT_RE = re.compile(
    r"\b(?:system monitor|task manager|file manager|files|nemo|terminal|console|"
    r"settings|control panel|software manager|update manager|driver manager|disks|"
    r"gparted|timeshift|backup|text editor|calculator|firefox|chrome|chromium|"
    r"thunderbird|libreoffice|writer|calc|impress|vlc|gimp|steam|discord|spotify|"
    r"slack|zoom)\b"
)
_MINT_HINT_RE = re.compile(
    r"\b(?:linux mint|mint|cinnamon|windows|nemo|timeshift|update manager|"
    r"software manager|driver manager|system monitor|task manager|terminal|panel|"
    r"applet|desklet)\b"
)
_HELP_DESKTOP_RE = re.compile(
    r"\b(?:panel|applet|desklet|menu|window|terminal|command|file manager|settings|"
    r"update|software|package|driver|printer|keyboard|shortcut|mouse|network|wifi|"
    r"bluetooth|sound|audio|display|screen|wallpaper|theme|workspace|mount|usb|"
    r"drive|backup|restore|boot|dual)\b"
)


def query_tool_intents(query):
    """Return intent tags describing which tool groups a query may need."""
    q = clean_text(query).lower()
    intents = set()
    if not q:
        return intents
    if re.search(r"\b(?:time|clock|date|timezone|time zone)\b", q) or re.search(
        r"\b(?:today'?s (?:date|day)|current (?:date|day)|what(?:'s| is) (?:today|the day|the date))\b",
        q,
    ):
        intents.add("time")
    if re.search(
        r"\b(?:calendar|weekday|day of the week|day of year|week number|iso week|"
        r"days? (?:until|from|left|ago)|how many days|what day|which day|what date|"
        r"what(?:'s| is) (?:the )?(?:day|date)|date of|today'?s (?:date|day)|"
        r"tomorrow'?s (?:date|day)|next (?:week|month))\b",
        q,
    ):
        intents.add("calendar")
    if re.search(
        r"\b(?:holiday|holidays|thanksgiving|easter|christmas|xmas|halloween|"
        r"mother'?s? day|father'?s? day|labor day|memorial day|new year'?s?|"
        r"valentine'?s?|st\.? patrick|martin luther king|independence day|july 4)\b",
        q,
    ):
        intents.add("holiday")
    if re.search(r"\b(?:moon|lunar|full moon|new moon|waxing|waning|illumination)\b", q):
        intents.add("moon")
    if re.search(
        r"\b(?:disk space|free space|storage|hard drive|drive space|disk full|"
        r"full disk|low on (?:disk|space)|out of (?:disk )?space|ran out of space|"
        r"ram|memory|swap|cpu|processor|load average|battery|charge level|"
        r"temperature|overheating|thermal|ip address|ipv4|network status|"
        r"network addresses|wifi status|wi-fi status|default gateway|"
        r"kernel|uptime|system info(?:rmation)?|hardware|gpu|graphics card|"
        r"video card|graphics driver|driver version|pending updates|"
        r"upgradable|updates available|(?:using|eating) (?:cpu|ram|memory))\b",
        q,
    ):
        intents.add("system")
    if re.search(
        r"\b(?:weather|forecast|temperature|rain|raining|rainy|snow|snowing|snowy|"
        r"wind|windy|humidity|sunny|cloudy|storm|stormy|thunder|degrees|umbrella)\b",
        q,
    ) or (
        re.search(r"\b(?:is it|will it|how (?:hot|cold|warm|cool)|feels like)\b", q)
        and re.search(r"\b(?:hot|cold|warm|cool|humid|outside)\b", q)
    ):
        intents.add("weather")
    if _FILE_WORD_RE.search(q) or (
        _FILE_LOOKUP_RE.search(q) and re.search(r"\b(?:my|our)\b", q)
    ):
        intents.add("files")
    if "files" in intents:
        if re.search(
            r"\b(?:content|contents|contains|containing|mention|mentions|inside|"
            r"which file|what file|says|say|text)\b",
            q,
        ):
            intents.add("file_contents")
        if re.search(
            r"\b(?:read|show|view|summarize|summary|what does|what'?s in|what is in)\b",
            q,
        ) or re.search(r"\.(?:txt|md|py|json|csv|log|sh|conf|ini)\b", q):
            intents.add("read_file")
    app_alias = any(alias in q for alias in APP_ALIASES)
    list_apps_query = bool(
        re.search(
            r"\b(?:list|what|which|show|find|is there|do i have|installed)\b.*"
            r"\b(?:app|apps|application|applications|program|programs|software)\b",
            q,
        )
        or re.search(
            r"\b(?:app|apps|application|applications|program|programs|software)\b.*"
            r"\b(?:installed|available)\b",
            q,
        )
    )
    if app_alias or _APP_HINT_RE.search(q) or re.match(
        r"^(?:please\s+)?(?:open|launch|start|run)\b", q
    ):
        intents.add("apps")
    elif re.search(
        r"\b(?:app|apps|application|applications|program|programs)\b", q
    ) and re.search(r"\b(?:open|launch|start|run|use|using|find|where)\b", q):
        intents.add("apps")
    if list_apps_query:
        intents.add("list_apps")
    return intents


def select_tool_names(query, mint_context="", date_context=""):
    """Pick only the tool schemas relevant to this query to cut prompt tokens."""
    q = clean_text(query).lower()
    intents = query_tool_intents(q)
    names = []

    def add(name):
        if name not in names:
            names.append(name)

    # Current local date/time is injected directly for date questions so small
    # models cannot ignore it or waste a tool round-trip just to learn today.
    if "time" in intents and not date_context:
        add("get_current_time")
    if "calendar" in intents:
        needs_calendar_tool = not date_context or bool(re.search(
            r"\b(?:day of (?:the )?year|week number|iso week|"
            r"days? (?:until|from|left|ago)|how many days|tomorrow|yesterday|"
            r"next (?:week|month)|date of)\b|\d|"
            r"\b(?:january|february|march|april|may|june|july|august|"
            r"september|october|november|december)\b",
            q,
        ))
        if needs_calendar_tool:
            add("get_calendar_info")
    if "holiday" in intents:
        add("get_holiday")
    if "moon" in intents:
        add("get_moon_phase")
    if "system" in intents:
        add("get_system_info")
    if "weather" in intents:
        add("get_weather")
    if "files" in intents:
        add("search_files")
        if "file_contents" in intents:
            add("search_file_contents")
        if "read_file" in intents:
            add("read_text_file")
    if "list_apps" in intents:
        add("list_apps")
    if "apps" in intents or "files" in intents:
        add("suggest_open")
    # When matching built-in help is already injected into the prompt, omit
    # search_mint_help so the model answers in one round-trip instead of doing
    # a redundant lookup call first.
    if not mint_context and not _is_simple_open_command(q):
        words = set(re.findall(r"[a-z0-9]+", q))
        help_intent = bool(words & _HELP_INTENT_WORDS) or any(
            term in q for term in ("linux mint", "cinnamon", "windows", "ubuntu")
        )
        if help_intent and (
            _MINT_HINT_RE.search(q)
            or _HELP_DESKTOP_RE.search(q)
            or re.search(r"\b(?:linux|ubuntu|mint)\b", q)
        ):
            add("search_mint_help")
    return names


def tool_call_name(call):
    fn = (call or {}).get("function") or {}
    name = fn.get("name") or (call or {}).get("name") or ""
    return name.split(".")[-1] if "." in name else name


def extract_pseudo_tool_call(content):
    """Small local models sometimes print the template's JSON call as plain text."""
    text = (content or "").strip()
    if not text:
        return None
    fenced = re.fullmatch(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S | re.I)
    if fenced:
        text = fenced.group(1)
    if not (text.startswith("{") and text.endswith("}")):
        return None
    obj = None
    try:
        obj = json.loads(text)
    except Exception:
        obj = None

    name = None
    args = None
    if isinstance(obj, dict):
        name = obj.get("name")
        fn = obj.get("function")
        if not isinstance(name, str) and isinstance(fn, str):
            name = fn
        if not isinstance(name, str) and isinstance(fn, dict):
            name = fn.get("name")
        if args is None:
            args = obj.get("parameters")
        if args is None:
            args = obj.get("arguments")
        if args is None and isinstance(fn, dict):
            args = fn.get("parameters")
        if args is None and isinstance(fn, dict):
            args = fn.get("arguments")
    else:
        # Some small models output a broken OpenAI-style call such as
        # {"type":"function","function":"get_current_time","parameters"}
        # where json.loads fails because the trailing key has no value.
        fn_match = re.search(
            r'"function"\s*:\s*(?:"([^"]+)"|\{[^{}]*"name"\s*:\s*"([^"]+)")',
            text,
            re.S,
        )
        name_match = re.search(r'"name"\s*:\s*"([^"]+)"', text)
        if fn_match:
            name = fn_match.group(1) or fn_match.group(2)
        elif name_match and '"function"' in text:
            name = name_match.group(1)
    if not isinstance(name, str) or not name.strip():
        return None
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except Exception:
            args = {}
    if not isinstance(args, dict):
        args = {}
    return name.strip().split(".")[-1], args


def ollama_base(payload):
    base = (payload.get("ollama_url") or DEFAULT_OLLAMA).strip()
    if not base:
        base = DEFAULT_OLLAMA
    if not re.match(r"^https?://", base):
        base = "http://" + base
    return base.rstrip("/")


def requests_module():
    try:
        import requests
    except Exception as exc:  # pragma: no cover
        raise HelperError("The Python module 'requests' is required for AI and web features: %s" % exc)
    return requests


def friendly_ollama_error(exc, base, model):
    requests = requests_module()
    if isinstance(exc, requests.exceptions.ConnectionError):
        return "Could not connect to Ollama at %s. Is Ollama running?" % base
    if isinstance(exc, requests.exceptions.Timeout):
        return "Ollama at %s timed out. The model may still be loading." % base
    return "Ollama request failed: %s" % exc


def ollama_stream_chat(payload, messages, tools=None, on_delta=None):
    """Stream a chat completion. Returns (content, tool_calls)."""
    requests = requests_module()
    base = ollama_base(payload)
    model = (payload.get("model") or "").strip()
    if not model:
        raise HelperError("No Ollama model is selected. Choose one in the applet settings or right-click menu.")
    body = {
        "model": model,
        "messages": messages,
        "stream": True,
        "keep_alive": payload.get("keep_alive") or "10m",
        "options": {
            "temperature": float(payload.get("temperature", 0.4)),
            "num_ctx": int(payload.get("context_size", 4096)),
        },
    }
    if tools:
        body["tools"] = tools
    try:
        resp = requests.post(base + "/api/chat", json=body, stream=True, timeout=(5, 240))
    except Exception as exc:
        raise HelperError(friendly_ollama_error(exc, base, model))
    if resp.status_code != 200:
        detail = ""
        try:
            detail = resp.text[:500]
        except Exception:
            pass
        try:
            err = json.loads(detail).get("error", detail)
        except Exception:
            err = detail
        resp.close()
        low = (err or "").lower()
        if "not found" in low or resp.status_code == 404:
            raise HelperError("Model '%s' is not available. Run: ollama pull %s" % (model, model))
        if ("tool" in low and "support" in low) or "does not support tools" in low:
            raise HelperError("__TOOLS_UNSUPPORTED__: " + (err or ""))
        raise HelperError("Ollama error (%s): %s" % (resp.status_code, clean_text(err) or "unknown error"))
    content_parts = []
    tool_calls = []
    try:
        for raw_line in resp.iter_lines(decode_unicode=True):
            if raw_line is None:
                continue
            line = raw_line.strip()
            if not line:
                continue
            try:
                chunk = json.loads(line)
            except Exception:
                continue
            if isinstance(chunk, dict) and chunk.get("error"):
                raise HelperError("Ollama error: %s" % chunk["error"])
            msg = chunk.get("message") or {}
            delta = msg.get("content") or ""
            if delta:
                content_parts.append(delta)
                if on_delta:
                    on_delta(delta)
            if msg.get("tool_calls"):
                tool_calls.extend(msg["tool_calls"])
            if chunk.get("done"):
                break
    except HelperError:
        raise
    except Exception as exc:
        raise HelperError("Ollama stream interrupted: %s" % exc)
    finally:
        try:
            resp.close()
        except Exception:
            pass
    return "".join(content_parts), tool_calls


def handle_models(payload):
    requests = requests_module()
    base = ollama_base(payload)
    try:
        resp = requests.get(base + "/api/tags", timeout=4)
    except Exception as exc:
        raise HelperError(friendly_ollama_error(exc, base, ""))
    if resp.status_code != 200:
        raise HelperError("Ollama returned HTTP %s while listing models." % resp.status_code)
    try:
        data = resp.json()
    except Exception:
        raise HelperError("Ollama returned an unreadable model list.")
    loaded = {}
    try:
        ps_resp = requests.get(base + "/api/ps", timeout=2)
        if ps_resp.status_code == 200:
            for item in (ps_resp.json().get("models") or []):
                name = item.get("name") or item.get("model")
                if not name:
                    continue
                size = item.get("size") or 0
                vram = item.get("size_vram") or 0
                if size and vram >= size * 0.98:
                    processor = "GPU"
                elif vram > 0:
                    processor = "CPU+GPU"
                else:
                    processor = "CPU"
                loaded[name] = {"processor": processor, "size": size, "size_vram": vram}
    except Exception:
        pass
    models = []
    details = {}
    for item in data.get("models", []) or []:
        name = item.get("name") or item.get("model")
        if not name:
            continue
        d = item.get("details") or {}
        info = {
            "name": name,
            "size": item.get("size") or 0,
            "parameter_size": d.get("parameter_size") or "",
            "quantization": d.get("quantization_level") or "",
            "loaded": name in loaded,
        }
        if name in loaded:
            info["processor"] = loaded[name].get("processor") or ""
        models.append(info)
        details[name] = info
    models.sort(key=lambda m: m["name"].lower())
    emit({
        "type": "models",
        "models": [m["name"] for m in models],
        "model_details": details,
    })
    emit({"type": "done"})


def handle_clear_document_cache(payload):
    base = os.environ.get("XDG_CACHE_HOME") or os.path.join(home_dir(), ".cache")
    cache_dir = os.path.join(base, "ai-search-box@dale", "documents")
    try:
        shutil.rmtree(cache_dir)
    except FileNotFoundError:
        emit({"type": "done", "text": "Document cache was already empty."})
        return
    except OSError as exc:
        raise HelperError("Could not clear document cache: %s" % exc)
    emit({"type": "done", "text": "Document cache cleared."})


def handle_model_warmup(payload):
    requests = requests_module()
    base = ollama_base(payload)
    model = (payload.get("model") or "").strip()
    if not model:
        raise HelperError("No Ollama model is selected.")
    body = {
        "model": model,
        "messages": [{"role": "user", "content": "Hi"}],
        "stream": False,
        "keep_alive": payload.get("keep_alive") or "10m",
        "options": {"num_predict": 1},
    }
    try:
        resp = requests.post(base + "/api/chat", json=body, timeout=(5, 180))
    except Exception as exc:
        raise HelperError(friendly_ollama_error(exc, base, model))
    if resp.status_code != 200:
        detail = ""
        try:
            detail = resp.text[:300]
        except Exception:
            pass
        raise HelperError("Could not warm up model '%s' (HTTP %s): %s" % (
            model, resp.status_code, clean_text(detail) or "unknown error",
        ))
    emit({"type": "done", "text": "Model ready: " + model})


def handle_model_pull(payload):
    requests = requests_module()
    base = ollama_base(payload)
    model = (payload.get("model") or "llama3.2:1b").strip()
    if not re.match(r"^[A-Za-z0-9._:/-]+$", model):
        raise HelperError("Invalid model name.")
    try:
        resp = requests.post(
            base + "/api/pull",
            json={"name": model, "stream": True},
            stream=True,
            timeout=(5, 900),
        )
    except Exception as exc:
        raise HelperError(friendly_ollama_error(exc, base, model))
    if resp.status_code != 200:
        detail = ""
        try:
            detail = resp.text[:300]
        except Exception:
            pass
        resp.close()
        raise HelperError("Could not download model '%s' (HTTP %s): %s" % (
            model, resp.status_code, clean_text(detail) or "unknown error",
        ))
    try:
        for raw_line in resp.iter_lines(decode_unicode=True):
            if not raw_line:
                continue
            try:
                chunk = json.loads(raw_line)
            except Exception:
                continue
            if chunk.get("error"):
                raise HelperError("Download failed: %s" % chunk["error"])
            if chunk.get("done"):
                break
    except HelperError:
        raise
    except Exception as exc:
        raise HelperError("Model download interrupted: %s" % exc)
    finally:
        try:
            resp.close()
        except Exception:
            pass
    emit({"type": "done", "text": "Downloaded model: " + model})


def tool_execute(name, args, payload, apps_cache, suggestions=None):
    args = args or {}
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except Exception:
            args = {}
    roots = parse_roots(payload)
    excludes = parse_excludes(payload)
    max_results = int(payload.get("max_results") or 8)
    if name == "search_files":
        query = str(args.get("query") or "").strip()
        if not query:
            return "No query was provided."
        user_roots, name_roots, system_search = name_search_roots(payload)
        search_query, file_filters = parse_file_filters(query)
        folders_only = file_filters.get("type") == "folder"
        results = search_files_names(
            search_query, name_roots, excludes, max_results=min(max_results, 10),
            preferred_roots=user_roots, system_search=system_search,
            folders_only=folders_only, filters=file_filters,
        )
        if not results:
            return "No matching files or folders were found."
        lines = []
        for r in results:
            lines.append("%s%s" % (shorten_home(r["path"]), "/" if r["is_dir"] else ""))
        return "Matching files and folders:\n" + "\n".join(lines)
    if name == "search_file_contents":
        query = str(args.get("query") or "").strip()
        if not query:
            return "No query was provided."
        results = search_file_contents(query, roots, excludes, max_results=6, timeout=2.5)
        if not results:
            return "No file contents matched."
        lines = []
        for r in results:
            lines.append("%s (line %s): %s" % (shorten_home(r["path"]), r["line_no"], r["line"]))
        return "Matching file contents:\n" + "\n".join(lines)
    if name == "list_apps":
        query = str(args.get("query") or "").strip()
        apps = apps_cache if apps_cache is not None else list_apps()
        matches = filter_apps(apps, query) if query else apps
        if not matches:
            return "No matching installed applications were found."
        lines = []
        for a in matches[:15]:
            extra = (" - " + a["comment"]) if a.get("comment") else ""
            lines.append("%s%s" % (a["name"], extra))
        return "Installed applications:\n" + "\n".join(lines)
    if name == "read_text_file":
        raw_path = str(args.get("path") or "").strip()
        if not raw_path:
            return "No path was provided."
        path = os.path.realpath(os.path.abspath(os.path.expanduser(raw_path)))
        real_roots = [os.path.realpath(r) for r in roots]
        if not is_under_roots(path, real_roots):
            return "Refused: that path is outside the configured search folders."
        if is_excluded(path, real_roots, excludes):
            return "Refused: that folder is excluded."
        if not os.path.isfile(path):
            return "That file does not exist."
        try:
            if os.path.getsize(path) > 1024 * 1024:
                return "That file is too large to read (over 1 MB)."
            with open(path, "rb") as fh:
                raw = fh.read()
        except OSError as exc:
            return "Could not read the file: %s" % exc
        if b"\x00" in raw[:4096]:
            return "That file is not a text file."
        try:
            max_chars = int(args.get("max_chars") or 4000)
        except Exception:
            max_chars = 4000
        max_chars = max(200, min(max_chars, 6000))
        text = raw.decode("utf-8", "replace").strip()
        if len(text) > max_chars:
            text = text[:max_chars] + "\n[... truncated ...]"
        return "Contents of %s:\n%s" % (shorten_home(path), text)
    if name == "get_current_time":
        return local_datetime_report()
    if name == "get_system_info":
        return system_info_report(args.get("topic") or args.get("query") or "all", payload)
    if name == "get_weather":
        if payload.get("offline"):
            return "Offline mode is enabled; weather lookup is unavailable."
        requests = requests_module()
        try:
            return weather_report(
                requests,
                str(args.get("location") or "").strip(),
                str(payload.get("weather_location") or "").strip(),
            )
        except Exception as exc:
            if isinstance(exc, HelperError):
                raise
            raise HelperError("Weather lookup failed: %s" % exc)
    if name == "get_calendar_info":
        return calendar_report(args.get("date"))
    if name == "get_holiday":
        holiday = str(args.get("holiday") or "").strip()
        if not holiday:
            return "No holiday name was provided."
        try:
            year = int(args.get("year") or datetime.date.today().year)
        except Exception:
            year = datetime.date.today().year
        day, rule = holiday_date(holiday, year)
        if not day:
            return (
                "I don't recognize the holiday '%s'. Supported holidays include: %s."
                % (holiday, ", ".join(HOLIDAY_SEARCH_TERMS))
            )
        return "%s %d is on %s (%s)." % (holiday, year, day.strftime("%A, %B %d, %Y"), rule)
    if name == "get_moon_phase":
        return moon_phase_report(args.get("date"))
    if name == "search_mint_help":
        return search_mint_help(args.get("query"), limit=3)
    if name == "suggest_open":
        if suggestions is None:
            suggestions = []
        return suggest_open_target(args, payload, apps_cache, roots, excludes, suggestions)
    return "Unknown tool: %s" % name


def handle_ask(payload):
    query = (payload.get("query") or "").strip()
    if not query:
        raise HelperError("Type a question after ? first.")
    model = (payload.get("model") or "").strip() or "the selected model"
    enable_tools = bool(payload.get("enable_tools", True))
    intents = query_tool_intents(query)
    mint_context = mint_help_for_prompt(query) if enable_tools else ""
    date_context = local_date_context() if intents & {"time", "calendar", "holiday", "moon"} else ""
    app_context = app_recommendation_context(query, payload)
    selected_names = select_tool_names(query, mint_context, date_context) if enable_tools else []
    if app_context and enable_tools and "suggest_open" not in selected_names:
        selected_names.append("suggest_open")
    if payload.get("offline"):
        selected_names = [name for name in selected_names if name != "get_weather"]
    tools = [TOOL_BY_NAME[name] for name in selected_names if name in TOOL_BY_NAME]
    if not tools:
        tools = None
    messages = []
    system_prompt = payload.get("system_prompt")
    if not isinstance(system_prompt, str) or not system_prompt.strip():
        system_prompt = DEFAULT_SYSTEM_PROMPT
    if tools:
        prompt_l = system_prompt.lower()
        missing = []
        if "search_mint_help" in selected_names and "search_mint_help" not in system_prompt:
            missing.append("built-in Linux Mint help")
        if (
            "suggest_open" in selected_names
            and "suggest_open" not in system_prompt
            and "open button" not in prompt_l
        ):
            missing.append("clickable Open suggestions")
        if "get_system_info" in selected_names and "system status" not in prompt_l:
            missing.append("local system status")
        if missing or (
            any(name.startswith("get_") for name in selected_names)
            and "current" not in prompt_l
        ):
            system_prompt = (
                system_prompt.rstrip()
                + " Use the provided read-only tools when relevant for current facts"
                + (", " + ", ".join(missing) if missing else "")
                + ". Never invent tools."
            )
    messages.append({"role": "system", "content": system_prompt})
    history = payload.get("history") or []
    if isinstance(history, list):
        for item in history[-HISTORY_LIMIT:]:
            if not isinstance(item, dict):
                continue
            role = item.get("role")
            content = item.get("content")
            if role in ("user", "assistant") and isinstance(content, str) and content.strip():
                if len(content) > HISTORY_CHARS:
                    content = content[:HISTORY_CHARS].rstrip() + "…"
                messages.append({"role": role, "content": content})
    context_parts = []
    if mint_context:
        context_parts.append(mint_context)
    if app_context:
        context_parts.append(app_context)
    if date_context:
        context_parts.append(date_context)
    user_content = query
    if context_parts:
        user_content = "\n\n".join(context_parts) + "\n\nQuestion: " + query
    messages.append({"role": "user", "content": user_content})
    active_names = set(selected_names)
    apps_cache = None
    open_suggestions = []
    tool_rounds = 0
    cleared = False
    streamed_any = False
    fallback_rounds = 0
    pending_text = ""
    pending_visible = False
    tool_labels = {
        "search_files": "Searching your files…",
        "search_file_contents": "Searching inside files…",
        "list_apps": "Checking installed apps…",
        "read_text_file": "Reading a file…",
        "get_current_time": "Checking the clock…",
        "get_system_info": "Checking system status…",
        "get_weather": "Checking the weather…",
        "get_calendar_info": "Checking the calendar…",
        "get_holiday": "Checking the calendar…",
        "get_moon_phase": "Checking the moon phase…",
        "search_mint_help": "Looking up Linux Mint help…",
        "suggest_open": "Finding something to open…",
    }

    def on_delta(text):
        nonlocal streamed_any, pending_text, pending_visible
        if pending_visible:
            streamed_any = True
            emit({"type": "delta", "text": text})
            return
        # Hold back a possible JSON pseudo tool call so it never flashes in the UI.
        pending_text += text
        stripped = pending_text.lstrip()
        if not stripped:
            return
        if stripped.startswith("{") or stripped.startswith("```"):
            return
        pending_visible = True
        streamed_any = True
        emit({"type": "delta", "text": pending_text})
        pending_text = ""

    def clear_stream():
        nonlocal streamed_any, cleared
        if streamed_any:
            emit({"type": "clear"})
            streamed_any = False
            cleared = True

    def disable_tools_for(reason):
        nonlocal tools, fallback_rounds, active_names
        tools = None
        active_names = set()
        fallback_rounds += 1
        messages.append({
            "role": "user",
            "content": (
                "%s Do not call any tools or output JSON function calls. "
                "Answer my original question directly using your own knowledge. If it truly "
                "requires the user's local files or apps, say you cannot check them right now."
                % reason
            ),
        })

    while True:
        pending_text = ""
        pending_visible = False
        try:
            content, tool_calls = ollama_stream_chat(payload, messages, tools=tools, on_delta=on_delta)
        except HelperError as exc:
            msg = str(exc)
            if msg.startswith("__TOOLS_UNSUPPORTED__"):
                clear_stream()
                tools = None
                active_names = set()
                continue
            raise

        if not tool_calls:
            if tools is not None:
                pseudo = extract_pseudo_tool_call(content)
                if pseudo:
                    name, args = pseudo
                    if name in active_names:
                        tool_calls = [{
                            "id": "call_pseudo_%d" % tool_rounds,
                            "function": {"name": name, "arguments": args, "index": 0},
                        }]
                        content = ""
                    else:
                        clear_stream()
                        if fallback_rounds < 2:
                            disable_tools_for("The tool '%s' is not available." % name)
                            continue
                        emit({
                            "type": "done",
                            "text": "I couldn't answer that with the current model. Try rephrasing the question.",
                        })
                        return
            if not tool_calls:
                final = content.strip()
                for option in wallpaper_open_options(query, final) + diagnostic_open_options(query, final):
                    emit({"type": "open_option", "option": option})
                emit({"type": "done", "text": final})
                return

        # The model asked to use tools (natively or as printed JSON). Discard any
        # streamed preamble and run only the read-only tools we actually provide.
        unknown = [tool_call_name(c) for c in tool_calls if tool_call_name(c) not in active_names]
        if unknown:
            clear_stream()
            if tools is not None and fallback_rounds < 2:
                disable_tools_for("The tool(s) %s are not available." % ", ".join(sorted(set(unknown))))
                continue
            valid = [c for c in tool_calls if tool_call_name(c) in active_names]
            if not valid:
                emit({
                    "type": "done",
                    "text": "I couldn't answer that with the current model. Try rephrasing the question.",
                })
                return
            tool_calls = valid

        if streamed_any or tool_rounds == 0:
            emit({"type": "clear"})
            streamed_any = False
            cleared = True
        assistant = {"role": "assistant", "content": content or ""}
        assistant["tool_calls"] = tool_calls
        messages.append(assistant)
        for call in tool_calls:
            fn = call.get("function") or {}
            name = tool_call_name(call)
            args = fn.get("arguments")
            emit({"type": "status", "text": tool_labels.get(name, "Using %s…" % (name or "a tool"))})
            if name in ("list_apps", "suggest_open") and apps_cache is None:
                try:
                    apps_cache = list_apps()
                except Exception:
                    apps_cache = []
            before_count = len(open_suggestions)
            try:
                result = tool_execute(name, args, payload, apps_cache, open_suggestions)
            except HelperError as exc:
                result = "Tool error: %s" % exc
            except Exception as exc:
                result = "Tool error: %s" % exc
            if len(open_suggestions) > before_count:
                for option in open_suggestions[before_count:]:
                    emit({"type": "open_option", "option": option})
            tool_msg = {"role": "tool", "content": result, "tool_name": name}
            if call.get("id"):
                tool_msg["tool_call_id"] = call["id"]
            messages.append(tool_msg)
        tool_rounds += 1
        if tool_rounds >= 4:
            tools = None
            active_names = set()
            messages.append({
                "role": "user",
                "content": "Using the information above, give the final answer to my original question now. Do not call more tools.",
            })
        emit({"type": "status", "text": "Thinking with %s…" % model})


# ---------------------------------------------------------------------------
# Web search and page summaries
# ---------------------------------------------------------------------------

def normalize_ddg_url(href):
    href = (href or "").strip()
    if not href:
        return ""
    if href.startswith("//"):
        href = "https:" + href
    try:
        parsed = urllib.parse.urlparse(href)
    except Exception:
        return ""
    if parsed.netloc.endswith("duckduckgo.com") and parsed.path.startswith("/l/"):
        qs = urllib.parse.parse_qs(parsed.query)
        if "uddg" in qs and qs["uddg"]:
            return qs["uddg"][0]
    return href


def ddg_search(query, limit=8):
    requests = requests_module()
    from bs4 import BeautifulSoup
    headers = {"User-Agent": UA}
    response = None
    last_error = None
    for attempt in range(2):
        try:
            if attempt == 0:
                response = requests.post(
                    "https://html.duckduckgo.com/html/",
                    data={"q": query},
                    headers=headers,
                    timeout=10,
                )
            else:
                response = requests.get(
                    "https://html.duckduckgo.com/html/",
                    params={"q": query},
                    headers=headers,
                    timeout=10,
                )
        except Exception as exc:
            last_error = exc
            response = None
        if response is not None and response.status_code == 200:
            break
        if attempt == 0:
            time.sleep(1.0)
    if response is None:
        raise HelperError("DuckDuckGo search failed: %s" % last_error, fallback="web")
    if response.status_code != 200:
        raise HelperError(
            "DuckDuckGo returned HTTP %s (it may be rate-limiting requests; try again shortly)."
            % response.status_code,
            fallback="web",
        )
    soup = BeautifulSoup(response.text, "html.parser")
    results = []
    seen = set()
    for node in soup.select(".result"):
        classes = node.get("class") or []
        if "result--ad" in classes:
            continue
        link = node.select_one("a.result__a")
        if not link:
            continue
        url = normalize_ddg_url(link.get("href"))
        if not url.startswith(("http://", "https://")):
            continue
        if "duckduckgo.com" in urllib.parse.urlparse(url).netloc:
            continue
        if url in seen:
            continue
        seen.add(url)
        title = clean_text(link.get_text(" ", strip=True)) or url
        snippet_el = node.select_one(".result__snippet")
        snippet = clean_text(snippet_el.get_text(" ", strip=True)) if snippet_el else ""
        results.append({"title": title, "url": url, "snippet": snippet})
        if len(results) >= limit:
            break
    if not results:
        raise HelperError(
            "DuckDuckGo returned no results (it may be rate-limiting requests).",
            fallback="web",
        )
    return results


def bing_search(query, limit=8):
    """Secondary keyless web search used only when DuckDuckGo is rate-limiting."""
    requests = requests_module()
    from bs4 import BeautifulSoup
    try:
        resp = requests.get(
            "https://www.bing.com/search",
            params={"q": query, "setlang": "en"},
            headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"},
            timeout=10,
        )
    except Exception as exc:
        raise HelperError("Bing search failed: %s" % exc, fallback="web")
    if resp.status_code != 200:
        raise HelperError("Bing returned HTTP %s." % resp.status_code, fallback="web")
    soup = BeautifulSoup(resp.text, "html.parser")
    results = []
    seen = set()
    for node in soup.select("li.b_algo"):
        link = node.select_one("h2 a")
        if not link:
            continue
        href = (link.get("href") or "").strip()
        url = ""
        try:
            parsed = urllib.parse.urlparse(href)
            qs = urllib.parse.parse_qs(parsed.query)
            if "bing.com" in parsed.netloc and "u" in qs:
                encoded = qs["u"][0]
                if encoded.startswith("a1"):
                    encoded = encoded[2:]
                    encoded += "=" * (-len(encoded) % 4)
                    url = base64.urlsafe_b64decode(encoded).decode("utf-8", "replace")
                elif encoded.startswith("http"):
                    url = encoded
            else:
                url = href
        except Exception:
            url = ""
        if not url.startswith(("http://", "https://")):
            continue
        if "bing.com" in urllib.parse.urlparse(url).netloc:
            continue
        if url in seen:
            continue
        seen.add(url)
        title = clean_text(link.get_text(" ", strip=True)) or url
        snippet_el = node.select_one(".b_caption p") or node.select_one("p")
        snippet = clean_text(snippet_el.get_text(" ", strip=True)) if snippet_el else ""
        results.append({"title": title, "url": url, "snippet": snippet})
        if len(results) >= limit:
            break
    if not results:
        raise HelperError("Bing returned no parseable results.", fallback="web")
    return results


def searxng_search(query, base, limit=8):
    requests = requests_module()
    base = (base or "").strip().rstrip("/")
    if not re.match(r"^https?://", base, re.I):
        raise HelperError("SearXNG URL must start with http:// or https://")
    try:
        resp = requests.get(
            base + "/search",
            params={"q": query, "format": "json", "language": "en"},
            headers={"User-Agent": UA, "Accept": "application/json"},
            timeout=10,
        )
    except Exception as exc:
        raise HelperError("SearXNG request failed: %s" % exc)
    if resp.status_code != 200:
        raise HelperError("SearXNG returned HTTP %s." % resp.status_code)
    try:
        data = resp.json()
    except Exception:
        raise HelperError("SearXNG did not return JSON; enable its JSON search API.")
    results = []
    for item in data.get("results", []) or []:
        url = (item.get("url") or "").strip()
        title = clean_text(item.get("title") or "")
        if not url or not title:
            continue
        results.append({
            "title": title,
            "url": url,
            "snippet": clean_text(item.get("content") or item.get("snippet") or ""),
        })
        if len(results) >= limit:
            break
    if not results:
        raise HelperError("SearXNG returned no results.")
    return results


def web_search(query, limit=8, searxng_url=""):
    """SearXNG when configured, otherwise DuckDuckGo with Bing fallback."""
    searx_error = None
    if (searxng_url or "").strip():
        try:
            results = searxng_search(query, searxng_url, limit=limit)
            for item in results:
                item["engine"] = "SearXNG"
            return results
        except HelperError as exc:
            searx_error = exc
            emit({"type": "status", "text": "SearXNG unavailable; trying DuckDuckGo…"})
    try:
        results = ddg_search(query, limit=limit)
        for item in results:
            item["engine"] = "DuckDuckGo"
        return results
    except HelperError as ddg_error:
        emit({"type": "status", "text": "DuckDuckGo is busy; trying Bing…"})
        try:
            results = bing_search(query, limit=limit)
            for item in results:
                item["engine"] = "Bing"
            return results
        except HelperError as bing_error:
            prefix = ("SearXNG: %s " % searx_error) if searx_error else ""
            raise HelperError(
                "Web search failed. %s%s %s" % (prefix, ddg_error, bing_error), fallback="web"
            )


def handle_web(payload):
    if payload.get("offline"):
        raise HelperError("Offline mode is enabled; web search is disabled.", fallback="web")
    query = (payload.get("query") or "").strip()
    if not query:
        raise HelperError("Type something to search the web for.", fallback="web")
    limit = int(payload.get("max_web_results") or 8)
    limit = max(1, min(limit, 15))
    searxng_url = (payload.get("searxng_url") or "").strip()
    emit({"type": "status", "text": "Searching SearXNG…" if searxng_url else "Searching DuckDuckGo…"})
    results = web_search(query, limit=limit, searxng_url=searxng_url)
    emit({"type": "web_results", "results": results})
    emit({"type": "done", "results": results})


def fetch_page_text(url, max_chars=2200):
    requests = requests_module()
    from bs4 import BeautifulSoup
    try:
        resp = requests.get(
            url,
            headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"},
            timeout=(4, 8),
            stream=True,
            allow_redirects=True,
        )
    except Exception:
        return None
    try:
        if resp.status_code != 200:
            return None
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if ctype and ("html" not in ctype and "text/plain" not in ctype and "xml" not in ctype):
            return None
        chunks = []
        total = 0
        for chunk in resp.iter_content(chunk_size=16384):
            if not chunk:
                continue
            chunks.append(chunk)
            total += len(chunk)
            if total >= 1200 * 1024:
                break
        raw = b"".join(chunks)
        if not raw:
            return None
        charset = None
        if "charset=" in ctype:
            charset = ctype.split("charset=", 1)[1].split(";", 1)[0].strip().strip('"\'')
        if not charset:
            m = re.search(br"charset=[\"']?([A-Za-z0-9_\-]+)", raw[:4096], re.I)
            if m:
                charset = m.group(1).decode("ascii", "ignore")
        try:
            text = raw.decode(charset or "utf-8", "replace")
        except (LookupError, UnicodeError):
            text = raw.decode("utf-8", "replace")
        final_url = resp.url or url
    except Exception:
        return None
    finally:
        try:
            resp.close()
        except Exception:
            pass
    try:
        soup = BeautifulSoup(text, "html.parser")
    except Exception:
        return None
    for tag in soup(["script", "style", "noscript", "svg", "template", "iframe", "canvas",
                     "form", "button", "select", "textarea", "nav", "header", "footer", "aside"]):
        tag.decompose()
    title = clean_text(soup.title.get_text(" ", strip=True)) if soup.title else ""
    container = soup.find("article") or soup.find("main") or soup.body or soup
    pieces = []
    for tag in container.find_all(["p", "h1", "h2", "h3", "li", "blockquote", "pre"]):
        piece = clean_text(tag.get_text(" ", strip=True))
        if piece and (len(piece) >= 25 or tag.name in ("h1", "h2", "h3")):
            pieces.append(piece)
    text = "\n".join(pieces)
    if len(text) < 200:
        text = clean_text(container.get_text(" ", strip=True))
    text = re.sub(r"\n{2,}", "\n", text).strip()
    if len(text) > max_chars:
        text = text[:max_chars].rsplit(" ", 1)[0] + " […]"
    if not text:
        return None
    return {"url": final_url, "title": title, "text": text}


def is_pdf_url(url):
    try:
        parsed = urllib.parse.urlparse(url)
        return parsed.path.lower().endswith(".pdf")
    except Exception:
        return False


def fetch_pdf_url_text(url, max_chars=5000):
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        return None
    requests = requests_module()
    try:
        resp = requests.get(
            url,
            headers={"User-Agent": UA, "Accept": "application/pdf,*/*;q=0.8"},
            timeout=(4, 15),
            stream=True,
            allow_redirects=True,
        )
    except Exception:
        return None
    tmp_path = ""
    try:
        if resp.status_code != 200:
            return None
        chunks = []
        total = 0
        for chunk in resp.iter_content(chunk_size=32768):
            if not chunk:
                continue
            chunks.append(chunk)
            total += len(chunk)
            if total >= 20 * 1024 * 1024:
                break
        raw = b"".join(chunks)
        if not raw:
            return None
        fd, tmp_path = tempfile.mkstemp(prefix="ai-search-", suffix=".pdf")
        with os.fdopen(fd, "wb") as fh:
            fh.write(raw)
        final_url = getattr(resp, "url", None) or url
        res = subprocess.run(
            [pdftotext, "-layout", tmp_path, "-"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=8,
        )
        if res.returncode != 0 or not res.stdout:
            return None
        text = res.stdout.decode("utf-8", "replace").strip()
        if not text:
            return None
        if len(text) > max_chars:
            text = text[:max_chars].rsplit(" ", 1)[0] + " […]"
        title = os.path.basename(urllib.parse.urlparse(final_url).path) or final_url
        return {"url": final_url, "title": title, "text": text}
    except Exception:
        return None
    finally:
        try:
            resp.close()
        except Exception:
            pass
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def extract_direct_url(query):
    text = (query or "").strip()
    if not text:
        return ""
    m = re.search(r"https?://[^\s<>\"']+", text, re.I)
    if m:
        url = m.group(0).rstrip(".,);]}\"'")
        try:
            parsed = urllib.parse.urlparse(url)
            if parsed.scheme in ("http", "https") and parsed.netloc:
                return url
        except Exception:
            return ""
        return ""
    if re.fullmatch(r"(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:/\S*)?", text, re.I):
        return "https://" + text
    return ""


def handle_web_ai(payload):
    if payload.get("offline"):
        raise HelperError("Offline mode is enabled; web search is disabled.", fallback="web")
    query = (payload.get("query") or "").strip()
    if not query:
        raise HelperError("Type a question to search and summarize.", fallback="web")
    page_count = int(payload.get("web_summary_pages") or 3)
    page_count = max(1, min(page_count, 5))
    direct_url = extract_direct_url(query)
    searxng_url = (payload.get("searxng_url") or "").strip()
    sources = []
    context_parts = []
    summary_question = query
    if direct_url:
        emit({"type": "status", "text": "Reading PDF…" if is_pdf_url(direct_url) else "Reading page…"})
        if is_pdf_url(direct_url):
            page = fetch_pdf_url_text(direct_url, max_chars=5000)
            if not page and not shutil.which("pdftotext"):
                raise HelperError(
                    "PDF URL summaries need pdftotext (install poppler-utils).",
                    fallback="web",
                )
        else:
            page = fetch_page_text(direct_url, max_chars=5000)
        if not page:
            raise HelperError(
                "Could not read that page (%s). It may block automated reading, require login, or not be HTML/PDF."
                % direct_url,
                fallback="web",
            )
        title = page.get("title") or direct_url
        url = page.get("url") or direct_url
        sources.append({"index": 1, "title": title, "url": url, "snippet": ""})
        context_parts.append(
            "[1] %s\nURL: %s\nPage excerpt:\n%s\n" % (title, url, page.get("text", ""))
        )
        if query.lower() != direct_url.lower():
            summary_question = query
        else:
            summary_question = "Summarize this page and its main points."
    else:
        emit({"type": "status", "text": "Searching SearXNG…" if searxng_url else "Searching DuckDuckGo…"})
        results = web_search(query, limit=max(6, page_count + 3), searxng_url=searxng_url)
        candidates = results[:page_count + 2]
        emit({"type": "status", "text": "Reading top pages…"})
        fetched = []
        if candidates:
            with ThreadPoolExecutor(max_workers=min(4, len(candidates))) as pool:
                futures = {pool.submit(fetch_page_text, item["url"]): idx for idx, item in enumerate(candidates)}
                by_index = {}
                for fut in as_completed(futures):
                    idx = futures[fut]
                    try:
                        page = fut.result()
                    except Exception:
                        page = None
                    if page:
                        by_index[idx] = page
                for idx in sorted(by_index):
                    fetched.append((candidates[idx], by_index[idx]))
                    if len(fetched) >= page_count:
                        break
        if candidates and not fetched:
            emit({"type": "status", "text": "Could not read result pages; using search snippets…"})
        if fetched:
            for idx, (result, page) in enumerate(fetched, start=1):
                title = page.get("title") or result["title"]
                url = result["url"]
                snippet = result.get("snippet", "")
                sources.append({"index": idx, "title": title, "url": url, "snippet": snippet})
                excerpt = page.get("text", "")
                context_parts.append(
                    "[%d] %s\nURL: %s\nSearch snippet: %s\nPage excerpt:\n%s\n" % (idx, title, url, snippet, excerpt)
                )
        else:
            for idx, result in enumerate(results[:page_count], start=1):
                sources.append({"index": idx, "title": result["title"], "url": result["url"],
                                "snippet": result.get("snippet", "")})
                context_parts.append(
                    "[%d] %s\nURL: %s\nSearch snippet: %s\n" % (idx, result["title"], result["url"], result.get("snippet", ""))
                )
    emit({"type": "sources", "sources": sources})
    emit({"type": "status", "text": "Summarizing with %s…" % ((payload.get("model") or "").strip() or "Ollama")})
    context = "\n".join(context_parts)
    if len(context) > 14000:
        context = context[:14000] + "\n[... more excerpts truncated ...]"
    messages = [
        {"role": "system", "content": WEB_SUMMARY_SYSTEM},
        {"role": "user", "content": "Question: %s\n\nSources:\n%s" % (summary_question, context)},
    ]

    def on_delta(text):
        emit({"type": "delta", "text": text})

    content, _ = ollama_stream_chat(payload, messages, tools=None, on_delta=on_delta)
    final = content.strip()
    emit({"type": "done", "text": final, "sources": sources})


# ---------------------------------------------------------------------------
# Dispatch
# ---------------------------------------------------------------------------

def dispatch(payload):
    action = payload.get("action")
    if action == "apps":
        emit({"type": "apps", "apps": list_apps()})
        emit({"type": "done"})
    elif action == "local":
        handle_local(payload)
    elif action == "calc":
        query = payload.get("query") or ""
        result = safe_local_result(query)
        emit({"type": "calc", "query": query, "result": result})
        emit({"type": "done"})
    elif action == "ask":
        handle_ask(payload)
    elif action == "web":
        handle_web(payload)
    elif action == "web_ai":
        handle_web_ai(payload)
    elif action == "models":
        handle_models(payload)
    elif action == "model_warmup":
        handle_model_warmup(payload)
    elif action == "model_pull":
        handle_model_pull(payload)
    elif action == "clear_document_cache":
        handle_clear_document_cache(payload)
    else:
        raise HelperError("Unknown action: %s" % action)


def main():
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception as exc:
        emit({"type": "error", "message": "Invalid request: %s" % exc})
        emit({"type": "done"})
        return
    try:
        dispatch(payload)
    except HelperError as exc:
        event = {"type": "error", "message": str(exc)}
        if getattr(exc, "fallback", None):
            event["fallback"] = exc.fallback
        emit(event)
        emit({"type": "done"})
    except SystemExit:
        raise
    except Exception as exc:
        emit({"type": "error", "message": "Unexpected error: %s" % exc})
        emit({"type": "done"})


if __name__ == "__main__":
    main()
