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
// Files copied in a file manager (Nemo, Nautilus, Caja, Thunar): "copy" or
// "cut", then one URI per line. Muffin can offer one type per source, and
// this is the one file managers paste from.
const FILES_MIME = 'x-special/gnome-copied-files';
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
// A sensitive entry and its copies share one deadline.
function copyEntry(entry) {
    const { kind, text, mime, bytes, width, height, qr, key, sensitive, uris } = entry;
    return { kind, text, mime, bytes, width, height, qr, key, sensitive, uris };
}

// Put entry into list in front of the entry with key beforeKey (null: at
// the end), taking out an entry with the same content first. Returns its
// index.
function insertBefore(list, entry, beforeKey) {
    const old = list.findIndex(e => e.key === entry.key);
    if (old >= 0)
        list.splice(old, 1);
    let i = beforeKey === null ? list.length : list.findIndex(e => e.key === beforeKey);
    if (i < 0)
        i = 0;
    list.splice(i, 0, entry);
    return i;
}

// A time between the entries around a place in a list that is newest
// first, so that the order by time stays the order of the list.
function timeBetween(newer, older) {
    if (!newer)
        return GLib.get_real_time();
    if (!older)
        return newer.time - 1;
    return Math.floor((newer.time + older.time) / 2);
}

// A files entry from its URIs. Its text (the paths, one per line) is what
// search and the viewer use.
var filesEntry = function (uris) {
    const text = uris.map(u => {
        try {
            return Gio.File.new_for_uri(u).get_parse_name();
        } catch (e) {
            return u;
        }
    }).join('\n');
    return { kind: 'files', uris, text, key: 'f:' + uris.join('\n') };
};

