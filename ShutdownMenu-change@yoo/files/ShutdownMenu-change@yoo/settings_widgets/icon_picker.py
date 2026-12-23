"""带预览的图标选择行（内置项图标设置用）。"""
import os
import sys
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gio, GLib, Gtk

from JsonSettingsWidgets import SettingsWidget

from .ui_helpers import ICON_SEARCH_PATHS, make_gicon


class IconPickerRow(SettingsWidget):
    _KEY_MAP = {
        'quit_icon_widget':        'quit_icon',
        'log_out_icon_widget':     'log_out_icon',
        'screen_lock_icon_widget': 'screen_lock_icon',
    }

    def __init__(self, info, key, settings):
        super().__init__()
        self.widget_key = key
        self.settings = settings
        self.info = info
        self.data_key = self._KEY_MAP.get(key, key)
        # 防止"读设置 → 改 entry → 写设置"的回环
        self._updating = False

        self.set_orientation(Gtk.Orientation.HORIZONTAL)
        self.set_spacing(6)

        # 左侧标签
        label_text = ''
        if info and info.get('description'):
            label_text = info.get('description', '')
        self.label = Gtk.Label(label=label_text)
        self.label.set_halign(Gtk.Align.START)
        self.label.set_valign(Gtk.Align.CENTER)
        self.label.set_xalign(0.0)
        self.label.set_width_chars(min(len(label_text) + 1, 28))
        self.pack_start(self.label, False, False, 0)

        self.entry = Gtk.Entry()
        self.entry.set_hexpand(True)
        self.entry.connect('changed', self._on_entry_changed)
        self.pack_start(self.entry, True, True, 0)

        # 预览图
        self.preview = Gtk.Image()
        self.preview.set_size_request(24, 24)
        self.pack_start(self.preview, False, False, 0)

        self.button = Gtk.Button()
        self.button.set_tooltip_text(_('Choose icon file'))
        img = Gtk.Image.new_from_icon_name('document-open-symbolic',
                                           Gtk.IconSize.BUTTON)
        self.button.set_image(img)
        self.button.connect('clicked', self._on_button_clicked)
        self.pack_start(self.button, False, False, 0)

        try:
            self.settings.listen(self.data_key, self._on_setting_changed)
        except Exception:
            pass

        self.show_all()
        GLib.idle_add(self._init_from_settings)

    def _init_from_settings(self):
        if not self.entry.get_text().strip():
            try:
                v = self.settings.get_value(self.data_key) or ''
            except Exception:
                v = ''
            if not v and self.info:
                v = self.info.get('default', '')
            if v:
                self._updating = True
                try:
                    self.entry.set_text(v)
                finally:
                    self._updating = False
        self._refresh_preview()
        return GLib.SOURCE_REMOVE

    def set_value(self, value):
        if value:
            try:
                self.entry.set_text(value)
            except Exception:
                pass

    def _on_setting_changed(self, key, value):
        if self._updating:
            return
        try:
            current = self.entry.get_text().strip()
            new_val = value or ''
            if current != new_val:
                self._updating = True
                self.entry.set_text(new_val)
        except Exception:
            pass
        finally:
            self._updating = False
        self._refresh_preview()

    def _on_entry_changed(self, *args):
        if self._updating:
            return
        try:
            self.settings.set_value(self.data_key,
                                    self.entry.get_text().strip())
        except Exception:
            pass
        self._refresh_preview()

    def _on_button_clicked(self, *args):
        current = self.entry.get_text().strip()
        chosen = self._choose_file(current)
        if chosen and chosen != current:
            self.entry.set_text(chosen)

    def _refresh_preview(self):
        """根据当前输入值刷新预览图；无效或为空时清空。"""
        name = self.entry.get_text().strip()
        if not name:
            self.preview.clear()
            return
        if name.startswith('/'):
            if not os.path.isfile(name):
                self.preview.clear()
                return
            gicon = Gio.FileIcon.new(Gio.File.new_for_path(name))
        else:
            theme = Gtk.IconTheme.get_default()
            info = theme.lookup_icon(name, 24, Gtk.IconLookupFlags.FORCE_SIZE)
            if info is None:
                self.preview.clear()
                return
            gicon = Gio.ThemedIcon.new(name)
        try:
            self.preview.set_from_gicon(gicon, Gtk.IconSize.BUTTON)
        except Exception:
            self.preview.clear()

    def _choose_file(self, current):
        try:
            parent = self.get_toplevel()
            if not isinstance(parent, Gtk.Window):
                parent = None
            dlg = Gtk.FileChooserDialog(
                title=_('Choose icon file'),
                transient_for=parent,
                action=Gtk.FileChooserAction.OPEN)
            dlg.add_buttons(_('Cancel'), Gtk.ResponseType.CANCEL,
                            _('Open'), Gtk.ResponseType.OK)
            dlg.set_default_size(720, 520)

            f_img = Gtk.FileFilter()
            f_img.set_name(_('Image files'))
            for mime in ('image/png', 'image/svg+xml', 'image/x-icon',
                         'image/x-xpixmap', 'image/jpeg', 'image/gif',
                         'image/webp'):
                f_img.add_mime_type(mime)
            for pat in ('*.png', '*.svg', '*.xpm', '*.ico',
                        '*.jpg', '*.jpeg', '*.gif', '*.webp'):
                f_img.add_pattern(pat)
            dlg.add_filter(f_img)

            f_all = Gtk.FileFilter()
            f_all.set_name(_('All files'))
            f_all.add_pattern('*')
            dlg.add_filter(f_all)

            if current and current.startswith('/'):
                d = os.path.dirname(current)
                if os.path.isdir(d):
                    dlg.set_current_folder(d)
            else:
                for p in ICON_SEARCH_PATHS:
                    if os.path.isdir(p):
                        dlg.set_current_folder(p)
                        break

            path = None
            if dlg.run() == Gtk.ResponseType.OK:
                path = dlg.get_filename()
            dlg.destroy()
            return path or current
        except Exception as e:
            print('IconPickerRow file chooser error:', e, file=sys.stderr)
            return current

