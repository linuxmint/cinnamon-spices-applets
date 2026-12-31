// Clipboard history and storage for Gemmifera.
// By default the index (history.json) lives in
// ~/.local/share/gemmifera@SirafimsBrain/. Full-size image originals are
// stored verbatim in originals/, small 16:9 preview sources in thumbnails/,
// and full text entries in texts/. Since 0.6.1 the same texts/ directory
// also holds copied-file lists (files-<uuid>.txt, normalized to "copy")
// and opaque payloads (blob-<uuid>.bin) verbatim, without a new directory
// or index version; the index keeps only short previews/metadata, so menu
// rebuilds and index saves never touch large clipboard payloads.
// When the "Keep history only in memory" setting is enabled, no payloads or
// index are written to disk at all: entries keep their full text, image bytes
// and preview PNG bytes in RAM and are lost when the Cinnamon process ends.
// All file content reads, writes and deletes are asynchronous through the
// GLib main loop, large payload checksums are computed in small idle chunks,
// and clipboard items are processed one at a time from a queue. The Cinnamon
// main thread is not blocked on storage I/O, image decoding or
// multi-megabyte hashing. Stored file names are random UUIDs, and every
// path built from a stored name is verified to stay inside the data
// directory before it is read or deleted.

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const GdkPixbuf = imports.gi.GdkPixbuf;
const ByteArray = imports.byteArray;

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const INDEX_VERSION = 2;
// Preview source shared by the menu thumbnail and the hover preview. The
// image is decoded at this size directly (never at full resolution), enough
// for the largest configured thumbnail (160 px) and the 100 px preview.
const PREVIEW_SOURCE_HEIGHT = 160;
const PREVIEW_SOURCE_WIDTH = Math.round(PREVIEW_SOURCE_HEIGHT * 16 / 9);
const TEXT_PREVIEW_SCAN = 1024;
const TEXT_PREVIEW_LENGTH = 160;
const CHECKSUM_CHUNK_BYTES = 256 * 1024;
const SAVE_DELAY_MS = 400;
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
const MAX_PENDING_JOBS = 20;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40 * 1000000;
// Memory-only mode keeps payloads in RAM: cap their total size and evict
// the oldest entries when the budget is reached.
const MAX_MEMORY_BYTES = 64 * 1024 * 1024;

function _isSafeName(name) {
    return typeof name === "string" && name !== "." && name !== ".." && SAFE_NAME.test(name);
}

// Random file ids. Date.now() + a per-session counter can collide with a
// file left behind by a previous session that was killed and restarted
// quickly; a UUID from GLib cannot collide in practice.
function _newEntryId() {
    if (typeof GLib.uuid_string_random === "function") {
        return GLib.uuid_string_random();
    }
    return Date.now() + "-" + Math.floor(Math.random() * 1000000000);
}

// Defence in depth on top of _isSafeName: a path we are about to read or
// delete must be the directory itself or strictly below it.
function _isUnderDir(dir, path) {
    return typeof dir === "string" && typeof path === "string" &&
        (path === dir || path.indexOf(dir + "/") === 0);
}

// Clipboard text MIME types are requested as text/plain;charset=utf-8
// first. Decode strictly as UTF-8 when TextDecoder is available; legacy
// single-byte (windows-1252) payloads from old X11 STRING sources are
// transcoded with that encoding instead of degrading to replacement
// characters, and lossy UTF-8 is only the last resort. This mirrors
// _decodeTextBytesWithFallback() in gemmiferaClipboard.js.
function _decodeTextBytes(bytes) {
    if (!bytes) {
        return "";
    }
    if (typeof TextDecoder === "function") {
        try {
            return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch (e) {
            // Not valid UTF-8: try the legacy encoding below.
        }
        try {
            return new TextDecoder("windows-1252").decode(bytes);
        } catch (e) {
            // Encoding unsupported in this runtime: lossy UTF-8 below.
        }
        try {
            return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        } catch (e) {
            // Fall through to the ByteArray decoder below.
        }
    }
    return ByteArray.toString(bytes);
}

const FILES_MIME = "x-special/gnome-copied-files";
const URI_LIST_MIME = "text/uri-list";
const OPAQUE_MIMES = [
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "application/json",
    "text/csv",
    "text/calendar",
];

function _baseMimeOf(mime) {
    return String(mime || "").split(";")[0].trim().toLowerCase();
}

// Normalized copied-files payload: restoring is always "copy", never the
// remembered "cut" (see gemmiferaClipboard.js).
function _filesPayload(mime, uris) {
    if (mime === FILES_MIME) {
        return "copy\n" + uris.join("\n") + "\n";
    }
    return uris.join("\n") + "\n";
}

// Display name of the first copied URI for the menu preview.
function _firstDisplayName(uris, mime) {
    if (!uris || uris.length === 0) {
        return "";
    }
    const first = String(uris[0]);
    if (mime === URI_LIST_MIME && first.indexOf("file:") !== 0) {
        return first.length > TEXT_PREVIEW_LENGTH ?
            first.slice(0, TEXT_PREVIEW_LENGTH - 3) + "..." : first;
    }
    let path = first;
    if (path.indexOf("file://") === 0) {
        path = path.slice("file://".length);
    }
    try {
        path = decodeURIComponent(path);
    } catch (e) {
        // Keep the raw URI remainder when it is not valid percent-encoding.
    }
    const slash = path.lastIndexOf("/");
    const name = slash !== -1 ? path.slice(slash + 1) : path;
    return name || path;
}

function _extensionForMime(mime) {
    switch (mime) {
    case "image/jpeg": return "jpg";
    case "image/webp": return "webp";
    case "image/bmp": return "bmp";
    case "image/tiff": return "tiff";
    case "image/gif": return "gif";
    default: return "png";
    }
}

function _clampLimit(value) {
    const limit = parseInt(value, 10);
    if (!(limit > 0)) {
        return DEFAULT_LIMIT;
    }
    return Math.min(MAX_LIMIT, limit);
}

function _isNotFound(error) {
    return error instanceof GLib.Error && typeof error.matches === "function" &&
        error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND);
}

function _formatTextPreview(text) {
    // Only the beginning of the text is inspected. Replacing whitespace in a
    // multi-megabyte string for every menu rebuild blocked the main thread.
    // Control characters (C0/C1 except the whitespace handled below) and
    // bidi overrides (U+202A-U+202E, U+2066-U+2069, U+200E/U+200F, BOM) are
    // stripped first, so a copied string cannot visually disguise the menu
    // label it is shown in. The stored payload itself is never altered.
    const sample = text.length > TEXT_PREVIEW_SCAN ? text.slice(0, TEXT_PREVIEW_SCAN) : text;
    let preview = sample.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, " ");
    preview = preview.replace(/\s+/g, " ").trim();
    if (!preview) {
        preview = sample.replace(/[\r\n\t]+/g, " ").trim();
    }
    if (preview.length > TEXT_PREVIEW_LENGTH) {
        preview = preview.slice(0, TEXT_PREVIEW_LENGTH - 3) + "...";
    }
    return preview;
}

// Computes a SHA-256 checksum. Small payloads are hashed at once; large ones
// in CHECKSUM_CHUNK_BYTES slices scheduled from idle callbacks so the main
// loop stays responsive (hashing 14 MB at once took about 105 ms). The
// optional cancelled callback stops a chunked run early (for example when
// the history is destroyed while hashing). A cancelled run calls back with
// (null, null).
function _checksumBytesAsync(bytes, callback, cancelled) {
    const isCancelled = cancelled || function() {
        return false;
    };
    const total = bytes.length;
    if (total <= CHECKSUM_CHUNK_BYTES) {
        if (isCancelled()) {
            callback(null, null);
            return;
        }
        try {
            callback(null, GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, GLib.Bytes.new(bytes)));
        } catch (e) {
            callback(e);
        }
        return;
    }
    let checksum = null;
    try {
        checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);
    } catch (e) {
        callback(e);
        return;
    }
    // GLib.Checksum is a boxed type: GJS owns this instance and frees it
    // on garbage collection. Do not call checksum.free() here: that frees
    // the boxed memory early, and the GJS finalizer frees it again (double
    // free, aborts Cinnamon). Only drop the reference.
    let offset = 0;
    const step = () => {
        if (isCancelled()) {
            checksum = null;
            callback(null, null);
            return;
        }
        try {
            const end = Math.min(total, offset + CHECKSUM_CHUNK_BYTES);
            checksum.update(bytes.subarray(offset, end));
            offset = end;
        } catch (e) {
            checksum = null;
            callback(e);
            return;
        }
        if (offset < total) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                step();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        try {
            const value = checksum.get_string();
            checksum = null;
            callback(null, value);
        } catch (e) {
            checksum = null;
            callback(e);
        }
    };
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        step();
        return GLib.SOURCE_REMOVE;
    });
}

