#!/usr/bin/python3
"""自定义命令弹窗：名称 / 图标（主题名或路径）/ 命令。
TopbarManager 的新增与编辑都用它（从原 widgets.py 拆出，只搬位置不改逻辑）。
"""
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gio, GLib, Gtk

import os
import sys

# xlet-settings 用 spec_from_file_location 按路径加载本文件，不会把本目录加进
# sys.path；widgets_common 必须先于下方 ensure 被找到，只能先内联插路径。
_applet_dir = os.path.dirname(os.path.abspath(__file__))
if _applet_dir not in sys.path:
    sys.path.insert(0, _applet_dir)

from widgets_common import DEFAULT_CUSTOM_ICON, UUID, ensure_applet_dir_on_path

ensure_applet_dir_on_path()

# 显式绑定 applet 翻译（对导入顺序免疫）：Cinnamon 的 KeybindingWidgets /
# ChooserButtonWidgets 在被导入时会 gettext.install("cinnamon") 覆盖 builtins._，
# 依赖 widgets_common 的 install 隐式绑定会让对话框文案退回英文
import gettext
_ = gettext.translation(UUID, GLib.get_user_data_dir() + '/locale',
                        fallback=True).gettext


class CustomCommandDialog(Gtk.Dialog):
    """自定义命令：名称 / 图标（名或路径）/ 命令。仿 ShutdownMenu 的 EditDialog。
    values 非空即编辑模式（预填 + 改标题）。"""

    def __init__(self, parent, values=None):
        editing = bool(values)
        super().__init__(title=(_('Edit Custom Command') if editing
                               else _('Add Custom Command')),
                         transient_for=parent, modal=True)
        self.add_buttons(_('Cancel'), Gtk.ResponseType.CANCEL,
                         _('OK'), Gtk.ResponseType.OK)
        self.set_default_size(420, -1)

        box = self.get_content_area()
        box.set_spacing(8)
        for m in ('margin_start', 'margin_end', 'margin_top', 'margin_bottom'):
            try:
                getattr(box, 'set_' + m)(12)
            except Exception:
                pass

        grid = Gtk.Grid(column_spacing=8, row_spacing=8)
        box.add(grid)

        grid.attach(Gtk.Label(label=_('Name'), halign=Gtk.Align.START),
                    0, 0, 1, 1)
        self.name_entry = Gtk.Entry(hexpand=True)
        grid.attach(self.name_entry, 1, 0, 1, 1)

        grid.attach(Gtk.Label(label=_('Icon'), halign=Gtk.Align.START),
                    0, 1, 1, 1)
        icon_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
        self.icon_entry = Gtk.Entry(hexpand=True)
        try:
            self.icon_entry.set_tooltip_text(
                _('Icon name or full path'))
        except Exception:
            pass
        icon_box.pack_start(self.icon_entry, True, True, 0)
        # 预览图（名或路径，仿 ShutdownMenu 的 IconPickerRow）
        # 24×24 定死 + IconSize.BUTTON(24) 渲染：原来用 DIALOG(48) 会把整行撑高
        self.icon_preview = Gtk.Image()
        try:
            self.icon_preview.set_size_request(24, 24)
            try:
                # 24×24 区域垂直居中，避免图片顶到行边
                self.icon_preview.set_valign(Gtk.Align.CENTER)
            except Exception:
                pass
        except Exception:
            pass
        icon_box.pack_start(self.icon_preview, False, False, 0)
        browse_btn = Gtk.Button()
        try:
            # 去浮雕+定宽，和输入框同高，不撑大行高
            browse_btn.set_relief(Gtk.ReliefStyle.NONE)
            browse_btn.set_size_request(34, -1)
            browse_btn.add(Gtk.Image.new_from_icon_name(
                'folder-open-symbolic', Gtk.IconSize.MENU))
            browse_btn.set_tooltip_text(_('Choose icon file'))
            browse_btn.connect('clicked', self._choose_icon_file)
        except Exception:
            browse_btn.set_label('...')
        icon_box.pack_start(browse_btn, False, False, 0)
        grid.attach(icon_box, 1, 1, 1, 1)

        grid.attach(Gtk.Label(label=_('Command'), halign=Gtk.Align.START),
                    0, 2, 1, 1)
        self.cmd_entry = Gtk.Entry(hexpand=True)
        grid.attach(self.cmd_entry, 1, 2, 1, 1)

        self.ok_btn = None
        try:
            self.ok_btn = self.get_widget_for_response(Gtk.ResponseType.OK)
        except Exception:
            pass
        for entry in (self.name_entry, self.icon_entry, self.cmd_entry):
            try:
                entry.connect('changed', self._validate)
            except Exception:
                pass
        if values:
            try:
                self.name_entry.set_text(values.get('name', ''))
                self.icon_entry.set_text(values.get('icon', ''))
                self.cmd_entry.set_text(values.get('command', ''))
            except Exception:
                pass
        self._validate()
        self._refresh_preview()
        self.show_all()

    def _validate(self, *args):
        ok = bool(self.name_entry.get_text().strip()
                  and self.cmd_entry.get_text().strip())
        if self.ok_btn:
            try:
                self.ok_btn.set_sensitive(ok)
            except Exception:
                pass
        try:
            self._refresh_preview()
        except Exception:
            pass

    def _refresh_preview(self):
        """根据图标输入刷新预览；名查主题，路径读文件，无效清空。
        留空显示默认图标（存回去也用默认，行为一致）。"""
        try:
            name = self.icon_entry.get_text().strip()
            if not name:
                # 空输入：显示默认图标，不留白
                self._set_preview_gicon(
                    Gio.ThemedIcon.new(DEFAULT_CUSTOM_ICON), None)
                return
            if name.startswith('/'):
                import os
                if not os.path.isfile(name):
                    self.icon_preview.clear()
                    return
                gicon = Gio.FileIcon.new(Gio.File.new_for_path(name))
            else:
                theme = Gtk.IconTheme.get_default()
                if theme.lookup_icon(name, 24,
                                     Gtk.IconLookupFlags.FORCE_SIZE) is None:
                    self.icon_preview.clear()
                    return
                gicon = Gio.ThemedIcon.new(name)
            self._set_preview_gicon(gicon, name)
        except Exception:
            try:
                self.icon_preview.clear()
            except Exception:
                pass

    def _set_preview_gicon(self, gicon, name):
        """按 24px 渲染预览：IconSize.BUTTON 才是 24，DIALOG 是 48 会撑行高。
        主题名和路径图都先取 24px 的 pixbuf 再 set，任何一种都不超 24×24。"""
        try:
            if name and name.startswith('/'):
                from gi.repository import GdkPixbuf
                pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(name, 24, 24,
                                                             True)
                self.icon_preview.set_from_pixbuf(pb)
                return
            theme = Gtk.IconTheme.get_default()
            # lookup_icon 返回 IconInfo（不是 pixbuf），要 load_icon() 才拿到位图
            info = theme.lookup_icon(name or DEFAULT_CUSTOM_ICON, 24,
                                     Gtk.IconLookupFlags.FORCE_SIZE)
            if info is None:
                self.icon_preview.clear()
                return
            pb = info.load_icon()
            if pb is None:
                self.icon_preview.clear()
                return
            self.icon_preview.set_from_pixbuf(pb)
        except Exception:
            try:
                self.icon_preview.set_from_gicon(gicon, Gtk.IconSize.BUTTON)
            except Exception:
                pass

    def _choose_icon_file(self, btn):
        """路径选择（图片过滤），选中回填图标栏"""
        try:
            parent = self.get_toplevel()
            if not isinstance(parent, Gtk.Window):
                parent = None
            dlg = Gtk.FileChooserDialog(
                title=_('Choose icon file'), transient_for=parent,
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
            current = self.icon_entry.get_text().strip()
            if current.startswith('/'):
                import os
                d = os.path.dirname(current)
                if os.path.isdir(d):
                    dlg.set_current_folder(d)
            else:
                for p in ('/usr/share/icons', '/usr/share/pixmaps'):
                    import os
                    if os.path.isdir(p):
                        dlg.set_current_folder(p)
                        break
            if dlg.run() == Gtk.ResponseType.OK:
                path = dlg.get_filename()
                if path:
                    self.icon_entry.set_text(path)
            dlg.destroy()
        except Exception:
            pass

    def get_values(self):
        return {
            'name': self.name_entry.get_text().strip(),
            'icon': self.icon_entry.get_text().strip() or DEFAULT_CUSTOM_ICON,
            'command': self.cmd_entry.get_text().strip(),
        }

