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
//   applet.windowRestore(removed)                 Ctrl+Z
//   applet.canAddFavorite(entry), applet.windowAddFavorite(entry)
//
// Favorites are a last column drawn as a panel over the others. Collapsed
// it is a narrow tab at the right edge; it slides out while the pointer is
// on it, while an entry is dragged over it, and while the keyboard position
// is in it.
//
// A deleted row fades out and the rows below slide up, without a redraw of
// the lists. K starts a search: the rows are filtered while typing and the
// matches are marked.
//
// Privacy mode: the contents can be blurred (from the start when the
// setting is on). X, F2 or the header button shows or hides them.
//
// A text entry whose preview does not show all of it, or an image larger than
// its thumbnail, gets an eye button (and the V key) that opens the whole text
// in a scrollable viewer on top, or the image as large as the screen allows.

const Clutter = imports.gi.Clutter;
const Cogl = imports.gi.Cogl;
const GdkPixbuf = imports.gi.GdkPixbuf;
const GLib = imports.gi.GLib;
const GObject = imports.gi.GObject;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Pango = imports.gi.Pango;
const Meta = imports.gi.Meta;
const Main = imports.ui.main;
const DND = imports.ui.dnd;
const Gettext = imports.gettext;

const UUID = 'wayclip@woc.is';

function _(str) {
    return Gettext.dgettext(UUID, str);
}

const PREVIEW_CHARS = 120;
const THUMB_SIZE = 48;
// Clutter.Text holds at most 65 534 bytes of UTF-8 and cuts off the rest:
// the viewer shows a part of a longer text.
const VIEW_BYTES = 65000;
const SCROLL_STEP = 40;
// Removing a row: fade out, then close the gap.
const FADE_MS = 120;
const COLLAPSE_MS = 160;
// A dropped entry glides into its place.
const DROP_MS = 200;
// The space under each row. A margin of the row, not the spacing of the
// list: a row that shrinks away takes its space with it, so nothing jumps
// when it is finally removed.
const ROW_GAP = 2;
// The favorites tab, and how fast the panel slides out and how long it
// waits before it slides back.
const FAV_TAB_WIDTH = 28;
const FAV_SLIDE_MS = 160;
const FAV_CLOSE_MS = 300;
// The viewer marks at most this many matches (each one is a Pango span).
const VIEW_MARKS = 1000;
const MARK_OPEN = '<span background="#c5a07c" foreground="#222226">';
const MARK_CLOSE = '</span>';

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

// ---- search ---------------------------------------------------------------
//
// Matching ignores case and accents, and a run of white space counts as one
// space, so "prilis zlut" finds "Příliš\nžluťoučký".

function fold(s) {
    return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ');
}

// Folded whole texts, kept with their entries (texts never change).
const foldedTexts = new WeakMap();

function foldedText(entry) {
    let f = foldedTexts.get(entry);
    if (f === undefined) {
        f = fold(entry.text);
        foldedTexts.set(entry, f);
    }
    return f;
}

// fold(text) char by char, with the range [start, end) in text that each
// folded UTF-16 unit comes from, so that a match can be marked in the
// original.
function foldMapped(text) {
    let out = '';
    const starts = [], ends = [];
    let i = 0;
    while (i < text.length) {
        const cp = text.codePointAt(i);
        const n = cp > 0xffff ? 2 : 1;
        const ch = n === 1 ? text[i] : text.slice(i, i + 2);
        if (/\s/.test(ch)) {
            if (ends.length > 0 && ends[ends.length - 1] === i && out.endsWith(' '))
                ends[ends.length - 1] = i + n;
            else {
                out += ' ';
                starts.push(i);
                ends.push(i + n);
            }
        } else {
            const f = cp < 0x80 ? ch.toLowerCase() : ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
            for (let k = 0; k < f.length; k++) {
                out += f[k];
                starts.push(i);
                ends.push(i + n);
            }
        }
        i += n;
    }
    return { text: out, starts, ends };
}

// Up to limit start indices of q in hay, not overlapping.
function findAll(hay, q, limit = Infinity) {
    const hits = [];
    let i = 0;
    while (hits.length < limit) {
        const j = hay.indexOf(q, i);
        if (j < 0)
            break;
        hits.push(j);
        i = j + q.length;
    }
    return hits;
}

function escape(s) {
    return s ? GLib.markup_escape_text(s, -1) : '';
}

// Pango markup of text with the matches of the folded query q marked.
// fm = foldMapped(text). Returns the markup, the number of matches, and the
// start of the first and the end of the last one (indices into text).
function markMatches(text, fm, q, limit = Infinity) {
    let markup = '', pos = 0, count = 0, first = -1, last = -1;
    for (const j of findAll(fm.text, q, limit)) {
        const start = fm.starts[j], end = fm.ends[j + q.length - 1];
        if (start < pos)
            continue;
        markup += escape(text.slice(pos, start)) + MARK_OPEN + escape(text.slice(start, end)) + MARK_CLOSE;
        pos = end;
        count++;
        if (first < 0)
            first = start;
        last = end;
    }
    markup += escape(text.slice(pos));
    return { markup, count, first, last };
}

function utf8Length(s) {
    let n = 0;
    for (const ch of s)
        n += utf8Size(ch.codePointAt(0));
    return n;
}

