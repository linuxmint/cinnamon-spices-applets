"""HealthTick 統計視窗（GTK3 + cairo，獨立程序）。資料來自 D-Bus GetStats，收到 DataChanged 即刷新。

執行：PYTHONPATH=service python3 -m healthtick_settings.stats_window
"""
import json
import os
import math

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("Pango", "1.0")
gi.require_version("PangoCairo", "1.0")
from gi.repository import Gdk, Gio, GLib, Gtk, Pango, PangoCairo  # noqa: E402

from healthtick_service.i18n import _  # noqa: E402
from healthtick_service.dbus_service import BUS_NAME, IFACE, OBJECT_PATH  # noqa: E402

from . import model  # noqa: E402
from .window import Client  # noqa: E402

APP_ID = "org.healthtick.Stats"
GREEN = (0.20, 0.72, 0.38)
BLUE = (0.25, 0.52, 0.95)
LEVEL_ALPHA = (0.0, 0.30, 0.55, 1.0)
WEEKDAYS = [_("Mon"), _("Tue"), _("Wed"), _("Thu"), _("Fri"), _("Sat"), _("Sun")]


def _fg(widget):
    c = widget.get_style_context().get_color(Gtk.StateFlags.NORMAL)
    return c.red, c.green, c.blue


def _text(widget, cr, text, x, y, px, rgba, anchor="center"):
    """以 Pango 畫字（支援中文）。(x, y) 為文字的水平錨點與垂直中心；anchor：left／center。"""
    layout = widget.create_pango_layout(text)
    fd = Pango.FontDescription()
    fd.set_size(int(px * Pango.SCALE * 0.75))
    layout.set_font_description(fd)
    w, h = layout.get_pixel_size()
    cr.set_source_rgba(*rgba)
    cr.move_to(x - (w / 2 if anchor == "center" else 0), y - h / 2)
    PangoCairo.show_layout(cr, layout)


def _short(date_str):
    return date_str[5:].replace("-", "/")


class Card(Gtk.Box):
    def __init__(self, label):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=2, margin=10)
        self.value = Gtk.Label(xalign=0)
        self.value.set_markup("<span size='xx-large' weight='bold'>–</span>")
        cap = Gtk.Label(label=label, xalign=0)
        cap.get_style_context().add_class("dim-label")
        self.pack_start(self.value, False, False, 0)
        self.pack_start(cap, False, False, 0)
        self.get_style_context().add_class("frame")

    def set(self, text):
        self.value.set_markup(f"<span size='xx-large' weight='bold'>{GLib.markup_escape_text(str(text))}</span>")


class BarChart(Gtk.DrawingArea):
    """近 7 天打卡次數長條圖，虛線為每日目標。"""

    def __init__(self):
        super().__init__()
        self.set_size_request(-1, 170)
        self.data, self.goal = [], 0
        self.connect("draw", self._draw)

    def _draw(self, w, cr):
        W, H = w.get_allocated_width(), w.get_allocated_height()
        if not self.data:
            return False
        fg = _fg(w)
        top, bottom, left = 18, 22, 8
        n = len(self.data)
        peak = max([c for _, c in self.data] + [self.goal, 1])
        slot = (W - left * 2) / n
        bw = slot * 0.56
        plot_h = H - top - bottom
        for i, (d, c) in enumerate(self.data):
            x = left + i * slot + (slot - bw) / 2
            h = plot_h * c / peak
            done = self.goal > 0 and c >= self.goal
            cr.set_source_rgba(*(GREEN if done else BLUE), 1.0 if c else 0.12)
            if c:
                cr.rectangle(x, top + plot_h - h, bw, h)
            else:
                cr.rectangle(x, top + plot_h - 2, bw, 2)
            cr.fill()
            _text(w, cr, str(c), x + bw / 2, top + plot_h - h - 9, 12, (*fg, 0.85))
            _text(w, cr, _short(d), x + bw / 2, H - 10, 12, (*fg, 0.6))
        if self.goal > 0:
            y = top + plot_h - plot_h * self.goal / peak
            cr.set_source_rgba(*fg, 0.4)
            cr.set_dash([4, 4])
            cr.set_line_width(1)
            cr.move_to(left, y)
            cr.line_to(W - left, y)
            cr.stroke()
        return False


