#!/usr/bin/env python3
"""Connects Claude Code to Taskbar Widgets (used by the Connect button in the settings).

  python3 claude_setup.py status | connect | disconnect

"connect" adds the bundled status line script and the activity hooks to
~/.claude/settings.json. A status line you already have keeps working: it is
chained. The file is backed up beside itself first, and "disconnect" takes out
only what "connect" added.
"""
import json
import os
import shlex
import shutil
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
CLAUDE_DIR = os.path.expanduser("~/.claude")
SETTINGS = os.path.join(CLAUDE_DIR, "settings.json")
LINE = os.path.join(HERE, "claude-statusline.py")
HOOK = os.path.join(HERE, "claude-activity.py")
EVENTS = ("UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SessionStart", "SessionEnd")
CACHE = os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache")
LIMIT_FILES = (os.path.join(CACHE, "taskbar-widgets", "claude-limits.json"),
               os.path.join(CACHE, "claude-usage", "limits.json"),
               os.path.expanduser("~/.claude/usage-widget.json"))


class SetupError(Exception):
    pass


def _load():
    try:
        with open(SETTINGS) as f:
            data = json.load(f)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as e:
        raise SetupError("Could not read %s (%s). Nothing was changed." % (SETTINGS, e))
    if not isinstance(data, dict):
        raise SetupError("%s is not in the expected format. Nothing was changed." % SETTINGS)
    return data


def _save(data):
    path = os.path.realpath(SETTINGS)
    tmp = path + ".taskbar-widgets-tmp"
    try:
        if os.path.exists(path):
            keep = base = path + time.strftime(".taskbar-widgets-backup-%Y%m%d-%H%M%S")
            n = 1
            while os.path.exists(keep):
                n += 1
                keep = "%s-%d" % (base, n)
            shutil.copy2(path, keep)
        with open(tmp, "w") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
            f.write("\n")
        if os.path.exists(path):
            shutil.copymode(path, tmp)
        os.replace(tmp, path)
    except OSError as e:
        raise SetupError("Could not write %s (%s)." % (SETTINGS, e))


def _is_hook(h):
    return isinstance(h, dict) and "claude-activity.py" in str(h.get("command", ""))


def _line_command(data):
    line = data.get("statusLine")
    return str(line.get("command") or "") if isinstance(line, dict) else ""


def last_reading():
    """Time of the saved limit reading the applet uses, or None."""
    for path in LIMIT_FILES:
        try:
            with open(path) as f:
                data = json.load(f)
            if (data.get("rate_limits") or data).get("seven_day"):
                return data.get("saved_at") or os.path.getmtime(path)
        except (OSError, ValueError, AttributeError):
            continue
    return None


def status():
    """installed: Claude Code has been used here. ours: our status line is set."""
    try:
        ours = "claude-statusline.py" in _line_command(_load())
    except SetupError:
        ours = False
    return {"installed": os.path.isdir(CLAUDE_DIR), "ours": ours, "last": last_reading()}


def connect():
    if not os.path.isdir(CLAUDE_DIR):
        raise SetupError("Claude Code was not found on this computer. Install it and open it once first.")
    data = _load()
    before = json.dumps(data)
    old = _line_command(data)
    if "claude-statusline.py" not in old:
        cmd = "python3 " + shlex.quote(LINE)
        if old.strip():
            cmd += " --chain " + shlex.quote(old)
        line = data.get("statusLine")
        data["statusLine"] = dict(line if isinstance(line, dict) else {}, type="command", command=cmd)
    hooks = data.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        raise SetupError("The hooks in %s are not in the expected format. Nothing was changed." % SETTINGS)
    for ev in EVENTS:
        groups = hooks.setdefault(ev, [])
        if not isinstance(groups, list):
            raise SetupError("The hooks in %s are not in the expected format. Nothing was changed." % SETTINGS)
        if any(_is_hook(h) for g in groups if isinstance(g, dict) for h in g.get("hooks") or []):
            continue
        group = {"hooks": [{"type": "command", "command": "python3 -I -S " + shlex.quote(HOOK), "timeout": 5, "async": True}]}
        if ev.endswith("ToolUse"):
            group["matcher"] = "*"
        groups.append(group)
    if json.dumps(data) != before:
        _save(data)


def disconnect():
    data = _load()
    before = json.dumps(data)
    cmd = _line_command(data)
    if "claude-statusline.py" in cmd:
        try:
            argv = shlex.split(cmd)
        except ValueError:
            argv = []
        if "--chain" in argv[:-1]:
            data["statusLine"]["command"] = argv[argv.index("--chain") + 1]
        else:
            del data["statusLine"]
    hooks = data.get("hooks")
    if isinstance(hooks, dict):
        for ev in list(hooks):
            if not isinstance(hooks[ev], list):
                continue
            kept = []
            for g in hooks[ev]:
                if isinstance(g, dict) and any(_is_hook(h) for h in g.get("hooks") or []):
                    g["hooks"] = [h for h in g["hooks"] if not _is_hook(h)]
                    if not g["hooks"]:
                        continue
                kept.append(g)
            if kept:
                hooks[ev] = kept
            else:
                del hooks[ev]
        if not hooks:
            del data["hooks"]
    if json.dumps(data) != before:
        _save(data)


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "status"
    try:
        if what == "connect":
            connect()
        elif what == "disconnect":
            disconnect()
        elif what != "status":
            sys.exit(__doc__)
        print(json.dumps(status()))
    except SetupError as e:
        sys.exit(str(e))
