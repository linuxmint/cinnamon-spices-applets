#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Controller tests with strict GTK API doubles. Not native GTK rendering tests."""
import copy
import importlib.util
import json
import os
import tempfile
from pathlib import Path
import sys
import types
import unittest

ROOT = Path(__file__).resolve().parents[1]
FILES = ROOT / 'files' / 'cinnametrics@mykesarria'


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


model = load('panel_model_test', FILES / 'panel_model.py')


class Signals:
    def __init__(self):
        self.signals = {}

    def connect(self, name, callback):
        self.signals.setdefault(name, []).append(callback)

    def emit(self, name, *args):
        for callback in list(self.signals.get(name, [])):
            callback(self, *args)


class Widget(Signals):
    def __init__(self, **kwargs):
        super().__init__()
        self.children = []
        self.parent = None
        self.sensitive = True
        self.destroyed = False
        self.props = kwargs

    def pack_start(self, widget, *_): widget.parent = self; self.children.append(widget)
    def pack_end(self, widget, *_): widget.parent = self; self.children.append(widget)
    def add(self, widget): widget.parent = self; self.children.append(widget)
    def get_parent(self): return self.parent
    def set_border_width(self, value): self.border = value
    def set_hexpand(self, value): self.expand = value
    def set_vexpand(self, value): self.vexpand = value
    def set_size_request(self, *_): pass
    def set_tooltip_text(self, text): self.tooltip = text
    def set_sensitive(self, value): self.sensitive = value
    def show_all(self): pass
    def present(self): self.presented = True
    def get_toplevel(self): return self
    def get_style_context(self): return self
    def add_class(self, *_): pass
    def destroy(self): self.destroyed = True; self.emit('destroy')


class Label(Widget):
    def __init__(self, label='', **kwargs): super().__init__(**kwargs); self.text = label
    def set_text(self, text): self.text = text
    def set_line_wrap(self, *_): pass
    def set_max_width_chars(self, *_): pass


class Selection(Signals):
    def __init__(self, tree): super().__init__(); self.tree = tree; self.index = None
    def set_mode(self, *_): pass
    def select_iter(self, index): self.index = index; self.emit('changed')
    def select_path(self, path): self.select_iter(int(path))
    def get_selected(self): return self.tree.model, self.index


class Store(Signals):
    def __init__(self, *_): super().__init__(); self.rows = []; self.selections = []; self.clears = 0
    def append(self, row): self.rows.append(list(row)); return len(self.rows)-1
    def clear(self):
        self.clears += 1
        # Gtk.ListStore.clear() emits row-deleted for every row; the selection
        # never points past the remaining rows.
        for selection in self.selections:
            selection.index = None
            selection.emit('changed')
        while self.rows:
            self.rows.pop(0); self.emit('row-deleted', 0)
    def get_value(self, iterator, col): return self.rows[iterator][col]
    def get_iter(self, path): return int(path)
    def __len__(self): return len(self.rows)


class Tree(Widget):
    def __init__(self, model, **kwargs):
        super().__init__(**kwargs); self.model = model; self.selection = Selection(self)
        model.selections.append(self.selection); self.columns = []
    def get_selection(self): return self.selection
    def set_headers_visible(self, *_): pass
    def set_reorderable(self, value): self.reorderable = value
    def append_column(self, column): self.columns.append(column)


class Column:
    def __init__(self, title, renderer, **kwargs): self.title = title; self.renderer = renderer; self.props = kwargs; self.min_width = None
    def set_expand(self, *_): pass
    def set_min_width(self, value): self.min_width = value
    def set_resizable(self, *_): pass


class Scroll(Widget):
    def set_policy(self, horizontal, vertical): self.policy = (horizontal, vertical)
    def set_shadow_type(self, value): self.shadow = value
    def set_min_content_height(self, value): self.min_content_height = value
    def set_max_content_height(self, value): self.max_content_height = value
    def set_propagate_natural_height(self, value): self.propagate_natural_height = value


class Dialog(Widget):
    next_run = None
    response_code = -6
    def __init__(self, **kwargs): super().__init__(**kwargs); self.content = Widget(); self.code = Dialog.response_code
    def set_default_size(self, width, height): self.default_size = (width, height)
    def set_default_response(self, *_): pass
    def add_button(self, *_): pass
    def get_content_area(self): return self.content
    def set_response_sensitive(self, _, value): self.accept_enabled = value
    def format_secondary_text(self, text): self.secondary = text
    def response(self, value): self.code = value
    def run(self):
        callback, Dialog.next_run = Dialog.next_run, None
        if callback: callback(self)
        return self.code


