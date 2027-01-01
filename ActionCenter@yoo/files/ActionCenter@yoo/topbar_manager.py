#!/usr/bin/python3
"""顶栏按钮管理器（settings-schema.json 的 topbar-manager 部件）。

左列：在顶栏显示的按钮（按上下顺序即顶栏从左到右，最多 8 个槽生效）；
右列：隐藏的按钮。← 添加 → 移除 ↑↓ 排序，加号弹窗新增自定义命令，
新增/删除按钮之间还有一个编辑按钮可改已添加的命令。
固定按钮读写 show-topbtn-*；自定义命令存 custom-buttons（uid/name/icon/
command/show）；顺序存 topbar-order（token 数组，固定 id 或 custom:uid）。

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

from widgets_common import (FIXED_BUTTONS, MAX_TOPBAR_SLOTS, UUID,
                            _slot_cost, ensure_applet_dir_on_path)

ensure_applet_dir_on_path()

from JsonSettingsWidgets import SettingsWidget
from custom_command_dialog import CustomCommandDialog

# 显式绑定 applet 翻译（对导入顺序免疫）：Cinnamon 的 KeybindingWidgets /
# ChooserButtonWidgets 在被导入时会 gettext.install("cinnamon") 覆盖 builtins._，
# 依赖 widgets_common 的 install 隐式绑定会让整页文案退回英文
_ = gettext.translation(UUID, GLib.get_user_data_dir() + '/locale',
                        fallback=True).gettext


class TopbarManager(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.key = key
        self.settings = settings
        self._refreshing = False

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(6)

        cols = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        self.pack_start(cols, True, True, 0)

        left = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(left, True, True, 0)
        left_title = Gtk.Label(label=_('Enabled (in order)'), xalign=0)
        try:
            left_title.set_margin_bottom(2)
        except Exception:
            pass
        left.pack_start(left_title, False, False, 0)
        # token / 显示名 / 可操作 / 是否自定义
        self.left_store = Gtk.ListStore(str, str, bool, bool)
        self.left_scroll, self.left_view = self._make_list(self.left_store)
        left.pack_start(self.left_scroll, True, True, 0)

        mid = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(mid, False, False, 0)
        mid.pack_start(Gtk.Box(), True, True, 0)
        self.btn_add = self._arrow(mid, 'go-previous-symbolic', self.on_add,
                                   _('Show button'))
        self.btn_remove = self._arrow(mid, 'go-next-symbolic',
                                      self.on_remove, _('Hide button'))
        self.btn_up = self._arrow(mid, 'go-up-symbolic', self.on_up,
                                  _('Move up'))
        self.btn_down = self._arrow(mid, 'go-down-symbolic', self.on_down,
                                    _('Move down'))
        self.btn_new = self._arrow(mid, 'list-add-symbolic',
                                   self.on_new_command,
                                   _('Add custom command'))
        self.btn_edit = self._arrow(mid, 'document-edit-symbolic',
                                    self.on_edit_command,
                                    _('Edit custom command'))
        self.btn_del = self._arrow(mid, 'list-remove-symbolic',
                                   self.on_del_command,
                                   _('Delete custom command'))
        mid.pack_start(Gtk.Box(), True, True, 0)

        right = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        cols.pack_start(right, True, True, 0)
        right_title = Gtk.Label(label=_('Disabled'), xalign=0)
        try:
            right_title.set_margin_bottom(2)
        except Exception:
            pass
        right.pack_start(right_title, False, False, 0)
        self.right_store = Gtk.ListStore(str, str, bool, bool)
        self.right_scroll, self.right_view = self._make_list(
            self.right_store)
        right.pack_start(self.right_scroll, True, True, 0)

        for _bid, show_key in [(b[0], b[1]) for b in FIXED_BUTTONS]:
            try:
                self.settings.listen(show_key, self._on_external)
            except Exception:
                pass
        for k in ('custom-buttons', 'topbar-order', 'show-notif-section',
                    'has-battery'):
            try:
                self.settings.listen(k, self._on_external)
            except Exception:
                pass

        for view in (self.left_view, self.right_view):
            try:
                view.get_selection().connect('changed', self._update_buttons)
            except Exception:
                pass

        self.refresh()
        self.show_all()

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
            # 行高约 30px：229 = 7.5 行（原 274 为 9 行，按需再缩 1.5 行）
            scroll.set_min_content_height(229)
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

    # ---- 数据层：固定按钮走 show-topbtn-*，自定义走 custom-buttons，
    # ---- 顺序走 topbar-order（token：固定 id 或 custom:uid）
    def _fixed_show(self, bid):
        for b, show_key, _n in FIXED_BUTTONS:
            if b == bid:
                try:
                    return bool(self.settings.get_value(show_key))
                except Exception:
                    return True
        return True

    def _set_fixed_show(self, bid, val):
        for b, show_key, _n in FIXED_BUTTONS:
            if b == bid:
                try:
                    self.settings.set_value(show_key, bool(val))
                except Exception:
                    pass
                return

    def _customs(self):
        try:
            rows = self.settings.get_value('custom-buttons') or []
        except Exception:
            return []
        out = []
        for r in rows:
            try:
                if isinstance(r, dict):
                    out.append({
                        'uid': str(r.get('uid', '')),
                        'name': str(r.get('name', '')),
                        'icon': str(r.get('icon', '')),
                        'command': str(r.get('command', '')),
                        'show': bool(r.get('show', True)),
                    })
                elif isinstance(r, (list, tuple)) and len(r) >= 5:
                    out.append({
                        'uid': str(r[0]), 'name': str(r[1]),
                        'icon': str(r[2]), 'command': str(r[3]),
                        'show': bool(r[4]),
                    })
            except Exception:
                pass
        return [c for c in out if c['uid']]

    def _save_customs(self, customs):
        try:
            self.settings.set_value('custom-buttons', customs)
        except Exception:
            pass

    def _order(self):
        try:
            rows = self.settings.get_value('topbar-order') or []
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
            self.settings.set_value('topbar-order', [[t] for t in toks])
        except Exception:
            pass

    def _known_tokens(self, customs):
        return ([b[0] for b in FIXED_BUTTONS]
                + ['custom:' + c['uid'] for c in customs])

    def _full_order(self):
        """归一化顺序：已知 token 保序，去未知，补缺失（固定按原序，自定义按列表序）"""
        customs = self._customs()
        known = self._known_tokens(customs)
        stored = self._order()
        out = [t for t in stored if t in known]
        for b in [x[0] for x in FIXED_BUTTONS]:
            if b not in out:
                out.append(b)
        for c in customs:
            if 'custom:' + c['uid'] not in out:
                out.append('custom:' + c['uid'])
        return out

    def _bell_on(self):
        try:
            return bool(self.settings.get_value('show-topbtn-notifications'))
        except Exception:
            return False

    def _center_on(self):
        try:
            return bool(self.settings.get_value('show-notif-section'))
        except Exception:
            return False

    def _has_battery(self):
        """是否检测到电池（无电池时电池按钮强制右列置灰锁定）"""
        try:
            return self.settings.get_value('has-battery') is not False
        except Exception:
            return True

    def _left_slots(self):
        """左列已占槽位（电池 2 格，空白 0 格）"""
        try:
            return sum(_slot_cost(r[0]) for r in self.left_store)
        except Exception:
            return 0

    def _is_shown(self, tok, customs):
        if tok == 'notifications':
            # 只看自己开关；与中心双开由 applet 同步关另一边
            try:
                return bool(self.settings.get_value(
                    'show-topbtn-notifications'))
            except Exception:
                return True
        if tok == 'battery' and not self._has_battery():
            return False
        if tok.startswith('custom:'):
            for c in customs:
                if 'custom:' + c['uid'] == tok:
                    return c['show']
            return False
        return self._fixed_show(tok)

    def _display_name(self, tok, customs):
        if tok.startswith('custom:'):
            for c in customs:
                if 'custom:' + c['uid'] == tok:
                    return c['name'] or tok
            return tok
        for b, _s, n in FIXED_BUTTONS:
            if b == tok:
                return n
        return tok

    def _is_custom(self, tok):
        return tok.startswith('custom:')

    def refresh(self):
        if self._refreshing:
            return
        self._refreshing = True
        try:
            customs = self._customs()
            order = self._full_order()
            left, right = [], []
            for tok in order:
                (left if self._is_shown(tok, customs) else right).append(tok)
            self.left_store.clear()
            # 跟 applet 的 visibleButtons() 一样算槽位：超上限的行标灰，
            # 免得「设置里显示已启用、面板菜单里却没有按钮」
            used = 0
            overflow = 0
            for tok in left:
                cost = _slot_cost(tok)
                shown = True
                if tok == 'battery' and not self._has_battery():
                    shown = False
                elif used + cost > MAX_TOPBAR_SLOTS:
                    shown = False
                if shown:
                    used += cost
                else:
                    overflow += 1
                self.left_store.append(
                    [tok, self._display_name(tok, customs), shown,
                     self._is_custom(tok)])
            self.right_store.clear()
            for tok in right:
                # 无电池时电池行置灰锁定；通知中心启用时铃铛行置灰锁定
                # （与 section_manager 锁 notif 对称，不能只靠 applet 事后同步）
                locked = (tok == 'battery' and not self._has_battery()) or \
                    (tok == 'notifications' and self._center_on())
                self.right_store.append(
                    [tok, self._display_name(tok, customs), not locked,
                     self._is_custom(tok)])
        finally:
            self._refreshing = False
        self._update_buttons()

    def _selected(self, view, store):
        try:
            _model, it = view.get_selection().get_selected()
            if it:
                return store.get_value(it, 0)
        except Exception:
            pass
        return None

    def _select(self, view, store, tok):
        try:
            for row in store:
                if row[0] == tok:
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
            locked_right = ((right_tok == 'battery'
                             and not self._has_battery())
                            or (right_tok == 'notifications'
                                and self._center_on()))
            add_cost = _slot_cost(right_tok) if right_tok else 99
            self.btn_add.set_sensitive(
                bool(right_tok) and not locked_right
                and self._left_slots() + add_cost <= MAX_TOPBAR_SLOTS)
            self.btn_remove.set_sensitive(bool(left_tok))
            self.btn_up.set_sensitive(bool(left_tok) and pos > 0)
            self.btn_down.set_sensitive(
                bool(left_tok) and 0 <= pos < n_left - 1)
            self.btn_del.set_sensitive(
                bool(left_tok) and left_tok.startswith('custom:')
                or bool(right_tok) and right_tok.startswith('custom:'))
            # ✎ 只能改自定义项：固定按钮走各自 show-topbtn-* 开关，不能在这里编辑
            self.btn_edit.set_sensitive(
                bool(left_tok) and left_tok.startswith('custom:')
                or bool(right_tok) and right_tok.startswith('custom:'))
        except Exception:
            pass

    def on_add(self, btn):
        """←：右列进左列（槽满不再加；无电池时电池、中心启用时铃铛加不进去）"""
        tok = self._selected(self.right_view, self.right_store)
        if not tok:
            return
        if tok == 'battery' and not self._has_battery():
            return
        if tok == 'notifications' and self._center_on():
            return
        if self._left_slots() + _slot_cost(tok) > MAX_TOPBAR_SLOTS:
            return
        self._set_shown(tok, True)
        self.refresh()
        self._select(self.left_view, self.left_store, tok)

    def on_remove(self, btn):
        """→：左列移出"""
        tok = self._selected(self.left_view, self.left_store)
        if not tok:
            return
        self._set_shown(tok, False)
        self.refresh()
        self._select(self.right_view, self.right_store, tok)

    def _set_shown(self, tok, val):
        if tok.startswith('custom:'):
            customs = self._customs()
            for c in customs:
                if 'custom:' + c['uid'] == tok:
                    c['show'] = bool(val)
            self._save_customs(customs)
        else:
            self._set_fixed_show(tok, val)

    def on_up(self, btn):
        self._move(-1)

    def on_down(self, btn):
        self._move(1)

    def _move(self, delta):
        """↑↓：左列内与相邻可见项交换 order 位置"""
        tok = self._selected(self.left_view, self.left_store)
        if not tok:
            return
        customs = self._customs()
        order = self._full_order()
        vis = [t for t in order if self._is_shown(t, customs)]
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

    def on_new_command(self, btn):
        """＋：弹窗新增自定义命令（默认进左列，槽位满则进右列）"""
        try:
            parent = self.get_toplevel()
        except Exception:
            parent = None
        dlg = CustomCommandDialog(parent)
        try:
            if dlg.run() != Gtk.ResponseType.OK:
                return
            values = dlg.get_values()
        finally:
            try:
                dlg.destroy()
            except Exception:
                pass
        if not values['name'] or not values['command']:
            return
        import time
        uid = 'c%d' % int(time.time() * 1000)
        customs = self._customs()
        customs.append({
            'uid': uid, 'name': values['name'], 'icon': values['icon'],
            'command': values['command'], 'show': True,
        })
        order = self._full_order()
        order.append('custom:' + uid)
        # 左列槽位已满则默认隐藏（进右列）
        try:
            used = sum(_slot_cost(t) for t in order[:-1]
                       if self._is_shown(t, customs))
        except Exception:
            used = 0
        if used + 1 > MAX_TOPBAR_SLOTS:
            customs[-1]['show'] = False
        self._save_customs(customs)
        self._save_order(order)
        self.refresh()
        if customs[-1]['show']:
            self._select(self.left_view, self.left_store, 'custom:' + uid)
        else:
            self._select(self.right_view, self.right_store, 'custom:' + uid)

    def on_edit_command(self, btn):
        """✎：编辑选中的自定义命令（保留 uid 和启用状态）"""
        tok = (self._selected(self.left_view, self.left_store)
               or self._selected(self.right_view, self.right_store))
        if not tok or not tok.startswith('custom:'):
            return
        uid = tok[len('custom:'):]
        customs = self._customs()
        cur = None
        for c in customs:
            if c['uid'] == uid:
                cur = dict(c)
                break
        if cur is None:
            return
        try:
            parent = self.get_toplevel()
        except Exception:
            parent = None
        dlg = CustomCommandDialog(parent, values={
            'name': cur['name'], 'icon': cur['icon'],
            'command': cur['command']})
        values = None
        try:
            if dlg.run() == Gtk.ResponseType.OK:
                values = dlg.get_values()
        finally:
            try:
                dlg.destroy()
            except Exception:
                pass
        if not values or not values['name'] or not values['command']:
            return
        for c in customs:
            if c['uid'] == uid:
                c['name'] = values['name']
                c['icon'] = values['icon']
                c['command'] = values['command']
        self._save_customs(customs)
        self.refresh()
        # 刷新后行可能被重排，重新按 token 选回原来那一列
        if cur['show']:
            self._select(self.left_view, self.left_store, tok)
        else:
            self._select(self.right_view, self.right_store, tok)

    def on_del_command(self, btn):
        """－：删除选中的自定义项（固定按钮不可删）"""
        tok = (self._selected(self.left_view, self.left_store)
               or self._selected(self.right_view, self.right_store))
        if not tok or not tok.startswith('custom:'):
            return
        uid = tok[len('custom:'):]
        customs = [c for c in self._customs() if c['uid'] != uid]
        order = [t for t in self._full_order() if t != tok]
        self._save_customs(customs)
        self._save_order(order)
        self.refresh()

    def _on_external(self, *args):
        self.refresh()

