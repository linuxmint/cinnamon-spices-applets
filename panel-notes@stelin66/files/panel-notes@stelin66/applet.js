/* Original Cinnamon applet. The separate editor uses GTK4. */
const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Util = imports.misc.util;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;

const Gettext = imports.gettext;
const UUID = "panel-notes@stelin66";
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");
function _(text) {
    return Gettext.dgettext(UUID, text);
}

const PAGE = 10;
const PYTHON = "/usr/bin/python3";

class PanelNotes extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this._editor = GLib.build_filenamev([metadata.path, "editor.py"]);
        this._notes = [];
        this._errors = [];
        this._page = 0;
        this._removed = false;
        this._request = 0;
        this._cancellable = new Gio.Cancellable();
        const iconPath = GLib.build_filenamev([metadata.path, "panel-notes-depth.svg"]);
        this.set_applet_icon_path(iconPath);
        this.set_applet_tooltip(_("Panel Notes"));

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.actor.add_style_class_name("panel-notes-menu");

        this._section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._section);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const create = new PopupMenu.PopupMenuItem(_("New note"));
        create.connect("activate", () => this._launch("new"));
        this.menu.addMenuItem(create);

        const searchRow = new PopupMenu.PopupBaseMenuItem({reactive: false, activate: false, hover: false});
        this._entry = new St.Entry({
            hint_text: _("Search notes…"),
            style_class: "panel-notes-search",
            can_focus: true,
            track_hover: true,
            x_expand: true
        });
        this._entry.set_secondary_icon(new St.Icon({icon_name: "system-search-symbolic", icon_size: 16}));
        searchRow.addActor(this._entry, {expand: true});
        this.menu.addMenuItem(searchRow);
        this._entry.clutter_text.connect("text-changed", () => {
            this._page = 0;
            this._render();
        });
        this._entry.clutter_text.set_activatable(true);
        this._entry.clutter_text.connect("activate", () => {
            const results = this._matches();
            if (results.length) this._launch("open", results[this._page * PAGE].id);
        });

        const importItem = new PopupMenu.PopupMenuItem(_("Import Gnote notes…"));
        importItem.connect("activate", () => this._launch("import"));
        this._applet_context_menu.addMenuItem(importItem);

        this.menu.connect("open-state-changed", (_menu, open) => {
            if (open) {
                this._entry.set_text("");
                this._page = 0;
                this._load();
                this._entry.grab_key_focus();
            } else {
                ++this._request;
            }
        });
        this._render();
    }

    _launch(command, id) {
        this.menu.close();
        const args = [PYTHON, "-B", this._editor, command];
        if (id) args.push(id);
        try {
            const check = Gio.Subprocess.new([PYTHON, "-B", this._editor, "check"],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            check.wait_async(this._cancellable, (proc, res) => {
                if (this._removed) return;
                try {
                    proc.wait_finish(res);
                    if (proc.get_successful()) {
                        Util.spawn(args);
                    } else {
                        Main.notifyError(_("Panel Notes"), _("GTK4 and PyGObject are required. Install python3-gi and gir1.2-gtk-4.0 using your package manager."));
                    }
                } catch (e) {
                    Main.notifyError(_("Panel Notes"), String(e));
                }
            });
        } catch (e) {
            Main.notifyError(_("Panel Notes"), String(e));
        }
    }

    _load() {
        const request = ++this._request;
        try {
            const child = Gio.Subprocess.new([PYTHON, "-B", this._editor, "list"],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            child.communicate_utf8_async(null, this._cancellable, (proc, res) => {
                if (this._removed || request !== this._request) return;
                try {
                    const [, stdout, stderr] = proc.communicate_utf8_finish(res);
                    if (!proc.get_successful()) throw new Error(stderr || _("Could not read notes"));
                    const data = JSON.parse(stdout);
                    this._notes = data.notes;
                    this._page = 0;
                    this._errors = data.errors;
                } catch (e) {
                    this._errors = [String(e)];
                    this._notes = [];
                }
                this._render();
            });
        } catch (e) {
            this._errors = [String(e)];
            this._render();
        }
    }

    _matches() {
        const query = this._entry.get_text().trim().toLocaleLowerCase();
        const terms = query.split(/\s+/).filter(Boolean);
        return this._notes.filter(note => {
            const haystack = (note.title + "\n" + note.text).toLocaleLowerCase();
            return terms.every(term => haystack.includes(term));
        });
    }

    _render() {
        this._section.removeAll();
        const matches = this._matches();
        if (!matches.length) {
            this._section.addMenuItem(new PopupMenu.PopupMenuItem(
                this._entry.get_text().trim() ? _("No results") : _("No notes yet"),
                {reactive: false}));
        }
        for (const note of matches.slice(this._page * PAGE, (this._page + 1) * PAGE)) {
            const name = Array.from(note.title).slice(0, 40).join("") +
                (Array.from(note.title).length > 40 ? "…" : "");
            const item = new PopupMenu.PopupMenuItem(name);
            item.connect("activate", () => this._launch("open", note.id));
            this._section.addMenuItem(item);
        }
        if (this._page > 0 || matches.length > (this._page + 1) * PAGE) {
            const paging = new PopupMenu.PopupBaseMenuItem({reactive: false, activate: false, hover: false});
            const controls = new St.BoxLayout({style_class: "panel-notes-pagination"});
            const makeButton = (label, delta, enabled) => {
                const button = new St.Button({label, style_class: "panel-notes-more",
                    can_focus: enabled, reactive: enabled, x_expand: true});
                button.connect("clicked", () => {
                    this._page += delta;
                    this._render();
                });
                controls.add_child(button);
            };
            makeButton(_("‹ Previous"), -1, this._page > 0);
            makeButton(_("Next ›"), 1, matches.length > (this._page + 1) * PAGE);
            paging.addActor(controls);
            this._section.addMenuItem(paging);
        }
        if (this._errors.length) {
            const item = new PopupMenu.PopupMenuItem(_("Some files could not be read – show errors"));
            item.connect("activate", () => Main.notifyError(_("Panel Notes"), this._errors.slice(0, 4).join("\n")));
            this._section.addMenuItem(item);
        }
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    on_orientation_changed(orientation) {
        if (this.menu && typeof this.menu.setArrowSide === "function")
            this.menu.setArrowSide(orientation);
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        this._cancellable.cancel();
        ++this._request;
        this.menuManager.removeMenu(this.menu);
        this.menu.destroy();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new PanelNotes(metadata, orientation, panelHeight, instanceId);
}
