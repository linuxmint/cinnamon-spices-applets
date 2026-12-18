"""把 Database 以 D-Bus（session bus）暴露給 Cinnamon applet 與其他獨立程序。

bus name: org.healthtick.Service   path: /org/healthtick/Service   interface: org.healthtick.Service1
所有 SQLite I/O 都在本程序內，applet 只做非阻塞的 D-Bus 非同步呼叫。
時間以 Unix epoch 秒（int64）傳遞，-1 代表「無」。
"""
import json
import sys

from gi.repository import Gio, GLib

from .db import Database
from . import badges, i18n
from .stats import build_stats

LANGUAGE_KEY = "ui_language"   # 上游沒有的鍵；上游的 language 鍵（system/zh/en）不動，以免兩平台共用資料庫時互相干擾
BUS_NAME = "org.healthtick.Service"
OBJECT_PATH = "/org/healthtick/Service"
IFACE = "org.healthtick.Service1"
ERROR_NAME = "org.healthtick.Service.Error"

INTROSPECTION = """
<node>
  <interface name="org.healthtick.Service1">
    <method name="GetConfig">   <arg type="s" name="key" direction="in"/>
                                <arg type="s" name="default" direction="in"/>
                                <arg type="s" name="value" direction="out"/></method>
    <method name="SetConfig">   <arg type="s" name="key" direction="in"/>
                                <arg type="s" name="value" direction="in"/></method>
    <method name="GetAllConfig"><arg type="a{ss}" name="config" direction="out"/></method>
    <method name="AddRecord">   <arg type="s" name="date" direction="in"/></method>
    <method name="TodayCount">  <arg type="i" name="count" direction="out"/></method>
    <method name="CountForDate"><arg type="s" name="date" direction="in"/>
                                <arg type="i" name="count" direction="out"/></method>
    <method name="StartSession"><arg type="i" name="work_minutes" direction="in"/>
                                <arg type="i" name="break_seconds" direction="in"/>
                                <arg type="i" name="daily_goal" direction="in"/>
                                <arg type="x" name="session_id" direction="out"/></method>
    <method name="EndWork">     <arg type="x" name="session_id" direction="in"/></method>
    <method name="StartBreak">  <arg type="x" name="session_id" direction="in"/></method>
    <method name="EndBreak">    <arg type="x" name="session_id" direction="in"/>
                                <arg type="i" name="actual_seconds" direction="in"/>
                                <arg type="b" name="skipped" direction="in"/></method>
    <method name="CloseOrphanSessions"><arg type="s" name="before_date" direction="in"/></method>
    <method name="CloseTodayOrphanSessions"/>
    <method name="TodaySkipCount"><arg type="i" name="count" direction="out"/></method>
    <method name="SaveTimerState"><arg type="s" name="phase" direction="in"/>
                                  <arg type="x" name="target_epoch" direction="in"/>
                                  <arg type="x" name="paused_remaining" direction="in"/></method>
    <method name="LoadTimerState"><arg type="s" name="phase" direction="out"/>
                                  <arg type="x" name="target_epoch" direction="out"/>
                                  <arg type="x" name="paused_remaining" direction="out"/>
                                  <arg type="s" name="save_date" direction="out"/></method>
    <method name="ClearTimerState"/>
    <method name="GetStats">    <arg type="s" name="json" direction="out"/></method>
    <method name="Ping"><arg type="s" name="pong" direction="out"/></method>
    <signal name="DataChanged"><arg type="s" name="what"/></signal>
    <signal name="BadgeUnlocked"><arg type="s" name="kind"/><arg type="i" name="days"/>
                                 <arg type="s" name="icon"/><arg type="s" name="name"/><arg type="s" name="desc"/></signal>
  </interface>
</node>
"""

# 會改變資料的方法，成功後發 DataChanged 訊號（讓選單／統計視窗刷新）
_MUTATORS = {"SetConfig", "AddRecord", "StartSession", "EndWork", "StartBreak", "EndBreak",
             "CloseOrphanSessions", "CloseTodayOrphanSessions", "SaveTimerState", "ClearTimerState"}


