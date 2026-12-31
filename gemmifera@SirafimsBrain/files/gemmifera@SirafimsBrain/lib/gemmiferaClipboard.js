// Native clipboard monitor and writer for Gemmifera.
// Uses Cinnamon/Muffin's Meta.Selection (works on X11 and Wayland) and
// St.Clipboard, so no external tools or libraries are needed.
//
// Content classification (2026-12-24): every clipboard change is classified
// by _classifyMimes() into exactly one kind, in this order: secret hint,
// copied files (x-special/gnome-copied-files), raster image, link list
// (text/uri-list), text, opaque self-contained format (opt-in), otherwise
// ignored with a log line. Images win over text/uri-list because browsers
// and some apps offer both when an image is copied. Comparison for classification uses the normalized base
// MIME (before ';', trimmed, lower-cased), so "text/plain; charset=utf-8"
// and "TEXT/PLAIN" match; transfer_async() always receives the original
// MIME string returned by get_mimetypes().

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const ByteArray = imports.byteArray;

// Plain-text targets recognized by the classifier. The actual target is
// chosen by _findTextMime(): explicit UTF-8 targets win over bare
// text/plain, whose payload can differ (some sites/apps put escaped JSON
// text there while UTF8_STRING holds the real UTF-8 text).
// Raster image candidates. The effective list is intersected with the
// formats the installed gdk-pixbuf loaders really understand (see
// _availableImageMimes), so a system without a webp loader never accepts
// a webp entry it would only lose while decoding the preview later.
const IMAGE_MIME_CANDIDATES = [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/bmp",
    "image/tiff",
    "image/gif",
];
const FILES_MIME = "x-special/gnome-copied-files";
const URI_LIST_MIME = "text/uri-list";
// Self-contained formats kept verbatim in opaque mode. Application-private
// formats (application/x-libreoffice-*, application/x-qt-image, GIMP tiles
// and similar) are deliberately absent: they describe the source process
// state and are meaningless after it closes.
const OPAQUE_MIMES = [
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "application/json",
    "text/csv",
    "text/calendar",
];
// Selection service targets reported by X11/Wayland sources themselves;
// they carry no user payload and must never classify as content.
const SERVICE_TARGETS = [
    "targets",
    "timestamp",
    "multiple",
    "save_targets",
    "delete",
    "insert_property",
    "insert_selection",
];
// MIME hints that password managers and clipboard tools add to secrets.
const SECRET_MIMES = [
    "x-kde-passwordmanagerhint",
    "application/x-kde-passwordmanagerhint",
    "org.nspasteboard.concealedtype",
    "org.nspasteboard.transienttype",
];
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
// Copied-file lists and opaque payloads are text-sized lists/documents.
const MAX_LIST_BYTES = 4 * 1024 * 1024;
const MAX_OPAQUE_BYTES = 4 * 1024 * 1024;

// Image MIME types accepted for this clipboard change. The static list is
// intersected with the formats the installed gdk-pixbuf loaders really
// understand, so a system without a webp loader never accepts a webp entry
// it would only lose while decoding the preview later. The loader set
// cannot change during a Cinnamon session, so the result is computed once
// and cached for the lifetime of the process.
let _imageMimesCache = null;
function _availableImageMimes() {
    if (_imageMimesCache) {
        return _imageMimesCache;
    }
    let available = null;
    try {
        const formats = GdkPixbuf.Pixbuf.get_formats();
        available = Object.create(null);
        for (const format of formats) {
            const mimes = typeof format.get_mime_types === "function" ?
                format.get_mime_types() : [];
            for (const mime of mimes) {
                available[String(mime).toLowerCase()] = true;
            }
        }
    } catch (e) {
        available = null;
    }
    // No loader information (or an empty list) falls back to the static
    // candidate list; the History header checks still reject SVG and
    // undecodable data before any preview decode.
    const mimes = IMAGE_MIME_CANDIDATES.filter((mime) =>
        !available || Object.keys(available).length === 0 || available[mime.toLowerCase()]);
    _imageMimesCache = mimes.length > 0 ? mimes : IMAGE_MIME_CANDIDATES.slice();
    return _imageMimesCache;
}

// Normalized base MIME for classification only; never used for transfer.
function _baseMime(mime) {
    return String(mime).split(";")[0].trim().toLowerCase();
}