class Heatmap(Gtk.DrawingArea):
    """近 30 天熱圖：欄＝週、列＝星期。可切換打卡次數／工作時長。"""
    CELL, GAP, LBL = 26, 4, 22

    def __init__(self):
        super().__init__()
        self.set_has_tooltip(True)
        self.mode = "checkins"
        self.counts, self.work, self.goal = [], [], 0
        self.connect("draw", self._draw)
        self.connect("query-tooltip", self._tooltip)

    def _series(self):
        return self.counts if self.mode == "checkins" else self.work

    def _ratio(self, value):
        if self.mode == "checkins":
            return model.heat_ratio(value, self.goal)
        peak = max([v for _, v in self.work] + [1])
        return value / peak if value > 0 else 0.0

    def refresh_size(self):
        cells = model.heat_cells([d for d, _ in self.counts])
        cols = (max(c for c, _ in cells) + 1) if cells else 5
        self.set_size_request(self.LBL + cols * (self.CELL + self.GAP), 7 * (self.CELL + self.GAP))
        self.queue_draw()

    def _draw(self, w, cr):
        series = self._series()
        if not series:
            return False
        fg = _fg(w)
        color = GREEN if self.mode == "checkins" else BLUE
        cells = model.heat_cells([d for d, _ in series])
        for r, name in enumerate(WEEKDAYS):
            _text(w, cr, name, 0, r * (self.CELL + self.GAP) + self.CELL / 2, 12, (*fg, 0.55), "left")
        for (d, v), (c, r) in zip(series, cells):
            x, y = self.LBL + c * (self.CELL + self.GAP), r * (self.CELL + self.GAP)
            ratio = self._ratio(v)
            level = model.heat_level(ratio) if self.mode == "checkins" else min(3, math.ceil(ratio * 3))
            if level == 0:
                cr.set_source_rgba(*fg, 0.10)
            else:
                cr.set_source_rgba(*color, LEVEL_ALPHA[level])
            self._round_rect(cr, x, y, self.CELL, self.CELL, 5)
            cr.fill()
            _text(w, cr, str(int(d[-2:])), x + self.CELL / 2, y + self.CELL / 2, 11,
                  (1, 1, 1, 0.95) if level == 3 else (*fg, 0.8))
        return False

    @staticmethod
    def _round_rect(cr, x, y, w, h, r):
        cr.new_sub_path()
        cr.arc(x + w - r, y + r, r, -math.pi / 2, 0)
        cr.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
        cr.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
        cr.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
        cr.close_path()

    def _tooltip(self, w, x, y, kb, tip):
        series = self._series()
        for (d, v), (c, r) in zip(series, model.heat_cells([d for d, _ in series])):
            cx, cy = self.LBL + c * (self.CELL + self.GAP), r * (self.CELL + self.GAP)
            if cx <= x <= cx + self.CELL and cy <= y <= cy + self.CELL:
                tip.set_text(_("%(date)s: %(n)d check-ins") % {"date": d, "n": v} if self.mode == "checkins" else _("%(date)s: %(n)d min") % {"date": d, "n": v})
                return True
        return False


