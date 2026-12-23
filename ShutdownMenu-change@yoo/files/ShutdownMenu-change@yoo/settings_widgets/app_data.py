"""共享常量：场景文件路径与默认快照（SceneManager 使用）。"""
import os
import gi

from gi.repository import GLib


SCENES_DIR = os.path.join(GLib.get_user_data_dir(), 'ShutdownMenu-change@yoo')
SCENES_FILE = os.path.join(SCENES_DIR, 'scenes.json')


# 首次运行时注入的默认自定义项（与 applet.js 的 DEFAULT_CUSTOM_ITEM 保持一致）
DEFAULT_CUSTOM_ITEM = {
    'name': 'Neofetch',
    'icon': 'linuxmint-logo-badge-symbolic',
    'command': "x-terminal-emulator -e bash -c 'neofetch; exec bash'",
    'type': 'command',
    'pinned': True,
}

# 虚拟"Default"场景使用的默认快照（与 settings-schema.json 中的 default 值保持一致）
# icon_size 为 0：表示跟随 Cinnamon 面板的符号图标大小
# scroll_switch / middle_click_action 是全局设置，不进场景
DEFAULT_SNAPSHOT = {
    'panel_icon': 'system-shutdown-symbolic',
    'icon_size': 0,
    'quit': True,
    'quit_icon': 'system-shutdown',
    'quit_cmd': 'cinnamon-session-quit --power-off',
    'show_separator': True,
    'log_out': True,
    'log_out_icon': 'system-log-out',
    'log_out_cmd': 'cinnamon-session-quit --logout',
    'screen_lock': True,
    'screen_lock_icon': 'system-lock-screen',
    'screen_lock_cmd': 'cinnamon-screensaver-command --lock',
    'custom_items': [dict(DEFAULT_CUSTOM_ITEM)],
    'custom_position': 0,
    'show_custom_separator': True,
    'menu_text_size': 0,
    'menu_icon_size': 24,
    'menu_label_max_chars': 16,
    'grid_label_max_chars': 12,
    'custom_grid_mode': False,
    'custom_grid_hide_builtin': False,
    'custom_grid_columns': 3,
    'custom_grid_cell_width': 0,
    'custom_grid_cell_height': 0,
    'custom_grid_show_label': False,
    'custom_grid_icon_size': 40,
    'custom_grid_label_spacing': 6,
}

