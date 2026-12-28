import json
import subprocess

from gi.repository import Gdk, Gtk
from JsonSettingsWidgets import SettingsWidget


def get_networks():
    command = ["/usr/bin/p81-helper-daemon", "ctl", "get-networks"]
    reply = json.loads(subprocess.run(command, capture_output=True, check=True, timeout=3).stdout)
    return [network["name"] for network in reply["privateNetworks"] + reply["publicNetworks"]]


class NetworkColors(SettingsWidget):
    """One row per network with its color button. Saves to the "colors" setting."""

    def __init__(self, info, key, settings):
        super().__init__()
        self.settings = settings
        self.buttons = {}
        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(10)

        try:
            networks = get_networks()
        except (OSError, subprocess.SubprocessError, ValueError, KeyError) as error:
            print(f"Could not get the networks: {error!r}")
            networks = []
        if not networks:
            self.add(Gtk.Label(label="No networks found. Open the Perimeter81 app, then reopen this window."))

        for name in networks:
            button = Gtk.ColorButton(title=name)
            button.connect("color-set", self.save, name)
            self.buttons[name] = button
            row = Gtk.Box()
            row.pack_start(Gtk.Label(label=name), False, False, 0)
            row.pack_end(button, False, False, 0)
            self.add(row)

        self.show_colors()
        settings.listen("colors", self.show_colors)  # reset to defaults, import from a file

    def show_colors(self, *args):
        colors = self.settings.get_value("colors")
        for name, button in self.buttons.items():
            rgba = Gdk.RGBA()
            rgba.parse(colors.get(name) or self.settings.get_value("default-color"))
            button.set_rgba(rgba)

    def save(self, button, name):
        colors = self.settings.get_value("colors")
        self.settings.set_value("colors", {**colors, name: button.get_rgba().to_string()})
