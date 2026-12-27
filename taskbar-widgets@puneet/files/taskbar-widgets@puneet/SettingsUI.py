#!/usr/bin/python3
"""The Widgets page of the Taskbar Widgets settings window.

Loaded by Cinnamon's xlet-settings (settings-schema.json, page type "custom").
It edits the "widgets" setting: a list of dicts with enabled, type, style,
label, color, arg and place (readable name of a weather location).
"""
import copy
import gettext
import importlib.util
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, Gio, GLib, Gtk, Pango

from JsonSettingsWidgets import SettingsPage

UUID = "taskbar-widgets@puneet"
HERE = os.path.dirname(os.path.abspath(__file__))
_ = gettext.translation(UUID, os.path.expanduser("~/.local/share/locale"), fallback=True).gettext

_spec = importlib.util.spec_from_file_location("taskbar_widgets_claude_setup", os.path.join(HERE, "claude_setup.py"))
claude_setup = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(claude_setup)

PERCENT = ["ring", "bar", "graph", "text"]
RATE = ["graph", "text"]
# type: name, what it shows, default caption, colour, styles (first = default)
TYPES = {
    "weather":     (_("Weather"), _("Temperature and conditions for your city"), "#FFD54F", ["weather", "text"]),
    "cpu":         (_("CPU usage"), _("How busy the processor is"), "#5AA9FF", ["graph", "ring", "bar", "text"]),
    "ram":         (_("RAM"), _("Memory in use"), "#B48CFF", PERCENT),
    "gpu":         (_("GPU usage"), _("How busy the graphics card is"), "#4CD6A0", PERCENT),
    "battery":     (_("Laptop battery"), _("Charge left in this computer"), "#81C784", PERCENT),
    "bat_time":    (_("Battery time left"), _("Estimated time until empty, or until full while charging"), "#81C784", ["text", "ring", "bar"]),
    "bat_power":   (_("Battery watts"), _("Power the laptop is drawing from the battery"), "#FFB74D", RATE),
    "bat_health":  (_("Battery health"), _("Full charge today compared with when it was new"), "#4DB6AC", ["ring", "bar", "text"]),
    "device_bat":  (_("Keyboard, mouse or headset battery"), _("Charge left in a wireless device"), "#81C784", PERCENT),
    "uptime":      (_("Uptime"), _("Time since the computer started"), "#D9D9D9", ["clock", "text"]),
    "disk":        (_("Disk space"), _("How full a drive is"), "#90A4AE", ["bar", "ring", "text"]),
    "net_down":    (_("Network download"), _("Download speed right now"), "#4FC3F7", RATE),
    "net_up":      (_("Network upload"), _("Upload speed right now"), "#AED581", RATE),
    "wifi":        (_("Wi-Fi signal"), _("How strong the wireless signal is"), "#4FC3F7", ["bar", "ring", "graph", "text"]),
    "clock":       (_("Clock or date"), _("In the format you choose"), "#FFFFFF", ["text", "clock"]),
    "claude_week": (_("Claude weekly limit"), _("How much of your Claude plan is used"), "#D97757",
                    ["ring", "buddy", "bar", "text"]),
    "cpu_temp":    (_("CPU temperature"), _("Processor heat"), "#FF8A65", ["bar", "ring", "graph", "text"]),
    "cpu_freq":    (_("CPU speed"), _("Average clock speed of the processor"), "#7986CB", RATE),
    "gpu_temp":    (_("GPU temperature"), _("Graphics card heat"), "#4CD6A0", ["bar", "ring", "graph", "text"]),
    "gpu_power":   (_("GPU watts"), _("Power the graphics card is using"), "#FFB74D", RATE),
    "vram":        (_("GPU memory"), _("Video memory in use"), "#26C6DA", PERCENT),
    "fan":         (_("Fan speed"), _("In turns per minute"), "#80DEEA", RATE),
    "disk_io":     (_("Disk activity"), _("Read and write speed"), "#F06292", RATE),
    "load":        (_("Load average"), _("Tasks waiting for the processor"), "#FFD54F", ["graph", "ring", "bar", "text"]),
    "swap":        (_("Swap"), _("Memory spilled over to disk"), "#9575CD", PERCENT),
    "custom":      (_("Custom command"), _("The output of any command you type"), "#FFFFFF",
                    ["text", "ring", "bar", "graph"]),
}
STYLES = {"ring": _("Ring"), "bar": _("Bar"), "graph": _("Graph"), "text": _("Text only"), "weather": _("Weather icon"),
          "clock": _("Clock face"), "buddy": _("Claude buddy (animated)")}
