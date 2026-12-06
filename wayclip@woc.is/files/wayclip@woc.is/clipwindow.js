// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 woc.is

// The Wayclip window: a modal overlay drawn by Cinnamon itself (not a client
// window), with one column per selection, or a single column in merge mode.
//
// The applet provides the data and the actions; this module only draws and
// handles input:
//   applet.getWindowModel()
//   applet.windowActivate(entry, colKey)        click: set and close
//   applet.windowAddCodes(entry, colKey)          QR/bar codes of an image
//   applet.windowTransfer(entry, fromKey, toKey) drag to the other column
//   applet.windowDelete(entry, colKey)

const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Pango = imports.gi.Pango;
const Main = imports.ui.main;
const DND = imports.ui.dnd;
const Gettext = imports.gettext;

const UUID = 'wayclip@woc.is';

function _(str) {
    return Gettext.dgettext(UUID, str);
}

const PREVIEW_CHARS = 120;
const THUMB_SIZE = 48;

var previewText = function (text, max = PREVIEW_CHARS) {
    let s = text.length > 4 * max ? text.slice(0, 4 * max) : text;
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > max)
        s = s.slice(0, max - 1) + '…';
    return s;
};

function icon(name, size, style_class = null) {
    return new St.Icon({ icon_name: name, icon_size: size, style_class, y_align: Clutter.ActorAlign.CENTER });
}

function label(text, style_class, expand = false) {
    const l = new St.Label({ text, style_class, x_expand: expand, y_align: Clutter.ActorAlign.CENTER });
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
}

// One clickable, draggable line in a column: a history entry.
class Row {
    constructor(win, col, entry) {
        this._win = win;
        this.colKey = col.key;
        this.entry = entry;
        this.isWayclipRow = true;

        const isCurrent = entry.key === col.current;
        this.actor = new St.Button({
            style_class: 'wayclip-row' + (isCurrent ? ' wayclip-row-current' : ''),
            can_focus: true,
            track_hover: true,
            x_expand: true,
            x_fill: true,
        });
        this.actor._delegate = this;

        const box = new St.BoxLayout({ style_class: 'wayclip-row-box', x_expand: true });
        this.actor.set_child(box);

        // The mark keeps its space when hidden so that texts line up.
        const mark = icon('object-select-symbolic', 16, 'wayclip-current-mark');
        mark.opacity = isCurrent ? 255 : 0;
        box.add_child(mark);

        if (entry.kind === 'image') {
            box.add_child(new St.Icon({ gicon: Gio.BytesIcon.new(entry.bytes), icon_size: THUMB_SIZE }));
            box.add_child(label(entry.width ? _('Image %d×%d').format(entry.width, entry.height) : _('Image'),
                'wayclip-row-label', true));
        } else {
            box.add_child(label(previewText(entry.text), 'wayclip-row-label', true));
        }

        // Also what the other selection holds right now.
        if (col.other !== null && entry.key === col.other)
            box.add_child(icon(col.otherIcon, 14, 'wayclip-other-mark'));

        // The image holds QR/bar codes: the button adds their text.
        this.hasCodes = col.qrEnabled && entry.kind === 'image' && Array.isArray(entry.qr) && entry.qr.length > 0;
        if (this.hasCodes) {
            const n = entry.qr.length;
            box.add_child(this._button('wayclip-qr-symbolic', 14, 'wayclip-qr-button',
                () => this._win.addCodes(this),
                n > 1 ? `${n}` : null));
        }

        box.add_child(this._button('window-close-symbolic', 12, 'wayclip-delete',
            () => this._win.deleteRow(this)));

        this.actor.connect('clicked', () => this._win.activateRow(this));
        this.actor.connect('key-focus-in', () => this._win.rowFocused(this));

        if (!win.merged) {
            this._draggable = DND.makeDraggable(this.actor, { restoreOnSuccess: false });
            this._draggable.connect('drag-end', () => this._win.clearDropHighlight());
        }
    }

