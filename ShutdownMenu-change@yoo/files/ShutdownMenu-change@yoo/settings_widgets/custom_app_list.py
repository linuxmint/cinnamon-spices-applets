"""自定义菜单项列表：搜索、勾选、排序与增删改。"""
import os
import sys
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gio, GLib, Gtk

from JsonSettingsWidgets import SettingsWidget

from .appimage_utils import parse_appimage_file, parse_desktop_file
from .edit_dialog import EditDialog
from .ui_helpers import add_tool_button, make_gicon


class CustomAppList(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.key = "custom_items"
        self.settings = settings
        self.info = info
        self._saving = False
        self._search_timer_id = 0

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(6)
        self.set_margin_start(8)
        self.set_margin_end(8)
        self.set_margin_top(8)
        self.set_margin_bottom(8)

        toolbar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=2)
        self.pack_start(toolbar, False, False, 0)

        self.add_app_btn = add_tool_button(toolbar, 'list-add-symbolic',
            _('Add application (.desktop or AppImage)'), self.on_add_app)
        self.import_all_btn = add_tool_button(toolbar, 'edit-select-all-symbolic',
            _('Import all applications from the start menu'), self.on_import_all_apps)
        self.add_custom_btn = add_tool_button(toolbar, 'insert-text-symbolic',
            _('Add custom command'), self.on_add_custom)
        self.edit_btn = add_tool_button(toolbar, 'document-edit-symbolic',
            _('Edit selected'), self.on_edit)
        self.remove_btn = add_tool_button(toolbar, 'list-remove-symbolic',
            _('Remove selected'), self.on_remove)
        self.up_btn = add_tool_button(toolbar, 'go-up-symbolic',
            _('Move up'), self.on_move_up)
        self.down_btn = add_tool_button(toolbar, 'go-down-symbolic',
            _('Move down'), self.on_move_down)
        self.pin_top_btn = add_tool_button(toolbar, 'go-top-symbolic',
            _('Pin to Top'), self._on_pin_top)
        self.refresh_btn = add_tool_button(toolbar, 'view-refresh-symbolic',
            _('Refresh List'), self._on_refresh)

        self.search_entry = Gtk.SearchEntry()
        self.search_entry.set_placeholder_text(_('Search...'))
        self.search_entry.connect('search-changed', self._on_search_changed)
        toolbar.pack_end(self.search_entry, False, False, 0)

        # 列: [Gio.Icon, name, icon_str, command, pinned]
        self.store = Gtk.ListStore(Gio.Icon, str, str, str, bool)

        self.filter_model = self.store.filter_new(None)
        self.filter_model.set_visible_func(self._filter_func)

        self.tree_view = Gtk.TreeView(model=self.filter_model)
        self.tree_view.set_headers_visible(True)

        renderer_toggle = Gtk.CellRendererToggle()
        renderer_toggle.set_property('activatable', True)
        renderer_toggle.connect('toggled', self._on_toggle_pinned)
        column_toggle = Gtk.TreeViewColumn(_('Show'), renderer_toggle, active=4)
        column_toggle.set_min_width(40)
        column_toggle.set_clickable(True)

        self.tree_view.append_column(column_toggle)

        renderer_icon = Gtk.CellRendererPixbuf()
        renderer_icon.set_property('stock-size', Gtk.IconSize.LARGE_TOOLBAR)
        column_icon = Gtk.TreeViewColumn(_('Icon'), renderer_icon, gicon=0)
        column_icon.set_min_width(40)
        self.tree_view.append_column(column_icon)

        renderer_name = Gtk.CellRendererText()
        column_name = Gtk.TreeViewColumn(_('Name'), renderer_name, text=1)
        column_name.set_expand(True)
        self.tree_view.append_column(column_name)

        renderer_cmd = Gtk.CellRendererText()
        column_cmd = Gtk.TreeViewColumn(_('Command'), renderer_cmd, text=3)
        column_cmd.set_expand(True)
        self.tree_view.append_column(column_cmd)

        selection = self.tree_view.get_selection()
        selection.set_mode(Gtk.SelectionMode.SINGLE)
        selection.connect('changed', self._update_buttons)

        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        scroll.set_min_content_height(260)
        scroll.set_shadow_type(Gtk.ShadowType.IN)
        scroll.add(self.tree_view)
        self.pack_start(scroll, True, True, 0)

        btn_bar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
        self.pack_start(btn_bar, False, False, 4)
        left_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
        btn_bar.pack_start(left_box, False, False, 0)
        btn_del_unchecked = Gtk.Button(label=_('Delete Unchecked'))
        btn_del_unchecked.set_relief(Gtk.ReliefStyle.NONE)
        btn_del_unchecked.connect('clicked', self._on_delete_unchecked)
        left_box.pack_start(btn_del_unchecked, False, False, 0)
        btn_clear = Gtk.Button(label=_('Clear List'))
        btn_clear.set_relief(Gtk.ReliefStyle.NONE)
        btn_clear.connect('clicked', self._on_clear)
        left_box.pack_start(btn_clear, False, False, 0)
        right_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
        btn_bar.pack_end(right_box, False, False, 0)
        btn_select_all = Gtk.Button(label=_('Select All'))
        btn_select_all.set_relief(Gtk.ReliefStyle.NONE)
        btn_select_all.connect('clicked', lambda b: self._toggle_all(True))
        right_box.pack_start(btn_select_all, False, False, 0)
        btn_deselect_all = Gtk.Button(label=_('Deselect All'))
        btn_deselect_all.set_relief(Gtk.ReliefStyle.NONE)
        btn_deselect_all.connect('clicked', lambda b: self._toggle_all(False))
        right_box.pack_start(btn_deselect_all, False, False, 0)
        btn_invert = Gtk.Button(label=_('Invert Selection'))
        btn_invert.set_relief(Gtk.ReliefStyle.NONE)
        btn_invert.connect('clicked', self._on_invert)
        right_box.pack_start(btn_invert, False, False, 0)
        btn_bar.show_all()

        self._update_buttons()

        try:
            self.settings.listen(self.key, self._on_settings_changed)
        except Exception:
            pass

        GLib.idle_add(self._deferred_load)

    def _deferred_load(self):
        self._load()
        self._update_buttons()
        return GLib.SOURCE_REMOVE

    def _store_iter(self, filter_iter):
        """将 filter model 的迭代器转换为 store 的迭代器。"""
        if filter_iter is None:
            return None
        return self.filter_model.convert_iter_to_child_iter(filter_iter)

    def _filter_func(self, model, tree_iter, data=None):
        """按名称搜索过滤（不区分大小写）。"""
        if not hasattr(self, 'search_entry'):
            return True
        keyword = self.search_entry.get_text().strip().lower()
        if not keyword:
            return True
        name = (model.get_value(tree_iter, 1) or '').lower()
        return keyword in name

    def _on_search_changed(self, entry):
        """搜索框内容变化时防抖触发过滤。"""
        if self._search_timer_id:
            GLib.source_remove(self._search_timer_id)
        self._search_timer_id = GLib.timeout_add(250, self._do_search)

    def _do_search(self):
        """防抖回调：执行过滤并恢复选中。"""
        self._search_timer_id = 0
        selected_name = None
        model, it = self.tree_view.get_selection().get_selected()
        if it is not None:
            child_it = self._store_iter(it)
            if child_it is not None:
                selected_name = self.store.get_value(child_it, 1)
        self.filter_model.refilter()
        if selected_name:
            filter_it = self._find_filter_iter_by_name(selected_name)
            if filter_it is not None:
                self.tree_view.get_selection().select_iter(filter_it)
        return GLib.SOURCE_REMOVE

    def _find_filter_iter_by_name(self, name):
        """在 filter model 中按名称查找迭代器。"""
        it = self.filter_model.get_iter_first()
        if it is None:
            return None
        while True:
            if self.filter_model.get_value(it, 1) == name:
                return it.copy()
            nxt = self.filter_model.iter_next(it)
            if nxt is None:
                break
            it = nxt
        return None

    def _on_settings_changed(self, key, value):
        if self._saving:
            return
        idx = -1
        model, it = self.tree_view.get_selection().get_selected()
        if it is not None:
            child_it = self._store_iter(it)
            if child_it is not None:
                idx = self.store.get_path(child_it).get_indices()[0]
        self._load()
        if 0 <= idx < len(self.store):
            ok, filter_it = self.filter_model.convert_child_iter_to_iter(
                self.store.get_iter(idx))
            if ok:
                self.tree_view.get_selection().select_iter(filter_it)
        self._update_buttons()

    def _load(self):
        self.store.clear()
        items = self.settings.get_value(self.key) or []
        pinned_rows = []
        unpinned_rows = []
        for item in items:
            if not isinstance(item, dict):
                continue
            name = item.get('name', '')
            # 归一化为布尔值：缺失默认 True；null 按 False 处理，
            # 否则设置里显示未勾选、菜单里却显示，前后不一致
            pinned = True if item.get('pinned', True) else False
            if name == '-':
                pinned_rows.append(
                    [make_gicon('list-remove-symbolic'), '-', '-', '', pinned])
                continue
            icon = item.get('icon') or 'application-x-executable'
            row = [make_gicon(icon), name, icon,
                   item.get('command', ''), pinned]
            if pinned:
                pinned_rows.append(row)
            else:
                unpinned_rows.append(row)
        for row in pinned_rows + unpinned_rows:
            self.store.append(row)
        self.filter_model.refilter()

    def _save(self):
        self._saving = True
        try:
            items = []
            for row in self.store:
                name = row[1] or ''
                if name == '-':
                    items.append({'name': '-', 'icon': '', 'command': '',
                                  'pinned': row[4]})
                    continue
                items.append({
                    'name': name,
                    'icon': row[2] or '',
                    'command': row[3] or '',
                    'type': 'command',
                    'pinned': row[4],
                })
            self.settings.set_value(self.key, items)
        finally:
            self._saving = False

    def _selected_iter(self):
        model, it = self.tree_view.get_selection().get_selected()
        return it

    def _selected_index(self):
        """返回当前选中行在 store 中的索引，未选中返回 -1。"""
        it = self._selected_iter()
        if it is None:
            return -1
        child_it = self._store_iter(it)
        if child_it is None:
            return -1
        return self.store.get_path(child_it).get_indices()[0]

    def _collect_names(self, exclude_index=-1):
        """收集当前列表里所有非分隔线的名字，用于对话框实时查重。
        exclude_index >= 0 时跳过该行（编辑场景下排除自己）。"""
        names = set()
        for i, row in enumerate(self.store):
            if i == exclude_index:
                continue
            n = row[1] or ''
            if n and n != '-':
                names.add(n)
        return names

    def _show_duplicate_warning(self):
        dlg = Gtk.Dialog(title=_('Duplicate item'),
                         transient_for=self.get_toplevel(), modal=True)
        dlg.set_resizable(False)
        dlg.set_default_size(320, -1)

        box = dlg.get_content_area()
        box.set_spacing(12)
        box.set_margin_start(24)
        box.set_margin_end(24)
        box.set_margin_top(24)
        box.set_margin_bottom(8)

        icon = Gtk.Image.new_from_icon_name('dialog-information',
                                             Gtk.IconSize.DIALOG)
        icon.set_halign(Gtk.Align.CENTER)
        box.add(icon)

        label = Gtk.Label(label=_('An item with this name already exists'))
        label.set_halign(Gtk.Align.CENTER)
        label.set_justify(Gtk.Justification.CENTER)
        label.set_line_wrap(True)
        box.add(label)

        dlg.add_button(_('OK'), Gtk.ResponseType.OK)

        try:
            dlg.get_action_area().set_halign(Gtk.Align.CENTER)
        except Exception:
            pass

        dlg.show_all()
        dlg.run()
        dlg.destroy()

    def _update_buttons(self, *args):
        has = self._selected_iter() is not None
        self.edit_btn.set_sensitive(has)
        self.remove_btn.set_sensitive(has)
        self.up_btn.set_sensitive(has)
        self.down_btn.set_sensitive(has)
        self.pin_top_btn.set_sensitive(has)

    def _on_toggle_pinned(self, cell, path):
        """勾选/取消勾选 pinned 状态。只改标记不排序，排序由刷新按钮执行。"""
        # path 是 filter model 的路径，需要转换为 store 路径
        child_path = self.filter_model.convert_path_to_child_path(
            Gtk.TreePath(path))
        iter = self.store.get_iter(child_path)
        current = self.store.get_value(iter, 4)
        self.store.set_value(iter, 4, not current)
        self._save()

    def _toggle_all(self, state):
        """全选或取消全选所有项（含分隔线）。只改标记不排序。"""
        self._saving = True
        try:
            for row in self.store:
                self.store.set_value(row.iter, 4, state)
        finally:
            self._saving = False
        self._save()

    def _on_invert(self, *args):
        """反选所有项。只改标记不排序。"""
        self._saving = True
        try:
            for row in self.store:
                self.store.set_value(row.iter, 4, not row[4])
        finally:
            self._saving = False
        self._save()

    def _on_refresh(self, *args):
        """按 pinned 置顶排序并保存。未点刷新就关闭，下次打开自动排序。"""
        self._resort_store()
        self._save()

    def _on_pin_top(self, *args):
        """把选中项移到列表最顶部。"""
        child_it = self._store_iter(self._selected_iter())
        if child_it is None:
            return
        first = self.store.get_iter_first()
        if first is not None and self.store.get_path(child_it) != \
                self.store.get_path(first):
            self.store.move_before(child_it, first)
            self._save()

    def _on_delete_unchecked(self, *args):
        """删除所有未勾选项（含未勾选的分隔线），需二次确认。"""
        targets = [row.iter for row in self.store if not row[4]]
        if not targets:
            return
        md = Gtk.MessageDialog(
            transient_for=self.get_toplevel(),
            message_type=Gtk.MessageType.QUESTION,
            buttons=Gtk.ButtonsType.YES_NO,
            text=_('Delete all unchecked items?'))
        md.format_secondary_text(_('This cannot be undone.'))
        response = md.run()
        md.destroy()
        if response != Gtk.ResponseType.YES:
            return
        for it in targets:
            try:
                self.store.remove(it)
            except Exception:
                pass
        self._save()
        self._update_buttons()

    def _on_clear(self, *args):
        """清空整个列表，需二次确认。"""
        if len(self.store) == 0:
            return
        md = Gtk.MessageDialog(
            transient_for=self.get_toplevel(),
            message_type=Gtk.MessageType.QUESTION,
            buttons=Gtk.ButtonsType.YES_NO,
            text=_('Clear all custom items?'))
        md.format_secondary_text(_('This cannot be undone.'))
        response = md.run()
        md.destroy()
        if response != Gtk.ResponseType.YES:
            return
        self.store.clear()
        self._save()
        self._update_buttons()

    def _resort_store(self):
        """重新排序：pinned 项置顶，unpinned 项在下方，各自保持原有相对顺序。"""
        model, it = self.tree_view.get_selection().get_selected()
        selected_name = None
        if it is not None:
            child_it = self._store_iter(it)
            if child_it is not None:
                selected_name = self.store.get_value(child_it, 1)

        # 保存滚动位置
        adj = self.tree_view.get_vadjustment()
        scroll_pos = adj.get_value()

        rows = []
        for row in self.store:
            rows.append([row[0], row[1], row[2], row[3], row[4]])

        pinned = [r for r in rows if r[4]]
        unpinned = [r for r in rows if not r[4]]

        self.store.clear()
        for r in pinned + unpinned:
            self.store.append(r)

        # 恢复选中和滚动位置
        if selected_name:
            filter_it = self._find_filter_iter_by_name(selected_name)
            if filter_it is not None:
                self.tree_view.get_selection().select_iter(filter_it)

        adj.set_value(scroll_pos)

    def on_add_app(self, *args):
        """从文件选择 .desktop / AppImage 并添加，支持多选。"""
        dialog = Gtk.FileChooserDialog(
            title=_('Select application'),
            transient_for=self.get_toplevel(),
            action=Gtk.FileChooserAction.OPEN)
        dialog.add_buttons(_('Cancel'), Gtk.ResponseType.CANCEL,
                           _('Open'), Gtk.ResponseType.OK)
        dialog.set_default_size(720, 520)
        dialog.set_select_multiple(True)

        f_prog = Gtk.FileFilter()
        f_prog.set_name(_('Program files (*.desktop, *.AppImage)'))
        f_prog.add_pattern('*.desktop')
        f_prog.add_pattern('*.AppImage')
        f_prog.add_pattern('*.appimage')
        dialog.add_filter(f_prog)

        f = Gtk.FileFilter()
        f.set_name(_('Desktop files (*.desktop)'))
        f.add_pattern('*.desktop')
        dialog.add_filter(f)

        f_img = Gtk.FileFilter()
        f_img.set_name(_('AppImage files (*.AppImage)'))
        f_img.add_pattern('*.AppImage')
        f_img.add_pattern('*.appimage')
        dialog.add_filter(f_img)

        f_all = Gtk.FileFilter()
        f_all.set_name(_('All files'))
        f_all.add_pattern('*')
        dialog.add_filter(f_all)
        dialog.set_filter(f_prog)

        for path in ['/usr/share/applications',
                      os.path.expanduser('~/.local/share/applications'),
                      os.path.expanduser('~/Applications')]:
            if os.path.isdir(path):
                dialog.set_current_folder(path)
                break

        if dialog.run() != Gtk.ResponseType.OK:
            dialog.destroy()
            return
        file_paths = dialog.get_filenames()
        active_filter = dialog.get_filter()
        dialog.destroy()
        if not file_paths:
            return
        if len(file_paths) == 1:
            self._add_single_file(file_paths[0], active_filter)
        else:
            self._add_multiple_files(file_paths, active_filter)

    def _is_appimage_choice(self, file_path, active_filter):
        """判断所选文件是否按 AppImage 处理（后缀或当前过滤器）。"""
        if file_path.lower().endswith('.appimage'):
            return True
        return (active_filter is not None
                and active_filter.get_name() ==
                _('AppImage files (*.AppImage)'))

    def _add_single_file(self, file_path, active_filter):
        """单选：保持原有行为（AppImage 弹窗确认，无效文件报错）。"""
        if file_path.lower().endswith('.desktop'):
            self._add_desktop_file(file_path)
        elif self._is_appimage_choice(file_path, active_filter):
            self._add_appimage_file(file_path)
        else:
            md = Gtk.MessageDialog(
                transient_for=self.get_toplevel(),
                message_type=Gtk.MessageType.ERROR,
                buttons=Gtk.ButtonsType.OK,
                text=_('Invalid .desktop file'))
            md.run()
            md.destroy()

    def _add_multiple_files(self, file_paths, active_filter):
        """多选：批量直接添加，无逐个弹窗；最后统一汇总跳过项。"""
        desktops = []
        appimages = []
        skipped = 0
        for file_path in file_paths:
            if file_path.lower().endswith('.desktop'):
                data = parse_desktop_file(file_path)
                if data:
                    desktops.append(data)
                else:
                    skipped += 1
            elif self._is_appimage_choice(file_path, active_filter):
                appimages.append(file_path)
            else:
                skipped += 1

        # 无执行权限的 AppImage 统一询问一次
        need_exec = [p for p in appimages if not os.access(p, os.X_OK)]
        if need_exec:
            md = Gtk.MessageDialog(
                transient_for=self.get_toplevel(),
                message_type=Gtk.MessageType.QUESTION,
                buttons=Gtk.ButtonsType.YES_NO,
                text=_('Some AppImage files are not executable. '
                       'Add execute permission for all of them?'))
            response = md.run()
            md.destroy()
            if response != Gtk.ResponseType.YES:
                skipped += len(need_exec)
                appimages = [p for p in appimages if os.access(p, os.X_OK)]
            else:
                failed = []
                for p in need_exec:
                    try:
                        os.chmod(p, 0o755)
                    except OSError:
                        failed.append(p)
                if failed:
                    skipped += len(failed)
                    appimages = [p for p in appimages if p not in failed]

        rows = []
        for data in desktops:
            rows.append([make_gicon(data['icon']),
                         data['name'], data['icon'],
                         data['command'], True])
        for file_path in appimages:
            data = parse_appimage_file(file_path)
            rows.append([make_gicon(data['icon']),
                         data['name'], data['icon'],
                         data['command'], True])

        # 去重：已存在（或本批重复）的跳过，最后统一汇总
        existing = self._collect_names()
        added = 0
        idx = self._selected_index()
        pos = idx + 1 if idx >= 0 else len(self.store)
        for row in rows:
            if row[1] in existing:
                skipped += 1
                continue
            existing.add(row[1])
            self.store.insert(pos, row)
            pos += 1
            added += 1
        if added > 0:
            self._save()

        if skipped > 0:
            md = Gtk.MessageDialog(
                transient_for=self.get_toplevel(),
                message_type=Gtk.MessageType.INFO,
                buttons=Gtk.ButtonsType.OK,
                text=_('Add complete'))
            md.format_secondary_text(
                _('Added: %d') % added + '\n' +
                _('Skipped: %d') % skipped)
            md.run()
            md.destroy()

    def _add_desktop_file(self, file_path):
        """解析 .desktop 文件并直接加入列表。"""
        data = parse_desktop_file(file_path)
        if data:
            if data['name'] in self._collect_names():
                self._show_duplicate_warning()
                return
            row = [make_gicon(data['icon']),
                   data['name'], data['icon'],
                   data['command'], True]
            idx = self._selected_index()
            if idx >= 0:
                self.store.insert_after(self.store.get_iter(idx), row)
            else:
                self.store.append(row)
            self._save()
        else:
            md = Gtk.MessageDialog(
                transient_for=self.get_toplevel(),
                message_type=Gtk.MessageType.ERROR,
                buttons=Gtk.ButtonsType.OK,
                text=_('Invalid .desktop file'))
            md.run()
            md.destroy()

    def _add_appimage_file(self, file_path):
        """从 AppImage 文件预填编辑对话框，确认后加入列表。"""
        # AppImage 需要执行权限，没有则询问是否授权
        if not os.access(file_path, os.X_OK):
            md = Gtk.MessageDialog(
                transient_for=self.get_toplevel(),
                message_type=Gtk.MessageType.QUESTION,
                buttons=Gtk.ButtonsType.YES_NO,
                text=_('This AppImage is not executable. '
                       'Add execute permission?'))
            response = md.run()
            md.destroy()
            if response != Gtk.ResponseType.YES:
                return
            try:
                os.chmod(file_path, 0o755)
            except OSError:
                md = Gtk.MessageDialog(
                    transient_for=self.get_toplevel(),
                    message_type=Gtk.MessageType.ERROR,
                    buttons=Gtk.ButtonsType.OK,
                    text=_('Failed to add execute permission'))
                md.run()
                md.destroy()
                return

        data = parse_appimage_file(file_path)
        dlg = EditDialog(self.get_toplevel(),
                         name=data['name'],
                         icon=data['icon'],
                         command=data['command'],
                         existing_names=self._collect_names())
        if dlg.run() != Gtk.ResponseType.OK:
            dlg.destroy()
            return
        values = dlg.get_values()
        dlg.destroy()

        if not values['name'] or not values['command']:
            return
        if values['name'] in self._collect_names():
            self._show_duplicate_warning()
            return

        row = [make_gicon(values['icon']),
               values['name'], values['icon'],
               values['command'], True]
        idx = self._selected_index()
        if idx >= 0:
            self.store.insert_after(self.store.get_iter(idx), row)
        else:
            self.store.append(row)
        self._save()

    def on_import_all_apps(self, *args):
        """一键导入开始菜单中的所有应用。"""
        md = Gtk.MessageDialog(
            transient_for=self.get_toplevel(),
            message_type=Gtk.MessageType.QUESTION,
            buttons=Gtk.ButtonsType.YES_NO,
            text=_('Import all applications from the start menu?'))
        md.format_secondary_text(_(
            'Applications already in the list will be skipped.'))
        response = md.run()
        md.destroy()
        if response != Gtk.ResponseType.YES:
            return

        existing_names = self._collect_names()
        imported = 0
        skipped = 0

        try:
            apps = Gio.AppInfo.get_all()
        except Exception as e:
            print('import apps error:', e, file=sys.stderr)
            return

        # 收集后统一写入，只触发一次保存
        to_add = []
        for app in apps:
            try:
                if not app.should_show():
                    continue
                desktop_path = app.get_filename()
                if not desktop_path:
                    continue
                data = parse_desktop_file(desktop_path)
                if not data:
                    continue
                if data['name'] in existing_names:
                    skipped += 1
                    continue
                to_add.append(data)
                existing_names.add(data['name'])
            except Exception:
                # 单个应用解析失败不影响整体
                continue

        # 按名称排序后写入，菜单里顺序更友好
        to_add.sort(key=lambda d: d['name'].lower())
        for data in to_add:
            self.store.append([make_gicon(data['icon']),
                               data['name'], data['icon'],
                               data['command'], False])
            imported += 1

        if imported > 0:
            self._save()

        result = Gtk.MessageDialog(
            transient_for=self.get_toplevel(),
            message_type=Gtk.MessageType.INFO,
            buttons=Gtk.ButtonsType.OK,
            text=_('Import complete'))
        result.format_secondary_text(
            _('Imported: %d') % imported + '\n' +
            _('Skipped (already exists): %d') % skipped)
        result.run()
        result.destroy()

    def on_add_custom(self, *args):
        """手动输入名称/图标/命令添加一项。对话框会实时查重。"""
        dlg = EditDialog(self.get_toplevel(),
                         existing_names=self._collect_names())
        if dlg.run() != Gtk.ResponseType.OK:
            dlg.destroy()
            return
        data = dlg.get_values()
        dlg.destroy()

        is_sep = (data['name'] == '-')
        if not data['name'] or (not data['command'] and not is_sep):
            return
        if not is_sep and data['name'] in self._collect_names():
            return

        if is_sep:
            row = [make_gicon('list-remove-symbolic'),
                   '-', '-', '', True]
        else:
            row = [make_gicon(data['icon']),
                   data['name'], data['icon'],
                   data['command'], True]
        idx = self._selected_index()
        if idx >= 0:
            self.store.insert_after(self.store.get_iter(idx), row)
        else:
            self.store.append(row)
        self._save()

    def on_edit(self, *args):
        it = self._selected_iter()
        if it is None:
            return
        current_idx = self._selected_index()
        child_it = self._store_iter(it)
        if child_it is None:
            return
        row = self.store[child_it]
        old_pinned = row[4]

        dlg = EditDialog(self.get_toplevel(),
                         name=row[1] or '',
                         icon=row[2] or '',
                         command=row[3] or '',
                         existing_names=self._collect_names(
                             exclude_index=current_idx))
        if dlg.run() != Gtk.ResponseType.OK:
            dlg.destroy()
            return
        data = dlg.get_values()
        dlg.destroy()

        is_sep = (data['name'] == '-')
        if not data['name'] or (not data['command'] and not is_sep):
            return
        if not is_sep and data['name'] in self._collect_names(
                exclude_index=current_idx):
            return

        if is_sep:
            self.store[child_it] = [make_gicon('list-remove-symbolic'),
                              '-', '-', '', old_pinned]
        else:
            self.store[child_it] = [make_gicon(data['icon']),
                              data['name'], data['icon'],
                              data['command'], old_pinned]
        self._save()

    def on_remove(self, *args):
        it = self._selected_iter()
        if it is None:
            return
        child_it = self._store_iter(it)
        if child_it is not None:
            self.store.remove(child_it)
            self._save()

    def on_move_up(self, *args):
        it = self._selected_iter()
        if it is None:
            return
        child_it = self._store_iter(it)
        if child_it is None:
            return
        prev = self.store.iter_previous(child_it)
        if prev is not None:
            self.store.swap(child_it, prev)
            self._save()

    def on_move_down(self, *args):
        it = self._selected_iter()
        if it is None:
            return
        child_it = self._store_iter(it)
        if child_it is None:
            return
        nxt = self.store.iter_next(child_it)
        if nxt is not None:
            self.store.swap(child_it, nxt)
            self._save()

