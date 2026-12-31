#!/usr/bin/python3
# Custom settings widget: a button that asks for confirmation and requests
# the running applet to clear the clipboard history through the clear-history
# setting key.

import gettext
import os
import time

from gi.repository import Gtk
from JsonSettingsWidgets import *

UUID = "gemmifera@SirafimsBrain"


def _translate(text):
    home = os.path.expanduser("~")
    for localedir in (os.path.join(home, ".local/share/locale"), "/usr/share/locale"):
        try:
            return gettext.translation(UUID, localedir).gettext(text)
        except Exception:
            continue
    return text


class ClearHistory(SettingsWidget):
    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.key = key
        self.settings = settings

        self.button = Gtk.Button(label=info.get("description", ""))
        self.button.set_halign(Gtk.Align.START)
        self.button.set_valign(Gtk.Align.CENTER)
        self.button.connect("clicked", self._on_clicked)
        self.pack_start(self.button, False, False, 0)

        self.set_tooltip_text(info.get("tooltip", ""))

    def _on_clicked(self, widget):
        dialog = Gtk.MessageDialog(
            transient_for=self.get_toplevel(),
            modal=True,
            message_type=Gtk.MessageType.WARNING,
            buttons=Gtk.ButtonsType.YES_NO,
            text=_translate("Are you sure you want to clear the history? Pinned entries are removed too."))
        response = dialog.run()
        dialog.destroy()
        if response == Gtk.ResponseType.YES:
            self.settings.set_value(self.key, int(time.time() * 1000))
