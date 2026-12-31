#!/usr/bin/env python3
"""Claude Code status line that also feeds the Taskbar Widgets panel applet.

Claude Code passes a JSON blob on stdin to its statusLine command. On plans
with usage limits it includes `rate_limits.seven_day`
(`used_percentage`, `resets_at` in epoch seconds). This script saves those to
  ~/.cache/taskbar-widgets/claude-limits.json
which the applet reads, and prints a short status line.

Set it up in ~/.claude/settings.json:
  "statusLine": {
    "type": "command",
    "command": "python3 ~/.local/share/cinnamon/applets/taskbar-widgets@puneet/claude-statusline.py"
  }

Already have a status line? Keep it and chain it:
  "command": "python3 .../claude-statusline.py --chain 'your existing command'"
The JSON is passed on to that command and its output is printed instead.

The figures only refresh while a Claude Code session is open.
"""
import json
import os
import subprocess
import sys
import time

CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "taskbar-widgets")
OUT = os.path.join(CACHE, "claude-limits.json")


SESSIONS = os.path.join(CACHE, "claude-limit-sessions.json")


def _write(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def freshest(sid, limits):
    """Each open session reports the limits it saw on its own last request, so
    an idle session can hold an old figure. Remember when each session's weekly
    reading last changed and use the session whose reading changed most
    recently: the newest word from the server, whether usage went up or the
    week was reset down without moving its reset time."""
    now = time.time()
    try:
        with open(SESSIONS) as f:
            db = json.load(f)
        if not isinstance(db, dict):
            db = {}
    except (OSError, ValueError):
        db = {}
    week = limits.get("seven_day") or {}
    key = [week.get("used_percentage"), week.get("resets_at")]
    old = db.get(sid)
    if not isinstance(old, dict) or old.get("v") != key:
        db[sid] = {"v": key, "changed": now, "limits": limits}
    else:
        old["limits"] = limits
    db = {k: v for k, v in db.items() if isinstance(v, dict) and now - v.get("changed", 0) < 8 * 86400}

    def live(v):
        r = ((v.get("limits") or {}).get("seven_day") or {}).get("resets_at")
        return not isinstance(r, (int, float)) or r > now

    pool = [v for v in db.values() if live(v)] or [db[sid]]
    best = max(pool, key=lambda v: (v.get("changed", 0),
                                    ((v.get("limits") or {}).get("seven_day") or {}).get("used_percentage") or 0))
    _write(SESSIONS, db)
    return best["limits"]


def save(sid, limits):
    os.makedirs(CACHE, exist_ok=True)
    limits = freshest(sid, {k: v for k, v in limits.items() if k == "seven_day"})
    _write(OUT, {"saved_at": time.time(), "rate_limits": limits})
    return limits


def main():
    raw = sys.stdin.read()
    try:
        info = json.loads(raw)
    except ValueError:
        info = {}
    limits = info.get("rate_limits") or {}
    if limits:
        try:
            limits = save(info.get("session_id") or "unknown", limits)
        except OSError:
            pass

    if "--chain" in sys.argv:
        i = sys.argv.index("--chain")
        if i + 1 < len(sys.argv):
            r = subprocess.run(sys.argv[i + 1], shell=True, input=raw, text=True, capture_output=True)
            sys.stdout.write(r.stdout)
            return

    parts = []
    model = (info.get("model") or {}).get("display_name")
    if model:
        parts.append(model)
    win = limits.get("seven_day")
    if isinstance(win, dict) and win.get("used_percentage") is not None:
        parts.append("wk %d%%" % round(win["used_percentage"]))
    print(" | ".join(parts) or "Claude")


if __name__ == "__main__":
    main()
