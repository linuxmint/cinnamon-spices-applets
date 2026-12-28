const Applet = imports.ui.applet;
const Clutter = imports.gi.Clutter;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Pango = imports.gi.Pango;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const St = imports.gi.St;

const Franco = require('./franco');

const UUID = 'franco-arabic@arabybot';
const HOTKEY = 'franco-arabic-open';
const WIDTH = 380;
const CHOICES = 4;

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + '/.local/share/locale');

function _(text) {
    return Gettext.dgettext(UUID, text);
}

class FrancoArabic extends Applet.TextApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this._path = metadata.path;
        this._loading = false;
        this._cancel = new Gio.Cancellable();
        this._chosen = {};      // what the user picked instead of the first reading, by word

        this.set_applet_label('ع');
        this.set_applet_tooltip(_("Franco to Arabic"));

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind('shortcut', 'shortcut', () => this._setShortcut());
        this.settings.bind('primary-too', 'primaryToo');

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this._build(orientation);
        this._setShortcut();
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        this._cancel.cancel();
        Main.keybindingManager.removeHotKey(HOTKEY);
        this.settings.finalize();
    }

    on_orientation_changed(orientation) {
        this.menu.destroy();
        this._build(orientation);
    }

    _setShortcut() {
        Main.keybindingManager.removeHotKey(HOTKEY);
        if (this.shortcut)
            Main.keybindingManager.addHotKey(HOTKEY, this.shortcut, () => this.menu.toggle());
    }

    _build(orientation) {
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        // The Arabic stays on the right in every language; the notes follow the desktop.
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const box = new St.BoxLayout({ vertical: true });
        box.set_style('padding: 12px 16px; spacing: 10px; width: %dpx;'.format(WIDTH));

        this._entry = new St.Entry({ hint_text: _("ezayak ya basha"), can_focus: true, track_hover: true, x_expand: true });
        this._entry.clutter_text.connect('text-changed', () => this._show());
        this._entry.clutter_text.connect('activate', () => this._copy());
        this._entry.set_style('border: 1px solid rgba(128, 128, 128, 0.6); border-radius: 4px; padding: 6px 10px;');
        box.add_child(this._entry);

        this._arabic = new St.Label({ x_expand: true });
        this._arabic.set_style('font-size: 1.5em; text-align: right;');
        this._arabic.clutter_text.line_wrap = true;
        this._arabic.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._arabic.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        box.add_child(this._arabic);

        this._choices = new St.BoxLayout({ x_align: rtl ? Clutter.ActorAlign.START : Clutter.ActorAlign.END });
        this._choices.set_style('spacing: 6px;');
        box.add_child(this._choices);

        this._note = new St.Label({ style_class: 'popup-inactive-menu-item' });
        this._note.set_style(rtl ? 'text-align: right;' : '');
        box.add_child(this._note);

        this.menu.addActor(box);
        this.menu.connect('open-state-changed', (menu, open) => {
            if (open)
                this._opened();
        });
        this._show();
    }

    _opened() {
        this._loadWords();
        this._show();
        global.stage.set_key_focus(this._entry.clutter_text);
        this._entry.clutter_text.set_selection(0, -1);
    }

    // The word list is read the first time the box opens, not at login.
    _loadWords() {
        if (Franco.ready() || this._loading)
            return;
        this._loading = true;
        const file = Gio.File.new_for_path(this._path + '/words.txt');
        file.load_contents_async(this._cancel, (source, result) => {
            this._loading = false;
            try {
                const bytes = source.load_contents_finish(result)[1];
                Franco.load(new TextDecoder().decode(bytes));
                this._show();
            } catch (error) {
                if (!this._cancel.is_cancelled())
                    global.logError(error);
            }
        });
    }

    _parts() {
        const text = this._entry.get_text().trim();
        if (!text || !Franco.ready())
            return [];
        return Franco.parse(text).map(part => (this._chosen[part.source] ? { ...part, text: this._chosen[part.source] } : part));
    }

    _show() {
        const parts = this._parts();
        const arabic = parts.map(part => part.text).join('');
        this._arabic.set_text(arabic);
        this._arabic.visible = arabic !== '';
        this._note.set_text(arabic ? _("Press Enter to copy it.") : _("Write Arabic in Latin letters and digits."));

        // Other readings of the last word.
        this._choices.destroy_all_children();
        const last = parts.filter(part => part.options && part.options.length > 1).pop();
        this._choices.visible = Boolean(last);
        if (!last)
            return;
        for (const option of last.options.filter(item => item.text !== last.text).slice(0, CHOICES)) {
            const button = new St.Button({ label: option.text, style_class: 'popup-menu-item', can_focus: true, reactive: true, track_hover: true });
            button.set_style('border: 1px solid rgba(128, 128, 128, 0.4); border-radius: 4px; padding: 3px 12px;');
            button.connect('clicked', () => {
                this._chosen[last.source] = option.text;
                this._show();
                global.stage.set_key_focus(this._entry.clutter_text);
            });
            // The likeliest one stands next to the Arabic, on the right.
            if (this._choices.get_text_direction() === Clutter.TextDirection.RTL)
                this._choices.add_child(button);
            else
                this._choices.insert_child_at_index(button, 0);
        }
    }

    _copy() {
        const arabic = this._arabic.get_text();
        if (!arabic)
            return;
        const clipboard = St.Clipboard.get_default();
        clipboard.set_text(St.ClipboardType.CLIPBOARD, arabic);
        if (this.primaryToo)
            clipboard.set_text(St.ClipboardType.PRIMARY, arabic);
        this._chosen = {};
        this._entry.set_text('');
        this.menu.close();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new FrancoArabic(metadata, orientation, panelHeight, instanceId);
}
