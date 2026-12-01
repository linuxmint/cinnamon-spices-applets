#!/usr/bin/python3
"""统计可用更新数（供顶栏"更新管理器"按钮使用）。

口径与 mintupdate 托盘一致，三个来源相加：
  APT       直接复用 mintupdate 的 checkAPT（含黑名单/内核规则/优先级更新）
  Cinnamon  cinnamon.UpdateManager（spice 缓存超过 6 小时才联网刷新）
  Flatpak   flatpak remote-ls --updates

输出一行 JSON：{"total": N, "apt": a, "cinnamon": c, "flatpak": f}
任何一项失败都只把该项记 0，不影响其它项和整体输出。
"""

import json
import os
import subprocess
import sys
import time

MINTUPDATE_DIR = "/usr/lib/linuxmint/mintUpdate"
SPICE_CACHE_MAX_AGE = 6 * 3600


def get_settings():
    """返回 com.linuxmint.updates 设置对象；schema 缺失时返回 None。"""
    try:
        import gi
        gi.require_version("Gio", "2.0")
        from gi.repository import Gio
        return Gio.Settings(schema_id="com.linuxmint.updates")
    except Exception:
        return None


def get_blacklist(settings):
    """读取 mintupdate 的黑名单（schema 缺失时返回空表）。"""
    try:
        return settings.get_strv("blacklisted-packages")
    except Exception:
        return []


def get_bool(settings, key, default=True):
    """读取 mintupdate 的开关；缺失时按默认值处理。"""
    try:
        return settings.get_boolean(key)
    except Exception:
        return default


def count_apt():
    """APT 更新数：直接调用 mintupdate 的检查逻辑，口径与它完全一致。

    返回 (更新数, 是否包含 mintupdate 自身更新)：后者为真时 mintupdate 托盘
    只显示这一项，不再统计 Flatpak/Cinnamon 更新（见 mintupdate show_updates）。
    """
    if not os.path.isdir(MINTUPDATE_DIR):
        return 0, False
    if MINTUPDATE_DIR not in sys.path:
        sys.path.insert(0, MINTUPDATE_DIR)
    try:
        import checkAPT
        check = checkAPT.APTCheck()
        check.find_changes()
        self_update = any(name in checkAPT.PRIORITY_UPDATES for name in check.updates)
        return len(check.updates), self_update
    except Exception:
        return 0, False


def _spice_index_path():
    try:
        import gi
        gi.require_version("GLib", "2.0")
        from gi.repository import GLib
        base = GLib.get_user_cache_dir()
    except Exception:
        base = os.path.expanduser("~/.cache")
    return os.path.join(base, "cinnamon", "spices", "applet", "index.json")


def count_cinnamon(blacklist):
    """Cinnamon spice 更新数。缓存过期时顺手刷新一次（最多 6 小时一次）。"""
    try:
        import cinnamon
        mgr = cinnamon.UpdateManager()
        idx = _spice_index_path()
        stale = True
        try:
            stale = (not os.path.exists(idx) or
                     time.time() - os.path.getmtime(idx) > SPICE_CACHE_MAX_AGE)
        except Exception:
            pass
        if stale:
            try:
                mgr.refresh_all_caches(False)
            except Exception:
                pass
        updates = mgr.get_updates()
    except Exception:
        return 0

    count = 0
    for update in updates:
        uuid = getattr(update, "uuid", "")
        version = getattr(update, "new_version", "")
        # mintupdate 的黑名单按 uuid 或 "uuid=version" 精确匹配
        if uuid in blacklist or ("%s=%s" % (uuid, version)) in blacklist:
            continue
        count += 1
    return count


def count_flatpak(blacklist):
    """Flatpak 更新数：remote-ls 只读本地 remote 元数据，不做网络刷新。"""
    try:
        proc = subprocess.run(
            ["flatpak", "remote-ls", "--updates", "--columns=ref"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=20, encoding="utf-8", errors="replace")
    except Exception:
        return 0

    count = 0
    for line in (proc.stdout or "").splitlines():
        ref = line.strip()
        if not ref:
            continue
        parts = ref.split("/")
        app_id = parts[1] if len(parts) > 1 else ref
        if app_id in blacklist or ref in blacklist:
            continue
        count += 1
    return count


def main():
    settings = get_settings()
    blacklist = get_blacklist(settings)
    apt, self_update = count_apt()
    spices = 0
    flatpak = 0
    if not self_update:
        if get_bool(settings, "show-cinnamon-updates"):
            spices = count_cinnamon(blacklist)
        if get_bool(settings, "show-flatpak-updates"):
            flatpak = count_flatpak(blacklist)
    print(json.dumps({
        "total": apt + spices + flatpak,
        "apt": apt,
        "cinnamon": spices,
        "flatpak": flatpak,
    }))
    return 0


if __name__ == "__main__":
    sys.exit(main())
