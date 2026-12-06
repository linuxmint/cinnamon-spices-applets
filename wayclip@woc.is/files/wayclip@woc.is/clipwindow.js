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
//
// A text entry whose preview does not show all of it, or an image larger than
// its thumbnail, gets an eye button (and the V key) that opens the whole text
// in a scrollable viewer on top, or the image as large as the screen allows.

const Clutter = imports.gi.Clutter;
const Cogl = imports.gi.Cogl;
const GdkPixbuf = imports.gi.GdkPixbuf;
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
// The viewer lays text out synchronously in the Cinnamon process: show at
// most this much of a large entry.
const VIEW_CHARS = 100000;
const SCROLL_STEP = 40;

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

// ---- images ---------------------------------------------------------------
//
// Images are decoded here, off the main thread, rather than through a GIcon:
// St.TextureCache loads a GIcon into a square and stretches anything that is
// not square.

function scaleFactor() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

// Decode the PNG of an entry asynchronously, at most maxW × maxH pixels with
// its aspect kept, never scaled up. cb(pixbuf), or cb(null) on failure; not
// called once the cancellable is cancelled.
function loadPixbuf(entry, maxW, maxH, cancellable, cb) {
    const stream = Gio.MemoryInputStream.new_from_bytes(entry.bytes);
    const done = (src, res) => {
        let pix = null;
        try {
            pix = GdkPixbuf.Pixbuf.new_from_stream_finish(res);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                global.logError(`wayclip: image: ${e.message}`);
        }
        stream.close(null);
        if (cancellable.is_cancelled())
            return;
        // Size not known beforehand: scale it now.
        if (pix && (pix.width > maxW || pix.height > maxH)) {
            const f = Math.min(maxW / pix.width, maxH / pix.height);
            pix = pix.scale_simple(Math.max(1, Math.round(pix.width * f)),
                                   Math.max(1, Math.round(pix.height * f)), GdkPixbuf.InterpType.BILINEAR);
        }
        cb(pix);
    };
    const w = entry.width, h = entry.height;
    if (w > 0 && h > 0) {
        const f = Math.min(1, maxW / w, maxH / h);
        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, Math.max(1, Math.round(w * f)),
            Math.max(1, Math.round(h * f)), true, cancellable, done);
    } else {
        GdkPixbuf.Pixbuf.new_from_stream_async(stream, cancellable, done);
    }
}

function imageContent(pix) {
    const content = St.ImageContent.new_with_preferred_size(pix.width, pix.height);
    content.set_bytes(pix.read_pixel_bytes(),
        pix.has_alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
        pix.width, pix.height, pix.rowstride);
    return content;
}

// An actor that shows the image of an entry once it is decoded. The decoding
// stops when the actor is destroyed first.
function imageActor(entry, width, height, onLoaded = null) {
    const actor = new Clutter.Actor({ width, height });
    const cancellable = new Gio.Cancellable();
    actor.connect('destroy', () => cancellable.cancel());
    const scale = scaleFactor();
    loadPixbuf(entry, Math.round(width * scale), Math.round(height * scale), cancellable, pix => {
        if (!pix)
            return;
        const content = imageContent(pix);
        actor.content = content;
        if (onLoaded)
            onLoaded(content, pix.width / scale, pix.height / scale);
    });
    return actor;
}

// Thumbnails are decoded once per entry and kept with it.
const thumbnails = new WeakMap();

