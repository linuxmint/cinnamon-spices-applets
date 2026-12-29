// SPDX-License-Identifier: GPL-2.0-or-later
// Tray Overflow - https://github.com/electricar/tray-overflow
// Copyright (C) 2026 electricar
// Smart Tray is derived from Tray Overflow 2.1 and the Cinnamon tray applets.

const Cinnamon = imports.gi.Cinnamon;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const Me = imports.ui.extension.getCurrentExtension?.();
const loadModule = Me ? name => Me.imports[name] : require;
const {_} = loadModule("i18n");
const XAPP_PREFIX = "org.x.statusicon.";

// Each unidentified icon gets a session-only key. Older profiles used
// "untitled" for all of them.
function isPending(id) {
    return id === "untitled" || !!id?.startsWith(":pending-");
}

// Launchers may run several unrelated apps. Never identify one by its arguments.
const GENERIC_EXES = ["electron", "node", "python", "python3", "java", "bash", "sh", "env", "bwrap", "xdg-dbus-proxy", "flatpak"];

function decode(bytes) {
    if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(bytes);
    return imports.byteArray.toString(bytes);
}

function readFile(path, cancel) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(cancel, (file, res) => {
            try {
                let [ok, contents] = file.load_contents_finish(res);
                resolve(ok ? contents : null);
            } catch (e) {
                resolve(null);
            }
        });
    });
}

function readLink(path, cancel) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).query_info_async("standard::symlink-target",
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancel, (file, res) => {
                try {
                    resolve(file.query_info_finish(res).get_symlink_target());
                } catch (e) {
                    resolve(null);
                }
            });
    });
}

function dbusCall(cancel, bus, path, iface, method, params, replyType) {
    return new Promise(resolve => {
        try {
            Gio.DBus.session.call(bus, path, iface, method, params,
                replyType ? new GLib.VariantType(replyType) : null,
                Gio.DBusCallFlags.NO_AUTO_START, 1000, cancel, (conn, res) => {
                    try {
                        resolve(conn.call_finish(res).deep_unpack());
                    } catch (e) {
                        resolve(null);
                    }
                });
        } catch (e) {
            resolve(null);
        }
    });
}

function unpackVariant(v) {
    while (v instanceof GLib.Variant) v = v.deep_unpack();
    return v;
}

// Same normalisation Mint's tray service uses for icon names.
function sortableName(s) {
    return String(s).normalize("NFD").toLowerCase();
}

function isProgramId(id) {
    return id.startsWith("app:") || id.startsWith("flatpak:");
}

// Names that are only a temporary D-Bus connection, never stored.
function isUnstableName(name) {
    return !name || name.length > 255 || /^:|[\/\x00-\x1f]/.test(name) ||
        /statusnotifieritem-\d+-\d+$/i.test(name);
}

// XApp's Name can be a window title. Accept a compact app identifier
// only when it accounts for the whole name.
function nativeId(name) {
    if (isUnstableName(name) || isPending(name) || !/\p{L}/u.test(name) ||
        !/^[\p{L}0-9._+-]+$/u.test(name)) return null;

    // A filename can look like a dotted app ID. Check the suffix against
    // the local MIME database without opening the file.
    if (name.includes(".") && !name.endsWith(".desktop") && stripExtension(name) === name) {
        let [type] = Gio.content_type_guess(name, null);
        if (!Gio.content_type_is_unknown(type)) return null;
    }
    return name;
}

function prettyName(id) {
    let n = id || "";
    if (n.startsWith("xembed:")) return n.substring(7);
    if (n.startsWith("app:")) return n.substring(4);
    if (n.startsWith("flatpak:")) {
        let parts = n.substring(8).split(".");
        return parts[parts.length - 1];           // dev.vencord.vesktop -> vesktop
    }
    if (isPending(n)) return _("Unnamed icon");
    if (n.toLowerCase().startsWith(XAPP_PREFIX)) return n.substring(XAPP_PREFIX.length);
    return n;
}

/* Display names ("OBS Studio" instead of "studio") from the app list Cinnamon
 * keeps in memory for its menu. Matched by Flatpak id, desktop file name,
 * program name or window class. */
const LAUNCHER_EXES = ["flatpak", "env", "sh", "bash", "python", "python3", "java", "electron", "snap", "gtk-launch"];

function stripExtension(name) {
    return name.replace(/\.(py|bin|sh|appimage|exe)$/i, "");
}

var AppNames = class AppNames {
    constructor() {
        this._index = null;
    }

    invalidate() {
        this._index = null;
    }

    _build() {
        let index = new Map();
        let add = (key, name) => {
            if (key && name && !index.has(key)) index.set(key, name);
        };

        let apps = [];
        try {
            apps = Cinnamon.AppSystem.get_default().get_all();
        } catch (e) { /* no app list: fall back to plain names */ }

        for (let app of apps) {
            let name = app.get_name();
            add("id:" + (app.get_id() || "").toLowerCase().replace(/\.desktop$/, ""), name);
            try {
                add("id:" + (app.get_flatpak_app_id() || "").toLowerCase(), name);
            } catch (e) { /* older Cinnamon */ }

            let info = app.get_app_info();
            if (!info) continue;
            try {
                let exe = info.get_executable();
                let base = exe ? GLib.path_get_basename(exe).toLowerCase() : "";
                if (base && !LAUNCHER_EXES.includes(base)) add("exe:" + stripExtension(base), name);
            } catch (e) { /* ignore */ }
            try {
                let wmClass = info.get_startup_wm_class();
                if (wmClass) add("exe:" + wmClass.toLowerCase(), name);
            } catch (e) { /* ignore */ }
        }
        this._index = index;
    }

    lookup(id) {
        if (!id || isPending(id)) return null;
        if (!this._index) this._build();

        if (id.startsWith("flatpak:")) return this._index.get("id:" + id.substring(8)) || null;
        let key = stripExtension(id.startsWith("app:") ? id.substring(4) : id.toLowerCase());
        return this._index.get("id:" + key) || this._index.get("exe:" + key) || null;
    }
};