// First original MIME string whose base equals one of `bases` (in order).
function _findMime(mimes, bases) {
    for (const base of bases) {
        for (const mime of mimes) {
            if (typeof mime === "string" && _baseMime(mime) === base) {
                return mime;
            }
        }
    }
    return null;
}

function _isSecretContent(mimes) {
    for (const mime of mimes) {
        if (typeof mime !== "string") {
            continue;
        }
        const lower = mime.toLowerCase();
        if (SECRET_MIMES.indexOf(_baseMime(mime)) !== -1) {
            return true;
        }
        if (lower.indexOf("excludeclipboardcontentfrommonitorprocessing") !== -1) {
            return true;
        }
    }
    return false;
}

// Picks the best plain-text target. Explicit UTF-8 offers (UTF8_STRING or
// text/plain with charset=utf-8) win regardless of the order returned by
// Meta.Selection; bare text/plain is used only when no UTF-8 target exists.
function _findTextMime(mimes) {
    let fallback = null;
    for (const mime of mimes) {
        if (typeof mime !== "string") {
            continue;
        }
        const base = _baseMime(mime);
        if (base !== "text/plain" && base !== "utf8_string") {
            continue;
        }
        const normalized = String(mime).toLowerCase().replace(/[\s"]/g, "");
        if (normalized === "utf8_string" || normalized.indexOf("charset=utf-8") !== -1) {
            return mime;
        }
        if (fallback === null) {
            fallback = mime;
        }
    }
    return fallback;
}

// Classifies a MIME list. Returns {kind, mime} where mime is the original
// string to pass to transfer_async(), or null for service-only/empty and
// unsupported content. `options` mirrors the capture-* settings.
function _classifyMimes(mimes, options) {
    if (!mimes || mimes.length === 0) {
        return null;
    }
    const opts = options || {};
    const want = (name) => opts[name] !== false;
    if (opts.excludeSecrets !== false && _isSecretContent(mimes)) {
        return { kind: "secret", mime: null };
    }
    if (want("captureFiles")) {
        const filesMime = _findMime(mimes, [_baseMime(FILES_MIME)]);
        if (filesMime) {
            return { kind: "files", mime: filesMime };
        }
    }
    // Raster images are checked before text/uri-list: browsers often offer
    // both image/png and text/uri-list for a copied image, and the image is
    // what the user copied.
    if (want("captureImages")) {
        const imageMime = _findMime(mimes, _availableImageMimes().map(_baseMime));
        if (imageMime) {
            return { kind: "image", mime: imageMime };
        }
    }
    if (want("captureFiles")) {
        const uriMime = _findMime(mimes, [_baseMime(URI_LIST_MIME)]);
        if (uriMime) {
            return { kind: "files", mime: uriMime };
        }
    }
    if (want("captureText")) {
        const textMime = _findTextMime(mimes);
        if (textMime) {
            return { kind: "text", mime: textMime };
        }
    }
    if (opts.captureOther === true) {
        const opaqueMime = _findMime(mimes, OPAQUE_MIMES.map(_baseMime));
        if (opaqueMime) {
            return { kind: "opaque", mime: opaqueMime };
        }
    }
    const onlyService = mimes.every((mime) =>
        typeof mime !== "string" || SERVICE_TARGETS.indexOf(_baseMime(mime)) !== -1);
    if (onlyService) {
        return null;
    }
    return { kind: "unsupported", mime: null };
}

// Decodes clipboard bytes as text. Strict UTF-8 first; on failure the
// legacy single-byte windows-1252 decoding (what old X11 STRING sources
// produce); lossy UTF-8 only as the last resort. Returns
// {text, transcoded} where transcoded is true when `bytes` must be
// replaced by the UTF-8 re-encoding of `text` before storing, so the
// stored payload always matches the decoded string.
function _decodeTextBytesWithFallback(bytes) {
    if (!bytes || bytes.length === 0) {
        return { text: "", transcoded: false };
    }
    if (typeof TextDecoder === "function") {
        try {
            return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), transcoded: false };
        } catch (e) {
            // Not valid UTF-8: try the legacy encoding below.
        }
        try {
            return { text: new TextDecoder("windows-1252").decode(bytes), transcoded: true };
        } catch (e) {
            // Encoding unsupported in this runtime: lossy UTF-8 below.
        }
        try {
            return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), transcoded: true };
        } catch (e) {
            // Fall through to the ByteArray decoder below.
        }
    }
    return { text: ByteArray.toString(bytes), transcoded: true };
}