# Types it makes sense to have more than once
REPEAT = ("weather", "disk", "net_down", "net_up", "device_bat", "clock", "custom")
CLOCKS = ["%H:%M", "%l:%M %P", "%a %d %b", "%a %d %b %H:%M", "%a %d %b %l:%M %P", "%d/%m/%Y"]
FAHRENHEIT = ("US", "LR", "BS", "BZ", "KY", "PW", "FM", "MH")
COORDS = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$")


# ---- what this computer has ---------------------------------------------------

def read(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except (OSError, UnicodeDecodeError):
        return ""


def ls(path):
    try:
        return sorted(os.listdir(path))
    except OSError:
        return []


def sensors(kind="temp1_input"):
    """Names of the hwmon chips that have the given reading."""
    return [n for n in dict.fromkeys(read("/sys/class/hwmon/%s/name" % h) for h in ls("/sys/class/hwmon")
                                     if os.path.exists("/sys/class/hwmon/%s/%s" % (h, kind))) if n]


def interfaces():
    return [n for n in ls("/sys/class/net") if n != "lo" and not re.match(r"veth|docker|br-|virbr", n)]


def laptop_batteries():
    base = "/sys/class/power_supply/"
    return [n for n in ls(base) if read(base + n + "/type") == "Battery" and read(base + n + "/scope") != "Device"]


def mounts():
    out = []
    for line in read("/proc/mounts").split("\n"):
        f = line.split()
        if len(f) < 3 or not (f[0].startswith("/dev/") or f[2] in ("nfs", "nfs4", "cifs", "zfs")):
            continue
        path = re.sub(r"\\(\d{3})", lambda m: chr(int(m.group(1), 8)), f[1])
        if f[2] == "squashfs" or path.startswith(("/snap/", "/boot", "/var/lib/")) or path in out:
            continue
        out.append(path)
    return sorted(out)


def has_gpu():
    return (any(os.path.exists("/sys/class/drm/%s/device/gpu_busy_percent" % c) for c in ls("/sys/class/drm"))
            or bool(GLib.find_program_in_path("nvidia-smi")))


def wireless_devices():
    """Names of the wireless devices UPower knows about."""
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        name = "org.freedesktop.UPower"
        paths = bus.call_sync(name, "/org/freedesktop/UPower", name, "EnumerateDevices", None, None, 0, 1500, None).unpack()[0]
        out = []
        for p in paths:
            d = bus.call_sync(name, p, "org.freedesktop.DBus.Properties", "GetAll",
                              GLib.Variant("(s)", (name + ".Device",)), None, 0, 1500, None).unpack()[0]
            if not d.get("PowerSupply") and d.get("IsPresent", True) and d.get("Type") not in (1, 2) and d.get("Model"):
                out.append(d["Model"])
        return list(dict.fromkeys(out))
    except GLib.Error:
        return []


def timezone_place():
    """(city, country, code, "lat,lon") for the computer's time zone, from the
    system's own zone table, so nothing is looked up online. None if unknown."""
    zone = os.path.realpath("/etc/localtime").partition("zoneinfo/")[2]
    names = dict(l.split("\t")[:2] for l in read("/usr/share/zoneinfo/iso3166.tab").split("\n") if "\t" in l and l[0] != "#")
    for line in read("/usr/share/zoneinfo/zone.tab").split("\n"):
        f = line.split("\t")
        if len(f) < 3 or f[2] != zone:
            continue
        m = re.match(r"([+-])(\d\d)(\d\d)(\d\d)?([+-])(\d{3})(\d\d)(\d\d)?$", f[1])
        if not m:
            return None
        g = m.groups()
        lat = (int(g[1]) + int(g[2]) / 60 + int(g[3] or 0) / 3600) * (-1 if g[0] == "-" else 1)
        lon = (int(g[5]) + int(g[6]) / 60 + int(g[7] or 0) / 3600) * (-1 if g[4] == "-" else 1)
        return zone.split("/")[-1].replace("_", " "), names.get(f[0], ""), f[0], "%.3f,%.3f" % (lat, lon)
    return None


# ---- small helpers -------------------------------------------------------------

def fetch(url, done):
    """GET a JSON document in the background; done(data, error) runs in the UI."""
    def work():
        data = err = None
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "taskbar-widgets"}), timeout=12) as r:
                data = json.load(r)
        except (OSError, ValueError) as e:
            err = str(e)

        def finish():
            done(data, err)
            return False
        GLib.idle_add(finish)
    threading.Thread(target=work, daemon=True).start()