function utf8Size(cp) {
    return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

// The end index of the longest part of text from start that takes at most
// maxBytes in UTF-8.
function bytesEnd(text, start, maxBytes) {
    let i = start, bytes = 0;
    while (i < text.length) {
        const cp = text.codePointAt(i);
        bytes += utf8Size(cp);
        if (bytes > maxBytes)
            break;
        i += cp > 0xffff ? 2 : 1;
    }
    return i;
}

// The start index of the longest part of text up to end that takes at most
// maxBytes in UTF-8.
function bytesStart(text, end, maxBytes) {
    let i = end, bytes = 0;
    while (i > 0) {
        const pair = i > 1 && /[\udc00-\udfff]/.test(text[i - 1]) && /[\ud800-\udbff]/.test(text[i - 2]);
        const cp = text.codePointAt(pair ? i - 2 : i - 1);
        bytes += utf8Size(cp);
        if (bytes > maxBytes)
            break;
        i -= pair ? 2 : 1;
    }
    return i;
}

function codePoints(s) {
    let n = 0;
    for (const _ch of s)
        n++;
    return n;
}

// The last part of a path.
function fileName(path) {
    const parts = path.split('/').filter(p => p.length > 0);
    return parts.length > 0 ? parts[parts.length - 1] : path;
}

function toggleClass(actor, name, on) {
    if (on)
        actor.add_style_class_name(name);
    else
        actor.remove_style_class_name(name);
}

function setPlain(lbl, text) {
    lbl.clutter_text.use_markup = false;
    lbl.clutter_text.text = text;
}

// ---- privacy blur ---------------------------------------------------------
//
// A box blur in one shader, shared by all instances of the class (a plain
// ShaderEffect with its own source compiles a program per instance). The
// step is a uniform per actor. Until it is set the shader draws nothing, so
// the content never shows sharp, not even for the first frame.

const BLUR_SHADER = `
uniform sampler2D tex;
uniform float dx;
uniform float dy;
void main() {
    if (dx <= 0.0 || dy <= 0.0) {
        cogl_color_out = vec4(0.0);
        return;
    }
    vec4 sum = vec4(0.0);
    for (int i = -4; i <= 4; i++)
        for (int j = -3; j <= 3; j++)
            sum += texture2D(tex, cogl_tex_coord_in[0].st + vec2(float(i) * dx, float(j) * dy));
    cogl_color_out = sum / 63.0 * cogl_color_in;
}`;

// GJS gives the class a new GType name when the applet is reloaded.
const BlurEffect = GObject.registerClass(
class WayclipBlurEffect extends Clutter.ShaderEffect {
    vfunc_get_static_shader_source() {
        return BLUR_SHADER;
    }
});

// The distance between samples, in logical pixels, one per pass. Text needs
// little. Images are blurred in proportion to their size, or a large
// screenshot would stay readable; a first, fine pass fills the gaps between
// the samples of the coarse one, which would show as stripes.
const imageStep = (w, h) => Math.max(2, Math.max(w, h) / 40);
const TEXT_BLUR = [() => 1.6];
const IMAGE_BLUR = [(w, h) => imageStep(w, h) / 8, imageStep];

function floatValue(x) {
    const v = new GObject.Value();
    v.init(GObject.TYPE_FLOAT);
    v.set_float(x);
    return v;
}

// Blur actor (enabled or not), one pass per step. Returns the effects.
function addBlur(actor, steps, enabled) {
    const effects = steps.map(() => new BlurEffect());
    // The allocation, not width/height: those ask an actor that is not on
    // the stage yet for its preferred size, which St complains about.
    const update = () => {
        const box = actor.get_allocation_box();
        const w = box.x2 - box.x1, h = box.y2 - box.y1;
        if (w <= 0 || h <= 0)
            return;
        effects.forEach((effect, i) => {
            const px = steps[i](w, h);
            effect.set_uniform_value('dx', floatValue(px / w));
            effect.set_uniform_value('dy', floatValue(px / h));
        });
    };
    for (const effect of effects) {
        effect.set_uniform_value('tex', 0);
        effect.enabled = enabled;
        actor.add_effect(effect);
    }
    update();
    actor.connect('notify::allocation', update);
    return effects;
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
    // Copies of an entry share its bytes, and so its thumbnail.
    const cached = thumbnails.get(entry.bytes);
    if (cached && cached.scale === scale) {
        const image = new Clutter.Actor({ content: cached.content });
        place(image, cached.width, cached.height);
        slot.add_child(image);
    } else {
        const image = imageActor(entry, THUMB_SIZE, THUMB_SIZE, (content, width, height) => {
            thumbnails.set(entry.bytes, { scale, content, width, height });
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
        // Hidden by the search, and being deleted.
        this.matches = true;
        this.removing = false;

        this.actor = new St.Button({
            style_class: 'wayclip-row',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            x_fill: true,
        });
        this.actor._delegate = this;
        this.actor.margin_bottom = ROW_GAP;

        const box = new St.BoxLayout({ style_class: 'wayclip-row-box', x_expand: true });
        this.actor.set_child(box);


        this._blurs = [];
        if (entry.kind === 'expired') {
            // Only a note that something sensitive was here.
            this.actor.add_style_class_name('wayclip-row-expired');
            box.add_child(icon('wayclip-expired-symbolic', 14, 'wayclip-expired-icon'));
            box.add_child(label(_('Deleted: %s').format(entry.name), 'wayclip-row-label', true));
        } else if (entry.kind === 'image') {
            const thumb = thumbnail(entry);
            this._blurs.push(...addBlur(thumb, IMAGE_BLUR, win.contentsHidden));
            box.add_child(thumb);
            box.add_child(label(entry.width ? _('Image %d×%d').format(entry.width, entry.height) : _('Image'),
                'wayclip-row-label', true));
        } else {
            if (entry.kind === 'files') {
                // The names, the whole paths in the viewer.
                const files = new St.BoxLayout({ style_class: 'wayclip-files-mark', y_align: Clutter.ActorAlign.CENTER });
                files.add_child(icon('wayclip-files-symbolic', 16));
                if (entry.uris.length > 1)
                    files.add_child(label(`${entry.uris.length}`, 'wayclip-badge'));
                box.add_child(files);
                this._preview = previewText(entry.text.split('\n').map(fileName).join(', '));
            } else {
                this._preview = previewText(entry.text);
            }
            this._text = label(this._preview, 'wayclip-row-label', true);
            this._blurs.push(...addBlur(this._text, TEXT_BLUR, win.contentsHidden));
            box.add_child(this._text);
        }

        // Also what the other selection holds right now.
        if (col.otherIcon) {
            this._otherMark = icon(col.otherIcon, 14, 'wayclip-other-mark');
            box.add_child(this._otherMark);
        }
        this.setState(col);

        // Sensitive: a clock face whose filled part shows the time left.
        if (entry.sensitive)
            box.add_child(win.addClock(entry.sensitive));

        // The image holds QR/bar codes: the button adds their text.
        this.hasCodes = col.qrEnabled && entry.kind === 'image' && Array.isArray(entry.qr) && entry.qr.length > 0;
        if (this.hasCodes) {
            const n = entry.qr.length;
            this._qrButton = this._button('wayclip-qr-symbolic', 14, 'wayclip-qr-button',
                () => this._win.addCodes(this),
                n > 1 ? `${n}` : null);
            box.add_child(this._qrButton);
        }

        if (entry.kind === 'image') {
            this._viewButton = this._button('wayclip-view-symbolic', 14, 'wayclip-view-button',
                () => this._win.showViewer(this));
            box.add_child(this._viewButton);
            this._setViewable(!entry.width || Math.max(entry.width, entry.height) > THUMB_SIZE);
        } else if (entry.kind === 'text' || entry.kind === 'files') {
            this._viewButton = this._button('wayclip-view-symbolic', 14, 'wayclip-view-button',
                () => this._win.showViewer(this));
            box.add_child(this._viewButton);
            this._long = entry.kind === 'files' || this._preview !== entry.text.trim();
            this._setViewable(this._long);
            // A short line can still be cut off by the column width, and so
            // can a match in it. Check after the layout pass: changing actors
            // inside it upsets Clutter.
            this._checkId = 0;
            this._text.clutter_text.connect('notify::allocation', () => this._queueCheck());
            this._text.clutter_text.connect('destroy', () => {
                if (this._checkId)
                    GLib.source_remove(this._checkId);
                this._checkId = 0;
            });
        }

        box.add_child(this._button('window-close-symbolic', 12, 'wayclip-delete',
            () => this._win.deleteRow(this)));

        this.actor.connect('clicked', () => this._win.activateRow(this));
        this.actor.connect('key-focus-in', () => this._win.rowFocused(this));

        // In merge mode only to or from the favorites.
        if (entry.kind !== 'expired' && (!win.merged || win.hasFavorites)) {
            this._draggable = DND.makeDraggable(this.actor, { restoreOnSuccess: false });
            this._draggable.connect('drag-begin', () => this._win.dragBegan(this));
            this._draggable.connect('drag-end', (d, time, success) => this._win.dragEnded(success));
        }
    }

    get shown() {
        return this.matches && !this.removing;
    }

    // Which selection holds the entry now: the current one is highlighted,
    // the other one has its icon.
    setState(col) {
        toggleClass(this.actor, 'wayclip-row-current', this.entry.key === col.current);
        if (this._otherMark)
            this._otherMark.visible = col.other !== null && col.other !== undefined && this.entry.key === col.other;
    }

    setBlurred(blurred) {
        for (const b of this._blurs)
            b.enabled = blurred;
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

    _queueCheck() {
        if (this._checkId)
            return;
        this._checkId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._checkId = 0;
            this._checkLayout();
            return GLib.SOURCE_REMOVE;
        });
    }

    _checkLayout() {
        if (!this.actor.mapped)
            return;
        const ct = this._text.clutter_text;
        const layout = ct.get_layout();
        const ellipsized = layout !== null && layout.is_ellipsized();
        if (!this._long)
            this._setViewable(ellipsized);
        this._cutMatch = ellipsized && this._lastMark > 0 && this._markCutOff(layout);
        this._updateMarks();
    }

    // Does the ellipsis hide the end of the last marked match?
    _markCutOff(layout) {
        const width = layout.get_width();
        if (width < 0)
            return false;
        const whole = layout.copy();
        whole.set_ellipsize(Pango.EllipsizeMode.NONE);
        whole.set_width(-1);
        const end = whole.index_to_pos(utf8Length(this._preview.slice(0, this._lastMark)));
        const dots = layout.copy();
        dots.set_attributes(null);
        dots.set_ellipsize(Pango.EllipsizeMode.NONE);
        dots.set_width(-1);
        dots.set_text('…', -1);
        const [dotsWidth] = dots.get_size();
        return end.x > width - dotsWidth;
    }

    // Filter and mark by the folded query q ('' shows everything). Returns
    // whether the row matches.
    setSearch(q) {
        this._q = q;
        this._hiddenMatch = false;
        this._lastMark = 0;
        this._qrMatch = false;
        if (this.entry.kind === 'image') {
            this.matches = !q || (this.hasCodes && this.entry.qr.some(c => fold(c).includes(q)));
            this._qrMatch = !!q && this.matches;
        } else if (this.entry.kind === 'text' || this.entry.kind === 'files') {
            this.matches = !q || foldedText(this.entry).includes(q);
            if (q && this.matches) {
                if (!this._previewFold)
                    this._previewFold = foldMapped(this._preview);
                const m = markMatches(this._preview, this._previewFold, q);
                this._text.clutter_text.set_markup(m.markup);
                this._lastMark = m.last;
                // More matches in the whole text than in the preview.
                this._hiddenMatch = findAll(foldedText(this.entry), q, m.count + 1).length > m.count;
            } else if (this._text.clutter_text.use_markup) {
                setPlain(this._text, this._preview);
            }
            this._cutMatch = false;
            if (q && this.matches)
                this._queueCheck();
        } else {
            this.matches = !q;
        }
        this._updateMarks();
        return this.matches;
    }

    // The eye (or the code button) is marked when a match is not visible
    // in the row itself.
    _updateMarks() {
        if (this._viewButton && this._text) {
            const hidden = !!this._q && this.matches && (this._hiddenMatch || this._cutMatch);
            if (hidden)
                this._setViewable(true);
            toggleClass(this._viewButton, 'wayclip-button-match', hidden);
        }
        if (this._qrButton)
            toggleClass(this._qrButton, 'wayclip-button-match', this._qrMatch);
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
        const image = this.entry.kind === 'image';
        const content = image ? thumbnail(this.entry) : label(previewText(this._preview, 50), null);
        if (this._win.contentsHidden)
            addBlur(content, image ? IMAGE_BLUR : TEXT_BLUR, true);
        box.add_child(content);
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
        if (!source || !source.isWayclipRow)
            return false;
        // Every column can also be put in another order.
        if (source.colKey === this.key)
            return true;
        if (this.key === 'favorites')
            return this._win.canAddFavorite(source.entry);
        // A favorite can go into any column; the merged column takes
        // nothing else.
        return source.colKey === 'favorites' || !this._win.merged;
    }

    handleDragOver(source) {
        if (!this._accepts(source))
            return DND.DragMotionResult.NO_DROP;
        this._win.setDropHighlight(this.actor);
        this._win.showDropGap(this.key, source);
        // Favorites are always copied, in both directions.
        const copy = source.colKey !== this.key &&
            (!this._win.dragMoves || this.key === 'favorites' || source.colKey === 'favorites');
        return copy ? DND.DragMotionResult.COPY_DROP : DND.DragMotionResult.MOVE_DROP;
    }

    handleDragOut() {
        this._win.clearDropHighlight();
        this._win.hideDropGap();
    }

    acceptDrop(source, dragActor) {
        this._win.clearDropHighlight();
        if (!this._accepts(source))
            return false;
        this._win.drop(source, this.key, dragActor);
        return true;
    }
}

// The collapsed favorites tab takes a drop too (the panel may still be
// sliding out).
class FavoritesTabDropTarget {
    constructor(win) {
        this._win = win;
    }

    _accepts(source) {
        return source && source.isWayclipRow && source.colKey !== 'favorites' &&
            this._win.canAddFavorite(source.entry);
    }

    handleDragOver(source) {
        return this._accepts(source) ? DND.DragMotionResult.COPY_DROP : DND.DragMotionResult.NO_DROP;
    }

    acceptDrop(source, dragActor) {
        if (!this._accepts(source))
            return false;
        this._win.drop(source, 'favorites', dragActor);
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
        this._searching = false;
        this.contentsHidden = false;
        this._clocks = [];
        this._clockTimer = 0;
        // The last search, offered again by the next K (kept in memory only).
        this._lastQuery = '';
        this.merged = false;
        this.dragMoves = false;
        this.hasFavorites = false;
        this._favTab = null;
        this._favPanel = null;
        this._favTimer = 0;
        this._dragMonitor = null;
        this._gap = null;
        this._gapScrollTimer = 0;
        this._dropping = false;
        this._flight = null;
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
        // Deleted entries, for Ctrl+Z while the window is open.
        this._undo = [];
        // Privacy mode: every opening starts hidden, a shown state never
        // carries over.
        this.contentsHidden = !!this._applet.blur_contents;
        this._selected = null;
        this._forcedHover = null;
        // Del takes the row under the pointer (which shows as hovered from
        // the start) until an arrow key moves the keyboard position.
        this._keyboardMoved = false;
        this._searching = false;
        this._top = null;
        this._columnsBox = null;
        // The favorites panel: out or not, and why it should be. These
        // stay while the lists are redrawn.
        this._favOpen = false;
        this._favHover = false;     // the pointer is on the tab or the panel
        this._favDrag = false;      // an entry is dragged over it
        this._favKeys = false;      // the keyboard position went into it
        this._dragging = false;
        this._favFlash = false;
        this._gap = null;
        this._pendingFocus = null;
        // The pointer, also while a drag holds the events.
        this._dragMonitor = { dragMotion: e => this._onDragMotion(e) };
        DND.addDragMonitor(this._dragMonitor);
        this._buildSearchBar();
        this._build();
    }

    close() {
        if (!this.isOpen)
            return;
        if (this._refreshId) {
            GLib.source_remove(this._refreshId);
            this._refreshId = 0;
        }
        if (this._clockTimer) {
            GLib.source_remove(this._clockTimer);
            this._clockTimer = 0;
        }
        if (this._favTimer) {
            GLib.source_remove(this._favTimer);
            this._favTimer = 0;
        }
        if (this._dragMonitor) {
            DND.removeDragMonitor(this._dragMonitor);
            this._dragMonitor = null;
        }
        if (this._gapScrollTimer) {
            GLib.source_remove(this._gapScrollTimer);
            this._gapScrollTimer = 0;
        }
        if (this._flight) {
            this._flight.stop();
            this._flight = null;
        }
        this._dropping = false;
        this._gap = null;
        if (this._searching)
            this._lastQuery = this._entry.text || this._keptQuery || '';
        this._keptQuery = null;
        this._searching = false;
        const backdrop = this._backdrop;
        this._backdrop = null;
        this._dropActor = null;
        this._viewer = null;
        this._selected = null;
        this._columns = [];
        this._favTab = null;
        this._favPanel = null;
        Main.popModal(backdrop);
        backdrop.destroy();
    }

    // The data changed (new capture, drop): redraw once things settle. Never
    // synchronously, because this may run inside a DND or click handler of a
    // row that the redraw destroys.
    refresh() {
        // A delete or undo from this window changes its rows itself.
        if (!this.isOpen || this._refreshId || this._localChange)
            return;
        // During a drag (or its snap-back animation) or while a deleted row
        // goes away, wait with a plain timer; an idle re-armed at default
        // priority would starve the frame clock.
        const run = () => {
            this._refreshId = 0;
            if (!this.isOpen)
                return GLib.SOURCE_REMOVE;
            if (DND.isDragging() || this._dropping || this._columns.some(c => c.rows.some(r => r.removing)))
                this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, run);
            else
                this._build();
            return GLib.SOURCE_REMOVE;
        };
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, run);
    }

    // ---- building ----------------------------------------------------------

    // The search line stays while the lists are redrawn, so that typing is
    // not interrupted by a new capture.
    _buildSearchBar() {
        this._searchBar = new St.BoxLayout({ style_class: 'wayclip-search', x_expand: true, visible: false });
        this._searchBar.add_child(icon('edit-find-symbolic', 16, 'wayclip-search-icon'));
        this._entry = new St.Entry({
            style_class: 'wayclip-search-entry',
            hint_text: _('Type to search'),
            can_focus: true,
            x_expand: true,
        });
        this._entry.clutter_text.connect('text-changed', () => {
            if (this._searching)
                this._applySearch(true);
        });
        this._searchBar.add_child(this._entry);
        this._dialog.add_child(this._searchBar);
    }

    _build() {
        const model = this._applet.getWindowModel();
        this.merged = model.merged;
        this.dragMoves = model.dragMoves;
        this.hasFavorites = model.columns.some(c => c.favorites);
        this._model = model;
        this._selected = null;
        this._forcedHover = null;
        // Where each list was scrolled to, unless the change wants the top.
        const scrolled = new Map();
        if (!this._scrollToTop) {
            for (const c of this._columns || []) {
                if (!(c.key === 'favorites' && this._scrollFavTop))
                    scrolled.set(c.key, c.scroll.get_vscroll_bar().get_adjustment().value);
            }
        }
        this._scrollToTop = false;
        this._scrollFavTop = false;
        this._gap = null;    // it goes with the old lists
        if (!this.hasFavorites)
            this._favOpen = this._favHover = this._favDrag = this._favKeys = false;
        if (this._top)
            this._top.destroy();
        if (this._columnsBox)
            this._columnsBox.destroy();
        this._columns = [];

        const top = new St.BoxLayout({ style_class: 'wayclip-top', x_expand: true });
        const header = new St.BoxLayout({ style_class: 'wayclip-header', vertical: true, x_expand: true });
        top.add_child(header);
        const titleBox = new St.BoxLayout({ style_class: 'wayclip-title-box' });
        titleBox.add_child(icon('wayclip-symbolic', 18, 'wayclip-title-icon'));
        titleBox.add_child(label('Wayclip', 'wayclip-title'));
        titleBox.add_child(label('woc.is', 'wayclip-brand'));
        header.add_child(titleBox);
        this._hints = label('', 'wayclip-hint');
        header.add_child(this._hints);
        this._updateHints();

        this._privacyButton = new St.Button({ style_class: 'wayclip-settings-button', can_focus: false });
        Clutter.Actor.prototype.set_y_align.call(this._privacyButton, Clutter.ActorAlign.START);
        this._privacyButton.connect('clicked', () => this.toggleContents());
        top.add_child(this._privacyButton);
        this._updatePrivacyButton();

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
        this._top = top;
        this._dialog.insert_child_at_index(top, 0);

        // The lists, and over them on the right the favorites panel. The
        // collapsed tab has a strip of its own, so that it covers nothing.
        // The area clips the panel when it slides out of sight.
        const area = new St.Widget({ layout_manager: new Clutter.BinLayout(),
                                     x_expand: true, y_expand: true, clip_to_allocation: true });
        const strip = new St.BoxLayout({ style_class: 'wayclip-columns', x_expand: true, y_expand: true });
        area.add_child(strip);
        const columnsBox = new St.BoxLayout({ style_class: 'wayclip-columns', x_expand: true, y_expand: true });
        columnsBox.layout_manager.homogeneous = true;    // equal column widths
        strip.add_child(columnsBox);
        this._columnsBox = area;
        this._dialog.add_child(area);
        this._favTab = null;
        this._favPanel = null;
        this._favCount = null;

        for (const col of model.columns) {
            if (col.favorites) {
                strip.add_child(this._buildFavoritesTab());
                area.add_child(this._placeFavorites(this._buildColumn(col)));
            } else {
                columnsBox.add_child(this._buildColumn(col));
            }
        }
        for (const column of this._columns) {
            if (scrolled.get(column.key) > 0)
                this._keepScroll(column, scrolled.get(column.key));
        }

        if (this._searching)
            this._applySearch(false);

        // The viewer shows an entry that is gone (deleted or expired).
        if (this._viewer && !model.columns.some(c => c.entries.includes(this._viewer.row.entry))) {
            this._viewer.actor.destroy();
            this._viewer = null;
        }

        // A dropped entry takes the keyboard position with it.
        if (this._pendingFocus) {
            const { colKey, key } = this._pendingFocus;
            this._pendingFocus = null;
            const c = this._columns.findIndex(col => col.key === colKey);
            const r = c >= 0 ? this._shownRows(c).findIndex(row => row.entry.key === key) : -1;
            if (r >= 0)
                this._focus = { col: c, row: r };
        }
        // Restore the keyboard position as far as it still exists.
        this._focus.col = Math.min(this._focus.col, this._columns.length - 1);
        this._focusRow(this._focus.col, this._focus.row, false);
    }

    // Scroll a new list to where the old one was. Not when its adjustment
    // first changes: the layout pass sets the old value again afterwards.
    // Before the first paint after the layout instead, so that no frame
    // shows the list at the top.
    _keepScroll(column, value) {
        const adj = column.scroll.get_vscroll_bar().get_adjustment();
        let tries = 0;
        const id = global.stage.connect('before-paint', () => {
            const ready = adj.page_size > 0;
            if (ready || ++tries > 10 || !this.isOpen)
                global.stage.disconnect(id);
            if (ready && this.isOpen && column.scroll.mapped)
                adj.value = Math.max(adj.lower, Math.min(value, adj.upper - adj.page_size));
        });
    }

    _updateHints() {
        const model = this._model;
        let hints;
        if (this._searching) {
            hints = [_('Enter: set and close'), _('F3: show in full'), _('Del: delete'),
                this.contentsHidden ? _('F2: show contents') : _('F2: hide contents')];
            if (this._undo.length > 0)
                hints.push(_('Ctrl+Z: undo'));
            hints.push(_('Esc: show all'));
        } else {
            hints = [_('Click: set and close')];
            if (!model.merged)
                hints.push(model.dragMoves ? _('Drag: move to the other clipboard') : _('Drag: copy to the other clipboard'));
            if (this.hasFavorites)
                hints.push(_('F: add to favorites'));
            if (model.columns[0].qrEnabled)
                hints.push(_('Q: add codes from the image'));
            hints.push(_('V: show in full'), _('K: search'), _('Del: delete'),
                this.contentsHidden ? _('X: show contents') : _('X: hide contents'));
            if (this._undo.length > 0)
                hints.push(_('Ctrl+Z: undo'));
            hints.push(_('Esc: close'));
        }
        this._hints.text = hints.join(' · ');
    }

    _buildColumn(col) {
        const actor = new St.BoxLayout({ style_class: 'wayclip-column', vertical: true,
                                         x_expand: true, y_expand: true, reactive: true });
        if (!this.merged || this.hasFavorites)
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
        const empty = label(col.favorites ? _('Drag entries here, or press F on one')
            : col.tracked ? _('Nothing yet') : _('Empty'), 'wayclip-empty');
        if (col.favorites) {
            // A hint rather than a short note: it may take two lines.
            empty.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            empty.clutter_text.line_wrap = true;
        }
        const noMatch = label(_('No matches'), 'wayclip-empty');
        list.add_child(empty);
        list.add_child(noMatch);

        const column = { key: col.key, actor, scroll, list, rows, empty, noMatch };
        this._updateEmpty(column);
        this._columns.push(column);
        return actor;
    }

    _updateEmpty(column) {
        const left = column.rows.filter(r => !r.removing);
        column.empty.visible = left.length === 0;
        column.noMatch.visible = left.length > 0 && !left.some(r => r.matches);
        if (column.key === 'favorites')
            this._updateFavoritesTab(column);
    }

    // ---- favorites panel ---------------------------------------------------

    _buildFavoritesTab() {
        const tab = new St.BoxLayout({ style_class: 'wayclip-favorites-tab', vertical: true,
                                       reactive: true, width: FAV_TAB_WIDTH, y_expand: true });
        const star = icon('wayclip-star-symbolic', 16);
        star.x_align = Clutter.ActorAlign.CENTER;
        tab.add_child(star);
        this._favCount = label('', 'wayclip-favorites-count');
        this._favCount.x_align = Clutter.ActorAlign.CENTER;
        tab.add_child(this._favCount);
        tab._delegate = new FavoritesTabDropTarget(this);
        toggleClass(tab, 'wayclip-favorites-tab-open', this._favOpen);
        // Added with F: the tab lights up for a moment.
        if (this._favFlash) {
            this._favFlash = false;
            tab.add_style_class_name('wayclip-favorites-flash');
            let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
                id = 0;
                tab.remove_style_class_name('wayclip-favorites-flash');
                return GLib.SOURCE_REMOVE;
            });
            tab.connect('destroy', () => {
                if (id)
                    GLib.source_remove(id);
            });
        }
        this._favTab = tab;
        return tab;
    }

    // As wide as the right column and the tab together, at the right edge.
    // Out of sight it is moved past the edge of the clipping area, where
    // nothing can pick it, but it stays mapped (it may hold the key focus).
    _placeFavorites(actor) {
        const node = this._dialog.get_theme_node();
        const inner = this._dialog.width - node.get_horizontal_padding() -
            node.get_border_width(St.Side.LEFT) - node.get_border_width(St.Side.RIGHT);
        const width = Math.round((inner + FAV_TAB_WIDTH) / 2);
        actor.add_style_class_name('wayclip-favorites');
        // BinLayout takes the child's own alignment only when it expands.
        actor.x_align = Clutter.ActorAlign.END;
        actor.y_align = Clutter.ActorAlign.FILL;
        actor.width = width;
        actor.translation_x = this._favOpen ? 0 : width;
        this._favPanel = actor;
        return actor;
    }

    // The count on the tab: all favorites, or the matches while searching
    // (then the tab is marked like a match).
    _updateFavoritesTab(column) {
        if (!this._favCount)
            return;
        const n = column.rows.filter(r => r.shown).length;
        this._favCount.text = n > 0 ? `${n}` : '';
        if (this._favTab)
            toggleClass(this._favTab, 'wayclip-favorites-match', !!this._query && n > 0);
    }

    _isFavorites(c) {
        const column = this._columns[c];
        return !!column && column.key === 'favorites';
    }

    // During a drag only the drag counts: the window gets no pointer
    // motion then.
    _wantFavorites() {
        if (!this.hasFavorites)
            return false;
        if (this._dragging)
            return this._favDrag;
        return this._favHover || this._favDrag || this._favKeys;
    }

    // Slide the panel out at once, or back after a short wait (the pointer
    // may only cross the edge). During a drag it goes back at once, so that
    // the column under it can take the drop.
    _syncFavorites() {
        if (!this._favPanel)
            return;
        const want = this._wantFavorites();
        if (want || this._dragging) {
            if (this._favTimer) {
                GLib.source_remove(this._favTimer);
                this._favTimer = 0;
            }
            this._setFavoritesOpen(want);
        } else if (this._favOpen && !this._favTimer) {
            this._favTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FAV_CLOSE_MS, () => {
                this._favTimer = 0;
                if (this.isOpen && !this._wantFavorites())
                    this._setFavoritesOpen(false);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _setFavoritesOpen(open) {
        if (this._favOpen === open)
            return;
        this._favOpen = open;
        const panel = this._favPanel;
        if (!panel)
            return;
        toggleClass(this._favTab, 'wayclip-favorites-tab-open', open);
        panel.ease({
            translation_x: open ? 0 : panel.width,
            duration: FAV_SLIDE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // Is the point on the tab, or on the panel while it is out?
    _inFavorites(x, y) {
        const inside = actor => {
            if (!actor || !actor.mapped)
                return false;
            const [ax, ay] = actor.get_transformed_position();
            const [w, h] = actor.get_transformed_size();
            return x >= ax && x < ax + w && y >= ay && y < ay + h;
        };
        return inside(this._favTab) || (this._favOpen && inside(this._favPanel));
    }

    _setFavoritesHover(hover) {
        if (hover === this._favHover)
            return;
        this._favHover = hover;
        // Leaving it with the pointer also ends what the keyboard opened.
        if (!hover)
            this._favKeys = false;
        this._syncFavorites();
    }

    // The keyboard position moved: the panel is out while it is there.
    _favoritesFollowKeys() {
        this._favKeys = this._isFavorites(this._focus.col);
        this._syncFavorites();
    }

    // Drag monitor: a drag holds the pointer events, so the window does not
    // see the motion. Only what can be added (or a favorite being put in
    // another place) keeps the panel out.
    _onDragMotion(event) {
        if (this.isOpen && this._favTab) {
            const source = event.source;
            const ok = !!source && source.isWayclipRow &&
                (source.colKey === 'favorites' || this.canAddFavorite(source.entry));
            const over = ok && this._inFavorites(event.x, event.y);
            if (over !== this._favDrag) {
                this._favDrag = over;
                this._syncFavorites();
            }
        }
        return DND.DragMotionResult.CONTINUE;
    }

    dragBegan(row) {
        this._dragging = true;
        this._favKeys = false;
        // A favorite starts with the pointer on the panel.
        this._favDrag = row.colKey === 'favorites';
        this._syncFavorites();
    }

    // After a drop the redraw replaces the gap with the entry. A redraw is
    // asked for even when nothing changed (the same place), or the gap
    // would stay.
    dragEnded(success) {
        this.clearDropHighlight();
        if (!this.isOpen)
            return;
        if (!success)
            this.hideDropGap();
        else if (!this._dropping)
            this.refresh();
        this._dragging = false;
        this._favDrag = false;
        if (this._favTab) {
            const [x, y] = global.get_pointer();
            this._favHover = this._inFavorites(x, y);
        }
        this._syncFavorites();
    }

    canAddFavorite(entry) {
        return this.hasFavorites && this._applet.canAddFavorite(entry);
    }

    // A key acts on a favorite while the panel is in: the first press only
    // slides it out, so that nothing happens to a row that cannot be seen.
    _revealed(row) {
        if (!row || row.colKey !== 'favorites' || this._favOpen)
            return true;
        this._favKeys = true;
        this._syncFavorites();
        return false;
    }

    // ---- actions -----------------------------------------------------------

    activateRow(row) {
        if (row.entry.kind === 'expired')
            return;
        this._applet.windowActivate(row.entry, row.colKey);
        this.close();
    }

    // The entry goes from the history at once; its row fades out and the
    // rows below slide up into its place.
    deleteRow(row) {
        if (row.removing)
            return;
        const c = this._columns.findIndex(col => col.rows.includes(row));
        if (c < 0)
            return;
        const column = this._columns[c];
        const index = this._shownRows(c).indexOf(row);

        row.removing = true;
        this._localChange = true;
        try {
            const removed = this._applet.windowDelete(row.entry, row.colKey);
            if (removed.length > 0)
                this._undo.push({ removed, colKey: row.colKey, key: row.entry.key });
        } finally {
            this._localChange = false;
        }
        if (this._undo.length === 1)
            this._updateHints();

        // The keyboard position stays on the same entry, or moves to the
        // one that takes the place of the deleted one.
        if (c === this._focus.col && index >= 0 && index < this._focus.row)
            this._focus.row--;
        this._focusRow(this._focus.col, this._focus.row, false);
        this._updateEmpty(column);

        const actor = row.actor;
        actor.reactive = false;
        let gone = false;
        actor.connect('destroy', () => {
            gone = true;
        });
        // In an idle: with animations off the eases end at once, inside the
        // click handler of the row's own ✕ button.
        const finish = () => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            const i = column.rows.indexOf(row);
            if (i >= 0)
                column.rows.splice(i, 1);
            if (!gone) {
                actor.destroy();
                this._afterLayout(column.actor, () => this._hoverAtPointer());
            }
            return GLib.SOURCE_REMOVE;
        });
        actor.ease({
            opacity: 0,
            duration: FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: finished => {
                if (!finished || gone) {
                    finish();
                    return;
                }
                actor.clip_to_allocation = true;
                actor.height = actor.height;
                actor.ease({
                    height: 0,
                    margin_bottom: 0,
                    duration: COLLAPSE_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onStopped: finish,
                });
            },
        });
    }

    // Ctrl+Z: the last deleted entry comes back to its place. Its row is
    // inserted there and grows in, again without a redraw of the lists.
    undoDelete() {
        const item = this._undo.pop();
        if (!item)
            return;
        if (this._undo.length === 0)
            this._updateHints();
        this._localChange = true;
        try {
            this._applet.windowRestore(item.removed);
        } finally {
            this._localChange = false;
        }
        const model = this._applet.getWindowModel();
        const c = this._columns.findIndex(col => col.key === item.colKey);
        const col = model.columns.find(m => m.key === item.colKey);
        const pos = col ? col.entries.findIndex(e => e.key === item.key) : -1;
        // The layout changed meanwhile, or the entry did not come back
        // (trimmed, or there again already): redraw instead.
        if (c < 0 || pos < 0 || model.merged !== this.merged) {
            this.refresh();
            return;
        }
        const column = this._columns[c];
        const later = new Set(col.entries.slice(pos + 1).map(e => e.key));
        const next = column.rows.find(r => !r.removing && later.has(r.entry.key));
        const row = new Row(this, col, col.entries[pos]);
        if (next) {
            column.list.insert_child_below(row.actor, next.actor);
            column.rows.splice(column.rows.indexOf(next), 0, row);
        } else {
            column.list.insert_child_below(row.actor, column.empty);
            column.rows.push(row);
        }
        row.actor.visible = row.setSearch(this._query);
        this._updateEmpty(column);
        const index = this._shownRows(c).indexOf(row);
        if (index < 0)
            return;
        this._focusRow(c, index, false);
        if (this._isFavorites(c))
            this._favoritesFollowKeys();

        const actor = row.actor;
        actor.margin_bottom = 0;
        const [, height] = actor.get_preferred_height(column.list.width);
        actor.opacity = 0;
        actor.clip_to_allocation = true;
        actor.height = 0;
        this._afterLayout(actor, () => this._scrollTo(column.scroll, actor));
        actor.ease({
            height,
            margin_bottom: ROW_GAP,
            duration: COLLAPSE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                actor.height = -1;
                actor.clip_to_allocation = false;
                actor.ease({ opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
                this._scrollTo(column.scroll, actor);
            },
        });
    }

    // The codes go on top of the row's own column; the window stays open.
    addCodes(row) {
        if (!row.hasCodes)
            return;
        this._focus.row = 0;
        this._scrollToTop = true;
        this._applet.windowAddCodes(row.entry, row.colKey);
        this.refresh();
    }

    // A drop. The data changes at once, but the lists are redrawn only when
    // the dragged actor has glided into the gap, and the rows the entry
    // leaves (its old place in the same column, the other column when it
    // moves, the same content already in the target) have shrunk away. Then
    // the redraw puts every row where it already is. Without a gap (the
    // favorites tab) it is a plain redraw.
    drop(row, toKey, dragActor) {
        const gap = this._gap && this._gap.column.key === toKey ? this._gap : null;
        if (!gap || !dragActor) {
            this.transfer(row, toKey);
            this.refresh();
            return;
        }
        const moves = row.colKey === toKey ||
            (this.dragMoves && row.colKey !== 'favorites' && toKey !== 'favorites');
        const leaving = gap.column.rows.filter(r => !r.removing && r.entry.key === row.entry.key);
        if (moves && !leaving.includes(row))
            leaving.push(row);
        this._localChange = true;
        try {
            this.transfer(row, toKey);
        } finally {
            this._localChange = false;
        }
        this._dropping = true;
        for (const r of leaving)
            this._shrinkRow(r);
        this._glide(dragActor, gap.actor, row.actor, () => {
            this._dropping = false;
            if (this.isOpen)
                this._settleDrop(gap);
        });
    }

    // After a drop, bring the rows in line with the data without a redraw
    // of the lists (that blocks Cinnamon, and the pointer with it, for a
    // moment): the rows that shrank away go, the dropped entry gets a new
    // row in place of the gap, and the others only update which selection
    // holds them. Anything else changed meanwhile: a plain redraw.
    _settleDrop(gap) {
        const model = this._applet.getWindowModel();
        this._model = model;
        if (model.merged !== this.merged || model.columns.length !== this._columns.length ||
            model.columns.some((col, i) => col.key !== this._columns[i].key)) {
            this._build();
            return;
        }
        if (this._selected && this._selected.removing)
            this._select(null);
        let rebuild = false;
        model.columns.forEach((col, i) => {
            const column = this._columns[i];
            const entries = new Set(col.entries);
            // Gone from the data (pushed over the limit): shrink away.
            for (const row of column.rows) {
                if (!row.removing && !entries.has(row.entry))
                    this._shrinkRow(row);
            }
            const have = new Set(column.rows.filter(r => !r.removing).map(r => r.entry));
            const missing = col.entries.filter(e => !have.has(e));
            if (missing.length === 1 && column === gap.column && gap.actor.get_parent() === column.list) {
                const row = new Row(this, col, missing[0]);
                row.actor.visible = row.setSearch(this._query);
                column.list.insert_child_above(row.actor, gap.actor);
                gap.actor.destroy();
            } else if (missing.length > 0) {
                rebuild = true;
            }
            // The rows in the order the list shows them (the array stays the
            // same object: rows that shrink away take themselves out of it).
            const ordered = column.list.get_children().map(a => a._delegate).filter(r => r instanceof Row);
            column.rows.splice(0, column.rows.length, ...ordered);
            const order = column.rows.filter(r => !r.removing).map(r => r.entry);
            if (order.length !== col.entries.length || order.some((e, j) => e !== col.entries[j]))
                rebuild = true;
            for (const row of column.rows)
                row.setState(col);
            this._updateEmpty(column);
        });
        if (this._gap === gap)
            this._gap = null;
        if (rebuild) {
            this._build();
            return;
        }
        if (this._pendingFocus) {
            const { colKey, key } = this._pendingFocus;
            this._pendingFocus = null;
            const c = this._columns.findIndex(col => col.key === colKey);
            const r = c >= 0 ? this._shownRows(c).findIndex(row => row.entry.key === key) : -1;
            if (r >= 0)
                this._focus = { col: c, row: r };
        }
        this._focusRow(this._focus.col, this._focus.row, false);
    }

    // The row goes away like a deleted one, but faster, and removes itself.
    _shrinkRow(row) {
        const column = this._columns.find(c => c.rows.includes(row));
        row.removing = true;
        const actor = row.actor;
        actor.reactive = false;
        actor.clip_to_allocation = true;
        actor.height = actor.height;
        let gone = false;
        actor.connect('destroy', () => {
            gone = true;
        });
        actor.ease({
            height: 0,
            margin_bottom: 0,
            opacity: 0,
            duration: DROP_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (column) {
                    const i = column.rows.indexOf(row);
                    if (i >= 0)
                        column.rows.splice(i, 1);
                }
                if (!gone)
                    actor.destroy();
            },
        });
    }

    // Move the drag actor into the gap. The gap may move meanwhile (rows
    // above it shrink), so the target is read on every frame. The actor is
    // taken from the drag (moved into the window, where the drag does not
    // destroy it) and fades out over the row the redraw puts there.
    // The content of the drag actor ends where the content of the row will
    // be: its own padding and border against the row's padding.
    _glide(actor, target, rowActor, done) {
        const inset = (node, side) => node.get_padding(side) + node.get_border_width(side);
        const dragNode = actor.get_theme_node();
        const rowNode = rowActor.get_theme_node();
        const dx = inset(rowNode, St.Side.LEFT) - inset(dragNode, St.Side.LEFT);
        const dy = inset(rowNode, St.Side.TOP) - inset(dragNode, St.Side.TOP);
        let [sx, sy] = actor.get_transformed_position();
        if (!Number.isFinite(sx) || !Number.isFinite(sy))
            [sx, sy] = [actor.x, actor.y];
        global.reparentActor(actor, this._backdrop);
        actor.set_position(sx, sy);
        let actorGone = false;
        actor.connect('destroy', () => {
            actorGone = true;
        });
        let targetGone = false;
        target.connect('destroy', () => {
            targetGone = true;
        });
        let [tx, ty] = [sx, sy];
        const timeline = new Clutter.Timeline({ duration: DROP_MS });
        timeline.set_progress_mode(Clutter.AnimationMode.EASE_OUT_QUAD);
        timeline.connect('new-frame', () => {
            if (!this.isOpen || actorGone)
                return;
            if (!targetGone) {
                const [x, y] = target.get_transformed_position();
                if (Number.isFinite(x) && Number.isFinite(y))
                    [tx, ty] = [x + dx, y + dy];
            }
            const p = timeline.get_progress();
            actor.set_position(Math.round(sx + (tx - sx) * p), Math.round(sy + (ty - sy) * p));
        });
        timeline.connect('completed', () => {
            this._flight = null;
            if (!this.isOpen)
                return;
            done();
            if (actorGone)
                return;
            actor.set_position(tx, ty);
            actor.ease({
                opacity: 0,
                duration: FADE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: () => {
                    if (!actorGone)
                        actor.destroy();
                },
            });
        });
        this._flight = timeline;
        timeline.start();
    }

    // The data side of a drop: the entry goes where the gap is. A drop on
    // the favorites tab (no gap) puts it on top.
    transfer(row, toKey) {
        const gap = this._gap && this._gap.column.key === toKey ? this._gap : null;
        if (toKey === 'favorites') {
            // A copy, or a favorite in another place. The keyboard
            // position stays where it is.
            if (!gap)
                this._scrollFavTop = true;
            this._applet.windowAddFavorite(row.entry, gap ? gap.before : undefined);
            return;
        }
        let before = gap ? gap.before : undefined;
        if (before === undefined) {
            const col = this._model.columns.find(c => c.key === toKey);
            const first = col ? col.entries.find(e => e.key !== row.entry.key) : null;
            before = first ? first.key : null;
        }
        // The keyboard position follows the entry into the column.
        this._pendingFocus = { colKey: toKey, key: row.entry.key };
        this._applet.windowTransfer(row.entry, row.colKey, toKey, before);
        this.refresh();
    }

    // ---- drop gap ----------------------------------------------------------
    //
    // While an entry is dragged over a column, the rows there move apart
    // where it would land (the opposite of a delete). The place follows the
    // pointer, and the list scrolls when the pointer is near its top or
    // bottom edge.

    showDropGap(key, source) {
        const column = this._columns.find(c => c.key === key);
        if (!column)
            return;
        this._gapSource = source;
        const [, y] = global.get_pointer();
        this._gapScroll(column, y);
        const rows = column.rows.filter(r => r.shown);
        const index = this._dropIndex(column, rows, y);
        if (this._gap && this._gap.column === column && this._gap.index === index)
            return;
        this.hideDropGap(false);
        const next = rows[index];
        const after = rows.slice(index).find(r => r.entry.key !== source.entry.key);
        const box = source.actor.get_allocation_box();
        const height = Math.max(24, box.y2 - box.y1);
        const actor = new St.Widget({ style_class: 'wayclip-drop-gap', x_expand: true, height: 0, opacity: 0 });
        column.list.insert_child_below(actor, next ? next.actor : column.empty);
        actor.ease({ height, margin_bottom: ROW_GAP, opacity: 255, duration: COLLAPSE_MS,
                     mode: Clutter.AnimationMode.EASE_OUT_QUAD });
        this._gap = { column, actor, index, before: after ? after.entry.key : null };
    }

    // stopScroll: also stop scrolling at the edge (the drag left the column).
    hideDropGap(stopScroll = true) {
        if (stopScroll && this._gapScrollTimer) {
            GLib.source_remove(this._gapScrollTimer);
            this._gapScrollTimer = 0;
        }
        if (!this._gap)
            return;
        const actor = this._gap.actor;
        this._gap = null;
        let gone = false;
        actor.connect('destroy', () => {
            gone = true;
        });
        actor.ease({
            height: 0,
            margin_bottom: 0,
            opacity: 0,
            duration: COLLAPSE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (!gone)
                    actor.destroy();
            },
        });
    }

    // The place under the pointer, from where the rows would be without a
    // gap: each row counts with its own height, so the gap itself does not
    // move the place it marks.
    _dropIndex(column, rows, stageY) {
        const [ok, , y] = column.list.transform_stage_point(0, stageY);
        if (!ok)
            return 0;
        const spacing = ROW_GAP;
        let top = 0;
        for (let i = 0; i < rows.length; i++) {
            const box = rows[i].actor.get_allocation_box();
            const h = box.y2 - box.y1;
            if (y < top + h / 2)
                return i;
            top += h + spacing;
        }
        return rows.length;
    }

    // Near the top or bottom edge of the list, scroll it while the pointer
    // stays there (a drag sends no motion while the pointer rests).
    _gapScroll(column, stageY) {
        const [, sy] = column.scroll.get_transformed_position();
        const [, sh] = column.scroll.get_transformed_size();
        const edge = 32;
        this._gapScrollDir = stageY < sy + edge ? -1 : stageY > sy + sh - edge ? 1 : 0;
        this._gapScrollColumn = column;
        if (!this._gapScrollDir || this._gapScrollTimer)
            return;
        this._gapScrollTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            const col = this._gapScrollColumn;
            if (!this.isOpen || !this._gapScrollDir || !this._gap || this._gap.column !== col) {
                this._gapScrollTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            const adj = col.scroll.get_vscroll_bar().get_adjustment();
            const value = Math.max(adj.lower, Math.min(adj.value + this._gapScrollDir * 12, adj.upper - adj.page_size));
            if (value !== adj.value) {
                adj.value = value;
                this.showDropGap(col.key, this._gapSource);
            }
            return GLib.SOURCE_CONTINUE;
        });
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

    // ---- clocks ------------------------------------------------------------

    // A small clock face for a sensitive entry: a ring, and inside it a
    // sector that shrinks clockwise as the time runs out. Redrawn twice a
    // second while the window is open.
    addClock(sensitive) {
        const area = new St.DrawingArea({ style_class: 'wayclip-clock', y_align: Clutter.ActorAlign.CENTER });
        area.connect('repaint', () => {
            const cr = area.get_context();
            const [w, h] = area.get_surface_size();
            const c = area.get_theme_node().get_foreground_color();
            cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255);
            const scale = scaleFactor();
            const cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - scale;
            cr.setLineWidth(1.2 * scale);
            cr.arc(cx, cy, r, 0, 2 * Math.PI);
            cr.stroke();
            const left = Math.max(0, Math.min(1, (sensitive.expires - GLib.get_monotonic_time()) / sensitive.duration));
            if (left > 0) {
                cr.moveTo(cx, cy);
                cr.arc(cx, cy, r - 2 * scale, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * left);
                cr.closePath();
                cr.fill();
            }
            cr.$dispose();
        });
        this._clocks.push(area);
        area.connect('destroy', () => {
            const i = this._clocks.indexOf(area);
            if (i >= 0)
                this._clocks.splice(i, 1);
        });
        if (!this._clockTimer) {
            this._clockTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                if (!this.isOpen || this._clocks.length === 0) {
                    this._clockTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                for (const a of this._clocks)
                    a.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        }
        return area;
    }

    // ---- privacy -----------------------------------------------------------

    toggleContents() {
        this.contentsHidden = !this.contentsHidden;
        for (const column of this._columns) {
            for (const row of column.rows)
                row.setBlurred(this.contentsHidden);
        }
        if (this._viewer) {
            for (const b of this._viewer.blur)
                b.enabled = this.contentsHidden;
            this._viewer.hints.text = this._viewerHints();
        }
        this._updateHints();
        this._updatePrivacyButton();
    }

    _updatePrivacyButton() {
        const hidden = this.contentsHidden;
        this._privacyButton.child = icon(hidden ? 'wayclip-hidden-symbolic' : 'wayclip-view-symbolic', 16);
        toggleClass(this._privacyButton, 'wayclip-privacy-on', hidden);
    }

    _viewerHints() {
        return [_('Enter: set and close'),
            this.contentsHidden ? _('X: show contents') : _('X: hide contents'), _('Esc: back')].join(' · ');
    }

    // ---- search ------------------------------------------------------------

    // K: the search line with the last query, selected, so that typing
    // replaces it and the arrows keep it.
    _startSearch() {
        this._searching = true;
        this._searchBar.show();
        this._updateHints();
        // While hidden, the last query is not shown either. It is kept for
        // later unless something else is searched.
        this._keptQuery = this.contentsHidden ? this._lastQuery : null;
        this._entry.text = this.contentsHidden ? '' : this._lastQuery;
        this._entry.grab_key_focus();
        this._entry.clutter_text.set_selection(0, -1);
        this._applySearch(true);
    }

    // Esc: everything is shown again, the keyboard position stays on the
    // entry it was on.
    _endSearch() {
        const row = this._currentRow();
        this._lastQuery = this._entry.text || this._keptQuery || '';
        this._keptQuery = null;
        this._searching = false;
        this._searchBar.hide();
        this._updateHints();
        this._applySearch(false);
        const c = this._focus.col;
        const index = row ? this._shownRows(c).indexOf(row) : -1;
        this._focusRow(c, Math.max(0, index), false);
        if (row && index >= 0)
            this._afterLayout(row.actor, () => this._scrollTo(this._columns[c].scroll, row.actor));
    }

    get _query() {
        return this._searching ? fold(this._entry.text) : '';
    }

    // Filter the rows by the query. With top, start again at the first
    // match.
    _applySearch(top) {
        const q = this._query;
        for (const column of this._columns) {
            for (const row of column.rows) {
                if (row.removing)
                    continue;
                row.actor.visible = row.setSearch(q);
            }
            this._updateEmpty(column);
            if (top)
                column.scroll.get_vscroll_bar().get_adjustment().value = 0;
        }
        if (!top)
            return;
        // Stay in the column unless it has no match and another one has.
        let c = this._focus.col;
        if (this._shownRows(c).length === 0) {
            const other = this._columns.findIndex((col, i) => this._shownRows(i).length > 0);
            if (other >= 0)
                c = other;
        }
        this._focusRow(c, 0, false);
        this._favoritesFollowKeys();
    }

    // ---- viewer ------------------------------------------------------------

    // The whole text of an entry, over the window. A child of the backdrop,
    // not of the dialog, so that a redraw of the lists keeps it.
    showViewer(row) {
        const kind = row.entry.kind;
        if (!this.isOpen || this._viewer || (kind !== 'text' && kind !== 'image' && kind !== 'files'))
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
        const titleLabel = label(kind === 'files' ? _('Copied files') : _('Whole text'), 'wayclip-title');
        titleBox.add_child(titleLabel);
        header.add_child(titleBox);
        const hints = label(this._viewerHints(), 'wayclip-hint');
        header.add_child(hints);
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
            const blur = this._fillImageViewer(box, titleLabel, row.entry, monitor);
            this._backdrop.add_child(scrim);
            // Sized by its content: place it once it is on the stage and
            // has its style.
            const [, width] = box.get_preferred_width(-1);
            const [, height] = box.get_preferred_height(width);
            box.set_position(monitor.x + Math.round((monitor.width - width) / 2),
                             monitor.y + Math.round((monitor.height - height) / 2));
            this._viewer = { actor: scrim, scroll: null, row, hints, blur };
            this.rowFocused(row);
            return;
        }

        const text = row.entry.text;
        const shown = this._viewerText(row.entry);
        if (shown.start > 0) {
            box.add_child(label(_('Showing characters %s to %s of %s.')
                .format((shown.start + 1).toLocaleString(), (shown.start + shown.text.length).toLocaleString(),
                    text.length.toLocaleString()), 'wayclip-viewer-note'));
        } else if (shown.text.length < text.length) {
            box.add_child(label(_('Showing the first %s of %s characters.')
                .format(shown.text.length.toLocaleString(), text.length.toLocaleString()), 'wayclip-viewer-note'));
        }

        const scroll = new St.ScrollView({
            style_class: 'wayclip-viewer-scroll',
            x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        const content = new St.BoxLayout({ vertical: true, x_expand: true });
        const body = new St.Label({ style_class: 'wayclip-viewer-text', x_expand: true });
        const ct = body.clutter_text;
        ct.line_wrap = true;
        ct.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        ct.ellipsize = Pango.EllipsizeMode.NONE;
        let first = -1;
        const q = this._query;
        if (q) {
            const m = markMatches(shown.text, shown.fm || foldMapped(shown.text), q, VIEW_MARKS);
            ct.set_markup(m.markup);
            first = m.first;
        } else {
            ct.text = shown.text;
        }
        content.add_child(body);
        scroll.add_actor(content);
        // On the view, not on the text, which can be taller than a texture.
        const blur = addBlur(scroll, TEXT_BLUR, this.contentsHidden);
        box.add_child(scroll);

        const width = Math.round(Math.min(1100, monitor.width * 0.8));
        const height = Math.round(monitor.height * 0.85);
        box.set_size(width, height);
        box.set_position(monitor.x + Math.round((monitor.width - width) / 2),
                         monitor.y + Math.round((monitor.height - height) / 2));

        // Scroll the first match into view, a third from the top.
        if (first > 0) {
            this._afterLayout(body, () => {
                const [ok, , y] = ct.position_to_coords(codePoints(shown.text.slice(0, first)));
                if (!ok)
                    return;
                const adj = scroll.get_vscroll_bar().get_adjustment();
                const [, by] = body.get_position();
                adj.value = Math.max(adj.lower, Math.min(by + y - adj.page_size / 3, adj.upper - adj.page_size));
            });
        }

        this._backdrop.add_child(scrim);
        this._viewer = { actor: scrim, scroll, row, hints, blur };
        this.rowFocused(row);
    }

    // The part of a long text the viewer shows: the beginning, or with a
    // search whose first match lies further, the part around it.
    // Returns { text, start, fm } (fm: foldMapped(text) when computed).
    _viewerText(entry) {
        const text = entry.text;
        const q = this._query;
        const head = text.slice(0, bytesEnd(text, 0, VIEW_BYTES));
        if (head.length === text.length || !q)
            return { text: head, start: 0, fm: null };
        const fm = foldMapped(head);
        const at = foldedText(entry).indexOf(q);
        if (at < 0 || fm.text.includes(q))
            return { text: head, start: 0, fm };
        // Folding only shortens, so the match lies at `at` or later in the
        // text: look from a little before it on.
        const margin = 1000;
        let start = Math.max(0, at - margin);
        for (let tries = 0; tries < 20 && start < text.length; tries++) {
            if (start > 0 && /[\udc00-\udfff]/.test(text[start]))
                start++;
            const end = bytesEnd(text, start, VIEW_BYTES);
            const part = text.slice(start, end);
            const pfm = foldMapped(part);
            if (pfm.text.includes(q)) {
                if (end < text.length)
                    return { text: part, start, fm: pfm };
                // Near the end: show as much of the end as fits.
                const last = bytesStart(text, text.length, VIEW_BYTES);
                const tail = text.slice(last);
                return { text: tail, start: last, fm: foldMapped(tail) };
            }
            start = Math.max(start + 1, end - margin);
        }
        return { text: head, start: 0, fm };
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
        const bin = new St.Bin({ style_class: 'wayclip-viewer-image', child: actor,
                                 x_expand: true, y_expand: true });
        box.add_child(bin);
        return addBlur(bin, IMAGE_BLUR, this.contentsHidden);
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
        case Clutter.KEY_x:
        case Clutter.KEY_X:
        case Clutter.KEY_F2:
            this.toggleContents();
            break;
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

    // Run fn after the next layout pass (in an idle after the frame: the
    // layout must not be disturbed while it runs).
    _afterLayout(actor, fn) {
        // A redraw of the lists may destroy the actor meanwhile.
        let gone = false;
        const destroyId = actor.connect('destroy', () => {
            gone = true;
        });
        actor.queue_relayout();
        Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (gone)
                    return GLib.SOURCE_REMOVE;
                actor.disconnect(destroyId);
                if (this.isOpen && actor.mapped)
                    fn();
                return GLib.SOURCE_REMOVE;
            });
            return false;
        });
    }

    // ---- keyboard ----------------------------------------------------------

    // The rows the keyboard moves through: not filtered out, not going away.
    _shownRows(c) {
        const column = this._columns[c];
        return column ? column.rows.filter(r => r.shown) : [];
    }

    rowFocused(row) {
        for (let c = 0; c < this._columns.length; c++) {
            const r = this._shownRows(c).indexOf(row);
            if (r >= 0) {
                this._focus = { col: c, row: r };
                this._select(row);
                return;
            }
        }
    }

    // The keyboard position is drawn by a style class: while searching, the
    // key focus stays in the search line.
    _select(row) {
        if (this._selected === row)
            return;
        if (this._selected)
            this._selected.actor.remove_style_class_name('wayclip-row-selected');
        this._selected = row;
        if (row)
            row.actor.add_style_class_name('wayclip-row-selected');
    }

    _focusRow(c, r, scroll = true) {
        const column = this._columns[c];
        if (!column)
            return;
        const rows = this._shownRows(c);
        if (rows.length === 0) {
            this._focus = { col: c, row: 0 };
            this._select(null);
            // Keep keys working on an empty column.
            if (this._searching)
                this._entry.grab_key_focus();
            else
                this._dialog.grab_key_focus();
            return;
        }
        r = Math.max(0, Math.min(r, rows.length - 1));
        this._focus = { col: c, row: r };
        const row = rows[r];
        this._select(row);
        if (this._searching)
            this._entry.grab_key_focus();
        else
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
        return this._shownRows(this._focus.col)[this._focus.row] || null;
    }

    // The row under the mouse pointer. One that is being deleted stands for
    // the row that slides into its place.
    _rowAtPointer() {
        const [x, y] = global.get_pointer();
        let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        while (actor && !(actor._delegate instanceof Row))
            actor = actor.get_parent();
        if (!actor)
            return null;
        const row = actor._delegate;
        if (row.shown)
            return row;
        const column = this._columns.find(c => c.rows.includes(row));
        if (!column)
            return null;
        const i = column.rows.indexOf(row);
        return column.rows.slice(i + 1).find(r => r.shown) || null;
    }

    // Clutter updates the hover only when the pointer moves: show the row
    // that slid under a resting pointer as hovered, until the next motion.
    _hoverAtPointer() {
        const row = this._rowAtPointer();
        if (!row || row.actor.hover)
            return;
        row.actor.hover = true;
        this._forcedHover = row;
    }

    // Del and F: the row under the mouse, unless the keyboard moved since the
    // mouse did; otherwise the keyboard position (the first row at first).
    _targetRow() {
        if (!this._keyboardMoved) {
            const row = this._rowAtPointer();
            if (row)
                return row;
        }
        return this._currentRow();
    }

    _moveKey(sym) {
        const { col, row } = this._focus;
        const ncols = this._columns.length;
        switch (sym) {
        case Clutter.KEY_Up:
            this._focusRow(col, row - 1);
            return true;
        case Clutter.KEY_Down:
            this._focusRow(col, row + 1);
            return true;
        case Clutter.KEY_Page_Up:
            this._focusRow(col, row - 8);
            return true;
        case Clutter.KEY_Page_Down:
            this._focusRow(col, row + 8);
            return true;
        case Clutter.KEY_Tab:
            this._focusRow((col + 1) % ncols, row);
            return true;
        case Clutter.KEY_ISO_Left_Tab:
            this._focusRow((col + ncols - 1) % ncols, row);
            return true;
        }
        if (this._searching)
            return false;
        switch (sym) {
        case Clutter.KEY_Home:
            this._focusRow(col, 0);
            return true;
        case Clutter.KEY_End:
            this._focusRow(col, Number.MAX_SAFE_INTEGER);
            return true;
        case Clutter.KEY_Left:
            this._focusRow((col + ncols - 1) % ncols, row);
            return true;
        case Clutter.KEY_Right:
            this._focusRow((col + 1) % ncols, row);
            return true;
        }
        return false;
    }

    _onCapturedEvent(actor, event) {
        const type = event.type();
        if (type === Clutter.EventType.MOTION) {
            if (this._favTab) {
                const [x, y] = event.get_coords();
                this._setFavoritesHover(this._inFavorites(x, y));
            }
            this._keyboardMoved = false;
            if (this._forcedHover) {
                this._forcedHover.actor.sync_hover();
                this._forcedHover = null;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (type !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        if (this._viewer)
            return this._viewerKey(event);

        const sym = event.get_key_symbol();
        if ((sym === Clutter.KEY_z || sym === Clutter.KEY_Z) &&
            (event.get_state() & Clutter.ModifierType.CONTROL_MASK)) {
            this.undoDelete();
            return Clutter.EVENT_STOP;
        }
        if (this._moveKey(sym)) {
            this._keyboardMoved = true;
            this._favoritesFollowKeys();
            return Clutter.EVENT_STOP;
        }

        // While searching, the search line gets every other key except these.
        if (this._searching) {
            switch (sym) {
            case Clutter.KEY_Escape:
                this._endSearch();
                return Clutter.EVENT_STOP;
            case Clutter.KEY_Return:
            case Clutter.KEY_KP_Enter: {
                const r = this._currentRow();
                if (r && this._revealed(r))
                    this.activateRow(r);
                return Clutter.EVENT_STOP;
            }
            case Clutter.KEY_F3: {
                const r = this._currentRow();
                if (r && this._revealed(r))
                    this.showViewer(r);
                return Clutter.EVENT_STOP;
            }
            case Clutter.KEY_F2:
                this.toggleContents();
                return Clutter.EVENT_STOP;
            case Clutter.KEY_Delete:
            case Clutter.KEY_KP_Delete: {
                // Deletes a row only where it would delete no text.
                const ct = this._entry.clutter_text;
                const pos = ct.get_cursor_position();
                if (ct.get_selection() || (pos >= 0 && pos < codePoints(ct.text)))
                    return Clutter.EVENT_PROPAGATE;
                const r = this._targetRow();
                if (r && this._revealed(r))
                    this.deleteRow(r);
                return Clutter.EVENT_STOP;
            }
            }
            return Clutter.EVENT_PROPAGATE;
        }

        switch (sym) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_space: {
            const r = this._currentRow();
            if (r && this._revealed(r))
                this.activateRow(r);
            return Clutter.EVENT_STOP;
        }
        case Clutter.KEY_k:
        case Clutter.KEY_K:
            this._startSearch();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_x:
        case Clutter.KEY_X:
        case Clutter.KEY_F2:
            this.toggleContents();
            return Clutter.EVENT_STOP;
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
            if (r && this._revealed(r))
                this.showViewer(r);
            return Clutter.EVENT_STOP;
        }
        case Clutter.KEY_Delete:
        case Clutter.KEY_KP_Delete:
        case Clutter.KEY_BackSpace: {
            const r = this._targetRow();
            if (r && this._revealed(r))
                this.deleteRow(r);
            return Clutter.EVENT_STOP;
        }
        case Clutter.KEY_f:
        case Clutter.KEY_F: {
            const r = this._targetRow();
            if (r && r.colKey !== 'favorites' && this.canAddFavorite(r.entry)) {
                this._favFlash = true;
                this._scrollFavTop = true;
                this._applet.windowAddFavorite(r.entry);
            }
            return Clutter.EVENT_STOP;
        }
        }
        return Clutter.EVENT_PROPAGATE;
    }
};
