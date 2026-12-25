#!/usr/bin/python3
"""菜单版块排序器（settings-schema.json 的 section-manager 部件）。

左列：在菜单显示的版块（按上下顺序即菜单从上到下）；
右列：隐藏的版块。中间四箭头：← 添加（右→左）、→ 移除（左→右）、
↑↓ 调整左列顺序。读写直接走现有的 show-*/order-* 设置键，
applet 侧已有 changed 监听，无需改 applet 代码。

（从原 widgets.py 拆出，只搬位置不改逻辑）
"""
import gettext
import os
import sys

# Gtk/GLib 必须自己导入：widgets_common 里的 import 不会进入本文件命名空间
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk

# xlet-settings 用 spec_from_file_location 按路径加载本文件，不会把本目录加进
# sys.path；widgets_common 必须先于下方 ensure 被找到，只能先内联插路径。
_applet_dir = os.path.dirname(os.path.abspath(__file__))
if _applet_dir not in sys.path:
    sys.path.insert(0, _applet_dir)

from widgets_common import GROUPS, UUID, ensure_applet_dir_on_path

ensure_applet_dir_on_path()

from JsonSettingsWidgets import SettingsWidget

# 显式绑定 applet 翻译（对导入顺序免疫）：Cinnamon 的 KeybindingWidgets /
# ChooserButtonWidgets 在被导入时会 gettext.install("cinnamon") 覆盖 builtins._，
# 依赖 widgets_common 的 install 隐式绑定会让整页文案退回英文
_ = gettext.translation(UUID, GLib.get_user_data_dir() + '/locale',
                        fallback=True).gettext

GROUP_NAMES = {
    'topbar': _('Top Bar'),
    'player': _('Player'),
    'sliders': _('Sliders'),
    'resource': _('Resource Overview'),
    'toggles': _('Quick Toggles'),
    'notif': _('Notification Center'),
}


