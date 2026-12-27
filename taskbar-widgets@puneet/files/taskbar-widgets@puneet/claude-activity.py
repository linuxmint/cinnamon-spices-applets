#!/usr/bin/env python3
"""Claude Code hook for the Taskbar Widgets "Claude buddy" widget.

Records whether each Claude Code session is working, waiting for you or idle
in ~/.cache/taskbar-widgets/claude-activity.json, which the applet reads. Add it to
~/.claude/settings.json for these events (see README):
UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop, SessionStart, SessionEnd.

It never prints anything and always exits 0, so it cannot block Claude Code.
"""
import fcntl
import json
import os
import sys
import time

CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "taskbar-widgets")
FILE = os.path.join(CACHE, "claude-activity.json")
KEEP_SECS = 24 * 3600


def claude_pid():
    """PID of the Claude Code process that ran this hook (walks up the parents)."""
    pid = os.getppid()
    for _ in range(8):
        try:
            with open("/proc/%d/comm" % pid) as f:
                if f.read().strip() in ("claude", "claude-code"):
                    return pid
            with open("/proc/%d/stat" % pid) as f:
                pid = int(f.read().rsplit(")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            return None
        if pid <= 1:
            return None
    return None


def new_state(ev, data, old):
    if ev in ("UserPromptSubmit", "PostToolUse"):
        return "busy"
    if ev == "PreToolUse":
        return "waiting" if data.get("tool_name") == "AskUserQuestion" else "busy"
    if ev in ("Stop", "SessionStart"):
        return "idle"
    if ev == "Notification":
        kind = data.get("notification_type") or ""
        msg = (data.get("message") or "").lower()
        if kind in ("permission_prompt", "elicitation_dialog") or "permission" in msg:
            return "waiting"
        return old or "idle"
    return old


def main():
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return
    sid = data.get("session_id")
    ev = data.get("hook_event_name")
    if not sid or not ev:
        return
    os.makedirs(CACHE, exist_ok=True)
    with open(FILE + ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            with open(FILE) as f:
                db = json.load(f)
            sessions = db.get("sessions", {})
        except (OSError, ValueError, AttributeError):
            sessions = {}
        now = time.time()
        if ev == "SessionEnd":
            sessions.pop(sid, None)
        else:
            old = sessions.get(sid, {})
            st = new_state(ev, data, old.get("state"))
            if st:
                sessions[sid] = {"state": st, "t": round(now, 1),
                                 "pid": old.get("pid") or claude_pid(),
                                 "cwd": data.get("cwd") or old.get("cwd")}
        sessions = {k: v for k, v in sessions.items()
                    if isinstance(v, dict) and now - v.get("t", 0) < KEEP_SECS}
        tmp = FILE + ".tmp"
        with open(tmp, "w") as f:
            json.dump({"sessions": sessions, "saved_at": round(now, 1)}, f)
        os.replace(tmp, FILE)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