def rgba(text, fallback):
    c = Gdk.RGBA()
    if not (text and c.parse(text)):
        c.parse(fallback)
    return c


def label(text, dim=False, wrap=False, bold=False):
    l = Gtk.Label(label=text, xalign=0)
    if bold:
        l.set_markup("<b>%s</b>" % GLib.markup_escape_text(text))
    if dim:
        l.get_style_context().add_class("dim-label")
    if wrap:
        l.set_line_wrap(True)
        l.set_max_width_chars(60)
    else:
        l.set_ellipsize(Pango.EllipsizeMode.END)
    return l


def icon_button(icon, tip, fn):
    b = Gtk.Button.new_from_icon_name(icon, Gtk.IconSize.BUTTON)
    b.set_relief(Gtk.ReliefStyle.NONE)
    b.set_tooltip_text(tip)
    b.get_accessible().set_name(tip)
    b.set_valign(Gtk.Align.CENTER)
    b.connect("clicked", lambda *_a: fn())
    return b


def combo(options, value, fn):
    """options: [(value, text)]. A value that is not on offer is kept as an extra line."""
    c = Gtk.ComboBoxText()
    if value not in [o[0] for o in options]:
        options = options + [(value, value)]
    for v, t in options:
        c.append(v or "__none__", t)
    c.set_active_id(value or "__none__")
    c.connect("changed", lambda w: fn("" if w.get_active_id() == "__none__" else w.get_active_id()))
    return c


def clock_sample(fmt):
    try:
        return (GLib.DateTime.new_now_local().format(fmt) or fmt).strip()
    except TypeError:
        return fmt


def ago(t):
    s = max(0, time.time() - t)
    if s < 90:
        return _("just now")
    if s < 5400:
        return _("%d minutes ago") % round(s / 60)
    if s < 129600:
        return _("%d hours ago") % round(s / 3600)
    return _("%d days ago") % round(s / 86400)


# ---- the page ------------------------------------------------------------------