    // A small button inside the row. It handles its own press, so it neither
    // starts a drag nor activates the row.
    _button(iconName, size, styleClass, onClick, badge = null) {
        let child = icon(iconName, size);
        if (badge !== null) {
            child = new St.BoxLayout({ style: 'spacing: 2px;' });
            child.add_child(icon(iconName, size));
            child.add_child(label(badge, 'wayclip-badge'));
        }
        const button = new St.Button({ style_class: styleClass, can_focus: false, child });
        // St.Bin shadows the y-align property with its own (St.Align, for
        // its child); the actor's own alignment in the row is Clutter's.
        Clutter.Actor.prototype.set_y_align.call(button, Clutter.ActorAlign.CENTER);
        button.connect('clicked', onClick);
        return button;
    }

    // DND source protocol
    getDragActor() {
        const box = new St.BoxLayout({ style_class: 'wayclip-drag' });
        if (this.entry.kind === 'image') {
            box.add_child(new St.Icon({ gicon: Gio.BytesIcon.new(this.entry.bytes), icon_size: THUMB_SIZE }));
        } else {
            box.add_child(label(previewText(this.entry.text, 50), null));
        }
        return box;
    }

    getDragActorSource() {
        return this.actor;
    }
}

// DND target protocol, on a whole column.
class ColumnDropTarget {
    constructor(win, key, actor) {
        this._win = win;
        this.key = key;
        this.actor = actor;
    }

    _accepts(source) {
        return source && source.isWayclipRow && source.colKey !== this.key;
    }

    handleDragOver(source) {
        if (!this._accepts(source))
            return DND.DragMotionResult.NO_DROP;
        this._win.setDropHighlight(this.actor);
        return this._win.dragMoves ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.COPY_DROP;
    }

    handleDragOut() {
        this._win.clearDropHighlight();
    }

    acceptDrop(source) {
        this._win.clearDropHighlight();
        if (!this._accepts(source))
            return false;
        this._win.transfer(source, this.key);
        return true;
    }
}

