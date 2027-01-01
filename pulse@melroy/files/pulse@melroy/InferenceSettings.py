"""Cinnamon Settings widget for protected local inference endpoints."""

import importlib.util
import json
import os
from pathlib import Path
import time

from gi.repository import Gio, GLib, Gtk
from JsonSettingsWidgets import SettingsWidget


spec = importlib.util.spec_from_file_location(
    "pulse_credentials", Path(__file__).with_name("credentials.py")
)
credentials = importlib.util.module_from_spec(spec)
spec.loader.exec_module(credentials)


def focus_clicked_tab(widget):
    # Cinnamon uses Gtk.StackSwitcher. Let clicked tabs take keyboard focus so
    # themes that fill focused buttons never paint the previous tab as selected.
    stack = widget.get_ancestor(Gtk.Stack)
    window = widget.get_toplevel()
    if stack is None or not isinstance(window, Gtk.Window):
        return GLib.SOURCE_REMOVE

    def find_switcher(container):
        if isinstance(container, Gtk.StackSwitcher) and container.get_stack() == stack:
            return container
        if isinstance(container, Gtk.Container):
            for child in container.get_children():
                if switcher := find_switcher(child):
                    return switcher
        return None

    if switcher := find_switcher(window):
        for tab in switcher.get_children():
            tab.set_focus_on_click(True)
    return GLib.SOURCE_REMOVE


class AuthenticationWidget(SettingsWidget):
    def __init__(self, _info, _key, _settings):
        super().__init__()
        self._auth_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        self.pack_start(self._auth_box, True, True, 0)
        self._empty_notice = Gtk.Label(xalign=0, wrap=True)
        self._empty_notice.set_no_show_all(True)  # Only refresh() controls the empty state.
        self._auth_box.pack_start(self._empty_notice, False, False, 0)
        self._endpoint_rows = {}
        self._refresh_source = None
        self.connect("map", self.start_refresh)
        self.connect("unmap", self.stop_refresh)
        self.connect("destroy", self.stop_refresh)
        self.connect("hierarchy-changed", lambda widget, _: GLib.idle_add(focus_clicked_tab, widget))
        self.show_all()

    def start_refresh(self, *_):
        if self._refresh_source is None:
            # The session bus releases the name even if Settings exits unexpectedly.
            self._bus_owner = Gio.bus_own_name(
                Gio.BusType.SESSION, "org.melroy.Pulse.InferenceSettings",
                Gio.BusNameOwnerFlags.NONE, None, None, None)
            self._opened_at = time.monotonic()
            self.refresh()
            self._refresh_source = GLib.timeout_add_seconds(2, self.refresh)

    def stop_refresh(self, *_):
        if self._refresh_source is not None:
            Gio.bus_unown_name(self._bus_owner)
            GLib.source_remove(self._refresh_source)
            self._refresh_source = None

    def refresh(self):
        pending = False
        try:
            path = Path(os.environ["XDG_RUNTIME_DIR"]) / "pulse-inference.json"
            snapshot = json.loads(path.read_text())
            fresh = time.monotonic() - snapshot["time"] < 25
            servers = snapshot["servers"] if fresh else []
            # A suspended collector writes once, so its snapshot may be old on opening.
            pending = snapshot.get("discovery_pending", False) and (
                fresh or time.monotonic() - self._opened_at < 3)
        except (OSError, KeyError, ValueError):
            servers = []
        visible = {server["id"]: server for server in servers if server.get("authentication")}
        for endpoint in self._endpoint_rows.keys() - visible.keys():
            self._endpoint_rows.pop(endpoint)[0].destroy()
        for endpoint, server in visible.items():
            if endpoint not in self._endpoint_rows:
                self._endpoint_rows[endpoint] = self.make_row(endpoint, server["engine"])
            _, status, _, entry, save, remove = self._endpoint_rows[endpoint]
            status.set_text({
                "token-rejected": "The server rejected the saved token.",
                "keyring-locked": "Unlock your desktop keyring to use the saved token.",
                "keyring-unavailable": "Desktop keyring unavailable.",
            }.get(server["status"], "Token saved." if server.get("has_token") else "Bearer token required."))
            idle = entry.get_sensitive()
            save.set_sensitive(idle and bool(entry.get_text().strip()))
            remove.set_sensitive(idle and bool(server.get("has_token") or server["status"] == "keyring-locked"))
        self._empty_notice.set_text("Looking for inference servers…" if pending else
                                    "No protected inference servers detected.")
        self._empty_notice.set_visible(not self._endpoint_rows)
        return GLib.SOURCE_CONTINUE

    def make_row(self, endpoint, engine):
        row = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        title = Gtk.Label(label=f"{engine}  {endpoint.removeprefix('http://')}", xalign=0)
        status = Gtk.Label(xalign=0, wrap=True)
        message = Gtk.Label(xalign=0, wrap=True)
        controls = Gtk.Box(spacing=6)
        entry = Gtk.Entry(visibility=False, placeholder_text="Bearer token", activates_default=False)
        entry.set_input_purpose(Gtk.InputPurpose.PASSWORD)
        entry.get_accessible().set_name(f"Bearer token for {engine} at {endpoint}")
        save = Gtk.Button(label="Save")
        remove = Gtk.Button(label="Remove")
        controls.pack_start(entry, True, True, 0)
        controls.pack_start(save, False, False, 0)
        controls.pack_start(remove, False, False, 0)
        for widget in (title, status, controls, message):
            row.pack_start(widget, False, False, 0)
        self._auth_box.pack_start(row, False, False, 0)

        def finish(_source, result, operation):
            try:
                operation(result)
                entry.set_text("")
                message.set_text("")
            except GLib.Error:
                message.set_text("Could not update the desktop keyring.")
            entry.set_sensitive(True)
            self.refresh()

        def apply(_widget, clear=False):
            if not credentials.Secret:
                message.set_text("The desktop keyring is unavailable.")
                return
            try:
                attributes = credentials.endpoint_attributes(endpoint)
                token = None if clear else credentials.normalize_token(entry.get_text())
            except ValueError as error:
                message.set_text(str(error))
                return
            entry.set_sensitive(False)
            save.set_sensitive(False)
            remove.set_sensitive(False)
            message.set_text("")
            secret = credentials.Secret
            if clear:
                secret.password_clear(credentials.SCHEMA, attributes, None, finish, secret.password_clear_finish)
            else:
                secret.password_store(credentials.SCHEMA, attributes, secret.COLLECTION_DEFAULT,
                                      f"Pulse · {engine} · {endpoint}", token,
                                      None, finish, secret.password_store_finish)

        save.connect("clicked", apply)
        remove.connect("clicked", apply, True)
        entry.connect("activate", lambda widget: apply(widget) if widget.get_text().strip() else None)
        entry.connect("changed", lambda widget: save.set_sensitive(bool(widget.get_text().strip())))
        row.show_all()
        return row, status, message, entry, save, remove
