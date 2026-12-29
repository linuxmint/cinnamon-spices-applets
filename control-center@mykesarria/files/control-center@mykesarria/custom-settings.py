# SPDX-License-Identifier: GPL-3.0-or-later
import gettext
import os
import re
import stat
from pathlib import Path

from gi.repository import Gtk, GLib, Gio, XApp, Pango
from xapp.SettingsWidgets import SettingsWidget

_ = gettext.translation('control-center@mykesarria',
    localedir=str(Path.home() / '.local/share/locale'), fallback=True).gettext


# Custom buttons run as the desktop user, never through a shell. These checks mirror the
# applet's (src/core/model.ts checkCustomArgv and DesktopService.resolveProgram) so the editor
# refuses what a click would refuse. Nothing here runs the command.
SHELL_WORD = re.compile(r'^(?:\d*[<>]{1,2}(?:&\d*-?)?|&&|\|\|?|;;?|&)$|;$|\$[({A-Za-z_]|`')
TERMINAL_ONLY = {'sudo', 'sudoedit', 'su', 'doas'}
DESKTOP_ID = re.compile(r'[A-Za-z0-9_][A-Za-z0-9_.+-]{0,250}\.desktop')


def is_desktop_id(value):
    return isinstance(value, str) and DESKTOP_ID.fullmatch(value) is not None


def problem_text(problem):
    return {
        'empty': _('Enter a command.'),
        'shell': _("Shell syntax is not supported. Use sh -c '…' for that."),
        'terminal': _('sudo needs a terminal. Use pkexec to ask for a password.'),
        'relative': _('Use a program name, a full path or a path starting with ~/.'),
        'missing': _('Program not found.'),
        'not-executable': _('The file is not an executable program.'),
        'unsafe': _('The file can be changed by other users.'),
        'app-missing': _('Application not installed.'),
    }.get(problem, _('The command could not be read.'))


def _private(info, folder):
    if info.st_uid not in (os.getuid(), 0):
        return False
    return (info.st_mode & 0o022) == 0 or (folder and bool(info.st_mode & stat.S_ISVTX))


def check_command(text, home=None):
    """Return (argv, None) for a command the applet will run, or (None, reason)."""
    home = home or GLib.get_home_dir()
    if not isinstance(text, str) or len(text) > 4096 or '\0' in text:
        return None, problem_text('invalid')
    if not text.strip():
        return None, problem_text('empty')
    try:
        ok, argv = GLib.shell_parse_argv(text)
    except GLib.Error:
        return None, problem_text('invalid')
    if not ok or not argv:
        return None, problem_text('invalid')
    if any(not re.search(r'\s', word) and SHELL_WORD.search(word) for word in argv):
        return None, problem_text('shell')
    argv = [home if word == '~' else home + word[1:] if word.startswith('~/') else word for word in argv]
    program = argv[0]
    if program.rsplit('/', 1)[-1] in TERMINAL_ONLY:
        return None, problem_text('terminal')
    if program.startswith('~') or ('/' in program and not program.startswith('/')):
        return None, problem_text('relative')
    if not program.startswith('/'):
        return (argv, None) if GLib.find_program_in_path(program) else (None, problem_text('missing'))
    # Follow symlinks by hand (at most 8 hops) so the folder of every hop is checked too.
    folders, path = [], program
    try:
        for hop in range(10):
            if hop > 8:
                return None, problem_text('missing')
            folders.append(os.path.dirname(path) or '/')
            if not stat.S_ISLNK(os.lstat(path).st_mode):
                break
            target = os.readlink(path)
            path = target if target.startswith('/') else os.path.join(os.path.dirname(path), target)
        info = os.lstat(path)
    except OSError:
        return None, problem_text('missing')
    if not stat.S_ISREG(info.st_mode) or not os.access(path, os.X_OK):
        return None, problem_text('not-executable')
    try:
        if not _private(info, False) or not all(_private(os.stat(folder), True) for folder in folders):
            return None, problem_text('unsafe')
    except OSError:
        return None, problem_text('unsafe')
    return argv, None