class WidgetsPage(SettingsPage):
    def __init__(self, info, settings):
        super().__init__()
        self.settings = settings
        self.set_spacing(18)
        self.set_margin_left(40)
        self.set_margin_right(40)
        self.items = self.load()
        self.open_item = None
        self.save_id = 0
        self.devices = None

        self.pack_start(label(_("Click a widget to change it. Changes show on the panel straight away."), dim=True, wrap=True),
                        False, False, 0)
        self.shown = self.section(_("On your panel, left to right"))
        self.more = self.section(_("Add a widget"))

        self.connect("map", self.on_map)
        settings.listen("widgets", self.on_external)
        settings.listen("edit_widget", lambda *_a: self.open_requested())
        self.connect("unmap", lambda *_a: self.flush())      # page switched or window closing
        if not self.open_requested():
            self.open_item = next((w for w in self.items if w["enabled"] and w["type"] == "weather" and not w["arg"]), None)
            self.rebuild()

    def on_map(self, *_a):
        """All pages share one scroller: let each page be its own height and start at its top."""
        stack = self.get_parent()
        if isinstance(stack, Gtk.Stack) and stack.get_vhomogeneous():
            stack.set_vhomogeneous(False)

            def to_top(*_a):
                scroller = stack.get_ancestor(Gtk.ScrolledWindow)
                if scroller:
                    scroller.get_vadjustment().set_value(0)
            stack.connect("notify::visible-child", to_top)

    def section(self, title):
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        box.pack_start(label(title, bold=True), False, False, 0)
        frame = Gtk.Frame()
        frame.get_style_context().add_class("view")
        rows = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        frame.add(rows)
        box.pack_start(frame, False, False, 0)
        self.pack_start(box, False, False, 0)
        return rows

    # -- data --

    def load(self):
        out = []
        for w in self.settings.get_value("widgets") or []:
            if isinstance(w, dict) and w.get("type") in TYPES:
                item = {"enabled": True, "type": "", "style": "auto", "label": "", "color": "", "arg": "", "place": ""}
                item.update(copy.deepcopy(dict(w)))
                out.append(item)
        return out

    def save(self, soon=False):
        """soon: wait for a pause in typing before the panel redraws."""
        if self.save_id:
            GLib.source_remove(self.save_id)
            self.save_id = 0
        if soon:
            self.save_id = GLib.timeout_add(500, self.save_now)
        else:
            self.settings.set_value("widgets", copy.deepcopy(self.items))

    def save_now(self):
        self.save_id = 0
        self.save()
        return False

    def flush(self):
        if self.save_id:
            self.save()

    def on_external(self, _key, _value):
        """The panel changed the list (dragged a widget, used a menu switch)."""
        new = self.load()
        if self.save_id or new == self.items:
            return
        was = self.open_item
        self.items = new
        self.open_item = next((w for w in new if w == was), None) if was else None
        self.rebuild()

    def open_requested(self):
        """The panel asks for one widget to be opened (a click on "Set city")."""
        # Read only: saving here would crash, xlet-settings has no D-Bus proxy yet
        # while its pages are being built.
        m = re.match(r"(\d+)@(\d+)$", str(self.settings.get_value("edit_widget")))
        if not m or time.time() - int(m.group(2)) > 30:
            return False
        i = int(m.group(1))
        raw = self.settings.get_value("widgets") or []
        self.items = self.load()
        if i < len(raw) and isinstance(raw[i], dict) and raw[i].get("type") in TYPES:
            self.open_item = self.items[sum(1 for w in raw[:i] if isinstance(w, dict) and w.get("type") in TYPES)]
        self.rebuild()
        return True

    # -- changes --

    def add(self, item, kind):
        if item is None:
            item = {"enabled": True, "type": kind, "style": "auto", "label": "", "color": TYPES[kind][2], "arg": "", "place": ""}
        else:
            self.items.remove(item)
            item["enabled"] = True
        last = max([i for i, w in enumerate(self.items) if w["enabled"]], default=-1)
        self.items.insert(last + 1, item)
        self.open_item = item
        self.save()
        self.rebuild()

    def take_off(self, item):
        item["enabled"] = False
        if self.open_item is item:
            self.open_item = None
        self.save()
        self.rebuild()

    def forget(self, item):
        self.items = [w for w in self.items if w is not item]
        self.save()
        self.rebuild()

    def move(self, item, step):
        on = [i for i, w in enumerate(self.items) if w["enabled"]]
        k = next(n for n, i in enumerate(on) if self.items[i] is item) + step
        if 0 <= k < len(on):
            a, b = on[k - step], on[k]
            self.items[a], self.items[b] = self.items[b], self.items[a]
            self.save()
            self.rebuild()

    # -- drawing --

    def rebuild(self):
        for box in (self.shown, self.more):
            for c in box.get_children():
                c.destroy()
        on = [w for w in self.items if w["enabled"]]
        for i, w in enumerate(on):
            if i:
                self.shown.pack_start(Gtk.Separator(), False, False, 0)
            self.shown.pack_start(Row(self, w, i == 0, i == len(on) - 1), False, False, 0)
        if not on:
            empty = label(_("Nothing yet. Add a widget below."), dim=True)
            empty.set_margin_top(14)
            empty.set_margin_bottom(14)
            empty.set_margin_start(16)
            self.shown.pack_start(empty, False, False, 0)

        offers = []
        for kind in TYPES:
            mine = [w for w in self.items if w["type"] == kind]
            off = [w for w in mine if not w["enabled"]]
            for item in off or ([None] if not mine or kind in REPEAT else []):
                offers.append((self.missing(kind), kind, item, len(mine)))
        # second copies go near the end, what cannot work on this computer goes last
        offers.sort(key=lambda o: 2 if o[0] else 1 if o[2] is None and o[3] else 0)
        for i, (missing, kind, item, total) in enumerate(offers):
            if i:
                self.more.pack_start(Gtk.Separator(), False, False, 0)
            self.more.pack_start(self.offer(kind, item, total, missing), False, False, 0)
        self.show_all()

    def offer(self, kind, item, total, missing):
        name, what = TYPES[kind][:2]
        if item is None and total:
            name = _("Another: %s") % name
        box = Gtk.Box(spacing=8, margin=6)
        box.set_margin_start(16)
        words = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        words.pack_start(label(name), False, False, 0)
        words.pack_start(label(missing or (self.summary(item) if item and item["arg"] else what), dim=True), False, False, 0)
        box.pack_start(words, True, True, 0)
        if item is not None and total > 1:
            box.pack_start(icon_button("edit-delete-symbolic", _("Delete this one"), lambda: self.forget(item)), False, False, 0)
        b = Gtk.Button(label=_("Add"), valign=Gtk.Align.CENTER)
        b.get_accessible().set_name(_("Add %s") % name)
        b.connect("clicked", lambda *_a: self.add(item, kind))
        box.pack_start(b, False, False, 0)
        return box

    def device_names(self):
        if self.devices is None:
            self.devices = wireless_devices()
        return self.devices

    def missing(self, kind):
        """Why a widget would have nothing to show on this computer, or None."""
        if kind in ("gpu", "vram") and not has_gpu():
            return _("No supported graphics card found")
        if kind == "gpu_power" and not sensors("power1_average") and not sensors("power1_input") and not GLib.find_program_in_path("nvidia-smi"):
            return _("This graphics card does not report its power")
        if kind in ("battery", "bat_time", "bat_power", "bat_health") and not laptop_batteries():
            return _("No laptop battery found")
        if kind == "fan" and not sensors("fan1_input"):
            return _("No fan sensor found")
        if kind == "wifi" and not any(os.path.exists("/sys/class/net/%s/phy80211" % n) for n in interfaces()):
            return _("No Wi-Fi found")
        if kind == "claude_week" and not os.path.isdir(claude_setup.CLAUDE_DIR):
            return _("Needs Claude Code, which was not found")
        if kind == "swap" and re.search(r"^SwapTotal:\s+0 kB", read("/proc/meminfo"), re.M):
            return _("Swap is turned off")
        return None

    def summary(self, w):
        kind, arg = w["type"], w["arg"].strip()
        if kind == "weather":
            return (w["place"] or arg) if arg else _("Choose your city")
        if kind == "clock":
            return clock_sample(arg or CLOCKS[0])
        if kind == "custom":
            return arg or _("Type a command")
        if kind == "disk":
            return arg if arg and arg != "/" else _("System drive")
        if kind in ("net_down", "net_up"):
            return arg or _("All connections")
        if kind == "device_bat":
            return arg or _("First device found")
        return arg or self.missing(kind) or TYPES[kind][1]


