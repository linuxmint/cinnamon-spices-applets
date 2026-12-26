#!/usr/bin/python3
"""GTK4 editor and command line bridge for the Cinnamon applet."""
import json
import sys
import os
from pathlib import Path
sys.dont_write_bytecode = True
import store
from store import _

# Listing does not load GTK and does not require the display or session bus.
if len(sys.argv) == 2 and sys.argv[1] == "list":
    print(json.dumps(store.list_notes(), ensure_ascii=True))
    sys.exit(0)

import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gio, GLib, Gtk

if sys.argv[1:] == ["check"]:
    sys.exit(0)


class NoteWindow(Gtk.ApplicationWindow):
    def __init__(self, app, note):
        super().__init__(application=app, title=note["title"], default_width=460, default_height=420)
        self.app, self.id = app, note["id"]
        self.dirty = False
        self.timer = 0
        self.deleted = False
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)
        self.set_child(box)
        header = Gtk.HeaderBar()
        self.set_titlebar(header)
        delete = Gtk.Button.new_from_icon_name("user-trash-symbolic")
        delete.set_tooltip_text(_("Move to trash"))
        delete.connect("clicked", self.confirm_delete)
        header.pack_end(delete)

        self.view = Gtk.TextView(wrap_mode=Gtk.WrapMode.WORD_CHAR,
                                 left_margin=16, right_margin=16,
                                 top_margin=14, bottom_margin=14)
        self.buffer = self.view.get_buffer()
        if hasattr(self.buffer, "set_enable_undo"):
            self.buffer.set_enable_undo(False)
        self.buffer.set_text(note["text"])
        if hasattr(self.buffer, "set_enable_undo"):
            self.buffer.set_enable_undo(True)
        scroll = Gtk.ScrolledWindow(vexpand=True, hexpand=True)
        scroll.set_child(self.view)
        box.append(scroll)
        box.append(Gtk.Separator())
        self.status = Gtk.Label(label=_("Saved automatically"), xalign=0,
                                margin_start=12, margin_end=12, margin_top=7, margin_bottom=7,
                                wrap=True, selectable=True)
        self.status.add_css_class("dim-label")
        box.append(self.status)
        self.buffer.connect("changed", self.changed)
        self.connect("close-request", self.close_request)

        action = Gio.SimpleAction.new("close", None)
        action.connect("activate", lambda *_: self.close())
        self.add_action(action)
        self.view.grab_focus()

    def text(self):
        return self.buffer.get_text(self.buffer.get_start_iter(), self.buffer.get_end_iter(), True)

    def cancel_timer(self):
        if self.timer:
            GLib.source_remove(self.timer)
            self.timer = 0

    def changed(self, *_):
        self.dirty = True
        self.set_title(store.title(self.text())[:160])
        self.status.set_label(_("Saving…"))
        self.cancel_timer()
        self.timer = GLib.timeout_add(300, self.timed_save)

    def timed_save(self):
        self.timer = 0
        if not self.save():
            self.timer = GLib.timeout_add(2000, self.timed_save)
        return GLib.SOURCE_REMOVE

    def save(self):
        if not self.dirty or self.deleted:
            return True
        try:
            store.write(self.id, self.text())
            self.dirty = False
            self.status.set_label(_("Saved automatically"))
            return True
        except (OSError, ValueError) as e:
            self.status.set_label(_("Could not save. Your text remains in the window: %s") % e)
            return False

    def close_request(self, *_):
        self.cancel_timer()
        if not self.save():
            self.timer = GLib.timeout_add(2000, self.timed_save)
            return True
        self.app.notes.pop(self.id, None)
        return False

    def confirm_delete(self, *_):
        dialog = Gtk.MessageDialog(transient_for=self, modal=True,
                                   message_type=Gtk.MessageType.QUESTION,
                                   buttons=Gtk.ButtonsType.NONE,
                                   text=_("Move this note to trash?"),
                                   secondary_text=_("The note remains as a file in the application's trash folder."))
        dialog.add_button(_("Cancel"), Gtk.ResponseType.CANCEL)
        dialog.add_button(_("Move"), Gtk.ResponseType.OK)
        dialog.set_default_response(Gtk.ResponseType.CANCEL)

        def response(d, value):
            d.destroy()
            if value != Gtk.ResponseType.OK:
                return
            self.cancel_timer()
            if not self.save():
                self.timer = GLib.timeout_add(2000, self.timed_save)
                return
            try:
                store.trash(self.id)
            except OSError as e:
                self.status.set_label(_("Could not move note: %s") % e)
                return
            self.deleted = True
            self.close()
        dialog.connect("response", response)
        dialog.present()