class Service:
    def __init__(self, db: Database, loop=None):
        self.db = db
        self.loop = loop
        self.conn = None

    # ---- 方法實作：args(tuple) -> 回傳值 tuple（供 GLib.Variant 包裝） ----
    def m_GetConfig(self, key, default): return (self.db.get_config(key, default),)
    def m_SetConfig(self, key, value):
        self.db.set_config(key, value)
        if key == LANGUAGE_KEY:
            i18n.set_language(value)
    def m_GetAllConfig(self): return (self.db.all_config(),)
    def m_AddRecord(self, d): self.db.add_record(d or None)
    def m_TodayCount(self): return (self.db.today_count(),)
    def m_CountForDate(self, d): return (self.db.count_for_date(d),)
    def m_StartSession(self, w, b, g): return (self.db.start_session(w, b, g),)
    def m_EndWork(self, sid): self.db.end_work(sid)
    def m_StartBreak(self, sid): self.db.start_break(sid)
    def m_EndBreak(self, sid, actual, skipped): self.db.end_break(sid, None if actual < 0 else actual, skipped)
    def m_CloseOrphanSessions(self, d): self.db.close_orphan_sessions(d)
    def m_CloseTodayOrphanSessions(self): self.db.close_today_orphan_sessions()
    def m_TodaySkipCount(self): return (self.db.today_skip_count(),)
    def m_GetStats(self):
        data = build_stats(self.db)
        data["badges"] = badges.status(self.db)
        return (json.dumps(data, ensure_ascii=False),)
    def m_Ping(self): return ("pong",)
    def m_ClearTimerState(self): self.db.clear_timer_state()

    def m_SaveTimerState(self, phase, target, paused):
        from datetime import datetime, timezone
        t = datetime.fromtimestamp(target, tz=timezone.utc) if target >= 0 else None
        self.db.save_timer_state(phase, t, None if paused < 0 else paused)

    def m_LoadTimerState(self):
        phase, t, p = self.db.load_timer_state()
        return (phase, int(t.timestamp()) if t else -1, p if p is not None else -1,
                self.db.get_config("timer_save_date", ""))

    _OUT_TYPES = {
        "GetConfig": "(s)", "GetAllConfig": "(a{ss})", "TodayCount": "(i)", "CountForDate": "(i)",
        "StartSession": "(x)", "GetStats": "(s)", "TodaySkipCount": "(i)", "Ping": "(s)", "LoadTimerState": "(sxxs)",
    }

    def on_method_call(self, conn, sender, path, iface, method, params, invocation):
        try:
            fn = getattr(self, "m_" + method)
            before = badges.progress(self.db) if method == "AddRecord" else None
            result = fn(*params.unpack())
            sig = self._OUT_TYPES.get(method)
            invocation.return_value(GLib.Variant(sig, result) if sig else None)
            if method in _MUTATORS:
                conn.emit_signal(None, OBJECT_PATH, IFACE, "DataChanged", GLib.Variant("(s)", (method,)))
        except Exception as e:  # 回傳 D-Bus 錯誤，不讓服務崩潰
            invocation.return_dbus_error(ERROR_NAME, f"{type(e).__name__}: {e}")
            return
        if before is not None:   # 回覆已送出；徽章判定失敗只記日誌，不影響呼叫端
            try:
                for b in badges.newly_unlocked(before, badges.progress(self.db)):
                    conn.emit_signal(None, OBJECT_PATH, IFACE, "BadgeUnlocked", GLib.Variant(
                        "(sisss)", (b["kind"], b["days"], b["icon"], b["name"], b["desc"])))
            except Exception as e:
                print(f"badge check failed: {e}", file=sys.stderr)

    def on_bus_acquired(self, conn, name):
        self.conn = conn
        # bus 斷線（登出、bus 結束）時一併結束，避免留下孤兒程序
        conn.connect("closed", lambda c, remote_peer_vanished, err: self.loop and self.loop.quit())
        node = Gio.DBusNodeInfo.new_for_xml(INTROSPECTION)
        conn.register_object(OBJECT_PATH, node.interfaces[0], self.on_method_call, None, None)

    def on_name_lost(self, conn, name):
        print(f"cannot own {name} (already running?)", file=sys.stderr)
        if self.loop:
            self.loop.quit()


def run(db_path=None):
    loop = GLib.MainLoop()
    svc = Service(Database(db_path), loop)
    i18n.set_language(svc.db.get_config(LANGUAGE_KEY))   # 徽章名稱等由服務端翻譯
    Gio.bus_own_name(Gio.BusType.SESSION, BUS_NAME, Gio.BusNameOwnerFlags.NONE,
                     svc.on_bus_acquired, None, svc.on_name_lost)
    try:
        loop.run()
    finally:
        svc.db.close()
