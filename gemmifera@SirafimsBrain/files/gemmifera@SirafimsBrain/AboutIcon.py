#!/usr/bin/python3
# Custom settings widget: shows the Gemmifera application icon on the About page.

import os

from gi.repository import Gtk
from JsonSettingsWidgets import *


class AboutIcon(SettingsWidget):
    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.key = key
        self.settings = settings
        self.info = info

        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "about.png")
        image = Gtk.Image.new_from_file(path)
        image.set_halign(Gtk.Align.CENTER)
        image.set_margin_top(6)
        image.set_margin_bottom(6)
        self.pack_start(image, True, True, 0)
