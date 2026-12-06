// Asynchronous process and file helpers. Every external program is started
// with an argument vector (never through a shell).

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

// These calls return a promise when they get no callback; with a callback they
// work as before.
Gio._promisify(Gio.File.prototype, "query_info_async", "query_info_finish");
Gio._promisify(Gio.File.prototype, "load_bytes_async", "load_bytes_finish");
Gio._promisify(Gio.File.prototype, "replace_contents_bytes_async", "replace_contents_finish");
Gio._promisify(Gio.File.prototype, "delete_async", "delete_finish");
Gio._promisify(Gio.File.prototype, "move_async", "move_finish");
Gio._promisify(Gio.Subprocess.prototype, "communicate_utf8_async", "communicate_utf8_finish");
Gio._promisify(Gio.Subprocess.prototype, "wait_async", "wait_finish");

// Exported symbols are declared with `var` or `function`, as Cinnamon's
// importers expect.
var SIGINT = 2;

function delay(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

// Resolves to the absolute path of a program on the PATH, or null.
var findProgram = async function (name) {
    return GLib.find_program_in_path(name);
};

function isCancelled(error) {
    return error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
}

function spawn(argv, { capture = true } = {}) {
    return Gio.Subprocess.new(argv, capture
        ? Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
        : Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
}

// Resolves once a process has ended, however it ended.
function waitProcess(proc) {
    return proc.wait_async(null);
}

// Runs a program to completion. The process is killed if `cancellable` fires.
var run = async function (argv, { cancellable = null } = {}) {
    const proc = spawn(argv);
    const handlerId = cancellable ? cancellable.connect(() => proc.force_exit()) : 0;
    try {
        // [stdout, stderr], with or without the leading success flag.
        const [stdout, stderr] = (await proc.communicate_utf8_async(null, null)).slice(-2);
        if (cancellable)
            cancellable.set_error_if_cancelled();
        return { ok: proc.get_successful(), stdout: stdout || "", stderr: stderr || "" };
    } finally {
        if (handlerId)
            cancellable.disconnect(handlerId);
    }
};

// The end of a program's output, where the error message is.
function lastLines(text) {
    return text.trim().split("\n").slice(-3).join("\n");
}

// Like run(), but rejects with the end of the program's error output on
// failure; the `stderr` of the error holds all of it.
var runChecked = async function (argv, options = {}) {
    const result = await run(argv, options);
    if (!result.ok) {
        const detail = lastLines(result.stderr || result.stdout);
        const error = new Error(`${GLib.path_get_basename(argv[0])}: ${detail || "failed"}`);
        error.stderr = result.stderr;
        throw error;
    }
    return result.stdout;
};

var loadBytes = async function (path, cancellable = null) {
    return (await Gio.File.new_for_path(path).load_bytes_async(cancellable))[0];
};

// Replaces a file with `bytes` (a Uint8Array); a failure is only logged.
var saveBytes = async function (path, bytes) {
    try {
        await Gio.File.new_for_path(path).replace_contents_bytes_async(
            new GLib.Bytes(bytes), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    } catch (e) {
        global.logError(e);
    }
};

function saveText(path, text) {
    return saveBytes(path, new TextEncoder().encode(text));
}

var deleteFile = async function (path) {
    try {
        await Gio.File.new_for_path(path).delete_async(GLib.PRIORITY_DEFAULT, null);
    } catch (e) {
        // Already gone: nothing to do.
    }
};

function moveFile(source, destination) {
    return Gio.File.new_for_path(source).move_async(
        Gio.File.new_for_path(destination), Gio.FileCopyFlags.OVERWRITE, GLib.PRIORITY_DEFAULT, null, null);
}

// Resolves to the file size in bytes, or -1 if the file does not exist.
var fileSize = async function (path) {
    try {
        const info = await Gio.File.new_for_path(path).query_info_async(
            Gio.FILE_ATTRIBUTE_STANDARD_SIZE, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
        return info.get_size();
    } catch (e) {
        return -1;
    }
};

function ensureDir(path) {
    GLib.mkdir_with_parents(path, 0o700);
    return path;
}
