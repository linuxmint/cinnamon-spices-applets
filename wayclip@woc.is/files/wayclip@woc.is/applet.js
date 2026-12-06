// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 woc.is

// Wayclip - clipboard history for Cinnamon on Wayland.
//
// Runs inside the Cinnamon process (the compositor) and listens to
// MetaSelection::owner-changed. No timers poll the clipboard: the only timer
// is a one-shot debounce for the primary selection, re-armed by each event.

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const St = imports.gi.St;
const Meta = imports.gi.Meta;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Cinnamon = imports.gi.Cinnamon;

const Gettext = imports.gettext;

const UUID = 'wayclip@woc.is';
// getCurrentExtension() is the current API; older Cinnamon exposes the
// applet's modules through appletManager.
const Me = imports.ui.extension.getCurrentExtension
    ? imports.ui.extension.getCurrentExtension()
    : { imports: imports.ui.appletManager.applets[UUID] };
const ClipWindow = Me.imports.clipwindow;
const Store = Me.imports.store;

function _(str) {
    return Gettext.dgettext(UUID, str);
}

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const PRIMARY = Meta.SelectionType.SELECTION_PRIMARY;

// Text MIME types in order of preference.
const TEXT_MIMES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING', 'TEXT'];
const TEXT_OUT_MIME = 'text/plain;charset=utf-8';
const IMAGE_MIME = 'image/png';
// Offered by KeePassXC and other password managers for secrets.
const SENSITIVE_MIMES = ['x-kde-passwordManagerHint'];

// Primary selection is re-claimed while a mouse selection is being dragged.
// Read it only once it has been quiet for this long.
const PRIMARY_SETTLE_MS = 350;

const ICON_ACTIVE = 'wayclip-symbolic';
const ICON_PAUSED = 'wayclip-paused-symbolic';

function keyOf(type) {
    return type === PRIMARY ? 'primary' : 'clipboard';
}

function typeOf(key) {
    return key === 'primary' ? PRIMARY : CLIPBOARD;
}

function pngSize(bytes) {
    const d = bytes.get_data();
    if (!d || d.length < 24 || d[0] !== 0x89 || d[1] !== 0x50 || d[2] !== 0x4e || d[3] !== 0x47)
        return [0, 0];
    const u32 = o => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
    return [u32(16), u32(20)];
}