class Box(Widget):
    def set_spacing(self, value): self.spacing = value

class FlowBox(Widget):
    def insert(self, widget, *_): self.children.append(widget)
    def set_selection_mode(self, value): self.selection_mode = value
    def set_row_spacing(self, value): self.row_spacing = value
    def set_column_spacing(self, value): self.column_spacing = value
    def set_homogeneous(self, value): self.homogeneous = value
    def set_min_children_per_line(self, value): self.min_children = value
    def set_max_children_per_line(self, value): self.max_children = value


class Entry(Widget):
    def __init__(self, text='', **kwargs): super().__init__(**kwargs); self.text = text
    def get_text(self): return self.text
    def set_text(self, value): self.text = value
    def set_placeholder_text(self, value): self.placeholder = value


class Combo(Widget):
    def __init__(self): super().__init__(); self.choices = {}; self.selected = None
    def append(self, key, value): self.choices[key] = value
    def set_active_id(self, key):
        if key not in self.choices: return False
        self.selected = key; return True
    def set_active(self, index): self.selected = list(self.choices)[index]
    def get_active_id(self): return self.selected


class Spin(Widget):
    @classmethod
    def new_with_range(cls, *_): return cls()
    def set_value(self, value): self.value = value
    def get_value_as_int(self): return int(self.value)


class Grid(Widget):
    def attach(self, widget, *_): self.children.append(widget)


# Only named, supported methods are implemented: an accidental invented GTK call fails.
gtk = types.SimpleNamespace(Box=Box, FlowBox=FlowBox, Label=Label, Button=Widget, CellRendererToggle=Widget,
    CellRendererText=Widget, ListStore=Store, TreeView=Tree, TreeViewColumn=Column,
    ScrolledWindow=Scroll, Dialog=Dialog, MessageDialog=Dialog, Grid=Grid,
    ComboBoxText=Combo, Entry=Entry, SearchEntry=Entry, SpinButton=Spin,
    Window=type('Window', (Widget,), {}), TreePath=types.SimpleNamespace(new_from_indices=lambda xs: xs[0]),
    Orientation=types.SimpleNamespace(VERTICAL=1, HORIZONTAL=0), SelectionMode=types.SimpleNamespace(SINGLE=1, NONE=0),
    PolicyType=types.SimpleNamespace(AUTOMATIC=1, NEVER=0), ShadowType=types.SimpleNamespace(IN=1, NONE=0),
    MessageType=types.SimpleNamespace(QUESTION=1), ButtonsType=types.SimpleNamespace(OK_CANCEL=1, NONE=0),
    ResponseType=types.SimpleNamespace(OK=-5, CANCEL=-6, CLOSE=-7))
# Gtk.Dialog.content is a Gtk.Box in the real API.
_original_dialog_init = Dialog.__init__
def dialog_init(self, **kwargs):
    _original_dialog_init(self, **kwargs)
    self.content = Box()
Dialog.__init__ = dialog_init
removed_sources = []
gi = types.ModuleType('gi'); gi.require_version = lambda *_: None
repo = types.ModuleType('gi.repository'); repo.Gtk = gtk
idle_callbacks = []
idle_done = [0]
def run_idle():
    while idle_done[0] < len(idle_callbacks):
        idle_done[0] += 1
        if idle_done[0] not in removed_sources:
            idle_callbacks[idle_done[0] - 1]()
def _idle_add(callback):
    idle_callbacks.append(callback)
    return len(idle_callbacks)
repo.GLib = types.SimpleNamespace(get_language_names=lambda: ['pt_BR.UTF-8'], source_remove=removed_sources.append, idle_add=_idle_add)
repo.Pango = types.SimpleNamespace(EllipsizeMode=types.SimpleNamespace(END=3))
xapp = types.ModuleType('xapp'); sw = types.ModuleType('xapp.SettingsWidgets'); sw.SettingsWidget = Box
sys.modules.update({'gi': gi, 'gi.repository': repo, 'xapp': xapp, 'xapp.SettingsWidgets': sw})
# Isolate the editor from catalogs installed in the developer's real home:
# ~/.local/share/locale is preferred at import time when it has a catalog.
_isolated_home = tempfile.TemporaryDirectory()
_saved_home = os.environ.get('HOME')
os.environ['HOME'] = _isolated_home.name
try:
    editor_module = load('editor_under_test', FILES / 'panel-editor.py')
