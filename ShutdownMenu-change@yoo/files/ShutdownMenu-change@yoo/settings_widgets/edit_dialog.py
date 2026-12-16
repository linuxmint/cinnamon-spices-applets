"""自定义项的新增 / 编辑对话框。"""
import os
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

from JsonSettingsWidgets import SettingsWidget

from .ui_helpers import ICON_SEARCH_PATHS, make_gicon


class EditDialog(Gtk.Dialog):
    def __init__(self, parent, name='', icon='', command='', existing_names=None):
        """existing_names: 用于实时查重的名字集合。编辑现有项时调用方应排除当前项自身。"""
        super().__init__(title=_('Edit item'),
                         transient_for=parent, modal=True)
        self.add_buttons(_('Cancel'), Gtk.ResponseType.CANCEL,
                         _('OK'), Gtk.ResponseType.OK)
        self.set_default_size(420, -1)

        self._existing_names = set(existing_names or [])

        box = self.get_content_area()
        box.set_spacing(8)
        box.set_margin_start(12)
        box.set_margin_end(12)
        box.set_margin_top(12)
        box.set_margin_bottom(12)

        grid = Gtk.Grid(column_spacing=8, row_spacing=8)
        box.add(grid)

        grid.attach(Gtk.Label(label=_('Name'), halign=Gtk.Align.START), 0, 0, 1, 1)
        name_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
        self.name_entry = Gtk.Entry(text=name, hexpand=True)
        self.name_entry.connect('changed', self._on_name_changed)
        name_box.pack_start(self.name_entry, True, True, 0)
        self.name_status = Gtk.Image()
        self.name_status.set_size_request(16, 16)
        name_box.pack_start(self.name_status, False, False, 0)
        grid.attach(name_box, 1, 0, 1, 1)

        grid.attach(Gtk.Label(label=_('Icon'), halign=Gtk.Align.START), 0, 1, 1, 1)
        icon_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
        self.icon_entry = Gtk.Entry(text=icon, hexpand=True)
        self.icon_entry.connect('changed', self._on_icon_changed)
        icon_box.pack_start(self.icon_entry, True, True, 0)
        self.icon_preview = Gtk.Image()
        icon_box.pack_start(self.icon_preview, False, False, 0)
        browse_btn = Gtk.Button.new_from_icon_name('document-open-symbolic',
                                                    Gtk.IconSize.BUTTON)
        browse_btn.set_tooltip_text(_('Choose icon file'))
        browse_btn.connect('clicked', self._on_icon_browse)
        icon_box.pack_start(browse_btn, False, False, 0)
        grid.attach(icon_box, 1, 1, 1, 1)

        grid.attach(Gtk.Label(label=_('Command'), halign=Gtk.Align.START), 0, 2, 1, 1)
        self.command_entry = Gtk.Entry(text=command, hexpand=True)
        self.command_entry.connect('activate',
            lambda *a: self.response(Gtk.ResponseType.OK))
        grid.attach(self.command_entry, 1, 2, 1, 1)

        self.show_all()
        self._refresh_preview()
        self._on_name_changed()

    def _on_name_changed(self, *args):
        """名称变化时实时校验：更新状态图标并启用/禁用 OK 按钮。"""
        name = self.name_entry.get_text().strip()
        ok = False

        if not name:
            self.name_status.clear()
            self.name_status.set_tooltip_text('')
        elif name == '-':
            self.name_status.set_from_icon_name('emblem-ok-symbolic',
                                                 Gtk.IconSize.MENU)
            self.name_status.set_tooltip_text('')
            ok = True
        elif name in self._existing_names:
            self.name_status.set_from_icon_name('dialog-error-symbolic',
                                                 Gtk.IconSize.MENU)
            self.name_status.set_tooltip_text(
                _('An item with this name already exists'))
        else:
            self.name_status.set_from_icon_name('emblem-ok-symbolic',
                                                 Gtk.IconSize.MENU)
            self.name_status.set_tooltip_text('')
            ok = True

        ok_btn = self.get_widget_for_response(Gtk.ResponseType.OK)
        if ok_btn:
            ok_btn.set_sensitive(ok)

    def _on_icon_changed(self, *args):
        self._refresh_preview()

    def _on_icon_browse(self, *args):
        dlg = Gtk.FileChooserDialog(
            title=_('Choose icon file'),
            transient_for=self.get_toplevel(),
            action=Gtk.FileChooserAction.OPEN)
        dlg.add_buttons(_('Cancel'), Gtk.ResponseType.CANCEL,
                        _('Open'), Gtk.ResponseType.OK)
        for p in ICON_SEARCH_PATHS:
            if os.path.isdir(p):
                dlg.set_current_folder(p)
                break
        if dlg.run() == Gtk.ResponseType.OK:
            self.icon_entry.set_text(dlg.get_filename())
        dlg.destroy()

    def _refresh_preview(self):
        name = self.icon_entry.get_text().strip()
        gicon = make_gicon(name or 'application-x-executable')
        try:
            self.icon_preview.set_from_gicon(gicon, Gtk.IconSize.LARGE_TOOLBAR)
        except Exception:
            self.icon_preview.clear()

    def get_values(self):
        return {
            'name': self.name_entry.get_text().strip(),
            'icon': self.icon_entry.get_text().strip() or 'application-x-executable',
            'command': self.command_entry.get_text().strip(),
        }

