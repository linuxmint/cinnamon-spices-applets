/*
 * Clinnamon — what Claude Code is doing right now.
 *
 * One state for the whole panel button, from every Claude Code session on this
 * computer (terminals, editors) and from the applet's own chats:
 *   waiting  a session needs an answer (permission, question)
 *   error    a chat of the applet has failed (error, limit reached)
 *   done     a session has finished and nobody has looked yet
 *   busy     a session is working
 *
 * Sessions are read with `claude agents --json`, the documented way to do it: a
 * local command that takes a few hundredths of a second and uses none of the plan.
 * Claude Code keeps one file per session in <config>/sessions; that folder is only
 * watched to know when to ask again. Nothing is added to Claude Code's settings.
 */

const Cairo = imports.cairo;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

// The applet's own files: the way of Cinnamon 6.8, or the older one that 6.6 still needs.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const local = name => (Me ? Me[name] : require("./" + name + ".js")).exports_;
const U = local("util");
const Files = local("files");

const SETTLE_MS = 200;     // a state change writes the file more than once
const POLL_SECONDS = 20;   // catches what the folder cannot tell (a killed session)
const ORDER = ["waiting", "error", "done", "busy"];   // what needs the user comes first

/* Does this reply end by asking the user something? In the applet's chats a question is
   plain text: Claude Code only reports that the turn is over. The choices listed under
   a question belong to it; closing Markdown, quotes and emoji are ignored. */