class SectionManager(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.key = key
        self.settings = settings
        self._refreshing = False

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(6)

        cols = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        self.pack_start(cols, True, True, 0)

        # 左：已启用
        left = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(left, True, True, 0)
        left_title = Gtk.Label(label=_('Enabled (in order)'), xalign=0)
        try:
            left_title.set_margin_bottom(2)
        except Exception:
            pass
        left.pack_start(left_title, False, False, 0)
        # id / 显示名 / 是否可操作（铃铛开时通知行置灰锁定）
        self.left_store = Gtk.ListStore(str, str, bool)
        self.left_scroll, self.left_view = self._make_list(self.left_store)
        left.pack_start(self.left_scroll, True, True, 0)

        # 中：四箭头
        mid = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(mid, False, False, 0)
        # 上下占位让箭头垂直居中
        top_pad = Gtk.Box()
        mid.pack_start(top_pad, True, True, 0)
        self.btn_add = self._arrow(mid, 'go-previous-symbolic', self.on_add)
        self.btn_remove = self._arrow(mid, 'go-next-symbolic', self.on_remove)
        self.btn_up = self._arrow(mid, 'go-up-symbolic', self.on_up)
        self.btn_down = self._arrow(mid, 'go-down-symbolic', self.on_down)
        bot_pad = Gtk.Box()
        mid.pack_start(bot_pad, True, True, 0)

        # 右：未启用
        right = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(right, True, True, 0)
        right_title = Gtk.Label(label=_('Disabled'), xalign=0)
        try:
            right_title.set_margin_bottom(2)
        except Exception:
            pass
        right.pack_start(right_title, False, False, 0)
        self.right_store = Gtk.ListStore(str, str, bool)
        self.right_scroll, self.right_view = self._make_list(self.right_store)
        right.pack_start(self.right_scroll, True, True, 0)

        for _gid, show_key, order_key, _idx in GROUPS:
            try:
                self.settings.listen(show_key, self._on_external)
                self.settings.listen(order_key, self._on_external)
            except Exception:
                pass
        # 互斥布尔依赖铃铛值，铃铛变了刷新锁定态
        try:
            self.settings.listen('show-topbtn-notifications', self._on_external)
        except Exception:
            pass
        sel = self.left_view.get_selection()
        try:
            sel.connect('changed', self._update_buttons)
        except Exception:
            pass
        sel_r = self.right_view.get_selection()
        try:
            sel_r.connect('changed', self._update_buttons)
        except Exception:
            pass

        self.refresh()
        self.show_all()

    def _make_list(self, store):
        """列表区：固定高度滚动框 + 边框底色（CSS 类），行敏感度走第 3 列"""
        view = Gtk.TreeView(model=store)
        view.set_headers_visible(False)
        view.get_selection().set_mode(Gtk.SelectionMode.SINGLE)
        col = Gtk.TreeViewColumn()
        cell = Gtk.CellRendererText()
        try:
            cell.set_property('xpad', 8)
            cell.set_property('ypad', 4)
        except Exception:
            pass
        col.pack_start(cell, True)
        col.add_attribute(cell, 'text', 1)
        col.add_attribute(cell, 'sensitive', 2)
        view.append_column(col)
        scroll = Gtk.ScrolledWindow()
        try:
            scroll.set_min_content_height(170)
            scroll.set_policy(Gtk.PolicyType.NEVER,
                              Gtk.PolicyType.AUTOMATIC)
            scroll.get_style_context().add_class('section-list-box')
        except Exception:
            pass
        try:
            scroll.add(view)
        except Exception:
            pass
        return scroll, view

    def _arrow(self, box, icon, cb):
        btn = Gtk.Button()
        try:
            btn.get_style_context().add_class('section-arrow-btn')
        except Exception:
            pass
        try:
            # Gtk3 的 Button 是 Bin，用 add() 放图标（set_child 是 Gtk4 的）
            btn.add(Gtk.Image.new_from_icon_name(icon, Gtk.IconSize.BUTTON))
        except Exception:
            btn.set_label('>')
        try:
            btn.connect('clicked', cb)
        except Exception:
            pass
        box.pack_start(btn, False, False, 0)
        return btn

    def _vals(self):
        """读当前设置：{gid: (show, order)}"""
        out = {}
        for gid, show_key, order_key, idx in GROUPS:
            try:
                show = bool(self.settings.get_value(show_key))
            except Exception:
                show = True
            try:
                order = int(self.settings.get_value(order_key))
            except Exception:
                order = idx + 1
            out[gid] = [show, order]
        return out

    def _ordered_ids(self, vals):
        return sorted(vals.keys(),
                      key=lambda g: (vals[g][1],
                                     [x[0] for x in GROUPS].index(g)))

    def _mutex_locked(self, gid):
        """互斥布尔：铃铛/中心恰有一个启用时为 True，此时被禁用的另一个锁定。
        bool = bellOn or centerOn；锁 = bool 且自己没启用。"""
        try:
            bell = bool(self.settings.get_value('show-topbtn-notifications'))
        except Exception:
            bell = False
        try:
            center = bool(self.settings.get_value('show-notif-section'))
        except Exception:
            center = False
        if not (bell or center):
            return False
        if gid == 'notif':
            return bell and not center
        return False

    def refresh(self):
        if self._refreshing:
            return
        self._refreshing = True
        try:
            vals = self._vals()
            left_ids = [g for g in self._ordered_ids(vals) if vals[g][0]]
            right_ids = [g for g, _s, _o, i in
                         sorted(GROUPS, key=lambda x: x[3])
                         if not vals[g][0]]
            self.left_store.clear()
            for gid in left_ids:
                self.left_store.append([gid, GROUP_NAMES.get(gid, gid), True])
            self.right_store.clear()
            for gid in right_ids:
                self.right_store.append(
                    [gid, GROUP_NAMES.get(gid, gid),
                     not self._mutex_locked(gid)])
        finally:
            self._refreshing = False
        self._update_buttons()

    def _selected(self, view, store):
        try:
            model, it = view.get_selection().get_selected()
            if it:
                return store.get_value(it, 0)
        except Exception:
            pass
        return None

    def _select(self, view, store, gid):
        try:
            for row in store:
                if row[0] == gid:
                    view.get_selection().select_iter(row.iter)
                    return
        except Exception:
            pass

    def _update_buttons(self, *args):
        try:
            left_sel = self._selected(self.left_view, self.left_store)
            right_sel = self._selected(self.right_view, self.right_store)
            n = len(self.left_store)
            pos = -1
            if left_sel:
                for i, row in enumerate(self.left_store):
                    if row[0] == left_sel:
                        pos = i
                        break
            self.btn_add.set_sensitive(bool(right_sel)
                                        and not self._mutex_locked(right_sel))
            self.btn_remove.set_sensitive(bool(left_sel))
            self.btn_up.set_sensitive(bool(left_sel) and pos > 0)
            self.btn_down.set_sensitive(bool(left_sel) and 0 <= pos < n - 1)
        except Exception:
            pass

    def on_add(self, btn):
        """←：右列选中进左列（显隐开），序号取左列空位，默认追加末尾。
        互斥锁定时（另一表面板启用）加不进去。"""
        gid = self._selected(self.right_view, self.right_store)
        if not gid:
            return
        if self._mutex_locked(gid):
            return
        vals = self._vals()
        used = set(vals[g][1] for g in vals if vals[g][0])
        order = vals[gid][1]
        if order in used:
            for cand in range(1, 6):
                if cand not in used:
                    order = cand
                    break
            else:
                order = max(used) + 1 if used else 1
        try:
            self.settings.set_value(self._order_key(gid), order)
            self.settings.set_value(self._show_key(gid), True)
        except Exception:
            pass
        self.refresh()
        self._select(self.left_view, self.left_store, gid)

    def on_remove(self, btn):
        """→：左列选中移出（显隐关），序号保留"""
        gid = self._selected(self.left_view, self.left_store)
        if not gid:
            return
        try:
            self.settings.set_value(self._show_key(gid), False)
        except Exception:
            pass
        self.refresh()
        self._select(self.right_view, self.right_store, gid)

    def on_up(self, btn):
        self._move(-1)

    def on_down(self, btn):
        self._move(1)

    def _move(self, delta):
        """↑↓：与左列相邻项交换 order 值（只写两个键）"""
        gid = self._selected(self.left_view, self.left_store)
        if not gid:
            return
        vals = self._vals()
        ids = [g for g in self._ordered_ids(vals) if vals[g][0]]
        try:
            pos = ids.index(gid)
        except ValueError:
            return
        other = pos + delta
        if other < 0 or other >= len(ids):
            return
        other_gid = ids[other]
        try:
            self.settings.set_value(self._order_key(gid), vals[other_gid][1])
            self.settings.set_value(self._order_key(other_gid), vals[gid][1])
        except Exception:
            pass
        self.refresh()
        self._select(self.left_view, self.left_store, gid)

    def _show_key(self, gid):
        for g, s, _o, _i in GROUPS:
            if g == gid:
                return s
        return ''

    def _order_key(self, gid):
        for g, _s, o, _i in GROUPS:
            if g == gid:
                return o
        return ''

    def _on_external(self, *args):
        """外部设置变更（含顶栏页切铃铛、applet 同步互斥）时刷新锁定态。

        曾缺失此方法：listen 注册处包在 try/except 里，AttributeError 被静默
        吞掉，所有外部监听从未生效——锁定状态只在手动操作时刷新。
        """
        self.refresh()

