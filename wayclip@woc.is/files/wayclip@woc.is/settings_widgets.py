# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 woc.is

# Custom widgets for the Wayclip settings dialog (xlet-settings loads this
# module through "type": "custom" in settings-schema.json).

import gettext
import os

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gio, GLib, Gtk  # noqa: E402
from xapp.SettingsWidgets import SettingsWidget

UUID = 'wayclip@woc.is'


def _translator():
    # Same lookup as xlet-settings: user install first, then the system (.deb).
    for localedir in (os.path.expanduser('~/.local/share/locale'), '/usr/share/locale'):
        try:
            return gettext.translation(UUID, localedir).gettext
        except OSError:
            pass
    return lambda s: s


_ = _translator()


def default_dir():
    return os.path.join(GLib.get_user_state_dir(), 'wayclip')


def to_path(value):
    """The setting holds a URI (older values may be a plain path)."""
    if not value:
        return default_dir()
    if '://' in value:
        return Gio.File.new_for_uri(value).get_path() or value
    return os.path.expanduser(value)


def to_uri(path):
    return Gio.File.new_for_path(path).get_uri()


class HistoryDirChooser(SettingsWidget):
    """The history folder as a full path: editable entry, a folder picker
    and a reset to the default."""

    def __init__(self, info, key, settings):
        super().__init__()
        self.key = key
        self.settings = settings

        label = Gtk.Label(label=_(info.get('description', '')), halign=Gtk.Align.START)
        self.pack_start(label, False, False, 0)

        box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self.entry = Gtk.Entry(hexpand=True, width_chars=36)
        self.entry.connect('activate', self._apply)
        self.entry.connect('focus-out-event', self._apply)
        box.pack_start(self.entry, True, True, 0)

        browse = Gtk.Button.new_with_label(_('Choose…'))
        browse.connect('clicked', self._browse)
        box.pack_start(browse, False, False, 0)

        reset = Gtk.Button.new_from_icon_name('edit-undo-symbolic', Gtk.IconSize.BUTTON)
        reset.set_tooltip_text(_('Default folder (%s)') % default_dir())
        reset.connect('clicked', lambda *a: self._set(default_dir()))
        box.pack_start(reset, False, False, 0)

        self.pack_end(box, True, True, 0)
        self.content_widget = self.entry

        if 'tooltip' in info:
            label.set_tooltip_text(_(info['tooltip']))
            self.entry.set_tooltip_text(_(info['tooltip']))

        self.settings.listen(self.key, self._on_setting_changed)
        self._show()

    def _show(self):
        self.entry.set_text(to_path(self.settings.get_value(self.key)))
        self.entry.get_style_context().remove_class('error')

    def _on_setting_changed(self, key, value):
        self._show()

    def _set(self, path):
        path = os.path.normpath(os.path.expanduser(path))
        if not os.path.isabs(path):
            self.entry.get_style_context().add_class('error')
            return
        self.settings.set_value(self.key, to_uri(path))
        self._show()

    def _apply(self, *args):
        text = self.entry.get_text().strip()
        if text and os.path.normpath(os.path.expanduser(text)) != to_path(self.settings.get_value(self.key)):
            self._set(text)
        elif not text:
            self._show()
        return False

    def _browse(self, *args):
        dialog = Gtk.FileChooserDialog(title=_('History folder'),
                                       transient_for=self.get_toplevel(),
                                       action=Gtk.FileChooserAction.SELECT_FOLDER)
        dialog.add_buttons(_('Cancel'), Gtk.ResponseType.CANCEL, _('Select'), Gtk.ResponseType.OK)
        current = to_path(self.settings.get_value(self.key))
        start = current if os.path.isdir(current) else os.path.dirname(current)
        if os.path.isdir(start):
            dialog.set_current_folder(start)
        if dialog.run() == Gtk.ResponseType.OK and dialog.get_filename():
            self._set(dialog.get_filename())
        dialog.destroy()
