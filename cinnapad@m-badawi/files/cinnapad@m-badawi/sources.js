// Apps that don't come with a launcher: AppImages in folders that the user chose, and single files that
// the user added. launchers.py makes an ordinary launcher for each of them, which Cinnamon then finds.
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const SCAN_DELAY = 1500;   // ms after the last change in a folder
const RETRY_DELAY = 5000;  // ms, when a file was still being written
const MAX_WATCHED = 200;   // folders

var AppSources = class AppSources {
    constructor(dir) {
        this._script = dir + '/launchers.py';
        this._folders = [];
        this._monitors = [];
        this._timer = 0;
        this._busy = false;
        this._again = false;
        this._cancel = new Gio.Cancellable();
    }

    // Looks in these folders from now on. Launchers for apps in other folders are removed again.
    watch(folders) {
        this._folders = folders.slice();
        this._queueScan(SCAN_DELAY);
    }

    _queueScan(delay) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add(GLib.PRIORITY_LOW, delay, () => {
            this._timer = 0;
            this._scan();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scan() {
        if (this._busy) { // one at a time
            this._again = true;
            return;
        }
        this._busy = true;
        this._watchFolders(); // before looking, so that no change is missed
        this._run(['scan', ...this._folders], result => {
            this._busy = false;
            if (this._again) {
                this._again = false;
                this._queueScan(SCAN_DELAY);
            } else if (result.waiting) {
                this._queueScan(RETRY_DELAY);
            }
        });
    }

    // Each folder and the folders directly inside it, like launchers.py.
    _watchFolders() {
        this._unwatch();
        const places = [];
        this._folders.forEach(path => {
            const folder = Gio.File.new_for_path(path);
            places.push(folder);
            try {
                const list = folder.enumerate_children('standard::name,standard::type,standard::is-hidden', 0, null);
                let info;
                while ((info = list.next_file(null))) {
                    if (info.get_file_type() === Gio.FileType.DIRECTORY && !info.get_is_hidden())
                        places.push(list.get_child(info));
                }
                list.close(null);
            } catch (e) {
                // it doesn't exist now; the monitor notices when it does
            }
        });
        places.slice(0, MAX_WATCHED).forEach(folder => {
            try {
                const monitor = folder.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
                const id = monitor.connect('changed', (m, file) => this._onChanged(file));
                this._monitors.push({monitor, id});
            } catch (e) {
                global.logWarning('CinnaPad: cannot watch ' + folder.get_path() + ': ' + e.message);
            }
        });
    }

    _onChanged(file) {
        // other files come and go all the time in a folder such as Downloads
        const name = file.get_basename();
        if (/\.appimage$/i.test(name) || !name.includes('.') || !file.query_exists(null))
            this._queueScan(SCAN_DELAY);
    }

    _unwatch() {
        this._monitors.forEach(({monitor, id}) => {
            monitor.disconnect(id);
            monitor.cancel();
        });
        this._monitors = [];
    }

    // Adds one file. The result has the id and name of the app, or an error.
    add(path, callback) {
        this._run(['add', path], callback);
    }

    remove(id, callback) {
        this._run(['remove', id], callback || (() => {}));
    }

    _run(args, callback) {
        try {
            const proc = Gio.Subprocess.new(['python3', '-I', this._script, ...args], Gio.SubprocessFlags.STDOUT_PIPE);
            proc.communicate_utf8_async(null, this._cancel, (p, res) => {
                let result;
                try {
                    result = JSON.parse(p.communicate_utf8_finish(res)[1]);
                } catch (e) {
                    if (this._cancel.is_cancelled())
                        return;
                    global.logError('CinnaPad: launchers.py failed', e);
                    result = {error: 'failed', detail: e.message};
                }
                callback(result);
            });
        } catch (e) {
            global.logError('CinnaPad: cannot run launchers.py', e);
            callback({error: 'failed', detail: e.message});
        }
    }

    destroy() {
        this._cancel.cancel();
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._unwatch();
    }
};

// For an app whose launcher was made here: {path: of the app itself, inFolder: found in a watched folder}
function ownSource(appInfo) {
    const path = appInfo && appInfo.get_string('X-CinnaPad-File');
    return path ? {path, inFolder: appInfo.get_string('X-CinnaPad-Source') === 'folder'} : null;
}

function showInFolder(path) {
    Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1', 'ShowItems',
        new GLib.Variant('(ass)', [[Gio.File.new_for_path(path).get_uri()], '']),
        null, Gio.DBusCallFlags.NONE, -1, null, null);
}
