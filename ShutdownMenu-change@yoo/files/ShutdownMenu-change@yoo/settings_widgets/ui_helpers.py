"""GTK 小部件辅助：图标转换、工具栏按钮、图标搜索路径。"""
import os
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gio, Gtk


def make_gicon(icon_str):
    """把图标字符串转成 GIcon，供 Gtk.TreeView / Gtk.Image 使用。"""
    if not icon_str:
        return Gio.ThemedIcon.new('application-x-executable')
    if icon_str.startswith('/') and os.path.isfile(icon_str):
        return Gio.FileIcon.new(Gio.File.new_for_path(icon_str))
    return Gio.ThemedIcon.new(icon_str)


def add_tool_button(toolbar, icon_name, tooltip, callback):
    """向工具栏添加一个图标按钮。"""
    btn = Gtk.Button.new_from_icon_name(icon_name, Gtk.IconSize.BUTTON)
    btn.set_tooltip_text(tooltip)
    btn.connect('clicked', callback)
    toolbar.pack_start(btn, False, False, 0)
    return btn


# 图标文件选择器的默认搜索路径
ICON_SEARCH_PATHS = [
    '/usr/share/icons',
    '/usr/share/pixmaps',
    os.path.expanduser('~/.local/share/icons'),
    os.path.expanduser('~/.icons'),
]