/* ------------------------------------------------------------------------
 * Which program is behind a tray icon
 *
 * Mint's tray service (xapp-sn-watcher) relays most apps' tray icons and
 * names each one after the app's tray title, its tray id or its connection,
 * switching between them while the app runs. The program behind the icon
 * never changes, so settings are stored under it ("app:cryptomator",
 * "flatpak:dev.vencord.vesktop").
 * ---------------------------------------------------------------------- */

// Only inspect the owner of a matching, registered StatusNotifierItem.
// An icon name, including a PID-looking suffix, is untrusted display data.
async function programId(bus, cancel) {
    let reply = await dbusCall(cancel, "org.freedesktop.DBus", "/org/freedesktop/DBus",
        "org.freedesktop.DBus", "GetConnectionUnixProcessID", new GLib.Variant("(s)", [bus]), "(u)");
    if (!reply || !reply[0] || cancel.is_cancelled()) return null;

    let dir = "/proc/" + reply[0];
    let cgroup = await readFile(dir + "/cgroup", cancel);
    let match = cgroup && decode(cgroup).match(/app-flatpak-([A-Za-z0-9._-]+?)-\d+\.scope/);
    if (match) return "flatpak:" + match[1].toLowerCase();

    let exe = await readLink(dir + "/exe", cancel);
    let name = exe ? GLib.path_get_basename(exe).replace(/ \(deleted\)$/, "") : "";
    let generic = s => !s || GENERIC_EXES.includes(s.toLowerCase().replace(/[0-9.]+$/, ""));
    if (generic(name)) {
        let comm = await readFile(dir + "/comm", cancel);
        name = comm ? decode(comm).trim() : "";
    }
    if (generic(name) || !/^[\w.+-]{1,128}$/.test(name)) return null;
    return "app:" + name.toLowerCase();
}

var buildTrayProgramMap = async function(wanted, cancel) {
    let reply = await dbusCall(cancel, "org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher",
        "org.freedesktop.DBus.Properties", "Get",
        new GLib.Variant("(ss)", ["org.kde.StatusNotifierWatcher", "RegisteredStatusNotifierItems"]), "(v)");
    let map = new Map();
    let items = reply && unpackVariant(reply[0]);
    if (!Array.isArray(items) || cancel.is_cancelled()) return map;

    await Promise.all(items.map(async item => {
        if (typeof item !== "string") return;
        let i = item.indexOf("/");
        let bus = i >= 0 ? item.substring(0, i) : item;
        let path = i >= 0 ? item.substring(i) : "/StatusNotifierItem";
        if (!Gio.dbus_is_name(bus) || !GLib.Variant.is_object_path(path)) return;

        let names = [bus];
        for (let prop of ["Id", "Title"]) {
            let r = await dbusCall(cancel, bus, path, "org.freedesktop.DBus.Properties", "Get",
                new GLib.Variant("(ss)", ["org.kde.StatusNotifierItem", prop]), "(v)");
            let v = r ? unpackVariant(r[0]) : null;
            if (typeof v === "string" && v) names.push(v);
        }
        let matches = names.map(sortableName).filter(n => wanted.has(n));
        if (!matches.length || cancel.is_cancelled()) return;

        let prog = await programId(bus, cancel);
        if (!prog) return;
        for (let n of matches) {
            // Different applications may publish the same title.
            map.set(n, map.has(n) && map.get(n) !== prog ? null : prog);
        }
    }));
    return map;
};

// The Steam shortcut number is local to this installation. Never change
// the saved XEmbed key when the title or the friendly name changes.
function legacyName(role, title) {
    let steam = /^steam_app_([0-9]+)$/.exec(role);
    return title || (steam ? _("Steam %s").format(steam[1]) : null);
}

var isBattleNet = async function(role, cancel) {
    let steam = /^steam_app_([0-9]+)$/.exec(role);
    if (!steam) return false;
    let home = GLib.get_home_dir();
    let roots = [
        GLib.build_filenamev([GLib.get_user_data_dir(), "Steam"]),
        GLib.build_filenamev([home, ".steam", "steam"]),
        GLib.build_filenamev([home, ".var", "app", "com.valvesoftware.Steam", "data", "Steam"])
    ];
    for (let root of roots) {
        if (cancel.is_cancelled()) return false;
        let file = Gio.File.new_for_path(GLib.build_filenamev([root, "steamapps", "compatdata",
            steam[1], "pfx", "drive_c", "Program Files (x86)", "Battle.net"]));
        let found = await new Promise(resolve => {
            file.query_info_async("standard::type", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT,
                cancel, (source, result) => {
                    try {
                        resolve(source.query_info_finish(result).get_file_type() === Gio.FileType.DIRECTORY);
                    } catch (e) {
                        resolve(false);
                    }
                });
        });
        if (found) return true;
    }
    return false;
};