class Row(Gtk.Box):
    """One widget on the panel, with its editor folded underneath."""

    def __init__(self, page, item, first, last):
        super().__init__(orientation=Gtk.Orientation.VERTICAL)
        self.page = page
        self.item = item
        self.kind = item["type"]
        self.gone = False
        self.search_id = 0
        self.search_no = 0
        self.connect("destroy", self.on_destroy)

        head = Gtk.Box(spacing=2, margin=4)
        self.toggle = Gtk.Button(relief=Gtk.ReliefStyle.NONE)
        self.toggle.set_tooltip_text(_("Change this widget"))
        inner = Gtk.Box(spacing=10)
        self.arrow = Gtk.Image()
        inner.pack_start(self.arrow, False, False, 0)
        self.dot = Gtk.DrawingArea(width_request=12, height_request=12, valign=Gtk.Align.CENTER)
        self.dot.connect("draw", self.draw_dot)
        inner.pack_start(self.dot, False, False, 0)
        words = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        words.pack_start(label(TYPES[self.kind][0], bold=True), False, False, 0)
        self.sub = label("", dim=True)
        words.pack_start(self.sub, False, False, 0)
        inner.pack_start(words, True, True, 0)
        self.toggle.add(inner)
        self.toggle.connect("clicked", self.on_toggle)
        head.pack_start(self.toggle, True, True, 0)

        up = icon_button("go-up-symbolic", _("Move left on the panel"), lambda: page.move(item, -1))
        down = icon_button("go-down-symbolic", _("Move right on the panel"), lambda: page.move(item, 1))
        up.set_sensitive(not first)
        down.set_sensitive(not last)
        head.pack_start(up, False, False, 0)
        head.pack_start(down, False, False, 0)
        head.pack_start(icon_button("list-remove-symbolic", _("Take off the panel"), lambda: page.take_off(item)), False, False, 0)
        self.pack_start(head, False, False, 0)

        self.revealer = Gtk.Revealer(transition_duration=120)
        self.pack_start(self.revealer, False, False, 0)
        self.refresh()
        self.set_open(page.open_item is item)

    def on_destroy(self, *_a):
        self.gone = True
        if self.search_id:
            GLib.source_remove(self.search_id)
            self.search_id = 0

    def draw_dot(self, _w, cr):
        c = rgba(self.item["color"], TYPES[self.kind][2])
        cr.arc(6, 6, 5, 0, 6.2832)
        cr.set_source_rgba(c.red, c.green, c.blue, c.alpha)
        cr.fill_preserve()
        cr.set_source_rgba(0, 0, 0, 0.35)
        cr.set_line_width(1)
        cr.stroke()

    def refresh(self):
        self.sub.set_text(self.page.summary(self.item))
        self.dot.queue_draw()

    def on_toggle(self, *_a):
        opening = not self.revealer.get_reveal_child()
        for row in self.page.shown.get_children():
            if isinstance(row, Row) and row is not self:
                row.set_open(False)
        self.page.open_item = self.item if opening else None
        self.set_open(opening)

    def set_open(self, state):
        if state and not self.revealer.get_child():
            self.revealer.add(self.editor())
            self.revealer.show_all()
        self.revealer.set_reveal_child(state)
        self.arrow.set_from_icon_name("pan-down-symbolic" if state else "pan-end-symbolic", Gtk.IconSize.BUTTON)

    def change(self, key, value, soon=False):
        if self.item[key] != value:
            self.item[key] = value
            self.refresh()
            self.page.save(soon)

    # -- the editor --

    def editor(self):
        self.grid = Gtk.Grid(column_spacing=16, row_spacing=10, margin_start=64, margin_end=16, margin_top=6, margin_bottom=16)
        self.line = 0
        build = {"net_down": self.edit_net, "net_up": self.edit_net, "cpu_temp": self.edit_temp, "gpu_temp": self.edit_temp,
                 "fan": self.edit_fan, "disk": self.edit_disk, "battery": self.edit_battery, "device_bat": self.edit_device,
                 "clock": self.edit_clock, "custom": self.edit_custom, "claude_week": self.edit_claude,
                 "weather": self.edit_weather}.get(self.kind)
        if build:
            build()

        styles = list(TYPES[self.kind][3])
        now = self.item["style"] if self.item["style"] not in ("", "auto") else styles[0]
        if now not in styles and now in STYLES:
            styles.append(now)
        self.field(_("Draw as"), combo([(s, STYLES[s]) for s in styles], now, lambda v: self.change("style", v)))

        cap = Gtk.Entry(text=self.item["label"], placeholder_text=_("Automatic"), width_chars=16)
        cap.connect("changed", lambda e: self.change("label", e.get_text(), True))
        self.field(_("Name on the panel"), cap)

        default = TYPES[self.kind][2]
        colour = Gtk.ColorButton(rgba=rgba(self.item["color"], default), title=_("Colour"))
        colour.connect("color-set", lambda b: self.change("color", "#%02X%02X%02X" % tuple(
            round(v * 255) for v in (b.get_rgba().red, b.get_rgba().green, b.get_rgba().blue))))
        reset = Gtk.Button(label=_("Reset"))

        def on_reset(*_a):
            colour.set_rgba(rgba(default, default))
            self.change("color", default)
        reset.connect("clicked", on_reset)
        box = Gtk.Box(spacing=8)
        box.pack_start(colour, False, False, 0)
        box.pack_start(reset, False, False, 0)
        self.field(_("Colour"), box)
        return self.grid

    def field(self, text, widget):
        l = label(text)
        l.set_valign(Gtk.Align.CENTER)
        l.set_mnemonic_widget(widget)
        widget.set_halign(Gtk.Align.START)
        widget.set_hexpand(True)
        self.grid.attach(l, 0, self.line, 1, 1)
        self.grid.attach(widget, 1, self.line, 1, 1)
        self.line += 1

    def wide(self, widget):
        self.grid.attach(widget, 0, self.line, 2, 1)
        self.line += 1

    def pick(self, text, options):
        self.field(text, combo(options, self.item["arg"].strip(), lambda v: self.change("arg", v)))

    def edit_disk(self):
        self.pick(_("Drive"), [("/" if self.item["arg"].strip() else "", _("System drive"))] + [(m, m) for m in mounts() if m != "/"])

    def edit_net(self):
        self.pick(_("Connection"), [("", _("All connections"))] + [(n, n) for n in interfaces()])

    def edit_temp(self):
        self.pick(_("Sensor"), [("", _("Automatic"))] + [(n, n) for n in sensors()])

    def edit_fan(self):
        self.pick(_("Sensor"), [("", _("Automatic"))] + [(n, n) for n in sensors("fan1_input")])

    def edit_battery(self):
        self.pick(_("Battery"), [("", _("Automatic"))] + [(n, n) for n in laptop_batteries()])

    def edit_device(self):
        names = self.page.device_names()
        self.pick(_("Device"), [("", _("First device found"))] + [(n, n) for n in names])
        if not names:
            self.wide(label(_("No wireless device is reporting its battery right now. Connect it, then open this window again."),
                            dim=True, wrap=True))

    def edit_clock(self):
        now = self.item["arg"].strip() or CLOCKS[0]
        entry = Gtk.Entry(text=now, width_chars=18)
        entry.set_tooltip_text(_("%H:%M is 24 hour time, %l:%M %P is 12 hour time, %a day, %d date, %b month"))
        entry.connect("changed", lambda e: self.change("arg", e.get_text(), True))
        self.field(_("Show"), combo([(c, clock_sample(c)) for c in CLOCKS] + [("custom", _("My own format"))],
                                    now if now in CLOCKS else "custom",
                                    lambda v: entry.grab_focus() if v == "custom" else entry.set_text(v)))
        self.field(_("Format"), entry)

    def edit_custom(self):
        entry = Gtk.Entry(text=self.item["arg"], placeholder_text="uname -r", width_chars=36)
        entry.connect("activate", lambda e: self.change("arg", e.get_text()))
        use = Gtk.Button(label=_("Use"))
        use.connect("clicked", lambda *_a: self.change("arg", entry.get_text()))
        box = Gtk.Box(spacing=8)
        box.pack_start(entry, True, True, 0)
        box.pack_start(use, False, False, 0)
        self.field(_("Command"), box)
        self.wide(label(_("The first line it prints goes on the panel. A number from 0 to 100 also fills the ring or bar."),
                        dim=True, wrap=True))

    # -- Claude --

    def edit_claude(self):
        self.claude_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        self.wide(self.claude_box)
        self.draw_claude()

    def draw_claude(self, error=None):
        for c in self.claude_box.get_children():
            c.destroy()
        s = claude_setup.status()
        action = None
        if s["last"]:
            text = _("Connected. Last reading %s.") % ago(s["last"])
        elif s["ours"]:
            text = _("Connected. The first reading appears after Claude Code's next reply.")
        elif s["installed"]:
            text = _("Not connected yet. Connecting adds Taskbar Widgets to your Claude Code settings. "
                     "A status line you already use keeps working, and a backup of the file is kept.")
            action = (_("Connect Claude Code"), claude_setup.connect)
        else:
            text = _("Claude Code was not found on this computer. Install it and open it once, then come back here.")
        if s["ours"]:
            action = (_("Disconnect"), claude_setup.disconnect)
        self.claude_box.pack_start(label(text, wrap=True), False, False, 0)
        if error:
            self.claude_box.pack_start(label(error, wrap=True), False, False, 0)
        if action:
            b = Gtk.Button(label=action[0], halign=Gtk.Align.START)
            b.connect("clicked", lambda *_a: self.run_claude(action[1]))
            self.claude_box.pack_start(b, False, False, 0)
        self.claude_box.show_all()

    def run_claude(self, fn):
        try:
            fn()
            self.draw_claude()
        except claude_setup.SetupError as e:
            self.draw_claude(str(e))

    # -- weather --

    def edit_weather(self):
        self.now = label("", wrap=True)
        self.wide(self.now)

        self.hint = Gtk.Button(halign=Gtk.Align.START)
        self.hint.set_no_show_all(True)
        self.wide(self.hint)
        tz = timezone_place()
        self.home = tz[2] if tz else ""
        if tz and not self.item["arg"].strip():
            city, country, code, coords = tz
            name = ", ".join(x for x in (city, country) if x)
            self.hint.set_label(_("Use %s") % name)
            self.hint.get_style_context().add_class("suggested-action")
            self.hint.connect("clicked", lambda *_a: self.set_place(coords, name, code))
            self.hint.show()

        self.search = Gtk.SearchEntry(placeholder_text=_("Type your city or suburb"), hexpand=True)
        self.search.get_accessible().set_name(_("Weather location"))
        self.search.connect("changed", self.on_search)
        self.search.connect("activate", lambda *_a: self.found and self.choose(self.found[0]))
        self.wide(self.search)
        self.results = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        self.wide(self.results)
        self.found = []

        s = self.page.settings
        self.units = combo([("celsius", _("Celsius")), ("fahrenheit", _("Fahrenheit"))], s.get_value("weather_units"),
                           lambda v: (s.set_value("weather_units", v), self.show_now()))
        self.field(_("Units"), self.units)
        self.field(_("Small text shows"), combo([
            ("condition", _("Conditions")), ("feels", _("Feels like")),
            ("range", _("Today's low and high")), ("plain", _("Just the name"))],
            s.get_value("weather_caption"), lambda v: s.set_value("weather_caption", v)))
        self.show_now()

    def show_now(self):
        """Say which place is set and prove it works with a live reading."""
        arg = self.item["arg"]
        m = COORDS.match(arg)
        if not m:
            self.now.set_text(_("Where are you? Pick your city and the panel shows its weather."))
            return
        base = _("Showing weather for <b>%s</b>") % GLib.markup_escape_text(self.item["place"] or arg)
        self.now.set_markup(base)
        unit = self.page.settings.get_value("weather_units")

        def done(data, _err):
            if self.gone or arg != self.item["arg"] or unit != self.page.settings.get_value("weather_units"):
                return
            try:
                extra = _("%d° right now") % round(data["current"]["temperature_2m"])
            except (TypeError, KeyError):
                extra = _("but the weather service did not answer. The panel will keep trying.")
            self.now.set_markup(base + ", " + extra)
        fetch("https://api.open-meteo.com/v1/forecast?" + urllib.parse.urlencode({
            "latitude": m.group(1), "longitude": m.group(2), "current": "temperature_2m", "temperature_unit": unit}), done)

    def set_place(self, coords, name, country=""):
        first = not self.item["arg"].strip()
        self.item["place"] = name
        self.item["arg"] = coords
        self.refresh()
        self.page.save()
        self.hint.hide()
        self.search.set_text("")
        self.show_results([])
        if first and country in FAHRENHEIT:
            self.units.set_active_id("fahrenheit")
        self.show_now()

    def on_search(self, *_a):
        if self.search_id:
            GLib.source_remove(self.search_id)
        self.search_no += 1
        self.search_id = GLib.timeout_add(350, self.do_search)

    def do_search(self):
        self.search_id = 0
        text = self.search.get_text().strip()
        no = self.search_no
        m = COORDS.match(text)
        if m and abs(float(m.group(1))) <= 90 and abs(float(m.group(2))) <= 180:
            c = "%s,%s" % m.groups()
            self.show_results([(c, c, _("Use these coordinates"), "")])
            return False
        if len(text) < 2:
            self.show_results([])
            return False
        self.show_results([], _("Searching..."))
        # "Melbourne, Australia" finds nothing on this service, so search for the
        # first part and put the matches for the rest on top.
        name, _comma, rest = text.partition(",")
        rest = rest.strip().lower()
        lang = GLib.get_language_names()[0][:2].lower()

        def done(data, err):
            if self.gone or no != self.search_no:
                return
            if err:
                self.show_results([], _("Could not search. Check your internet connection and try again."))
                return
            found = data.get("results") or []
            if rest:
                found.sort(key=lambda r: not any(rest in str(r.get(k, "")).lower()
                                                 for k in ("admin1", "admin2", "country", "country_code")))
            else:   # towns in this computer's own country first
                found.sort(key=lambda r: r.get("country_code") != self.home or (r.get("population") or 0) < 1000)
            places = []
            for r in found[:6]:
                where = ", ".join(x for x in dict.fromkeys((r.get("admin1"), r.get("country"))) if x and x != r["name"])
                places.append(("%.4f,%.4f" % (r["latitude"], r["longitude"]), r["name"], where, r.get("country_code", "")))
            self.show_results(places, None if places else _("No place called \"%s\". Try just the city name.") % text)
        fetch("https://geocoding-api.open-meteo.com/v1/search?" + urllib.parse.urlencode({
            "name": name.strip(), "count": 30, "format": "json",
            "language": lang if re.match("[a-z]{2}$", lang) else "en"}), done)
        return False

    def show_results(self, places, message=None):
        for c in self.results.get_children():
            c.destroy()
        self.found = places
        if message:
            self.results.pack_start(label(message, dim=True, wrap=True), False, False, 4)
        for p in places:
            b = Gtk.Button(relief=Gtk.ReliefStyle.NONE)
            box = Gtk.Box(spacing=8)
            box.pack_start(label(p[1], bold=True), False, False, 0)
            box.pack_start(label(p[2], dim=True), False, False, 0)
            b.add(box)
            b.connect("clicked", lambda _b, p=p: self.choose(p))
            self.results.pack_start(b, False, False, 0)
        self.results.show_all()

    def choose(self, p):
        coords, name, where, country = p
        self.set_place(coords, name if name == coords or not where else name + ", " + where, country)
