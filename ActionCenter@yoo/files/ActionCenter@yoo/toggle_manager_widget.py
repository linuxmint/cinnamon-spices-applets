#!/usr/bin/python3
"""快捷开关管理器（settings-schema.json 的 toggle-manager 部件）。

左列：菜单中显示的开关（按顺序）；右列：隐藏的开关。
← 添加 → 移除 ↑↓ 排序。
固定开关读写 show-toggle-*；顺序存 toggle-order（token 数组）。
（简化自 topbar_manager.py，无自定义命令、无槽位、无电池/通知特殊处理）
"""
import gettext
import os
import sys

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk

_applet_dir = os.path.dirname(os.path.abspath(__file__))
if _applet_dir not in sys.path:
    sys.path.insert(0, _applet_dir)

from widgets_common import UUID, ensure_applet_dir_on_path
ensure_applet_dir_on_path()

from JsonSettingsWidgets import SettingsWidget

_ = gettext.translation(UUID, GLib.get_user_data_dir() + '/locale',
                        fallback=True).gettext

# 固定开关：id / show 设置键 / 显示名
FIXED_TOGGLES = [
    ('performance', 'show-toggle-performance', _('Power Mode')),
    ('nightlight',  'show-toggle-nightlight',  _('Night Light')),
    ('darkmode',    'show-toggle-darkmode',    _('Dark Mode')),
    ('airplane',    'show-toggle-airplane',    _('Airplane Mode')),
    ('focus',       'show-toggle-focus',       _('Do Not Disturb')),
    ('refresh',     'show-toggle-refresh',     _('High Refresh Mode')),
]


