const St        = imports.gi.St;
const Gio       = imports.gi.Gio;
const GLib      = imports.gi.GLib;
const Pango     = imports.gi.Pango;
const Clutter   = imports.gi.Clutter;
const PopupMenu = imports.ui.popupMenu;

const _         = require('./__init__')._;

// GPaste.ItemKind values (TEXT = 1, URIS = 2, IMAGE = 3, PASSWORD = 4)
const KIND_IMAGE    = 3;
const KIND_PASSWORD = 4;

// Longest text that can be pinned (pinned texts are kept in the applet's settings file)
const MAX_PIN_LENGTH = 65536;

// ------------------------------------------------------------------------------------------------------

/*
 * One row of the menu: a history item or a pinned text.
 *
 * Rows are kept in a pool and bound to new content with setEntry(), so refreshing the menu does
 * not rebuild any actor.
 */
class GPasteHistoryItem extends PopupMenu.PopupBaseMenuItem {
    _init(applet, pinnedRow) {
        super._init({ style_class: 'gpaste-history-item' });

        this._applet    = applet;
        this._pinnedRow = !!pinnedRow;
        this._entry     = null;
        this._uuid      = null;

        //
        // Image preview and label

        this._content = new St.BoxLayout({ style_class: 'gpaste-history-item-content', x_expand: true });

        this._thumb = new St.Icon({ style_class: 'gpaste-history-item-thumb', visible: false });
        this._content.add_actor(this._thumb);

        this.label = new St.Label({ text: '', y_align: Clutter.ActorAlign.CENTER, x_expand: true });
        this.label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._content.add_actor(this.label);
        this.actor.label_actor = this.label;

        this.addActor(this._content, { expand: true });

        //
        // Pin and delete buttons

        this._buttons = new St.BoxLayout({ style_class: 'gpaste-history-item-buttons' });

        this._pinIcon = new St.Icon({
            icon_name:   'xsi-pin-symbolic',
            icon_type:   St.IconType.SYMBOLIC,
            style_class: 'popup-menu-icon'
        });
        this.pinButton = new St.Button({
            child:       this._pinIcon,
            style_class: 'gpaste-history-item-button gpaste-pin-button',
            can_focus:   false
        });
        this.pinButton.connect('clicked', () => this.togglePin());
        this.pinButton.connect('notify::hover', () => this._updatePinOpacity());
        this.actor.connect('notify::hover', () => this._updatePinOpacity());
        this._buttons.add_actor(this.pinButton);

        const iconDelete = new St.Icon({
            icon_name:   'xsi-edit-delete-symbolic',
            icon_type:   St.IconType.SYMBOLIC,
            style_class: 'popup-menu-icon'
        });
        this.deleteButton = new St.Button({
            child:       iconDelete,
            style_class: 'gpaste-history-item-button',
            can_focus:   false
        });
        this.deleteButton.connect('clicked', () => this.remove());
        if (!this._pinnedRow) {
            this._buttons.add_actor(this.deleteButton);
        }

        this.addActor(this._buttons, { expand: false, span: -1, align: St.Align.END });

        // Follow the keyboard focus (a row under the pointer is already in view)
        this.actor.connect('key-focus-in', () => {
            if (!this.actor.hover) {
                this._applet.scrollToItem(this);
            }
        });
    }

    /*
     * Show the given entry ({ uuid, value }) or hide the row (entry == null).
     * "words" are the lower-case search words to highlight.
     */
    setEntry(entry, words, isCurrent) {
        this._entry = entry;
        this._uuid  = entry ? entry.uuid : null;

        // A row may come back from the delete animation
        if (this._collapsed) {
            this._collapsed = false;
            this.actor.remove_all_transitions();
            this.actor.set_height(-1);
            this.actor.opacity = 255;
        }

        if (!entry) {
            this.actor.hide();
            return;
        }

        const info = this._applet.getItemInfo(entry);
        const isImage = info && info.kind == KIND_IMAGE;
        const canPin  = !(info && (info.kind == KIND_IMAGE || info.kind == KIND_PASSWORD)) &&
                        entry.value.length <= MAX_PIN_LENGTH;

        // Label
        const text = isImage ? describeImage(entry.value) : oneLine(entry.value, this._applet.textLength);
        this.label.clutter_text.set_markup(highlight(text, words));

        // Image preview
        if (isImage && info.path && this._applet.showImagePreviews) {
            this._thumb.gicon     = new Gio.FileIcon({ file: Gio.File.new_for_path(info.path) });
            this._thumb.icon_size = this._applet.imagePreviewSize;
            this._thumb.show();
        } else {
            this._thumb.hide();
            this._thumb.gicon = null;
        }

        // Pin state
        const pinned = this._pinnedRow || this._applet.isPinned(entry.value);
        this.pinButton.visible = canPin && this._applet.showPinned;
        this.pinButton.change_style_pseudo_class('checked', pinned);
        this._pinIcon.icon_name = pinned ? 'xsi-unpin-symbolic' : 'xsi-pin-symbolic';
        this._pinned = pinned;
        this._updatePinOpacity();

        if (isCurrent) {
            this.actor.add_style_class_name('gpaste-current');
        } else {
            this.actor.remove_style_class_name('gpaste-current');
        }

        this.actor.show();
    }

