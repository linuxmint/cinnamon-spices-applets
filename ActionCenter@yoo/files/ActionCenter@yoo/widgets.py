#!/usr/bin/python3
"""兼容 shim：只做转发，不含实现。

背景：用户配置 json（~/.config/cinnamon/spices/<uuid>/<uuid>.json）里内嵌的
layout 是首次安装时从 schema 拷贝的快照，schema 改了它不会自动刷新。老用户
的 layout 里仍写着 "file": "widgets.py"，xlet-settings 按它加载——本文件
删掉的话，设置窗口会直接打不开。

实现已拆到同目录：section_manager.py / topbar_manager.py /
custom_command_dialog.py（共享常量在 widgets_common.py）。
settings-schema.json 已指向新文件；本文件只为存量配置兜底，
等存量用户规模可忽略（或发版说明里引导重置面板配置）后可删除。
"""
import os
import sys

_applet_dir = os.path.dirname(os.path.abspath(__file__))
if _applet_dir not in sys.path:
    sys.path.insert(0, _applet_dir)

from section_manager import SectionManager  # noqa: F401
from topbar_manager import TopbarManager  # noqa: F401
from custom_command_dialog import CustomCommandDialog  # noqa: F401