class ToggleManager(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.key = key
        self.settings = settings
        self._refreshing = False

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(6)

        cols = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        self.pack_start(cols, True, True, 0)

        # 左：显示中
        left = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(left, True, True, 0)
        left_title = Gtk.Label(label=_('Enabled (in order)'), xalign=0)
        try:
            left_title.set_margin_bottom(2)
        except Exception:
            pass
        left.pack_start(left_title, False, False, 0)
        self.left_store = Gtk.ListStore(str, str, bool)
        left_scroll, self.left_view = self._make_list(self.left_store)
        left.pack_start(left_scroll, True, True, 0)

        # 中：按钮
        mid = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(mid, False, False, 0)
        mid.pack_start(Gtk.Box(), True, True, 0)
        self.btn_add = self._arrow(mid, 'go-previous-symbolic', self.on_add,
                                   _('Show toggle'))
        self.btn_remove = self._arrow(mid, 'go-next-symbolic',
                                      self.on_remove, _('Hide toggle'))
        self.btn_up = self._arrow(mid, 'go-up-symbolic', self.on_up,
                                  _('Move up'))
        self.btn_down = self._arrow(mid, 'go-down-symbolic', self.on_down,
                                    _('Move down'))
        mid.pack_start(Gtk.Box(), True, True, 0)

        # 右：隐藏中
        right = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(right, True, True, 0)
        right_title = Gtk.Label(label=_('Disabled'), xalign=0)
        try:
            right_title.set_margin_bottom(2)
        except Exception:
            pass
        right.pack_start(right_title, False, False, 0)
        self.right_store = Gtk.ListStore(str, str, bool)
        right_scroll, self.right_view = self._make_list(self.right_store)
        right.pack_start(right_scroll, True, True, 0)

        # 监听所有开关变化
        for _tid, show_key, _n in FIXED_TOGGLES:
            try:
                self.settings.listen(show_key, self._on_external)
            except Exception:
                pass
        try:
            self.settings.listen('toggle-order', self._on_external)
        except Exception:
            pass

        for view in (self.left_view, self.right_view):
            try:
                view.get_selection().connect('changed', self._update_buttons)
            except Exception:
                pass

        self.refresh()
        self.show_all()

    # --- 控件辅助 ---
    def _make_list(self, store):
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
            scroll.set_min_content_height(180)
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

    def _arrow(self, box, icon, cb, tip):
        btn = Gtk.Button()
        try:
            btn.get_style_context().add_class('section-arrow-btn')
        except Exception:
            pass
        try:
            btn.add(Gtk.Image.new_from_icon_name(icon, Gtk.IconSize.BUTTON))
        except Exception:
            btn.set_label('>')
        try:
            btn.set_tooltip_text(tip)
        except Exception:
            pass
        try:
            btn.connect('clicked', cb)
        except Exception:
            pass
        box.pack_start(btn, False, False, 0)
        return btn

    # --- 数据层 ---
    def _fixed_show(self, tid):
        for t, show_key, _n in FIXED_TOGGLES:
            if t == tid:
                try:
                    return bool(self.settings.get_value(show_key))
                except Exception:
                    return True
        return True

    def _set_fixed_show(self, tid, val):
        for t, show_key, _n in FIXED_TOGGLES:
            if t == tid:
                try:
                    self.settings.set_value(show_key, bool(val))
                except Exception:
                    pass
                return

    def _display_name(self, tid):
        for t, _s, n in FIXED_TOGGLES:
            if t == tid:
                return n
        return tid

    def _order(self):
        try:
            rows = self.settings.get_value('toggle-order') or []
        except Exception:
            rows = []
        toks = []
        for r in rows:
            try:
                if isinstance(r, (list, tuple)):
                    toks.append(str(r[0]))
                else:
                    toks.append(str(r))
            except Exception:
                pass
        return toks

    def _save_order(self, toks):
        try:
            self.settings.set_value('toggle-order', [[t] for t in toks])
        except Exception:
            pass

    def _full_order(self):
        known = [t[0] for t in FIXED_TOGGLES]
        stored = self._order()
        out = [t for t in stored if t in known]
        for t in known:
            if t not in out:
                out.append(t)
        return out

    # --- 刷新 ---
    def refresh(self):
        if self._refreshing:
            return
        self._refreshing = True
        try:
            order = self._full_order()
            left, right = [], []
            for tid in order:
                (left if self._fixed_show(tid) else right).append(tid)
            self.left_store.clear()
            for tid in left:
                self.left_store.append([tid, self._display_name(tid), True])
            self.right_store.clear()
            for tid in right:
                self.right_store.append([tid, self._display_name(tid), True])
        finally:
            self._refreshing = False
        self._update_buttons()

    # --- 选中/操作 ---
    def _selected(self, view, store):
        try:
            _model, it = view.get_selection().get_selected()
            if it:
                return store.get_value(it, 0)
        except Exception:
            pass
        return None

    def _select(self, view, store, tid):
        try:
            for row in store:
                if row[0] == tid:
                    view.get_selection().select_iter(row.iter)
                    return
        except Exception:
            pass

    def _update_buttons(self, *args):
        try:
            left_tok = self._selected(self.left_view, self.left_store)
            right_tok = self._selected(self.right_view, self.right_store)
            n_left = len(self.left_store)
            pos = -1
            if left_tok:
                for i, row in enumerate(self.left_store):
                    if row[0] == left_tok:
                        pos = i
                        break
            self.btn_add.set_sensitive(bool(right_tok))
            self.btn_remove.set_sensitive(bool(left_tok))
            self.btn_up.set_sensitive(bool(left_tok) and pos > 0)
            self.btn_down.set_sensitive(
                bool(left_tok) and 0 <= pos < n_left - 1)
        except Exception:
            pass

    def on_add(self, btn):
        tok = self._selected(self.right_view, self.right_store)
        if not tok:
            return
        self._set_fixed_show(tok, True)
        self.refresh()
        self._select(self.left_view, self.left_store, tok)

    def on_remove(self, btn):
        tok = self._selected(self.left_view, self.left_store)
        if not tok:
            return
        self._set_fixed_show(tok, False)
        self.refresh()
        self._select(self.right_view, self.right_store, tok)

    def on_up(self, btn):
        self._move(-1)

    def on_down(self, btn):
        self._move(1)

    def _move(self, delta):
        tok = self._selected(self.left_view, self.left_store)
        if not tok:
            return
        order = self._full_order()
        vis = [t for t in order if self._fixed_show(t)]
        try:
            pos = vis.index(tok)
        except ValueError:
            return
        other = pos + delta
        if other < 0 or other >= len(vis):
            return
        a, b = vis[pos], vis[other]
        ia, ib = order.index(a), order.index(b)
        order[ia], order[ib] = order[ib], order[ia]
        self._save_order(order)
        self.refresh()
        self._select(self.left_view, self.left_store, tok)

    def _on_external(self, *args):
        self.refresh()
