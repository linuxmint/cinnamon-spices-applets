#!/usr/bin/python3
"""ActionCenter 设置控件的共享部分：gettext 绑定、列表框样式、常量表。

被 section_manager.py / custom_command_dialog.py / topbar_manager.py 共同引用。
这几个文件由 cinnamon-settings 的 xlet-settings.py 用
spec_from_file_location 按 applet 目录加载，**不会**把 applet 目录加进
sys.path，所以引用方需要自己 ensure_applet_dir_on_path()。
"""
import os
import sys

import gettext

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib, Gtk

UUID = 'ActionCenter@yoo'


def ensure_applet_dir_on_path():
    """把本文件所在目录加进 sys.path（xlet-settings 按文件路径加载，不改 path）"""
    try:
        here = os.path.dirname(os.path.abspath(__file__))
        if here not in sys.path:
            sys.path.insert(0, here)
    except Exception:
        pass
    return __file__


ensure_applet_dir_on_path()
gettext.install(UUID, GLib.get_user_data_dir() + '/locale')

# 列表框样式：固定高度由 ScrolledWindow 保底，边框/底色跟主题走
# （alpha(currentColor) 深浅主题自适应）。加 _qs_css_done 守卫：
# 三个控件文件都会 import 本模块，别把同一个 provider 反复注册。
if not globals().get('_qs_css_done'):
    try:
        _CSS = Gtk.CssProvider()
        _CSS.load_from_data(b"""
.section-list-box { border: 1px solid alpha(currentColor, 0.3);
    border-radius: 8px; background-color: alpha(currentColor, 0.09);
    padding: 6px; }
.section-arrow-btn { border-radius: 6px; }
.section-arrow-btn:hover { background-color: alpha(currentColor, 0.18); }
""")
        Gtk.StyleContext.add_provider_for_screen(
            Gdk.Screen.get_default(), _CSS,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        _qs_css_done = True
    except Exception:
        pass

# ---------- 菜单版块（SectionManager 用） ----------
# 版块 id / 显示开关 / 排序键 / 默认序号（排序值相同时稳定用）
GROUPS = [
    ('topbar', 'show-section-topbar', 'order-topbar', 0),
    ('player', 'show-player', 'order-player', 1),
    ('sliders', 'show-section-sliders', 'order-sliders', 2),
    ('resource', 'show-section-resource', 'order-resource', 3),
    ('toggles', 'show-section-toggles', 'order-toggles', 4),
    ('notif', 'show-notif-section', 'order-notif', 5),
]

# ---------- 顶栏按钮（TopbarManager 用） ----------
# 固定按钮：id / 显示开关 / 显示名
FIXED_BUTTONS = [
    ('battery', 'show-topbtn-battery', _('Battery')),
    ('spacer', 'show-topbtn-spacer', _('Flexible Space')),
    ('removable', 'show-topbtn-removable', _('Removable Drives')),
    ('favorites', 'show-topbtn-favorites', _('Favorites')),
    ('screenshot', 'show-topbtn-screenshot', _('Screenshot')),
    ('lock', 'show-topbtn-lock', _('Lock Screen')),
    ('power', 'show-topbtn-power', _('Power')),
    ('notifications', 'show-topbtn-notifications', _('Notifications')),
    ('updates', 'show-topbtn-updates', _('Update Manager')),
    ('settings', 'show-topbtn-settings', _('Settings')),
    ('colorpicker', 'show-topbtn-colorpicker', _('Color Picker (X11)')),
    ('neofetch', 'show-topbtn-neofetch', _('Neofetch')),
    ('recent', 'show-topbtn-recent', _('Recent Files')),
]

# 槽位：电池 2 格，空白 0 格，其余 1 格，上限 8 格（与 applet 一致）
MAX_TOPBAR_SLOTS = 8


def _slot_cost(tok):
    if tok == 'battery':
        return 2
    if tok == 'spacer':
        return 0
    return 1


# 自定义按钮图标栏留空时用的默认图标（存回配置也用这个，跟面板渲染一致）
DEFAULT_CUSTOM_ICON = 'application-x-executable'
