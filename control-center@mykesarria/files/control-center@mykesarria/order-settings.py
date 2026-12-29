# SPDX-License-Identifier: GPL-3.0-or-later
import gettext
from pathlib import Path

from gi.repository import Gtk
from xapp.SettingsWidgets import SettingsWidget

_ = gettext.translation('control-center@mykesarria',
    localedir=str(Path.home() / '.local/share/locale'), fallback=True).gettext


class ShortcutOrder(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.settings = settings
        self.shortcuts = {
            'network': (_('Ethernet'), 'network-wired-symbolic'),
            'wifi': (_('Wi-Fi'), 'network-wireless-symbolic'),
            'virtual-networks': (_('Virtual networks'), 'network-workgroup-symbolic'),
            'bluetooth': (_('Bluetooth'), 'bluetooth-symbolic'),
            'vpn': (_('VPN'), 'network-vpn-symbolic'),
            'airplane': (_('Airplane mode'), 'airplane-mode-symbolic'),
            'power-mode': (_('Power mode'), 'power-profile-balanced-symbolic'),
            'microphone': (_('Microphone'), 'audio-input-microphone-symbolic'),
            'notifications': (_('Do not disturb'), 'notifications-disabled-symbolic'),
            'nightlight': (_('Night light'), 'night-light-symbolic'),
            'keyboard': (_('Keyboard backlight'), 'keyboard-brightness-symbolic'),
            'monitors': (_('Monitors'), 'video-display-symbolic'),
        }
        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(8)
        self.set_margin_start(12)
        self.set_margin_end(12)
        self.set_border_width(6)
        help_text = Gtk.Label(label=_('Enable the controls you want in Control Center. This does not turn system devices on or off.'),
                              xalign=0, wrap=True, max_width_chars=60)
        help_text.get_style_context().add_class('dim-label')
        self.pack_start(help_text, False, False, 0)
        self.listbox = Gtk.ListBox(selection_mode=Gtk.SelectionMode.NONE)
        self.listbox.set_sort_func(lambda a, b: self.order.index(a.shortcut_id) - self.order.index(b.shortcut_id))
        self.rows = {}
        self.order = list(self.shortcuts)
        for shortcut_id, (name, icon) in self.shortcuts.items():
            row = Gtk.ListBoxRow(activatable=False, selectable=False, can_focus=False)
            row.shortcut_id = shortcut_id
            content = Gtk.Box(spacing=10, margin_start=4, margin_end=4, margin_top=2, margin_bottom=2)
            row.add(content)
            position = Gtk.Label(width_chars=2, xalign=1)
            position.get_style_context().add_class('dim-label')
            content.pack_start(position, False, False, 0)
            content.pack_start(Gtk.Image.new_from_icon_name(icon, Gtk.IconSize.LARGE_TOOLBAR), False, False, 0)
            content.pack_start(Gtk.Label(label=name, xalign=0), True, True, 0)
            visible = Gtk.Switch(valign=Gtk.Align.CENTER)
            visible.set_tooltip_text(_('Show %s in Control Center') % name)
            visible.get_accessible().set_name(visible.get_tooltip_text())
            visible.connect('notify::active', self.change_visibility, shortcut_id)
            content.pack_start(visible, False, False, 4)
            buttons = []
            for offset, icon_name, tooltip in [(-1, 'go-up-symbolic', _('Move %s up')),
                                               (1, 'go-down-symbolic', _('Move %s down'))]:
                button = Gtk.Button.new_from_icon_name(icon_name, Gtk.IconSize.MENU)
                button.set_relief(Gtk.ReliefStyle.NONE)
                button.set_tooltip_text(tooltip % name)
                button.get_accessible().set_name(button.get_tooltip_text())
                button.connect('clicked', self.move, shortcut_id, offset)
                content.pack_start(button, False, False, 0)
                buttons.append(button)
            self.rows[shortcut_id] = {'row': row, 'position': position, 'visible': visible,
                                      'up': buttons[0], 'down': buttons[1]}
            self.listbox.add(row)
            settings.listen('show-' + shortcut_id, self.refresh)
        self.pack_start(self.listbox, False, False, 0)
        note = Gtk.Label(label=_('Order runs from left to right, then top to bottom. Hidden or unavailable shortcuts keep their position.'),
                         xalign=0, wrap=True, max_width_chars=60)
        note.get_style_context().add_class('dim-label')
        self.pack_start(note, False, False, 0)
        self.reset = Gtk.Button(label=_('Restore default order'), halign=Gtk.Align.END)
        self.reset.connect('clicked', self.restore_default)
        self.pack_start(self.reset, False, False, 0)
        settings.listen('shortcut-order', self.refresh)
        self.refresh()

    def refresh(self, *args):
        value = self.settings.get_value('shortcut-order')
        requested = [row.get('id') for row in value if isinstance(row, dict)] if isinstance(value, list) else []
        defaults = [row['id'] for row in self.settings.get_property('shortcut-order', 'default')]
        self.order = list(dict.fromkeys([key for key in requested + defaults
                                        if isinstance(key, str) and key in self.shortcuts]))
        for index, shortcut_id in enumerate(self.order):
            controls = self.rows[shortcut_id]
            controls['position'].set_text(str(index + 1))
            controls['up'].set_sensitive(index > 0)
            controls['down'].set_sensitive(index < len(self.order) - 1)
            controls['visible'].set_active(self.settings.get_value('show-' + shortcut_id))
        self.listbox.invalidate_sort()
        self.reset.set_sensitive(value != self.settings.get_property('shortcut-order', 'default'))

    def change_visibility(self, switch, _property, shortcut_id):
        self.settings.set_value('show-' + shortcut_id, switch.get_active())

    def move(self, button, shortcut_id, offset):
        order = self.order.copy()
        index = order.index(shortcut_id)
        target = index + offset
        if not 0 <= target < len(order):
            return
        order[index], order[target] = order[target], order[index]
        self.settings.set_value('shortcut-order', [{'id': key} for key in order])
        controls = self.rows[shortcut_id]
        focus = button if button.get_sensitive() else controls['down' if offset < 0 else 'up']
        focus.grab_focus()

    def restore_default(self, *args):
        self.settings.set_value('shortcut-order', self.settings.get_property('shortcut-order', 'default'))