def icon_string(icon):
    if isinstance(icon, Gio.ThemedIcon) and icon.get_names():
        return icon.get_names()[0]
    if isinstance(icon, Gio.FileIcon) and icon.get_file().get_path():
        return icon.get_file().get_path()
    return 'system-run-symbolic'


def pick_application(parent):
    """Let the user pick an installed application; returns a Gio.DesktopAppInfo or None."""
    apps = sorted((app for app in Gio.AppInfo.get_all() if isinstance(app, Gio.DesktopAppInfo)
                   and app.should_show() and is_desktop_id(app.get_id())),
                  key=lambda app: app.get_display_name().casefold())
    dialog = Gtk.Dialog(title=_('Choose application'), transient_for=parent, modal=True)
    dialog.add_button(_('Cancel'), Gtk.ResponseType.CANCEL)
    dialog.add_button(_('Select'), Gtk.ResponseType.OK)
    dialog.set_default_size(420, 480)
    search = Gtk.SearchEntry(margin=8)
    search.get_accessible().set_name(_('Search applications'))
    listbox = Gtk.ListBox(selection_mode=Gtk.SelectionMode.SINGLE, activate_on_single_click=False)
    for app in apps:
        row = Gtk.ListBoxRow()
        row.app = app
        box = Gtk.Box(spacing=8, margin=6)
        image = Gtk.Image.new_from_gicon(app.get_icon() or Gio.ThemedIcon.new('system-run-symbolic'), Gtk.IconSize.LARGE_TOOLBAR)
        box.pack_start(image, False, False, 0)
        box.pack_start(Gtk.Label(label=app.get_display_name(), xalign=0, ellipsize=Pango.EllipsizeMode.END), True, True, 0)
        row.add(box)
        listbox.add(row)
    needle = ['']

    def matches(row):
        return needle[0] in (row.app.get_display_name() + ' ' + row.app.get_id()).casefold()
    listbox.set_filter_func(matches)
    dialog.set_default_response(Gtk.ResponseType.OK)
    dialog.set_response_sensitive(Gtk.ResponseType.OK, False)
    listbox.connect('selected-rows-changed',
                    lambda *_: dialog.set_response_sensitive(Gtk.ResponseType.OK, listbox.get_selected_row() is not None))

    def changed(entry):
        needle[0] = entry.get_text().strip().casefold()
        listbox.invalidate_filter()
        # The choice is always one of the rows on screen, and Enter confirms it.
        row = listbox.get_selected_row()
        if (row and not matches(row)) or (not row and needle[0]):
            listbox.select_row(next((row for row in listbox.get_children() if matches(row)), None))
    search.connect('search-changed', changed)
    search.set_activates_default(True)
    listbox.connect('row-activated', lambda *_: dialog.response(Gtk.ResponseType.OK))
    scroll = Gtk.ScrolledWindow(vexpand=True, hscrollbar_policy=Gtk.PolicyType.NEVER)
    scroll.add(listbox)
    area = dialog.get_content_area()
    area.pack_start(search, False, False, 0)
    area.pack_start(scroll, True, True, 0)
    dialog.show_all()
    chosen = None
    if dialog.run() == Gtk.ResponseType.OK and listbox.get_selected_row():
        chosen = listbox.get_selected_row().app
    dialog.destroy()
    return chosen