function _decodeTextBytes(bytes) {
    return _decodeTextBytesWithFallback(bytes).text;
}

// Decodes literal \uXXXX escape sequences (JSON-style text copied from
// some websites) into real characters. This is an opt-in transformation
// used only when showing and restoring text (see the decode-unicode-escapes
// setting); stored text is always kept byte for byte. Surrogate pairs are
// combined, an escaped backslash (\\) is kept as is, and text without valid
// escapes is returned unchanged. A lone surrogate escape is left literal:
// it has no character to denote, and String.fromCharCode() would produce an
// unpaired surrogate that ByteArray.fromString() can only corrupt or reject.
function _decodeUnicodeEscapes(text) {
    if (typeof text !== "string" || text.indexOf("\\u") === -1) {
        return text;
    }
    let out = "";
    let changed = false;
    const hex4 = /^[0-9a-fA-F]{4}$/;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch !== "\\") {
            out += ch;
            continue;
        }
        if (text[i + 1] === "\\") {
            out += "\\\\";
            i++;
            continue;
        }
        if (text[i + 1] === "u" && hex4.test(text.substr(i + 2, 4))) {
            const code = parseInt(text.substr(i + 2, 4), 16);
            if (code >= 0xD800 && code <= 0xDBFF && text[i + 6] === "\\" &&
                text[i + 7] === "u" && hex4.test(text.substr(i + 8, 4))) {
                const low = parseInt(text.substr(i + 8, 4), 16);
                if (low >= 0xDC00 && low <= 0xDFFF) {
                    out += String.fromCharCode(code, low);
                    i += 11;
                    changed = true;
                    continue;
                }
            }
            if (code >= 0xD800 && code <= 0xDFFF) {
                // Lone surrogate: keep the escape sequence as copied.
                out += text.substr(i, 6);
                i += 5;
                continue;
            }
            out += String.fromCharCode(code);
            i += 5;
            changed = true;
            continue;
        }
        out += ch;
    }
    return changed ? out : text;
}

// Parses an x-special/gnome-copied-files payload: first line is "copy" or
// "cut", the remaining non-empty lines are URIs.
function _parseCopiedFiles(text) {
    const lines = String(text || "").split(/\r?\n/);
    const cut = lines.length > 0 && lines[0].trim() === "cut";
    const uris = [];
    for (let i = 1; i < lines.length; i++) {
        const uri = lines[i].trim();
        if (uri) {
            uris.push(uri);
        }
    }
    return { cut: cut, uris: uris };
}

// Parses a text/uri-list payload: one URI per line, '#' lines are comments.
function _parseUriList(text) {
    const uris = [];
    for (const line of String(text || "").split(/\r?\n/)) {
        const uri = line.trim();
        if (uri && uri.indexOf("#") !== 0) {
            uris.push(uri);
        }
    }
    return { cut: false, uris: uris };
}

// Normalized payload used for storage checksums and for restoring files.
// Restoring is always "copy": a remembered "cut" must never move the
// user's files later, when the paste finally happens.
function _copiedFilesPayload(mime, uris) {
    if (_baseMime(mime) === _baseMime(FILES_MIME)) {
        return "copy\n" + uris.join("\n") + "\n";
    }
    return uris.join("\n") + "\n";
}