// Files are created readable only by the current user (mode 0600).
function _writeBytesAsync(path, bytes, callback, cancellable) {
    const done = callback || function() {};
    try {
        Gio.File.new_for_path(path).replace_contents_bytes_async(
            bytes, null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE,
            cancellable || null,
            (file, result) => {
                try {
                    file.replace_contents_finish(result);
                    done(null);
                } catch (e) {
                    done(e);
                }
            });
    } catch (e) {
        done(e);
    }
}

function _deleteAsync(path, callback) {
    const done = callback || function() {};
    try {
        Gio.File.new_for_path(path).delete_async(GLib.PRIORITY_DEFAULT_IDLE, null, (file, result) => {
            try {
                file.delete_finish(result);
            } catch (e) {
                if (!_isNotFound(e)) {
                    global.logError("Gemmifera: could not delete " + path + ": " + e.message);
                }
            }
            done();
        });
    } catch (e) {
        done();
    }
}

// Best-effort asynchronous removal of an empty directory. Errors (directory
// not empty or still in use) are ignored.
function _removeDirQuietAsync(path) {
    try {
        Gio.File.new_for_path(path).delete_async(GLib.PRIORITY_DEFAULT_IDLE, null, (file, result) => {
            try {
                file.delete_finish(result);
            } catch (e) {
                // Ignore a directory that is not empty or is still in use.
            }
        });
    } catch (e) {
        // Ignore.
    }
}

// Reads the small index only after checking its size, so a corrupted or
// bloated history.json cannot force a huge read and JSON.parse on the main
// loop.
function _readIndexAsync(path, maxBytes, callback) {
    let file = null;
    try {
        file = Gio.File.new_for_path(path);
        file.query_info_async(
            "standard::size", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT_IDLE, null,
            (source, result) => {
                let size = 0;
                try {
                    size = source.query_info_finish(result).get_size();
                } catch (e) {
                    callback(e);
                    return;
                }
                if (size > maxBytes) {
                    callback(new Error("history index is too large (" + size + " bytes)"));
                    return;
                }
                _readContentsAsync(path, callback);
            });
    } catch (e) {
        callback(e);
    }
}

function _readContentsAsync(path, callback) {
    try {
        Gio.File.new_for_path(path).load_contents_async(null, (file, result) => {
            try {
                const [ok, contents] = file.load_contents_finish(result);
                if (!ok) {
                    callback(new Error("read failed"));
                    return;
                }
                callback(null, contents);
            } catch (e) {
                callback(e);
            }
        });
    } catch (e) {
        callback(e);
    }
}

// Reads a stored original (image bytes) asynchronously. The callback
// receives (error, GLib.Bytes).
function _readBytesAsync(path, callback) {
    try {
        Gio.File.new_for_path(path).load_bytes_async(null, (file, result) => {
            try {
                const [contents] = file.load_bytes_finish(result);
                callback(null, contents || null);
            } catch (e) {
                callback(e);
            }
        });
    } catch (e) {
        callback(e);
    }
}

function _listNamesAsync(dirPath, callback) {
    try {
        Gio.File.new_for_path(dirPath).enumerate_children_async(
            "standard::name", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT_IDLE, null,
            (file, result) => {
                let enumerator = null;
                try {
                    enumerator = file.enumerate_children_finish(result);
                } catch (e) {
                    callback(e, []);
                    return;
                }
                const names = [];
                const nextBatch = () => {
                    enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT_IDLE, null, (source, res) => {
                        let infos = null;
                        let failure = null;
                        try {
                            infos = source.next_files_finish(res);
                        } catch (e) {
                            failure = e;
                        }
                        if (failure || !infos || infos.length === 0) {
                            enumerator.close_async(GLib.PRIORITY_DEFAULT_IDLE, null, (source2, res2) => {
                                try {
                                    source2.close_finish(res2);
                                } catch (e) {
                                    // Ignore close errors after a completed listing.
                                }
                                callback(failure, names);
                            });
                            return;
                        }
                        for (const info of infos) {
                            names.push(info.get_name());
                        }
                        nextBatch();
                    });
                };
                nextBatch();
            });
    } catch (e) {
        callback(e, []);
    }
}

