#!/usr/bin/python3
"""设置界面入口垫片（settings-schema.json 的 custom 部件由此加载）。

实现在 settings_widgets 包内，这里只做 gettext 初始化与重导出。
"""
import os
import sys
import gettext

from gi.repository import GLib

UUID = 'ShutdownMenu-change@yoo'
gettext.install(UUID, GLib.get_user_data_dir() + '/locale')

# loader 用 spec_from_file_location 加载本文件，不会自动加 applet 目录到
# sys.path，包导入需要手动加入
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from settings_widgets.custom_app_list import CustomAppList
from settings_widgets.scene_manager import SceneManager
from settings_widgets.icon_picker import IconPickerRow
from settings_widgets.edit_dialog import EditDialog
from settings_widgets.readme_button import ReadmeButton
