// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-
//
// com.canonical.AppMenu.Registrar support.
//
// Applications that export a DBusMenu (GTK3 applications do this through the
// appmenu-gtk3-module) tell the registrar which X11 window id owns which menu
// object.
//
// The applet provides the registrar itself whenever the name is free, and takes
// it over again if whoever held it disappears.  That matters because an
// application only registers its menu if a registrar exists while it starts:
// the "appmenu-registrar" package is D-Bus activatable but quits again after a
// short while, which would leave later applications without a menu bar.  If
// another registrar does own the name, the applet stays a plain client.

const ByteArray = imports.byteArray;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const REGISTRAR_NAME = 'com.canonical.AppMenu.Registrar';
const REGISTRAR_PATH = '/com/canonical/AppMenu/Registrar';
const REGISTRAR_IFACE = 'com.canonical.AppMenu.Registrar';

// Header bar applications keep their menus in a hamburger button.  The
// globalmenu-options GTK module exports that menu and registers it here, keyed
// by window id, so the applet knows which model belongs to the focused window.
const OPTIONS_NAME = 'org.cinnamon.GlobalMenu';
const OPTIONS_PATH = '/org/cinnamon/GlobalMenu';
const OPTIONS_IFACE = 'org.cinnamon.GlobalMenu.Options';

/**
 * makeDirectoryAsync:
 * Make @path and its missing parents without blocking the panel.
 */
function makeDirectoryAsync(path, callback) {
    const dir = Gio.File.new_for_path(path);
    const parent = dir.get_parent();
    const parentPath = parent ? parent.get_path() : null;
    const make = () => {
        try {
            dir.make_directory_async(GLib.PRIORITY_DEFAULT, null,
                (folder, res) => {
                    try {
                        folder.make_directory_finish(res);
                    } catch (e) {
                        // The directory is already there, or cannot be made.
                    }
                    callback();
                });
        } catch (e) {
            callback();
        }
    };

    if (parentPath && parentPath !== path)
        makeDirectoryAsync(parentPath, make);
    else
        make();
}

/**
 * writeTextFile:
 * Write @text to @path without blocking the panel.  The parent directory is
 * made first if it is missing; a failure is ignored.
 */
function writeTextFile(path, text) {
    makeDirectoryAsync(GLib.path_get_dirname(path), () => {
        try {
            Gio.File.new_for_path(path).replace_contents_async(
                ByteArray.fromString(text), null, false,
                Gio.FileCreateFlags.REPLACE_DESTINATION, null,
                (file, res) => {
                    try {
                        file.replace_contents_finish(res);
                    } catch (e) {
                        // The file is a convenience; the caller works without it.
                    }
                });
        } catch (e) {
            // The file is a convenience; the caller works without it.
        }
    });
}

const INTERFACE_XML = `
<node>
    <interface name="com.canonical.AppMenu.Registrar">
        <method name="RegisterWindow">
            <arg type="u" name="windowId" direction="in"/>
            <arg type="o" name="menuObjectPath" direction="in"/>
        </method>
        <method name="UnregisterWindow">
            <arg type="u" name="windowId" direction="in"/>
        </method>
        <method name="GetMenuForWindow">
            <arg type="u" name="windowId" direction="in"/>
            <arg type="s" name="busName" direction="out"/>
            <arg type="o" name="menuObjectPath" direction="out"/>
        </method>
        <method name="GetMenus">
            <arg type="a(uso)" name="menus" direction="out"/>
        </method>
        <signal name="WindowRegistered">
            <arg type="u" name="windowId"/>
            <arg type="s" name="busName"/>
            <arg type="o" name="menuObjectPath"/>
        </signal>
        <signal name="WindowUnregistered">
            <arg type="u" name="windowId"/>
        </signal>
    </interface>
</node>`;

const OPTIONS_XML = `
<node>
    <interface name="org.cinnamon.GlobalMenu.Options">
        <method name="RegisterOptions">
            <arg type="u" name="windowId" direction="in"/>
            <arg type="s" name="busName" direction="in"/>
            <arg type="o" name="menuObjectPath" direction="in"/>
        </method>
        <method name="UnregisterOptions">
            <arg type="u" name="windowId" direction="in"/>
        </method>
        <method name="GetOptions">
            <arg type="u" name="windowId" direction="in"/>
            <arg type="s" name="busName" direction="out"/>
            <arg type="o" name="menuObjectPath" direction="out"/>
        </method>
    </interface>
</node>`;

/**
 * Registrar:
 * A client for com.canonical.AppMenu.Registrar that can also take over the
 * service when nobody else provides it.
 */
