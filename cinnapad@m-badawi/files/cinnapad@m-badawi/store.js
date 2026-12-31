// Where things are kept, and small file helpers.
const GLib = imports.gi.GLib;
const ByteArray = imports.byteArray;

const DATA_DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'cinnapad']);

// where the applet is installed; applet.js fills this in
var paths = {applet: ''};

var inDataDir = name => GLib.build_filenamev([DATA_DIR, name]);

function readJson(path) {
    if (!GLib.file_test(path, GLib.FileTest.EXISTS))
        return null;
    const [, bytes] = GLib.file_get_contents(path);
    return JSON.parse(ByteArray.toString(bytes));
}

function writeJson(path, data) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    // writes a temporary file and renames it, so it can't be left half-written
    GLib.file_set_contents(path, JSON.stringify(data, null, 2));
}