finally:
    if _saved_home is None: os.environ.pop('HOME', None)
    else: os.environ['HOME'] = _saved_home
PanelEditor = editor_module.PanelEditor


class Settings:
    def __init__(self):
        self.values = {'panel-layout': model.default_layout(), 'metric-catalog': [
            dict(id='cpu.total.usage', label='CPU total - uso', shortLabel='CPU', kind='percent'),
            dict(id='memory.used.bytes', label='RAM usada', shortLabel='RAM', kind='bytes'),
            dict(id='memory.total.bytes', label='RAM total', shortLabel='Total', kind='bytes')]}
        self.disk = copy.deepcopy(self.values); self.listeners = {}; self.writes = 0; self.timeout_id = 0
    def get_value(self, key): return copy.deepcopy(self.values[key])
    def set_value(self, key, value):
        if value == self.values[key]: return
        self.values[key] = copy.deepcopy(value); self.disk = copy.deepcopy(self.values); self.writes += 1
        for callback in self.listeners.get(key, []): callback(key, value)
    def listen(self, key, callback): self.listeners.setdefault(key, []).append(callback)
    def check_settings(self):
        old = self.values; self.values = copy.deepcopy(self.disk)
        for key, callbacks in self.listeners.items():
            if self.values[key] != old[key]:
                for callback in callbacks: callback(key, self.values[key])