var ClipWindow = class ClipWindow {
    constructor(applet) {
        this._applet = applet;
        this._backdrop = null;
        this._refreshId = 0;
        this._dropActor = null;
        this.merged = false;
        this.dragMoves = false;
    }

    get isOpen() {
        return this._backdrop !== null;
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this.isOpen)
            return;

        this._backdrop = new St.Widget({
            style_class: 'wayclip-backdrop',
            reactive: true,
            x: 0, y: 0,
            width: global.stage.width,
            height: global.stage.height,
        });
        this._dialog = new St.BoxLayout({ style_class: 'wayclip-dialog', vertical: true, reactive: true });
        this._backdrop.add_child(this._dialog);
        Main.uiGroup.add_actor(this._backdrop);

        if (!Main.pushModal(this._backdrop, global.get_current_time(), undefined, undefined, () => this.close())) {
            this._backdrop.destroy();
            this._backdrop = null;
            return;
        }
        this._backdrop.connect('captured-event', this._onCapturedEvent.bind(this));
        this._backdrop.connect('button-press-event', (actor, event) => {
            if (event.get_source() === this._backdrop) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        const monitor = Main.layoutManager.currentMonitor;
        const width = Math.round(Math.min(1100, monitor.width * 0.8));
        const height = Math.round(Math.min(720, monitor.height * 0.75));
        this._dialog.set_size(width, height);
        this._dialog.set_position(monitor.x + Math.round((monitor.width - width) / 2),
                                  monitor.y + Math.round((monitor.height - height) / 2));

        this._focus = { col: 0, row: 0 };
        this._build();
    }

    close() {
        if (!this.isOpen)
            return;
        if (this._refreshId) {
            GLib.source_remove(this._refreshId);
            this._refreshId = 0;
        }
        const backdrop = this._backdrop;
        this._backdrop = null;
        this._dropActor = null;
        this._columns = [];
        Main.popModal(backdrop);
        backdrop.destroy();
    }

    // The data changed (new capture, drop): redraw once things settle. Never
    // synchronously, because this may run inside a DND or click handler of a
    // row that the redraw destroys.
    refresh() {
        if (!this.isOpen || this._refreshId)
            return;
        // During a drag (or its snap-back animation) wait with a plain timer;
        // an idle re-armed at default priority would starve the frame clock.
        const run = () => {
            this._refreshId = 0;
            if (!this.isOpen)
                return GLib.SOURCE_REMOVE;
            if (DND.isDragging())
                this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, run);
            else
                this._build();
            return GLib.SOURCE_REMOVE;
        };
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, run);
    }

    // ---- building ----------------------------------------------------------

    _build() {
        const model = this._applet.getWindowModel();
        this.merged = model.merged;
        this.dragMoves = model.dragMoves;
        this._dialog.destroy_all_children();
        this._columns = [];

        const top = new St.BoxLayout({ style_class: 'wayclip-top', x_expand: true });
        const header = new St.BoxLayout({ style_class: 'wayclip-header', vertical: true, x_expand: true });
        top.add_child(header);
        const titleBox = new St.BoxLayout({ style_class: 'wayclip-title-box' });
        titleBox.add_child(icon('wayclip-symbolic', 18, 'wayclip-title-icon'));
        titleBox.add_child(label('Wayclip', 'wayclip-title'));
        titleBox.add_child(label('woc.is', 'wayclip-brand'));
        header.add_child(titleBox);
        const hints = [_('Click: set and close')];
        if (!model.merged)
            hints.push(model.dragMoves ? _('Drag: move to the other clipboard') : _('Drag: copy to the other clipboard'));
        if (model.columns[0].qrEnabled)
            hints.push(_('Q: add codes from the image'));
        hints.push(_('Del: delete'), _('Esc: close'));
        header.add_child(label(hints.join(' · '), 'wayclip-hint'));

        const settings = new St.Button({
            style_class: 'wayclip-settings-button',
            can_focus: false,
            child: icon('preferences-system-symbolic', 16),
        });
        Clutter.Actor.prototype.set_y_align.call(settings, Clutter.ActorAlign.START);
        settings.connect('clicked', () => {
            this.close();
            this._applet.configureApplet();
        });
        top.add_child(settings);
        this._dialog.add_child(top);

        const columnsBox = new St.BoxLayout({ style_class: 'wayclip-columns', x_expand: true, y_expand: true });
        columnsBox.layout_manager.homogeneous = true;    // equal column widths
        this._dialog.add_child(columnsBox);

        for (const col of model.columns)
            columnsBox.add_child(this._buildColumn(col));

        // Restore the keyboard position as far as it still exists.
        this._focus.col = Math.min(this._focus.col, this._columns.length - 1);
        this._focusRow(this._focus.col, this._focus.row, false);
    }

    _buildColumn(col) {
        const actor = new St.BoxLayout({ style_class: 'wayclip-column', vertical: true,
                                         x_expand: true, y_expand: true, reactive: true });
        if (!this.merged)
            actor._delegate = new ColumnDropTarget(this, col.key, actor);

        const head = new St.BoxLayout({ style_class: 'wayclip-column-head' });
        head.add_child(icon(col.icon, 16));
        head.add_child(label(col.title, 'wayclip-column-title'));
        actor.add_child(head);
        actor.add_child(label(col.tracked ? col.subtitle : _('%s · tracking off').format(col.subtitle), 'wayclip-column-sub'));

        const scroll = new St.ScrollView({
            style_class: 'wayclip-scroll vfade',
            // Drawn over the rows' right padding instead of reserving a strip.
            overlay_scrollbars: true,
            x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        const list = new St.BoxLayout({ style_class: 'wayclip-list', vertical: true, x_expand: true });
        scroll.add_actor(list);
        actor.add_child(scroll);

        const rows = [];
        for (const entry of col.entries) {
            const row = new Row(this, col, entry);
            list.add_child(row.actor);
            rows.push(row);
        }
        if (rows.length === 0)
            list.add_child(label(col.tracked ? _('Nothing yet') : _('Empty'), 'wayclip-empty'));

        this._columns.push({ key: col.key, actor, scroll, rows });
        return actor;
    }

    // ---- actions -----------------------------------------------------------

    activateRow(row) {
        this._applet.windowActivate(row.entry, row.colKey);
        this.close();
    }

    deleteRow(row) {
        this._applet.windowDelete(row.entry, row.colKey);
        this.refresh();
    }

    // The codes go on top of the row's own column; the window stays open.
    addCodes(row) {
        if (!row.hasCodes)
            return;
        this._focus.row = 0;
        this._applet.windowAddCodes(row.entry, row.colKey);
        this.refresh();
    }

    transfer(row, toKey) {
        // The focus follows the item into the target column.
        const idx = this._columns.findIndex(c => c.key === toKey);
        if (idx >= 0)
            this._focus = { col: idx, row: 0 };
        this._applet.windowTransfer(row.entry, row.colKey, toKey);
        this.refresh();
    }

    setDropHighlight(actor) {
        if (this._dropActor === actor)
            return;
        this.clearDropHighlight();
        this._dropActor = actor;
        actor.add_style_class_name('wayclip-column-drop');
    }

    clearDropHighlight() {
        if (this._dropActor) {
            this._dropActor.remove_style_class_name('wayclip-column-drop');
            this._dropActor = null;
        }
    }

    // ---- keyboard ----------------------------------------------------------

    rowFocused(row) {
        for (let c = 0; c < this._columns.length; c++) {
            const r = this._columns[c].rows.indexOf(row);
            if (r >= 0) {
                this._focus = { col: c, row: r };
                return;
            }
        }
    }

    _focusRow(c, r, scroll = true) {
        const column = this._columns[c];
        if (!column)
            return;
        if (column.rows.length === 0) {
            this._focus = { col: c, row: 0 };
            // Keep keys working on an empty column.
            this._dialog.grab_key_focus();
            return;
        }
        r = Math.max(0, Math.min(r, column.rows.length - 1));
        this._focus = { col: c, row: r };
        const row = column.rows[r];
        row.actor.grab_key_focus();
        if (scroll)
            this._scrollTo(column.scroll, row.actor);
    }

    _scrollTo(scroll, actor) {
        const adj = scroll.get_vscroll_bar().get_adjustment();
        const box = actor.get_allocation_box();
        const [top, bottom] = [box.y1, box.y2];
        if (top < adj.value)
            adj.value = top;
        else if (bottom > adj.value + adj.page_size)
            adj.value = bottom - adj.page_size;
    }

    _currentRow() {
        const column = this._columns[this._focus.col];
        return column ? column.rows[this._focus.row] || null : null;
    }

    _onCapturedEvent(actor, event) {
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;

        const { col, row } = this._focus;
        const ncols = this._columns.length;
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
            this._focusRow(col, row - 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
            this._focusRow(col, row + 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Page_Up:
            this._focusRow(col, row - 8);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Page_Down:
            this._focusRow(col, row + 8);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Home:
            this._focusRow(col, 0);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_End:
            this._focusRow(col, Number.MAX_SAFE_INTEGER);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Left:
        case Clutter.KEY_Right:
        case Clutter.KEY_Tab:
        case Clutter.KEY_ISO_Left_Tab:
            if (ncols > 1)
                this._focusRow((col + 1) % ncols, row);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_space: {
            const r = this._currentRow();
            if (r)
                this.activateRow(r);
            return Clutter.EVENT_STOP;
        }
        case Clutter.KEY_q:
        case Clutter.KEY_Q: {
            const r = this._currentRow();
            if (r)
                this.addCodes(r);
            return Clutter.EVENT_STOP;
        }
        case Clutter.KEY_Delete:
        case Clutter.KEY_KP_Delete:
        case Clutter.KEY_BackSpace: {
            const r = this._currentRow();
            if (r)
                this.deleteRow(r);
            return Clutter.EVENT_STOP;
        }
        }
        return Clutter.EVENT_PROPAGATE;
    }
};