class CustomShortcuts(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.settings = settings
        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(10)
        help_text = Gtk.Label(label=_('Add buttons with your own name and icon. They appear after the system buttons. Sliders and session actions stay separate.'),
                              xalign=0, wrap=True, max_width_chars=60)
        help_text.get_style_context().add_class('dim-label')
        self.pack_start(help_text, False, False, 0)
        self.listbox = Gtk.ListBox(selection_mode=Gtk.SelectionMode.NONE)
        self.pack_start(self.listbox, False, False, 0)
        self.add = Gtk.Button(label=_('Add button'), halign=Gtk.Align.START)
        self.add.connect('clicked', lambda *_: self.edit())
        self.pack_start(self.add, False, False, 0)
        settings.listen('custom-shortcuts', self.refresh)
        self.refresh()

    def values(self):
        value = self.settings.get_value('custom-shortcuts')
        return [dict(row) for row in value if isinstance(row, dict) and isinstance(row.get('id'), str)] if isinstance(value, list) else []

    def save(self, rows):
        self.settings.set_value('custom-shortcuts', rows)

    def refresh(self, *args):
        window = self.get_toplevel()
        focused = window.get_focus() if isinstance(window, Gtk.Window) else None
        restore = next(((key, controls.index(focused)) for key, controls in getattr(self, 'controls', {}).items()
                        if focused in controls), None)
        self.controls = {}
        for child in self.listbox.get_children():
            child.destroy()
        rows = self.values()
        if not rows:
            self.listbox.add(Gtk.Label(label=_('No custom buttons yet.'), margin=12))
        for index, item in enumerate(rows):
            content = Gtk.Box(spacing=8, margin=6)
            image = Gtk.Image()
            icon = item.get('icon')
            if isinstance(icon, str) and icon.startswith('/'):
                image.set_from_gicon(Gio.FileIcon.new(Gio.File.new_for_path(icon)), Gtk.IconSize.LARGE_TOOLBAR)
            else:
                image.set_from_icon_name(icon if isinstance(icon, str) and icon else 'system-run-symbolic', Gtk.IconSize.LARGE_TOOLBAR)
            content.pack_start(image, False, False, 0)
            name = str(item.get('name', ''))
            content.pack_start(Gtk.Label(label=name, xalign=0, ellipsize=Pango.EllipsizeMode.END,
                                        max_width_chars=25), True, True, 0)
            visible = Gtk.Switch(active=item.get('enabled') is not False, valign=Gtk.Align.CENTER)
            visible.set_tooltip_text(_('Enable button') + ': ' + name)
            visible.get_accessible().set_name(visible.get_tooltip_text())
            visible.connect('notify::active', self.set_enabled, item['id'])
            content.pack_start(visible, False, False, 0)
            self.controls[item['id']] = [visible]
            for icon_name, title, callback, enabled in [
                ('go-up-symbolic', _('Move up'), lambda *_, i=index: self.move(i, -1), index > 0),
                ('go-down-symbolic', _('Move down'), lambda *_, i=index: self.move(i, 1), index < len(rows)-1),
                ('document-edit-symbolic', _('Edit button'), lambda *_, row=item: self.edit(row), True),
                ('list-remove-symbolic', _('Remove button'), lambda *_, key=item['id']: self.remove(key), True),
            ]:
                button = Gtk.Button.new_from_icon_name(icon_name, Gtk.IconSize.MENU)
                button.set_tooltip_text(title + ': ' + name)
                button.get_accessible().set_name(button.get_tooltip_text())
                button.set_sensitive(enabled)
                button.connect('clicked', callback)
                content.pack_start(button, False, False, 0)
                self.controls[item['id']].append(button)
            self.listbox.add(content)
        self.listbox.show_all()
        if restore:
            controls = self.controls.get(restore[0])
            target = controls[restore[1]] if controls else self.add
            (target if target.get_sensitive() else controls[0]).grab_focus()

    def set_enabled(self, switch, _property, key):
        rows = self.values()
        for row in rows:
            if row['id'] == key:
                row['enabled'] = switch.get_active()
        self.save(rows)

    def move(self, index, offset):
        rows = self.values()
        if not 0 <= index + offset < len(rows):
            return
        rows[index], rows[index + offset] = rows[index + offset], rows[index]
        self.save(rows)

    def remove(self, key):
        self.save([row for row in self.values() if row['id'] != key])

    def edit(self, item=None):
        item = item or {'id': GLib.uuid_string_random(), 'name': '', 'icon': 'system-run-symbolic',
                        'command': '', 'app': '', 'enabled': True}
        state = {'app': item.get('app') if is_desktop_id(item.get('app')) else ''}
        dialog = Gtk.Dialog(title=_('Custom button'), transient_for=self.get_toplevel(), modal=True)
        dialog.add_button(_('Cancel'), Gtk.ResponseType.CANCEL)
        dialog.add_button(_('Save'), Gtk.ResponseType.OK)
        dialog.set_default_size(520, -1)
        dialog.set_default_response(Gtk.ResponseType.OK)
        grid = Gtk.Grid(row_spacing=12, column_spacing=16, margin=20)
        name = Gtk.Entry(text=str(item.get('name', '')), hexpand=True, max_length=160)
        icon = XApp.IconChooserButton()
        icon.set_property('icon', item.get('icon') if isinstance(item.get('icon'), str) else 'system-run-symbolic')
        command = Gtk.Entry(text=str(item.get('command', '')), max_length=4096, hexpand=True)
        command.set_placeholder_text(_('Program with optional arguments, e.g. firefox --private-window'))
        for entry in (name, command):
            entry.set_activates_default(True)
        app_label = Gtk.Label(xalign=0, hexpand=True, ellipsize=Pango.EllipsizeMode.END)
        choose = Gtk.Button(label=_('Choose application…'))
        use_command = Gtk.Button(label=_('Use a command instead'))
        action = Gtk.Box(spacing=8)
        for widget in (command, app_label, choose, use_command):
            action.pack_start(widget, widget in (command, app_label), widget in (command, app_label), 0)
        for index, (title, widget) in enumerate([(_('Name'), name), (_('Icon'), icon), (_('Opens'), action)]):
            grid.attach(Gtk.Label(label=title, xalign=0), 0, index, 1, 1)
            widget.get_accessible().set_name(title)
            grid.attach(widget, 1, index, 1, 1)
        command.get_accessible().set_name(_('Command'))
        choose.get_accessible().set_name(_('Choose application…'))
        use_command.get_accessible().set_name(_('Use a command instead'))
        note = Gtk.Label(label=_('Pick an installed application, or type a program with arguments. '
                                 'It runs as your user, only when clicked, without a shell.'),
                         xalign=0, wrap=True, max_width_chars=55)
        note.get_style_context().add_class('dim-label')
        grid.attach(note, 0, 3, 2, 1)
        error = Gtk.Label(xalign=0, wrap=True, max_width_chars=55)
        error.get_style_context().add_class('error')
        error.get_accessible().set_name(_('Error'))
        grid.attach(error, 0, 4, 2, 1)

        def sync():
            info = Gio.DesktopAppInfo.new(state['app']) if state['app'] else None
            app_label.set_text(info.get_display_name() if info else state['app'])
            for widget, visible in ((command, not state['app']), (app_label, bool(state['app'])), (use_command, bool(state['app']))):
                widget.set_no_show_all(not visible)
                widget.set_visible(visible)

        def on_choose(*_args):
            previous = Gio.DesktopAppInfo.new(state['app']) if state['app'] else None
            app = pick_application(dialog)
            if not app:
                return
            if not name.get_text().strip() or (previous and name.get_text() == previous.get_display_name()):
                name.set_text(app.get_display_name())
            icon.set_property('icon', icon_string(app.get_icon()))
            state['app'] = app.get_id()
            error.set_text('')
            sync()

        def on_use_command(*_args):
            state['app'] = ''
            sync()
            command.grab_focus()
        choose.connect('clicked', on_choose)
        use_command.connect('clicked', on_use_command)
        dialog.get_content_area().add(grid)
        dialog.show_all()
        sync()
        while dialog.run() == Gtk.ResponseType.OK:
            if not name.get_text().strip():
                error.set_text(_('Enter a name.'))
                continue
            if state['app']:
                if not Gio.DesktopAppInfo.new(state['app']):
                    error.set_text(problem_text('app-missing'))
                    continue
                value = {**item, 'name': name.get_text().strip(), 'icon': icon.get_property('icon'),
                         'app': state['app'], 'command': ''}
            else:
                _argv, problem = check_command(command.get_text())
                if problem:
                    error.set_text(problem)
                    continue
                value = {**item, 'name': name.get_text().strip(), 'icon': icon.get_property('icon'),
                         'app': '', 'command': command.get_text()}
            rows = [value if row['id'] == value['id'] else row for row in self.values()]
            if not any(row['id'] == value['id'] for row in rows):
                rows.append(value)
            self.save(rows)
            break
        dialog.destroy()
