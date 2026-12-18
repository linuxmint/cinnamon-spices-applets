"""HealthTick 設定視窗（GTK3，獨立程序）。經 D-Bus 讀寫 org.healthtick.Service；變更即時儲存。

執行：PYTHONPATH=<applet 目錄>/service python3 -m healthtick_settings
單一實例：重複啟動只會把既有視窗帶到前景。
"""
import os

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkPixbuf", "2.0")
from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk  # noqa: E402

from healthtick_service.i18n import LANGUAGES, SYSTEM, _  # noqa: E402
from healthtick_service.dbus_service import BUS_NAME, IFACE, OBJECT_PATH  # noqa: E402

from . import model  # noqa: E402

APP_ID = "org.healthtick.Settings"
SAVE_DELAY_MS = 500   # 文字欄位停止輸入後才寫入


class Client:
    """同步 D-Bus 客戶端（設定視窗是獨立程序，阻塞無妨）。"""

    def __init__(self):
        self.proxy = Gio.DBusProxy.new_for_bus_sync(
            Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS,
            None, BUS_NAME, OBJECT_PATH, IFACE, None)

    def _call(self, method, params=None, timeout=3000):
        return self.proxy.call_sync(method, params, Gio.DBusCallFlags.NONE, timeout, None).unpack()

    def ping(self):
        return self._call("Ping")[0] == "pong"

    def all_config(self):
        return self._call("GetAllConfig")[0]

    def set_config(self, key, value):
        self._call("SetConfig", GLib.Variant("(ss)", (key, str(value))))


def _label(text, hint=None):
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
    lb = Gtk.Label(label=text, xalign=0)
    box.pack_start(lb, False, False, 0)
    if hint:
        h = Gtk.Label(label=hint, xalign=0, wrap=True, max_width_chars=44)
        h.get_style_context().add_class("dim-label")
        box.pack_start(h, False, False, 0)
    return box


class Page(Gtk.Grid):
    def __init__(self):
        super().__init__(column_spacing=24, row_spacing=12, margin=20)
        self._row = 0

    def add_row(self, text, widget, hint=None):
        self.attach(_label(text, hint), 0, self._row, 1, 1)
        widget.set_halign(Gtk.Align.END)
        widget.set_valign(Gtk.Align.CENTER)
        widget.set_hexpand(True)
        self.attach(widget, 1, self._row, 1, 1)
        self._row += 1

    def add_separator(self):
        self.attach(Gtk.Separator(), 0, self._row, 2, 1)
        self._row += 1

    def add_full(self, widget):
        self.attach(widget, 0, self._row, 2, 1)
        self._row += 1