class ModelTests(unittest.TestCase):
    def test_gettext_catalog_translates_schema_source_and_plural(self):
        self.assertEqual(editor_module._('Metrics'), 'Métricas')
        self.assertEqual(editor_module._('Default indicator precision'), 'Precisão padrão dos indicadores')
        text = editor_module._ngettext('%d active metric', '%d active metrics', 2) % 2
        self.assertEqual(text, '2 métricas ativas')
        self.assertEqual(editor_module._LOCALE_ROOT, editor_module._LOCAL_LOCALE)
    def test_reorder_rows_keeps_unknown_and_missing_rows_safe(self):
        layout = model.default_layout(); uids = [r['uid'] for r in layout]
        out = model.reorder_rows(layout, [uids[2], 'ghost', uids[0], uids[2]])
        self.assertEqual([r['uid'] for r in out], [uids[2], uids[0], uids[1], uids[3], uids[4]])
        self.assertEqual(len(out), len(layout))
    def test_default_layout_uses_rounded_average_cpu_temperature(self):
        layout = model.default_layout()
        self.assertEqual([r['metric'] for r in layout], [
            'cpu.total.usage', 'memory.used.percent', 'temperature.cpu.average',
            'network.selected.download', 'network.selected.upload'])
        self.assertEqual(layout[2]['precision'], -1)

    def test_new_metrics_inherit_global_precision(self):
        for metric in ('temperature.cpu.average', 'memory.used.percent', 'cpu.frequency.average', 'memory.used.bytes'):
            self.assertEqual(model.default_precision(metric), -1)
            self.assertEqual(model.new_row(metric)['precision'], -1)

    def test_add_order(self):
        rows, _ = model.add_metric([], 'ram'); rows, _ = model.add_metric(rows, 'temp'); rows, _ = model.add_metric(rows, 'cpu')
        self.assertEqual([r['metric'] for r in rows], ['ram', 'temp', 'cpu'])
    def test_reactivate_retains_format(self):
        rows, uid = model.add_metric([], 'ram'); rows[0].update(label='Mine', format=8, icon=3)
        rows, _ = model.add_metric(rows, 'cpu'); rows = model.set_visible(rows, uid, False)
        rows, _ = model.add_metric(rows, 'ram')
        self.assertEqual(rows[-1]['label'], 'Mine'); self.assertEqual(rows[-1]['format'], 8)
    def test_add_active_does_not_duplicate(self):
        rows, _ = model.add_metric([], 'cpu'); newer, _ = model.add_metric(rows, 'cpu'); self.assertEqual(rows, newer)
    def test_move_boundaries(self):
        rows = model.default_layout(); self.assertEqual(model.move_row(rows, rows[0]['uid'], -1), rows)
        self.assertEqual(model.move_row(rows, rows[-1]['uid'], 1), rows)
    def test_move_preserves_identity(self):
        rows = model.default_layout(); self.assertEqual(model.move_row(rows, rows[0]['uid'], 1)[1], rows[0])
    def test_edit_does_not_change_visibility_or_source(self):
        row = model.new_row('cpu'); result = model.update_row([row], row['uid'], dict(enabled=False, metric='ram', label='Good'))
        self.assertTrue(result[0]['enabled']); self.assertEqual(result[0]['metric'], 'cpu'); self.assertEqual(result[0]['label'], 'Good')
    def test_stale_edit_not_resurrected(self):
        with self.assertRaisesRegex(ValueError, 'removed'): model.update_row([], 'deleted', dict(label='Oops'))
    def test_hide_all_keeps_customization(self):
        rows = model.default_layout(); rows[0]['icon'] = 3; result = model.hide_all(rows)
        self.assertFalse(any(r['enabled'] for r in result)); self.assertEqual(result[0]['icon'], 3); self.assertTrue(rows[0]['enabled'])
    def test_remove_exact_uid(self):
        rows = [model.new_row('cpu'), model.new_row('cpu')]; result = model.remove_row(rows, rows[0]['uid'])
        self.assertEqual(result, [rows[1]])
    def test_limit(self):
        with self.assertRaisesRegex(ValueError, 'limit'): model.add_metric([model.new_row(str(i)) for i in range(64)], 'extra')
    def test_accent_insensitive_search(self):
        self.assertEqual(model.search_key('Mem\u00f3ria'), 'memoria')
    def test_damaged_layout_is_read_like_the_applet_does(self):
        raw = [None, 5, 'x', {}, {'metric': 7}, {'metric': ' cpu ', 'enabled': 'yes', 'label': {'x': 1}, 'format': 99, 'icon': -4, 'precision': 'a'},
               {'uid': 'a b', 'metric': 'ram', 'showLabel': True, 'label': ' x ', 'precision': '2'}, {'uid': 'k', 'metric': 'm1'}, {'uid': 'k', 'metric': 'm2', 'enabled': False}]
        out = model.rows(raw)
        self.assertEqual([(r['uid'], r['metric'], r['enabled']) for r in out],
                         [('legacy-0', 'cpu', True), ('legacy-1', 'ram', True), ('k', 'm1', True), ('k-copy-1', 'm2', False)])
        self.assertEqual({k: out[0][k] for k in ('label', 'labelMode', 'icon', 'format', 'precision')}, dict(label='', labelMode=0, icon=0, format=9, precision=-1))
        self.assertEqual((out[1]['label'], out[1]['labelMode'], out[1]['precision']), ('x', 1, 2))
        self.assertEqual(model.rows(out), out, 'stable'); self.assertEqual(model.rows('garbage'), [])
        self.assertEqual(model.catalog([None, 3, {'label': 'no id'}, {'id': 'x'}, {'id': 'y', 'label': None, 'kind': 7}]),
                         [{'id': 'x', 'label': ''}, {'id': 'y', 'label': '', 'kind': 7}])
        self.assertEqual(model.catalog({'id': 1}), [])
    def test_formats_are_kind_checked(self):
        self.assertNotIn(1, model.allowed_formats(dict(kind='bytes', formats=[1])))
        self.assertEqual(model.allowed_formats(dict(kind='percent')), [0, 1])


