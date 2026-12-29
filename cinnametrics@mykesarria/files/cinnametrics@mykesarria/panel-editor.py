# SPDX-License-Identifier: GPL-3.0-or-later
"""Native Cinnamon SettingsWidget; uses the host's instance settings handler.

The applet runtime and hardware logic remain TypeScript/CJS. This small GTK3
adapter is loaded only by cinnamon-settings, never inside the desktop shell.
"""
import gettext
import importlib.util
import os
from pathlib import Path
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, GLib, Pango
from xapp.SettingsWidgets import SettingsWidget


_UUID = Path(__file__).resolve().parent.name
_LOCAL_LOCALE = Path(__file__).resolve().parent / 'locale'
_USER_LOCALE = Path(os.path.expanduser('~/.local/share/locale'))

def _translation_languages():
    result = []
    for raw in GLib.get_language_names():
        normalized = str(raw).split('.')[0]
        for language in (str(raw), normalized, normalized.split('@')[0], normalized.split('_', 1)[0]):
            if language and language not in result:
                result.append(language)
    return result


def _catalog_exists(root, languages):
    return any((root / language / 'LC_MESSAGES' / f'{_UUID}.mo').is_file() for language in languages)


_LANGUAGES = _translation_languages()
# Published catalogs are installed by Cinnamon Spices; local developer builds
# may use the bundled catalog until tools/install-translations.sh is run.
_LOCALE_ROOT = _USER_LOCALE if _catalog_exists(_USER_LOCALE, _LANGUAGES) else _LOCAL_LOCALE
_TRANSLATION = gettext.translation(_UUID, localedir=str(_LOCALE_ROOT), languages=_LANGUAGES, fallback=True)
_ = _TRANSLATION.gettext
_ngettext = _TRANSLATION.ngettext

_spec = importlib.util.spec_from_file_location(
    'cinnametrics_panel_model', str(Path(__file__).with_name('panel_model.py')))
model = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(model)