function endsWithQuestion(text) {
    let lines = (text || "").split("\n").map(l => l.trim()).filter(l => l);
    while (lines.length > 1 && /^([-*+•]|\d+[.)]|[A-Za-z][.)])\s/.test(lines[lines.length - 1]) &&
           !/[?？]/.test(lines[lines.length - 1])) lines.pop();
    let last = (lines.pop() || "").replace(/[\s*_`"'»”’)\]\p{Extended_Pictographic}\u{FE0F}\u{200D}]+$/u, "");
    return /[?？]$/.test(last);
}

/* ------------------------------------------------------------------ colours
   Each state has its colour, chosen in the settings; everything drawn over it (text,
   moving light) is derived from it. Colours are [r, g, b], 0..1. */

const COLOURS = { busy: "#1f5fbf", waiting: "#b85c00", error: "#b3261e", done: "#1e7d46" };

/* "#rrggbb", "rgb(r,g,b)" or "rgba(…)", as the settings window writes them. */
function parseColour(text, fallback) {
    let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(text || "");
    if (m) return m.slice(1, 4).map(x => parseInt(x, 16) / 255);
    m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(text || "");
    if (m) return m.slice(1, 4).map(x => Math.min(255, parseFloat(x)) / 255);
    return fallback ? parseColour(fallback) : [0.5, 0.5, 0.5];
}

function cssColour(rgb) {
    return "rgb(" + rgb.map(c => Math.round(c * 255)).join(",") + ")";
}

function mix(a, b, t) { return a.map((c, i) => c + (b[i] - c) * t); }

/* WCAG relative luminance */
function luminance(rgb) {
    let [r, g, b] = rgb.map(c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/* White or near black, whichever reads better on this colour. White is kept a little
   longer than strict contrast asks: it looks better on mid tones, in bold. */
function textOn(rgb) { return luminance(rgb) > 0.32 ? [0.09, 0.09, 0.11] : [1, 1, 1]; }

/* The colour lit up; a light one, which cannot go much brighter, is darkened instead. */
function lit(rgb) {
    return luminance(rgb) > 0.6 ? rgb.map(c => c * 0.72) : rgb.map(c => Math.min(1, c * 1.35 + 0.2));
}

function lineColour(rgb) { return mix(lit(rgb), luminance(rgb) > 0.6 ? [0, 0, 0] : [1, 1, 1], 0.7); }

/* Behind the panel button while Claude works: a soft light crosses the background from
   left to right, with a thin bright line under it. */
const SWEEP_SECONDS = 2.6;     // one crossing, the pause off the edge included
const SWEEP_FRAME_MS = 40;

/* t: seconds; base: the colour of the background. */
function paintSweep(cr, w, h, t, base) {
    let p = (t / SWEEP_SECONDS) % 1;
    p = p * p * (3 - 2 * p);                         // starts and ends gently
    let half = Math.max(30, w * 0.38);               // half width of the light
    let x = -half + p * (w + 2 * half);
    let glow = (peak, rgb) => {
        let g = new Cairo.LinearGradient(x - half, 0, x + half, 0);
        for (let i = 0; i <= 8; i++) {
            let k = 0.5 - 0.5 * Math.cos(i / 8 * 2 * Math.PI);   // no visible edge
            g.addColorStopRGBA(i / 8, ...rgb, peak * k);
        }
        cr.setSource(g);
    };
    glow(0.42, lit(base));
    cr.rectangle(0, 0, w, h);
    cr.fill();
    let line = Math.max(2, Math.round(h / 18));
    cr.setSourceRGBA(...lineColour(base), 0.16);     // the track of the line
    cr.rectangle(0, h - line, w, line);
    cr.fill();
    glow(0.95, lineColour(base));
    cr.rectangle(0, h - line, w, line);
    cr.fill();
}

/* Behind the button while Claude waits for an answer: the whole background lights up
   and fades like a warning lamp, quite unlike the light that crosses it at work. */
const PULSE_SECONDS = 1.3;

function paintPulse(cr, w, h, t, base) {
    let k = 0.5 - 0.5 * Math.cos(t / PULSE_SECONDS * 2 * Math.PI);
    k = k * k * (3 - 2 * k);                         // stays a little at both ends
    cr.setSourceRGBA(...lit(base), 0.60 * k);
    cr.rectangle(0, 0, w, h);
    cr.fill();
    let line = Math.max(2, Math.round(h / 18));
    cr.setSourceRGBA(...lineColour(base), 0.25 + 0.75 * k);
    cr.rectangle(0, h - line, w, line);
    cr.fill();
}

class ActivityMonitor {
    /* onChange() is called whenever the state or the list changes. */
    constructor(onChange) {
        this._onChange = onChange;
        this._sessions = new Map();   // key → { name, state, since }
        this._ownPids = new Set();    // `claude` started by the applet itself
        this._settle = 0;
        this._poll = 0;
        this._running = false;
        this._again = false;
        this._enabled = false;
    }

    enable() {
        if (this._enabled) return;
        this._enabled = true;
        let dir = GLib.getenv("CLAUDE_CONFIG_DIR");
        dir = (dir ? U.expandHome(dir) : GLib.get_home_dir() + "/.claude") + "/sessions";
        try {
            this._monitor = Gio.File.new_for_path(dir).monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._monitorId = this._monitor.connect("changed", () => this._queue());
        } catch (e) {
            global.logError(U.UUID + ": sessions monitor: " + e.message);   // the poll still works
        }
        this._poll = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, POLL_SECONDS, () => { this._read(); return GLib.SOURCE_CONTINUE; });
        this._read();
    }

    disable() {
        if (!this._enabled) return;
        this._enabled = false;
        if (this._monitor) {
            this._monitor.disconnect(this._monitorId);
            this._monitor.cancel();
            this._monitor = null;
        }
        if (this._settle) { GLib.source_remove(this._settle); this._settle = 0; }
        if (this._poll) { GLib.source_remove(this._poll); this._poll = 0; }
        this._sessions.clear();
        this._onChange();
    }

    destroy() {
        this._onChange = () => {};
        this.disable();
    }

    /* The state to show: "waiting", "error", "done", "busy" or null. */
    get state() {
        let states = [...this._sessions.values()].map(s => s.state);
        return ORDER.find(s => states.includes(s)) || null;
    }

    /* [{ key, name, state, since, pid, title, text, seen }], the ones that need the user first.
       pid and title: only for sessions outside the applet. */
    list() {
        return [...this._sessions].map(([key, s]) => Object.assign({ key }, s)).filter(s => s.state)
            .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.since - b.since);
    }

    /* The user has looked: finished sessions no longer need a signal, nor does a chat
       of the applet that failed or ended with a question. A session of a terminal that waits is
       really blocked: it keeps its signal until it gets its answer. */
    acknowledge() {
        let changed = false;
        for (let [key, s] of this._sessions)
            if (s.state === "done" || s.state === "error" || (s.state === "waiting" && key.startsWith("chat-"))) { s.state = null; changed = true; }
        if (changed) this._onChange();
    }

    /* The applet's own processes are followed with setChat(), not as sessions. */
    addOwnPid(pid) { if (pid) this._ownPids.add(Number(pid)); }
    removeOwnPid(pid) { this._ownPids.delete(Number(pid)); }

    /* One of the applet's chats: state is "busy", "waiting", "error", "done" or null.
       extra: { text: the reply, seen: the user is looking at this chat }. */
    setChat(viewId, name, state, extra) {
        if (!this._enabled) return;
        let key = "chat-" + viewId;
        let old = this._sessions.get(key);
        if ((old ? old.state : null) === state) return;
        if (state) this._sessions.set(key, Object.assign({ name, state, since: Date.now() }, extra));
        else this._sessions.delete(key);
        this._onChange();
    }

    _queue() {
        if (this._settle) return;
        this._settle = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settle = 0;
            this._read();
            return GLib.SOURCE_REMOVE;
        });
    }

    _read() {
        if (this._running) { this._again = true; return; }
        let claude = U.findClaude();
        if (!claude) return;
        let proc;
        try {
            proc = Gio.Subprocess.new([claude, "agents", "--json"],
                                      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) { return; }
        this._running = true;
        proc.communicate_utf8_async(null, null, (p, res) => {
            this._running = false;
            let list = null;
            try {
                let [, out] = p.communicate_utf8_finish(res);
                if (p.get_successful()) list = JSON.parse(out);
            } catch (e) { }   // a Claude Code without this command: no session is shown
            if (!this._enabled) return;
            if (Array.isArray(list)) this._update(list);
            if (this._again) { this._again = false; this._queue(); }
        });
    }

    /* The processes a session runs in, itself first: they lead to its window. */
    async _findParents(key, pid) {
        let pids = [];
        try {
            while (pid > 1 && pids.length < 20) {
                pids.push(pid);
                // "pid (name) state parent …": the name may itself contain parentheses
                let stat = await Files.readText("/proc/" + pid + "/stat");
                pid = parseInt(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
            }
        } catch (e) { }   // it has just ended
        let s = this._sessions.get(key);
        if (s) s.parents = pids;
    }

    _update(list) {
        let changed = false, seen = new Set();
        for (let d of list) {
            // no pid or no status: a background task whose process is gone
            if (!d || !d.pid || !d.status || this._ownPids.has(d.pid)) continue;
            let key = "pid-" + d.pid;
            seen.add(key);
            let old = this._sessions.get(key);
            let state;
            if (d.status === "waiting") state = "waiting";
            else if (d.status === "busy") state = "busy";
            // the turn is over (a command may go on in the background). "done" only
            // if it was seen working: an open session that does nothing is no news,
            // nor is a question the user has just dismissed
            else state = old && (old.state === "busy" || old.state === "done") ? "done" : null;
            let name = d.cwd ? GLib.path_get_basename(d.cwd) : d.name || String(d.pid);
            let title = d.name || "";
            if (old && old.state === state && old.name === name && old.title === title) continue;
            this._sessions.set(key, { name, title, pid: d.pid, parents: old && old.parents, state, since: old && old.state === state ? old.since : Date.now() });
            if (!old) this._findParents(key, d.pid);
            if (state || (old && old.state)) changed = true;
        }
        for (let [key, s] of this._sessions) {
            if (!key.startsWith("pid-") || seen.has(key)) continue;
            this._sessions.delete(key);   // closed
            if (s.state) changed = true;
        }
        if (changed) this._onChange();
    }
}

var exports_ = { ActivityMonitor, COLOURS, cssColour, endsWithQuestion, lit, mix, paintPulse, paintSweep,
                 parseColour, SWEEP_FRAME_MS, textOn };
