# SPDX-License-Identifier: GPL-2.0-or-later
# Adapted for Cinnamon Quick Hub, 2026. See NOTICE for details.
from gi.repository import Gio, GLib, Gtk, Pango
from xapp.SettingsWidgets import SettingsWidget

PATH = "/org/Cinnamon/QuickHub/Tray"
INTERFACE = "org.Cinnamon.QuickHub.Tray"


class TraySettings(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.rows = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        self.pack_start(self.rows, True, True, 0)
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.pending = 0
        self.connect("map", self.refresh)
        self.connect("destroy", self.cleanup)
        self.signal = self.bus.signal_subscribe(
            "org.Cinnamon", INTERFACE, "Changed", PATH, None,
            Gio.DBusSignalFlags.NONE, self.refresh)

    def cleanup(self, *_):
        self.bus.signal_unsubscribe(self.signal)
        self.pending += 1

    def refresh(self, *_):
        if self.get_mapped():
            self.request("List")

    def request(self, method, *args):
        self.pending += 1
        params = GLib.Variant("(ss)", args) if args else None
        self.bus.call("org.Cinnamon", PATH, INTERFACE, method, params, None,
                      Gio.DBusCallFlags.NONE, 3000, None, self.finished, self.pending)

    def finished(self, bus, result, serial):
        if serial != self.pending:
            return
        try:
            entries, = bus.call_finish(result).unpack()
        except GLib.Error:
            self.draw_rows([], "Enable the tray to manage icons.")
            return
        self.draw_rows(entries, "No tray icons found")

    def draw_rows(self, entries, empty):
        for child in self.rows.get_children():
            child.destroy()
        self.rows.add(Gtk.Label(label="Icons shown in the panel", xalign=0))
        if not entries:
            self.rows.add(Gtk.Label(label=empty, xalign=0))
        for app, name, running, hidden, attention, changed in entries:
            self.rows.add(Gtk.Separator())
            row = Gtk.Box(spacing=8)
            label = Gtk.Label(label=name if running else name + " (not running)", xalign=0)
            label.set_ellipsize(Pango.EllipsizeMode.END)
            label.set_max_width_chars(38)
            row.pack_start(label, True, True, 0)
            toggle = Gtk.Switch(active=not hidden)
            toggle.connect("notify::active", lambda w, ps, i=app:
                           self.request("Change", i, "pin" if w.get_active() else "hide"))
            row.add(toggle)
            self.rows.add(row)
            if hidden:
                check = Gtk.CheckButton(label="Show in panel when its icon changes", active=attention)
                check.connect("toggled", lambda w, i=app:
                              self.request("Change", i, "watch" if w.get_active() else "unwatch"))
                self.rows.add(check)
            if not running:
                self.action("Forget app", app, "forget")
            elif hidden and attention:
                if changed:
                    self.action("This look is normal", app, "normal")
                    self.action("Ignore this look", app, "ignore")
                else:
                    self.action("Re-learn normal icon", app, "relearn")
        if entries:
            self.action("Hide all in overflow", "", "hide-all")
            if any(not e[2] for e in entries):
                self.action("Forget all apps that aren't running", "", "forget-all")
        self.rows.show_all()

    def action(self, label, app, action):
        button = Gtk.Button(label=label)
        button.connect("clicked", lambda *_: self.request("Change", app, action))
        self.rows.add(button)
