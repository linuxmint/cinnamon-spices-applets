/*
 * Clinnamon — files, read and written in the background so that Cinnamon never waits
 * for a disk. Paths are strings or Gio.File; every function returns a promise.
 */

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const PRIORITY = GLib.PRIORITY_DEFAULT;
const NONE = Gio.FileQueryInfoFlags.NONE;

function _at(path) { return typeof path === "string" ? Gio.File.new_for_path(path) : path; }

/* object.start(...args, callback), then object.finish(result). */
function _call(object, start, finish, ...args) {
    return new Promise((resolve, reject) => {
        object[start](...args, (o, res) => {
            try { resolve(o[finish](res)); } catch (e) { reject(e); }
        });
    });
}

async function read(path) {
    return (await _call(_at(path), "load_contents_async", "load_contents_finish", null))[1];
}

async function readText(path) {
    return new TextDecoder("utf-8").decode(await read(path));
}

/* The text of `length` bytes from `start`, fewer at the end of the file. */
async function readRange(path, start, length) {
    let stream = await _call(_at(path), "read_async", "read_finish", PRIORITY, null);
    try {
        if (start > 0) stream.seek(start, GLib.SeekType.SET, null);
        let data = new Uint8Array(length), size = 0;
        while (size < length) {
            let bytes = await _call(stream, "read_bytes_async", "read_bytes_finish", length - size, PRIORITY, null);
            if (!bytes.get_size()) break;
            data.set(bytes.get_data(), size);
            size += bytes.get_size();
        }
        return new TextDecoder("utf-8").decode(data.subarray(0, size));   // a letter may be cut at either end
    } finally {
        stream.close_async(PRIORITY, null, null);
    }
}

/* data: Uint8Array or GLib.Bytes. Creates the folder; only the user can read the file. */
async function write(path, data) {
    let file = _at(path);
    GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700);
    let bytes = data instanceof GLib.Bytes ? data : new GLib.Bytes(data);
    await _call(file, "replace_contents_bytes_async", "replace_contents_finish", bytes, null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

function info(path, attributes) {
    return _call(_at(path), "query_info_async", "query_info_finish", attributes, NONE, PRIORITY, null);
}

function exists(path) {
    return info(path, "standard::type").then(() => true, () => false);
}

/* The Gio.FileInfo of everything in a folder; none if it cannot be read. */
async function list(path, attributes) {
    let out = [], en;
    try { en = await _call(_at(path), "enumerate_children_async", "enumerate_children_finish", attributes, NONE, PRIORITY, null); }
    catch (e) { return out; }
    try {
        for (;;) {
            let some = await _call(en, "next_files_async", "next_files_finish", 100, PRIORITY, null);
            if (!some.length) return out;
            out.push(...some);
        }
    } finally {
        en.close_async(PRIORITY, null, null);
    }
}

/* Seconds → milliseconds since 1970, from a Gio.FileInfo read with time::modified. */
function modified(fileInfo) { return fileInfo.get_attribute_uint64("time::modified") * 1000; }

/* Deletes a temporary file; one that is already gone is fine. */
function remove(path) {
    return _call(_at(path), "delete_async", "delete_finish", PRIORITY, null).catch(() => {});
}

function trash(path) {
    return _call(_at(path), "trash_async", "trash_finish", PRIORITY, null);
}

var exports_ = { read, readText, readRange, write, info, exists, list, modified, remove, trash };