var History = class History {
    constructor(limit, onChanged, options) {
        this._limit = _clampLimit(limit);
        this._items = [];
        this._order = 0;
        this._generation = 0;
        this._memoryOnly = !!(options && options.memoryOnly);
        this._jobs = [];
        this._jobRunning = false;
        this._activeFiles = Object.create(null);
        this._loaded = false;
        this._dirty = false;
        this._saving = false;
        this._saveAgain = false;
        this._saveTimer = 0;
        this._saveCancellable = null;
        this._destroyed = false;
        this._listeners = [];
        this._onPinnedEvicted = (options && typeof options.onPinnedEvicted === "function") ?
            options.onPinnedEvicted : null;
        if (onChanged) {
            this._listeners.push(onChanged);
        }
        this._dir = GLib.build_filenamev([GLib.get_user_data_dir(), "gemmifera@SirafimsBrain"]);
        this._originalsDir = GLib.build_filenamev([this._dir, "originals"]);
        this._thumbnailsDir = GLib.build_filenamev([this._dir, "thumbnails"]);
        this._textsDir = GLib.build_filenamev([this._dir, "texts"]);
        this._indexPath = GLib.build_filenamev([this._dir, "history.json"]);
        if (!this._memoryOnly) {
            // Directory creation is one small metadata operation; all file
            // content I/O below is asynchronous. In memory-only mode no
            // directories are created, nothing is loaded and nothing is
            // written: the history exists only in this process.
            GLib.mkdir_with_parents(this._originalsDir, 0o700);
            GLib.mkdir_with_parents(this._thumbnailsDir, 0o700);
            GLib.mkdir_with_parents(this._textsDir, 0o700);
            this._loadAsync();
            this._removeLegacyCacheAsync();
        } else {
            this._loaded = true;
        }
    }

    isMemoryOnly() {
        return this._memoryOnly;
    }

    contains(entry) {
        return !!entry && this._items.indexOf(entry) !== -1;
    }

    entries() {
        return this._items;
    }

    subscribe(callback) {
        if (callback && this._listeners.indexOf(callback) === -1) {
            this._listeners.push(callback);
        }
    }

    unsubscribe(callback) {
        const index = this._listeners.indexOf(callback);
        if (index !== -1) {
            this._listeners.splice(index, 1);
        }
    }

    // Called with "full" or "memory" when a pinned entry is evicted by the
    // hard entry ceiling or the memory-only byte budget. The applet shows a
    // notification, so a pinned entry never disappears silently.
    setOnPinnedEvicted(callback) {
        this._onPinnedEvicted = typeof callback === "function" ? callback : null;
    }

    _notifyPinnedEvicted(reason) {
        if (this._onPinnedEvicted) {
            try {
                this._onPinnedEvicted(reason);
            } catch (e) {
                global.logError("Gemmifera: pinned eviction callback failed: " + e.message);
            }
        }
    }

    // Adds a text entry. rawBytes, when given, are the original clipboard
    // bytes stored verbatim in texts/; the index keeps only the preview.
    // The preview and length are computed here so the queue keeps only the
    // byte payload and not a second copy of a large string.
    addText(text, rawBytes) {
        if (this._destroyed || typeof text !== "string" || !text.trim()) {
            return null;
        }
        const preview = _formatTextPreview(text);
        const length = text.length;
        const dataBytes = rawBytes && rawBytes.length > 0 ? rawBytes : ByteArray.fromString(text);
        this._enqueue({
            kind: "text",
            preview: preview,
            length: length,
            dataBytes: dataBytes,
            // Kept only in memory-only mode, where the full text lives on
            // the entry itself instead of in a texts/ file.
            text: this._memoryOnly ? text : null,
            generation: this._generation,
            order: ++this._order,
        });
        return null;
    }

    // Adds a copied-files entry (Nemo Ctrl+C/Ctrl+X, or a bare uri-list).
    // The stored payload is normalized to "copy" at capture time, so a
    // remembered cut can never move files when the entry is restored
    // later. The index keeps only the first display name as the preview
    // and the URI count as length; the full list lives in texts/.
    addFiles(mime, uris, cut) {
        if (this._destroyed || !Array.isArray(uris) || uris.length === 0) {
            return null;
        }
        const clean = uris.filter((uri) => typeof uri === "string" && uri.length > 0);
        if (clean.length === 0) {
            return null;
        }
        const safeMime = mime === URI_LIST_MIME ? URI_LIST_MIME : FILES_MIME;
        this._enqueue({
            kind: "files",
            mime: safeMime,
            uris: clean,
            cut: cut === true,
            preview: _firstDisplayName(clean, safeMime),
            length: clean.length,
            dataBytes: ByteArray.fromString(_filesPayload(safeMime, clean)),
            generation: this._generation,
            order: ++this._order,
        });
        return null;
    }

    // Adds an opaque entry: self-contained bytes kept verbatim under a
    // known MIME and restored under the same MIME, never decoded or
    // rendered. The preview is a short sanitized text sample; the bytes
    // live in texts/ as blob-<uuid>.bin (disk mode) or in RAM (memory mode).
    addOpaque(mime, bytes) {
        if (this._destroyed || !bytes || bytes.length === 0 ||
            OPAQUE_MIMES.indexOf(_baseMimeOf(mime)) === -1) {
            return null;
        }
        const sampleLength = Math.min(bytes.length, 4096);
        let sample = "";
        try {
            sample = _decodeTextBytes(bytes.subarray(0, sampleLength));
        } catch (e) {
            sample = "";
        }
        this._enqueue({
            kind: "opaque",
            mime: mime,
            bytes: bytes,
            preview: _formatTextPreview(sample),
            length: bytes.length,
            generation: this._generation,
            order: ++this._order,
        });
        return null;
    }

    // Adds an image entry. The clipboard bytes are stored untouched in
    // originals/; the preview source is decoded asynchronously at thumbnail
    // size (never at full resolution) and the original dimensions are read
    // from the file header only.
    addImage(mime, bytes) {
        if (this._destroyed || !bytes || bytes.length === 0) {
            return null;
        }
        this._enqueue({
            kind: "image",
            mime: mime,
            bytes: bytes,
            generation: this._generation,
            order: ++this._order,
        });
        return null;
    }

    promote(entry) {
        if (this._destroyed) {
            return;
        }
        const index = this._items.indexOf(entry);
        if (index <= 0) {
            return;
        }
        this._items.splice(index, 1);
        this._items.unshift(entry);
        this._scheduleSave();
        this._notifyChanged();
    }

    pinnedCount() {
        let count = 0;
        for (const entry of this._items) {
            if (entry.pinned) {
                count++;
            }
        }
        return count;
    }

    // Always keep at least one free slot (also when the history size is 1),
    // so new copies still enter the history while entries are pinned.
    maxPinned() {
        return Math.max(1, this._limit - 1);
    }

    // Pins or unpins an entry. Pinned entries are never removed by the
    // configured limit, but at most maxPinned() entries can be pinned so a
    // new copy always has a free slot. The flag is stored in the index (disk
    // mode only).
    setPinned(entry, pinned) {
        if (this._destroyed || !this.contains(entry)) {
            return false;
        }
        const value = pinned === true;
        if (!!entry.pinned === value) {
            return false;
        }
        if (value && this.pinnedCount() >= this.maxPinned()) {
            return false;
        }
        entry.pinned = value;
        this._scheduleSave();
        this._notifyChanged();
        return true;
    }

    togglePinned(entry) {
        return this.setPinned(entry, !(entry && entry.pinned));
    }

    // Removes one entry and deletes its stored files (disk mode) or drops
    // its in-memory payloads. Returns false when the entry is not present
    // (already removed by rotation or a clear).
    removeEntry(entry) {
        if (this._destroyed || !entry) {
            return false;
        }
        const index = this._items.indexOf(entry);
        if (index === -1) {
            return false;
        }
        this._items.splice(index, 1);
        this._unlink(entry);
        this._scheduleSave();
        this._notifyChanged();
        return true;
    }

    // Switches between persistent and memory-only storage. Changing the
    // mode clears the current history: switching to memory-only deletes the
    // stored files and the index, and switching back to disk storage loads
    // the (now empty) on-disk history again. One storage path is active at
    // a time, so no payload migration and no cross-mode job handling is
    // needed.
    setMemoryOnly(value) {
        if (this._destroyed) {
            return false;
        }
        const memoryOnly = value === true;
        if (memoryOnly === this._memoryOnly) {
            return false;
        }
        this._generation++;
        this._jobs = [];
        if (this._saveTimer) {
            GLib.source_remove(this._saveTimer);
            this._saveTimer = 0;
        }
        if (this._saveCancellable) {
            this._saveCancellable.cancel();
            this._saveCancellable = null;
        }
        this._saving = false;
        this._saveAgain = false;
        this._dirty = false;
        for (const entry of this._items) {
            this._unlink(entry);
        }
        this._items = [];
        this._memoryOnly = memoryOnly;
        if (memoryOnly) {
            this._loaded = true;
            this._cleanDirectoryAsync(this._originalsDir, null);
            this._cleanDirectoryAsync(this._thumbnailsDir, null);
            this._cleanDirectoryAsync(this._textsDir, null);
            if (_isUnderDir(this._dir, this._indexPath)) {
                _deleteAsync(this._indexPath);
            }
            this._notifyChanged();
        } else {
            GLib.mkdir_with_parents(this._originalsDir, 0o700);
            GLib.mkdir_with_parents(this._thumbnailsDir, 0o700);
            GLib.mkdir_with_parents(this._textsDir, 0o700);
            this._loaded = false;
            this._loadAsync();
            this._notifyChanged();
        }
        return true;
    }

    setLimit(limit) {
        if (this._destroyed) {
            return false;
        }
        limit = _clampLimit(limit);
        const changed = limit !== this._limit;
        this._limit = limit;
        this._trim();
        if (changed) {
            this._scheduleSave();
            this._notifyChanged();
        }
        return changed;
    }

    clear() {
        if (this._destroyed) {
            return;
        }
        this._generation++;
        this._jobs = [];
        for (const entry of this._items) {
            this._unlink(entry);
        }
        this._items = [];
        this._cleanDirectoryAsync(this._originalsDir, null);
        this._cleanDirectoryAsync(this._thumbnailsDir, null);
        this._cleanDirectoryAsync(this._textsDir, null);
        this._scheduleSave();
        this._notifyChanged();
    }

    // Reads the stored text payload bytes verbatim for restoring through
    // set_content (preserves embedded NUL bytes that set_text would cut).
    // Memory-mode text entries re-encode their string as UTF-8.
    readTextBytes(entry, callback) {
        if (this._destroyed || !this.contains(entry)) {
            callback(null);
            return;
        }
        if (typeof entry.text === "string") {
            callback(ByteArray.fromString(entry.text));
            return;
        }
        if (!_isSafeName(entry.textName)) {
            callback(null);
            return;
        }
        const path = GLib.build_filenamev([this._textsDir, entry.textName]);
        if (!_isUnderDir(this._textsDir, path)) {
            callback(null);
            return;
        }
        _readBytesAsync(path, (error, bytes) => {
            if (this._destroyed || error || !bytes) {
                if (error && !_isNotFound(error)) {
                    global.logError("Gemmifera: could not read the stored text: " + error.message);
                }
                callback(null);
                return;
            }
            callback(bytes.get_data());
        });
    }

    // Reads the URI list of a files entry: from the in-memory list when
    // present, otherwise parsed from its stored payload (the first
    // "copy"/"cut" line is skipped for gnome-copied-files payloads).
    // The callback receives null when the entry is gone or unreadable.
    readFiles(entry, callback) {
        if (this._destroyed || !this.contains(entry)) {
            callback(null);
            return;
        }
        if (Array.isArray(entry.uris) && entry.uris.length > 0) {
            callback({ mime: entry.mime, uris: entry.uris.slice() });
            return;
        }
        if (!_isSafeName(entry.textName)) {
            callback(null);
            return;
        }
        const path = GLib.build_filenamev([this._textsDir, entry.textName]);
        if (!_isUnderDir(this._textsDir, path)) {
            callback(null);
            return;
        }
        _readBytesAsync(path, (error, bytes) => {
            if (this._destroyed || error || !bytes) {
                if (error && !_isNotFound(error)) {
                    global.logError("Gemmifera: could not read the stored file list: " + error.message);
                }
                callback(null);
                return;
            }
            const text = _decodeTextBytes(bytes.get_data());
            const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
            let uris = lines;
            if (entry.mime === FILES_MIME && lines.length > 0 &&
                (lines[0] === "copy" || lines[0] === "cut")) {
                uris = lines.slice(1);
            }
            if (uris.length === 0) {
                callback(null);
                return;
            }
            callback({ mime: entry.mime, uris: uris });
        });
    }

    // Reads the verbatim bytes of an opaque entry for restoring it under
    // its stored MIME. The callback receives (error, GLib.Bytes).
    readOpaqueBytes(entry, callback) {
        if (this._destroyed || !this.contains(entry)) {
            callback(new Error("clipboard entry is no longer in the history"));
            return;
        }
        if (entry.bytes && entry.bytes.length > 0) {
            callback(null, GLib.Bytes.new(entry.bytes));
            return;
        }
        if (!_isSafeName(entry.textName)) {
            callback(new Error("clipboard entry has no stored payload"));
            return;
        }
        const path = GLib.build_filenamev([this._textsDir, entry.textName]);
        if (!_isUnderDir(this._textsDir, path)) {
            callback(new Error("stored payload path escapes the data directory"));
            return;
        }
        _readBytesAsync(path, (error, bytes) => {
            if (this._destroyed) {
                callback(new Error("history is destroyed"));
                return;
            }
            if (error) {
                if (!_isNotFound(error)) {
                    global.logError("Gemmifera: could not read the stored payload: " + error.message);
                }
                callback(error);
                return;
            }
            callback(null, bytes);
        });
    }

    // Reads the full image bytes of an entry for restoring it: from the
    // in-memory payload when present, otherwise from originals/ using the
    // validated file name (never a stored path). The callback receives
    // (error, GLib.Bytes); a removed entry reports an error.
    readImageBytes(entry, callback) {
        if (this._destroyed || !this.contains(entry)) {
            callback(new Error("clipboard entry is no longer in the history"));
            return;
        }
        if (entry.bytes && entry.bytes.length > 0) {
            callback(null, GLib.Bytes.new(entry.bytes));
            return;
        }
        if (!_isSafeName(entry.fileName)) {
            callback(new Error("clipboard entry has no stored image"));
            return;
        }
        const path = GLib.build_filenamev([this._originalsDir, entry.fileName]);
        if (!_isUnderDir(this._originalsDir, path)) {
            callback(new Error("stored image path escapes the data directory"));
            return;
        }
        _readBytesAsync(path, (error, bytes) => {
            if (this._destroyed) {
                callback(new Error("history is destroyed"));
                return;
            }
            if (error) {
                if (!_isNotFound(error)) {
                    global.logError("Gemmifera: could not read the stored image: " + error.message);
                }
                callback(error);
                return;
            }
            callback(null, bytes);
        });
    }

    // Stops all pending work and starts the last pending index write. The
    // write completes asynchronously while Cinnamon keeps running; no
    // synchronous file I/O is done on the main loop.
    destroy() {
        if (this._destroyed) {
            return;
        }
        if (this._saveTimer) {
            GLib.source_remove(this._saveTimer);
            this._saveTimer = 0;
        }
        if (!this._memoryOnly && this._loaded && this._dirty) {
            if (this._saveCancellable) {
                this._saveCancellable.cancel();
                this._saveCancellable = null;
            }
            this._saving = false;
            this._saveAgain = false;
            this._dirty = false;
            const bytes = GLib.Bytes.new(ByteArray.fromString(this._serialize()));
            _writeBytesAsync(this._indexPath, bytes, (error) => {
                if (error) {
                    global.logError("Gemmifera: could not write the history index: " + error.message);
                }
            });
        }
        this.setOnPinnedEvicted(null);
        this._destroyed = true;
        this._generation++;
        this._jobs = [];
        this._listeners = [];
    }

    _enqueue(job) {
        if (this._destroyed) {
            return false;
        }
        if (this._jobs.length >= MAX_PENDING_JOBS) {
            global.logWarning("Gemmifera: clipboard history queue is full; item skipped");
            return false;
        }
        this._jobs.push(job);
        this._nextJob();
        return true;
    }

    _nextJob() {
        if (this._destroyed || this._jobRunning) {
            return;
        }
        while (this._jobs.length > 0) {
            const job = this._jobs.shift();
            if (job.generation !== this._generation) {
                continue;
            }
            this._jobRunning = true;
            let released = false;
            const release = () => {
                if (released) {
                    return;
                }
                released = true;
                this._jobRunning = false;
                this._nextJob();
            };
            const payload = (job.kind === "text" || job.kind === "files") ? job.dataBytes : job.bytes;
            _checksumBytesAsync(payload, (error, checksum) => {
                if (this._destroyed) {
                    release();
                    return;
                }
                if (error) {
                    global.logError("Gemmifera: could not checksum clipboard content: " + error.message);
                    release();
                    return;
                }
                if (!checksum) {
                    release();
                    return;
                }
                if (job.kind === "text") {
                    this._startAddText(job, checksum, release);
                } else if (job.kind === "files") {
                    this._startAddFiles(job, checksum, release);
                } else if (job.kind === "opaque") {
                    this._startAddOpaque(job, checksum, release);
                } else {
                    this._startAddImage(job, checksum, release);
                }
            }, () => this._destroyed || job.generation !== this._generation);
            return;
        }
    }

    _startAddText(job, checksum, release) {
        if (this._destroyed || job.generation !== this._generation) {
            release();
            return;
        }
        const existing = this._items.find((entry) => entry.kind === "text" && entry.checksum === checksum);
        if (existing) {
            this.promote(existing);
            release();
            return;
        }
        const preview = job.preview;
        const length = job.length;
        if (this._memoryOnly) {
            const entry = {
                kind: "text",
                textName: null,
                text: typeof job.text === "string" ? job.text : _decodeTextBytes(job.dataBytes),
                preview: preview,
                length: length,
                checksum: checksum,
            };
            this._insertEntry(entry, job.order);
            this._trim();
            this._scheduleSave();
            this._notifyChanged();
            release();
            return;
        }
        const textName = "text-" + _newEntryId() + ".txt";
        const path = GLib.build_filenamev([this._textsDir, textName]);
        this._activeFiles[path] = true;
        _writeBytesAsync(path, GLib.Bytes.new(job.dataBytes), (error) => {
            delete this._activeFiles[path];
            if (this._destroyed) {
                _deleteAsync(path);
                release();
                return;
            }
            if (error) {
                global.logError("Gemmifera: could not store clipboard text: " + error.message);
                _deleteAsync(path);
                this._cleanOrphanFilesAsync();
                release();
                return;
            }
            if (job.generation !== this._generation) {
                // The history was cleared while the write was in flight.
                _deleteAsync(path);
                release();
                return;
            }
            const entry = {
                kind: "text",
                textName: textName,
                preview: preview,
                length: length,
                checksum: checksum,
            };
            this._insertEntry(entry, job.order);
            this._trim();
            this._scheduleSave();
            this._notifyChanged();
            release();
        });
    }

    // Stores a copied-files entry following the text path: memory mode
    // keeps the URI list on the entry, disk mode writes the normalized
    // payload to texts/files-<uuid>.txt. A mode flip while the write is
    // in flight keeps the payload in RAM and removes the file.
    _startAddFiles(job, checksum, release) {
        if (this._destroyed || job.generation !== this._generation) {
            release();
            return;
        }
        const existing = this._items.find((entry) => entry.kind === "files" && entry.checksum === checksum);
        if (existing) {
            this.promote(existing);
            release();
            return;
        }
        if (this._memoryOnly) {
            this._insertEntry({
                kind: "files",
                mime: job.mime,
                textName: null,
                uris: job.uris.slice(),
                preview: job.preview,
                length: job.length,
                checksum: checksum,
            }, job.order);
            this._trim();
            this._scheduleSave();
            this._notifyChanged();
            release();
            return;
        }
        const textName = "files-" + _newEntryId() + ".txt";
        const path = GLib.build_filenamev([this._textsDir, textName]);
        this._activeFiles[path] = true;
        _writeBytesAsync(path, GLib.Bytes.new(job.dataBytes), (error) => {
            delete this._activeFiles[path];
            if (this._destroyed) {
                _deleteAsync(path);
                release();
                return;
            }
            if (error) {
                global.logError("Gemmifera: could not store the clipboard file list: " + error.message);
                _deleteAsync(path);
                this._cleanOrphanFilesAsync();
                release();
                return;
            }
            if (job.generation !== this._generation) {
                _deleteAsync(path);
                release();
                return;
            }
            this._insertEntry({
                kind: "files",
                mime: job.mime,
                textName: textName,
                preview: job.preview,
                length: job.length,
                checksum: checksum,
            }, job.order);
            this._trim();
            this._scheduleSave();
            this._notifyChanged();
            release();
        });
    }

    // Stores an opaque entry: memory mode keeps the bytes on the entry,
    // disk mode writes them verbatim to texts/blob-<uuid>.bin. A mode
    // flip while the write is in flight keeps the payload in RAM.
    _startAddOpaque(job, checksum, release) {
        if (this._destroyed || job.generation !== this._generation) {
            release();
            return;
        }
        const existing = this._items.find((entry) => entry.kind === "opaque" &&
            entry.mime === job.mime && entry.checksum === checksum);
        if (existing) {
            this.promote(existing);
            release();
            return;
        }
        if (this._memoryOnly) {
            this._insertEntry({
                kind: "opaque",
                mime: job.mime,
                textName: null,
                bytes: job.bytes,
                preview: job.preview,
                length: job.length,
                checksum: checksum,
            }, job.order);
            this._trim();
            this._scheduleSave();
            this._notifyChanged();
            release();
            return;
        }
        const textName = "blob-" + _newEntryId() + ".bin";
        const path = GLib.build_filenamev([this._textsDir, textName]);
        this._activeFiles[path] = true;
        _writeBytesAsync(path, GLib.Bytes.new(job.bytes), (error) => {
            delete this._activeFiles[path];
            if (this._destroyed) {
                _deleteAsync(path);
                release();
                return;
            }
            if (error) {
                global.logError("Gemmifera: could not store the clipboard payload: " + error.message);
                _deleteAsync(path);
                this._cleanOrphanFilesAsync();
                release();
                return;
            }
            if (job.generation !== this._generation) {
                _deleteAsync(path);
                release();
                return;
            }
            this._insertEntry({
                kind: "opaque",
                mime: job.mime,
                textName: textName,
                preview: job.preview,
                length: job.length,
                checksum: checksum,
            }, job.order);
            this._trim();
            this._scheduleSave();
            this._notifyChanged();
            release();
        });
    }

    _startAddImage(job, checksum, release) {
        if (this._destroyed || job.generation !== this._generation) {
            release();
            return;
        }
        const existing = this._items.find((entry) => entry.kind === "image" && entry.checksum === checksum);
        if (existing) {
            this.promote(existing);
            release();
            return;
        }

        if (this._memoryOnly) {
            this._startAddImageMemory(job, checksum, release);
            return;
        }
        const mime = job.mime;
        const id = _newEntryId();
        const fileName = "img-" + id + "." + _extensionForMime(mime);
        const previewName = "thumb-" + id + ".png";
        const path = GLib.build_filenamev([this._originalsDir, fileName]);
        const previewPath = GLib.build_filenamev([this._thumbnailsDir, previewName]);
        const gbytes = GLib.Bytes.new(job.bytes);
        job.bytes = null;

        let originalWritten = false;
        let previewWritten = false;
        let infoDone = false;
        let width = 0;
        let height = 0;
        let failed = false;
        let previewBytes = null;

        this._activeFiles[path] = true;
        this._activeFiles[previewPath] = true;

        const cleanup = (message) => {
            if (failed) {
                return;
            }
            failed = true;
            delete this._activeFiles[path];
            delete this._activeFiles[previewPath];
            global.logError("Gemmifera: " + message);
            if (originalWritten) {
                _deleteAsync(path);
            }
            if (previewWritten) {
                _deleteAsync(previewPath);
            }
            this._cleanOrphanFilesAsync();
            release();
        };

        const finish = () => {
            if (failed || this._destroyed || !originalWritten || !previewWritten || !infoDone) {
                return;
            }
            delete this._activeFiles[path];
            delete this._activeFiles[previewPath];
            if (job.generation !== this._generation) {
                _deleteAsync(path);
                _deleteAsync(previewPath);
                release();
                return;
            }
            const entry = {
                kind: "image",
                mime: mime,
                fileName: fileName,
                previewName: previewName,
                path: path,
                previewPath: previewPath,
                width: width,
                height: height,
                checksum: checksum,
            };
            this._insertEntry(entry, job.order);
            this._trim();
            this._scheduleSave();
            this._notifyChanged();
            release();
        };

        // Decodes the preview only after the header checks pass. GdkPixbuf
        // streams the image in small steps from the main loop, so the decode
        // no longer blocks the compositor for the whole image.
        const startDecode = () => {
            if (failed || this._destroyed) {
                return;
            }
            let stream = null;
            try {
                stream = Gio.MemoryInputStream.new_from_bytes(gbytes);
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                    stream, PREVIEW_SOURCE_WIDTH, PREVIEW_SOURCE_HEIGHT, true, null,
                    (source, result) => {
                        if (this._destroyed) {
                            return;
                        }
                        let pixbuf = null;
                        try {
                            pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(result);
                        } catch (e) {
                            cleanup("cannot decode clipboard image: " + e.message);
                            return;
                        }
                        let ok = false;
                        let thumbBytes = null;
                        try {
                            [ok, thumbBytes] = pixbuf.save_to_bufferv("png", [], []);
                        } catch (e) {
                            cleanup("could not encode the image preview: " + e.message);
                            return;
                        }
                        if (!ok || !thumbBytes || thumbBytes.length === 0) {
                            cleanup("could not encode the image preview");
                            return;
                        }
                        previewBytes = thumbBytes;
                        _writeBytesAsync(previewPath, GLib.Bytes.new(thumbBytes), (writeError) => {
                            if (this._destroyed) {
                                _deleteAsync(previewPath);
                                return;
                            }
                            if (writeError) {
                                if (failed) {
                                    _deleteAsync(previewPath);
                                } else {
                                    cleanup("could not store the image preview: " + writeError.message);
                                }
                                return;
                            }
                            previewWritten = true;
                            if (failed) {
                                delete this._activeFiles[previewPath];
                                _deleteAsync(previewPath);
                                return;
                            }
                            finish();
                        });
                    });
            } catch (e) {
                cleanup("could not start the clipboard image decode: " + e.message);
            }
        };

        // 1. Store the original bytes verbatim, then read only its header.
        // Dimensions, pixel count and image format are checked before any
        // pixel data is decoded, so a compressed image bomb or an SVG payload
        // never reaches the loader.
        _writeBytesAsync(path, gbytes, (error) => {
            if (this._destroyed) {
                _deleteAsync(path);
                return;
            }
            if (error) {
                if (failed) {
                    _deleteAsync(path);
                } else {
                    cleanup("could not store the clipboard image: " + error.message);
                }
                return;
            }
            originalWritten = true;
            if (failed) {
                _deleteAsync(path);
                return;
            }
            GdkPixbuf.Pixbuf.get_file_info_async(path, null, (source, result) => {
                if (this._destroyed) {
                    return;
                }
                let info = null;
                try {
                    info = GdkPixbuf.Pixbuf.get_file_info_finish(result);
                } catch (e) {
                    cleanup("could not read clipboard image dimensions: " + e.message);
                    return;
                }
                const format = info && info[0] ? info[0] : null;
                const formatName = format && typeof format.get_name === "function" ?
                    String(format.get_name()).toLowerCase() : "";
                if (formatName.indexOf("svg") !== -1) {
                    cleanup("unsupported clipboard image format: " + formatName);
                    return;
                }
                width = info && Number(info[1]) > 0 ? Number(info[1]) : 0;
                height = info && Number(info[2]) > 0 ? Number(info[2]) : 0;
                if (!width || !height) {
                    cleanup("invalid clipboard image dimensions");
                    return;
                }
                if (width * height > MAX_IMAGE_PIXELS) {
                    cleanup("clipboard image is too large: " + width + "x" + height);
                    return;
                }
                infoDone = true;
                startDecode();
            });
        });
    }

    // Memory-only image add. No file is written: the header is probed with
    // a PixbufLoader fed in idle chunks (format, SVG rejection and pixel
    // count are known before the preview decode starts, and an image bomb
    // never reaches the pixel loader), then the preview is decoded
    // asynchronously at thumbnail size. The entry keeps the original bytes
    // and the PNG preview bytes.
    _startAddImageMemory(job, checksum, release) {
        const bytes = job.bytes;
        const mime = job.mime;
        let failed = false;
        let width = 0;
        let height = 0;

        const fail = (message) => {
            if (failed) {
                return;
            }
            failed = true;
            global.logError("Gemmifera: " + message);
            release();
        };

        const startDecode = () => {
            if (failed || this._destroyed) {
                return;
            }
            try {
                const stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(bytes));
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                    stream, PREVIEW_SOURCE_WIDTH, PREVIEW_SOURCE_HEIGHT, true, null,
                    (source, result) => {
                        if (this._destroyed || failed) {
                            return;
                        }
                        let pixbuf = null;
                        try {
                            pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(result);
                        } catch (e) {
                            fail("cannot decode clipboard image: " + e.message);
                            return;
                        }
                        let ok = false;
                        let thumbBytes = null;
                        try {
                            [ok, thumbBytes] = pixbuf.save_to_bufferv("png", [], []);
                        } catch (e) {
                            fail("could not encode the image preview: " + e.message);
                            return;
                        }
                        if (!ok || !thumbBytes || thumbBytes.length === 0) {
                            fail("could not encode the image preview");
                            return;
                        }
                        if (job.generation !== this._generation) {
                            release();
                            return;
                        }
                        this._insertEntry({
                            kind: "image",
                            mime: mime,
                            fileName: null,
                            previewName: null,
                            path: null,
                            previewPath: null,
                            bytes: bytes,
                            previewBytes: thumbBytes,
                            width: width,
                            height: height,
                            checksum: checksum,
                        }, job.order);
                        this._trim();
                        this._notifyChanged();
                        release();
                    });
            } catch (e) {
                fail("could not start the clipboard image decode: " + e.message);
            }
        };

        const probeDone = () => {
            if (!(width > 0) || !(height > 0)) {
                fail("invalid clipboard image dimensions");
                return;
            }
            if (width * height > MAX_IMAGE_PIXELS) {
                fail("clipboard image is too large: " + width + "x" + height);
                return;
            }
            startDecode();
        };

        let loader = null;
        try {
            loader = new GdkPixbuf.PixbufLoader();
        } catch (e) {
            fail("could not start the clipboard image probe: " + e.message);
            return;
        }
        let offset = 0;
        const total = bytes.length;
        const probeStep = () => {
            if (failed || this._destroyed) {
                return;
            }
            if (job.generation !== this._generation) {
                release();
                return;
            }
            try {
                const end = Math.min(total, offset + CHECKSUM_CHUNK_BYTES);
                loader.write(bytes.subarray(offset, end));
                offset = end;
            } catch (e) {
                fail("could not read clipboard image header: " + e.message);
                return;
            }
            let formatName = "";
            try {
                const format = loader.get_format();
                if (format && typeof format.get_name === "function") {
                    formatName = String(format.get_name()).toLowerCase();
                }
            } catch (e) {
                // The format is tracked again on the next chunk.
            }
            if (formatName.indexOf("svg") !== -1) {
                fail("unsupported clipboard image format: " + formatName);
                return;
            }
            let pixbuf = null;
            try {
                pixbuf = loader.get_pixbuf();
            } catch (e) {
                pixbuf = null;
            }
            if (pixbuf && pixbuf.get_width() > 0 && pixbuf.get_height() > 0) {
                width = pixbuf.get_width();
                height = pixbuf.get_height();
                probeDone();
                return;
            }
            if (offset < total) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    probeStep();
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            try {
                loader.close();
                pixbuf = loader.get_pixbuf();
            } catch (e) {
                fail("could not read clipboard image header: " + e.message);
                return;
            }
            if (pixbuf && pixbuf.get_width() > 0 && pixbuf.get_height() > 0) {
                width = pixbuf.get_width();
                height = pixbuf.get_height();
                probeDone();
                return;
            }
            fail("invalid clipboard image dimensions");
        };
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            probeStep();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Inserts a finished async add at the position that matches the order in
    // which clipboard items arrived. Entries loaded from disk have no _order
    // and stay below new ones.
    // Conservative memory estimate: text is counted at 2 bytes per code
    // unit (ASCII strings may take 1 byte in SpiderMonkey), and the short
    // preview string is not counted at all. Overestimating is intentional:
    // the budget triggers earlier instead of letting RAM grow unnoticed.
    _entryMemBytes(entry) {
        let total = 0;
        if (typeof entry.text === "string") {
            total += entry.text.length * 2;
        }
        if (entry.bytes && entry.bytes.length) {
            total += entry.bytes.length;
        }
        if (entry.previewBytes && entry.previewBytes.length) {
            total += entry.previewBytes.length;
        }
        if (Array.isArray(entry.uris)) {
            for (const uri of entry.uris) {
                total += String(uri).length * 2;
            }
        }
        return total;
    }

    _insertEntry(entry, order) {
        entry._order = order;
        entry._memBytes = this._memoryOnly ? this._entryMemBytes(entry) : 0;
        let index = 0;
        while (index < this._items.length) {
            const other = this._items[index]._order;
            if (other !== undefined && other > order) {
                index++;
                continue;
            }
            break;
        }
        this._items.splice(index, 0, entry);
    }

    _loadAsync() {
        const loadGeneration = this._generation;
        let indexDone = false;
        let listingDone = 0;
        const records = [];
        let indexOutdated = false;
        const listings = { originals: [], thumbnails: [], texts: [] };

        const maybeApply = () => {
            if (!indexDone || listingDone < 3) {
                return;
            }
            this._applyLoad(records, indexOutdated, listings, loadGeneration);
        };

        _readIndexAsync(this._indexPath, MAX_INDEX_BYTES, (error, contents) => {
            if (error) {
                if (!_isNotFound(error)) {
                    global.logError("Gemmifera: could not read the history index: " + error.message);
                    // An unreadable or oversized index is rewritten from the
                    // entries that could be kept.
                    indexOutdated = true;
                }
            } else {
                let data = null;
                try {
                    data = JSON.parse(ByteArray.toString(contents));
                } catch (e) {
                    global.logError("Gemmifera: cannot parse the history index: " + e.message);
                }
                if (data && Array.isArray(data.entries)) {
                    for (const record of data.entries) {
                        records.push(record);
                    }
                    if (data.version !== INDEX_VERSION) {
                        indexOutdated = true;
                    }
                } else {
                    indexOutdated = true;
                }
            }
            indexDone = true;
            maybeApply();
        });

        const onListed = (key) => (error, names) => {
            if (error && !_isNotFound(error)) {
                global.logError("Gemmifera: could not read the history storage: " + error.message);
            }
            listings[key] = names || [];
            listingDone++;
            maybeApply();
        };
        _listNamesAsync(this._originalsDir, onListed("originals"));
        _listNamesAsync(this._thumbnailsDir, onListed("thumbnails"));
        _listNamesAsync(this._textsDir, onListed("texts"));
    }

    _applyLoad(records, outdated, listings, loadGeneration) {
        const originals = Object.create(null);
        for (const name of listings.originals) {
            originals[name] = true;
        }
        const thumbnails = Object.create(null);
        for (const name of listings.thumbnails) {
            thumbnails[name] = true;
        }
        const texts = Object.create(null);
        for (const name of listings.texts) {
            texts[name] = true;
        }

        const entries = [];
        const legacyJobs = [];
        let needsSave = outdated;

        for (const record of records) {
            // Pinned entries may exceed the configured limit, but the index
            // never holds more than MAX_LIMIT entries; _trim() applies the
            // configured limit after loading.
            if (entries.length >= MAX_LIMIT) {
                needsSave = true;
                break;
            }
            if (!record || typeof record !== "object") {
                needsSave = true;
                continue;
            }
            if (record.kind === "text") {
                if (typeof record.text === "string" && record.text.length > 0) {
                    // Version 1 stored full text in history.json; move it to
                    // texts/ and keep only the preview in the index. The
                    // placeholder is filled asynchronously below.
                    const placeholder = { kind: "text" };
                    entries.push(placeholder);
                    legacyJobs.push({ entry: placeholder, text: record.text });
                    needsSave = true;
                    continue;
                }
                if (!_isSafeName(record.textName) ||
                    typeof record.preview !== "string" || typeof record.checksum !== "string" ||
                    !texts[record.textName]) {
                    needsSave = true;
                    continue;
                }
                entries.push({
                    kind: "text",
                    textName: record.textName,
                    preview: record.preview,
                    length: Number(record.length) > 0 ? Number(record.length) : 0,
                    checksum: record.checksum,
                    pinned: record.pinned === true,
                });
            } else if (record.kind === "files") {
                if (!_isSafeName(record.textName) ||
                    typeof record.preview !== "string" || typeof record.checksum !== "string" ||
                    !texts[record.textName] ||
                    (record.mime !== FILES_MIME && record.mime !== URI_LIST_MIME)) {
                    needsSave = true;
                    continue;
                }
                entries.push({
                    kind: "files",
                    mime: record.mime,
                    textName: record.textName,
                    preview: record.preview,
                    length: Number(record.length) > 0 ? Number(record.length) : 0,
                    checksum: record.checksum,
                    pinned: record.pinned === true,
                });
            } else if (record.kind === "opaque") {
                if (!_isSafeName(record.textName) ||
                    typeof record.preview !== "string" || typeof record.checksum !== "string" ||
                    !texts[record.textName] ||
                    OPAQUE_MIMES.indexOf(_baseMimeOf(record.mime)) === -1) {
                    needsSave = true;
                    continue;
                }
                entries.push({
                    kind: "opaque",
                    mime: record.mime,
                    textName: record.textName,
                    preview: record.preview,
                    length: Number(record.length) > 0 ? Number(record.length) : 0,
                    checksum: record.checksum,
                    pinned: record.pinned === true,
                });
            } else if (record.kind === "image") {
                const entry = this._entryFromRecord(record, originals, thumbnails);
                if (entry) {
                    entries.push(entry);
                } else {
                    needsSave = true;
                }
            } else {
                needsSave = true;
            }
        }

        const complete = () => {
            if (this._destroyed) {
                return;
            }
            let loaded = entries;
            if (loadGeneration !== this._generation) {
                // The history was cleared while the index was loading.
                loaded = [];
                needsSave = true;
            }
            // Keep entries added while the index was loading at the top.
            this._items = this._items.slice();
            for (const entry of loaded) {
                const duplicate = this._items.some((item) =>
                    item.kind === entry.kind && item.checksum && item.checksum === entry.checksum);
                if (duplicate) {
                    needsSave = true;
                    continue;
                }
                this._items.push(entry);
            }
            if (this._items.length > this._limit) {
                needsSave = true;
            }
            this._loaded = true;
            this._trim();
            // The index is user-editable data: enforce the same pin limit
            // on load as setPinned() does at runtime. Clear the oldest extra
            // pinned flags first, then trim the now-unpinned entries.
            let pinned = 0;
            for (const entry of this._items) {
                if (entry.pinned) {
                    pinned++;
                }
            }
            const allowedPinned = this.maxPinned();
            if (pinned > allowedPinned) {
                let excess = pinned - allowedPinned;
                for (let i = this._items.length - 1; i >= 0 && excess > 0; i--) {
                    if (this._items[i].pinned) {
                        this._items[i].pinned = false;
                        excess--;
                    }
                }
                global.logWarning("Gemmifera: " + (pinned - allowedPinned) +
                    " pinned entries exceed the history size; extra pinned flags were cleared");
                needsSave = true;
                this._trim();
            }

            const keepOriginals = Object.create(null);
            const keepThumbnails = Object.create(null);
            const keepTexts = Object.create(null);
            for (const entry of this._items) {
                if (entry.kind === "text" || entry.kind === "files" || entry.kind === "opaque") {
                    keepTexts[entry.textName] = true;
                } else if (entry.kind === "image") {
                    keepOriginals[entry.fileName] = true;
                    keepThumbnails[entry.previewName] = true;
                }
            }
            this._cleanDirectoryAsync(this._originalsDir, keepOriginals);
            this._cleanDirectoryAsync(this._thumbnailsDir, keepThumbnails);
            this._cleanDirectoryAsync(this._textsDir, keepTexts);

            if (needsSave || this._dirty) {
                this._scheduleSave();
            }
            this._notifyChanged();
        };

        if (legacyJobs.length === 0) {
            complete();
            return;
        }

        const processLegacy = (index) => {
            if (this._destroyed) {
                return;
            }
            if (loadGeneration !== this._generation) {
                complete();
                return;
            }
            if (index >= legacyJobs.length) {
                complete();
                return;
            }
            const item = legacyJobs[index];
            const text = item.text;
            item.text = null;
            if (typeof text !== "string" || text.length === 0) {
                const at = entries.indexOf(item.entry);
                if (at !== -1) {
                    entries.splice(at, 1);
                }
                needsSave = true;
                processLegacy(index + 1);
                return;
            }
            const dataBytes = ByteArray.fromString(text);
            _checksumBytesAsync(dataBytes, (error, checksum) => {
                if (this._destroyed) {
                    return;
                }
                if (loadGeneration !== this._generation) {
                    complete();
                    return;
                }
                if (error || !checksum) {
                    if (error) {
                        global.logError("Gemmifera: could not migrate a text entry: " + error.message);
                    }
                    const at = entries.indexOf(item.entry);
                    if (at !== -1) {
                        entries.splice(at, 1);
                    }
                    needsSave = true;
                    processLegacy(index + 1);
                    return;
                }
                const id = _newEntryId();
                const textName = "text-" + id + ".txt";
                item.entry.textName = textName;
                item.entry.preview = _formatTextPreview(text);
                item.entry.length = text.length;
                item.entry.checksum = checksum;
                const path = GLib.build_filenamev([this._textsDir, textName]);
                this._activeFiles[path] = true;
                _writeBytesAsync(path, GLib.Bytes.new(dataBytes), (writeError) => {
                    delete this._activeFiles[path];
                    if (this._destroyed) {
                        _deleteAsync(path);
                        return;
                    }
                    if (writeError) {
                        global.logError("Gemmifera: could not migrate a text entry: " + writeError.message);
                        const at = entries.indexOf(item.entry);
                        if (at !== -1) {
                            entries.splice(at, 1);
                        }
                        needsSave = true;
                        _deleteAsync(path);
                    }
                    processLegacy(index + 1);
                });
            }, () => this._destroyed || loadGeneration !== this._generation);
        };
        processLegacy(0);
    }

    _entryFromRecord(record, originals, thumbnails) {
        const mime = typeof record.mime === "string" && record.mime.indexOf("image/") === 0 ? record.mime : null;
        const fileName = typeof record.fileName === "string" ? record.fileName : null;
        const previewName = typeof record.previewName === "string" ? record.previewName : null;
        const width = Number(record.width);
        const height = Number(record.height);
        if (!mime || !fileName || !previewName) {
            return null;
        }
        if (!_isSafeName(fileName) || !_isSafeName(previewName)) {
            return null;
        }
        if (!(width > 0) || !(height > 0)) {
            return null;
        }
        if (!originals[fileName] || !thumbnails[previewName]) {
            return null;
        }
        return {
            kind: "image",
            mime: mime,
            fileName: fileName,
            previewName: previewName,
            path: GLib.build_filenamev([this._originalsDir, fileName]),
            previewPath: GLib.build_filenamev([this._thumbnailsDir, previewName]),
            width: width,
            height: height,
            checksum: typeof record.checksum === "string" ? record.checksum : "",
            pinned: record.pinned === true,
        };
    }

    _serialize() {
        const entries = this._items.map((entry) => {
            // The optional pinned flag is written only when set, so index
            // version 2 stays readable by older builds that ignore it.
            if (entry.kind === "text") {
                const record = {
                    kind: "text",
                    textName: entry.textName,
                    preview: entry.preview,
                    length: entry.length,
                    checksum: entry.checksum,
                };
                if (entry.pinned) {
                    record.pinned = true;
                }
                return record;
            }
            if (entry.kind === "files" || entry.kind === "opaque") {
                const record = {
                    kind: entry.kind,
                    mime: entry.mime,
                    textName: entry.textName,
                    preview: entry.preview,
                    length: entry.length,
                    checksum: entry.checksum,
                };
                if (entry.pinned) {
                    record.pinned = true;
                }
                return record;
            }
            const record = {
                kind: "image",
                mime: entry.mime,
                fileName: entry.fileName,
                previewName: entry.previewName,
                width: entry.width,
                height: entry.height,
                checksum: entry.checksum,
            };
            if (entry.pinned) {
                record.pinned = true;
            }
            return record;
        });
        return JSON.stringify({ version: INDEX_VERSION, entries: entries });
    }

    _scheduleSave() {
        if (this._destroyed || this._memoryOnly) {
            // Memory-only mode never writes an index.
            return;
        }
        this._dirty = true;
        if (!this._loaded || this._saveTimer) {
            return;
        }
        this._saveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, SAVE_DELAY_MS, () => {
            this._saveTimer = 0;
            this._saveNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _saveNow() {
        if (this._destroyed || !this._loaded || !this._dirty) {
            return;
        }
        if (this._saving) {
            this._saveAgain = true;
            return;
        }
        this._dirty = false;
        this._saving = true;
        const bytes = GLib.Bytes.new(ByteArray.fromString(this._serialize()));
        const cancellable = new Gio.Cancellable();
        this._saveCancellable = cancellable;
        _writeBytesAsync(this._indexPath, bytes, (error) => {
            if (this._saveCancellable === cancellable) {
                this._saveCancellable = null;
            }
            this._saving = false;
            if (this._destroyed) {
                return;
            }
            if (error) {
                global.logError("Gemmifera: could not write the history index: " + error.message);
                this._dirty = true;
            }
            if (this._saveAgain) {
                this._saveAgain = false;
                this._saveNow();
            }
        }, cancellable);
    }

    // Applies the configured entry limit, the hard MAX_LIMIT ceiling and the
    // memory-only byte budget. Pinned entries are never removed by the
    // configured limit, but the hard ceiling and the memory budget also
    // evict the oldest pinned entry when nothing else is left, so the index
    // and RAM can never grow without bound; such an eviction is reported to
    // the applet (notification) instead of happening silently.
    // The newest entry at index 0 is never removed: otherwise a fully pinned
    // history at the configured limit would delete every new copy at once
    // and the applet would look broken.
    _trim() {
        let changed = false;
        const removeAt = (index) => {
            this._unlink(this._items.splice(index, 1)[0]);
            changed = true;
        };
        while (this._items.length > this._limit) {
            let removed = false;
            for (let i = this._items.length - 1; i >= 1; i--) {
                if (!this._items[i].pinned) {
                    removeAt(i);
                    removed = true;
                    break;
                }
            }
            if (!removed) {
                break;
            }
        }
        while (this._items.length > MAX_LIMIT) {
            let removed = false;
            for (let i = this._items.length - 1; i >= 1; i--) {
                if (!this._items[i].pinned) {
                    removeAt(i);
                    removed = true;
                    break;
                }
            }
            if (!removed) {
                global.logWarning("Gemmifera: more than " + MAX_LIMIT +
                    " pinned entries; the oldest pinned entry was removed");
                this._notifyPinnedEvicted("full");
                removeAt(this._items.length - 1);
            }
        }
        if (this._memoryOnly) {
            let total = 0;
            for (const entry of this._items) {
                total += entry._memBytes || 0;
            }
            while (total > MAX_MEMORY_BYTES && this._items.length > 1) {
                let index = -1;
                let pinnedEvicted = false;
                for (let i = this._items.length - 1; i >= 1; i--) {
                    if (!this._items[i].pinned) {
                        index = i;
                        break;
                    }
                }
                if (index === -1) {
                    index = this._items.length - 1;
                    pinnedEvicted = true;
                }
                if (pinnedEvicted) {
                    global.logWarning("Gemmifera: memory budget reached with only pinned entries; the oldest pinned entry was removed");
                    this._notifyPinnedEvicted("memory");
                }
                total -= this._items[index]._memBytes || 0;
                removeAt(index);
            }
        }
        return changed;
    }

    _unlink(entry) {
        if (!entry) {
            return;
        }
        // Drop in-memory payloads first so a removed entry cannot be
        // restored from a stale reference anywhere.
        entry.text = null;
        entry.bytes = null;
        entry.previewBytes = null;
        entry.uris = null;
        if (entry.kind === "text" || entry.kind === "files" || entry.kind === "opaque") {
            if (_isSafeName(entry.textName)) {
                const path = GLib.build_filenamev([this._textsDir, entry.textName]);
                if (_isUnderDir(this._textsDir, path) && !this._activeFiles[path]) {
                    _deleteAsync(path);
                }
            }
            return;
        }
        if (entry.kind !== "image") {
            return;
        }
        // Paths are rebuilt from the validated file names, never taken
        // from entry.path/entry.previewPath, so a stale or foreign path
        // on the object can never delete a file outside the data dirs.
        const stored = [
            [this._originalsDir, entry.fileName],
            [this._thumbnailsDir, entry.previewName],
        ];
        for (const [dir, name] of stored) {
            if (!_isSafeName(name)) {
                continue;
            }
            const path = GLib.build_filenamev([dir, name]);
            if (_isUnderDir(dir, path) && !this._activeFiles[path]) {
                _deleteAsync(path);
            }
        }
    }

    // Removes files that no current entry references (left behind by a
    // failed or interrupted write). Files still being written by queued
    // jobs are protected through _activeFiles. Runs after failed writes;
    // the full cleanup on load and on clear covers the remaining cases.
    _cleanOrphanFilesAsync() {
        if (this._destroyed) {
            return;
        }
        const keepOriginals = Object.create(null);
        const keepThumbnails = Object.create(null);
        const keepTexts = Object.create(null);
        for (const entry of this._items) {
            if ((entry.kind === "text" || entry.kind === "files" || entry.kind === "opaque") &&
                _isSafeName(entry.textName)) {
                keepTexts[entry.textName] = true;
            } else if (entry.kind === "image") {
                if (_isSafeName(entry.fileName)) {
                    keepOriginals[entry.fileName] = true;
                }
                if (_isSafeName(entry.previewName)) {
                    keepThumbnails[entry.previewName] = true;
                }
            }
        }
        this._cleanDirectoryAsync(this._originalsDir, keepOriginals);
        this._cleanDirectoryAsync(this._thumbnailsDir, keepThumbnails);
        this._cleanDirectoryAsync(this._textsDir, keepTexts);
    }

    _cleanDirectoryAsync(dirPath, keep) {
        _listNamesAsync(dirPath, (error, names) => {
            if (error) {
                if (!_isNotFound(error)) {
                    global.logError("Gemmifera: could not clean the history storage " + dirPath + ": " + error.message);
                }
                return;
            }
            for (const name of names || []) {
                if (!_isSafeName(name) || (keep && keep[name])) {
                    continue;
                }
                const path = GLib.build_filenamev([dirPath, name]);
                if (this._activeFiles[path]) {
                    continue;
                }
                // Re-check against the current entries at delete time:
                // the keep set above is a snapshot from before this async
                // listing, so an entry added while the index was loading
                // (or while directory was being listed) could otherwise
                // have its just-written file deleted as an orphan. Found
                // by the 0.6.1 standalone tests with a files entry.
                let referenced = false;
                for (const entry of this._items) {
                    if (entry.textName === name || entry.fileName === name ||
                        entry.previewName === name) {
                        referenced = true;
                        break;
                    }
                }
                if (referenced) {
                    continue;
                }
                _deleteAsync(path);
            }
        });
    }

    _removeLegacyCacheAsync() {
        // 0.1.0 used ~/.cache/gemmifera@SirafimsBrain for the session cache.
        const legacyDir = GLib.build_filenamev([GLib.get_user_cache_dir(), "gemmifera@SirafimsBrain"]);
        _listNamesAsync(legacyDir, (error, names) => {
            if (error || !names) {
                return;
            }
            if (names.length === 0) {
                _removeDirQuietAsync(legacyDir);
                return;
            }
            const safeNames = names.filter((name) => _isSafeName(name));
            let remaining = safeNames.length;
            for (const name of safeNames) {
                const path = GLib.build_filenamev([legacyDir, name]);
                if (!_isUnderDir(legacyDir, path)) {
                    remaining--;
                    continue;
                }
                _deleteAsync(path, () => {
                    remaining--;
                    if (remaining === 0) {
                        _removeDirQuietAsync(legacyDir);
                    }
                });
            }
        });
    }

    _notifyChanged() {
        if (this._destroyed) {
            return;
        }
        for (const listener of this._listeners.slice()) {
            listener();
        }
    }
};

// One History instance is shared by all applet objects in the Cinnamon
// process. The applet module system caches this file, and an applet reload
// can briefly overlap two objects; a shared store with reference counting
// prevents two writers from replacing or cleaning each other's files.
let _sharedHistory = null;
let _sharedRefs = 0;

function acquireHistory(limit, onChanged, memoryOnly, onPinnedEvicted) {
    if (!_sharedHistory) {
        _sharedHistory = new History(limit, null, {
            memoryOnly: memoryOnly === true,
            onPinnedEvicted: onPinnedEvicted,
        });
    } else {
        _sharedHistory.setLimit(limit);
        if (memoryOnly === true || memoryOnly === false) {
            _sharedHistory.setMemoryOnly(memoryOnly);
        }
        _sharedHistory.setOnPinnedEvicted(onPinnedEvicted);
    }
    _sharedRefs++;
    if (onChanged) {
        _sharedHistory.subscribe(onChanged);
    }
    return _sharedHistory;
}

function releaseHistory(history, onChanged) {
    if (!_sharedHistory || history !== _sharedHistory) {
        return;
    }
    if (onChanged) {
        _sharedHistory.unsubscribe(onChanged);
    }
    _sharedRefs = Math.max(0, _sharedRefs - 1);
    if (_sharedRefs === 0) {
        _sharedHistory.destroy();
        _sharedHistory = null;
    }
}
