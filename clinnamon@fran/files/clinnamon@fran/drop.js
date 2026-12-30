/*
 * Clinnamon — link with dropzone.py (file drops and the file picker).
 *
 * Cinnamon windows cannot receive X drag-and-drop data, so a small GTK helper
 * places an invisible window over a chat while a file is dragged onto it and
 * passes the dropped file URIs back. One helper process serves every chat; it
 * is started on first use and stops with the applet.
 */

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
// The applet's own files: the way of Cinnamon 6.8, or the older one that 6.6 still needs.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const local = name => (Me ? Me[name] : require("./" + name + ".js")).exports_;
const U = local("util");
const { UUID } = U;

class DropHelper {
    constructor(dir) {
        this._script = GLib.build_filenamev([dir, "dropzone.py"]);
        this._proc = null;
        this._handlers = {};   // id -> { enter, leave, files, cancel }
    }

    register(id, handlers) { this._handlers[id] = handlers; }
    unregister(id) { delete this._handlers[id]; }

    show(id, x, y, w, h) { this._send({ cmd: "show", id, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }); }
    hide(id) { if (this._proc) this._send({ cmd: "hide", id }); }
    choose(id, title, folder) { this._send({ cmd: "choose", id, title, folder: !!folder }); }

    _start() {
        let python = GLib.find_program_in_path("python3");
        if (!python) throw new Error("python3 not found");
        this._proc = Gio.Subprocess.new([python, this._script],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        this._stdin = this._proc.get_stdin_pipe();
        let out = new Gio.DataInputStream({ base_stream: this._proc.get_stdout_pipe() });
        let proc = this._proc;
        let next = () => out.read_line_async(GLib.PRIORITY_DEFAULT, null, (st, res) => {
            let line;
            try { [line] = st.read_line_finish_utf8(res); } catch (e) { line = null; }
            if (line === null) {
                if (this._proc === proc) this._proc = null;
                return;
            }
            try {
                let m = JSON.parse(line);
                let h = this._handlers[m.id];
                if (h && h[m.ev]) h[m.ev](m);
            } catch (e) { global.logError(UUID + ": dropzone: " + e); }
            next();
        });
        next();
    }

    _send(obj) {
        try {
            if (!this._proc) this._start();
            this._stdin.write_bytes(new GLib.Bytes(new TextEncoder().encode(JSON.stringify(obj) + "\n")), null);
            this._stdin.flush(null);
        } catch (e) {
            global.logError(UUID + ": dropzone: " + e);
            this._proc = null;
        }
    }

    destroy() {
        if (!this._proc) return;
        try { this._send({ cmd: "quit" }); this._stdin.close(null); } catch (e) { }
        let p = this._proc;
        this._proc = null;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => { try { p.force_exit(); } catch (e) { } return GLib.SOURCE_REMOVE; });
    }
}

var exports_ = { DropHelper };
