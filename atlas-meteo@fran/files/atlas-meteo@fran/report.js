/*
 * Atlas Meteo — problem reports.
 * The applet sends nothing: it prepares a text that the user checks, then publishes on GitHub.
 * Reports are public: no place, coordinates, favourites, searches or user name.
 */

const GLib = imports.gi.GLib;
// The applet's own files. require() is deprecated since Cinnamon 6.8, and its replacement does not exist before.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const Files = (Me ? Me.files : require("./files.js")).exports_;

const ISSUES = "https://github.com/linuxmint/cinnamon-spices-applets/issues";      // the catalogue package uses the catalogue's own address (tools/package_spice.py)
const REPORTED = ISSUES + "?q=" + encodeURIComponent("is:issue atlas-meteo@fran");
const MAX = 8;                  // latest errors kept in memory
let errors = [];

// Keeps the error in memory (never on disk); repeated errors are counted
function remember(text, now) {
    text = String(text);
    let last = errors[errors.length - 1];
    if (last && last.text === text) { last.n++; last.t = now; return; }
    errors.push({ text, t: now, n: 1 });
    if (errors.length > MAX) errors.shift();
}

function forget() { errors = []; }

// Removes from a text whatever could locate or identify someone. privateTexts: place, favourites, search…
function clean(text, privateTexts) {
    text = String(text).replace(/\b(?:https?|file):\/\/[^\s"'<>)]+/gi, m => {
        let host = /^https?:\/\/([^\/?#:]+)/i.exec(m);
        return host ? "<" + host[1] + ">" : "<file>";
    });
    let hide = privateTexts.concat([GLib.get_home_dir(), GLib.get_user_name(), GLib.get_real_name(), GLib.get_host_name()])
        .filter(s => s && String(s).trim().length > 1).map(s => String(s).trim()).sort((a, b) => b.length - a.length);
    for (let s of hide) {
        let rx = new RegExp("(?<![\\p{L}\\p{N}])" + s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&") + "(?![\\p{L}\\p{N}])", "giu");
        text = text.replace(rx, "<…>");
    }
    return text.replace(/\/(?:home|media|mnt|run|tmp)\/[^\s:"']*(?:\/([^\s:"'\/]+))?/g, (m) => m.split("/").pop() || "<path>")
        .replace(/-?\d{1,3}[.,]\d{2,}/g, "<n>")                 // coordinates
        .replace(/`/g, "'");
}

const SYSTEM_FILES = ["/etc/os-release", "/proc/cpuinfo"];       // to be loaded before details()
function firstMatch(file, rx) {
    let m = rx.exec(Files.text(file));
    return m ? m[1].trim() : "?";
}

// Technical text attached to the report, in English. info: [label, value][]
function details(info, privateTexts, now) {
    let lines = info.concat([
        ["System", firstMatch("/etc/os-release", /^PRETTY_NAME="?([^"\n]*)/m)],
        ["Processor", firstMatch("/proc/cpuinfo", /^model name\s*:\s*(.*)$/m)],
    ]).map(([k, v]) => k + ": " + v);
    let list = errors.map(e => "- " + Math.max(0, Math.round((now - e.t) / 60000)) + " min ago" + (e.n > 1 ? " (x" + e.n + ")" : "") + ": " +
        clean(e.text, privateTexts).replace(/\s*\n\s*/g, " | ").slice(0, 260));
    // GitHub rejects addresses that are too long: the oldest errors go first
    for (;; list.shift()) {
        let text = lines.concat(["", "Recent errors:" + (list.length ? "" : " none")], list).join("\n");
        if (!list.length || encodeURIComponent(text).length < 6000) return text;
    }
}

function issueUrl(text) {
    let body = "**What happens?**\n\n\n\n**How to reproduce it**\n\n1. \n2. \n\n**What did you expect?**\n\n\n\n" +
        "**Technical information**\n\n```\n" + text + "\n```\n\n@francoisbillard\n";          // notifies the author, as the catalogue asks
    return ISSUES + "/new?title=" + encodeURIComponent("atlas-meteo@fran: ") + "&body=" + encodeURIComponent(body);
}

var exports_ = { REPORTED, SYSTEM_FILES, remember, forget, clean, details, issueUrl };