// Parse `zbarimg --xml` output into a list of decoded strings.
function parseZbarXml(xml) {
    const codes = [];
    if (!xml)
        return codes;
    const decoder = new TextDecoder('utf-8');
    const re = /<data([^>]*)>([\s\S]*?)<\/data>/g;
    let m;
    while ((m = re.exec(xml)) !== null) {
        // A CDATA section cannot hold "]]>", zbar splits it into several.
        let raw = m[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
        if (/format=['"]base64['"]/.test(m[1])) {
            try {
                raw = decoder.decode(GLib.base64_decode(raw.trim()));
            } catch (e) {
                continue;
            }
        }
        if (raw.length > 0 && !codes.includes(raw))
            codes.push(raw);
    }
    return codes;
}

// A history entry shares its payload (bytes are immutable) with its copies.
function copyEntry(entry) {
    const { kind, text, mime, bytes, width, height, qr, key } = entry;
    return { kind, text, mime, bytes, width, height, qr, key };
}

class WayclipApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        // appletManager sets _uuid only after the constructor returns, but
        // addXletHotKey() below keys the binding by it.
        this._uuid = metadata.uuid;
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._destroyed = false;
        this._hist = { clipboard: [], primary: [] };
        // Key of the entry currently owning each selection, or null when
        // unknown (not read, sensitive, unsupported type).
        this._current = { clipboard: null, primary: null };
        // Sources we installed ourselves, to recognise our own echo.
        this._ownSource = { clipboard: null, primary: null };
        this._cancellables = { clipboard: null, primary: null };
        this._primaryTimer = 0;
        this._restoreIdle = 0;
        this._qrSeq = 0;
        this._lastEventTime = { clipboard: 0, primary: 0 };

        this._bindLocale(metadata);
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        for (const k of ['track-clipboard', 'track-primary', 'merge-selections', 'drag-action'])
            this.settings.bind(k, k.replace(/-/g, '_'), this._onModeChanged);
        for (const k of ['history-size', 'primary-history-size'])
            this.settings.bind(k, k.replace(/-/g, '_'), this._trimHistory);
        for (const k of ['capture-images', 'skip-sensitive', 'restore-on-owner-loss',
                         'max-text-kb', 'max-image-mb', 'debug-log', 'zbar-available'])
            this.settings.bind(k, k.replace(/-/g, '_'));
        this.settings.bind('decode-qr', 'decode_qr', this._onQrAvailabilityChanged);
        this.settings.bind('hotkey-show', 'hotkey_show', this._bindHotkey);
        this.settings.bind('persist-history', 'persist_history', this._onPersistChanged);
        // A "custom" settings type (full-path widget in settings_widgets.py)
        // cannot be bound; read it through the history_dir accessors instead.
        this.settings.connect('changed::history-dir', () => this._onHistoryDirChanged());

        // History on disk. Nothing is saved before the stored history has
        // been loaded, or the first save would overwrite it.
        this._storeReady = false;
        this._store = new Store.HistoryStore(() => this._hist,
            m => this._log(m), m => this._logError(m));
        if (!this.history_dir)
            this.history_dir = Store.defaultDir().get_uri();    // show the real default
        this._store.setDir(this._historyDirFile());

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._window = new ClipWindow.ClipWindow(this);

        // zbarimg (zbar-tools) can be installed or removed at any time. Watch
        // where the package puts it with a file monitor (inotify), not by
        // checking repeatedly. The lookup itself is asynchronous.
        this._zbarimg = null;
        const zbarFile = Gio.File.new_for_path('/usr/bin/zbarimg');
        this._zbarMonitor = zbarFile.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._zbarMonitor.connect('changed', () => this._onQrAvailabilityChanged());
        this._onQrAvailabilityChanged();

        this._selection = global.display.get_selection();
        this._ownerChangedId = this._selection.connect('owner-changed',
            this._onOwnerChanged.bind(this));

        this._bindHotkey();
        this._updateIcon();
        this._log('started');

        // Pick up what the selections hold right now, so that the window can
        // highlight it before the next copy.
        this._capture(CLIPBOARD, true);
        this._capture(PRIMARY, true);

        if (this.persist_history)
            this._loadHistory();
    }

    // ---- lifecycle -------------------------------------------------------

    // Translations live next to the install: ~/.local/share/locale for a
    // user install (Spices, install.sh), /usr/share/locale for the .deb.
    // appletManager binds the domain to ~/.local after main() returns, so a
    // system install binds again once that has happened.
    _bindLocale(metadata) {
        if (!metadata.path || !metadata.path.startsWith('/usr/'))
            return;
        Gettext.bindtextdomain(UUID, '/usr/share/locale');
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            Gettext.bindtextdomain(UUID, '/usr/share/locale');
            if (!this._destroyed)
                this._updateIcon();
            return GLib.SOURCE_REMOVE;
        });
    }

    on_applet_removed_from_panel() {
        this._destroyed = true;
        this._window.close();
        this._zbarMonitor.cancel();
        if (this.persist_history && this._storeReady)
            this._store.flush();
        else
            this._store.cancel();
        Main.keybindingManager.removeXletHotKey(this, 'show-history');
        if (this._ownerChangedId) {
            this._selection.disconnect(this._ownerChangedId);
            this._ownerChangedId = 0;
        }
        this._cancelPending('clipboard');
        this._cancelPending('primary');
        if (this._restoreIdle) {
            GLib.source_remove(this._restoreIdle);
            this._restoreIdle = 0;
        }
        this._hist = { clipboard: [], primary: [] };
        this.menu.removeAll();
        this.settings.finalize();
    }

    on_applet_clicked() {
        if (!this.menu.isOpen)
            this._buildMenu();
        this.menu.toggle();
    }

    _bindHotkey() {
        // Also allowed in SYSTEM_MODAL, so the same key closes the window; but
        // it never opens the window over somebody else's modal.
        Main.keybindingManager.addXletHotKey(this, 'show-history', this.hotkey_show, () => {
            if (this._window.isOpen) {
                this._window.close();
                return;
            }
            const mode = Main.actionMode;
            if (mode === Cinnamon.ActionMode.SYSTEM_MODAL)
                return;
            if (this.menu.isOpen)
                this.menu.close();
            this._window.open();
        }, undefined, Cinnamon.ActionMode.NORMAL | Cinnamon.ActionMode.POPUP | Cinnamon.ActionMode.SYSTEM_MODAL);
    }

    _log(msg) {
        if (this.debug_log)
            global.log(`[wayclip] ${msg}`);
    }

    _logError(msg) {
        global.logError(`[wayclip] ${msg}`);
    }

    // The selection state changed (what is current).
    _changed() {
        this._window.refresh();
    }

    // The history itself changed: redraw and save.
    _historyChanged() {
        this._changed();
        if (this.persist_history && this._storeReady)
            this._store.scheduleSave();
    }

    // ---- history on disk -------------------------------------------------

    get history_dir() {
        return this.settings.getValue('history-dir');
    }

    set history_dir(value) {
        this.settings.setValue('history-dir', value);
    }

    _historyDirFile() {
        // The settings dialog stores a URI; a plain path works as well.
        return this.history_dir ? Gio.File.new_for_commandline_arg(this.history_dir) : Store.defaultDir();
    }

    async _loadHistory() {
        let state;
        try {
            state = await this._store.load();
        } catch (e) {
            this._logError(`history load failed: ${e.message}`);
            state = { clipboard: [], primary: [] };
        }
        if (this._destroyed)
            return;
        // What was captured meanwhile stays on top; stored entries follow.
        for (const k of ['clipboard', 'primary']) {
            const seen = new Set(this._hist[k].map(e => e.key));
            for (const e of state[k]) {
                if (!seen.has(e.key))
                    this._hist[k].push(e);
            }
        }
        this._storeReady = true;
        this._trimHistory();    // also saves, which picks up the startup capture
    }

    _onPersistChanged() {
        if (this.persist_history) {
            if (!this._storeReady)
                this._loadHistory();
            else
                this._store.scheduleSave();
        } else {
            // Off means off: nothing of the history stays on disk.
            this._store.cancel();
            this._storeReady = false;
            this._store.wipe(this._store.dir);
        }
    }

    _onHistoryDirChanged() {
        const dir = this._historyDirFile();
        if (this._store.dir && dir.equal(this._store.dir))
            return;
        const old = this._store.dir;
        this._store.cancel();
        this._store.setDir(dir);
        this._log(`history dir: ${dir.get_path()}`);
        if (this.persist_history && this._storeReady) {
            // Moved: write the current history there, remove the old copy.
            this._store.scheduleSave();
            if (old)
                this._store.wipe(old);
        }
    }

    // ---- selection events ------------------------------------------------

    _onOwnerChanged(selection, type, source) {
        if (type !== CLIPBOARD && type !== PRIMARY)
            return;
        const k = keyOf(type);

        if (this.debug_log) {
            const now = GLib.get_monotonic_time();
            const dt = this._lastEventTime[k] ? Math.round((now - this._lastEventTime[k]) / 1000) : -1;
            this._lastEventTime[k] = now;
            const who = !source ? 'none' : (source === this._ownSource[k] ? 'own' : 'foreign');
            this._log(`owner-changed ${k} source=${who} dt=${dt}ms`);
        }

        // A newer owner makes any pending read for this selection obsolete.
        this._cancelPending(k);

        if (source && source === this._ownSource[k])
            return;    // our own set_owner()
        this._ownSource[k] = null;

        if (!source) {
            this._onOwnerLost(type);
            return;
        }

        if (type === PRIMARY) {
            this._primaryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PRIMARY_SETTLE_MS, () => {
                this._primaryTimer = 0;
                this._capture(PRIMARY);
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this._capture(CLIPBOARD);
        }
    }

    _cancelPending(k) {
        if (k === 'primary' && this._primaryTimer) {
            GLib.source_remove(this._primaryTimer);
            this._primaryTimer = 0;
        }
        if (this._cancellables[k]) {
            this._cancellables[k].cancel();
            this._cancellables[k] = null;
        }
    }

    _isTracked(k) {
        return k === 'primary' ? this.track_primary : this.track_clipboard;
    }

    // initial: the startup read; record it, but change no selection.
    async _capture(type, initial = false) {
        const k = keyOf(type);
        this._current[k] = null;
        this._changed();

        // An untracked selection is ignored completely: no history and, in
        // merge mode, no copying into the other selection either.
        if (!this._isTracked(k))
            return;

        const mimes = this._selection.get_mimetypes(type);
        if (this.skip_sensitive && mimes.some(m => SENSITIVE_MIMES.includes(m))) {
            this._log(`${k}: sensitive content skipped`);
            return;
        }

        const textMime = TEXT_MIMES.find(m => mimes.includes(m));
        const imageOk = this.capture_images && mimes.includes(IMAGE_MIME);
        if (!textMime && !imageOk) {
            this._log(`${k}: no supported type in [${mimes.join(', ')}]`);
            return;
        }

        const cancellable = new Gio.Cancellable();
        this._cancellables[k] = cancellable;
        let entry;
        try {
            if (textMime) {
                const limit = this.max_text_kb * 1024;
                const bytes = await this._transfer(type, textMime, limit, cancellable);
                if (bytes.get_size() > limit) {
                    this._log(`${k}: text over ${this.max_text_kb} KiB skipped`);
                    return;
                }
                const text = new TextDecoder('utf-8').decode(bytes.toArray());
                if (!text.trim())
                    return;
                entry = { kind: 'text', text, key: 't:' + text };
                this._log(`${k}: text ${bytes.get_size()} B (${textMime})`);
            } else {
                const limit = this.max_image_mb * 1024 * 1024;
                const bytes = await this._transfer(type, IMAGE_MIME, limit, cancellable);
                if (bytes.get_size() > limit) {
                    this._log(`${k}: image over ${this.max_image_mb} MiB skipped`);
                    return;
                }
                if (bytes.get_size() === 0)
                    return;
                const [width, height] = pngSize(bytes);
                entry = {
                    kind: 'image', mime: IMAGE_MIME, bytes, width, height, qr: null,
                    key: 'i:' + GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA1, bytes),
                };
                this._log(`${k}: image ${bytes.get_size()} B ${width}x${height}`);
            }
        } catch (e) {
            if (!e.matches || !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                this._logError(`${k}: read failed: ${e.message}`);
            return;
        } finally {
            if (this._cancellables[k] === cancellable)
                this._cancellables[k] = null;
        }

        if (this._destroyed)
            return;

        this._current[k] = entry.key;

        if (k === 'primary' && entry.key === this._current.clipboard) {
            // Selected with the mouse what Ctrl+C already holds (typically
            // Ctrl+C pressed within the settle time): it lives in the
            // clipboard column, no second entry.
            this._log('primary: same as clipboard, not recorded');
            this._changed();
            return;
        }

        entry = this._record(k, entry);

        if (k === 'clipboard' && !initial) {
            // Text is usually selected with the mouse before Ctrl+C: the copy
            // takes over the mouse-selection entry made just before it.
            const top = this._hist.primary[0];
            if (top && top.key === entry.key) {
                this._hist.primary.shift();
                this._log('clipboard: took over the latest mouse selection');
            }
        }
        this._historyChanged();

        if (this.merge_selections && !initial)
            this._syncTo(type === CLIPBOARD ? PRIMARY : CLIPBOARD, entry);
    }

    _transfer(type, mime, limit, cancellable) {
        return new Promise((resolve, reject) => {
            const out = Gio.MemoryOutputStream.new_resizable();
            // Read at most limit + 1 bytes: enough to tell that it is too big
            // without pulling a huge payload into the Cinnamon heap.
            this._selection.transfer_async(type, mime, limit + 1, out, cancellable, (sel, res) => {
                try {
                    sel.transfer_finish(res);
                    out.close(null);
                    resolve(out.steal_as_bytes());
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    // The owning client went away (app closed) or cleared the selection.
    _onOwnerLost(type) {
        const k = keyOf(type);
        const lastKey = this._current[k];
        this._current[k] = null;
        this._changed();

        if (type !== CLIPBOARD || !this.restore_on_owner_loss || !lastKey)
            return;
        // Only content that made it into the history (so never sensitive).
        const entry = this._findEntry(lastKey);
        if (!entry)
            return;

        if (this._restoreIdle)
            GLib.source_remove(this._restoreIdle);
        this._restoreIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._restoreIdle = 0;
            // Somebody else may have taken the clipboard in the meantime.
            if (!this._destroyed && this._selection.get_mimetypes(CLIPBOARD).length === 0) {
                this._log('clipboard owner gone, restoring last entry');
                this._setOwner(CLIPBOARD, entry);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- history ---------------------------------------------------------

    // Put an entry on top of list k; an entry with the same content moves up
    // instead of being duplicated. Returns the stored entry.
    _record(k, entry) {
        const list = this._hist[k];
        const idx = list.findIndex(e => e.key === entry.key);
        let stored;
        if (idx >= 0) {
            stored = list.splice(idx, 1)[0];
        } else {
            stored = entry;
            stored.origin = k;
            if (stored.kind === 'image' && stored.qr === null)
                this._decodeQr(stored);
        }
        stored.time = GLib.get_real_time();    // wall clock: stored on disk
        list.unshift(stored);
        this._trimHistory();
        return stored;
    }

    _trimHistory() {
        const max = { clipboard: this.history_size, primary: this.primary_history_size };
        for (const k of ['clipboard', 'primary']) {
            if (this._hist[k].length > max[k])
                this._hist[k].splice(max[k]);
        }
        this._historyChanged();
    }

    _findEntry(key) {
        return this._hist.clipboard.find(e => e.key === key) ||
               this._hist.primary.find(e => e.key === key) || null;
    }

    clearHistory() {
        this._hist = { clipboard: [], primary: [] };
        this._historyChanged();
        this._log('history cleared');
    }

    _mergedView() {
        const all = this._hist.clipboard.concat(this._hist.primary).sort((a, b) => b.time - a.time);
        const seen = new Set();
        return all.filter(e => !seen.has(e.key) && seen.add(e.key));
    }

    // ---- writing selections ----------------------------------------------

    _setOwner(type, entry) {
        const k = keyOf(type);
        const bytes = entry.kind === 'text'
            ? new GLib.Bytes(new TextEncoder().encode(entry.text))
            : entry.bytes;
        const source = Meta.SelectionSourceMemory.new(entry.kind === 'text' ? TEXT_OUT_MIME : entry.mime, bytes);
        // Must be set before set_owner(): owner-changed is emitted synchronously.
        this._ownSource[k] = source;
        this._selection.set_owner(type, source);
        this._current[k] = entry.key;
        this._changed();
    }

    _syncTo(type, entry) {
        // Already there: do not take the selection away from its owner
        // (GTK drops the visible text selection when it loses PRIMARY).
        if (this._current[keyOf(type)] === entry.key)
            return;
        this._log(`merge: copying to ${keyOf(type)}`);
        this._setOwner(type, entry);
    }

    // ---- window API (see clipwindow.js) ----------------------------------

    getWindowModel() {
        const merged = this.merge_selections;
        const dragMoves = this.drag_action === 'move';

        const qrEnabled = this._qrEnabled();
        if (qrEnabled)
            this._decodePending();

        if (merged) {
            return {
                merged, dragMoves,
                columns: [{
                    key: 'merged',
                    title: _('Merged clipboards'),
                    subtitle: _('Ctrl+V and middle click paste the same'),
                    icon: 'wayclip-symbolic',
                    entries: this._mergedView(),
                    current: this._current.clipboard,
                    other: null,
                    qrEnabled,
                    tracked: this.track_clipboard || this.track_primary,
                }],
            };
        }
        return {
            merged, dragMoves,
            columns: [{
                key: 'clipboard',
                title: _('Clipboard'),
                subtitle: 'Ctrl+C → Ctrl+V',
                icon: 'edit-paste-symbolic',
                entries: this._hist.clipboard,
                current: this._current.clipboard,
                other: this._current.primary,
                otherIcon: 'input-mouse-symbolic',
                qrEnabled,
                tracked: this.track_clipboard,
            }, {
                key: 'primary',
                title: _('Mouse selection'),
                subtitle: _('select → middle click'),
                icon: 'input-mouse-symbolic',
                entries: this._hist.primary,
                current: this._current.primary,
                other: this._current.clipboard,
                otherIcon: 'edit-paste-symbolic',
                qrEnabled,
                tracked: this.track_primary,
            }],
        };
    }

    // Only marks the entry as the active one; the order stays as the
    // entries arrived (it changes only by a drag to the other column).
    windowActivate(entry, colKey) {
        if (colKey === 'merged') {
            this._setOwner(CLIPBOARD, entry);
            this._setOwner(PRIMARY, entry);
        } else {
            this._setOwner(typeOf(colKey), entry);
        }
    }

    // Put the text of every code found in the image on top of the column
    // the image is in, first code topmost, and make that one active.
    windowAddCodes(image, colKey) {
        const codes = image.qr || [];
        if (codes.length === 0)
            return;
        const k = colKey === 'merged' ? image.origin : colKey;
        let top = null;
        for (let i = codes.length - 1; i >= 0; i--)
            top = this._record(k, { kind: 'text', text: codes[i], key: 't:' + codes[i] });
        this.windowActivate(top, colKey === 'merged' ? 'merged' : k);
        this._log(`window: ${codes.length} code(s) added to ${k}`);
    }

    windowTransfer(entry, fromKey, toKey) {
        const stored = this._record(toKey, copyEntry(entry));
        if (this.drag_action === 'move') {
            const list = this._hist[fromKey];
            const idx = list.findIndex(e => e.key === entry.key);
            if (idx >= 0)
                list.splice(idx, 1);
            this._historyChanged();
        }
        this._setOwner(typeOf(toKey), stored);
        this._log(`window: ${this.drag_action} ${fromKey} -> ${toKey}`);
    }

    windowDelete(entry, colKey) {
        for (const k of colKey === 'merged' ? ['clipboard', 'primary'] : [colKey]) {
            const list = this._hist[k];
            for (let i = list.length - 1; i >= 0; i--) {
                if (list[i].key === entry.key)
                    list.splice(i, 1);
            }
        }
        this._historyChanged();
    }

    // ---- QR codes --------------------------------------------------------

    _qrEnabled() {
        return this.decode_qr && this._zbarimg !== null;
    }

    // zbarimg appeared or vanished, or the setting changed.
    _onQrAvailabilityChanged() {
        Cinnamon.find_program_in_path('zbarimg', path => {
            if (this._destroyed)
                return;
            this._zbarimg = path || null;
            const available = this._zbarimg !== null;
            if (this.zbar_available !== available) {
                this.zbar_available = available;    // shown/hidden in the settings dialog
                this._log(`zbarimg ${available ? 'available' : 'missing'}`);
            }
            if (this._qrEnabled())
                this._decodePending();
            this._changed();
        });
    }

    // Images captured while detection was off or zbarimg missing.
    _decodePending() {
        for (const e of this._hist.clipboard.concat(this._hist.primary)) {
            if (e.kind === 'image' && e.qr === null)
                this._decodeQr(e);
        }
    }

    _decodeQr(entry) {
        const zbarimg = this._qrEnabled() && this._zbarimg;
        if (!zbarimg || entry._qrPending)
            return;
        entry._qrPending = true;

        // zbarimg wants a file. Keep it on tmpfs, private, and delete it at once.
        const dir = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'wayclip']);
        GLib.mkdir_with_parents(dir, 0o700);
        const file = Gio.File.new_for_path(GLib.build_filenamev([dir, `qr-${++this._qrSeq}.png`]));
        const removeFile = () => file.delete_async(GLib.PRIORITY_DEFAULT, null, (f, r) => {
            try { f.delete_finish(r); } catch (e) { /* already gone */ }
        });

        file.replace_contents_bytes_async(entry.bytes, null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null, (f, res) => {
                let proc;
                try {
                    f.replace_contents_finish(res);
                    proc = Gio.Subprocess.new([zbarimg, '--xml', '-q', f.get_path()],
                        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
                } catch (e) {
                    this._logError(`qr: ${e.message}`);
                    removeFile();
                    entry._qrPending = false;
                    entry.qr = [];    // do not retry a file that cannot be written
                    return;
                }
                proc.communicate_utf8_async(null, null, (p, r) => {
                    let stdout = '';
                    try {
                        [, stdout] = p.communicate_utf8_finish(r);
                    } catch (e) {
                        this._logError(`qr: ${e.message}`);
                    }
                    removeFile();
                    entry._qrPending = false;
                    if (this._destroyed)
                        return;
                    // Shared by every copy of this entry (see copyEntry).
                    entry.qr = parseZbarXml(stdout);
                    for (const k of ['clipboard', 'primary']) {
                        for (const e of this._hist[k]) {
                            if (e.key === entry.key)
                                e.qr = entry.qr;
                        }
                    }
                    this._log(`qr: ${entry.qr.length} code(s)`);
                    this._historyChanged();    // the result is stored too
                });
            });
    }

    // ---- panel menu ------------------------------------------------------

    _buildMenu() {
        this.menu.removeAll();

        const show = new PopupMenu.PopupIconMenuItem(_('Show clipboards'), 'wayclip-symbolic', St.IconType.SYMBOLIC);
        if (this.hotkey_show) {
            const accel = this.hotkey_show.split('::')[0]
                .replace(/<Primary>|<Control>/gi, 'Ctrl+').replace(/<Alt>/gi, 'Alt+')
                .replace(/<Shift>/gi, 'Shift+').replace(/<Super>/gi, 'Super+');
            show.label.text = _('Show clipboards (%s)').format(accel.replace(/\+([a-z])$/, (m, c) => '+' + c.toUpperCase()));
        }
        show.connect('activate', () => this._window.open());
        this.menu.addMenuItem(show);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addSwitch(_('Track Ctrl+C'), 'track_clipboard');
        this._addSwitch(_('Track mouse selection'), 'track_primary');
        this._addSwitch(_('Merge clipboards'), 'merge_selections');

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const clear = new PopupMenu.PopupIconMenuItem(_('Clear history'), 'edit-clear-all-symbolic', St.IconType.SYMBOLIC);
        clear.connect('activate', () => this.clearHistory());
        this.menu.addMenuItem(clear);
        const conf = new PopupMenu.PopupIconMenuItem(_('Settings…'), 'preferences-system-symbolic', St.IconType.SYMBOLIC);
        conf.connect('activate', () => this.configureApplet());
        this.menu.addMenuItem(conf);
    }

    _addSwitch(label, prop) {
        const item = new PopupMenu.PopupSwitchMenuItem(label, this[prop]);
        item.connect('toggled', (it, state) => {
            this[prop] = state;    // bound property: writes the setting
            this._onModeChanged();
        });
        this.menu.addMenuItem(item);
    }

    _onModeChanged() {
        this._updateIcon();
        this._changed();
    }

    _updateIcon() {
        const active = this.track_clipboard || this.track_primary;
        this.set_applet_icon_symbolic_name(active ? ICON_ACTIVE : ICON_PAUSED);
        this.set_applet_tooltip(active ? _('Wayclip – clipboard history') : _('Wayclip – tracking off'));
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new WayclipApplet(metadata, orientation, panelHeight, instanceId);
}