class ImportWindow(Gtk.ApplicationWindow):
    def __init__(self, app):
        super().__init__(application=app, title=_("Import Gnote"), default_width=480, default_height=280)
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
        self.folder = base / "gnote"
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12,
                      margin_top=18, margin_bottom=18, margin_start=18, margin_end=18)
        self.set_child(box)
        box.append(Gtk.Label(label=_("Copy existing Gnote notes. Originals are unchanged. Formatting is imported as plain text."), wrap=True, xalign=0))
        self.path_label = Gtk.Label(label=str(self.folder), wrap=True, selectable=True, xalign=0)
        box.append(self.path_label)
        chooser = Gtk.Button(label=_("Choose another folder…"))
        chooser.connect("clicked", self.choose)
        box.append(chooser)
        button = Gtk.Button(label=_("Import"))
        button.add_css_class("suggested-action")
        button.connect("clicked", self.run_import)
        box.append(button)
        self.result = Gtk.Label(wrap=True, selectable=True, xalign=0)
        box.append(self.result)

    def choose(self, *_):
        dialog = Gtk.FileChooserNative.new(_("Choose Gnote folder"), self, Gtk.FileChooserAction.SELECT_FOLDER, _("Choose"), _("Cancel"))
        if self.folder.is_dir():
            dialog.set_current_folder(Gio.File.new_for_path(str(self.folder)))

        def response(d, value):
            if value == Gtk.ResponseType.ACCEPT:
                path = d.get_file().get_path()
                if path:
                    self.folder = Path(path)
                    self.path_label.set_label(path)
            d.destroy()
        dialog.connect("response", response)
        dialog.show()

    def run_import(self, *_):
        try:
            result = store.import_gnote(self.folder)
            msg = _("Imported: %d • Already imported: %d • Errors: %d") % (result["imported"], result["skipped"], len(result["errors"]))
            if result["errors"]:
                msg += "\n" + "\n".join(result["errors"][:8])
            self.result.set_label(msg)
        except (OSError, ValueError) as e:
            self.result.set_label(str(e))


class NotesApp(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="org.example.CinnamonPanelNotes",
                         flags=Gio.ApplicationFlags.HANDLES_COMMAND_LINE)
        self.notes = {}
        self.set_accels_for_action("win.close", ["<Ctrl>w"])

    def do_command_line(self, command):
        args = command.get_arguments()[1:]
        try:
            if args == ["import"]:
                ImportWindow(self).present()
                return 0
            if args == ["new"] or not args:
                note = store.new()
            elif len(args) == 2 and args[0] == "open":
                id_ = store.note_id(args[1])
                if id_ in self.notes:
                    self.notes[id_].present()
                    return 0
                note = store.read(id_)
            else:
                raise ValueError(_("Use new, open ID or import"))
            window = NoteWindow(self, note)
            self.notes[note["id"]] = window
            window.present()
            return 0
        except (OSError, ValueError, KeyError) as e:
            window = Gtk.ApplicationWindow(application=self, title=_("Notes – error"), default_width=420)
            window.set_child(Gtk.Label(label=str(e), wrap=True, margin_top=18, margin_bottom=18, margin_start=18, margin_end=18))
            window.present()
            return 1


if __name__ == "__main__":
    sys.exit(NotesApp().run(sys.argv))
