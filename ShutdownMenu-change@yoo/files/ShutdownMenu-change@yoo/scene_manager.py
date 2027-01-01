"""场景预设管理：保存 / 应用 / 复制 / 重命名 / 排序。"""
import json
import os
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

from JsonSettingsWidgets import SettingsWidget

from .app_data import DEFAULT_SNAPSHOT, SCENES_DIR, SCENES_FILE
from .ui_helpers import add_tool_button


class SceneManager(SettingsWidget):
    # 注意：scroll_switch / middle_click_action 是全局设置，不随场景存取
    SETTINGS_TO_SAVE = [
        'panel_icon', 'icon_size',
        'quit', 'quit_icon', 'quit_cmd', 'show_separator',
        'log_out', 'log_out_icon', 'log_out_cmd',
        'screen_lock', 'screen_lock_icon', 'screen_lock_cmd',
        'custom_items', 'custom_position', 'show_custom_separator',
        'menu_text_size', 'menu_icon_size',
        'menu_label_max_chars', 'grid_label_max_chars',
        'custom_grid_mode', 'custom_grid_hide_builtin',
        'custom_grid_columns', 'custom_grid_cell_width',
        'custom_grid_cell_height', 'custom_grid_show_label',
        'custom_grid_icon_size', 'custom_grid_label_spacing',
    ]

    def __init__(self, info, key, settings):
        super().__init__()
        self.settings = settings
        self.info = info
        self._saving = False

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(6)
        self.set_margin_start(8)
        self.set_margin_end(8)
        self.set_margin_top(8)
        self.set_margin_bottom(8)

        row2 = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self.pack_start(row2, False, False, 0)

        self.entry = Gtk.Entry()
        self.entry.set_placeholder_text(_('Scene name'))
        self.entry.set_hexpand(True)
        self.entry.connect('activate', self._on_save)
        row2.pack_start(self.entry, True, True, 0)

        self.save_btn = Gtk.Button(label=_('Save as new'))
        self.save_btn.connect('clicked', self._on_save)
        row2.pack_start(self.save_btn, False, False, 0)

        toolbar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=2)
        self.pack_start(toolbar, False, False, 0)

        self.apply_btn = add_tool_button(toolbar, 'emblem-ok-symbolic',
            _('Apply selected scene'), self._on_apply)
        self.save_current_btn = add_tool_button(toolbar, 'document-save-symbolic',
            _('Save current scene'), self._on_save_current)
        self.duplicate_btn = add_tool_button(toolbar, 'edit-copy-symbolic',
            _('Duplicate'), self._on_duplicate)
        self.rename_btn = add_tool_button(toolbar, 'document-edit-symbolic',
            _('Rename'), self._on_rename)
        self.up_btn = add_tool_button(toolbar, 'go-up-symbolic',
            _('Move up'), self._on_move_up)
        self.down_btn = add_tool_button(toolbar, 'go-down-symbolic',
            _('Move down'), self._on_move_down)
        self.delete_btn = add_tool_button(toolbar, 'list-remove-symbolic',
            _('Delete'), self._on_delete)

        self.store = Gtk.ListStore(str)
        self.tree_view = Gtk.TreeView(model=self.store)
        self.tree_view.set_headers_visible(False)

        renderer_name = Gtk.CellRendererText()
        column_name = Gtk.TreeViewColumn(_('Scene name'), renderer_name, text=0)
        self.tree_view.append_column(column_name)

        selection = self.tree_view.get_selection()
        selection.set_mode(Gtk.SelectionMode.SINGLE)
        selection.connect('changed', self._update_buttons)
        self.tree_view.connect('row-activated', lambda *a: self._on_apply())

        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        scroll.set_min_content_height(200)
        scroll.set_shadow_type(Gtk.ShadowType.IN)
        scroll.add(self.tree_view)
        self.pack_start(scroll, True, True, 0)

        hint = Gtk.Label(label=_(
            'Save the current settings as a scene, or apply a saved scene. '
            'Scenes include the panel icon, built-in items, '
            'custom items, and grid options.'))
        hint.set_halign(Gtk.Align.START)
        hint.set_xalign(0.0)
        hint.set_line_wrap(True)
        self.pack_start(hint, False, False, 0)

        self._refresh()

    def _get_presets(self):
        try:
            if os.path.isfile(SCENES_FILE):
                with open(SCENES_FILE, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                    return data if isinstance(data, list) else []
        except Exception:
            pass
        return []

    def _set_presets(self, presets):
        """原子写入：先写临时文件再 rename，避免中途崩溃损坏文件；
        同时收紧目录和文件权限，防止同机其他用户读取。"""
        try:
            os.makedirs(SCENES_DIR, exist_ok=True)
            try:
                os.chmod(SCENES_DIR, 0o700)
            except Exception:
                pass
            tmp = SCENES_FILE + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(presets, f, ensure_ascii=False, indent=2)
            try:
                os.chmod(tmp, 0o600)
            except Exception:
                pass
            os.replace(tmp, SCENES_FILE)
        except Exception:
            pass

    def _refresh(self, select_index=0):
        """select_index: -1 = 选中 Default；>= 0 = 第 select_index 个实际场景。"""
        self._saving = True
        try:
            self.store.clear()
            self.store.append([_('Default')])
            presets = self._get_presets()
            for p in presets:
                if isinstance(p, dict) and p.get('name'):
                    self.store.append([p['name']])
        finally:
            self._saving = False

        n_presets = len(self.store) - 1
        if select_index < 0 or n_presets == 0:
            row = 0
        else:
            row = min(select_index, n_presets - 1) + 1
        try:
            self.tree_view.get_selection().select_iter(self.store.get_iter(row))
        except Exception:
            pass
        self._update_buttons()

    def _selected_row(self):
        """返回 store 行号：0 = Default，>0 = 实际场景；-1 = 无选中。"""
        model, it = self.tree_view.get_selection().get_selected()
        if it is None:
            return -1
        return model.get_path(it).get_indices()[0]

    def _update_buttons(self, *args):
        if self._saving:
            return
        row = self._selected_row()
        n_presets = len(self.store) - 1
        has_selection = row >= 0
        is_real = row > 0

        self.apply_btn.set_sensitive(has_selection)
        self.save_current_btn.set_sensitive(is_real)
        self.duplicate_btn.set_sensitive(has_selection)
        self.rename_btn.set_sensitive(is_real)
        self.up_btn.set_sensitive(is_real and row > 1)
        self.down_btn.set_sensitive(is_real and row < n_presets)
        self.delete_btn.set_sensitive(is_real)

    def _on_save(self, *args):
        """保存为新场景（同名覆盖）。"""
        name = self.entry.get_text().strip()
        if not name:
            return
        snapshot = {}
        for k in self.SETTINGS_TO_SAVE:
            try:
                snapshot[k] = self.settings.get_value(k)
            except Exception:
                pass
        try:
            data = json.dumps(snapshot)
        except Exception:
            return

        presets = self._get_presets()
        for i, p in enumerate(presets):
            if isinstance(p, dict) and p.get('name') == name:
                p['data'] = data
                self._set_presets(presets)
                self.entry.set_text('')
                self._refresh(i)
                return

        presets.append({'name': name, 'data': data})
        self._set_presets(presets)
        self.entry.set_text('')
        self._refresh(len(presets) - 1)

    def _current_snapshot(self):
        """从当前设置读取一份场景快照。"""
        snap = {}
        for k in self.SETTINGS_TO_SAVE:
            try:
                snap[k] = self.settings.get_value(k)
            except Exception:
                pass
        return snap

    def _snapshots_equal(self, cur, ref):
        """只遍历 ref（已保存场景）的键，避免老场景文件缺键导致误判。"""
        for k, v in ref.items():
            if k in ('scroll_switch', 'middle_click_action'):
                continue
            if k == 'custom_items':
                c = cur.get('custom_items') or []
                r = v or []
                if len(c) != len(r):
                    return False
                for i in range(len(r)):
                    ci = c[i] or {}
                    ri = r[i] or {}
                    if (ci.get('name') != ri.get('name') or
                            ci.get('command') != ri.get('command') or
                            ci.get('icon') != ri.get('icon') or
                            ci.get('pinned') != ri.get('pinned')):
                        return False
            elif cur.get(k) != v:
                return False
        return True

    def _is_dirty(self):
        """当前设置是否与"当前激活场景"的快照不一致（存在未保存修改）。"""
        try:
            active = self.settings.get_value('_active_scene_name') or ''
        except Exception:
            active = ''
        cur = self._current_snapshot()
        if not active:
            ref = DEFAULT_SNAPSHOT
        else:
            ref = None
            for p in self._get_presets():
                if isinstance(p, dict) and p.get('name') == active:
                    try:
                        ref = json.loads(p.get('data') or '{}')
                    except Exception:
                        ref = None
                    break
            if ref is None:
                return False
        return not self._snapshots_equal(cur, ref)

    def _save_to_active(self):
        """把当前设置覆盖写入"当前激活场景"，返回是否成功。"""
        try:
            active = self.settings.get_value('_active_scene_name') or ''
        except Exception:
            active = ''
        if not active:
            return False
        presets = self._get_presets()
        try:
            data = json.dumps(self._current_snapshot())
        except Exception:
            return False
        for p in presets:
            if isinstance(p, dict) and p.get('name') == active:
                p['data'] = data
                self._set_presets(presets)
                return True
        return False

    def _confirm_discard_or_save(self):
        """存在未保存修改时的确认框；返回 True 表示继续切换场景。"""
        try:
            active = self.settings.get_value('_active_scene_name') or ''
        except Exception:
            active = ''
        dialog = Gtk.MessageDialog(
            transient_for=self.get_toplevel(),
            modal=True,
            message_type=Gtk.MessageType.WARNING,
            buttons=Gtk.ButtonsType.NONE,
            text=_('Current settings have unsaved changes.'))
        dialog.format_secondary_text(_('Switching scenes will discard them.'))
        if active:
            dialog.add_button(_('Save and switch'), Gtk.ResponseType.OK)
        dialog.add_button(_('Discard and switch'), Gtk.ResponseType.NO)
        dialog.add_button(_('Cancel'), Gtk.ResponseType.CANCEL)
        dialog.set_default_response(
            Gtk.ResponseType.OK if active else Gtk.ResponseType.NO)
        response = dialog.run()
        dialog.destroy()
        if response in (Gtk.ResponseType.CANCEL, Gtk.ResponseType.DELETE_EVENT):
            return False
        if active and response == Gtk.ResponseType.OK:
            self._save_to_active()
        return True

    def _on_apply(self, *args):
        """应用选中场景。选中 Default 时恢复所有默认值。"""
        row = self._selected_row()
        if row < 0:
            return
        if self._is_dirty() and not self._confirm_discard_or_save():
            return
        if row == 0:
            for k, v in DEFAULT_SNAPSHOT.items():
                try:
                    self.settings.set_value(k, v)
                except Exception:
                    pass
            try:
                self.settings.set_value('_active_scene_name', '')
            except Exception:
                pass
            return
        idx = row - 1
        presets = self._get_presets()
        if idx >= len(presets):
            return
        p = presets[idx]
        if not isinstance(p, dict):
            return
        try:
            snapshot = json.loads(p.get('data') or '{}')
        except Exception:
            return
        for k, v in snapshot.items():
            # 兼容老场景文件：其中的交互行为键不再应用（现为全局设置）
            if k in ('scroll_switch', 'middle_click_action'):
                continue
            try:
                self.settings.set_value(k, v)
            except Exception:
                pass
        try:
            self.settings.set_value('_active_scene_name', p.get('name', ''))
        except Exception:
            pass

    def _on_save_current(self, *args):
        """把当前设置覆盖保存到选中的场景。"""
        row = self._selected_row()
        if row <= 0:
            return
        idx = row - 1
        presets = self._get_presets()
        if idx >= len(presets):
            return
        snapshot = {}
        for k in self.SETTINGS_TO_SAVE:
            try:
                snapshot[k] = self.settings.get_value(k)
            except Exception:
                pass
        try:
            data = json.dumps(snapshot)
        except Exception:
            return
        presets[idx]['data'] = data
        self._set_presets(presets)
        self._refresh(idx)

    def _on_duplicate(self, *args):
        """复制选中场景（Default 也可复制，得到一份默认快照）。"""
        row = self._selected_row()
        if row < 0:
            return
        if row == 0:
            data = json.dumps(DEFAULT_SNAPSHOT)
            base_name = _('Default')
        else:
            idx = row - 1
            presets = self._get_presets()
            if idx >= len(presets):
                return
            p = presets[idx]
            if not isinstance(p, dict):
                return
            data = p.get('data', '{}')
            base_name = p.get('name', _('Scene'))

        presets = self._get_presets()
        existing = set()
        for p in presets:
            if isinstance(p, dict) and p.get('name'):
                existing.add(p['name'])

        new_name = base_name + ' (copy)'
        counter = 2
        while new_name in existing:
            new_name = '%s (copy %d)' % (base_name, counter)
            counter += 1

        presets.append({'name': new_name, 'data': data})
        self._set_presets(presets)
        self._refresh(len(presets) - 1)

    def _on_delete(self, *args):
        row = self._selected_row()
        if row <= 0:
            return
        idx = row - 1
        presets = self._get_presets()
        if idx >= len(presets):
            return
        del presets[idx]
        self._set_presets(presets)
        self._refresh(idx)

    def _on_rename(self, *args):
        row = self._selected_row()
        if row <= 0:
            return
        idx = row - 1
        presets = self._get_presets()
        if idx >= len(presets):
            return
        old_name = presets[idx].get('name', '')

        dlg = Gtk.Dialog(title=_('Rename scene'),
                         transient_for=self.get_toplevel(), modal=True)
        dlg.add_buttons(_('Cancel'), Gtk.ResponseType.CANCEL,
                        _('OK'), Gtk.ResponseType.OK)
        entry = Gtk.Entry(text=old_name, hexpand=True)
        entry.set_margin_start(12)
        entry.set_margin_end(12)
        entry.set_margin_top(12)
        entry.set_margin_bottom(12)
        entry.connect('activate',
            lambda *a: dlg.response(Gtk.ResponseType.OK))
        dlg.get_content_area().add(entry)
        dlg.show_all()

        result = dlg.run()
        new_name = entry.get_text().strip()
        dlg.destroy()

        if result != Gtk.ResponseType.OK:
            return
        if not new_name or new_name == old_name:
            return
        if any(isinstance(p, dict) and p.get('name') == new_name for p in presets):
            return
        presets[idx]['name'] = new_name
        self._set_presets(presets)
        self._refresh(idx)

    def _on_move_up(self, *args):
        row = self._selected_row()
        if row <= 1:
            return
        idx = row - 1
        presets = self._get_presets()
        if idx >= len(presets):
            return
        presets[idx - 1], presets[idx] = presets[idx], presets[idx - 1]
        self._set_presets(presets)
        self._refresh(idx - 1)

    def _on_move_down(self, *args):
        row = self._selected_row()
        if row <= 0:
            return
        idx = row - 1
        presets = self._get_presets()
        if idx >= len(presets) - 1:
            return
        presets[idx], presets[idx + 1] = presets[idx + 1], presets[idx]
        self._set_presets(presets)
        self._refresh(idx + 1)
