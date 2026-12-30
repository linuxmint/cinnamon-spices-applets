#!/usr/bin/python3
"""
Clinnamon — drop-zone and file-picker helper.

Cinnamon's own windows (chrome actors) can follow an X drag-and-drop but
never receive the dropped data. While a file is dragged over a chat, the
applet asks this helper to place an invisible X window exactly over it:
the drop lands here and the file URIs are passed back to the applet.
The helper also shows the "attach a file" dialog.

Protocol: one JSON object per line.
  stdin:  {"cmd": "show", "id": 3, "x": 0, "y": 0, "w": 400, "h": 600}
          {"cmd": "hide", "id": 3}
          {"cmd": "choose", "id": 3, "title": "...", "x": 0, "y": 0}
          {"cmd": "quit"}
  stdout: {"ev": "ready"}
          {"ev": "enter" | "leave", "id": 3}
          {"ev": "files", "id": 3, "uris": ["file:///..."]}
"""

import json
import sys

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib, Gtk  # noqa: E402

TARGETS = [Gtk.TargetEntry.new("text/uri-list", 0, 0)]


def emit(**msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


class Zone(Gtk.Window):
    """An invisible, override-redirect window that accepts file drops."""

    def __init__(self, zid):
        super().__init__(type=Gtk.WindowType.POPUP)
        self.zid = zid
        self.inside = False
        visual = self.get_screen().get_rgba_visual()
        if visual is not None:
            self.set_visual(visual)
        self.set_app_paintable(True)
        self.set_accept_focus(False)
        self.connect("draw", self._draw)
        self.drag_dest_set(Gtk.DestDefaults.ALL, TARGETS, Gdk.DragAction.COPY)
        self.connect("drag-motion", self._motion)
        self.connect("drag-leave", self._leave)
        self.connect("drag-data-received", self._received)

    def _draw(self, widget, cr):
        cr.set_source_rgba(0, 0, 0, 0)
        cr.set_operator(0)  # CLEAR: fully transparent, Cinnamon draws the feedback
        cr.paint()
        return True

    def place(self, x, y, w, h):
        self.move(x, y)
        self.resize(max(1, w), max(1, h))
        self.show()
        self.get_window().raise_()

    def _motion(self, widget, ctx, x, y, time):
        if not self.inside:
            self.inside = True
            emit(ev="enter", id=self.zid)
        return False  # DestDefaults.ALL handles the status

    def _leave(self, widget, ctx, time):
        # GTK sends drag-leave right before a drop too: report it a bit later,
        # once we know whether a drop followed.
        self.inside = False
        GLib.timeout_add(150, self._report_leave)

    def _report_leave(self):
        if not self.inside:
            emit(ev="leave", id=self.zid)
        return False

    def _received(self, widget, ctx, x, y, data, info, time):
        uris = [u for u in (data.get_uris() or []) if u]
        if uris:
            emit(ev="files", id=self.zid, uris=uris)


class Helper:
    def __init__(self):
        self.zones = {}
        GLib.io_add_watch(GLib.IOChannel.unix_new(sys.stdin.fileno()),
                          GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP,
                          self._on_stdin)
        emit(ev="ready")

    def _on_stdin(self, channel, cond):
        if cond & GLib.IOCondition.HUP:
            line = sys.stdin.readline()
            if not line:
                Gtk.main_quit()
                return False
        else:
            line = sys.stdin.readline()
        if not line:
            Gtk.main_quit()
            return False
        try:
            self.handle(json.loads(line))
        except Exception as e:  # never die on a bad line
            sys.stderr.write("dropzone: %s\n" % e)
        return True

    def handle(self, m):
        cmd, zid = m.get("cmd"), m.get("id", 0)
        if cmd == "show":
            zone = self.zones.get(zid) or Zone(zid)
            self.zones[zid] = zone
            zone.place(int(m["x"]), int(m["y"]), int(m["w"]), int(m["h"]))
        elif cmd == "hide":
            zone = self.zones.pop(zid, None)
            if zone:
                zone.destroy()
        elif cmd == "choose":
            self.choose(zid, m.get("title") or "Attach files", bool(m.get("folder")))
        elif cmd == "quit":
            Gtk.main_quit()

    def choose(self, zid, title, folder=False):
        action = Gtk.FileChooserAction.SELECT_FOLDER if folder else Gtk.FileChooserAction.OPEN
        dlg = Gtk.FileChooserDialog(title=title, action=action)
        dlg.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_OPEN, Gtk.ResponseType.ACCEPT)
        dlg.set_select_multiple(not folder)
        dlg.set_keep_above(True)
        dlg.set_position(Gtk.WindowPosition.CENTER)
        dlg.set_default_response(Gtk.ResponseType.ACCEPT)
        if dlg.run() == Gtk.ResponseType.ACCEPT:
            emit(ev="files", id=zid, uris=dlg.get_uris())
        else:
            emit(ev="cancel", id=zid)
        dlg.destroy()


if __name__ == "__main__":
    Helper()
    Gtk.main()
