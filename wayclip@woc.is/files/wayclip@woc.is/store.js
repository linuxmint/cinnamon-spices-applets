// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 woc.is

// On-disk history: <dir>/history.json (texts inline) plus one
// <dir>/img-<sha1>.png per image. Directory 0700, files 0600, written
// atomically (GIO writes a temporary file and renames it). Favorites are a
// second store in the same folder: favorites.json and fav-<sha1>.png.
//
// Saving is debounced: each change re-arms one one-shot timer, so a burst of
// changes costs one write.

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const SAVE_DELAY_MS = 1500;
const FORMAT_VERSION = 1;

// Promise wrapper for a Gio *_async/*_finish pair. finish defaults to
// method + '_finish' (replace_contents_bytes_async is the exception).
function call(obj, method, ...args) {
    let finish = method + '_finish';
    if (method === 'replace_contents_bytes')
        finish = 'replace_contents_finish';
    return new Promise((resolve, reject) => {
        obj[method + '_async'](...args, (o, res) => {
            try {
                resolve(o[finish](res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function isNotFound(e) {
    return e.matches && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND);
}

var defaultDir = function () {
    return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_state_dir(), 'wayclip']));
};

var HistoryStore = class HistoryStore {
    // getState() returns { <list>: [...] } for each of options.lists when a
    // save runs. filesEntry(uris) builds a files entry (applet.js).
    // options: fileName, imagePrefix, lists (the defaults are the history).
    constructor(getState, log, logError, filesEntry, options = {}) {
        this._fileName = options.fileName || 'history.json';
        this._prefix = options.imagePrefix || 'img';
        this._lists = options.lists || ['clipboard', 'primary'];
        this._imageRe = new RegExp(`^${this._prefix}-[0-9a-f]{40}\\.png$`);
        this._getState = getState;
        this._filesEntry = filesEntry;
        this._log = log;
        this._logError = logError;
        this.dir = null;
        this._images = new Set();    // image files known to exist in dir
        this._timer = 0;
        this._saving = false;
        this._again = false;
        this._disposed = false;
    }

    setDir(dir) {
        this.dir = dir;
        this._images = new Set();
    }

    _ensureDir() {
        GLib.mkdir_with_parents(this.dir.get_path(), 0o700);
    }

    _imageName(entry) {
        return `${this._prefix}-${entry.key.slice(2)}.png`;    // key is 'i:' + sha1
    }

    _emptyState() {
        const state = {};
        for (const k of this._lists)
            state[k] = [];
        return state;
    }

    _counts(state) {
        return this._lists.map(k => state[k].length).join(' + ');
    }

    // Returns { <list>: [...] }, oldest-last as stored.
    async load() {
        const state = this._emptyState();
        this._ensureDir();
        this._images = await this._scanImages(this.dir);

        let contents;
        try {
            [, contents] = await call(this.dir.get_child(this._fileName), 'load_contents', null);
        } catch (e) {
            if (!isNotFound(e))
                this._logError(`load: ${e.message}`);
            return state;
        }

        let data;
        try {
            data = JSON.parse(new TextDecoder('utf-8').decode(contents));
        } catch (e) {
            this._logError(`load: ${this._fileName} is not valid JSON, starting empty`);
            return state;
        }

        for (const k of this._lists) {
            for (const item of data[k] || []) {
                const entry = await this._loadEntry(item, k);
                if (entry)
                    state[k].push(entry);
            }
        }
        this._log(`load: ${this._counts(state)} entries from ${this.dir.get_path()}`);
        return state;
    }

    async _loadEntry(item, origin) {
        const time = typeof item.time === 'number' ? item.time : 0;
        if (item.kind === 'text' && typeof item.text === 'string')
            return { kind: 'text', text: item.text, key: 't:' + item.text, origin, time };
        if (item.kind === 'files' && Array.isArray(item.uris) && item.uris.length > 0 &&
            item.uris.every(u => typeof u === 'string'))
            return Object.assign(this._filesEntry(item.uris), { origin, time });
        if (item.kind === 'image' && typeof item.file === 'string' && this._imageRe.test(item.file)) {
            try {
                const [, contents] = await call(this.dir.get_child(item.file), 'load_contents', null);
                return {
                    kind: 'image', mime: 'image/png', bytes: new GLib.Bytes(contents),
                    width: item.width || 0, height: item.height || 0,
                    qr: Array.isArray(item.qr) ? item.qr : null,
                    key: 'i:' + item.file.slice(this._prefix.length + 1, this._prefix.length + 41), origin, time,
                };
            } catch (e) {
                this._log(`load: image ${item.file} missing, skipped`);
            }
        }
        return null;
    }

    async _scanImages(dir) {
        const images = new Set();
        try {
            const en = await call(dir, 'enumerate_children', 'standard::name',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
            for (;;) {
                const infos = await call(en, 'next_files', 100, GLib.PRIORITY_DEFAULT, null);
                if (infos.length === 0)
                    break;
                for (const info of infos) {
                    if (this._imageRe.test(info.get_name()))
                        images.add(info.get_name());
                }
            }
            en.close(null);
        } catch (e) {
            if (!isNotFound(e))
                this._logError(`scan: ${e.message}`);
        }
        return images;
    }

    scheduleSave() {
        if (this._disposed || !this.dir)
            return;
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, SAVE_DELAY_MS, () => {
            this._timer = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Write a pending save now (the applet is going away).
    flush() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
            this._save();
        }
        this._disposed = true;
    }

    cancel() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
    }

    async _save() {
        if (this._saving) {
            this._again = true;
            return;
        }
        this._saving = true;
        try {
            const dir = this.dir;
            this._ensureDir();
            const state = this._getState();
            const data = Object.assign({ version: FORMAT_VERSION }, this._emptyState());
            const wanted = new Set();

            for (const k of this._lists) {
                for (const e of state[k]) {
                    // Sensitive entries and the notes of expired ones stay
                    // in memory only.
                    if (e.sensitive || e.kind === 'expired')
                        continue;
                    if (e.kind === 'text') {
                        data[k].push({ kind: 'text', text: e.text, time: e.time });
                    } else if (e.kind === 'files') {
                        data[k].push({ kind: 'files', uris: e.uris, time: e.time });
                    } else {
                        const file = this._imageName(e);
                        wanted.add(file);
                        if (!this._images.has(file)) {
                            await this._write(dir.get_child(file), e.bytes);
                            this._images.add(file);
                        }
                        data[k].push({ kind: 'image', file, width: e.width, height: e.height, qr: e.qr, time: e.time });
                    }
                }
            }

            const json = new TextEncoder().encode(JSON.stringify(data));
            await this._write(dir.get_child(this._fileName), new GLib.Bytes(json));

            // Images no longer referenced.
            for (const file of [...this._images]) {
                if (!wanted.has(file)) {
                    this._images.delete(file);
                    await this._delete(dir.get_child(file));
                }
            }
            this._log(`save: ${this._counts(data)} entries in ${this._fileName}, ${wanted.size} image(s)`);
        } catch (e) {
            this._logError(`save: ${e.message}`);
        } finally {
            this._saving = false;
            if (this._again) {
                this._again = false;
                this._save();
            }
        }
    }

    _write(file, bytes) {
        return call(file, 'replace_contents_bytes', bytes, null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    }

    async _delete(file) {
        try {
            await call(file, 'delete', GLib.PRIORITY_DEFAULT, null);
        } catch (e) {
            if (!isNotFound(e))
                this._logError(`delete ${file.get_basename()}: ${e.message}`);
        }
    }

    // Remove everything this store wrote in dir (history off, or moved
    // elsewhere). Only our own files; the directory itself stays.
    async wipe(dir) {
        if (dir.equal(this.dir))
            this._images = new Set();
        for (const file of await this._scanImages(dir))
            await this._delete(dir.get_child(file));
        await this._delete(dir.get_child(this._fileName));
        this._log(`wiped ${this._fileName} and its images in ${dir.get_path()}`);
    }
};
