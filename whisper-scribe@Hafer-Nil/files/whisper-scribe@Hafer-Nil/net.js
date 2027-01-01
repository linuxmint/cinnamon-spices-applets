// HTTP (libsoup 3) and download helpers.

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Soup = imports.gi.Soup;

// Loads a sibling module: Cinnamon 6.8+ has a native importer; older versions
// only offer the CommonJS loader, which is the fallback.
function _module(name) {
    const Extension = imports.ui.extension;
    return Extension.getCurrentExtension ? Extension.getCurrentExtension().imports[name] : require(`./${name}`);
}

const { findProgram, runChecked, fileSize, deleteFile, moveFile, ensureDir } = _module("util");

Gio._promisify(Soup.Session.prototype, "send_and_read_async", "send_and_read_finish");

const session = new Soup.Session({ user_agent: "whisper-scribe-cinnamon-applet" });
const decoder = new TextDecoder();

// A cancellable that fires when `parent` fires or after `seconds`.
function scopedCancellable(parent, seconds) {
    const child = new Gio.Cancellable();
    const parentId = parent ? parent.connect(() => child.cancel()) : 0;
    let timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
        timeoutId = 0;
        child.timedOut = true;
        child.cancel();
        return GLib.SOURCE_REMOVE;
    });
    child.release = () => {
        if (timeoutId) {
            GLib.source_remove(timeoutId);
            timeoutId = 0;
        }
        if (parentId)
            parent.disconnect(parentId);
    };
    return child;
}

function bytesToText(bytes) {
    return decoder.decode(bytes.get_data() || new Uint8Array());
}

// Sends a request and resolves to the text of the response. timeout: in seconds.
async function send(message, { cancellable = null, timeout }) {
    const scoped = scopedCancellable(cancellable, timeout);
    try {
        const text = bytesToText(await session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, scoped));
        const status = message.get_status();
        if (status < 200 || status >= 300)
            throw new Error(`HTTP ${status}: ${text.slice(0, 300)}`);
        return text;
    } catch (e) {
        throw scoped.timedOut ? new Error(`Request timed out after ${timeout} s`) : e;
    } finally {
        scoped.release();
    }
}

// Not named getText: the require() loader of Cinnamon 6.6 does not export names
// that match a built-in import such as "gettext", ignoring case.
function fetchText(url, options) {
    return send(Soup.Message.new("GET", url), options);
}

// Posts form fields and a WAV file. fields: { name: string }, empty ones are left out.
function postWav(url, fields, wavBytes, options) {
    const multipart = new Soup.Multipart(Soup.FORM_MIME_TYPE_MULTIPART);
    for (const [name, value] of Object.entries(fields)) {
        if (value)
            multipart.append_form_string(name, value);
    }
    multipart.append_form_file("file", "audio.wav", "audio/wav", wavBytes);
    return send(Soup.Message.new_from_multipart(url, multipart), options);
}

// The server has no such file (any more), as curl and wget report it. Hugging
// Face answers 401 when the whole repository is missing.
const GONE = /(?:returned error:|HTTP\/[\d.]+) (?:401|404|410)\b/;

// Downloads `url` into `destination` with curl (or wget) in a separate process:
// streaming a large file through the Cinnamon process itself proved unreliable
// and kept its main loop busy. The file goes through a ".part" file and is kept
// only when its SHA-256 checksum matches. onProgress(percent) is called
// whenever the percentage has changed.
var download = async function (url, destination, { size, sha256, onProgress, cancellable }) {
    let argv;
    const part = `${destination}.part`;
    // Neither curl nor wget creates the folder, which may have been deleted.
    ensureDir(GLib.path_get_dirname(destination));
    if (await findProgram("curl"))
        argv = ["curl", "--fail", "--location", "--silent", "--show-error", "--retry", "3", "--output", part, url];
    else if (await findProgram("wget"))
        argv = ["wget", "--no-verbose", "--server-response", "--tries=3", "--output-document", part, url];
    else
        throw new Error("NO_DOWNLOADER");

    let lastPercent = -1;
    let timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
        fileSize(part).then(received => {
            const percent = Math.floor(received * 100 / size);
            if (timerId && received >= 0 && percent !== lastPercent) {
                lastPercent = percent;
                onProgress(percent);
            }
        });
        return GLib.SOURCE_CONTINUE;
    });
    try {
        try {
            await runChecked(argv, { cancellable });
        } catch (e) {
            throw GONE.test(e.stderr) ? new Error("NOT_OFFERED") : e;
        } finally {
            GLib.source_remove(timerId);
            timerId = 0;
        }
        const sum = (await runChecked(["sha256sum", "--", part], { cancellable })).split(" ")[0];
        if (sum !== sha256)
            throw new Error("Checksum mismatch: the downloaded file was discarded");
        await moveFile(part, destination);
    } catch (e) {
        await deleteFile(part);
        throw e;
    }
};