var ClipboardWatcher = class ClipboardWatcher {
    constructor(onContent, options) {
        this._onContent = onContent;
        this._selection = null;
        this._signalId = 0;
        this._generation = 0;
        this._ownChange = false;
        const opts = options || {};
        this._excludeSecrets = opts.excludeSecrets !== false;
        this._captureText = opts.captureText !== false;
        this._captureImages = opts.captureImages !== false;
        this._captureFiles = opts.captureFiles !== false;
        // Opaque (unknown self-contained) formats are opt-in.
        this._captureOther = opts.captureOther === true;
        this._skippedLogged = Object.create(null);
    }

    // Enables or disables skipping clipboard content marked as secret.
    setExcludeSecrets(value) {
        this._excludeSecrets = value !== false;
    }

    // Applies capture-* settings to the running watcher.
    setCaptureOptions(options) {
        const opts = options || {};
        if ("captureText" in opts) {
            this._captureText = opts.captureText !== false;
        }
        if ("captureImages" in opts) {
            this._captureImages = opts.captureImages !== false;
        }
        if ("captureFiles" in opts) {
            this._captureFiles = opts.captureFiles !== false;
        }
        if ("captureOther" in opts) {
            this._captureOther = opts.captureOther === true;
        }
    }

    _classifyOptions() {
        return {
            excludeSecrets: this._excludeSecrets,
            captureText: this._captureText,
            captureImages: this._captureImages,
            captureFiles: this._captureFiles,
            captureOther: this._captureOther,
        };
    }

    // Starts listening to clipboard owner changes. Returns false when the
    // compositor selection object is not available.
    start() {
        if (!global.display || typeof global.display.get_selection !== "function") {
            global.logError("Gemmifera: global.display.get_selection is not available");
            return false;
        }
        try {
            // Muffin's MetaSelection manages all selection types itself;
            // the type is passed to get_mimetypes() and transfer_async().
            this._selection = global.display.get_selection();
        } catch (e) {
            global.logError("Gemmifera: could not get the clipboard selection: " + e.message);
            return false;
        }
        if (!this._selection) {
            global.logError("Gemmifera: the clipboard selection is null");
            return false;
        }
        this._signalId = this._selection.connect("owner-changed", (selection, selectionType, source) => {
            if (this._ownChange) {
                return;
            }
            if (selectionType !== Meta.SelectionType.SELECTION_CLIPBOARD || !source) {
                return;
            }
            this._capture();
        });
        this.captureCurrent();
        return true;
    }

    stop() {
        // Invalidate reads that are still in flight.
        this._generation++;
        this._ownChange = false;
        if (this._selection && this._signalId > 0) {
            this._selection.disconnect(this._signalId);
        }
        this._signalId = 0;
        this._selection = null;
    }

    // Runs a clipboard write made by the applet itself. St.Clipboard emits
    // owner-changed synchronously; the flag skips that self-generated event
    // so restoring an entry does not re-read and re-checksum the payload.
    runOwnChange(fn) {
        this._ownChange = true;
        try {
            fn();
        } finally {
            this._ownChange = false;
        }
    }

    captureCurrent() {
        if (this._selection) {
            this._capture();
        }
    }

    _logUnsupportedOnce(mimes) {
        // One log line per distinct MIME set, so a constantly changing
        // unsupported clipboard does not flood ~/.xsession-errors.
        const meaningful = mimes.filter((mime) =>
            typeof mime === "string" && SERVICE_TARGETS.indexOf(_baseMime(mime)) === -1);
        const key = meaningful.join(",");
        if (this._skippedLogged[key]) {
            return;
        }
        this._skippedLogged[key] = true;
        global.log("Gemmifera: clipboard content type is not stored (" +
            meaningful.join(", ") + ")");
    }

    _capture() {
        const generation = ++this._generation;
        let mimes = [];
        try {
            mimes = this._selection.get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD) || [];
        } catch (e) {
            global.logError("Gemmifera: could not read clipboard mimetypes: " + e.message);
            return;
        }
        if (mimes.length === 0) {
            return;
        }
        const classified = _classifyMimes(mimes, this._classifyOptions());
        if (!classified || classified.kind === "secret") {
            return;
        }
        if (classified.kind === "unsupported") {
            this._logUnsupportedOnce(mimes);
            return;
        }
        const mime = classified.mime;

        if (classified.kind === "files") {
            this._read(mime, MAX_LIST_BYTES, (bytes) => {
                if (generation !== this._generation || !bytes || bytes.length === 0) {
                    return;
                }
                if (bytes.length > MAX_LIST_BYTES) {
                    global.logWarning("Gemmifera: clipboard file list exceeds the 4 MiB limit; item skipped");
                    return;
                }
                const text = _decodeTextBytes(bytes);
                const parsed = _baseMime(mime) === _baseMime(FILES_MIME) ?
                    _parseCopiedFiles(text) : _parseUriList(text);
                if (parsed.uris.length === 0) {
                    return;
                }
                this._onContent({
                    kind: "files",
                    mime: _baseMime(mime) === _baseMime(FILES_MIME) ? FILES_MIME : URI_LIST_MIME,
                    uris: parsed.uris,
                    cut: parsed.cut,
                });
            });
            return;
        }

        if (classified.kind === "image") {
            this._read(mime, MAX_IMAGE_BYTES, (bytes) => {
                if (generation !== this._generation || !bytes || bytes.length === 0) {
                    return;
                }
                if (bytes.length > MAX_IMAGE_BYTES) {
                    global.logWarning("Gemmifera: clipboard image exceeds the 32 MiB limit; item skipped");
                    return;
                }
                this._onContent({ kind: "image", mime: mime, bytes: bytes });
            });
            return;
        }

        if (classified.kind === "opaque") {
            this._read(mime, MAX_OPAQUE_BYTES, (bytes) => {
                if (generation !== this._generation || !bytes || bytes.length === 0) {
                    return;
                }
                if (bytes.length > MAX_OPAQUE_BYTES) {
                    global.logWarning("Gemmifera: clipboard item exceeds the 4 MiB limit; item skipped");
                    return;
                }
                this._onContent({ kind: "opaque", mime: mime, bytes: bytes });
            });
            return;
        }

        // Text (classified.kind === "text").
        this._read(mime, MAX_TEXT_BYTES, (bytes) => {
            if (generation !== this._generation || !bytes || bytes.length === 0) {
                return;
            }
            if (bytes.length > MAX_TEXT_BYTES) {
                global.logWarning("Gemmifera: clipboard text exceeds the 4 MiB limit; item skipped");
                return;
            }
            const decoded = _decodeTextBytesWithFallback(bytes);
            if (!decoded.text.trim()) {
                // Whitespace-only text would show up as an empty menu row.
                return;
            }
            // Keep the original bytes for valid UTF-8 so the stored text
            // matches the clipboard byte for byte (including any embedded
            // NUL); store the UTF-8 re-encoding for transcoded legacy
            // payloads. Literal \uXXXX escapes stay verbatim in storage;
            // the optional conversion runs only on display and restore.
            const dataBytes = decoded.transcoded ?
                ByteArray.fromString(decoded.text) : bytes;
            this._onContent({ kind: "text", text: decoded.text, bytes: dataBytes });
        });
    }

    // Reads at most maxSize + 1 bytes, so the caller can detect data that
    // was cut by the limit instead of silently storing a truncated payload.
    _read(mime, maxSize, callback) {
        const selection = this._selection;
        if (!selection) {
            callback(null);
            return;
        }
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            selection.transfer_async(
                Meta.SelectionType.SELECTION_CLIPBOARD,
                mime,
                maxSize + 1,
                stream,
                null,
                (source, result) => {
                    try {
                        if (!source.transfer_finish(result)) {
                            callback(null);
                            return;
                        }
                        // A size-limited transfer does not close the memory
                        // stream; steal_as_bytes() requires a closed stream.
                        stream.close(null);
                        const bytes = stream.steal_as_bytes();
                        callback(bytes ? bytes.get_data() : null);
                    } catch (e) {
                        global.logError("Gemmifera: clipboard read failed: " + e.message);
                        callback(null);
                    }
                });
        } catch (e) {
            global.logError("Gemmifera: could not start a clipboard transfer: " + e.message);
            callback(null);
        }
    }
};