class StatsWindow(Gtk.ApplicationWindow):
    def __init__(self, app, client):
        super().__init__(application=app, title=_("HealthTick Statistics"), default_width=620, default_height=760)
        self.client = client
        self._refresh_src = 0
        root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14, margin=16)
        sc = Gtk.ScrolledWindow()
        sc.add(root)
        self.add(sc)

        grid = Gtk.Grid(column_spacing=8, row_spacing=8, column_homogeneous=True)
        specs = [("today", _("Completed today")), ("streak", _("Current streak (days)")), ("max_streak", _("Longest streak (days)")), ("total", _("Total completed")),
                 ("week", _("Weekly goal rate")), ("month", _("Monthly goal rate")), ("avg", _("Daily average")), ("best", _("Best single day"))]
        self.cards = {}
        for i, (k, label) in enumerate(specs):
            self.cards[k] = Card(label)
            grid.attach(self.cards[k], i % 4, i // 4, 1, 1)
        root.pack_start(grid, False, False, 0)

        root.pack_start(self._heading(_("Last 7 days")), False, False, 0)
        self.bars = BarChart()
        root.pack_start(self.bars, False, False, 0)

        head = Gtk.Box(spacing=8)
        head.pack_start(self._heading(_("Last 30 days")), False, False, 0)
        self.mode_box = Gtk.ComboBoxText()
        self.mode_box.append("checkins", _("Check-ins"))
        self.mode_box.append("work", _("Work time"))
        self.mode_box.set_active_id("checkins")
        self.mode_box.connect("changed", self._on_mode)
        head.pack_end(self.mode_box, False, False, 0)
        root.pack_start(head, False, False, 0)
        self.heat = Heatmap()
        self.heat.set_halign(Gtk.Align.START)
        root.pack_start(self.heat, False, False, 0)
        self.note = Gtk.Label(xalign=0)
        self.note.get_style_context().add_class("dim-label")
        root.pack_start(self.note, False, False, 0)

        root.pack_start(self._heading(_("Badges")), False, False, 0)
        self.badge_sections = {}
        for kind, title in (("streak", _("Streak goals")), ("total", _("Total check-ins"))):
            cap = Gtk.Label(xalign=0)
            cap.get_style_context().add_class("dim-label")
            fb = Gtk.FlowBox(selection_mode=Gtk.SelectionMode.NONE, max_children_per_line=4, min_children_per_line=2,
                             column_spacing=6, row_spacing=6, homogeneous=True)
            self.badge_sections[kind] = (title, cap, fb)
            root.pack_start(cap, False, False, 0)
            root.pack_start(fb, False, False, 0)

        # 其他程序寫入資料時自動刷新
        conn = client.proxy.get_connection()
        self._sub = conn.signal_subscribe(BUS_NAME, IFACE, "DataChanged", OBJECT_PATH, None, Gio.DBusSignalFlags.NONE,
                                          lambda *a: self._schedule_refresh())
        self.connect("destroy", lambda w: conn.signal_unsubscribe(self._sub))
        self.refresh()
        self.show_all()

    def _heading(self, text):
        lb = Gtk.Label(xalign=0)
        lb.set_markup(f"<b>{text}</b>")
        return lb

    def _on_mode(self, box):
        self.heat.mode = box.get_active_id()
        self.heat.queue_draw()
        self._update_note()

    def _schedule_refresh(self):
        if self._refresh_src:
            return
        def fire():
            self._refresh_src = 0
            self.refresh()
            return GLib.SOURCE_REMOVE
        self._refresh_src = GLib.timeout_add(300, fire)

    def _update_note(self):
        self.note.set_text(_("Shade: check-ins relative to the daily goal (darkest = goal reached)") if self.heat.mode == "checkins"
                           else _("Shade: relative to the longest work day in these 30 days; only finished work sessions are counted"))

    def _fill_badges(self, items):
        for kind, (title, cap, fb) in self.badge_sections.items():
            mine = [b for b in items if b["kind"] == kind]
            got = sum(1 for b in mine if b["earned"])
            nxt = next((b for b in mine if not b["earned"]), None)
            hint = "  " + ((_("Next: %(icon)s %(name)s (%(n)d days to go)") if kind == "streak" else _("Next: %(icon)s %(name)s (%(n)d more check-ins)"))
                           % {"icon": nxt["icon"], "name": nxt["name"], "n": nxt["left"]} if nxt else _("All unlocked") + " 🎉")
            cap.set_text(f"{title}　{got}/{len(mine)}{hint}")
            for ch in fb.get_children():
                fb.remove(ch)
            for b in mine:
                lb = Gtk.Label(label=f"{b['icon']} {b['name']}", xalign=0)
                lb.set_tooltip_text(b["desc"] + ("" if b["earned"] else " " + _("(%d to go)") % b["left"]))
                lb.set_sensitive(b["earned"])
                frame = Gtk.Frame()
                frame.add(lb)
                lb.set_margin_start(8); lb.set_margin_end(8); lb.set_margin_top(4); lb.set_margin_bottom(4)
                fb.add(frame)
            fb.show_all()

    def refresh(self):
        try:
            s = json.loads(self.client._call("GetStats")[0])
        except GLib.Error as e:
            self.note.set_text(_("Failed to load statistics: %s (if the program was just updated, restart the data service)") % e.message)
            return
        g = s["goal"]
        self.cards["today"].set(f"{s['today_count']}/{g}")
        self.cards["streak"].set(s["streak"])
        self.cards["max_streak"].set(s["max_streak"])
        self.cards["total"].set(s["total"])
        self.cards["week"].set(f"{model.percent(s['week_done'], s['week_total'])}%")
        self.cards["month"].set(f"{model.percent(s['month_done'], s['month_total'])}%")
        self.cards["avg"].set(s["avg_daily"])
        self.cards["best"].set(s["best_count"] or "–")
        self.cards["week"].set_tooltip_text(_("%(done)d / %(total)d days") % {"done": s["week_done"], "total": s["week_total"]})
        self.cards["month"].set_tooltip_text(_("%(done)d / %(total)d days") % {"done": s["month_done"], "total": s["month_total"]})
        self.cards["best"].set_tooltip_text(s["best_date"])
        self.bars.data, self.bars.goal = s["last7"], g
        self.bars.queue_draw()
        self.heat.counts, self.heat.work, self.heat.goal = s["last30"], s["work30"], g
        self.heat.refresh_size()
        self._update_note()
        self._fill_badges(s["badges"]["items"])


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
        except GLib.Error as e:
            d = Gtk.MessageDialog(message_type=Gtk.MessageType.ERROR, buttons=Gtk.ButtonsType.CLOSE,
                                  text=_("Cannot connect to the HealthTick data service"),
                                  secondary_text=_("Make sure the HealthTick applet is loaded on the panel.") + "\n" + e.message)
            d.run()
            d.destroy()
            return
        self.win = StatsWindow(self, client)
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


if __name__ == "__main__":
    raise SystemExit(main())