class EditorTests(unittest.TestCase):
    def setUp(self):
        self.settings = Settings(); self.editor = PanelEditor({}, 'panel-editor', self.settings)
        self.editor._open_organizer()
    def tearDown(self):
        Dialog.next_run = None; self.editor._dispose()
    def test_construct_native_widget_signature(self):
        self.assertIsInstance(self.editor, Box)
        self.assertIn('5 métricas ativas', self.editor.summary.text)
        self.assertIsNotNone(self.editor.dialog)
        self.assertEqual(self.editor.open_button.props.get('label'), 'Organizar…')
        self.assertEqual(len(self.editor.store), 5)
    def test_settings_page_is_compact_launcher_not_embedded_tree(self):
        self.assertEqual(len(self.editor.children), 2)
        self.assertNotIn(self.editor.tree, self.editor.children)
        self.assertEqual(self.editor.dialog.default_size, (640, 460))
    def test_organizer_has_single_flat_scroll(self):
        scrolls = [child for child in self.editor.dialog.content.children if isinstance(child, Scroll)]
        self.assertEqual(len(scrolls), 1)
        self.assertEqual(scrolls[0].policy, (gtk.PolicyType.AUTOMATIC, gtk.PolicyType.AUTOMATIC))
        self.assertEqual(scrolls[0].shadow, gtk.ShadowType.NONE)
        self.assertTrue(scrolls[0].vexpand)
    def test_visible_columns_have_friendly_titles(self):
        self.assertEqual([c.title for c in self.editor.tree.columns], ['Mostrar', 'M\u00e9trica', 'Apar\u00eancia'])
        self.assertEqual(self.editor.store.rows[0][2], 'CPU total - uso')
    def test_appearance_column_lists_only_overrides(self):
        self.assertEqual(self.editor.store.rows[0][3], 'Padr\u00e3o')
        layout = copy.deepcopy(self.settings.values['panel-layout'])
        layout[0].update(format=1, precision=2, icon=3, labelMode=2)
        self.settings.set_value('panel-layout', layout); self.editor._refresh_dialog()
        self.assertEqual(self.editor.store.rows[0][3], '% \u00b7 2 casas decimais \u00b7 Sem \u00edcone \u00b7 Ocultar nome')
    def test_organizer_columns_and_actions_fit_narrower_windows(self):
        self.assertLessEqual(self.editor.tree.columns[0].min_width, 60)
        self.assertLessEqual(self.editor.tree.columns[1].min_width, 180)
        self.assertLessEqual(self.editor.tree.columns[2].min_width, 150)
        flows = [child for child in self.editor.dialog.content.children if isinstance(child, FlowBox)]
        self.assertEqual(len(flows), 2)
        self.assertEqual(flows[0].max_children, 4)
        self.assertEqual(flows[1].max_children, 3)
        self.assertNotIn(self.editor.remove_button, flows[0].children, 'Remove is kept apart from ordering')
        self.assertIn(self.editor.remove_button, flows[1].children)
    def test_add_dialog_uses_flat_bounded_scroll(self):
        def inspect(dialog):
            scroll = dialog.content.children[1]
            self.assertIsInstance(scroll, Scroll)
            self.assertEqual(scroll.policy, (gtk.PolicyType.AUTOMATIC, gtk.PolicyType.AUTOMATIC))
            self.assertEqual(scroll.shadow, gtk.ShadowType.NONE)
            self.assertEqual(scroll.min_content_height, 240)
            self.assertEqual(scroll.max_content_height, 340)
            self.assertTrue(scroll.propagate_natural_height)
        Dialog.next_run = inspect; self.editor._add()
    def test_drag_and_drop_writes_new_order_once(self):
        self.assertTrue(self.editor.tree.reorderable)
        before = [r['uid'] for r in self.settings.values['panel-layout']]
        writes = self.settings.writes; clears = self.editor.store.clears
        self.editor.tree.selection.select_iter(3); self.editor.tree.emit('drag-begin', None)
        moved = self.editor.store.rows.pop(3); self.editor.store.rows.insert(0, moved)
        self.editor.tree.selection.select_iter(4)  # GTK's selection drifts while rows move
        self.editor.store.emit('row-deleted', 4)
        # GTK is still inside gtk_list_store_remove() here: rebuilding the store now
        # frees the row it goes on to use and crashes the settings window.
        self.assertEqual(self.editor.store.clears, clears, 'store untouched during the drag')
        self.assertEqual(self.settings.writes, writes)
        self.editor.store.emit('row-deleted', 4); run_idle()
        self.assertEqual(self.editor._selected(), before[3], 'the dragged row stays selected')
        self.assertEqual([r['uid'] for r in self.settings.values['panel-layout']], [before[3]] + before[:3] + before[4:])
        self.assertEqual(self.settings.writes, writes + 1)
    def test_checkbox_click_rebuilds_the_list_only_after_gtk_is_done(self):
        before = [r['enabled'] for r in self.settings.values['panel-layout']][:2]
        clears = self.editor.store.clears; toggled = self.editor.tree.columns[0].renderer.signals['toggled'][0]
        toggled(None, '0'); toggled(None, '1'); self.assertEqual(self.editor.store.clears, clears)
        run_idle(); self.assertEqual([r['enabled'] for r in self.settings.values['panel-layout']][:2], [not value for value in before])
    def test_closing_with_a_pending_change_is_safe(self):
        self.editor.store.emit('row-deleted', 4); self.editor._dispose(); run_idle()
    def test_refresh_clear_is_not_treated_as_a_drag(self):
        writes = self.settings.writes
        self.editor._refresh_dialog(); self.editor._refresh_dialog()
        self.assertEqual(self.settings.writes, writes)
    def test_unknown_metric_hides_raw_id(self):
        self.assertEqual(self.editor.store.rows[1][2], 'Sensor indispon\u00edvel')
    def test_checkbox_immediate_single_write(self):
        self.editor._toggle(None, '0'); run_idle(); self.assertFalse(self.settings.values['panel-layout'][0]['enabled']); self.assertEqual(self.settings.writes, 1)
    def test_move_selected_up(self):
        uid = self.editor.store.rows[1][0]; self.editor.tree.selection.select_iter(1)
        self.editor._move(-1); self.assertEqual(self.settings.values['panel-layout'][0]['uid'], uid)
        self.assertEqual(self.editor._selected(), uid)
    def test_hide_all_empty_message(self):
        self.editor._hide_all(); self.assertIn('Nenhuma', self.editor.status.text)
        self.assertEqual(len(self.settings.values['panel-layout']), 5)
    def test_external_settings_update_keeps_selection(self):
        uid = self.editor.store.rows[0][0]; self.editor.tree.selection.select_iter(0)
        external = list(reversed(self.settings.disk['panel-layout'])); self.settings.disk['panel-layout'] = external
        self.settings.check_settings(); self.assertEqual(self.editor._selected(), uid)
    def test_click_merges_latest_external_state(self):
        # Both the popup and the editor act before the normal monitor notification.
        self.settings.disk['panel-layout'][0]['enabled'] = False
        self.settings.timeout_id = 123
        self.editor._toggle(None, '0'); run_idle()
        self.assertTrue(self.settings.values['panel-layout'][0]['enabled'])
        self.assertIn(123, removed_sources)
    def test_stale_save_no_recreation(self):
        uid = self.editor.store.rows[0][0]
        self.settings.disk['panel-layout'].pop(0)
        self.editor._mutate(lambda rows: model.update_row(rows, uid, dict(label='Oops')))
        self.assertNotIn(uid, [r['uid'] for r in self.settings.values['panel-layout']])
        self.assertIn('removido', self.editor.message.text)
    def test_edit_dialog_cancel_does_not_write(self):
        self.editor.tree.selection.select_iter(0); self.editor._edit(); self.assertEqual(self.settings.writes, 0)
    def test_edit_dialog_saves_named_choices(self):
        self.editor.tree.selection.select_iter(0)
        def accept(dialog):
            grid = dialog.content.children[0]
            grid.children[1].set_text('My CPU')
            grid.children[3].set_active_id('1')
            grid.children[5].set_active_id('3')
            grid.children[9].set_active_id('2')
            dialog.code = gtk.ResponseType.OK
        Dialog.next_run = accept; self.editor._edit()
        row = self.settings.values['panel-layout'][0]
        self.assertEqual(row['label'], 'My CPU'); self.assertEqual(row['icon'], 3); self.assertEqual(row['labelMode'], 1); self.assertEqual(row['precision'], 2)
    def test_edit_dialog_title_lets_translations_place_the_name(self):
        self.editor.tree.selection.select_iter(0); titles = []
        Dialog.next_run = lambda dialog: titles.append(dialog.props['title'])
        original = editor_module._
        editor_module._ = lambda text: {'Edit: %s': '%s (edit)'}.get(text, text)
        try: self.editor._edit()
        finally: editor_module._ = original
        self.assertEqual(titles, ['CPU total - uso (edit)'])
    def _type_name(self, *texts, shown=False, choose=None):
        self.settings.values['panel-labels'] = shown; modes = []
        def edit(dialog):
            grid = dialog.content.children[0]; name, mode = grid.children[1], grid.children[3]
            self.assertTrue(name.props.get('activates_default'), 'Enter saves')
            for text in texts:
                name.set_text(text); name.emit('changed'); modes.append(mode.get_active_id())
                if choose is not None: mode.set_active_id(choose)
        Dialog.next_run = edit; self.editor._edit(); return modes
    def test_a_custom_name_is_shown_unless_the_user_chose_otherwise(self):
        self.editor.tree.selection.select_iter(0)
        self.assertEqual(self._type_name('M', 'My CPU', ''), ['1', '1', '0'], 'names are hidden globally')
        self.assertEqual(self._type_name('M', 'My CPU', shown=True), ['0', '0'], 'already shown')
        self.assertEqual(self._type_name('M', 'My', 'My CPU', choose='0'), ['1', '0', '0'], 'explicit choice is kept')
        self.settings.values['panel-layout'][0]['label'] = 'Old'
        self.assertEqual(self._type_name('New'), ['0'], 'renaming keeps the mode')
    def test_add_dialog_uses_catalog(self):
        def accept(dialog): dialog.code = gtk.ResponseType.OK
        Dialog.next_run = accept; self.editor._add()
        self.assertEqual(len(self.settings.values['panel-layout']), 6)
        self.assertEqual(self.settings.values['panel-layout'][-1]['metric'], 'memory.used.bytes')
    def _search(self, *queries):
        self.settings.values['metric-catalog'] = [
            {'id': 'battery.BAT0.health', 'label': 'DELL 9HKT537 - sa\u00fade', 'group': 'Bateria \u00b7 DELL 9HKT537', 'kind': 'percent'},
            {'id': 'memory.total.bytes', 'label': 'RAM total', 'group': 'Mem\u00f3ria', 'kind': 'bytes'},
            {'id': 'old.catalog', 'label': 'Uptime', 'kind': 'duration'}]
        found = []
        def inspect(dialog):
            search, tree = dialog.content.children[0], dialog.content.children[1].children[0]
            for query in queries:
                search.set_text(query); search.emit('search-changed')
                found.append([row[0].split('.')[0] for row in tree.model.rows])
            self.notes = dialog.content.children[2].text
        Dialog.next_run = inspect; self.editor._add()
        return found
    def test_search_finds_readings_by_group_in_any_word_order(self):
        self.assertEqual(self._search('bateria', 'memoria', 'saude bateria', 'total ram', 'uptime', ''),
                         [['battery'], ['memory'], ['battery'], ['memory'], ['old'], ['battery', 'memory', 'old']])
    def test_search_without_results_says_so(self):
        self.assertEqual(self._search('zzzz'), [[]]); self.assertIn('Nenhuma', self.notes)
        self._search('zzzz', 'ram'); self.assertNotIn('Nenhuma', self.notes)
    def test_enter_and_escape_in_the_search_field(self):
        codes = []
        def act(signal, text):
            def run(dialog):
                dialog.response = codes.append; search = dialog.content.children[0]
                # Enter can arrive before the delayed 'search-changed'.
                search.set_text(text); search.emit(signal)
                codes.append([row[0] for row in dialog.content.children[1].children[0].model.rows])
            Dialog.next_run = run; self.editor._add()
        act('activate', 'zzzz'); self.assertEqual(codes, [[]]); codes.clear()
        act('activate', 'ram'); self.assertEqual(codes[0], gtk.ResponseType.OK); self.assertEqual(len(codes[1]), 2); codes.clear()
        act('stop-search', ''); self.assertEqual(codes[0], gtk.ResponseType.CANCEL)
    def test_add_dialog_excludes_enabled_metrics(self):
        def inspect(dialog):
            tree = dialog.content.children[1].children[0]
            self.assertNotIn('cpu.total.usage', [r[0] for r in tree.model.rows])
        Dialog.next_run = inspect; self.editor._add()
    def test_settings_window_opens_with_damaged_data_so_it_can_be_restored(self):
        damaged = Settings(); damaged.values['panel-layout'] = [None, 5, {}, {'uid': 1, 'metric': 'gone'}, {'uid': 'a', 'metric': 'cpu.total.usage', 'format': 99, 'icon': 77}]
        damaged.values['metric-catalog'] = [None, 3, {'label': 'no id'}, {'id': 'cpu.total.usage', 'label': None, 'kind': []}]
        editor = PanelEditor({}, 'panel-editor', damaged); editor._open_organizer(); self.assertEqual(len(editor.store), 2)
        editor._add(); editor.tree.selection.select_iter(1); editor._edit(); editor._reset()
        self.assertEqual(len(damaged.values['panel-layout']), 5); editor._dispose()
    def test_add_dialog_handles_empty_catalog(self):
        self.settings.values['metric-catalog'] = []
        def inspect(dialog): self.assertFalse(dialog.accept_enabled)
        Dialog.next_run = inspect; self.editor._add(); self.assertEqual(self.settings.writes, 0)
    def test_reset_requires_confirmation(self):
        self.editor._reset(); self.assertEqual(self.settings.writes, 0)
    def test_reset_only_changes_layout(self):
        Dialog.next_run = lambda d: setattr(d, 'code', gtk.ResponseType.OK)
        catalog = copy.deepcopy(self.settings.values['metric-catalog']); self.editor._reset(); self.assertEqual(self.settings.values['metric-catalog'], catalog); self.assertEqual(len(self.settings.values['panel-layout']), 5)
    def test_remove_requires_confirmation(self):
        self.editor.tree.selection.select_iter(0); self.editor._remove(); self.assertEqual(self.settings.writes, 0)
    def test_confirmations_name_their_action(self):
        self.editor.tree.selection.select_iter(0); self.editor._remove()
        t = editor_module._
        self.assertEqual(self.editor.last_confirm_buttons, (t('Cancel'), t('Remove'), True))
        self.editor._reset(); self.assertEqual(self.editor.last_confirm_buttons, (t('Cancel'), t('Restore defaults'), False))
    def test_listener_cleanup(self):
        self.editor._dispose(); self.assertTrue(all(not callbacks for callbacks in self.settings.listeners.values()))
    def test_organizer_can_close_and_reopen_without_duplicate_state(self):
        dialog = self.editor.dialog
        self.editor._close_organizer(dialog)
        self.assertIsNone(self.editor.dialog); self.assertIsNone(self.editor.tree)
        self.editor._open_organizer()
        self.assertEqual(len(self.editor.store), 5)
    def test_same_handler_instance_not_global_file(self):
        other = Settings(); widget = PanelEditor({}, 'panel-editor', other)
        self.editor._hide_all(); self.assertTrue(other.values['panel-layout'][0]['enabled']); widget._dispose()
    def test_schema_custom_file_and_layout_keys_exist(self):
        schema = json.loads((FILES / 'settings-schema.json').read_text())
        layout = schema[next(iter(schema))]; self.assertEqual(layout['type'], 'layout')
        for page in layout['pages']:
            for section in layout[page]['sections']:
                for key in layout[section]['keys']:
                    self.assertIn(key, schema)
                    if schema[key]['type'] == 'custom': self.assertTrue((FILES / schema[key]['file']).is_file())
        rendered = [key for p in layout['pages'] for s in layout[p]['sections'] for key in layout[s]['keys']]
        self.assertNotIn('panel-layout', rendered); self.assertNotIn('metric-to-add', rendered); self.assertNotIn('language', rendered); self.assertNotIn('language', schema)
        self.assertEqual(layout['panel-editor-section']['title'], 'Metrics')
        self.assertEqual(schema['panel-editor']['description'], '')
        self.assertEqual(schema['refresh-interval']['default'], 5)
    def test_no_section_title_is_left_without_visible_rows(self):
        # A section whose every row depends on one switch must hide as a whole,
        # or an empty title ("Custom thresholds") stays on screen.
        schema = json.loads((FILES / 'settings-schema.json').read_text())
        layout = schema[next(iter(schema))]
        for page in layout['pages']:
            for section in layout[page]['sections']:
                deps = {schema[key].get('dependency') for key in layout[section]['keys']}
                if len(deps) == 1 and None not in deps:
                    self.assertEqual(layout[section].get('dependency'), deps.pop(), section)
        self.assertEqual(layout['alerts-custom-section']['dependency'], 'custom-alert-thresholds')
        self.assertEqual(schema['precision-profile']['default'], 'clean')
        self.assertEqual(schema['panel-layout']['columns'][7]['id'], 'precision')
        self.assertEqual(schema['panel-layout']['columns'][7]['default'], -1)
    def test_host_scrolled_window_enables_vertical_scroll(self):
        host_scroll = Scroll()
        host_scroll.set_policy(gtk.PolicyType.NEVER, gtk.PolicyType.NEVER)
        stack = Widget()
        host_scroll.add(stack)
        stack.add(self.editor)
        self.editor.emit('realize')
        self.assertEqual(host_scroll.policy, (gtk.PolicyType.NEVER, gtk.PolicyType.AUTOMATIC))
        idle_callbacks[-1]()
        self.assertEqual(host_scroll.policy, (gtk.PolicyType.NEVER, gtk.PolicyType.AUTOMATIC))


if __name__ == '__main__':
    unittest.main(verbosity=2)