class PanelEditor(SettingsWidget):
    """Compact native settings row which opens the rich panel organizer.

    Keeping the organizer in its own dialog avoids nesting a large custom tree
    inside Cinnamon's SettingsSection. The settings page stays visually native
    at every width while the dialog can use its own single scroll view.
    """
    bind_dir = None

    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.settings = settings
        self.disposed = False
        self._refreshing = False
        self._drag_uid = None
        self.busy = False
        self.callbacks = []
        self.catalog = {}
        self.dialog = None
        self.store = None
        self.tree = None
        self.status = None
        self.message = None
        self.edit_button = None
        self.up_button = None
        self.down_button = None
        self.remove_button = None
        self._scroll_idle = 0
        self._pending = []
        self._pending_idle = 0

        # This intentionally behaves like a normal Cinnamon settings row.
        labels = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        labels.set_hexpand(True)
        title = Gtk.Label(label=_('Displayed metrics'), xalign=0)
        self.summary = Gtk.Label(label='', xalign=0)
        self.summary.get_style_context().add_class('dim-label')
        labels.pack_start(title, False, False, 0)
        labels.pack_start(self.summary, False, False, 0)
        self.pack_start(labels, True, True, 0)

        self.open_button = Gtk.Button(label=_('Organize…'))
        self.open_button.connect('clicked', lambda *_: self._open_organizer())
        self.pack_end(self.open_button, False, False, 0)

        for setting in ('panel-layout', 'metric-catalog'):
            callback = lambda *_: self._on_change()
            self.callbacks.append((setting, callback))
            settings.listen(setting, callback)
        self.connect('realize', self._schedule_host_scroll)
        self.connect('destroy', self._dispose)
        self._refresh_summary()
        self.show_all()

    def _later(self, operation):
        """Run after the current GTK signal. Every change rebuilds the store, and
        GTK keeps using the row (and list) it is telling us about: rebuilding it
        inside 'row-deleted' crashed the settings window."""
        self._pending.append(operation)
        if not self._pending_idle:
            self._pending_idle = GLib.idle_add(self._run_pending)

    def _run_pending(self):
        self._pending_idle = 0
        pending, self._pending = self._pending, []
        for operation in pending:
            if not self.disposed:
                operation()
        return False

    def _schedule_host_scroll(self, *_):
        self._ensure_host_scroll()
        if not self._scroll_idle:
            self._scroll_idle = GLib.idle_add(self._on_scroll_idle)

    def _on_scroll_idle(self):
        self._scroll_idle = 0
        if not self.disposed:
            self._ensure_host_scroll()
        return False

    def _ensure_host_scroll(self):
        # Cinnamon's xlet-settings.py initializes its outer ScrolledWindow with
        # NEVER/NEVER unless initial preferred height exceeds workarea - 100.
        # Ensure vertical scrolling stays available when switching tabs or
        # expanding sections inside the default 800x600 window.
        widget = self.get_parent()
        while widget is not None:
            if isinstance(widget, Gtk.ScrolledWindow):
                widget.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
                break
            widget = widget.get_parent()


    def _label(self, text):
        label = Gtk.Label(label=text, xalign=0)
        label.set_line_wrap(True)
        label.set_hexpand(True)
        return label

    def _button(self, box, text, callback):
        button = Gtk.Button(label=text)
        button.connect('clicked', lambda *_: callback())
        if isinstance(box, Gtk.FlowBox):
            box.insert(button, -1)
        else:
            box.pack_start(button, False, False, 0)
        return button

    def _flow(self, max_per_line=5):
        box = Gtk.FlowBox()
        box.set_selection_mode(Gtk.SelectionMode.NONE)
        box.set_row_spacing(6)
        box.set_column_spacing(6)
        box.set_homogeneous(False)
        box.set_min_children_per_line(1)
        box.set_max_children_per_line(max_per_line)
        box.set_hexpand(True)
        return box

    def _layout(self):
        return model.rows(self.settings.get_value('panel-layout'))

    def _active_count(self):
        layout = self._layout()
        return sum(1 for row in layout if row.get('enabled', True)), len(layout)

    def _refresh_summary(self):
        active, configured = self._active_count()
        active_text = _ngettext('%d active metric', '%d active metrics', active) % active
        configured_text = _ngettext('%d configured metric', '%d configured metrics', configured) % configured
        self.summary.set_text(f'{active_text} · {configured_text}')

    def _selected(self):
        if self.tree is None:
            return None
        store, iterator = self.tree.get_selection().get_selected()
        return store.get_value(iterator, 0) if iterator is not None else None

    def _read_latest(self):
        # Flush the host's pending file notification BEFORE read/modify/write.
        # This avoids resurrecting metrics hidden in the popup while a dialog was open.
        refresh = getattr(self.settings, 'check_settings', None)
        if callable(refresh):
            pending = getattr(self.settings, 'timeout_id', 0)
            if pending:
                GLib.source_remove(pending)
                self.settings.timeout_id = 0
            refresh()

    def _mutate(self, operation, select=None):
        if self.disposed:
            return
        self.busy = True
        if self.message is not None:
            self.message.set_text('')
        try:
            self._read_latest()
            layout = self._layout()
            result = operation(layout)
            if isinstance(result, tuple):
                result, select = result
            if result != layout:
                self.settings.set_value('panel-layout', result)
        except Exception as exc:
            code = str(exc)
            text = _('Could not save. Please try again.')
            if code == 'removed':
                text = _('This item was removed in another window. Add it again to edit it.')
            if code == 'limit':
                text = _('Limit of 64 items. Remove an item before adding another.')
            if self.message is not None:
                self.message.set_text(text)
        finally:
            self.busy = False
            self._refresh_summary()
            self._refresh_dialog(select)

    def _on_change(self):
        if not self.busy and not self.disposed:
            self._refresh_summary()
            self._refresh_dialog()

    def _name(self, row):
        definition = self.catalog.get(row.get('metric'), {})
        name = definition.get('label') or _('Unavailable sensor')
        return str(row.get('label') or name)

    def _format_names(self):
        return {
            0: _('Automatic'), 1: '%', 2: _('Bytes (automatic)'),
            3: 'GiB (1024³)', 4: 'MiB (1024²)', 5: _('Temperature'),
            6: _('Rate per second'), 7: _('Number'),
            8: 'GB (1000³)', 9: 'MB (1000²)',
        }

    def _icon_names(self):
        return {0: _('Inherit global'), 1: 'CinnaMetrics',
                2: _('System'), 3: _('No icon')}

    def _precision_names(self):
        return {-1: _('Inherit global'), 0: _('0 decimal places'), 1: _('1 decimal place'),
                2: _('2 decimal places'), 3: _('3 decimal places')}

    def _customization(self, row, formats, icons, precisions):
        """Only what differs from the global defaults; a row of repeated
        "Automatic · Inherit global · Inherit global" hides the real overrides."""
        parts = []
        if row.get('format', 0) in formats and row.get('format', 0) != 0:
            parts.append(formats[row['format']])
        if row.get('precision', -1) in precisions and row.get('precision', -1) != -1:
            parts.append(precisions[row['precision']])
        if row.get('icon', 0) in icons and row.get('icon', 0) != 0:
            parts.append(icons[row['icon']])
        label_mode = row.get('labelMode', 0)
        if label_mode == 1:
            parts.append(_('Show name'))
        elif label_mode == 2:
            parts.append(_('Hide name'))
        return ' · '.join(parts) if parts else _('Default')

    def _open_organizer(self):
        if self.disposed:
            return
        if self.dialog is not None:
            present = getattr(self.dialog, 'present', None)
            if callable(present):
                present()
            return

        dialog = Gtk.Dialog(title=_('Organize panel'),
                            transient_for=self._settings_window(), modal=False)
        # Keep the organizer comfortable on 1024x600/768 class displays.
        # Tree columns shrink first; scrollbars are only a final fallback.
        dialog.set_default_size(640, 460)
        dialog.set_size_request(420, 320)
        dialog.add_button(_('Close'), Gtk.ResponseType.CLOSE)
        content = dialog.get_content_area()
        content.set_border_width(12)
        content.set_spacing(10)

        intro = self._label(_('Click readings in the popup to show or hide them. Here you can edit appearance and drag rows to change the panel order.'))
        intro.get_style_context().add_class('dim-label')
        content.pack_start(intro, False, False, 0)

        self.store = Gtk.ListStore(str, bool, str, str)
        self.tree = Gtk.TreeView(model=self.store)
        self.tree.set_headers_visible(True)
        self.tree.set_tooltip_text(_('Double-click to edit. Drag to reorder.'))
        # Native drag and drop: GTK moves the row in the store, then row-deleted
        # tells us the drag finished and the new order can be written once.
        self.tree.set_reorderable(True)
        self.store.connect('row-deleted', self._row_deleted)
        # GTK selects the pressed row before the drag starts; while rows move the
        # selection can point at another row, so remember the dragged one here.
        self.tree.connect('drag-begin', lambda *_: setattr(self, '_drag_uid', self._selected()))
        self.tree.get_selection().set_mode(Gtk.SelectionMode.SINGLE)
        visible = Gtk.CellRendererToggle()
        visible.connect('toggled', self._toggle)
        show_col = Gtk.TreeViewColumn(_('Show'), visible, active=1)
        show_col.set_min_width(58)
        self.tree.append_column(show_col)
        metric_renderer = Gtk.CellRendererText(ellipsize=Pango.EllipsizeMode.END)
        metric_col = Gtk.TreeViewColumn(_('Metric'), metric_renderer, text=2)
        metric_col.set_expand(True); metric_col.set_min_width(160); metric_col.set_resizable(True)
        self.tree.append_column(metric_col)
        appearance_renderer = Gtk.CellRendererText(ellipsize=Pango.EllipsizeMode.END)
        appearance_col = Gtk.TreeViewColumn(_('Appearance'), appearance_renderer, text=3)
        appearance_col.set_expand(True); appearance_col.set_min_width(130); appearance_col.set_resizable(True)
        self.tree.append_column(appearance_col)
        self.tree.connect('row-activated', lambda *_: self._edit())
        self.tree.get_selection().connect('changed', lambda *_: self._sensitivity())

        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        scroll.set_shadow_type(Gtk.ShadowType.NONE)
        scroll.set_hexpand(True)
        scroll.set_vexpand(True)
        scroll.add(self.tree)
        content.pack_start(scroll, True, True, 0)

        toolbar = self._flow(4)
        content.pack_start(toolbar, False, False, 0)
        self._button(toolbar, _('Add'), self._add)
        self.edit_button = self._button(toolbar, _('Edit'), self._edit)
        self.up_button = self._button(toolbar, _('Move up'), lambda: self._move(-1))
        self.down_button = self._button(toolbar, _('Move down'), lambda: self._move(1))

        # Destructive actions live apart from ordering, so a missed "Move down"
        # click cannot land on Remove.
        actions = self._flow(3)
        content.pack_start(actions, False, False, 0)
        self.remove_button = self._button(actions, _('Remove'), self._remove)
        self.remove_button.get_style_context().add_class('destructive-action')
        self._button(actions, _('Hide all'), self._hide_all)
        self._button(actions, _('Restore defaults'), self._reset)

        self.status = self._label('')
        self.status.get_style_context().add_class('dim-label')
        content.pack_start(self.status, False, False, 0)
        self.message = self._label('')
        self.message.get_style_context().add_class('error')
        content.pack_start(self.message, False, False, 0)

        self.dialog = dialog
        dialog.connect('response', self._close_organizer)
        dialog.connect('destroy', self._organizer_destroyed)
        self._refresh_dialog()
        dialog.show_all()

    def _close_organizer(self, dialog, *_):
        dialog.destroy()

    def _organizer_destroyed(self, dialog, *_):
        if self.dialog is dialog:
            self.dialog = None
            self.store = None
            self.tree = None
            self.status = None
            self.message = None
            self.edit_button = None
            self.up_button = None
            self.down_button = None
            self.remove_button = None

    def _refresh_dialog(self, select=None):
        if self.disposed or self.store is None or self.tree is None:
            return
        selected = select or self._selected()
        definitions = model.catalog(self.settings.get_value('metric-catalog'))
        self.catalog = {d['id']: d for d in definitions}
        formats, icons, precisions = self._format_names(), self._icon_names(), self._precision_names()
        count = 0
        # clear() emits row-deleted; it must not be mistaken for a finished drag.
        self._refreshing = True
        try:
            self.store.clear()
            for row in self._layout():
                active = bool(row.get('enabled', True))
                count += int(active)
                description = self._customization(row, formats, icons, precisions)
                iterator = self.store.append([row.get('uid', ''), active, self._name(row), description])
                if row.get('uid') == selected:
                    self.tree.get_selection().select_iter(iterator)
        finally:
            self._refreshing = False
        if self.status is not None:
            if count:
                message = _ngettext(
                    '%d active metric. This list order is the panel order.',
                    '%d active metrics. This list order is the panel order.', count) % count
                self.status.set_text(message)
            else:
                self.status.set_text(_('No active metrics. The applet remains accessible as CinnaMetrics.'))
        self._sensitivity()

    def _sensitivity(self):
        if self.tree is None:
            return
        selected = self._selected()
        layout = self._layout()
        index = next((i for i, r in enumerate(layout) if r.get('uid') == selected), -1)
        for button in (self.edit_button, self.remove_button):
            if button is not None:
                button.set_sensitive(index >= 0)
        if self.up_button is not None:
            self.up_button.set_sensitive(index > 0)
        if self.down_button is not None:
            self.down_button.set_sensitive(index >= 0 and index < len(layout) - 1)

    def _toggle(self, renderer, path):
        if self.store is None:
            return
        iterator = self.store.get_iter(path)
        uid = self.store.get_value(iterator, 0)
        def toggle(layout):
            target = next((r for r in layout if r.get('uid') == uid), None)
            return model.set_visible(layout, uid, not target.get('enabled', True)) if target else layout
        self._later(lambda: self._mutate(toggle, uid))

    def _row_deleted(self, *_):
        if not self.disposed and not self._refreshing:
            self._later(self._store_reordered)

    def _store_reordered(self):
        if self.store is None:
            return
        uids = [self.store.get_value(self.store.get_iter(str(i)), 0) for i in range(len(self.store))]
        uids = [uid for uid in uids if uid]
        dragged, self._drag_uid = self._drag_uid, None
        if uids != [row.get('uid') for row in self._layout()]:
            self._mutate(lambda layout: model.reorder_rows(layout, uids), dragged or self._selected())

    def _move(self, direction):
        uid = self._selected()
        if uid:
            self._mutate(lambda layout: model.move_row(layout, uid, direction), uid)

    def _remove(self):
        uid = self._selected()
        if uid and self._confirm(_('Remove this panel item?'), _("This item's customization will be removed. To keep its format, uncheck Show instead."),
                                 _('Remove'), destructive=True):
            self._mutate(lambda layout: model.remove_row(layout, uid))

    def _hide_all(self):
        self._mutate(model.hide_all)

    def _reset(self):
        if self._confirm(_('Restore default panel?'), _('Replaces only the metric list, formats and order. Global appearance and sensors are unchanged.'),
                         _('Restore defaults')):
            self._mutate(lambda _: model.default_layout())

    def _settings_window(self):
        top = self.get_toplevel()
        return top if isinstance(top, Gtk.Window) else None

    def _parent(self):
        return self.dialog if self.dialog is not None else self._settings_window()

    def _confirm(self, title, text, accept, destructive=False):
        # Buttons name the action (HIG), never a generic "OK"; Cancel stays the default.
        dialog = Gtk.MessageDialog(transient_for=self._parent(), modal=True,
            message_type=Gtk.MessageType.QUESTION, buttons=Gtk.ButtonsType.NONE, text=title)
        dialog.add_button(_('Cancel'), Gtk.ResponseType.CANCEL)
        button = dialog.add_button(accept, Gtk.ResponseType.OK)
        if destructive and button is not None:
            button.get_style_context().add_class('destructive-action')
        dialog.set_default_response(Gtk.ResponseType.CANCEL)
        self.last_confirm_buttons = (_('Cancel'), accept, destructive)
        dialog.format_secondary_text(text)
        response = dialog.run()
        dialog.destroy()
        return response == Gtk.ResponseType.OK

    def _dialog(self, title, accept):
        dialog = Gtk.Dialog(title=title, transient_for=self._parent(), modal=True)
        dialog.set_default_size(500, 360)
        dialog.set_size_request(380, 300)
        dialog.add_button(_('Cancel'), Gtk.ResponseType.CANCEL)
        dialog.add_button(accept, Gtk.ResponseType.OK)
        dialog.set_default_response(Gtk.ResponseType.OK)
        dialog.get_content_area().set_border_width(16)
        dialog.get_content_area().set_spacing(10)
        return dialog

    def _add(self):
        dialog = self._dialog(_('Add metric'), _('Add'))
        content = dialog.get_content_area()
        search = Gtk.SearchEntry(placeholder_text=_('Search CPU, memory, disk, temperature...'))
        content.pack_start(search, False, False, 0)
        store = Gtk.ListStore(str, str)
        tree = Gtk.TreeView(model=store, headers_visible=False)
        tree.append_column(Gtk.TreeViewColumn('', Gtk.CellRendererText(), text=1))
        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        scroll.set_shadow_type(Gtk.ShadowType.NONE)
        scroll.set_min_content_height(240)
        scroll.set_max_content_height(340)
        scroll.set_propagate_natural_height(True)
        scroll.add(tree)
        content.pack_start(scroll, True, True, 0)
        hint = _('Shows only metrics not currently active. Hidden items are re-enabled preserving customization.')
        note = self._label(hint)
        filled = [None]
        content.pack_start(note, False, False, 0)
        def fill(*_args):
            selected = {r.get('metric') for r in self._layout() if r.get('enabled', True)}
            query = filled[0] = search.get_text()
            store.clear()
            definitions = model.catalog(self.settings.get_value('metric-catalog'))
            for definition in definitions:
                title = definition.get('label', '')
                if definition.get('id') in selected or not model.matches_search(definition, query):
                    continue
                store.append([definition['id'], title])
            if len(store):
                tree.get_selection().select_path(Gtk.TreePath.new_from_indices([0]))
            dialog.set_response_sensitive(Gtk.ResponseType.OK, len(store) > 0)
            note.set_text(hint if len(store) else _('No matching metrics.'))
            if not definitions:
                note.set_text(_('Waiting for the applet catalog. Close and reopen after the first sample.'))
        def accept(*_args):
            # 'search-changed' is delayed: Enter must not add a row of the previous search.
            if filled[0] != search.get_text():
                fill()
            if len(store):
                dialog.response(Gtk.ResponseType.OK)
        search.connect('search-changed', fill)
        search.connect('activate', accept)
        # The search field keeps Escape for itself, so the dialog never saw it.
        search.connect('stop-search', lambda *_: dialog.response(Gtk.ResponseType.CANCEL))
        tree.connect('row-activated', lambda *_: dialog.response(Gtk.ResponseType.OK))
        fill()
        dialog.show_all()
        response = dialog.run()
        selected_store, iterator = tree.get_selection().get_selected()
        metric = selected_store.get_value(iterator, 0) if iterator is not None else None
        dialog.destroy()
        if response == Gtk.ResponseType.OK and metric:
            self._mutate(lambda layout: model.add_metric(layout, metric))

    def _combo(self, choices, selected):
        combo = Gtk.ComboBoxText()
        for value, title in choices.items():
            combo.append(str(value), title)
        if not combo.set_active_id(str(selected)):
            combo.set_active(0)
        return combo

    def _edit(self):
        uid = self._selected()
        row = next((r for r in self._layout() if r.get('uid') == uid), None)
        if row is None:
            return
        definition = self.catalog.get(row.get('metric'), {})
        dialog = self._dialog(_('Edit: %s') % self._name(row), _('Save'))
        grid = Gtk.Grid(column_spacing=14, row_spacing=12)
        dialog.get_content_area().pack_start(grid, False, False, 0)
        label = Gtk.Entry(text=row.get('label', ''), max_length=80, activates_default=True)
        label.set_placeholder_text(definition.get('shortLabel') or _('Automatic name'))
        mode = self._combo({0: _('Inherit global'), 1: _('Show name'), 2: _('Hide name')},
                          row.get('labelMode', 1 if row.get('showLabel') else 0))
        suggested = [False]
        def name_typed(*_args):
            # Names are hidden by default: a first custom name that never shows up
            # looks like it was not saved. The visible choice stays the user's.
            if label.get_text().strip():
                if (not suggested[0] and not row.get('label') and mode.get_active_id() == '0'
                        and not self.settings.get_value('panel-labels')):
                    suggested[0] = mode.set_active_id('1')
            elif suggested[0]:
                suggested[0] = False
                if mode.get_active_id() == '1':
                    mode.set_active_id('0')
        label.connect('changed', name_typed)
        icon = self._combo(self._icon_names(), row.get('icon', 0))
        allowed = model.allowed_formats(definition) if definition else [row.get('format', 0)]
        formats = self._format_names()
        fmt = self._combo({i: formats.get(i, formats[0]) for i in allowed}, row.get('format', 0))
        precision = self._combo(self._precision_names(), row.get('precision', -1))
        for i, (title, widget) in enumerate(((_('Custom name'), label),
                (_('Show name'), mode), (_('Icon'), icon),
                (_('Format'), fmt), (_('Decimal places'), precision))):
            grid.attach(self._label(title), 0, i, 1, 1)
            widget.set_hexpand(True)
            grid.attach(widget, 1, i, 1, 1)
        note = self._label(_('Inherit global follows Appearance. Global precision affects temperatures and percentages; clocks, bytes, network/disk rates and other technical values keep their own precision. Any individual choice takes priority.'))
        dialog.get_content_area().pack_start(note, False, False, 0)
        dialog.show_all()
        response = dialog.run()
        fields = dict(label=label.get_text().strip(), labelMode=int(mode.get_active_id()),
                      showLabel=int(mode.get_active_id()) == 1, icon=int(icon.get_active_id()),
                      format=int(fmt.get_active_id()), precision=int(precision.get_active_id()))
        dialog.destroy()
        if response == Gtk.ResponseType.OK:
            self._mutate(lambda layout: model.update_row(layout, uid, fields), uid)

    def _dispose(self, *_):
        if self.disposed:
            return
        self.disposed = True
        if self._scroll_idle:
            GLib.source_remove(self._scroll_idle)
            self._scroll_idle = 0
        if self._pending_idle:
            GLib.source_remove(self._pending_idle)
            self._pending_idle = 0
        self._pending = []
        if self.dialog is not None:
            self.dialog.destroy()
            self.dialog = None
        # JSONSettingsHandler has listen(), but no unlisten(). Remove ONLY our callbacks.
        for key, callback in self.callbacks:
            listeners = getattr(self.settings, 'listeners', {}).get(key, [])
            if callback in listeners:
                listeners.remove(callback)
        self.callbacks.clear()