class SettingsWindow(Gtk.ApplicationWindow):
    def __init__(self, app, client, cfg):
        super().__init__(application=app, title=_("HealthTick Settings"), default_width=720, default_height=600)
        self.client = client
        self._loading = True
        self._timers = {}
        self._bind = []   # 更新「依賴開關」的 sensitivity 用

        nb = Gtk.Notebook()
        self.add(nb)
        nb.append_page(self._timer_page(cfg), Gtk.Label(label=_("Timer")))
        nb.append_page(self._remind_page(cfg), Gtk.Label(label=_("Reminders")))
        nb.append_page(self._work_page(cfg), Gtk.Label(label=_("Work hours")))
        nb.append_page(self._about_page(), Gtk.Label(label=_("About")))
        self._loading = False
        self._refresh_sensitivity()
        self.show_all()

    # ---------- 存取 ----------
    def _save(self, key, value):
        if self._loading:
            return
        try:
            self.client.set_config(key, value)
        except GLib.Error as e:
            self._error(_("Failed to save: %s") % e.message)

    def _save_later(self, key, getter):
        """文字類欄位：停止輸入後才寫入，避免每個按鍵一次 D-Bus 呼叫。"""
        if self._loading:
            return
        if key in self._timers:
            GLib.source_remove(self._timers[key])

        def fire():
            self._timers.pop(key, None)
            self._save(key, getter())
            return GLib.SOURCE_REMOVE
        self._timers[key] = GLib.timeout_add(SAVE_DELAY_MS, fire)

    def flush(self):
        """關閉前立即寫入尚未送出的文字欄位。"""
        pending = bool(self._timers)
        for src in list(self._timers.values()):
            GLib.source_remove(src)
        self._timers.clear()
        if pending:
            self._save("reminders", self._reminders_json())

    def _error(self, msg):
        d = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.ERROR,
                              buttons=Gtk.ButtonsType.CLOSE, text=msg)
        d.run()
        d.destroy()

    # ---------- 控制項工廠 ----------
    def _spin(self, cfg, key, step=1, unit=""):
        lo, hi, _default = model.RANGES[key]
        sp = Gtk.SpinButton.new_with_range(lo, hi, step)
        sp.set_value(model.clamp_int(key, cfg.get(key)))
        sp.set_numeric(True)
        sp.connect("value-changed", lambda w: self._save(key, int(w.get_value())))
        if not unit:
            return sp
        box = Gtk.Box(spacing=6)
        box.pack_start(sp, False, False, 0)
        box.pack_start(Gtk.Label(label=unit), False, False, 0)
        return box

    def _switch(self, cfg, key, default=None):
        sw = Gtk.Switch(active=model.read_flag(cfg, key, default))

        def changed(w, _p):
            self._save(key, "1" if w.get_active() else "0")
            self._refresh_sensitivity()
        sw.connect("notify::active", changed)
        return sw

    def _depends(self, widget, switch):
        self._bind.append((widget, switch))

    def _refresh_sensitivity(self):
        for widget, sw in self._bind:
            widget.set_sensitive(sw.get_active())

    # ---------- 分頁 ----------
    def _timer_page(self, cfg):
        p = Page()
        p.add_row(_("Work duration"), self._spin(cfg, "work_minutes", 5, _("minutes")))
        p.add_row(_("Break duration"), self._spin(cfg, "break_seconds", 10, _("seconds")))
        p.add_row(_("Daily goal"), self._spin(cfg, "daily_goal", 1, _("times")))
        p.add_row(_("Pause after reaching goal"), self._switch(cfg, "auto_pause_on_goal"), _("Stop the timer after the daily goal is met so you are not disturbed"))
        p.add_separator()
        long_on = self._switch(cfg, "long_break_enabled")
        p.add_row(_("Enable long breaks"), long_on, _("Schedule a longer break after several work sessions"))
        interval = self._spin(cfg, "long_break_interval", 1, _("work sessions"))
        length = self._spin(cfg, "long_break_seconds", 60, _("seconds"))
        p.add_row(_("Long break interval"), interval)
        p.add_row(_("Long break duration"), length)
        self._depends(interval, long_on)
        self._depends(length, long_on)
        p.add_separator()
        lang = Gtk.ComboBoxText()
        lang.append(SYSTEM, _("System default"))
        for code, name in LANGUAGES:
            lang.append(code, name)
        lang.set_active_id(model.read_language(cfg))
        lang.connect("changed", lambda w: self._save(model.LANGUAGE_KEY, w.get_active_id()))
        p.add_row(_("Language"), lang, _("Takes effect in the panel right away; open windows pick it up the next time they are opened"))
        return p

    def _remind_page(self, cfg):
        p = Page()

        pos = Gtk.ComboBoxText()
        for value, text in model.POSITIONS:
            pos.append(value, text)
        pos.set_active_id(model.read_position(cfg))
        pos.connect("changed", lambda w: self._save("break_position", w.get_active_id()))
        p.add_row(_("Reminder position"), pos, _("Default is the panel popup menu. Fullscreen covers every window and blocks all keyboard and mouse input until the break ends; press Esc 3 times within 2 seconds to end it early"))

        p.add_row(_("Require confirmation to start a break"), self._switch(cfg, "break_confirm"),
                  _("When off, the break starts automatically after the reminder"))

        self.hotkey = model.read_hotkey(cfg)
        self.hotkey_entry = Gtk.Entry(editable=False, width_chars=18, placeholder_text=_("Click here, then press a shortcut"))
        self.hotkey_entry.set_text(self.hotkey)
        self.hotkey_entry.connect("key-press-event", self._on_hotkey_key)
        p.add_row(_("Quick-confirm hotkey"), self.hotkey_entry, _("Press it when a reminder appears to start the break; Backspace disables it; it must include a modifier key"))

        p.add_separator()
        pre_on = self._switch(cfg, "pre_break_notice_enabled")
        p.add_row(_("Notify before a break"), pre_on, _("Show a desktop notification before the break"))
        pre = self._spin(cfg, "pre_break_notice_seconds", 10, _("seconds before"))
        pre_long = self._spin(cfg, "pre_break_notice_long_seconds", 10, _("seconds before"))
        p.add_row(_("Notice before a regular break"), pre)
        p.add_row(_("Notice before a long break"), pre_long)
        self._depends(pre, pre_on)
        self._depends(pre_long, pre_on)

        p.add_separator()
        p.add_full(_label(_("Reminder texts"), _("One per line, picked at random; leave empty to use the built-in texts")))
        self.reminders = Gtk.TextView(wrap_mode=Gtk.WrapMode.WORD_CHAR, left_margin=6, right_margin=6,
                                      top_margin=6, bottom_margin=6)
        self.reminders.get_buffer().set_text("\n".join(model.parse_reminders(cfg.get("reminders"))))
        self.reminders.get_buffer().connect("changed", lambda b: self._save_later("reminders", self._reminders_json))
        sc = Gtk.ScrolledWindow(shadow_type=Gtk.ShadowType.IN, min_content_height=110, vexpand=True)
        sc.add(self.reminders)
        p.add_full(sc)
        return p

    # ---------- 工作日／工作時間／安靜時段 ----------
    def _time_picker(self, hm, on_change):
        """HH:MM 選擇器（兩個數字框）；hm 為 (h, m)；變動時呼叫 on_change('HH:MM')。"""
        box = Gtk.Box(spacing=2)
        h = Gtk.SpinButton.new_with_range(0, 23, 1)
        m = Gtk.SpinButton.new_with_range(0, 59, 5)
        h.set_value(hm[0])
        m.set_value(hm[1])
        for sp in (h, m):
            sp.set_numeric(True)
            sp.set_wrap(True)
            sp.connect("output", lambda w: (w.set_text(f"{int(w.get_value()):02d}"), True)[1])
            sp.connect("value-changed", lambda w: on_change(model.format_hm(h.get_value(), m.get_value())))
        box.pack_start(h, False, False, 0)
        box.pack_start(Gtk.Label(label=":"), False, False, 0)
        box.pack_start(m, False, False, 0)
        return box

    def _weekday_toggles(self, days, on_change):
        """週一…週日切換按鈕列；on_change(sorted list)。"""
        box = Gtk.Box(spacing=2)
        btns = {}

        def changed(_w):
            on_change(sorted(d for d, b in btns.items() if b.get_active()))
        for d, name in model.WEEKDAY_ORDER:
            b = Gtk.ToggleButton(label=name)
            b.set_active(d in days)
            b.connect("toggled", changed)
            btns[d] = b
            box.pack_start(b, False, False, 0)
        return box

    def _work_page(self, cfg):
        p = Page()
        p.add_row(_("Work days"), self._weekday_toggles(
            model.parse_work_days(cfg.get("work_days")),
            lambda days: self._save("work_days", model.serialize_work_days(days))),
            _("The timer stays paused all day on non-work days"))
        p.add_separator()
        hours_on = self._switch(cfg, "work_hours_enabled", default=False)
        p.add_row(_("Limit to work hours"), hours_on, _("Only count time within this range; pauses automatically after hours. Use “Continue working” in the panel menu to work overtime"))
        rng = Gtk.Box(spacing=8)
        rng.pack_start(self._time_picker(model.parse_hm(cfg.get("work_start_time"), (9, 0)),
                                         lambda v: self._save("work_start_time", v)), False, False, 0)
        rng.pack_start(Gtk.Label(label="–"), False, False, 0)
        rng.pack_start(self._time_picker(model.parse_hm(cfg.get("work_end_time"), (18, 0)),
                                         lambda v: self._save("work_end_time", v)), False, False, 0)
        p.add_row(_("Work hours"), rng)
        self._depends(rng, hours_on)

        p.add_separator()
        p.add_full(_label(_("Quiet hours"), _("The timer pauses during these periods (e.g. lunch, late night). An end time earlier than the start time means past midnight; no weekday selected means every day")))
        self._periods = model.parse_quiet_periods(cfg.get("quiet_hours"))
        self._period_list = Gtk.ListBox(selection_mode=Gtk.SelectionMode.NONE)
        sc = Gtk.ScrolledWindow(shadow_type=Gtk.ShadowType.IN, min_content_height=140, vexpand=True)
        sc.add(self._period_list)
        p.add_full(sc)
        add = Gtk.Button(label=_("Add quiet period"))
        add.set_halign(Gtk.Align.START)
        add.connect("clicked", self._add_period)
        p.add_full(add)
        self._rebuild_periods()
        return p

    def _save_periods(self):
        self._save("quiet_hours", model.serialize_quiet_periods(self._periods))

    def _add_period(self, _b):
        self._periods.append(model.new_quiet_period())
        self._save_periods()
        self._rebuild_periods()

    def _rebuild_periods(self):
        for row in self._period_list.get_children():
            self._period_list.remove(row)
        for period in self._periods:
            self._period_list.add(self._period_row(period))
        self._period_list.show_all()

    def _period_row(self, period):
        outer = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6, margin=8)
        box = Gtk.Box(spacing=8)

        def set_field(key):
            def f(v):
                period[key] = v
                self._save_periods()
            return f
        box.pack_start(self._time_picker(model.parse_hm(period["start"], (12, 0)), set_field("start")), False, False, 0)
        box.pack_start(Gtk.Label(label="–"), False, False, 0)
        box.pack_start(self._time_picker(model.parse_hm(period["end"], (13, 0)), set_field("end")), False, False, 0)
        rm = Gtk.Button.new_from_icon_name("edit-delete-symbolic", Gtk.IconSize.BUTTON)
        rm.set_tooltip_text(_("Delete"))
        rm.connect("clicked", lambda _b: self._remove_period(period))
        box.pack_end(rm, False, False, 0)
        outer.pack_start(box, False, False, 0)
        days = self._weekday_toggles(period["weekdays"], set_field("weekdays"))
        days.set_halign(Gtk.Align.START)
        outer.pack_start(days, False, False, 0)
        return outer

    def _remove_period(self, period):
        self._periods = [p for p in self._periods if p is not period]
        self._save_periods()
        self._rebuild_periods()

    # ---------- 提醒文字 ----------
    def _reminders_json(self):
        buf = self.reminders.get_buffer()
        return model.serialize_reminders(buf.get_text(buf.get_start_iter(), buf.get_end_iter(), False))

    def _about_page(self):
        applet_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, margin=28)
        try:
            pb = GdkPixbuf.Pixbuf.new_from_file_at_size(os.path.join(applet_dir, "icon.png"), 72, 72)
            box.pack_start(Gtk.Image.new_from_pixbuf(pb), False, False, 0)
        except GLib.Error:
            pass
        title = Gtk.Label()
        title.set_markup("<span size='x-large' weight='bold'>HealthTick</span>")
        box.pack_start(title, False, False, 0)
        version = model.read_version(os.path.join(applet_dir, "metadata.json"))
        if version:
            box.pack_start(Gtk.Label(label=_("Version %s") % version), False, False, 0)
        for text in (_("A sedentary-work reminder for the Cinnamon panel."),
                     _("An independent Cinnamon reimplementation of HealthTick by lifedever. It is not an official upstream product."),
                     _("Thanks to lifedever for creating HealthTick; its design and data format are the foundation of this project.")):
            lb = Gtk.Label(label=text, wrap=True, justify=Gtk.Justification.CENTER, max_width_chars=52)
            box.pack_start(lb, False, False, 0)
        links = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, margin_top=8)
        for label, url in ((_("Project home (GitLab)"), model.PROJECT_URL), (_("Report an issue"), model.ISSUES_URL),
                           (_("Upstream project (HealthTick)"), model.UPSTREAM_URL)):
            btn = Gtk.LinkButton.new_with_label(url, label)
            btn.set_tooltip_text(url)
            links.pack_start(btn, False, False, 0)
        box.pack_start(links, False, False, 0)
        lic = Gtk.Label(label=_("Licensed under GPL-3.0. The icon is taken from the upstream project's logo."), wrap=True,
                        justify=Gtk.Justification.CENTER, max_width_chars=52, margin_top=8)
        lic.get_style_context().add_class("dim-label")
        box.pack_start(lic, False, False, 0)
        return box

    # ---------- 熱鍵擷取 ----------
    def _on_hotkey_key(self, entry, ev):
        if ev.keyval == Gdk.KEY_BackSpace and not (ev.state & Gtk.accelerator_get_default_mod_mask()):
            accel = ""
        else:
            if ev.keyval in (Gdk.KEY_Shift_L, Gdk.KEY_Shift_R, Gdk.KEY_Control_L, Gdk.KEY_Control_R, Gdk.KEY_Alt_L,
                             Gdk.KEY_Alt_R, Gdk.KEY_Super_L, Gdk.KEY_Super_R, Gdk.KEY_Meta_L, Gdk.KEY_Meta_R):
                return True   # 只按了修飾鍵，等待主鍵
            accel = Gtk.accelerator_name(ev.keyval, ev.state & Gtk.accelerator_get_default_mod_mask())
            if not model.is_valid_hotkey(accel):
                entry.set_text(self.hotkey)
                self._error(_("The hotkey must include at least one modifier key (Ctrl, Alt, Shift or Super)."))
                return True
        self.hotkey = accel
        entry.set_text(accel)
        self._save(model.HOTKEY_KEY, accel)
        return True