function _writeClipboard(watcher, writer, callback) {
    const done = callback || function() {};
    try {
        if (watcher) {
            watcher.runOwnChange(writer);
        } else {
            writer();
        }
        done(null);
    } catch (e) {
        done(e);
    }
}

// Writes raw bytes as one MIME type. Used for text (bypasses the
// strlen-based truncation of St.Clipboard.set_text() on embedded NUL:
// muffin receives the full GLib.Bytes), copied files, uri-lists and
// opaque entries.
function writeContentBytes(mime, bytes, watcher, callback) {
    _writeClipboard(watcher, () => {
        const gbytes = bytes instanceof GLib.Bytes ? bytes : GLib.Bytes.new(bytes);
        St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, mime, gbytes);
    }, callback);
}

// Writes restored text bytes back to the clipboard as
// text/plain;charset=utf-8 (muffin then also offers UTF8_STRING). Note
// that a memory source created this way does not offer plain
// "text/plain"/STRING, so clients understanding only STRING cannot paste
// restored text; that is a St.Clipboard platform limitation. When
// decodeEscapes is true, literal \uXXXX sequences in the restored text are
// written as the characters they denote; the stored bytes stay untouched
// and the original bytes are written unchanged when no escape is present.
function writeTextBytes(bytes, watcher, callback, decodeEscapes) {
    let payload = bytes;
    if (decodeEscapes === true) {
        const raw = bytes instanceof GLib.Bytes ? bytes.get_data() : bytes;
        const text = _decodeTextBytes(raw);
        const decoded = _decodeUnicodeEscapes(text);
        if (decoded !== text) {
            payload = ByteArray.fromString(decoded);
        }
    }
    writeContentBytes("text/plain;charset=utf-8", payload, watcher, callback);
}