    /*
     * The pin button is faint until the row is hovered, and full when pinned
     */
    _updatePinOpacity() {
        this.pinButton.opacity = (this._pinned || this.actor.hover || this.pinButton.hover) ? 255 : 90;
    }

    get entry() {
        return this._entry;
    }

    /*
     * Pin or unpin this row's text
     */
    togglePin() {
        if (!this._entry || !this.pinButton.visible) {
            return;
        }
        this._applet.togglePin(this._entry.value);
    }

    /*
     * Remove history item (pinned rows are unpinned instead)
     */
    remove() {
        if (!this._entry) {
            return;
        }
        if (this._pinnedRow) {
            this.togglePin();
            return;
        }

        const uuid = this._uuid;
        this._collapsed = true;
        this._applet.collapse(this.actor, () => {
            this._applet.client.delete(uuid, null);
        });
    }

    //
    // Overrides
    // ---------------------------------------------------------------------------------

    _onKeyPressEvent(actor, event) {
        const symbol = event.get_key_symbol();
        const state  = event.get_state();
        const ctrl   = (state & Clutter.ModifierType.CONTROL_MASK) != 0;

        if (symbol == Clutter.KEY_space || symbol == Clutter.KEY_Return || symbol == Clutter.KEY_KP_Enter) {
            this.activate(event);
            return true;
        } else if (symbol == Clutter.KEY_Delete || symbol == Clutter.KEY_BackSpace) {
            this.remove();
            return true;
        } else if (ctrl && (symbol == Clutter.KEY_p || symbol == Clutter.KEY_P)) {
            this.togglePin();
            return true;
        }

        return this._applet.onRowKeyPress(this, event);
    }

    /*
     * Select history item
     */
    activate(event) {
        if (!this._entry) {
            return;
        }
        this._applet.activateEntry(this._entry, this._pinnedRow);
    }
}

//
// Helpers
// ------------------------------------------------------------------------------------------------------

/*
 * Text shown in a row: one line, whitespace runs folded, cut to GPaste's element size
 */
function oneLine(value, maxLength) {
    let text = value.replace(/\s+/g, ' ').trim();
    if (maxLength > 0 && text.length > maxLength) {
        text = text.substring(0, maxLength);
    }
    return text;
}

/*
 * "[Image, 640 x 400 (12/06/26 17:51:52)]" -> "Image · 640 × 400 · 12/06/26 17:51:52"
 */
function describeImage(value) {
    const m = /^\[[^,\]]*,\s*(\d+)\s*x\s*(\d+)\s*(?:\((.*)\))?\]$/.exec(value);
    if (!m) {
        return value;
    }
    let text = _("Image") + " · " + m[1] + " × " + m[2];
    if (m[3]) {
        text += " · " + m[3];
    }
    return text;
}

/*
 * Pango markup for the text, with every occurrence of the search words underlined in bold
 */
function highlight(text, words) {
    if (!words || words.length == 0) {
        return GLib.markup_escape_text(text, -1);
    }

    // Mark the matched characters
    const lower = text.toLowerCase();
    const marks = new Uint8Array(text.length);
    for (const word of words) {
        let from = 0, at;
        while (word.length > 0 && (at = lower.indexOf(word, from)) != -1) {
            marks.fill(1, at, at + word.length);
            from = at + word.length;
        }
    }

    let markup = '', start = 0;
    for (let i = 1; i <= text.length; ++i) {
        if (i == text.length || marks[i] != marks[start]) {
            const part = GLib.markup_escape_text(text.substring(start, i), -1);
            markup += marks[start] ? '<u><b>' + part + '</b></u>' : part;
            start = i;
        }
    }
    return markup;
}