var Registrar = class Registrar {
    constructor() {
        this._entries = new Map();  // xid -> {busName, path}
        this._pending = [];         // lookups queued before the bus is ready
        this._ready = false;
        this._entriesLoaded = false;  // the cached registry has been read
        this._clientMode = false;     // true when another service is the registrar
        this._owner = false;        // true when this process is the registrar
        this._ifaceInfo = Gio.DBusNodeInfo.new_for_xml(INTERFACE_XML).interfaces[0];
        this._nameOwnerId = 0;
        this._nameWatchId = 0;
        this._registrarWatchId = 0;
        this._objectRegistered = false;
        this._objectId = 0;
        this._conn = null;           // private connection used while we are the registrar
        this._connecting = false;    // the private connection is being opened
        this._connectionWaiters = []; // calls that wait for the connection
        this._stopped = false;
        this._options = new Map();   // xid -> {busName, path} of a header bar menu
        this._optionsIfaceInfo = Gio.DBusNodeInfo.new_for_xml(OPTIONS_XML).interfaces[0];
        this._optionsObjectId = 0;
        this._optionsNameId = 0;
        this._saveId = 0;            // pending write of the registered menus
        this._idleIds = new Set();   // pending lookup callbacks
    }

    /**
     * Registrations are remembered across applet reloads.
     *
     * Some applications register their menu once, when their window is
     * created, and never again: Qt and Chromium do not watch the registrar, so
     * an applet reload would otherwise lose their menus until the application
     * were restarted.  The registry is written to the cache directory and read
     * back at start-up, with entries whose application has gone left out.
     */
    _cachePath() {
        return GLib.build_filenamev([
            GLib.get_user_cache_dir(), 'cinnamon-global-menu@mfreeman72',
            'registrations.json']);
    }

    _loadEntries(callback) {
        Gio.File.new_for_path(this._cachePath()).load_contents_async(null, (file, res) => {
            if (this._stopped)
                return;
            try {
                const [, contents] = file.load_contents_finish(res);
                const parsed = JSON.parse(ByteArray.toString(contents));
                if (Array.isArray(parsed)) {
                    for (const entry of parsed) {
                        if (!Array.isArray(entry) || entry.length < 3)
                            continue;
                        const [xid, busName, path] = entry;
                        const id = xid >>> 0;
                        if (!id || typeof busName !== 'string' || typeof path !== 'string')
                            continue;

                        // An application may register again while the cache is
                        // being read; what it just said is newer than the file.
                        if (!this._entries.has(id))
                            this._entries.set(id, { busName, path });
                    }

                    this._pruneEntries();
                }
            } catch (e) {
                // No registry yet, or it is unreadable: start with an empty one.
            }
            if (callback)
                callback();
        });
    }

    _pruneEntries() {
        const owners = new Set();
        for (const entry of this._entries.values())
            owners.add(entry.busName);

        for (const owner of owners) {
            Gio.DBus.session.call(
                'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                'NameHasOwner', new GLib.Variant('(s)', [owner]), null,
                Gio.DBusCallFlags.NONE, 500, null,
                (conn, res) => {
                    if (this._stopped)
                        return;
                    let alive = true;
                    try {
                        alive = conn.call_finish(res).deep_unpack()[0];
                    } catch (e) {
                        return;
                    }
                    if (alive)
                        return;

                    let removed = false;
                    for (const [xid, entry] of this._entries) {
                        if (entry.busName === owner) {
                            this._entries.delete(xid);
                            removed = true;
                        }
                    }
                    if (removed)
                        this._scheduleSave();
                });
        }
    }

    _scheduleSave() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._saveId = 0;
            this._saveEntries();
            return GLib.SOURCE_REMOVE;
        });
    }

    _saveEntries() {
        try {
            const entries = [];
            for (const [xid, entry] of this._entries)
                entries.push([xid, entry.busName, entry.path]);

            writeTextFile(this._cachePath(), JSON.stringify(entries));
        } catch (e) {
            // The cache is a convenience; the registry works without it.
        }
    }

    start() {
        this._loadEntries(() => {
            this._entriesLoaded = true;
            this._markReady();
        });
        // Forget windows of applications that exit, whether another registrar
        // owns the name or this applet does.
        if (!this._nameWatchId) {
            this._nameWatchId = Gio.DBus.session.signal_subscribe(
                'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
                '/org/freedesktop/DBus', null, Gio.DBusSignalFlags.NONE,
                (conn, sender, path, iface, signal, params) => {
                    const [name, oldOwner, newOwner] = params.deep_unpack();
                    if (!newOwner)
                        this._forgetOwner(name);
                });
        }

        // Watch the name first: a reload hands the name over from the old
        // instance to this one, and the release must not be missed.
        this._watchRegistrarName();

        // The options registry is independent of who owns the appmenu
        // registrar, so it is served from the start.
        this._startOptionsRegistry();

        Gio.DBus.session.call(
            'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'NameHasOwner', new GLib.Variant('(s)', [REGISTRAR_NAME]), null,
            Gio.DBusCallFlags.NONE, -1, null,
            (conn, res) => {
                if (this._stopped || this._owner)
                    return;
                let owned = false;
                try {
                    owned = conn.call_finish(res).deep_unpack()[0];
                } catch (e) {
                    global.log('Global Menu: could not query the session bus: ' + e.message);
                }

                if (this._owner)
                    return;  // the name appeared meanwhile and we took it over

                if (owned)
                    this._becomeClient();
                else
                    this._becomeRegistrar();
            });
    }

    stop() {
        this._stopped = true;
        this._connectionWaiters = [];
        for (const id of this._idleIds)
            GLib.source_remove(id);
        this._idleIds.clear();
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._saveEntries();
        }
        if (this._nameOwnerId) {
            Gio.bus_unown_name(this._nameOwnerId);
            this._nameOwnerId = 0;
        }
        if (this._nameWatchId) {
            Gio.DBus.session.signal_unsubscribe(this._nameWatchId);
            this._nameWatchId = 0;
        }
        if (this._registrarWatchId) {
            Gio.DBus.session.signal_unsubscribe(this._registrarWatchId);
            this._registrarWatchId = 0;
        }
        if (this._optionsNameId) {
            Gio.bus_unown_name(this._optionsNameId);
            this._optionsNameId = 0;
        }
        if (this._optionsObjectId && this._conn) {
            try {
                this._conn.unregister_object(this._optionsObjectId);
            } catch (e) {
                // The connection is going away anyway.
            }
            this._optionsObjectId = 0;
        }
        this._options.clear();
        if (this._objectId && this._conn) {
            try {
                this._conn.unregister_object(this._objectId);
            } catch (e) {
                // The connection is going away anyway.
            }
            this._objectId = 0;
        }
        this._objectRegistered = false;
        if (this._conn) {
            try {
                this._conn.close();
            } catch (e) {
                // Already closed.
            }
            this._conn = null;
        }
        this._entries.clear();
        this._pending = [];
        this._ready = false;
        this._owner = false;
    }

    /**
     * lookup:
     * @xid (number): X11 window id of a toplevel window
     * @callback (function): called with (busName, objectPath), both null when
     *   the window has no menu registered
     */
    lookup(xid, callback) {
        if (this._stopped)
            return;
        xid = xid >>> 0;
        if (!xid) {
            this._idle(callback, null, null);
            return;
        }
        if (!this._ready) {
            this._pending.push([xid, callback]);
            return;
        }
        if (this._owner) {
            const entry = this._entries.get(xid);
            this._idle(callback, entry ? entry.busName : null, entry ? entry.path : null);
            return;
        }
        Gio.DBus.session.call(
            REGISTRAR_NAME, REGISTRAR_PATH, REGISTRAR_IFACE, 'GetMenuForWindow',
            new GLib.Variant('(u)', [xid]), new GLib.VariantType('(so)'),
            Gio.DBusCallFlags.NONE, 500, null,
            (conn, res) => {
                if (this._stopped)
                    return;
                let busName = null;
                let path = null;
                try {
                    [busName, path] = conn.call_finish(res).deep_unpack();
                } catch (e) {
                    if (!this._owner && this._clientMode
                            && e.matches(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN)) {
                        // Nobody provides the registrar any more: take it over so
                        // the next application finds one, and answer this lookup.
                        this._clientMode = false;
                        this._ready = false;
                        this._pending.push([xid, callback]);
                        this._becomeRegistrar();
                        return;
                    }
                    // Otherwise: no registrar, or no menu for this window.
                }
                if (this._stopped)
                    return;
                callback(busName, path);
            });
    }

    /**
     * lookupOptions:
     * @xid (number): X11 window id of a toplevel window
     * @callback (function): called with (busName, objectPath) of the window's
     *   "Options" menu, both null when the window has none
     */
    lookupOptions(xid, callback) {
        const entry = (xid >>> 0) ? this._options.get(xid >>> 0) : null;
        this._idle(callback, entry ? entry.busName : null, entry ? entry.path : null);
    }

    _startOptionsRegistry() {
        this._prepareConnection(ok => {
            if (ok)
                this._registerOptionsObject();
        });
    }

    _registerOptionsObject() {
        if (!this._optionsObjectId) {
            try {
                this._optionsObjectId = this._conn.register_object(
                    OPTIONS_PATH, this._optionsIfaceInfo, this._onOptionsCall.bind(this), null, null);
            } catch (e) {
                global.log('Global Menu: could not export the options registry: ' + e.message);
                return;
            }
        }

        if (!this._optionsNameId) {
            this._optionsNameId = Gio.bus_own_name_on_connection(
                this._conn, OPTIONS_NAME, Gio.BusNameOwnerFlags.REPLACE,
                () => {},
                () => {
                    if (this._optionsNameId) {
                        Gio.bus_unown_name(this._optionsNameId);
                        this._optionsNameId = 0;
                    }
                    this._options.clear();
                });
        }
    }

    _onOptionsCall(conn, sender, objectPath, ifaceName, methodName, params, invocation) {
        try {
            switch (methodName) {
            case 'RegisterOptions': {
                const [xid, busName, menuPath] = params.deep_unpack();
                this._options.set(xid >>> 0, { busName, path: menuPath });
                invocation.return_value(null);
                break;
            }
            case 'UnregisterOptions': {
                const [xid] = params.deep_unpack();
                this._options.delete(xid >>> 0);
                invocation.return_value(null);
                break;
            }
            case 'GetOptions': {
                const [xid] = params.deep_unpack();
                const entry = this._options.get(xid >>> 0);
                if (!entry) {
                    invocation.return_dbus_error(
                        OPTIONS_IFACE + '.NoOptionsForWindow',
                        'No options menu for window ' + xid);
                } else {
                    invocation.return_value(new GLib.Variant('(so)', [entry.busName, entry.path]));
                }
                break;
            }
            default:
                invocation.return_error_literal(
                    Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD, 'Unknown method ' + methodName);
            }
        } catch (e) {
            global.log('Global Menu: options registry failed to handle ' + methodName + ': ' + e.message);
            try {
                invocation.return_dbus_error(OPTIONS_IFACE + '.Error', String(e));
            } catch (ignored) {
                // The invocation was already answered.
            }
        }
    }

    _idle(callback, busName, path) {
        if (this._stopped)
            return;
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._idleIds.delete(id);
            if (!this._stopped)
                callback(busName, path);
            return GLib.SOURCE_REMOVE;
        });
        this._idleIds.add(id);
    }

    _becomeClient() {
        this._clientMode = true;
        this._markReady();
    }

    // A lookup waits until the cached registry has been read and the role of
    // this applet (registrar or client) is known.
    _markReady() {
        if (this._ready || !this._entriesLoaded)
            return;
        if (!this._owner && !this._clientMode)
            return;

        this._ready = true;
        this._flushPending();
    }

    // Take over com.canonical.AppMenu.Registrar when nobody owns it, so that
    // applications starting now find a registrar to register with.
    //
    // The registrar runs on a private session bus connection: Cinnamon's shared
    // connection keeps object paths exported by an earlier applet instance
    // alive across reloads, and exporting the same path there again would fail.
    _becomeRegistrar() {
        if (this._owner || this._nameOwnerId)
            return;

        // The connection is opened without holding up the desktop, so the name
        // is taken only once it is there.  A second call, from the name watch
        // or from a failed lookup, waits on the same connection and then finds
        // the name already taken.
        this._prepareConnection(ok => {
            if (ok && !this._owner && !this._nameOwnerId)
                this._ownRegistrarName();
        });
    }

    _ownRegistrarName() {
        if (!this._objectRegistered) {
            try {
                this._objectId = this._conn.register_object(
                    REGISTRAR_PATH, this._ifaceInfo, this._onMethodCall.bind(this), null, null);
                this._objectRegistered = true;
            } catch (e) {
                global.log('Global Menu: could not export the registrar: ' + e.message);
                return;
            }
        }

        this._owner = true;
        this._nameOwnerId = Gio.bus_own_name_on_connection(
            this._conn, REGISTRAR_NAME, Gio.BusNameOwnerFlags.REPLACE,
            () => {},
            () => {
                // Another registrar owns the name now: go back to a client.
                if (this._nameOwnerId) {
                    Gio.bus_unown_name(this._nameOwnerId);
                    this._nameOwnerId = 0;
                }
                this._owner = false;
                this._entries.clear();
                this._scheduleSave();
            });

        this._clientMode = false;
        this._markReady();
    }

    // The registrar package is D-Bus activatable but exits again when it is
    // idle, so keep an eye on the name and take it over when it goes away.
    _watchRegistrarName() {
        if (this._registrarWatchId)
            return;

        this._registrarWatchId = Gio.DBus.session.signal_subscribe(
            'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
            '/org/freedesktop/DBus', REGISTRAR_NAME, Gio.DBusSignalFlags.NONE,
            (conn, sender, path, iface, signal, params) => {
                const [name, oldOwner, newOwner] = params.deep_unpack();
                if (!newOwner) {
                    if (!this._owner)
                        this._becomeRegistrar();
                } else if (!this._owner) {
                    this._becomeClient();
                }
            });
    }

    /**
     * _prepareConnection:
     * Open the private session bus connection, or hand out the one there is.
     *
     * The connection is opened without holding up the desktop, so @callback is
     * told when it is ready.  Calls that arrive while it is being opened share
     * the one connection.
     */
    _prepareConnection(callback) {
        if (this._conn) {
            callback(true);
            return;
        }

        this._connectionWaiters.push(callback);
        if (this._connecting)
            return;

        const address = GLib.getenv('DBUS_SESSION_BUS_ADDRESS');
        if (!address) {
            global.log('Global Menu: DBUS_SESSION_BUS_ADDRESS is not set');
            this._finishConnection();
            return;
        }

        this._connecting = true;
        Gio.DBusConnection.new_for_address(
            address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            null, null,
            (source, res) => {
                try {
                    this._conn = Gio.DBusConnection.new_for_address_finish(res);
                } catch (e) {
                    global.log('Global Menu: could not open a private session bus connection: ' +
                        e.message);
                    this._conn = null;
                }

                // The applet may have been removed while the connection was
                // being opened: close it again instead of leaving it open.
                if (this._stopped && this._conn) {
                    try {
                        this._conn.close();
                    } catch (e) {
                        // Already closed.
                    }
                    this._conn = null;
                }

                this._connecting = false;
                this._finishConnection();
            });
    }

    _finishConnection() {
        const waiters = this._connectionWaiters;
        this._connectionWaiters = [];

        const ok = this._conn !== null && !this._stopped;
        for (const waiter of waiters)
            waiter(ok);
    }

    _flushPending() {
        const pending = this._pending;
        this._pending = [];
        for (const [xid, callback] of pending)
            this.lookup(xid, callback);
    }

    _forgetOwner(owner) {
        let removed = false;
        for (const [xid, entry] of this._entries) {
            if (entry.busName === owner) {
                this._entries.delete(xid);
                removed = true;
            }
        }
        for (const [xid, entry] of this._options) {
            if (entry.busName === owner)
                this._options.delete(xid);
        }
        if (removed)
            this._scheduleSave();
    }

    _onMethodCall(conn, sender, objectPath, ifaceName, methodName, params, invocation) {
        try {
            switch (methodName) {
            case 'RegisterWindow': {
                const [xid, menuPath] = params.deep_unpack();
                this._entries.set(xid >>> 0, { busName: sender, path: menuPath });
                this._scheduleSave();
                conn.emit_signal(null, REGISTRAR_PATH, ifaceName, 'WindowRegistered',
                    new GLib.Variant('(uso)', [xid, sender, menuPath]));
                invocation.return_value(null);
                break;
            }
            case 'UnregisterWindow': {
                const [xid] = params.deep_unpack();
                this._entries.delete(xid >>> 0);
                this._scheduleSave();
                conn.emit_signal(null, REGISTRAR_PATH, ifaceName, 'WindowUnregistered',
                    new GLib.Variant('(u)', [xid]));
                invocation.return_value(null);
                break;
            }
            case 'GetMenuForWindow': {
                const [xid] = params.deep_unpack();
                const entry = this._entries.get(xid >>> 0);
                if (!entry) {
                    invocation.return_dbus_error(
                        'com.canonical.AppMenu.Registrar.NoMenuForWindow',
                        'No menu registered for window ' + xid);
                } else {
                    invocation.return_value(new GLib.Variant('(so)', [entry.busName, entry.path]));
                }
                break;
            }
            case 'GetMenus': {
                const menus = [];
                for (const [xid, entry] of this._entries)
                    menus.push([xid, entry.busName, entry.path]);
                invocation.return_value(new GLib.Variant('(a(uso))', [menus]));
                break;
            }
            default:
                invocation.return_error_literal(
                    Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD, 'Unknown method ' + methodName);
            }
        } catch (e) {
            global.log('Global Menu: registrar failed to handle ' + methodName + ': ' + e.message);
            try {
                invocation.return_dbus_error(
                    'com.canonical.AppMenu.Registrar.Error', String(e));
            } catch (ignored) {
                // The invocation was already answered.
            }
        }
    }
};