// Writes a copied-files / uri-list entry back, always as "copy".
function writeFiles(mime, uris, watcher, callback) {
    const payload = _copiedFilesPayload(mime, uris);
    writeContentBytes(_baseMime(mime) === _baseMime(FILES_MIME) ? FILES_MIME : URI_LIST_MIME,
        ByteArray.fromString(payload), watcher, callback);
}

// Writes restored image bytes back to the clipboard verbatim.
function writeImageBytes(mime, bytes, watcher, callback) {
    writeContentBytes(mime, bytes, watcher, callback);
}

// Restores an image always as image/png: almost every target accepts PNG,
// while jpeg/tiff/webp-only offers are rejected by many of them. The
// stored original stays untouched; only the clipboard offer is converted.
// PNG entries are written verbatim without a decode/encode round trip.
// For other formats, decoding (new_from_stream_async) and encoding
// (save_to_streamv_async(stream, ...)) run through gdk-pixbuf's async
// paths instead of a synchronous full-size decode on the main loop, and
// the real GdkPixbuf.Pixbuf.save_to_stream_finish() reports encoding
// errors. On any conversion failure the original bytes are offered
// verbatim as a fallback. callback(error, usedPng).
function writeImageAsPng(mime, bytes, watcher, callback) {
    const done = callback || function() {};
    const fallback = (error) => {
        if (error) {
            global.logError("Gemmifera: image PNG conversion failed (" + error.message +
                "); restoring the original format instead");
        }
        writeImageBytes(mime, bytes, watcher, (writeError) => done(writeError, false));
    };
    if (_baseMime(mime) === "image/png") {
        writeImageBytes(mime, bytes, watcher, (writeError) => done(writeError, false));
        return;
    }
    let stream = null;
    try {
        const gbytes = bytes instanceof GLib.Bytes ? bytes : GLib.Bytes.new(bytes);
        stream = Gio.MemoryInputStream.new_from_bytes(gbytes);
    } catch (e) {
        fallback(e);
        return;
    }
    try {
        GdkPixbuf.Pixbuf.new_from_stream_async(stream, null, (source, result) => {
            let pixbuf = null;
            try {
                pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(result);
            } catch (e) {
                fallback(e);
                return;
            }
            if (!pixbuf) {
                fallback(new Error("no pixbuf decoded"));
                return;
            }
            const out = Gio.MemoryOutputStream.new_resizable();
            try {
                pixbuf.save_to_streamv_async(out, "png", [], [], null, (source2, result2) => {
                    try {
                        // The finish function is exposed on the Pixbuf class
                        // in Cinnamon's cjs, not on the instance.
                        if (typeof GdkPixbuf.Pixbuf.save_to_stream_finish === "function") {
                            GdkPixbuf.Pixbuf.save_to_stream_finish(result2);
                        } else if (typeof pixbuf.save_to_stream_finish === "function") {
                            pixbuf.save_to_stream_finish(result2);
                        } else {
                            throw new Error("save_to_stream_finish is not available");
                        }
                        out.close(null);
                        const png = out.steal_as_bytes();
                        if (!png || png.get_size() === 0) {
                            fallback(new Error("empty PNG produced"));
                            return;
                        }
                        writeContentBytes("image/png", png, watcher,
                            (writeError) => done(writeError, !writeError));
                    } catch (e) {
                        fallback(e);
                    }
                });
            } catch (e) {
                fallback(e);
            }
        });
    } catch (e) {
        fallback(e);
    }
}

// Exported for standalone tests.
var decodeUnicodeEscapes = _decodeUnicodeEscapes;
var classifyMimes = _classifyMimes;
var parseCopiedFiles = _parseCopiedFiles;
var parseUriList = _parseUriList;
var copiedFilesPayload = _copiedFilesPayload;
var availableImageMimes = _availableImageMimes;
var FILES_MIME_TYPE = FILES_MIME;
var URI_LIST_MIME_TYPE = URI_LIST_MIME;