class App(Gtk.Application):
    def __init__(self):
        super().__init__(application_id=APP_ID, flags=Gio.ApplicationFlags.FLAGS_NONE)
        self.win = None

    def do_activate(self):
        if self.win:
            self.win.present()
            return
        try:
            client = Client()
            client.ping()
            cfg = client.all_config()
        except GLib.Error as e:
            d = Gtk.MessageDialog(message_type=Gtk.MessageType.ERROR, buttons=Gtk.ButtonsType.CLOSE,
                                  text=_("Cannot connect to the HealthTick data service"),
                                  secondary_text=_("Make sure the HealthTick applet is loaded on the panel.") + "\n" + e.message)
            d.run()
            d.destroy()
            return
        self.win = SettingsWindow(self, client, cfg)
        self.win.connect("delete-event", lambda w, e: (w.flush(), False)[1])
        self.win.connect("destroy", lambda w: setattr(self, "win", None))


def _set_icon():
    # 圖示隨 applet 目錄內附（Spices 無法安裝到系統圖示主題）；Wayland 面板無 .desktop 時可能仍不顯示
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "icon.png")
    try:
        Gtk.Window.set_default_icon_from_file(os.path.normpath(path))
    except GLib.Error:
        pass


def main():
    _set_icon()
    return App().run(None)
