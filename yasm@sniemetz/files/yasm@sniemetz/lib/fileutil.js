const GLib     = imports.gi.GLib;
const Gio      = imports.gi.Gio;
const ByteArray = imports.byteArray;

function readFile(path) {
  try {
    const [ok, bytes] = GLib.file_get_contents(path);
    if (!ok) return null;
    return ByteArray.toString(bytes);
  } catch(e) {
    return null;
  }
}

// Names of the entries in a directory; [] if it is missing/unreadable.
function listDir(path) {
  const names = [];
  try {
    const en = Gio.File.new_for_path(path)
      .enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = en.next_file(null)) !== null) names.push(info.get_name());
    en.close(null);
  } catch(e) {}
  return names;
}

// Non-blocking read: GIO runs the I/O on its thread pool, so a slow sysfs
// attribute (ACPI/EC battery data can take 10-30 ms) never stalls the shell
// main loop. cb(string|null).
function readFileAsync(path, cb) {
  try {
    Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
      try {
        const [ok, bytes] = file.load_contents_finish(res);
        cb(ok ? ByteArray.toString(bytes) : null);
      } catch(e) { cb(null); }
    });
  } catch(e) { cb(null); }
}

function appendFile(path, text) {
  try {
    const file   = Gio.File.new_for_path(path);
    const stream = file.append_to(Gio.FileCreateFlags.NONE, null);
    stream.write_all(ByteArray.fromString(text), null);
    stream.close(null);
  } catch(e) {}
}

function writeFile(path, text) {
  try { GLib.file_set_contents(path, text); } catch(e) {}
}

function ensureDir(path) {
  try { Gio.File.new_for_path(path).make_directory_with_parents(null); } catch(e) {}
}

function spawnAsync(argv, callback) {
  try {
    const proc = Gio.Subprocess.new(
      argv,
      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
    );
    proc.communicate_utf8_async(null, null, (p, res) => {
      try {
        const [, stdout] = p.communicate_utf8_finish(res);
        callback(stdout || null);
      } catch(e) {
        callback(null);
      }
    });
  } catch(e) {
    callback(null);
  }
}