// The payload of FILES_MIME: "copy" or "cut", then URIs. A cut is offered
// back as a copy, so that the files are never moved twice.
function parseCopiedFiles(raw) {
    const lines = raw.replace(/\0+$/, '').split(/\r?\n/).filter(l => l.length > 0);
    const op = lines[0] === 'copy' || lines[0] === 'cut' ? lines.shift() : 'copy';
    const uris = lines.filter(l => /^[a-z][a-z0-9+.-]*:/i.test(l));
    return { op, uris };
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
        // Favorites: kept by hand, saved apart from the history (see
        // _loadFavorites).
        this._favs = [];
        // Key of the entry currently owning each selection, or null when
        // unknown (not read, sensitive, unsupported type).
        this._current = { clipboard: null, primary: null };
        // The deadline of the sensitive content each selection holds. Kept
        // apart from the history: deleting the entry must not cancel it.
        this._held = { clipboard: null, primary: null };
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
        for (const k of ['capture-images', 'capture-files', 'skip-sensitive', 'restore-on-owner-loss',
                         'max-text-kb', 'max-image-mb', 'debug-log', 'zbar-available', 'blur-contents'])
            this.settings.bind(k, k.replace(/-/g, '_'));
        this.settings.bind('decode-qr', 'decode_qr', this._onQrAvailabilityChanged);
        for (const k of ['expire-sensitive', 'expire-seconds', 'sensitive-patterns'])
            this.settings.bind(k, k.replace(/-/g, '_'), this._onSensitiveChanged);
        this._expiryTimer = 0;
        this._expiredSeq = 0;
        this._compilePatterns();
        this.settings.bind('favorites', 'favorites', this._changed);
        this.settings.bind('hotkey-show', 'hotkey_show', this._bindHotkey);
        this.settings.bind('persist-history', 'persist_history', this._onPersistChanged);
        // A "custom" settings type (full-path widget in settings_widgets.py)
        // cannot be bound; read it through the history_dir accessors instead.
        this.settings.connect('changed::history-dir', () => this._onHistoryDirChanged());

        // History on disk. Nothing is saved before the stored history has
        // been loaded, or the first save would overwrite it.
        this._storeReady = false;
        this._store = new Store.HistoryStore(() => this._hist,
            m => this._log(m), m => this._logError(m), filesEntry);
        if (!this.history_dir)
            this.history_dir = Store.defaultDir().get_uri();    // show the real default
        this._store.setDir(this._historyDirFile());
        // Favorites live in the same folder, in their own files. They are
        // loaded even while the switch is off, so that a folder change
        // moves them too.
        this._favsReady = false;
        this._favStore = new Store.HistoryStore(() => ({ favorites: this._favs }),
            m => this._log(m), m => this._logError(m), filesEntry,
            { fileName: 'favorites.json', imagePrefix: 'fav', lists: ['favorites'] });
        this._favStore.setDir(this._historyDirFile());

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
        this._loadFavorites();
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
        if (this._favsReady)
            this._favStore.flush();
        else
            this._favStore.cancel();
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
        if (this._expiryTimer) {
            GLib.source_remove(this._expiryTimer);
            this._expiryTimer = 0;
        }
        this._hist = { clipboard: [], primary: [] };
        this._favs = [];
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
        this._armExpiry();
        this._changed();
        if (this.persist_history && this._storeReady)
            this._store.scheduleSave();
    }

    // The favorites changed: redraw and save (always, see the settings).
    _favoritesChanged() {
        this._changed();
        if (this._favsReady)
            this._favStore.scheduleSave();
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
        this._markSensitive();    // stored before the patterns matched it
        this._trimHistory();    // also saves, which picks up the startup capture
    }

    async _loadFavorites() {
        let state;
        try {
            state = await this._favStore.load();
        } catch (e) {
            this._logError(`favorites load failed: ${e.message}`);
            state = { favorites: [] };
        }
        if (this._destroyed)
            return;
        // Added meanwhile: stays on top, and is saved now.
        const added = this._favs.length > 0;
        const seen = new Set(this._favs.map(e => e.key));
        for (const e of state.favorites) {
            if (!seen.has(e.key)) {
                e.origin = 'clipboard';
                this._favs.push(e);
            }
        }
        this._favsReady = true;
        if (added)
            this._favStore.scheduleSave();
        this._changed();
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
        // The favorites move with it, whether the history is saved or not.
        this._favStore.cancel();
        this._favStore.setDir(dir);
        if (this._favsReady) {
            if (this._favs.length > 0)
                this._favStore.scheduleSave();
            if (old)
                this._favStore.wipe(old);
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
        this._held[k] = null;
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
        const filesOk = this.capture_files && mimes.includes(FILES_MIME);
        if (!textMime && !imageOk && !filesOk) {
            this._log(`${k}: no supported type in [${mimes.join(', ')}]`);
            return;
        }

        const cancellable = new Gio.Cancellable();
        this._cancellables[k] = cancellable;
        let entry;
        try {
            if (filesOk) {
                // Before text: a file manager offers the paths as text too.
                const limit = this.max_text_kb * 1024;
                const bytes = await this._transfer(type, FILES_MIME, limit, cancellable);
                if (bytes.get_size() > limit) {
                    this._log(`${k}: file list over ${this.max_text_kb} KiB skipped`);
                    return;
                }
                const { op, uris } = parseCopiedFiles(new TextDecoder('utf-8').decode(bytes.toArray()));
                if (uris.length === 0)
                    return;
                entry = filesEntry(uris);
                this._log(`${k}: ${uris.length} file(s), ${op}`);
            } else if (textMime) {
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
            this._held[k] = this._held.clipboard;
            this._changed();
            return;
        }

        entry = this._record(k, entry);
        // Copied again: the time starts anew.
        if (entry.sensitive)
            entry.sensitive.expires = GLib.get_monotonic_time() + entry.sensitive.duration;
        this._held[k] = entry.sensitive || null;
        this._armExpiry();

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

        // Files belong to the clipboard: nothing pastes them with the middle
        // button.
        if (this.merge_selections && !initial && entry.kind !== 'files')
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
        this._held[k] = null;
        this._changed();

        if (type !== CLIPBOARD || !this.restore_on_owner_loss || !lastKey)
            return;
        // Only content that made it into the history (so never what a
        // password manager marked), and nothing that is about to expire.
        const entry = this._findEntry(lastKey);
        if (!entry || entry.sensitive)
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
            this._checkSensitive(stored);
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

    // Like _record(), but in front of the entry with key beforeKey (a drop
    // in the window). In merge mode the place is one in the merged view: the
    // entry goes into the clipboard list at its time, and out of the other.
    _place(k, entry, beforeKey) {
        const list = this._hist[k];
        let stored = list.find(e => e.key === entry.key);
        if (!stored) {
            stored = entry;
            stored.origin = k;
            this._checkSensitive(stored);
            if (stored.kind === 'image' && stored.qr === null)
                this._decodeQr(stored);
        }
        if (this.merge_selections) {
            const view = this._mergedView().filter(e => e.key !== entry.key);
            let i = beforeKey === null ? view.length : view.findIndex(e => e.key === beforeKey);
            if (i < 0)
                i = 0;
            stored.time = timeBetween(view[i - 1], view[i]);
            for (const other of ['clipboard', 'primary']) {
                const idx = this._hist[other].findIndex(e => e.key === entry.key);
                if (idx >= 0)
                    this._hist[other].splice(idx, 1);
            }
            const at = list.findIndex(e => e.time < stored.time);
            list.splice(at < 0 ? list.length : at, 0, stored);
        } else {
            const i = insertBefore(list, stored, beforeKey);
            stored.time = timeBetween(list[i - 1], list[i + 1]);
        }
        // Over the limit: the oldest other entry goes, not the one placed.
        const max = k === 'primary' ? this.primary_history_size : this.history_size;
        while (list.length > max) {
            const last = list[list.length - 1] === stored ? list.length - 2 : list.length - 1;
            list.splice(last, 1);
        }
        this._historyChanged();
        return stored;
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
        let bytes, mime;
        if (entry.kind === 'text') {
            bytes = new GLib.Bytes(new TextEncoder().encode(entry.text));
            mime = TEXT_OUT_MIME;
        } else if (entry.kind === 'files') {
            bytes = new GLib.Bytes(new TextEncoder().encode(['copy', ...entry.uris].join('\n')));
            mime = FILES_MIME;
        } else {
            bytes = entry.bytes;
            mime = entry.mime;
        }
        const source = Meta.SelectionSourceMemory.new(mime, bytes);
        // Must be set before set_owner(): owner-changed is emitted synchronously.
        this._ownSource[k] = source;
        this._selection.set_owner(type, source);
        this._current[k] = entry.key;
        this._held[k] = entry.sensitive || null;
        this._armExpiry();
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

        let columns;
        if (merged) {
            columns = [{
                key: 'merged',
                title: _('Merged clipboards'),
                subtitle: _('Ctrl+V and middle click paste the same'),
                icon: 'wayclip-symbolic',
                entries: this._mergedView(),
                current: this._current.clipboard,
                other: null,
                qrEnabled,
                tracked: this.track_clipboard || this.track_primary,
            }];
        } else {
            columns = [{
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
            }];
        }
        // Favorites: the last column, drawn as a panel over the others.
        if (this.favorites) {
            columns.push({
                key: 'favorites',
                favorites: true,
                title: _('Favorites'),
                subtitle: merged ? _('Click: set and close') : _('Click: both clipboards · Drag: one of them'),
                icon: 'wayclip-star-symbolic',
                entries: this._favs,
                // All equal: none of them is marked as the one in use.
                current: null,
                other: null,
                qrEnabled: false,
                tracked: true,
            });
        }
        return { merged, dragMoves, columns };
    }

    _list(k) {
        return k === 'favorites' ? this._favs : this._hist[k];
    }

    // Only marks the entry as the active one; the order stays as it is
    // (it changes only by a drag). A favorite is different, see below.
    windowActivate(entry, colKey) {
        if (this._isExpired(entry))
            return;
        if (colKey === 'favorites') {
            this._activateFavorite(entry);
            return;
        }
        if (colKey === 'merged') {
            // Files belong to the clipboard only.
            this._setOwner(CLIPBOARD, entry);
            if (entry.kind !== 'files')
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

    // A drag in the window: a copy of entry goes in front of the entry with
    // key beforeKey (null: at the end) and into the selection of that
    // column. A favorite stays a favorite (always a copy). Within one column
    // the entry only moves.
    windowTransfer(entry, fromKey, toKey, beforeKey = null) {
        if (toKey === 'favorites') {
            this.windowAddFavorite(entry, beforeKey);
            return;
        }
        if (this._isExpired(entry))
            return;
        if (fromKey === toKey) {
            // Another place in the same column: only the order changes. In
            // the merged view the entry stays in the list it is in.
            const k = toKey !== 'merged' ? toKey
                : this._hist.clipboard.some(e => e.key === entry.key) ? 'clipboard' : 'primary';
            this._place(k, entry, beforeKey);
            this._log(`window: moved within ${toKey}`);
            return;
        }
        const k = toKey === 'merged' ? 'clipboard' : toKey;
        const stored = this._place(k, copyEntry(entry), beforeKey);
        if (fromKey === 'favorites') {
            this.windowActivate(stored, toKey);
            this._log(`window: favorite -> ${toKey}`);
            return;
        }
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

    // Returns what was removed and where, for windowRestore().
    windowDelete(entry, colKey) {
        const removed = [];
        for (const k of colKey === 'merged' ? ['clipboard', 'primary'] : [colKey]) {
            const list = this._list(k);
            for (let i = list.length - 1; i >= 0; i--) {
                if (list[i].key === entry.key)
                    removed.push({ k, index: i, entry: list.splice(i, 1)[0] });
            }
        }
        if (colKey === 'favorites')
            this._favoritesChanged();
        else
            this._historyChanged();
        return removed;
    }

    // Undo a windowDelete(): the entries go back where they were, unless the
    // same content has arrived again meanwhile.
    windowRestore(removed) {
        for (const r of [...removed].sort((a, b) => a.index - b.index)) {
            const list = this._list(r.k);
            if (!list.some(e => e.key === r.entry.key))
                list.splice(Math.min(r.index, list.length), 0, r.entry);
        }
        if (removed.some(r => r.k === 'favorites'))
            this._favoritesChanged();
        else
            this._trimHistory();
    }

    // Sensitive content and the notes of expired entries never become
    // favorites. Once the list is as long as the clipboard history may be,
    // only an entry that is there already can be added (it moves up).
    canAddFavorite(entry) {
        if (!this.favorites || entry.sensitive || this._isExpired(entry))
            return false;
        return this._favs.some(e => e.key === entry.key) || this._favs.length < this.history_size;
    }

    // A copy goes into the favorites in front of the one with key beforeKey
    // (on top when not given, null: at the end). One that is there already
    // moves there. The entry itself stays where it is.
    windowAddFavorite(entry, beforeKey) {
        if (!this.canAddFavorite(entry))
            return false;
        const fav = this._favs.find(e => e.key === entry.key) || copyEntry(entry);
        delete fav.sensitive;
        fav.origin = 'clipboard';
        fav.time = GLib.get_real_time();
        insertBefore(this._favs, fav, beforeKey === undefined ? (this._favs[0] || { key: null }).key : beforeKey);
        this._log('window: favorite added');
        this._favoritesChanged();
        return true;
    }

    // A click on a favorite works like copying it again: a copy goes on top
    // of the history of each tracked selection, and both selections hold it.
    // Files go into the clipboard only. In merge mode there is one history.
    _activateFavorite(fav) {
        const targets = fav.kind === 'files' ? ['clipboard'] : ['clipboard', 'primary'];
        let lists = targets.filter(k => this._isTracked(k));
        if (this.merge_selections)
            lists = lists.slice(0, 1);
        const stored = {};
        for (const k of lists)
            stored[k] = this._record(k, copyEntry(fav));
        for (const k of targets)
            this._setOwner(typeOf(k), stored[k] || stored[lists[0]] || fav);
        this._log('window: favorite set');
    }

    // ---- sensitive data --------------------------------------------------
    //
    // Text that matches one of the patterns gets a deadline. It is never
    // saved, and when the time is up it is replaced by a note with the
    // pattern's name; a selection still holding it is emptied.

    _compilePatterns() {
        this._patterns = [];
        if (!this.expire_sensitive)
            return;
        for (const p of this.sensitive_patterns || []) {
            if (!p || p.enabled === false || !p.pattern)
                continue;
            try {
                this._patterns.push({ name: p.name || p.pattern, re: new RegExp(p.pattern, 'm') });
            } catch (e) {
                this._logError(`sensitive pattern "${p.name}" skipped: ${e.message}`);
            }
        }
    }

    _onSensitiveChanged() {
        this._compilePatterns();
        this._markSensitive();
        this._historyChanged();
    }

    // Bring every entry in line with the current patterns: off, or no
    // longer matching, makes an entry a normal one again.
    _markSensitive() {
        for (const k of ['clipboard', 'primary']) {
            for (const e of this._hist[k]) {
                if (e.kind !== 'text')
                    continue;
                if (e.sensitive && !this._sensitiveName(e.text))
                    delete e.sensitive;
                else
                    this._checkSensitive(e);
            }
        }
    }

    _sensitiveName(text) {
        const p = this._patterns.find(p => p.re.test(text));
        return p ? p.name : null;
    }

    _checkSensitive(entry) {
        if (entry.kind !== 'text' || entry.sensitive)
            return;
        const name = this._sensitiveName(entry.text);
        if (!name)
            return;
        const duration = this.expire_seconds * 1000000;
        entry.sensitive = { name, duration, expires: GLib.get_monotonic_time() + duration };
        this._log(`sensitive (${name}), expires in ${this.expire_seconds} s`);
    }

    // One timer, for the nearest deadline.
    _armExpiry() {
        if (this._expiryTimer) {
            GLib.source_remove(this._expiryTimer);
            this._expiryTimer = 0;
        }
        let next = Infinity;
        for (const k of ['clipboard', 'primary']) {
            for (const e of this._hist[k]) {
                if (e.sensitive)
                    next = Math.min(next, e.sensitive.expires);
            }
            if (this._held[k])
                next = Math.min(next, this._held[k].expires);
        }
        if (next === Infinity || this._destroyed)
            return;
        const ms = Math.max(0, Math.ceil((next - GLib.get_monotonic_time()) / 1000));
        this._expiryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._expiryTimer = 0;
            this._expire();
            return GLib.SOURCE_REMOVE;
        });
    }

    _expire() {
        const now = GLib.get_monotonic_time();
        let changed = false;
        for (const k of ['clipboard', 'primary']) {
            const list = this._hist[k];
            for (let i = 0; i < list.length; i++) {
                const e = list[i];
                if (!e.sensitive || e.sensitive.expires > now)
                    continue;
                list[i] = { kind: 'expired', name: e.sensitive.name, key: `x:${++this._expiredSeq}`,
                            origin: k, time: e.time };
                this._log(`${k}: sensitive entry (${e.sensitive.name}) expired`);
                changed = true;
            }
        }
        for (const type of [CLIPBOARD, PRIMARY]) {
            const k = keyOf(type);
            const held = this._held[k];
            if (held && held.expires <= now) {
                this._emptySelection(type);
                changed = true;
            }
        }
        if (changed)
            this._historyChanged();
        else
            this._armExpiry();
    }

    // The selection held sensitive content whose time is up.
    _emptySelection(type) {
        const k = keyOf(type);
        const source = Meta.SelectionSourceMemory.new(TEXT_OUT_MIME, new GLib.Bytes(new Uint8Array(0)));
        this._ownSource[k] = source;
        this._selection.set_owner(type, source);
        this._current[k] = null;
        this._held[k] = null;
        this._log(`${k}: emptied, it held expired sensitive content`);
    }

    // An entry object the window may still hold after its time ran out.
    _isExpired(entry) {
        return entry.kind === 'expired' ||
            (!!entry.sensitive && entry.sensitive.expires <= GLib.get_monotonic_time());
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