function thumbnail(entry) {
    const slot = new St.Widget({ width: THUMB_SIZE, height: THUMB_SIZE, y_align: Clutter.ActorAlign.CENTER });
    const place = (image, w, h) => {
        image.set_size(w, h);
        image.set_position(Math.floor((THUMB_SIZE - w) / 2), Math.floor((THUMB_SIZE - h) / 2));
    };
    const scale = scaleFactor();
    const cached = thumbnails.get(entry);
    if (cached && cached.scale === scale) {
        const image = new Clutter.Actor({ content: cached.content });
        place(image, cached.width, cached.height);
        slot.add_child(image);
    } else {
        const image = imageActor(entry, THUMB_SIZE, THUMB_SIZE, (content, width, height) => {
            thumbnails.set(entry, { scale, content, width, height });
            place(image, width, height);
        });
        slot.add_child(image);
    }
    return slot;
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
            box.add_child(thumbnail(entry));
            box.add_child(label(entry.width ? _('Image %d×%d').format(entry.width, entry.height) : _('Image'),
                'wayclip-row-label', true));
        } else {
            this._text = label(previewText(entry.text), 'wayclip-row-label', true);
            box.add_child(this._text);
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

        if (entry.kind === 'image') {
            this._viewButton = this._button('wayclip-view-symbolic', 14, 'wayclip-view-button',
                () => this._win.showViewer(this));
            box.add_child(this._viewButton);
            this._setViewable(!entry.width || Math.max(entry.width, entry.height) > THUMB_SIZE);
        } else if (entry.kind === 'text') {
            this._viewButton = this._button('wayclip-view-symbolic', 14, 'wayclip-view-button',
                () => this._win.showViewer(this));
            box.add_child(this._viewButton);
            this._setViewable(previewText(entry.text) !== entry.text.trim());
            // A short line can still be cut off by the column width. Check
            // after the layout pass: changing actors inside it upsets Clutter.
            if (!this.viewable) {
                let pending = 0;
                const ct = this._text.clutter_text;
                ct.connect('notify::allocation', () => {
                    if (pending)
                        return;
                    pending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        pending = 0;
                        const layout = ct.get_layout();
                        this._setViewable(layout !== null && layout.is_ellipsized());
                        return GLib.SOURCE_REMOVE;
                    });
                });
                ct.connect('destroy', () => {
                    if (pending)
                        GLib.source_remove(pending);
                    pending = 0;
                });
            }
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

    // The eye keeps its space when hidden, so that toggling it does not
    // change the label width it depends on.
    _setViewable(viewable) {
        if (this.viewable === viewable)
            return;
        this.viewable = viewable;
        this._viewButton.opacity = viewable ? 255 : 0;
        this._viewButton.reactive = viewable;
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
            box.add_child(thumbnail(this.entry));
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
        this._viewer = null;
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
        this._viewer = null;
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
        hints.push(_('V: show in full'), _('Del: delete'), _('Esc: close'));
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

    // ---- viewer ------------------------------------------------------------

    // The whole text of an entry, over the window. A child of the backdrop,
    // not of the dialog, so that a redraw of the lists keeps it.
    showViewer(row) {
        const kind = row.entry.kind;
        if (!this.isOpen || this._viewer || (kind !== 'text' && kind !== 'image'))
            return;
        const monitor = Main.layoutManager.currentMonitor;

        const scrim = new St.Widget({
            style_class: 'wayclip-viewer-scrim',
            reactive: true,
            x: 0, y: 0,
            width: global.stage.width,
            height: global.stage.height,
        });
        scrim.connect('button-press-event', (actor, event) => {
            if (event.get_source() === scrim)
                this.closeViewer();
            return Clutter.EVENT_STOP;
        });

        const box = new St.BoxLayout({ style_class: 'wayclip-viewer', vertical: true, reactive: true });
        scrim.add_child(box);

        const top = new St.BoxLayout({ style_class: 'wayclip-top', x_expand: true });
        const header = new St.BoxLayout({ style_class: 'wayclip-header', vertical: true, x_expand: true });
        const titleBox = new St.BoxLayout({ style_class: 'wayclip-title-box' });
        titleBox.add_child(icon('wayclip-view-symbolic', 18, 'wayclip-title-icon'));
        const titleLabel = label(_('Whole text'), 'wayclip-title');
        titleBox.add_child(titleLabel);
        header.add_child(titleBox);
        header.add_child(label([_('Enter: set and close'), _('Esc: back')].join(' · '), 'wayclip-hint'));
        top.add_child(header);

        const use = new St.Button({
            style_class: 'wayclip-viewer-use',
            can_focus: false,
            label: _('Set and close'),
        });
        Clutter.Actor.prototype.set_y_align.call(use, Clutter.ActorAlign.START);
        use.connect('clicked', () => this.activateRow(row));
        top.add_child(use);

        const closeButton = new St.Button({
            style_class: 'wayclip-settings-button',
            can_focus: false,
            child: icon('window-close-symbolic', 16),
        });
        Clutter.Actor.prototype.set_y_align.call(closeButton, Clutter.ActorAlign.START);
        closeButton.connect('clicked', () => this.closeViewer());
        top.add_child(closeButton);
        box.add_child(top);

        if (kind === 'image') {
            this._fillImageViewer(box, titleLabel, row.entry, monitor);
            this._backdrop.add_child(scrim);
            // Sized by its content: place it once it is on the stage and
            // has its style.
            const [, width] = box.get_preferred_width(-1);
            const [, height] = box.get_preferred_height(width);
            box.set_position(monitor.x + Math.round((monitor.width - width) / 2),
                             monitor.y + Math.round((monitor.height - height) / 2));
            this._viewer = { actor: scrim, scroll: null, row };
            this.rowFocused(row);
            return;
        }

        const text = row.entry.text;
        if (text.length > VIEW_CHARS) {
            box.add_child(label(_('Showing the first %s of %s characters.')
                .format(VIEW_CHARS.toLocaleString(), text.length.toLocaleString()), 'wayclip-viewer-note'));
        }

        const scroll = new St.ScrollView({
            style_class: 'wayclip-viewer-scroll',
            x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        const content = new St.BoxLayout({ vertical: true, x_expand: true });
        const body = new St.Label({
            text: text.length > VIEW_CHARS ? text.slice(0, VIEW_CHARS) : text,
            style_class: 'wayclip-viewer-text',
            x_expand: true,
        });
        body.clutter_text.line_wrap = true;
        body.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        body.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        content.add_child(body);
        scroll.add_actor(content);
        box.add_child(scroll);

        const width = Math.round(Math.min(1100, monitor.width * 0.8));
        const height = Math.round(monitor.height * 0.85);
        box.set_size(width, height);
        box.set_position(monitor.x + Math.round((monitor.width - width) / 2),
                         monitor.y + Math.round((monitor.height - height) / 2));

        this._backdrop.add_child(scrim);
        this._viewer = { actor: scrim, scroll, row };
        this.rowFocused(row);
    }

    // The image at its own size, or scaled down to fit the monitor (never
    // up). Its size is known before it is decoded, so the box is placed at
    // once and the image appears in it when ready.
    _fillImageViewer(box, titleLabel, entry, monitor) {
        const maxW = Math.round(monitor.width * 0.9) - 50;
        const maxH = Math.round(monitor.height * 0.85) - 140;
        const w = entry.width, h = entry.height;
        let actor;
        if (w > 0 && h > 0) {
            titleLabel.text = _('Image %d×%d').format(w, h);
            // Logical pixels per image pixel: 1:1 on the screen at most.
            const full = 1 / scaleFactor();
            const f = Math.min(full, maxW / w, maxH / h);
            if (f < full)
                box.add_child(label(_('Scaled down to fit the screen.'), 'wayclip-viewer-note'));
            actor = imageActor(entry, Math.max(1, Math.round(w * f)), Math.max(1, Math.round(h * f)));
        } else {
            // Size unknown: a square that the image is centred in.
            titleLabel.text = _('Image');
            const side = Math.min(maxW, maxH, 512);
            actor = imageActor(entry, side, side);
            actor.content_gravity = Clutter.ContentGravity.RESIZE_ASPECT;
        }
        box.add_child(new St.Bin({ style_class: 'wayclip-viewer-image', child: actor,
                                   x_expand: true, y_expand: true }));
    }

    closeViewer() {
        if (!this._viewer)
            return;
        this._viewer.actor.destroy();
        this._viewer = null;
        this._focusRow(this._focus.col, this._focus.row, false);
    }

    _scrollViewer(delta) {
        if (!this._viewer.scroll)
            return;
        const adj = this._viewer.scroll.get_vscroll_bar().get_adjustment();
        if (delta === 'page-up' || delta === 'page-down') {
            const page = Math.max(SCROLL_STEP, adj.page_size - SCROLL_STEP);
            delta = delta === 'page-up' ? -page : page;
        }
        adj.value = Math.max(adj.lower, Math.min(adj.value + delta, adj.upper - adj.page_size));
    }

    // Keys while the viewer is open. Everything is taken, so that nothing
    // reaches the rows underneath.
    _viewerKey(event) {
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Escape:
        case Clutter.KEY_v:
        case Clutter.KEY_V:
        case Clutter.KEY_F3:
            this.closeViewer();
            break;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
            this.activateRow(this._viewer.row);
            break;
        case Clutter.KEY_Up:
            this._scrollViewer(-SCROLL_STEP);
            break;
        case Clutter.KEY_Down:
            this._scrollViewer(SCROLL_STEP);
            break;
        case Clutter.KEY_Page_Up:
            this._scrollViewer('page-up');
            break;
        case Clutter.KEY_Page_Down:
        case Clutter.KEY_space:
            this._scrollViewer('page-down');
            break;
        case Clutter.KEY_Home:
            this._scrollViewer(-Infinity);
            break;
        case Clutter.KEY_End:
            this._scrollViewer(Infinity);
            break;
        }
        return Clutter.EVENT_STOP;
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
        if (this._viewer)
            return this._viewerKey(event);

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
        case Clutter.KEY_v:
        case Clutter.KEY_V:
        case Clutter.KEY_F3: {
            const r = this._currentRow();
            if (r)
                this.showViewer(r);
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
