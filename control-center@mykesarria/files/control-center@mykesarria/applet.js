"use strict";
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    CC.Gio = imports.gi.Gio;
    CC.GLib = imports.gi.GLib;
    CC.GObject = imports.gi.GObject;
    CC.St = imports.gi.St;
    CC.Clutter = imports.gi.Clutter;
    CC.Pango = imports.gi.Pango;
    CC.Atk = imports.gi.Atk;
    CC.Main = imports.ui.main;
    CC.Mainloop = imports.mainloop;
    CC.AppletAPI = imports.ui.applet;
    CC.PopupMenu = imports.ui.popupMenu;
    CC.Settings = imports.ui.settings;
    CC.SliderAPI = imports.ui.slider;
    CC.Gettext = imports.gettext;
    CC.UUID = 'control-center@mykesarria';
    CC.VERSION = '1.0.0';
    const mutedIcons = new Map();
    /**
     * Mint-X draws a muted level as faded waves, nearly the picture of sound that is on. There, use the
     * crossed-out icon of Cinnamon's own sound applet; every other theme keeps its own drawing.
     */
    function mutedIcon(name) {
        try {
            const Gtk = imports.gi.Gtk, key = (Gtk.Settings.get_default()?.gtk_icon_theme_name || '') + '\0' + name;
            let chosen = mutedIcons.get(key);
            if (chosen === undefined) {
                const theme = Gtk.IconTheme.get_default(), file = String(theme.lookup_icon(name, 16, 0)?.get_filename() || '');
                chosen = file.includes('/Mint-X/') && theme.lookup_icon('xsi-' + name, 16, 0) ? 'xsi-' + name : name;
                mutedIcons.set(key, chosen);
            }
            return chosen;
        }
        catch (_error) {
            return name;
        }
    }
    CC.mutedIcon = mutedIcon;
    /** Forget the choices (the icon theme changed). */
    function clearMutedIcons() { mutedIcons.clear(); }
    CC.clearMutedIcons = clearMutedIcons;
    /** Small state that must survive Cinnamon restarts and new logins, shared by all instances.
     *  Holds flags, object paths and the node names of muted microphones; never network names or secrets. */
    class SessionState {
        static path() {
            const dir = typeof CC.GLib.get_user_state_dir === 'function' ? CC.GLib.get_user_state_dir() : CC.GLib.get_user_config_dir();
            return dir + '/' + CC.UUID + '-state.json';
        }
        static load() {
            if (SessionState.cache)
                return SessionState.cache;
            let data = {};
            try {
                const [, bytes] = CC.Gio.File.new_for_path(SessionState.path()).load_contents(null);
                const text = imports.byteArray.toString(bytes);
                const raw = text && text.length <= 65536 ? JSON.parse(text) : null;
                if (raw && typeof raw === 'object' && !Array.isArray(raw))
                    data = raw;
            }
            catch (error) {
                // Nothing was saved yet on a first start.
                if (!ioError(error, CC.Gio.IOErrorEnum?.NOT_FOUND))
                    report('session state read', error);
            }
            SessionState.cache = data;
            return data;
        }
        static get(key) { return SessionState.load()[key]; }
        static set(key, value) {
            const data = { ...SessionState.load() };
            if (value === null || value === undefined)
                delete data[key];
            else
                data[key] = value;
            if (JSON.stringify(data) === JSON.stringify(SessionState.cache))
                return;
            SessionState.cache = data;
            try {
                const path = SessionState.path();
                if (typeof CC.GLib.mkdir_with_parents === 'function')
                    CC.GLib.mkdir_with_parents(CC.GLib.path_get_dirname(path), 0o700);
                if (CC.GLib.file_set_contents(path, JSON.stringify(data)) === false)
                    throw new Error('SessionStateWriteFailed');
            }
            catch (error) {
                report('session state write', error);
            }
        }
    }
    SessionState.cache = null;
    CC.SessionState = SessionState;
    let packagePath = '';
    /** Path of a glyph shipped with the applet, or '' for a theme icon. The folder is not called "icons":
     *  Cinnamon adds that one to the icon search path, which makes the whole desktop reload its icons. */
    function packagedGlyph(name) {
        return name.startsWith('cinnamon-control-center-') ? packagePath + '/glyphs/' + name + '.svg' : '';
    }
    CC.packagedGlyph = packagedGlyph;
    function initTranslations(path) {
        packagePath = path;
        // Cinnamon compiles the applet's po/ folder into this one on installation.
        CC.Gettext.bindtextdomain(CC.UUID, CC.GLib.get_home_dir() + '/.local/share/locale');
    }
    CC.initTranslations = initTranslations;
    function _(text) { return CC.Gettext.dgettext(CC.UUID, text); }
    CC._ = _;
    function plural(one, many, n) {
        return CC.Gettext.dngettext(CC.UUID, one, many, n).replace('%d', String(n));
    }
    CC.plural = plural;
    function percent(value) { return Math.round(clamp(value) * 100) + '%'; }
    CC.percent = percent;
    function clamp(value, low = 0, high = 1) {
        return Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : low;
    }
    CC.clamp = clamp;
    function cleanLabel(value, fallback = '') {
        // SSIDs/device names are untrusted display strings, never markup or shell input.
        // Also strip RTL overrides (U+202A-202E, U+2066-2069) and zero-width chars
        // (U+200B-200D, U+FEFF) that can cause visual spoofing in the panel/popup.
        const clean = String(value == null ? fallback : value)
            .replace(/[\x00-\x1f\x7f\u200b-\u200d\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
            .slice(0, 160);
        // Nothing visible (a network named with spaces, say) would leave a row without a name.
        return clean.trim() ? clean : fallback;
    }
    CC.cleanLabel = cleanLabel;
    function report(context, error) {
        // Avoid logging SSIDs, MACs, object paths or credentials from daemon messages.
        const native = error;
        const code = errorName(error) || (native && (native.code ?? native.name));
        global.logWarning('[Control Center] ' + context + (code ? ' [' + code + ']' : ''));
    }
    CC.report = report;
    function errorName(error) {
        // GJS GErrors carry a numeric domain/code, not a JavaScript Error.name.
        try {
            const remote = CC.Gio.DBusError.get_remote_error(error);
            if (remote)
                return remote;
        }
        catch (_error) { /* Plain JavaScript errors have no D-Bus error name. */ }
        return String(error?.name || error?.code || '');
    }
    CC.errorName = errorName;
    function ioError(error, code) {
        return code !== undefined && typeof error?.matches === 'function' &&
            error.matches(CC.Gio.io_error_quark(), code);
    }
    /** A user declining a system authentication/password dialog is not a failed action. */
    function operationCancelled(error) {
        return ioError(error, CC.Gio.IOErrorEnum?.CANCELLED) ||
            /(?:UserCancel(?:l)?ed|Canceled|Cancelled|UserAborted|OperationAborted)/i.test(errorName(error));
    }
    CC.operationCancelled = operationCancelled;
    function chargeLimitWriteFailed(error) {
        // shortcut: UPower has no typed driver-write error; replace this when its API adds one.
        return /^org\.freedesktop\.UPower(?:\.Device)?\.GeneralError$/.test(errorName(error)) &&
            String(error?.message || '').includes('failed on setting charging threshold:');
    }
    CC.chargeLimitWriteFailed = chargeLimitWriteFailed;
    function operationError(context, error) {
        const code = errorName(error);
        if (context === 'safe device removal' && code === 'Busy')
            return _('The device is busy. Close files or applications using it and try again.');
        if (context === 'refresh' && code === 'RefreshBusy')
            return _('Wait for the current operation to finish and try again.');
        if (code === 'WifiNetworkNotFound')
            return _('The Wi-Fi network is no longer available. Refresh the list and try again.');
        if (code === 'NetworkAddressFailed')
            return _('Could not obtain a network address. Check the router or network settings.');
        if (code === 'VpnServiceFailed')
            return _('The VPN service could not start. Check that the plugin for this VPN is installed.');
        if (code === 'NetworkLinkLost')
            return _('The network link was lost. Check the cable or Wi-Fi signal.');
        if (/AuthFailed|AuthenticationFailed|NoSecrets|InvalidSecrets|SecretsRequired|BadSecrets/i.test(code))
            return _('Authentication failed. Check the password and try again.');
        if (ioError(error, CC.Gio.IOErrorEnum?.PERMISSION_DENIED) || /AccessDenied|NotAuthorized|PermissionDenied|NotPermitted/i.test(code))
            return _('Permission denied. Check the system authorization.');
        if (ioError(error, CC.Gio.IOErrorEnum?.TIMED_OUT) || /NoReply|TimedOut|Timeout/i.test(code))
            return _('The operation timed out. Please try again.');
        if (/NoSuchDevice|NotReady|ServiceUnknown|NameHasNoOwner/i.test(code))
            return _('The required service or device is unavailable.');
        if (context === 'charge limit' && chargeLimitWriteFailed(error))
            return _('UPower could not write the battery charge limits. Check driver and firmware support.');
        switch (context) {
            case 'display configuration': return _('Cinnamon could not apply this display mode. Open Display settings.');
            case 'refresh': return _('Could not update the list. Try again.');
            case 'network power': return _('Could not change the network state.');
            case 'Wi-Fi toggle': return _('Could not change the Wi-Fi state.');
            case 'network connection': return _('Could not connect or disconnect the network.');
            case 'Bluetooth power': return _('Could not change the Bluetooth state. Open Bluetooth Manager.');
            case 'Bluetooth device': return _('Could not connect or disconnect the Bluetooth device.');
            case 'night light setting': return _('Could not update Night Light.');
            case 'notification setting': return _('Could not update Do Not Disturb.');
            case 'notification action': return _('Could not complete the notification action. Try again.');
            case 'audio device selection': return _('Could not select the audio device.');
            case 'audio volume':
            case 'audio mute': return _('Could not change the audio settings.');
            case 'power mode': return _('Could not change the power mode.');
            case 'brightness change':
            case 'keyboard backlight': return _('Could not change brightness.');
            case 'charge limit': return _('Could not change the battery charge limit.');
            case 'airplane mode': return _('Bluetooth must be turned off before enabling Airplane mode.');
            case 'external brightness': return _('Could not change external monitor brightness. Check DDC/CI access.');
            case 'printer manager': return _('Printer manager is unavailable. Install system-config-printer.');
            case 'safe device removal': return _('Could not mount or safely remove the device.');
            case 'media seek': return _('Could not change the playback position.');
            default: return _('Action failed. Check the service or permissions.');
        }
    }
    CC.operationError = operationError;
    /** Own signals, one-shot timers and cancellables. Dispose is idempotent. */
    class Scope {
        constructor() {
            this.alive = true;
            this.cancellable = new CC.Gio.Cancellable();
            this.disposers = [];
            this.timers = new Set();
        }
        add(dispose) {
            if (!this.alive) {
                dispose();
                return () => { };
            }
            this.disposers.push(dispose);
            // A completed one-shot subprocess can detach its disposer instead
            // of accumulating closures until the applet is removed.
            return () => {
                const index = this.disposers.indexOf(dispose);
                if (index >= 0)
                    this.disposers.splice(index, 1);
            };
        }
        connect(object, signal, callback) {
            const id = object.connect(signal, (...args) => {
                return this.alive ? callback(...args) : undefined;
            });
            this.add(() => {
                try {
                    // NM.Device.disconnect is a NETWORK operation, not signal cleanup!
                    if (object instanceof CC.GObject.Object)
                        CC.GObject.Object.prototype.disconnect.call(object, id);
                    else
                        object.disconnect(id);
                }
                catch (error) {
                    report('signal cleanup', error);
                }
            });
        }
        later(ms, callback) {
            if (!this.alive)
                return 0;
            const id = CC.Mainloop.timeout_add(ms, () => {
                this.timers.delete(id);
                if (this.alive)
                    callback();
                return false;
            });
            this.timers.add(id);
            return id;
        }
        cancel(id) {
            if (this.timers.delete(id))
                CC.Mainloop.source_remove(id);
        }
        destroy() {
            if (!this.alive)
                return;
            this.alive = false;
            this.cancellable.cancel();
            for (const id of this.timers)
                CC.Mainloop.source_remove(id);
            this.timers.clear();
            for (const dispose of this.disposers.splice(0).reverse()) {
                try {
                    dispose();
                }
                catch (error) {
                    report('resource cleanup', error);
                }
            }
        }
    }
    CC.Scope = Scope;
    class RefreshStatus {
        constructor(changed) {
            this.changed = changed;
            this.phase = 'idle';
            this.message = '';
        }
        start() {
            if (this.phase === 'running')
                return false;
            this.phase = 'running';
            this.message = '';
            this.changed();
            return true;
        }
        finish(error, message = '') {
            this.phase = error ? (operationCancelled(error) ? 'idle' : 'error') : 'done';
            this.message = error && !operationCancelled(error) ? operationError('refresh', error) : message;
            this.changed();
        }
    }
    CC.RefreshStatus = RefreshStatus;
    /** Failures of background work: the popup shows them while they last, but nobody asked for a result. */
    const BACKGROUND_WORK = /initialization$|^printer queue$/;
    class Service {
        constructor() {
            this.scope = new Scope();
            this.ready = false;
            this.error = '';
            /** The last error of something the user asked for; it is over once the user has seen it. */
            this.actionError = '';
            /** Such an error while nothing has shown it yet. */
            this.unseenError = '';
            this.listeners = new Set();
            this.updateId = 0;
            this.version = 0;
            this.operations = new Set();
        }
        get busy() { return this.operations.size > 0; }
        get changeVersion() { return this.version; }
        subscribe(callback) {
            this.listeners.add(callback);
            return () => this.listeners.delete(callback);
        }
        changed() {
            if (!this.scope.alive)
                return;
            this.version++;
            if (this.updateId)
                return;
            // Coalesce bursts without continuous polling or replacing the whole menu.
            this.updateId = this.scope.later(35, () => {
                this.updateId = 0;
                for (const callback of this.listeners)
                    callback();
            });
        }
        fail(context, error) {
            if (!this.scope.alive)
                return;
            if (operationCancelled(error))
                return;
            report(context, error);
            const message = operationError(context, error);
            if (BACKGROUND_WORK.test(context)) {
                this.error = message;
                this.changed();
            }
            else
                this.failAction(message);
        }
        /** Actions often close the popup first, so the applet announces an error the popup could not show. */
        failAction(message) {
            if (message !== this.error)
                this.unseenError = message;
            this.error = this.actionError = message;
            this.changed();
        }
        takeUnseenError() {
            const message = this.unseenError;
            this.unseenError = '';
            return message === this.error ? message : '';
        }
        /** The popup closed: an error it displayed must not come back hours later. */
        forgetSeenError() {
            if (this.error && this.error === this.actionError && !this.unseenError)
                this.clearError();
        }
        clearError() { if (!this.error)
            return; this.error = ''; this.changed(); }
        begin(key) {
            if (!this.scope.alive || this.operations.has(key))
                return false;
            this.error = '';
            this.operations.add(key);
            this.changed();
            return true;
        }
        end(key, error) {
            this.operations.delete(key);
            if (error)
                this.fail(key, error);
            this.changed();
        }
        destroy() {
            this.scope.destroy();
            this.listeners.clear();
            this.operations.clear();
        }
    }
    CC.Service = Service;
    function dbusCall(bus, destination, path, iface, method, args, scope, callback, timeout = 15000) {
        if (!scope.alive)
            return;
        try {
            bus.call(destination, path, iface, method, args, null, CC.Gio.DBusCallFlags.NONE, timeout, scope.cancellable, (connection, result) => {
                let unpacked = null;
                let failure = null;
                try {
                    unpacked = connection.call_finish(result).deep_unpack();
                }
                catch (error) {
                    failure = error;
                }
                if (scope.alive)
                    callback(unpacked, failure);
            });
        }
        catch (error) {
            if (scope.alive)
                callback(null, error);
        }
    }
    CC.dbusCall = dbusCall;
    function cached(proxy, key, fallback = null) {
        const value = proxy?.get_cached_property(key);
        return value ? value.deep_unpack() : fallback;
    }
    CC.cached = cached;
    function nmDevicePath(device) {
        // NM.Device.get_path() shadows NM.Object.get_path() with udev's ID_PATH.
        return imports.gi.NM.Object.prototype.get_path.call(device);
    }
    CC.nmDevicePath = nmDevicePath;
    /** Safely retrieve the D-Bus name owner of a proxy, compatible with all GJS versions. */
    function proxyOwner(proxy) {
        return (typeof proxy?.get_name_owner === 'function' ? proxy.get_name_owner() : proxy?.g_name_owner) || '';
    }
    CC.proxyOwner = proxyOwner;
    function readSettings(schemaId) {
        const schema = CC.Gio.SettingsSchemaSource.get_default().lookup(schemaId, true);
        return schema ? new CC.Gio.Settings({ settings_schema: schema }) : null;
    }
    CC.readSettings = readSettings;
    function hasKey(settings, key) {
        return Boolean(settings?.settings_schema.has_key(key));
    }
    CC.hasKey = hasKey;
    function launch(argv, onError) {
        // No shell, no user text interpolation, and no synchronous child waits.
        try {
            imports.misc.util.trySpawn(argv);
        }
        catch (error) {
            onError(error);
        }
    }
    CC.launch = launch;
    function commandAsync(argv, scope, done, timeoutMs = 10000) {
        if (!scope.alive)
            return;
        let proc;
        try {
            proc = CC.Gio.Subprocess.new(argv, CC.Gio.SubprocessFlags.STDOUT_PIPE | CC.Gio.SubprocessFlags.STDERR_PIPE);
        }
        catch (error) {
            done(null, error);
            return;
        }
        let finished = false;
        let forget = null;
        const finish = (output, error) => {
            if (finished)
                return;
            finished = true;
            scope.cancel(timer);
            if (forget)
                forget();
            if (scope.alive)
                done(output, error);
        };
        const timer = scope.later(timeoutMs, () => {
            try {
                proc.force_exit();
            }
            catch (_error) { /* best effort */ }
            const error = new Error();
            error.name = 'TimedOut';
            finish(null, error);
        });
        forget = scope.add(() => {
            if (!finished) {
                try {
                    proc.force_exit();
                }
                catch (_error) { /* best effort */ }
            }
        });
        try {
            proc.communicate_utf8_async(null, scope.cancellable, (child, result) => {
                if (finished || !scope.alive)
                    return;
                try {
                    const data = child.communicate_utf8_finish(result);
                    const output = String(data[1] || '').slice(0, 65536);
                    if (!child.get_successful())
                        finish(null, new Error('CommandFailed'));
                    else
                        finish(output, null);
                }
                catch (error) {
                    finish(null, error);
                }
            });
        }
        catch (error) {
            finish(null, error);
        }
    }
    CC.commandAsync = commandAsync;
    /** Run a command with the same timeout and removal cleanup as optional tools. */
    function launchAwait(argv, scope, onDone) {
        commandAsync(argv, scope, (_output, error) => onDone(error));
    }
    CC.launchAwait = launchAwait;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    function isDesktopId(value) {
        // An ID, never a path: Gio resolves it in the XDG application folders.
        return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,250}\.desktop$/.test(value);
    }
    CC.isDesktopId = isDesktopId;
    function customShortcuts(value) {
        if (!Array.isArray(value))
            return [];
        const ids = new Set();
        return value.filter(row => {
            if (!row || typeof row.id !== 'string' || !/^[\w-]{1,80}$/.test(row.id) || ids.has(row.id) ||
                typeof row.name !== 'string' || !CC.cleanLabel(row.name).trim())
                return false;
            if (row.app !== undefined && row.app !== '' && !isDesktopId(row.app))
                return false;
            const app = isDesktopId(row.app);
            if (!app && (typeof row.command !== 'string' || !row.command.trim()))
                return false;
            if (typeof row.command === 'string' && (row.command.length > 4096 || row.command.includes('\0')))
                return false;
            ids.add(row.id);
            return true;
        }).map(row => ({ id: row.id, name: CC.cleanLabel(row.name).trim(),
            icon: typeof row.icon === 'string' && row.icon && row.icon.length <= 4096 && !/[\x00-\x1f]/.test(row.icon)
                ? row.icon : 'system-run-symbolic',
            command: isDesktopId(row.app) ? '' : row.command, app: isDesktopId(row.app) ? row.app : '', enabled: row.enabled !== false }));
    }
    CC.customShortcuts = customShortcuts;
    // Words a shell would treat as syntax. Commands run without a shell, so these would reach the
    // program as literal arguments; refuse them instead. Words with spaces were quoted on purpose.
    const SHELL_WORD = /^(?:\d*[<>]{1,2}(?:&\d*-?)?|&&|\|\|?|;;?|&)$|;$|\$[({A-Za-z_]|`/;
    const TERMINAL_ONLY = ['sudo', 'sudoedit', 'su', 'doas'];
    function checkCustomArgv(argv, home) {
        if (!argv.length || !argv[0])
            return { problem: 'invalid' };
        if (argv.some(word => !/\s/.test(word) && SHELL_WORD.test(word)))
            return { problem: 'shell' };
        const expanded = argv.map(word => word === '~' ? home : word.startsWith('~/') ? home + word.slice(1) : word);
        const program = expanded[0];
        if (TERMINAL_ONLY.includes(program.slice(program.lastIndexOf('/') + 1)))
            return { problem: 'terminal' };
        if (program.startsWith('~') || (program.includes('/') && !program.startsWith('/')))
            return { problem: 'relative' };
        return { argv: expanded };
    }
    CC.checkCustomArgv = checkCustomArgv;
    CC.DEFAULT_SHORTCUT_ORDER = ['network', 'wifi', 'virtual-networks', 'bluetooth', 'vpn', 'airplane', 'power-mode',
        'microphone', 'notifications', 'nightlight', 'keyboard', 'monitors'];
    function shortcutOrder(value) {
        const requested = Array.isArray(value) ? value.map(row => row?.id)
            .filter((id) => typeof id === 'string' && CC.DEFAULT_SHORTCUT_ORDER.includes(id)) : [];
        return [...new Set([...requested, ...CC.DEFAULT_SHORTCUT_ORDER])];
    }
    CC.shortcutOrder = shortcutOrder;
    function volumeIcon(value, muted) {
        if (muted || value <= 0)
            return 'audio-volume-muted-symbolic';
        return 'audio-volume-' + (value < 0.34 ? 'low' : value < 0.67 ? 'medium' : 'high') + '-symbolic';
    }
    CC.volumeIcon = volumeIcon;
    /** The same bars as Cinnamon's network applet and GNOME Shell, so both show one signal alike. */
    function wifiIcon(strength) {
        return 'network-wireless-signal-' +
            (strength > 80 ? 'excellent' : strength > 55 ? 'good' : strength > 30 ? 'ok' : strength > 5 ? 'weak' : 'none') + '-symbolic';
    }
    CC.wifiIcon = wifiIcon;
    /** UPower's coarse IconName can say full at 75%; use its percentage and state. */
    function batteryIcon(percentage, state, chargeLimited = false) {
        const level = Math.round(CC.clamp(percentage, 0, 100) / 10) * 10;
        // Mint themes have an AC icon but do not yet ship GNOME's plugged-in battery variants.
        if (state === 5 && chargeLimited)
            return 'ac-adapter-symbolic';
        // The numeric charging icons end at 90; full while charging uses the legacy name.
        if (state === 1)
            return level === 100 ? 'battery-full-charging-symbolic' : 'battery-level-' + level + '-charging-symbolic';
        if (state === 4)
            return 'battery-level-100-charged-symbolic';
        return 'battery-level-' + level + '-symbolic';
    }
    CC.batteryIcon = batteryIcon;
    function selectIndicators(mode, indicators) {
        if (mode === 'compact' || !indicators.length)
            return [{ id: 'center', icon: 'preferences-system-symbolic', text: CC._('Control Center') }];
        // Stable order supplied by the caller, no duplicate state icons.
        const ids = new Set();
        return indicators.filter(item => !ids.has(item.id) && Boolean(ids.add(item.id)));
    }
    CC.selectIndicators = selectIndicators;
    function deduplicateNetworks(rows) {
        const unique = new Map();
        for (const row of rows) {
            const previous = unique.get(row.key);
            if (!previous || (row.active && !previous.active) || (row.active === previous.active &&
                (row.strength || 0) > (previous.strength || 0)))
                unique.set(row.key, row);
        }
        return [...unique.values()].sort((a, b) => Number(b.active) - Number(a.active) || Number(Boolean(b.connecting)) - Number(Boolean(a.connecting)) ||
            (a.kind === b.kind ? 0 : a.kind.localeCompare(b.kind)) ||
            Number(Boolean(b.saved)) - Number(Boolean(a.saved)) ||
            (a.kind === 'wifi' && b.kind === 'wifi' ? (b.strength || 0) - (a.strength || 0) : 0) ||
            a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
    }
    CC.deduplicateNetworks = deduplicateNetworks;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    class AudioService extends CC.Service {
        constructor() {
            super();
            this.control = null;
            this.cvc = null;
            this.sink = null;
            this.source = null;
            this.outputTarget = null;
            this.inputTarget = null;
            this.streamScope = new CC.Scope();
            this.outputs = new Map();
            this.inputs = new Map();
            this.fallbackOutputs = new Map();
            this.fallbackInputs = new Map();
            this.selections = new Map();
            this.activeOutput = -1;
            this.activeInput = -1;
            this.normal = 65536;
            this.amplified = 65536;
            this.sound = null;
            try {
                this.scope.connect(CC.St.TextureCache.get_default(), 'icon-theme-changed', () => { CC.clearMutedIcons(); this.changed(); });
            }
            catch (_error) { /* Older St: the icons follow at the next change. */ }
            // Ensure streamScope is always cleaned up even if destroy() is bypassed.
            this.scope.add(() => this.streamScope.destroy());
            try {
                this.cvc = imports.gi.Cvc;
                this.control = new this.cvc.MixerControl({ name: 'Control Center' });
                this.normal = this.control.get_vol_max_norm();
                this.amplified = Math.max(this.normal, Number(this.control.get_vol_max_amplified?.()) || this.normal);
                // Cinnamon's sound settings decide whether output may go above 100%.
                this.sound = CC.readSettings('org.cinnamon.desktop.sound');
                if (this.sound && CC.hasKey(this.sound, 'allow-amplified-volume'))
                    this.scope.connect(this.sound, 'changed', (_s, key) => {
                        if (key === 'allow-amplified-volume')
                            this.changed();
                    });
                else
                    this.sound = null;
                for (const type of ['output', 'input']) {
                    const devices = type === 'output' ? this.outputs : this.inputs;
                    this.scope.connect(this.control, type + '-added', (_c, id) => {
                        const device = this.control['lookup_' + type + '_id'](id);
                        if (device)
                            devices.set(id, device);
                        this.refresh();
                    });
                    this.scope.connect(this.control, type + '-removed', (_c, id) => {
                        devices.delete(id);
                        this.refresh();
                    });
                    this.scope.connect(this.control, 'active-' + type + '-update', (_c, id) => {
                        const input = type === 'input';
                        // Cvc can announce an ID before it finishes changing the default stream or port.
                        if (this.pendingSelection(input) !== id) {
                            if (input)
                                this.activeInput = id;
                            else
                                this.activeOutput = id;
                        }
                        this.refresh();
                    });
                }
                for (const signal of ['state-changed', 'default-sink-changed', 'default-source-changed',
                    'stream-added', 'stream-removed', 'stream-changed'])
                    this.scope.connect(this.control, signal, () => this.refresh());
                // libcvc exposes PulseAudio's zero-on-success result as false; readiness comes from state-changed.
                this.control.open();
            }
            catch (error) {
                this.fail('audio initialization', error);
            }
        }
        refresh() {
            const wasReady = this.ready;
            this.ready = this.control.get_state() === this.cvc.MixerControlState.READY;
            if (wasReady && !this.ready) {
                this.inputs.clear();
                this.outputs.clear();
                this.fallbackInputs.clear();
                this.fallbackOutputs.clear();
                this.activeInput = this.activeOutput = -1;
            }
            let sink = this.ready ? this.control.get_default_sink() : null;
            let source = this.ready ? this.control.get_default_source() : null;
            if (!this.usableStream(sink))
                sink = null;
            if (!this.usableStream(source, true))
                source = null;
            if (sink !== this.sink || source !== this.source) {
                this.streamScope.destroy();
                this.streamScope = new CC.Scope();
                if (sink !== this.sink)
                    this.outputTarget = null;
                if (source !== this.source)
                    this.inputTarget = null;
                this.sink = sink;
                this.source = source;
                for (const stream of [sink, source]) {
                    if (!stream)
                        continue;
                    for (const signal of ['notify::volume', 'notify::is-muted'])
                        this.streamScope.connect(stream, signal, () => this.changed());
                    this.streamScope.connect(stream, 'notify::port', () => this.refresh());
                }
                if (source) {
                    this.reconcileInputMute(source);
                    this.streamScope.connect(source, 'notify::is-muted', () => this.rememberInputMute(source));
                }
            }
            // The mixer can emit device-added *before* READY, and often does not
            // emit them again afterwards. Never discard the discovered devices.
            if (this.ready)
                this.syncDevices();
            for (const input of this.selections.keys())
                this.refreshSelection(input);
            this.changed();
        }
        /** Microphones the user left muted, by node name. WirePlumber does not always restore
         * an input's mute at login (the default can also start on another microphone). */
        static mutedInputs() {
            const raw = CC.SessionState.get('muted-inputs');
            return Array.isArray(raw) ? raw.filter((name) => typeof name === 'string' && name.length > 0 && name.length <= 255).slice(0, 32) : [];
        }
        rememberInputMute(stream) {
            const name = typeof stream?.name === 'string' ? stream.name : '';
            if (!name)
                return;
            const names = AudioService.mutedInputs().filter(entry => entry !== name);
            if (stream.is_muted)
                names.unshift(name);
            CC.SessionState.set('muted-inputs', names.length ? names.slice(0, 32) : null);
        }
        /** Only ever mutes: a microphone is never turned on without the user. */
        reconcileInputMute(stream) {
            const name = typeof stream?.name === 'string' ? stream.name : '';
            if (!name)
                return;
            if (stream.is_muted) {
                this.rememberInputMute(stream);
                return;
            }
            if (!AudioService.mutedInputs().includes(name))
                return;
            try {
                if (stream.change_is_muted(true) === false)
                    throw new Error('Mute update failed');
            }
            catch (error) {
                this.fail('audio mute', error);
            }
        }
        usableStream(stream, input = false) {
            // auto_null is the server's dummy fallback, not a usable audio device.
            return Boolean(stream && stream.name !== (input ? 'auto_null.monitor' : 'auto_null'));
        }
        /** Port in use, or null. libcvc logs a critical message when asked for the port of a stream without any. */
        portOf(stream) {
            if (!stream || stream.get_ports?.()?.length === 0)
                return null;
            return stream.get_port?.()?.port ?? stream.port ?? null;
        }
        lookupDevice(stream) {
            try {
                // Older Cvc can abort if a hotplug port is absent from the current list.
                const ports = stream.get_ports?.() || [];
                if (!ports.length || ports.some(port => port.port === this.portOf(stream)))
                    return this.control.lookup_device_from_stream?.(stream);
            }
            catch (_error) { /* UI device lookup is optional. */ }
            return null;
        }
        /** Reconcile existing streams with UI device signals. Cvc can report
         * output-added before READY; not all backends replay this signal.
         * Also keep a stream fallback for devices without a MixerUIDevice.
         * A stream fallback uses a negative ID, not a Cvc UI-device ID. */
        syncDevices() {
            for (const input of [false, true]) {
                const devices = input ? this.inputs : this.outputs;
                const fallbacks = input ? this.fallbackInputs : this.fallbackOutputs;
                // Some Cvc backends don't implement the stream-to-UI mapping.
                // Match the associated stream, never its display name: separate
                // devices can legitimately have the same description.
                const representedStreams = new Set();
                for (const device of devices.values()) {
                    try {
                        const stream = this.control.get_stream_from_device?.(device);
                        if (stream)
                            representedStreams.add(stream);
                    }
                    catch (_error) { /* backend-dependent */ }
                }
                const streams = this.control[input ? 'get_sources' : 'get_sinks']?.() || [];
                const nextFallbacks = new Map();
                for (const stream of streams) {
                    if (!this.usableStream(stream, input) || stream.is_virtual)
                        continue;
                    const ui = this.lookupDevice(stream);
                    // Cvc announces only available ports (nothing plugged into HDMI 2 or the headset
                    // jack means no device); this scan must not bring them back.
                    if (ui?.get_id && ui.port_available === false && stream !== (input ? this.source : this.sink))
                        continue;
                    if (ui?.get_id) {
                        devices.set(ui.get_id(), ui);
                    }
                    else if (!representedStreams.has(stream)) {
                        const id = Number(stream.get_id?.() ?? stream.id);
                        if (Number.isFinite(id))
                            nextFallbacks.set(-100000 - id, stream);
                    }
                }
                fallbacks.clear();
                for (const [id, stream] of nextFallbacks)
                    fallbacks.set(id, stream);
                // A default stream may be available before any UI device events.
                const current = input ? this.source : this.sink;
                if (!devices.size && !fallbacks.size && current) {
                    const id = Number(current.get_id?.() ?? current.id);
                    if (Number.isFinite(id))
                        fallbacks.set(-100000 - id, current);
                }
            }
        }
        get hasOutput() { return Boolean(this.ready && this.sink); }
        get hasInput() { return Boolean(this.ready && this.source); }
        target(input = false) {
            const stream = input ? this.source : this.sink;
            const port = this.portOf(stream);
            const current = input ? this.inputTarget : this.outputTarget;
            if (current && current.stream === stream && current.port === port)
                return current;
            const next = stream ? { stream, port } : null;
            if (input)
                this.inputTarget = next;
            else
                this.outputTarget = next;
            return next;
        }
        get volumeTarget() { return this.target(); }
        get inputVolumeTarget() { return this.target(true); }
        /** Largest output level as a multiple of 100%: above 1 only when Cinnamon allows amplification. */
        get outputScale() {
            return this.sound?.get_boolean('allow-amplified-volume') ? this.amplified / this.normal : 1;
        }
        /** Output slider position, from 0 to the largest allowed level. */
        get volume() { return this.sink ? CC.clamp(this.sink.volume / (this.normal * this.outputScale)) : 0; }
        /** Output level where 1 is 100%: above 1 when amplified, whatever the slider range. */
        get volumeLevel() { return this.sink ? Math.max(0, this.sink.volume / this.normal) : 0; }
        get volumeText() { return Math.round(this.volumeLevel * 100) + '%'; }
        get inputVolume() { return this.source ? CC.clamp(this.source.volume / this.normal) : 0; }
        get muted() { return Boolean(this.sink?.is_muted); }
        get inputMuted() { return Boolean(this.source?.is_muted); }
        get inputIcon() {
            const value = this.inputVolume;
            const level = this.inputMuted || value === 0 ? 'muted' : value < .33 ? 'low' : value < .67 ? 'medium' : 'high';
            const name = 'microphone-sensitivity-' + level + '-symbolic';
            return level === 'muted' ? CC.mutedIcon(name) : name;
        }
        get outputName() {
            // The active Cvc UI device is often named "Speakers", "HDMI" or
            // "Headset", whereas its underlying sink can have a generic name.
            // Query it on first READY, not only after change_output() emits an
            // active-output-update event. This also survives missed add signals.
            const active = this.devices().find(device => device.active);
            if (active)
                return active.name;
            return CC.cleanLabel(this.sink?.description, CC._('No output device'));
        }
        get inputName() {
            const active = this.devices(true).find(device => device.active);
            return active ? active.name : CC.cleanLabel(this.source?.description, CC._('No input device'));
        }
        get icon() {
            const name = CC.volumeIcon(this.volumeLevel, this.muted);
            return this.muted || this.volumeLevel <= 0 ? CC.mutedIcon(name) : name;
        }
        setVolume(value, input = false, target) {
            if (!Number.isFinite(value))
                return;
            const stream = input ? this.source : this.sink;
            if (!stream || !this.ready || (target !== undefined && target !== this.target(input)))
                return;
            try {
                const previous = stream.volume;
                stream.volume = Math.round(CC.clamp(value) * this.normal * (input ? 1 : this.outputScale));
                try {
                    if (stream.push_volume() === false)
                        throw new Error('Volume update failed');
                }
                catch (error) {
                    stream.volume = previous;
                    throw error;
                }
                // Never unmute a microphone implicitly when changing its level.
                if (!input && value > 0 && stream.is_muted && stream.change_is_muted(false) === false)
                    throw new Error('Unmute failed');
                this.clearError();
            }
            catch (error) {
                this.fail('audio volume', error);
            }
        }
        toggleMute(input = false, target) {
            const stream = input ? this.source : this.sink;
            if (!stream || !this.ready || (target !== undefined && target !== this.target(input)))
                return;
            try {
                if (stream.change_is_muted(!stream.is_muted) === false)
                    throw new Error('Mute update failed');
                this.clearError();
            }
            catch (error) {
                this.fail('audio mute', error);
            }
        }
        devices(input = false) {
            if (!this.ready)
                return [];
            // syncDevices() is called from refresh() on every real state change;
            // calling it again here on every UI render cycle is redundant and wasteful.
            const devices = input ? this.inputs : this.outputs;
            const active = input ? this.activeInput : this.activeOutput;
            const selected = input ? this.source : this.sink;
            const streams = input ? this.fallbackInputs : this.fallbackOutputs;
            const pending = this.pendingSelection(input);
            // The default stream is authoritative. The active-output-update ID
            // may lag behind a device change, and UI devices and fallback streams
            // can coexist in the same list. Resolve ONE selected key, not a
            // separate active predicate for every entry.
            const list = [];
            let selectedId = null;
            let mappedSelected = false;
            for (const [id, device] of devices) {
                let stream = null;
                try {
                    stream = this.control.get_stream_from_device?.(device) || null;
                }
                catch (_error) { /* Some backends only report a UI device ID. */ }
                if (stream && !this.usableStream(stream, input))
                    continue;
                // An unplugged port stays listed only while it is the one in use.
                if (device.port_available === false && !(selected && stream === selected))
                    continue;
                list.push({ id, name: CC.cleanLabel(device.description), detail: CC.cleanLabel(device.origin), active: false });
                if (selected && stream === selected) {
                    mappedSelected = true;
                    const port = device.get_port?.() ?? device.port_name;
                    // A sink/source can expose several UI devices, one for each port.
                    if ((!port || port === selected.port || (!selected.port && id !== pending)) &&
                        (selectedId === null || id === active))
                        selectedId = id;
                }
            }
            for (const [id, stream] of streams) {
                list.push({ id, name: CC.cleanLabel(stream.description, CC._('Audio device')),
                    detail: CC.cleanLabel(stream.name), active: false });
                if (selected && stream === selected && selectedId === null)
                    selectedId = id;
            }
            // Only fall back to the Cvc UI-device signal if the default stream
            // cannot be matched to any item. A transient mismatch never causes
            // two checkmarks to be painted simultaneously.
            if (selectedId === null && !mappedSelected && !selected?.is_virtual && active !== pending && devices.has(active))
                selectedId = active;
            if (selectedId === null && !mappedSelected && selected && !selected.is_virtual && list.length === 1 && list[0].id !== pending)
                selectedId = list[0].id;
            for (const device of list)
                device.active = device.id === selectedId;
            return list;
        }
        pendingSelection(input = false) { return this.selections.get(input)?.id; }
        finishSelection(input, error) {
            const request = this.selections.get(input);
            if (!request)
                return;
            this.scope.cancel(request.timer);
            this.selections.delete(input);
            if (error)
                this.fail('audio device selection', error);
            else if (request.device) {
                if (input)
                    this.activeInput = request.id;
                else
                    this.activeOutput = request.id;
            }
            this.changed();
        }
        refreshSelection(input) {
            const request = this.selections.get(input);
            if (!request)
                return;
            const { device, stream, id } = request;
            const selected = input ? this.source : this.sink;
            const devices = input ? this.inputs : this.outputs;
            const fallbacks = input ? this.fallbackInputs : this.fallbackOutputs;
            const present = this.ready && (device ? devices.get(id) === device : fallbacks.get(id) === stream ||
                this.control[input ? 'get_sources' : 'get_sinks']?.()?.includes(stream));
            if (!present) {
                this.finishSelection(input, new Error('Audio device removed during selection'));
                return;
            }
            if (stream && selected === stream) {
                this.finishSelection(input);
                return;
            }
            if (!device || !selected)
                return;
            try {
                const port = device.get_port?.() ?? device.port_name;
                if (port && selected.port !== port)
                    return;
                const mapped = this.control.get_stream_from_device?.(device);
                if (mapped === selected || (!mapped && this.lookupDevice(selected) === device))
                    this.finishSelection(input);
            }
            catch (_error) { /* Cvc can still be activating the device profile. */ }
        }
        select(id, input = false) {
            if (!this.ready || this.selections.has(input))
                return;
            const device = (input ? this.inputs : this.outputs).get(id);
            const stream = (input ? this.fallbackInputs : this.fallbackOutputs).get(id);
            if (!device && !stream)
                return;
            if (!this.devices(input).some(candidate => candidate.id === id))
                return;
            try {
                if (device) {
                    const mapped = this.control.get_stream_from_device?.(device);
                    const ports = mapped?.get_ports?.() || [];
                    if (mapped && device.has_ports?.() && !ports.some(port => port.port === mapped.port))
                        throw new Error('Audio port is unavailable');
                }
                const timer = this.scope.later(5000, () => {
                    this.refresh();
                    const error = new Error();
                    error.name = 'TimedOut';
                    this.finishSelection(input, error);
                });
                this.selections.set(input, { id, device, stream, timer });
                this.clearError();
                if (device)
                    this.control[input ? 'change_input' : 'change_output'](device);
                else if (this.control[input ? 'set_default_source' : 'set_default_sink'](stream) === false)
                    throw new Error('Default audio device update failed');
                this.refresh();
            }
            catch (error) {
                if (this.selections.has(input))
                    this.finishSelection(input, error);
                else
                    this.fail('audio device selection', error);
            }
        }
        destroy() {
            this.streamScope.destroy();
            super.destroy();
            try {
                this.control?.close();
            }
            catch (error) {
                CC.report('audio close', error);
            }
            this.control = null;
            this.sink = null;
            this.source = null;
            this.sound = null;
            this.outputTarget = this.inputTarget = null;
            this.selections.clear();
            this.inputs.clear();
            this.outputs.clear();
            this.fallbackInputs.clear();
            this.fallbackOutputs.clear();
        }
    }
    CC.AudioService = AudioService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** How long a connection NetworkManager started may take to recover before its failure is announced. */
    const AUTOMATIC_FAILURE_WAIT = 10000;
    /** NetworkService fields, power requests and connection attempts. */
    class NetworkState extends CC.Service {
        constructor() {
            super(...arguments);
            this.nm = null;
            this.client = null;
            this.members = new Map();
            this.lastScan = new Map();
            this.scans = new Map();
            this.wifiRefresh = new CC.RefreshStatus(() => this.changed());
            this.wiredRefresh = new CC.RefreshStatus(() => this.changed());
            this.scanRequestOnly = false;
            this.scanOpen = false;
            this.powerAction = null;
            this.powerRequest = null;
            this.powerValue = false;
            this.pendingPower = new Map();
            this.attempts = new Map();
            this.pendingActivations = new Map();
            this.scanViews = new Set();
            /** Profile last seen in use on each wired device (path -> UUID), while Cinnamon runs. */
            this.lastWired = new Map();
            /**
             * Wired devices (paths) the Ethernet tile turns back on. Noted when they are turned off here: NetworkManager
             * answers before it updates the state, one adapter at a time, so the states alone would lose the first.
             */
            this.wiredInUse = new Set();
            /** Failures of connections NetworkManager started, by device, until that device connects. It retries
             *  on its own, so each one is announced once; a success makes its message obsolete. */
            this.automaticFailures = new Map();
            this.waitingFailures = new Map();
        }
        get powerBusy() { return this.powerAction !== null; }
        get networkPowerBusy() { return this.powerAction === 'network'; }
        get wifiPowerBusy() { return this.powerAction === 'wifi'; }
        get wifiTarget() {
            return this.pendingPower.get('wifi') ??
                (this.powerAction === 'wifi' ? this.powerValue : this.wifiEnabled);
        }
        get networkingTarget() {
            return this.pendingPower.get('network') ??
                (this.powerAction === 'network' ? this.powerValue : this.networkingEnabled);
        }
        runPower() {
            if (!this.scope.alive || !this.ready || this.powerBusy || !this.pendingPower.size)
                return;
            const entry = this.pendingPower.entries().next().value;
            if (!entry)
                return;
            const [action, enabled] = entry;
            this.pendingPower.delete(action);
            const context = action === 'wifi' ? 'Wi-Fi toggle' : 'network power';
            if (!this.begin(context))
                return;
            const owner = this.client.get_dbus_name_owner?.();
            if (!owner) {
                const error = new Error();
                error.name = 'ServiceUnknown';
                this.end(context, error);
                return;
            }
            const scope = new CC.Scope(), detach = this.scope.add(() => scope.destroy());
            this.powerRequest = { scope, owner, detach };
            this.powerAction = action;
            this.powerValue = enabled;
            CC.dbusCall(CC.Gio.DBus.system, owner, '/org/freedesktop/NetworkManager', action === 'wifi' ? 'org.freedesktop.DBus.Properties' : 'org.freedesktop.NetworkManager', action === 'wifi' ? 'Set' : 'Enable', action === 'wifi' ?
                new CC.GLib.Variant('(ssv)', ['org.freedesktop.NetworkManager', 'WirelessEnabled', new CC.GLib.Variant('b', enabled)]) :
                new CC.GLib.Variant('(b)', [enabled]), scope, (_result, error) => {
                scope.destroy();
                detach();
                this.powerRequest = null;
                this.powerAction = null;
                this.end(context, error);
                if (!error && this.pendingPower.get(action) === enabled)
                    this.pendingPower.delete(action);
                if (error && action === 'network' && enabled && this.pendingPower.get('wifi') === true)
                    this.pendingPower.delete('wifi');
                if (error || !enabled)
                    for (const [key, request] of this.pendingActivations)
                        if (action === 'network' || request.row.kind === 'wifi')
                            this.pendingActivations.delete(key);
                this.refresh();
                this.runPower();
                this.runActivations();
                if (!error && action === 'wifi' && enabled)
                    this.scan();
            });
        }
        runActivations() {
            for (const [key, request] of this.pendingActivations) {
                if (this.networkPowerBusy || !this.networkingEnabled ||
                    (request.row.kind === 'wifi' && (this.wifiPowerBusy || !this.wifiEnabled)))
                    continue;
                this.pendingActivations.delete(key);
                const current = this.currentRow(request.row);
                const wantedConnection = !request.row.active && !request.row.connecting;
                if (current?.enabled && wantedConnection === !Boolean(current.active || current.connecting))
                    this.activate(current, request.advanced);
            }
        }
        get wifiConnecting() {
            return this.wifiDevices().some(d => this.deviceConnecting(d)) ||
                [...this.attempts.values()].some(a => a.row.kind === 'wifi' && !a.disconnecting);
        }
        deviceConnecting(device) {
            return device.state > this.nm.DeviceState.DISCONNECTED && device.state < this.nm.DeviceState.ACTIVATED;
        }
        vpnNeedsAuth(active) {
            const state = active?.get_vpn_state?.() ?? active?.vpn_state;
            return state != null && state === this.nm.VpnConnectionState?.NEED_AUTH;
        }
        deviceAvailable(device) {
            return device.get_managed?.() !== false && !device.firmware_missing &&
                ![this.nm.DeviceState.UNMANAGED, this.nm.DeviceState.UNAVAILABLE].includes(device.state);
        }
        wiredCarrier(device) {
            const capabilities = device.get_capabilities?.() ?? device.capabilities;
            const detection = this.nm.DeviceCapabilities?.CARRIER_DETECT;
            return (typeof capabilities === 'number' && detection !== undefined && !(capabilities & detection)) || Boolean(device.carrier);
        }
        deviceStatus(device) {
            if (!this.networkingEnabled)
                return CC._('Networking off');
            if (device.get_managed?.() === false || device.state === this.nm.DeviceState.UNMANAGED)
                return CC._('Unmanaged');
            if (device.firmware_missing)
                return CC._('Firmware missing');
            const wifi = device.get_device_type() === this.nm.DeviceType.WIFI;
            if (wifi && !this.hardwareEnabled)
                return CC._('Hardware blocked');
            if (wifi && !this.wifiEnabled)
                return CC._('Off');
            if (device.state === this.nm.DeviceState.NEED_AUTH)
                return CC._('Authentication required');
            if (this.deviceConnecting(device))
                return CC._('Connecting...');
            // NM keeps a bridge port activated after its cable is pulled.
            const unplugged = device.get_device_type() === this.nm.DeviceType.ETHERNET && !this.wiredCarrier(device);
            if (device.state === this.nm.DeviceState.ACTIVATED)
                return unplugged ? CC._('Cable unplugged') : CC._('Connected');
            if (device.state === this.nm.DeviceState.DEACTIVATING)
                return CC._('Disconnecting...');
            if (device.state === this.nm.DeviceState.FAILED)
                return CC._('Connection failed');
            if (unplugged)
                return CC._('Cable unplugged');
            return device.state === this.nm.DeviceState.UNAVAILABLE ? CC._('Unavailable') : CC._('Disconnected');
        }
        fail(context, error) {
            if (!this.scope.alive || CC.operationCancelled(error))
                return;
            super.fail(context, error);
            if (context === 'network connection') {
                this.unseenError = '';
                CC.Main.notifyError(CC._('Network'), this.error);
            }
        }
        /** The first tries after waking up or changing place often fail seconds before one connects: wait for that. */
        automaticFailure(key, error, device) {
            const waiting = this.waitingFailures.get(key);
            if (waiting) {
                waiting.error = error;
                return;
            }
            const entry = { error, timer: 0 };
            const announce = () => {
                const usable = this.ready && this.networkingEnabled && this.allDevices().includes(device) && this.deviceAvailable(device);
                // Another try is running: its outcome decides.
                if (usable && this.deviceConnecting(device)) {
                    entry.timer = this.scope.later(AUTOMATIC_FAILURE_WAIT, announce);
                    return;
                }
                this.waitingFailures.delete(key);
                const message = CC.operationError('network connection', entry.error);
                if (!usable || this.automaticFailures.get(key) === message)
                    return;
                this.automaticFailures.set(key, message);
                this.fail('network connection', entry.error);
            };
            entry.timer = this.scope.later(AUTOMATIC_FAILURE_WAIT, announce);
            this.waitingFailures.set(key, entry);
        }
        dropWaitingFailure(key) {
            const waiting = this.waitingFailures.get(key);
            if (waiting) {
                this.scope.cancel(waiting.timer);
                this.waitingFailures.delete(key);
            }
        }
        automaticSuccess(key) {
            this.dropWaitingFailure(key);
            const message = this.automaticFailures.get(key);
            this.automaticFailures.delete(key);
            if (message && this.error === message)
                this.clearError();
        }
        attemptKey(row) {
            return row.kind === 'vpn' || row.kind === 'virtual' ? row.kind + ':' + row.key : row.device ? 'device:' + CC.nmDevicePath(row.device) : 'profile:' + row.profile.get_uuid();
        }
        finishAttempt(attempt, error) {
            if (this.attempts.get(attempt.key) !== attempt)
                return;
            this.attempts.delete(attempt.key);
            attempt.scope.destroy();
            attempt.detach();
            this.end(attempt.key);
            if (error)
                this.fail('network connection', error);
            attempt.finished?.(error);
        }
        cancelAttempt(attempt) {
            const error = new Error();
            error.name = 'Cancelled';
            this.finishAttempt(attempt, error);
        }
        cancelAttempts(kind) {
            for (const [key, request] of this.pendingActivations)
                if (!kind || request.row.kind === kind)
                    this.pendingActivations.delete(key);
            for (const attempt of [...this.attempts.values()])
                if (!kind || attempt.row.kind === kind)
                    this.cancelAttempt(attempt);
        }
        startAttempt(row, disconnecting, finished) {
            const key = this.attemptKey(row), previous = this.attempts.get(key);
            if (previous)
                this.cancelAttempt(previous);
            const owner = this.client?.get_dbus_name_owner?.();
            if (!owner)
                return null;
            if (!this.begin(key))
                return null;
            this.automaticFailures.delete(key);
            this.dropWaitingFailure(key);
            const scope = new CC.Scope();
            const attempt = { key, row, owner, scope, disconnecting, active: null, timer: 0, armTimeout: () => { },
                detach: this.scope.add(() => scope.destroy()), finished };
            this.attempts.set(key, attempt);
            const armTimeout = () => {
                scope.cancel(attempt.timer);
                attempt.timer = 0;
                // Authentication belongs to NM's agent and may involve several password prompts.
                if (!attempt.disconnecting && (row.device?.state === this.nm.DeviceState.NEED_AUTH ||
                    this.vpnNeedsAuth(attempt.active)))
                    return;
                attempt.timer = scope.later(attempt.disconnecting ? 15000 : 90000, () => {
                    const error = new Error();
                    error.name = 'TimedOut';
                    this.finishAttempt(attempt, error);
                });
            };
            attempt.armTimeout = armTimeout;
            if (row.device?.connect)
                scope.connect(row.device, 'state-changed', armTimeout);
            armTimeout();
            return attempt;
        }
    }
    CC.NetworkState = NetworkState;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Read models for the UI: status, icons, interface/VPN/Wi-Fi rows and simple toggles. */
    class NetworkRows extends CC.NetworkState {
        get wifiEnabled() { return Boolean(this.client?.wireless_enabled); }
        // Global networking toggle, independent of Wi-Fi radio and of whichever
        // connection NetworkManager chooses as primary. Never change priorities.
        get networkingEnabled() {
            if (!this.ready)
                return false;
            if (typeof this.client.get_networking_enabled === 'function')
                return Boolean(this.client.get_networking_enabled());
            return Boolean(this.client.networking_enabled);
        }
        setNetworkingEnabled(enabled) {
            if (!this.ready || (!this.powerBusy && this.networkingEnabled === enabled))
                return;
            if (!enabled)
                this.cancelAttempts();
            // NetworkingEnabled is read-only; queue Enable(b), preserving the latest choice.
            this.pendingPower.set('network', enabled);
            this.runPower();
            this.changed();
        }
        get hardwareEnabled() { return Boolean(this.client?.wireless_hardware_enabled); }
        linkDevices() {
            // veth pairs (one per Docker/LXC container or VM) and dummy links are plumbing: never a
            // network the user picks, and always "connected", so they would fake connectivity.
            const { LOOPBACK, WIFI_P2P, VETH, DUMMY } = this.nm.DeviceType;
            return this.allDevices().filter(d => {
                const type = d.get_device_type();
                return type !== LOOPBACK && (VETH === undefined || type !== VETH) && (DUMMY === undefined || type !== DUMMY) &&
                    (type !== WIFI_P2P || d.state === this.nm.DeviceState.ACTIVATED);
            });
        }
        virtualType(device) {
            const { BRIDGE, OVS_BRIDGE, VLAN, TUN, IP_TUNNEL, VXLAN } = this.nm.DeviceType;
            switch (device.get_device_type()) {
                case BRIDGE:
                case OVS_BRIDGE: return CC._('Bridge');
                case VLAN: return CC._('VLAN');
                case TUN:
                case IP_TUNNEL:
                case VXLAN: return CC._('Tunnel');
                default: return '';
            }
        }
        /** Kind of virtual network a saved profile creates; empty for any other profile. */
        virtualProfileType(profile) {
            switch (profile.get_connection_type?.()) {
                case 'bridge':
                case 'ovs-bridge': return CC._('Bridge');
                case 'vlan': return CC._('VLAN');
                case 'tun':
                case 'ip-tunnel':
                case 'vxlan': return CC._('Tunnel');
                default: return '';
            }
        }
        /** NetworkManager only mirrors networks made by libvirt or Docker: turning one off here breaks what uses it. */
        createdElsewhere(profile, active) {
            const flags = this.nm.SettingsConnectionFlags, external = this.nm.ActivationStateFlags?.EXTERNAL ?? 0;
            const mirrored = flags ? flags.NM_GENERATED | flags.VOLATILE | flags.EXTERNAL : 0;
            return Boolean((profile?.get_flags?.() ?? 0) & mirrored || (active?.get_state_flags?.() ?? 0) & external);
        }
        /** Saved virtual networks, on or off, and the active ones that other programs created. */
        get virtualRows() {
            if (!this.ready)
                return [];
            const rows = [], saved = new Set();
            for (const profile of this.profiles()) {
                const type = this.virtualProfileType(profile), key = profile.get_uuid();
                const current = this.activeFor(key);
                if (!type || this.createdElsewhere(profile, current))
                    continue;
                saved.add(key);
                const states = this.nm.ActiveConnectionState, state = current?.get_state?.() ?? current?.state;
                const pending = this.attempts.get('virtual:' + key), stopping = Boolean(pending?.disconnecting || pending?.cancelRequested);
                const usable = this.networkingEnabled && !stopping;
                const active = usable && state === states.ACTIVATED;
                const connecting = usable && !active && (state === states.ACTIVATING || Boolean(pending));
                const name = CC.cleanLabel(profile.get_id(), CC._('Network')), iface = CC.cleanLabel(profile.get_interface_name?.() || '');
                rows.push({ key, name, detail: [type, iface !== name && iface, !this.networkingEnabled ? CC._('Networking off') :
                            stopping || state === states.DEACTIVATING ? CC._('Disconnecting...') : active ? CC._('Connected') :
                                connecting ? CC._('Connecting...') : CC._('Disconnected')].filter(Boolean).join(' · '),
                    icon: 'network-workgroup-symbolic', active, connecting, enabled: this.networkingEnabled,
                    kind: 'virtual', profile, activeConnection: current || pending?.active });
            }
            for (const device of this.allDevices()) {
                if (device.state !== this.nm.DeviceState.ACTIVATED)
                    continue;
                const type = this.virtualType(device);
                if (!type)
                    continue;
                const connection = device.get_active_connection?.();
                if (connection?.get_vpn?.() || ['vpn', 'wireguard'].includes(connection?.get_connection_type?.()) ||
                    saved.has(connection?.get_uuid?.()))
                    continue;
                rows.push({ key: CC.nmDevicePath(device), name: CC.cleanLabel(device.get_iface(), CC._('Network')),
                    detail: type + (this.createdElsewhere(connection?.get_connection?.(), connection) ? ' · ' + CC._('Created by another program') : ''),
                    icon: 'network-workgroup-symbolic', active: true, enabled: false, kind: 'virtual' });
            }
            return rows.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
        }
        get otherInterfaces() {
            if (!this.ready)
                return [];
            const { WIFI, ETHERNET, WIREGUARD } = this.nm.DeviceType;
            return this.linkDevices().filter(d => ![WIFI, ETHERNET, WIREGUARD].includes(d.get_device_type()) && !this.virtualType(d))
                .map(d => ({ key: CC.nmDevicePath(d), name: CC.cleanLabel(d.get_iface(), CC._('Network')),
                detail: this.deviceStatus(d), icon: d.get_device_type() === this.nm.DeviceType.MODEM ?
                    'network-cellular-symbolic' : 'network-wired-symbolic', active: d.state === this.nm.DeviceState.ACTIVATED }));
        }
        get connectivityStatus() {
            if (!this.connected || this.client?.connectivity_check_enabled === false)
                return '';
            const state = this.client?.get_connectivity?.() ?? this.client?.connectivity;
            return state === 1 ? CC._('No internet access') : state === 2 ? CC._('Sign in to network') :
                state === 3 ? CC._('Limited connectivity') : '';
        }
        primaryDevices(primary) {
            const devices = primary?.get_devices?.() || [];
            const wg = this.nm?.DeviceType?.WIREGUARD;
            const tun = this.nm?.DeviceType?.TUN;
            if (devices.some(d => d.get_device_type() !== wg && d.get_device_type() !== tun))
                return devices;
            const specific = primary?.get_specific_object?.();
            const underlying = typeof specific === 'string' && specific ? this.client?.get_active_connections?.()
                .find((a) => a.get_path?.() === specific)?.get_devices?.() : null;
            return underlying?.length ? underlying : devices;
        }
        connectivityStatusFor(kind) {
            const type = kind === 'wifi' ? this.nm?.DeviceType.WIFI : this.nm?.DeviceType.ETHERNET;
            return this.primaryDevices(this.client?.get_primary_connection()).some((device) => device.get_device_type() === type && device.state === this.nm.DeviceState.ACTIVATED) ? this.connectivityStatus : '';
        }
        get portal() {
            return this.connected && this.client?.connectivity_check_enabled !== false &&
                (this.client?.get_connectivity?.() ?? this.client?.connectivity) === 2;
        }
        get portalUri() {
            const uri = this.client?.get_connectivity_check_uri?.() ?? this.client?.connectivity_check_uri;
            return this.portal && typeof uri === 'string' && /^https?:\/\/[^\s\x00-\x1f]+$/i.test(uri) ? uri : '';
        }
        /** Devices that can make the host "connected". A bridge, VLAN or tunnel counts only while it
         *  carries the primary connection: libvirt's virbr0 or Docker's bridge stay "connected
         *  (externally)" with no route out, and must not read as connectivity. */
        uplinkDevices() {
            const primary = this.primaryDevices(this.client?.get_primary_connection?.());
            return this.linkDevices().filter(d => !this.virtualType(d) || primary.includes(d));
        }
        get connected() {
            return this.networkingEnabled && this.uplinkDevices().some(d => d.state === this.nm.DeviceState.ACTIVATED);
        }
        get connecting() {
            return this.networkingEnabled && this.uplinkDevices().some(d => d.state > this.nm.DeviceState.DISCONNECTED && d.state < this.nm.DeviceState.ACTIVATED);
        }
        get icon() {
            if (!this.connected && !this.connecting)
                return 'network-offline-symbolic';
            const primary = this.client?.get_primary_connection();
            const wg = this.nm?.DeviceType?.WIREGUARD, tun = this.nm?.DeviceType?.TUN;
            const device = this.primaryDevices(primary).find(d => d.get_device_type() !== wg && d.get_device_type() !== tun) ||
                this.uplinkDevices().find(d => (this.connected ? d.state === this.nm.DeviceState.ACTIVATED : this.deviceConnecting(d)));
            if (this.connected && this.connectivityStatus)
                return device?.get_device_type() === this.nm.DeviceType.WIFI ?
                    'network-wireless-no-route-symbolic' : 'network-wired-no-route-symbolic';
            if (device?.get_device_type() === this.nm.DeviceType.MODEM)
                return this.connected ? 'network-cellular-symbolic' : 'network-cellular-acquiring-symbolic';
            if (!this.connected && device)
                return device.get_device_type() === this.nm.DeviceType.WIFI
                    ? 'network-wireless-acquiring-symbolic' : 'network-wired-acquiring-symbolic';
            if (device?.get_device_type() === this.nm?.DeviceType.WIFI) {
                const ap = device.get_active_access_point();
                return ap ? CC.wifiIcon(ap.strength) : 'network-wireless-symbolic';
            }
            return this.connected ? 'network-wired-symbolic' : 'network-offline-symbolic';
        }
        get summary() {
            if (!this.ready)
                return CC._('Service unavailable');
            if (!this.networkingEnabled)
                return CC._('Off');
            if (this.connecting)
                return CC._('Connecting...');
            const primary = this.client.get_primary_connection();
            if (this.connected)
                return (primary ? CC.cleanLabel(primary.get_id(), CC._('Connected')) : CC._('Connected')) +
                    (this.connectivityStatus ? ' · ' + this.connectivityStatus : '');
            if (this.hasWifi && !this.hardwareEnabled)
                return CC._('Blocked by hardware');
            if (this.hasWifi && !this.wifiEnabled)
                return CC._('Wi-Fi off');
            return CC._('Disconnected');
        }
        profiles() { return this.client?.get_connections() || []; }
        profilesFor(row) {
            const profiles = row.device?.get_available_connections() || [];
            const timestamp = (profile) => Number(profile.get_setting_connection?.()?.timestamp || 0);
            // Off and on again must return to the same wired profile. Timestamps cannot tell: libnm keeps
            // the one read when the profile appeared. A cable used by a bridge often keeps its old plain
            // profile with the same address, which conflicts with the bridge that is still up.
            const last = row.kind === 'wired' ? this.lastWired.get(CC.nmDevicePath(row.device)) : undefined;
            const preference = (profile) => row.kind !== 'wired' ? 0 :
                last !== undefined && profile.get_uuid?.() === last ? 2 : this.controllerActive(profile) ? 1 : 0;
            return profiles.filter(profile => row.kind !== 'wifi' || row.accessPoint.connection_valid(profile))
                .sort((a, b) => preference(b) - preference(a) || timestamp(b) - timestamp(a) || CC.cleanLabel(a.get_id?.()).localeCompare(CC.cleanLabel(b.get_id?.())));
        }
        controllerOf(profile) {
            const setting = profile.get_setting_connection?.();
            return (setting?.get_controller?.() ?? setting?.get_master?.()) || '';
        }
        /** Automatic port profiles of a virtual network whose device is idle: nothing in use is replaced.
         *  A device the user disconnected has autoconnect off, one that went down with its bridge does not. */
        idlePorts(network) {
            const names = [network.get_uuid(), network.get_interface_name?.()].filter(Boolean);
            const ports = [];
            for (const device of this.allDevices()) {
                if (device.state !== this.nm.DeviceState.DISCONNECTED || device.get_autoconnect?.() === false)
                    continue;
                const profile = this.profilesFor({ kind: 'virtual', device }).find(port => names.includes(this.controllerOf(port)) &&
                    port.get_setting_connection?.()?.get_autoconnect?.() !== false);
                if (profile)
                    ports.push({ profile, device });
            }
            return ports;
        }
        /** Whether a port profile's bridge or bond (named by interface or UUID) is already up. */
        controllerActive(profile) {
            const controller = this.controllerOf(profile);
            return Boolean(controller) && this.allDevices().some(device => device.state === this.nm.DeviceState.ACTIVATED &&
                (device.get_iface() === controller || device.get_active_connection?.()?.get_uuid?.() === controller));
        }
        profileRows(row) {
            const profiles = this.profilesFor(row);
            if (profiles.length < 2)
                return [row];
            const activeId = row.device.get_active_connection?.()?.get_uuid();
            const pending = this.attempts.get(this.attemptKey(row));
            const pendingId = pending?.row.profile?.get_uuid() || activeId;
            const rows = profiles.map(profile => {
                const active = row.active && profile.get_uuid() === activeId;
                const connecting = !pending?.disconnecting && row.connecting && profile.get_uuid() === pendingId;
                const detail = active ? this.deviceStatus(row.device) : connecting ?
                    (row.device.state === this.nm.DeviceState.NEED_AUTH ? CC._('Authentication required') : CC._('Connecting...')) :
                    pending?.disconnecting && profile.get_uuid() === activeId ? CC._('Disconnecting...') :
                        row.active || row.connecting ? CC._('Disconnected') : row.secure ? CC._('Secured') : CC._('Open network');
                const text = CC.cleanLabel(profile.get_id()) + ' · ' + detail;
                return { ...row, key: row.key + ':profile:' + profile.get_uuid(), baseKey: row.key,
                    profile, active, connecting: Boolean(connecting), detail: text,
                    accessibleDetail: row.accessibleDetail ? row.accessibleDetail.split(' · ')[0] + ' · ' + text : undefined };
            }).sort((a, b) => Number(b.active) - Number(a.active) || Number(b.connecting) - Number(a.connecting));
            // An active private profile may be inaccessible, but its disconnect action must remain available.
            if (row.active && !rows.some(choice => choice.active))
                return [row, ...rows];
            return rows;
        }
        currentRow(row) {
            const current = (row.kind === 'vpn' ? this.vpnRows : row.kind === 'virtual' ? this.virtualRows : this.rows).find(candidate => candidate.key === (row.baseKey || row.key));
            return row.baseKey && current ? this.profileRows(current).find(candidate => candidate.key === row.key) : current;
        }
        activeFor(uuid) {
            return this.client?.get_active_connections().find((a) => a.get_uuid() === uuid);
        }
        get vpnRows() {
            if (!this.ready)
                return [];
            const profiles = new Map(this.profiles().filter(p => ['vpn', 'wireguard'].includes(p.get_connection_type()))
                .map(p => [p.get_uuid(), p]));
            const actives = new Map();
            for (const active of this.client.get_active_connections())
                if ((active.get_vpn?.() || ['vpn', 'wireguard'].includes(active.get_connection_type?.())) &&
                    (active.get_state?.() ?? active.state) !== this.nm.ActiveConnectionState.DEACTIVATED)
                    actives.set(active.get_uuid(), active);
            return [...new Set([...profiles.keys(), ...actives.keys()])].map(key => {
                const profile = profiles.get(key), pending = this.attempts.get('vpn:' + key);
                const active = actives.get(key) || this.activeFor(key) || pending?.active;
                return { key, name: CC.cleanLabel(profile?.get_id() || active?.get_id(), CC._('VPN')),
                    detail: !this.networkingEnabled ? CC._('Disconnected') : pending?.disconnecting || pending?.cancelRequested ? CC._('Disconnecting...') :
                        active?.state === this.nm.ActiveConnectionState.ACTIVATED ? CC._('Connected') :
                            this.vpnNeedsAuth(active) ? CC._('Authentication required') :
                                active?.state === this.nm.ActiveConnectionState.ACTIVATING || pending ? CC._('Connecting...') : CC._('Disconnected'),
                    icon: 'network-vpn-symbolic', active: this.networkingEnabled && !pending?.disconnecting && !pending?.cancelRequested &&
                        active?.state === this.nm.ActiveConnectionState.ACTIVATED,
                    connecting: this.networkingEnabled && !pending?.disconnecting && !pending?.cancelRequested &&
                        (active?.state === this.nm.ActiveConnectionState.ACTIVATING || Boolean(pending)),
                    enabled: this.networkingEnabled && Boolean(profile || active),
                    kind: 'vpn', profile, activeConnection: active };
            });
        }
        get vpnActive() { return this.vpnRows.some(r => r.active); }
        get wiredRows() {
            if (!this.ready)
                return [];
            return this.allDevices().filter(device => device.get_device_type() === this.nm.DeviceType.ETHERNET &&
                !device.is_software?.()).map(device => {
                const pending = this.attempts.get('device:' + CC.nmDevicePath(device));
                const connected = this.networkingEnabled && !pending?.disconnecting && device.state === this.nm.DeviceState.ACTIVATED;
                const connecting = this.networkingEnabled && !pending?.disconnecting && (this.deviceConnecting(device) || Boolean(pending && !pending.disconnecting));
                return { key: CC.nmDevicePath(device), name: CC._('Ethernet') + ' · ' + CC.cleanLabel(device.get_iface()),
                    detail: !this.networkingEnabled ? CC._('Networking off') : pending?.disconnecting ? CC._('Disconnecting...') :
                        connecting && device.state !== this.nm.DeviceState.NEED_AUTH ? CC._('Connecting...') : this.deviceStatus(device),
                    icon: 'network-wired-symbolic', active: connected, connecting,
                    enabled: this.networkingEnabled &&
                        this.deviceAvailable(device) && Boolean(this.wiredCarrier(device) || connected || connecting),
                    kind: 'wired', device, profile: this.profilesFor({ kind: 'wired', device })[0] };
            });
        }
        toggleWired() {
            if (!this.scope.alive || !this.ready || !this.networkingEnabled)
                return;
            const rows = this.wiredRows;
            const active = rows.filter(row => row.enabled && (row.active || row.connecting));
            if (active.length) {
                for (const row of active)
                    this.activate(row, () => { });
                this.wiredInUse = new Set(active.map(row => row.key));
                return;
            }
            const usable = rows.filter(row => row.enabled), before = usable.filter(row => this.wiredInUse.has(row.key));
            const first = usable.find(row => this.lastWired.has(row.key)) || usable.find(row => row.profile) || usable[0];
            for (const row of before.length ? before : first ? [first] : [])
                this.activate(row, () => { });
        }
        toggleVpn() {
            if (!this.scope.alive || !this.ready || !this.networkingEnabled)
                return;
            const rows = this.vpnRows;
            const active = rows.filter(row => row.enabled && (row.active || row.connecting));
            if (active.length) {
                for (const row of active)
                    this.activate(row, () => { });
                return;
            }
            const timestamp = (row) => Number(row.profile?.get_setting_connection?.()?.timestamp || 0);
            const target = rows.filter(row => row.enabled && row.profile)
                .sort((a, b) => timestamp(b) - timestamp(a) || a.name.localeCompare(b.name))[0];
            if (target)
                this.activate(target, () => { });
        }
        get wifiIcon() {
            const device = this.wifiDevices().find(d => d.get_active_access_point());
            return device ? CC.wifiIcon(device.get_active_access_point().strength) : 'network-wireless-symbolic';
        }
        get rows() {
            if (!this.ready || !this.networkingEnabled)
                return [];
            const rows = this.wiredRows;
            for (const device of this.allDevices()) {
                if (device.get_device_type() !== this.nm.DeviceType.WIFI || !this.wifiEnabled)
                    continue;
                const active = device.get_active_access_point();
                const accessPoints = [...device.get_access_points()];
                if (active && !accessPoints.some(ap => ap.get_path() === active.get_path()))
                    accessPoints.push(active);
                const pending = this.attempts.get('device:' + CC.nmDevicePath(device));
                for (const ap of accessPoints) {
                    const ssid = ap.get_ssid();
                    if (!ssid || !ssid.get_size())
                        continue;
                    const name = CC.cleanLabel(this.nm.utils_ssid_to_utf8(ssid.get_data()), CC._('Hidden network'));
                    // Raw SSID bytes, security flags and adapter distinguish unlike networks.
                    const security = String(ap.flags) + ':' + String(ap.wpa_flags) + ':' + String(ap.rsn_flags);
                    const key = CC.nmDevicePath(device) + ':' + Array.from(ssid.get_data()).join('.') + ':' + security;
                    const selected = Boolean(active && active.get_path() === ap.get_path());
                    const connected = selected && !pending?.disconnecting && device.state === this.nm.DeviceState.ACTIVATED;
                    const connecting = !pending?.disconnecting && ((pending && (pending.row.baseKey || pending.row.key) === key) ||
                        (selected && this.deviceConnecting(device)));
                    const secure = Boolean(ap.flags & this.nm['80211ApFlags'].PRIVACY || ap.wpa_flags || ap.rsn_flags);
                    // Same test the connect action uses: a saved profile valid for this access point.
                    const saved = this.profilesFor({ kind: 'wifi', device, accessPoint: ap }).length > 0;
                    const idle = (saved ? CC._('Saved') + ' · ' : '') + (secure ? CC._('Secured') : CC._('Open network'));
                    const detail = connected ? CC._('Connected') : pending?.disconnecting && selected ? CC._('Disconnecting...') : connecting ?
                        (device.state === this.nm.DeviceState.NEED_AUTH ? CC._('Authentication required') : CC._('Connecting...')) : idle;
                    // The bars icon shows the strength; screen readers get the number.
                    rows.push({ key, name, detail, accessibleDetail: CC._('Signal') + ' ' + Math.round(CC.clamp(ap.strength, 0, 100)) + '%' + ' · ' + detail,
                        icon: CC.wifiIcon(ap.strength), active: connected, connecting,
                        enabled: this.hardwareEnabled && this.deviceAvailable(device),
                        secure, saved, strength: CC.clamp(ap.strength, 0, 100), kind: 'wifi', device, accessPoint: ap });
                }
            }
            return CC.deduplicateNetworks(rows);
        }
        setWifiEnabled(enabled, ignoreHardware = false) {
            if (!this.hasWifi || !this.networkingTarget || (!this.hardwareEnabled && !ignoreHardware) ||
                (this.powerBusy ? !this.networkPowerBusy && this.wifiTarget === enabled : this.wifiEnabled === enabled))
                return;
            if (!enabled)
                this.cancelAttempts('wifi');
            this.pendingPower.set('wifi', enabled);
            this.runPower();
            this.changed();
        }
        /**
         * Leaving Airplane mode records "Wi-Fi on" even under a hardware block: NM keeps the soft
         * state and the radio returns with the switch, instead of staying off with nothing said.
         */
        restoreWifi() { this.setWifiEnabled(true, true); }
        /** Name of the active Wi-Fi connection, or empty string if none connected. */
        get activeWifi() {
            if (!this.ready || !this.wifiEnabled)
                return '';
            for (const device of this.wifiDevices()) {
                const ap = device.get_active_access_point();
                if (!ap || device.state !== this.nm.DeviceState.ACTIVATED || this.attempts.get('device:' + CC.nmDevicePath(device))?.disconnecting)
                    continue;
                try {
                    const ssid = ap.get_ssid();
                    if (ssid && ssid.get_size())
                        return CC.cleanLabel(this.nm.utils_ssid_to_utf8(ssid.get_data()));
                }
                catch (_e) { /* skip */ }
            }
            return '';
        }
        refreshInterfaces() {
            if (!this.wiredRefresh.start())
                return;
            const owner = this.ready ? this.client?.get_dbus_name_owner?.() : '';
            if (!owner) {
                const error = new Error();
                error.name = 'ServiceUnknown';
                this.wiredRefresh.finish(error);
                return;
            }
            CC.dbusCall(CC.Gio.DBus.system, owner, '/org/freedesktop/NetworkManager', 'org.freedesktop.NetworkManager', 'GetDevices', null, this.scope, (_result, error) => {
                this.refresh();
                this.wiredRefresh.finish(error);
            });
        }
        setListOpen(open, owner = this) {
            if (open)
                this.scanViews.add(owner);
            else
                this.scanViews.delete(owner);
            const scanning = this.scanViews.size > 0;
            if (this.scanOpen !== scanning) {
                this.scanOpen = scanning;
                this.refresh();
            }
            if (open)
                this.scan();
        }
    }
    CC.NetworkRows = NetworkRows;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    const SCAN_BURST = 250;
    const AP_SHOWN = new Set(['strength', 'ssid', 'flags', 'wpa-flags', 'rsn-flags']);
    /** NetworkManager client lifecycle, device refresh, Wi-Fi scans and activation. */
    class NetworkService extends CC.NetworkRows {
        constructor() {
            super();
            this.burst = 0;
            try {
                this.nm = imports.gi.NM;
                this.nm.Client.new_async(this.scope.cancellable, (_obj, result) => {
                    let client;
                    try {
                        client = this.nm.Client.new_finish(result);
                    }
                    catch (error) {
                        this.fail('NetworkManager initialization', error);
                        return;
                    }
                    if (!this.scope.alive)
                        return;
                    this.client = client;
                    for (const signal of ['notify', 'device-added', 'device-removed', 'connection-added', 'connection-removed'])
                        this.scope.connect(client, signal, () => this.refresh());
                    this.scope.connect(client, 'notify::wireless-enabled', () => this.scan());
                    this.refresh();
                });
            }
            catch (error) {
                this.fail('NetworkManager initialization', error);
            }
        }
        allDevices() { return this.client?.get_devices() || []; }
        wifiDevices() {
            return this.allDevices().filter(d => d.get_device_type() === this.nm.DeviceType.WIFI);
        }
        /** A scan reports each network around with several signals of its own: answer them together. */
        refreshSoon() {
            if (!this.burst)
                this.burst = this.scope.later(SCAN_BURST, () => this.refresh());
        }
        refresh() {
            this.scope.cancel(this.burst);
            this.burst = 0;
            this.ready = Boolean(this.client?.get_nm_running());
            if (this.powerRequest && (!this.ready || this.client.get_dbus_name_owner?.() !== this.powerRequest.owner)) {
                const action = this.powerAction;
                this.powerRequest.scope.destroy();
                this.powerRequest.detach();
                this.powerRequest = null;
                this.powerAction = null;
                this.pendingPower.clear();
                this.pendingActivations.clear();
                if (action)
                    this.end(action === 'wifi' ? 'Wi-Fi toggle' : 'network power');
            }
            for (const [path, scan] of [...this.scans]) {
                if (!this.ready || !this.networkingEnabled || !this.wifiEnabled || !this.hardwareEnabled ||
                    !this.wifiDevices().some(d => CC.nmDevicePath(d) === path)) {
                    const error = new Error();
                    error.name = 'Cancelled';
                    scan.finish(error);
                }
            }
            for (const attempt of [...this.attempts.values()]) {
                if (!this.ready || this.client.get_dbus_name_owner?.() !== attempt.owner || !this.networkingEnabled ||
                    (attempt.row.kind === 'wifi' && (!this.wifiEnabled || !this.hardwareEnabled)) ||
                    (attempt.row.device && !this.allDevices().includes(attempt.row.device)))
                    this.cancelAttempt(attempt);
            }
            const allDevices = this.ready ? this.allDevices() : [];
            for (const device of allDevices) {
                if (device.get_device_type() !== this.nm.DeviceType.ETHERNET || device.state !== this.nm.DeviceState.ACTIVATED)
                    continue;
                const uuid = device.get_active_connection?.()?.get_uuid?.();
                if (uuid)
                    this.lastWired.set(CC.nmDevicePath(device), uuid);
            }
            const deviceSet = new Set(allDevices);
            for (const [key, request] of this.pendingActivations)
                if (!this.ready || (request.row.device && !deviceSet.has(request.row.device)))
                    this.pendingActivations.delete(key);
            const profiles = this.ready ? this.profiles() : [];
            const profileSet = new Set(profiles);
            const members = this.ready ? [...allDevices, ...this.client.get_active_connections(), ...profiles] : [];
            const accessPoints = new Set();
            // Observe only the active access points in the panel. Observe scan results while open.
            if (this.ready)
                for (const device of this.wifiDevices()) {
                    const active = device.get_active_access_point();
                    if (active)
                        accessPoints.add(active);
                    if (this.scanOpen)
                        for (const ap of device.get_access_points())
                            accessPoints.add(ap);
                }
            const current = new Set([...members, ...accessPoints]);
            for (const [object, scope] of this.members) {
                if (!current.has(object)) {
                    scope.destroy();
                    this.members.delete(object);
                }
            }
            for (const object of current) {
                if (this.members.has(object) || typeof object.connect !== 'function')
                    continue;
                const scope = new CC.Scope();
                this.members.set(object, scope);
                if (accessPoints.has(object)) {
                    // Not 'last-seen' or the bit rate: nothing on screen shows them.
                    scope.connect(object, 'notify', (_ap, property) => {
                        if (!property || AP_SHOWN.has(property.name))
                            this.refreshSoon();
                    });
                    continue;
                }
                scope.connect(object, 'notify', (_object, property) => {
                    if (property?.name === 'access-points')
                        this.refreshSoon();
                    else
                        this.refresh();
                });
                if (object instanceof this.nm.Device)
                    scope.connect(object, 'state-changed', (_device, state, oldState, reason) => {
                        const key = 'device:' + CC.nmDevicePath(object);
                        if (state === this.nm.DeviceState.ACTIVATED)
                            this.automaticSuccess(key);
                        if (state !== oldState && state === this.nm.DeviceState.FAILED) {
                            const attempt = this.attempts.get(key);
                            const error = this.activationError(0, object, reason);
                            if (attempt) {
                                if (!attempt.disconnecting)
                                    this.finishAttempt(attempt, error);
                            }
                            else
                                this.automaticFailure(key, error, object);
                        }
                        this.refresh();
                    });
                if (profileSet.has(object))
                    scope.connect(object, 'changed', () => this.refresh());
                if (object instanceof this.nm.DeviceWifi) {
                    scope.connect(object, 'access-point-added', () => this.refreshSoon());
                    scope.connect(object, 'access-point-removed', () => this.refreshSoon());
                }
            }
            this.changed();
            this.runActivations();
        }
        get wifiAdapters() {
            if (!this.ready)
                return [];
            return this.wifiDevices().map(device => {
                const ap = device.get_active_access_point();
                let connection = '';
                if (ap) {
                    try {
                        const ssid = ap.get_ssid();
                        if (ssid && ssid.get_size())
                            connection = CC.cleanLabel(this.nm.utils_ssid_to_utf8(ssid.get_data()));
                    }
                    catch (error) {
                        CC.report('Wi-Fi adapter status', error);
                    }
                }
                const detail = (device.state === this.nm.DeviceState.ACTIVATED && connection) || this.deviceStatus(device);
                return { name: CC.cleanLabel(device.get_iface(), CC._('Wi-Fi interface')), detail };
            });
        }
        get hasWifi() { return this.ready && this.wifiDevices().length > 0; }
        get hasNonWifiHardware() {
            if (!this.ready)
                return false;
            const { WIFI, WIFI_P2P, LOOPBACK } = this.nm.DeviceType;
            return this.allDevices().some(device => ![WIFI, WIFI_P2P, LOOPBACK].includes(device.get_device_type()) && !device.is_software?.());
        }
        get hasInterfaces() {
            return this.ready && this.allDevices().some(device => device.get_device_type() !== this.nm.DeviceType.LOOPBACK);
        }
        scan(force = false) {
            if (!this.ready || !this.networkingEnabled || !this.wifiEnabled || !this.hardwareEnabled || !this.scanOpen)
                return;
            const now = this.nm.utils_get_timestamp_msec?.() ?? CC.GLib.get_monotonic_time() / 1000;
            const devices = this.wifiDevices().filter(device => {
                const path = CC.nmDevicePath(device);
                const completed = this.nm.utils_get_timestamp_msec ? Number(device.get_last_scan?.() ?? -Infinity) : -Infinity;
                return this.deviceAvailable(device) && !this.scans.has(path) &&
                    (force || (!this.deviceConnecting(device) && now - Math.max(completed, this.lastScan.get(path) ?? -Infinity) >= 20000));
            });
            if (!devices.length) {
                if (force && !this.scans.size) {
                    this.wifiRefresh.start();
                    const error = new Error();
                    error.name = 'NotReady';
                    this.wifiRefresh.finish(error);
                }
                return;
            }
            if (!this.scans.size) {
                this.scanError = null;
                this.scanRequestOnly = false;
                this.wifiRefresh.start();
            }
            let issuing = true;
            const settled = () => {
                if (!issuing && !this.scans.size)
                    this.wifiRefresh.finish(this.scanError, this.scanRequestOnly ? CC._('Scan requested') : '');
            };
            for (const device of devices) {
                const path = CC.nmDevicePath(device);
                const scope = new CC.Scope(), detach = this.scope.add(() => scope.destroy());
                this.lastScan.set(path, now);
                const tracked = typeof device.get_last_scan === 'function' || typeof device.last_scan === 'number';
                if (!tracked)
                    this.scanRequestOnly = true;
                const lastScan = () => Number(device.get_last_scan?.() ?? device.last_scan);
                const previous = tracked ? lastScan() : -1;
                let accepted = false;
                const finish = (error) => {
                    if (this.scans.get(path)?.scope !== scope)
                        return;
                    this.scans.delete(path);
                    scope.destroy();
                    detach();
                    if (error) {
                        const native = error;
                        const notAllowed = this.nm.DeviceError?.NOT_ALLOWED ?? this.nm.DeviceError?.NOTALLOWED;
                        if (notAllowed !== undefined && typeof this.nm.device_error_quark === 'function' &&
                            native.matches?.(this.nm.device_error_quark(), notAllowed)) {
                            error = new Error();
                            error.name = 'RefreshBusy';
                        }
                        this.scanError = error;
                        if (this.scope.alive && !CC.operationCancelled(error))
                            CC.report('Wi-Fi scan', error);
                    }
                    settled();
                    if (this.scope.alive)
                        this.refresh();
                };
                this.scans.set(path, { scope, finish });
                const check = () => { if (accepted && lastScan() > previous)
                    finish(); };
                if (tracked)
                    scope.connect(device, 'notify::last-scan', check);
                scope.later(25000, () => { const error = new Error(); error.name = 'TimedOut'; finish(error); });
                try {
                    device.request_scan_async(scope.cancellable, (d, result) => {
                        try {
                            if (d.request_scan_finish(result) === false)
                                throw new Error('ScanFailed');
                        }
                        catch (error) {
                            finish(error);
                            return;
                        }
                        if (!scope.alive)
                            return;
                        accepted = true;
                        if (tracked)
                            check();
                        else
                            finish();
                    });
                }
                catch (error) {
                    finish(error);
                }
            }
            issuing = false;
            settled();
        }
        activate(row, advanced, completion) {
            if (!this.ready || !this.networkingEnabled || !row.enabled) {
                completion?.done(new Error('NetworkActivationFailed'));
                return;
            }
            const current = this.currentRow(row);
            if (!current?.enabled || current.active !== row.active || Boolean(current.connecting) !== Boolean(row.connecting)) {
                completion?.done(new Error('NetworkActivationFailed'));
                return;
            }
            row = current;
            // Started from the saved profile alone: NetworkManager creates and removes the interface.
            const software = row.kind === 'vpn' || row.kind === 'virtual';
            const pending = this.attempts.get(this.attemptKey(row));
            if (pending && !pending.active && !pending.disconnecting &&
                (software || ((row.active || row.connecting) &&
                    (!row.device || (!this.deviceConnecting(row.device) && row.device.state !== this.nm.DeviceState.ACTIVATED))))) {
                pending.cancelRequested = Boolean(row.connecting);
                this.changed();
                completion?.done();
                return;
            }
            if (this.networkPowerBusy || (row.kind === 'wifi' && this.wifiPowerBusy)) {
                this.pendingActivations.set(this.attemptKey(row), { row, advanced });
                if (row.kind === 'wifi' && !row.active && !row.connecting && !this.wifiTarget)
                    this.setWifiEnabled(true);
                completion?.done();
                return;
            }
            let profile = row.profile;
            if (row.kind === 'wifi') {
                try {
                    profile = row.profile || this.profilesFor(row)[0];
                }
                catch (error) {
                    this.fail('network connection', error);
                    completion?.done(error);
                    return;
                }
                const flags = this.nm['80211ApSecurityFlags'];
                const enterprise = flags.KEY_MGMT_802_1X | flags.KEY_MGMT_EAP_SUITE_B_192;
                if (!profile && !row.active && !row.connecting && ((row.accessPoint.wpa_flags | row.accessPoint.rsn_flags) & enterprise)) {
                    advanced(row.device, row.accessPoint);
                    completion?.done();
                    return;
                }
                row = { ...row, profile };
            }
            const softwareActive = software ? row.activeConnection || this.activeFor(row.key) || this.attempts.get(this.attemptKey(row))?.active : null;
            const disconnecting = Boolean(row.active || row.connecting);
            const attempt = this.startAttempt(row, disconnecting, completion?.done);
            if (!attempt) {
                completion?.done(new Error('NetworkActivationFailed'));
                return;
            }
            if (row.kind === 'wired' && disconnecting) {
                const others = this.wiredRows.filter(other => other.key !== row.key && (other.active || other.connecting));
                this.wiredInUse = new Set((others.length ? others : [row]).map(other => other.key));
            }
            if (completion) {
                const detach = completion.scope.add(() => this.cancelAttempt(attempt));
                attempt.scope.add(detach);
            }
            const done = (object, result, method) => {
                try {
                    const active = object[method](result);
                    if (!attempt.scope.alive)
                        return;
                    if (disconnecting)
                        this.finishAttempt(attempt);
                    else if (attempt.cancelRequested) {
                        if (!active)
                            throw new Error('NetworkActivationFailed');
                        attempt.active = active;
                        attempt.disconnecting = true;
                        attempt.armTimeout();
                        this.client.deactivate_connection_async(active, attempt.scope.cancellable, (c, r) => {
                            try {
                                c.deactivate_connection_finish(r);
                                this.finishAttempt(attempt);
                            }
                            catch (error) {
                                this.finishAttempt(attempt, error);
                            }
                            if (this.scope.alive)
                                this.refresh();
                        });
                    }
                    else {
                        if (row.kind === 'virtual')
                            this.connectPorts(profile);
                        this.watchActivation(attempt, active);
                    }
                }
                catch (error) {
                    if (attempt.scope.alive)
                        this.finishAttempt(attempt, error);
                }
                if (this.scope.alive)
                    this.refresh();
            };
            const cancel = attempt.scope.cancellable;
            try {
                if (software) {
                    const active = softwareActive;
                    if (disconnecting && active)
                        this.client.deactivate_connection_async(active, cancel, (c, r) => done(c, r, 'deactivate_connection_finish'));
                    else if (row.profile)
                        this.client.activate_connection_async(row.profile, null, null, cancel, (c, r) => done(c, r, 'activate_connection_finish'));
                    else {
                        const error = new Error();
                        error.name = 'NoSuchDevice';
                        this.finishAttempt(attempt, error);
                    }
                    return;
                }
                if (disconnecting) {
                    row.device.disconnect_async(cancel, (d, r) => done(d, r, 'disconnect_finish'));
                    return;
                }
                const path = row.accessPoint?.get_path() || null;
                if (profile) {
                    this.client.activate_connection_async(profile, row.device, path, cancel, (c, r) => done(c, r, 'activate_connection_finish'));
                }
                else {
                    const connection = new this.nm.SimpleConnection();
                    const setting = new this.nm.SettingConnection({ id: row.name,
                        uuid: CC.GLib.uuid_string_random(), type: row.kind === 'wifi' ? '802-11-wireless' : '802-3-ethernet',
                        autoconnect: true });
                    setting.add_permission('user', CC.GLib.get_user_name(), null);
                    connection.add_setting(setting);
                    if (row.kind === 'wifi') {
                        connection.add_setting(new this.nm.SettingWireless({ ssid: row.accessPoint.get_ssid() }));
                        if (row.secure) {
                            const flags = this.nm['80211ApSecurityFlags'], security = row.accessPoint.wpa_flags | row.accessPoint.rsn_flags;
                            // NM completes key management from the AP and adapter; we only assign secret ownership.
                            const options = {};
                            if (security & (flags.KEY_MGMT_PSK | flags.KEY_MGMT_SAE))
                                options.psk_flags = this.nm.SettingSecretFlags.AGENT_OWNED;
                            else if (!security)
                                options.wep_key_flags = this.nm.SettingSecretFlags.AGENT_OWNED;
                            connection.add_setting(new this.nm.SettingWirelessSecurity(options));
                        }
                    }
                    else
                        connection.add_setting(new this.nm.SettingWired());
                    this.client.add_and_activate_connection_async(connection, row.device, path, cancel, (c, r) => done(c, r, 'add_and_activate_connection_finish'));
                }
            }
            catch (error) {
                this.finishAttempt(attempt, error);
            }
        }
        /** After its user turned a bridge off, NetworkManager brings it back without its ports: "connected" to nothing.
         *  They start with it, not after it, because a bridge that asks for an address needs them. */
        connectPorts(network) {
            for (const { profile, device } of this.idlePorts(network))
                this.client.activate_connection_async(profile, device, null, this.scope.cancellable, (client, result) => {
                    try {
                        client.activate_connection_finish(result);
                    }
                    catch (error) {
                        this.fail('network connection', error);
                    }
                });
        }
        watchActivation(attempt, active) {
            if (!active || typeof active.connect !== 'function' || typeof active.get_state !== 'function')
                throw new Error('NetworkActivationFailed');
            attempt.active = active;
            if (attempt.row.kind === 'vpn' && (typeof active.get_vpn_state === 'function' || active.vpn_state != null)) {
                attempt.scope.connect(active, 'vpn-state-changed', () => { attempt.armTimeout(); this.changed(); });
                attempt.armTimeout();
            }
            const check = (state, reason = 0) => {
                if (state === this.nm.ActiveConnectionState.ACTIVATED) {
                    this.finishAttempt(attempt);
                    return;
                }
                // DEACTIVATING can precede a final, more specific reason. Wait for NM's terminal state.
                if (state !== this.nm.ActiveConnectionState.DEACTIVATED)
                    return;
                this.finishAttempt(attempt, this.activationError(reason, attempt.row.device));
            };
            attempt.scope.connect(active, 'state-changed', (_active, state, reason) => check(state, reason));
            check(active.get_state());
        }
        activationError(reason, device, deviceReason = device?.get_state_reason?.() ?? device?.state_reason) {
            const reasons = this.nm.ActiveConnectionStateReason, deviceReasons = this.nm.DeviceStateReason;
            const error = new Error();
            error.name = reason === reasons.NO_SECRETS || reason === reasons.LOGIN_FAILED ||
                (deviceReasons && deviceReason === deviceReasons.NO_SECRETS) ? 'NoSecrets' :
                reason === reasons.CONNECT_TIMEOUT || reason === reasons.SERVICE_START_TIMEOUT ? 'TimedOut' :
                    reason === reasons.USER_DISCONNECTED || (deviceReasons && deviceReason === deviceReasons.USER_REQUESTED) ? 'Cancelled' :
                        // The VPN plugin is missing, crashed or refused to start: name the VPN service, not the network.
                        reason === reasons.SERVICE_START_FAILED || reason === reasons.SERVICE_STOPPED ? 'VpnServiceFailed' : 'NetworkActivationFailed';
            if (error.name === 'NetworkActivationFailed') {
                if (deviceReasons && deviceReason != null) {
                    if (deviceReason === deviceReasons.SSID_NOT_FOUND)
                        error.name = 'WifiNetworkNotFound';
                    else if ([deviceReasons.IP_CONFIG_UNAVAILABLE, deviceReasons.IP_CONFIG_EXPIRED,
                        deviceReasons.DHCP_START_FAILED, deviceReasons.DHCP_ERROR, deviceReasons.DHCP_FAILED].includes(deviceReason))
                        error.name = 'NetworkAddressFailed';
                    else if (deviceReason === deviceReasons.CARRIER)
                        error.name = 'NetworkLinkLost';
                }
                if (reason === reasons.IP_CONFIG_INVALID)
                    error.name = 'NetworkAddressFailed';
            }
            return error;
        }
        destroy() {
            this.cancelAttempts();
            this.powerAction = null;
            this.pendingPower.clear();
            super.destroy();
            this.powerRequest = null;
            for (const scope of this.members.values())
                scope.destroy();
            this.members.clear();
            this.scans.clear();
            this.lastScan.clear();
            this.lastWired.clear();
            this.wiredInUse.clear();
            this.scanViews.clear();
            this.scanOpen = false;
            this.client = null;
        }
    }
    CC.NetworkService = NetworkService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    const BLUETOOTH_PROPS = {
        'org.bluez.Adapter1': new Set(['Powered', 'Alias', 'PowerState']),
        'org.bluez.Device1': new Set(['Paired', 'Connected', 'Adapter', 'Icon', 'UUIDs', 'Alias', 'Name', 'Blocked']),
        'org.bluez.Battery1': new Set(['Percentage'])
    };
    class BluetoothService extends CC.Service {
        refreshDevices() {
            if (!this.listRefresh.start())
                return;
            const owner = this.manager?.get_name_owner();
            if (!owner) {
                this.listRefresh.finish(new Error('BluetoothUnavailable'));
                return;
            }
            CC.dbusCall(CC.Gio.DBus.system, owner, '/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects', null, this.scope, (_result, error) => {
                this.refresh();
                this.listRefresh.finish(error);
            });
        }
        get powerBusy() { return this.powerTarget !== null; }
        deviceAction(path) { return this.attempts.get(path)?.disconnecting ? 'disconnecting' : this.attempts.has(path) ? 'connecting' : ''; }
        finishDevice(path, attempt, error) {
            if (this.attempts.get(path) !== attempt)
                return;
            this.attempts.delete(path);
            attempt.scope.destroy();
            attempt.detach();
            this.end(path);
            if (error)
                this.fail('Bluetooth device', error);
        }
        get adapterCount() { return this.adapters.length; }
        constructor() {
            super();
            this.listRefresh = new CC.RefreshStatus(() => this.changed());
            this.manager = null;
            this.bluezOwner = '';
            this.powerProxy = null;
            this.bluemanState = null;
            this.powerApiReady = false;
            this.powerApiUnsupported = false;
            this.powerInterface = 'org.blueman.Applet';
            this.powerRead = 0;
            this.powerTarget = null;
            this.powerFinished = null;
            this.powerTimeout = 0;
            this.restorePaths = null;
            this.restoringOff = false;
            this.attempts = new Map();
            this.adapters = [];
            this.devices = [];
            this.connectPowerManager();
            try {
                CC.Gio.DBusObjectManagerClient.new_for_bus(CC.Gio.BusType.SYSTEM, CC.Gio.DBusObjectManagerClientFlags.DO_NOT_AUTO_START, 'org.bluez', '/', null, this.scope.cancellable, (_source, result) => {
                    let manager;
                    try {
                        manager = CC.Gio.DBusObjectManagerClient.new_for_bus_finish(result);
                    }
                    catch (error) {
                        CC.report('optional Bluetooth service', error);
                        return;
                    }
                    if (!this.scope.alive)
                        return;
                    this.manager = manager;
                    for (const signal of ['object-added', 'object-removed', 'interface-added', 'interface-removed',
                        'notify::name-owner'])
                        this.scope.connect(manager, signal, () => this.refresh());
                    this.scope.connect(manager, 'interface-proxy-properties-changed', (_manager, _objectProxy, interfaceProxy, changed, invalidated = []) => {
                        const iface = interfaceProxy?.g_interface_name || interfaceProxy?.get_interface_name?.();
                        if (iface) {
                            const watched = BLUETOOTH_PROPS[iface];
                            if (!watched)
                                return;
                            const map = changed?.deep_unpack?.();
                            if (map && typeof map === 'object' &&
                                !Object.keys(map).some(key => watched.has(key)) &&
                                !(Array.isArray(invalidated) && invalidated.some(key => watched.has(key))))
                                return;
                        }
                        this.refresh();
                    });
                    this.refresh();
                });
            }
            catch (error) {
                CC.report('optional Bluetooth service', error);
            }
        }
        connectPowerManager() {
            try {
                // Older Blueman exports power on Applet; newer versions use Applet.PowerManager.
                CC.Gio.DBusProxy.new_for_bus(CC.Gio.BusType.SESSION, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, 'org.blueman.Applet', '/org/blueman/Applet', 'org.blueman.Applet', this.scope.cancellable, (_source, result) => {
                    let proxy;
                    try {
                        proxy = CC.Gio.DBusProxy.new_for_bus_finish(result);
                    }
                    catch (_error) {
                        return;
                    } // Blueman is optional.
                    if (!this.scope.alive)
                        return;
                    this.powerProxy = proxy;
                    this.scope.connect(proxy, 'g-signal', (_proxy, sender, signal, parameters) => {
                        if (!sender || sender !== CC.proxyOwner(proxy))
                            return;
                        if (signal === 'PluginsChanged') {
                            this.readPowerStatus();
                            return;
                        }
                        if (signal === 'BluetoothStatusChanged' && this.powerInterface === 'org.blueman.Applet')
                            this.powerStatusChanged(parameters);
                    });
                    const subscription = CC.Gio.DBus.session.signal_subscribe('org.blueman.Applet', 'org.blueman.Applet.PowerManager', 'BluetoothStatusChanged', '/org/blueman/Applet', null, CC.Gio.DBusSignalFlags.NONE, (_bus, sender, _path, _iface, _signal, parameters) => {
                        if (this.scope.alive && sender === CC.proxyOwner(proxy) &&
                            this.powerInterface === 'org.blueman.Applet.PowerManager')
                            this.powerStatusChanged(parameters);
                    });
                    this.scope.add(() => CC.Gio.DBus.session.signal_unsubscribe(subscription));
                    this.scope.connect(proxy, 'notify::g-name-owner', () => {
                        this.powerRead++;
                        this.powerApiReady = false;
                        this.powerApiUnsupported = false;
                        this.bluemanState = null;
                        this.completePowerChange(new Error('BluetoothUnavailable'));
                        if (!this.bluemanAvailable) {
                            this.changed();
                            return;
                        }
                        this.readPowerStatus();
                        this.changed();
                    });
                    this.readPowerStatus();
                });
            }
            catch (_error) { /* Blueman is optional. */ }
        }
        get bluemanAvailable() {
            if (!this.powerProxy)
                return false;
            return Boolean(CC.proxyOwner(this.powerProxy));
        }
        get canTogglePowerDirect() { return this.available && (!this.bluemanAvailable || this.powerApiUnsupported); }
        get canTogglePower() { return (this.available && (this.bluemanAvailable && this.powerApiReady)) || this.canTogglePowerDirect; }
        powerStatusChanged(parameters) {
            const values = parameters.deep_unpack();
            if (parameters.get_type_string() !== '(b)' || values.length !== 1 || typeof values[0] !== 'boolean')
                return;
            this.powerRead++;
            this.powerApiReady = true;
            this.powerApiUnsupported = false;
            this.bluemanState = values[0];
            this.completePowerChange();
            this.changed();
        }
        readPowerStatus() {
            if (!this.bluemanAvailable)
                return;
            this.powerApiReady = false;
            this.powerApiUnsupported = false;
            const request = ++this.powerRead, owner = CC.proxyOwner(this.powerProxy);
            const failed = (error) => {
                this.bluemanState = null;
                this.powerApiReady = false;
                this.powerApiUnsupported = /(?:^|\.)(?:UnknownMethod|UnknownInterface)$/.test(CC.errorName(error));
            };
            const read = (iface) => {
                const failure = (error) => {
                    if (iface === 'org.blueman.Applet' && /(?:^|\.)(?:UnknownMethod|UnknownInterface)$/.test(CC.errorName(error))) {
                        read('org.blueman.Applet.PowerManager');
                        return;
                    }
                    failed(error);
                    this.completePowerChange(error);
                    this.changed();
                };
                try {
                    this.powerProxy.call(iface === 'org.blueman.Applet' ? 'GetBluetoothStatus' : iface + '.GetBluetoothStatus', null, CC.Gio.DBusCallFlags.NONE, 5000, this.scope.cancellable, (proxy, result) => {
                        if (!this.scope.alive || request !== this.powerRead || CC.proxyOwner(proxy) !== owner)
                            return;
                        try {
                            const reply = proxy.call_finish(result), values = reply.deep_unpack();
                            if (reply.get_type_string() !== '(b)' || values.length !== 1 || typeof values[0] !== 'boolean')
                                throw new Error('InvalidBluetoothStatus');
                            this.powerInterface = iface;
                            this.bluemanState = values[0];
                            this.powerApiReady = true;
                        }
                        catch (error) {
                            failure(error);
                            return;
                        }
                        this.completePowerChange();
                        this.changed();
                    });
                }
                catch (error) {
                    failure(error);
                }
            };
            read('org.blueman.Applet');
        }
        completePowerChange(error) {
            if (this.powerTarget === null)
                return;
            if (!error) {
                if (!this.ready || this.owner !== this.bluezOwner)
                    return;
                if (this.adapters.length === 0) {
                    if (this.powerTarget)
                        return;
                }
                else {
                    if (this.powerTarget && this.restorePaths) {
                        // Blueman turns on all radios; restore the previously-off adapters after its request completes.
                        if (!this.restoringOff && this.bluemanAvailable && this.powerApiReady && this.bluemanState !== true)
                            return;
                        const extra = this.adapters.filter(a => !this.restorePaths.includes(a.get_object_path()) && CC.cached(a, 'Powered', false));
                        if (extra.length && !this.restoringOff) {
                            this.restoringOff = true;
                            this.setPowerDirect(false, extra);
                            return;
                        }
                    }
                    if (!this.adapters.every(a => Boolean(CC.cached(a, 'Powered', false)) ===
                        (this.powerTarget && (!this.restorePaths || this.restorePaths.includes(a.get_object_path())))))
                        return;
                }
            }
            if (this.powerTimeout)
                this.scope.cancel(this.powerTimeout);
            const done = this.powerFinished;
            this.powerFinished = null;
            this.powerTimeout = 0;
            this.powerTarget = null;
            this.restorePaths = null;
            this.restoringOff = false;
            this.end('Bluetooth power', error);
            done?.(error);
        }
        snapshotPower() {
            return { owner: this.owner, adapters: this.available ? this.adapters.filter(a => CC.cached(a, 'Powered', false)) : [] };
        }
        /** Rebuilds a power snapshot from saved adapter paths, e.g. after Cinnamon restarted. */
        powerSnapshotFor(paths) {
            return { owner: this.owner, adapters: this.available ? this.adapters.filter(a => paths.includes(a.get_object_path())) : [] };
        }
        restorePower(snapshot, done = () => { }) {
            if (!snapshot.owner || !snapshot.adapters.length) {
                done();
                return;
            }
            if (!this.owner) {
                const error = new Error();
                error.name = 'ServiceUnknown';
                done(error);
                return;
            }
            if (snapshot.owner !== this.owner) {
                done();
                return;
            }
            // A suspend can make the kernel detect the same radio again, as a new object; its address tells it from another one.
            const address = (adapter) => CC.cached(adapter, 'Address', null);
            const paths = this.adapters.filter(a => snapshot.adapters.some(saved => saved === a ||
                (saved.get_object_path() === a.get_object_path() && Boolean(address(a)) && address(saved) === address(a))))
                .map(a => a.get_object_path());
            if (paths.length)
                this.setPower(true, paths, done);
            else
                done();
        }
        togglePower() { this.setPower(!this.powered); }
        setPower(enabled, paths, done) {
            const selected = paths ? this.adapters.filter(a => paths.includes(a.get_object_path())) : this.adapters;
            const matches = paths ? selected.every(a => Boolean(CC.cached(a, 'Powered', false)) === enabled) : this.powered === enabled;
            if (matches) {
                done?.();
                return;
            }
            if (!this.canTogglePower || this.powerBusy || !selected.length || !this.begin('Bluetooth power')) {
                const error = new Error();
                error.name = 'NotReady';
                done?.(error);
                return;
            }
            if (!enabled)
                for (const [path, attempt] of this.attempts)
                    this.finishDevice(path, attempt);
            this.powerTarget = enabled;
            this.powerFinished = done ?? null;
            this.restorePaths = enabled && paths ? paths.slice() : null;
            this.restoringOff = false;
            this.powerTimeout = this.scope.later(11000, () => {
                this.powerTimeout = 0;
                const error = new Error();
                error.name = 'TimedOut';
                this.completePowerChange(error);
            });
            const operation = this.powerTimeout;
            if (this.bluemanAvailable && this.powerApiReady && this.bluemanState !== enabled) {
                const owner = CC.proxyOwner(this.powerProxy);
                try {
                    this.powerProxy.call(this.powerInterface === 'org.blueman.Applet' ? 'SetBluetoothStatus' :
                        this.powerInterface + '.SetBluetoothStatus', new CC.GLib.Variant('(b)', [enabled]), CC.Gio.DBusCallFlags.NONE, 7000, this.scope.cancellable, (proxy, result) => {
                        if (!this.scope.alive || this.powerTimeout !== operation || CC.proxyOwner(proxy) !== owner)
                            return;
                        try {
                            proxy.call_finish(result);
                        }
                        catch (error) {
                            this.completePowerChange(error);
                            return;
                        }
                        this.completePowerChange();
                    });
                }
                catch (error) {
                    this.completePowerChange(error);
                }
            }
            else {
                // Fallback: direct BlueZ path with rfkill unblock when enabling.
                this.restoringOff = Boolean(this.restorePaths);
                this.setPowerDirect(enabled, selected);
            }
        }
        setPowerDirect(enabled, adapters) {
            const operation = this.powerTimeout, owner = this.manager?.get_name_owner();
            const doSet = () => {
                if (this.powerTimeout !== operation)
                    return;
                if (!owner || owner !== this.manager?.get_name_owner()) {
                    this.completePowerChange(new Error('BluetoothUnavailable'));
                    return;
                }
                let pending = adapters.length;
                if (pending === 0) {
                    this.completePowerChange();
                    return;
                }
                let firstError = undefined;
                for (const adapter of adapters) {
                    const path = adapter.get_object_path ? adapter.get_object_path() :
                        adapter.object_path;
                    CC.dbusCall(CC.Gio.DBus.system, owner, path, 'org.freedesktop.DBus.Properties', 'Set', new CC.GLib.Variant('(ssv)', ['org.bluez.Adapter1', 'Powered', new CC.GLib.Variant('b', enabled)]), this.scope, (_result, error) => {
                        if (this.powerTimeout !== operation)
                            return;
                        if (error && firstError === undefined)
                            firstError = error;
                        pending--;
                        if (pending > 0)
                            return;
                        this.refresh();
                        this.completePowerChange(firstError);
                    }, 5000);
                }
            };
            if (enabled) {
                // Missing PowerState on older BlueZ does not mean rfkill is blocking the radio.
                const needsUnblock = !this.restorePaths && adapters.some(a => CC.cached(a, 'PowerState', null) === 'off-blocked');
                if (needsUnblock) {
                    // Remove the soft rfkill block and wait for it to exit before powering on.
                    CC.launchAwait(['rfkill', 'unblock', 'bluetooth'], this.scope, (error) => {
                        if (!this.scope.alive || this.powerTimeout !== operation)
                            return;
                        if (error) {
                            this.completePowerChange(error);
                            return;
                        }
                        doSet();
                    });
                }
                else {
                    doSet();
                }
            }
            else {
                doSet();
            }
        }
        refresh() {
            this.adapters = [];
            this.devices = [];
            const owner = this.owner;
            if (owner !== this.bluezOwner) {
                this.bluezOwner = owner;
                for (const [path, attempt] of this.attempts)
                    this.finishDevice(path, attempt);
                this.completePowerChange(new Error('BluetoothUnavailable'));
            }
            this.ready = Boolean(owner);
            if (!this.ready) {
                for (const [path, attempt] of this.attempts)
                    this.finishDevice(path, attempt);
                this.completePowerChange(new Error('BluetoothUnavailable'));
                this.changed();
                return;
            }
            const objects = this.manager.get_objects() || [];
            const parents = new Map();
            for (const object of objects)
                try {
                    const adapter = object.get_interface('org.bluez.Adapter1');
                    if (adapter) {
                        this.adapters.push(adapter);
                        parents.set(object.get_object_path(), adapter);
                    }
                }
                catch (_e) { /* skip malformed object */ }
            for (const object of objects) {
                try {
                    const device = object.get_interface('org.bluez.Device1');
                    if (!device)
                        continue;
                    const paired = Boolean(CC.cached(device, 'Paired', false));
                    const connected = Boolean(CC.cached(device, 'Connected', false));
                    if (!paired && !connected)
                        continue;
                    const path = object.get_object_path();
                    const adapterPath = CC.cached(device, 'Adapter', path.slice(0, path.lastIndexOf('/')));
                    if (typeof adapterPath !== 'string')
                        continue;
                    const parent = parents.get(adapterPath);
                    if (!parent)
                        continue;
                    const adapterId = adapterPath.split('/').pop() || '';
                    const adapterName = CC.cleanLabel(CC.cached(parent, 'Alias', adapterId));
                    const battery = object.get_interface('org.bluez.Battery1');
                    const charge = CC.cached(battery, 'Percentage', null);
                    const rawIcon = CC.cached(device, 'Icon', 'bluetooth');
                    const image = typeof rawIcon === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/.test(rawIcon) ? rawIcon : 'bluetooth';
                    const rawUuids = CC.cached(device, 'UUIDs', []);
                    const uuids = Array.isArray(rawUuids) ? rawUuids.filter((u) => typeof u === 'string').map((u) => u.toLowerCase()) : [];
                    const generic = !uuids.length || uuids.some(u => /^0000(110a|110b|1108|111e|111f|1124|1812)-0000-1000-8000-00805f9b34fb$/.test(u) ||
                        u === '03b80e5a-ede8-4b33-a751-6ce34ec4c700');
                    this.devices.push({ path: object.get_object_path(),
                        name: CC.cleanLabel(CC.cached(device, 'Alias', CC.cached(device, 'Name', CC._('Bluetooth device')))),
                        paired, connected, blocked: Boolean(CC.cached(device, 'Blocked', false)),
                        adapter: adapterPath, adapterName: adapterName === adapterId ? adapterId : adapterName + ' (' + adapterId + ')',
                        available: Boolean(parent && CC.cached(parent, 'Powered', false)),
                        icon: image.endsWith('-symbolic') ? image : image + '-symbolic',
                        battery: Number.isInteger(charge) && charge >= 0 && charge <= 100 ? charge : null,
                        generic, services: uuids.some(u => /^0000(1101|1103|1105|1106|1115|1116|1117)-0000-1000-8000-00805f9b34fb$/.test(u)) });
                }
                catch (_e) { /* skip malformed device */ }
            }
            if (!this.adapters.length) {
                this.devices = [];
                if (this.powerTarget === false)
                    this.completePowerChange();
                else if (!this.bluemanAvailable || !this.powerApiReady)
                    this.completePowerChange(new Error('BluetoothUnavailable'));
            }
            for (const [path, attempt] of this.attempts)
                if (!this.devices.some(device => device.path === path && device.available && !device.blocked))
                    this.finishDevice(path, attempt);
            this.devices.sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
            this.completePowerChange();
            this.changed();
        }
        get owner() { return this.manager?.get_name_owner() || ''; }
        get available() { return this.ready && this.owner === this.bluezOwner && this.adapters.length > 0; }
        get powered() {
            if (!this.available)
                return false;
            // Blueman's global status is false if ANY adapter is off; another radio can still be on.
            return this.adapters.some(a => {
                try {
                    return Boolean(CC.cached(a, 'Powered', false));
                }
                catch (_e) {
                    return false;
                }
            });
        }
        get connectedCount() { return this.devices.filter(d => d.connected).length; }
        get summary() {
            if (!this.available)
                return CC._('No Bluetooth adapter');
            if (!this.powered)
                return CC._('Off');
            if (this.connectedCount)
                return CC.plural('%d connected', '%d connected', this.connectedCount);
            return CC._('On');
        }
        // Pairing/removing a pairing remains in the Blueman manager, which owns
        // the interactive BlueZ agent. Connected paired devices work here.
        toggleDevice(device) {
            const current = this.devices.find(d => d.path === device.path);
            if (!this.available || this.powerBusy || !current?.available || current.blocked || (!current.generic && !current.connected))
                return;
            const pending = this.attempts.get(current.path);
            const disconnecting = pending ? !pending.disconnecting : current.connected;
            if (pending)
                this.finishDevice(current.path, pending);
            if (!this.begin(current.path))
                return;
            const scope = new CC.Scope();
            const attempt = { scope, disconnecting, detach: this.scope.add(() => scope.destroy()) };
            this.attempts.set(current.path, attempt);
            CC.dbusCall(CC.Gio.DBus.system, this.manager.get_name_owner(), current.path, 'org.bluez.Device1', disconnecting ? 'Disconnect' : 'Connect', null, scope, (_result, error) => this.finishDevice(current.path, attempt, error), 45000);
        }
        destroy() {
            for (const [path, attempt] of this.attempts)
                this.finishDevice(path, attempt);
            super.destroy();
            this.manager = null;
            this.powerProxy = null;
            this.adapters = [];
            this.devices = [];
            this.powerTarget = null;
            this.restorePaths = null;
            this.powerFinished = null;
        }
    }
    CC.BluetoothService = BluetoothService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    function customProblemText(problem) {
        switch (problem) {
            case 'shell': return CC._("Shell syntax is not supported. Use sh -c '…' for that.");
            case 'terminal': return CC._('sudo needs a terminal. Use pkexec to ask for a password.');
            case 'relative': return CC._('Use a program name, a full path or a path starting with ~/.');
            case 'missing': return CC._('Program not found.');
            case 'not-executable': return CC._('The file is not an executable program.');
            case 'unsafe': return CC._('The file can be changed by other users.');
            case 'app-missing': return CC._('Application not installed.');
            case 'failed': return CC._('Could not start.');
            default: return CC._('The command could not be read.');
        }
    }
    CC.customProblemText = customProblemText;
    class DesktopService extends CC.Service {
        constructor() {
            super();
            this.notifications = null;
            this.color = null;
            this.colorProxy = null;
            this.lockdown = null;
            this.screensaver = null;
            this.sessionProxy = null;
            this.screenSaverProxy = null;
            this.screenSaverActivatable = false;
            this.activationGeneration = 0;
            try {
                this.notifications = CC.readSettings('org.cinnamon.desktop.notifications');
                this.color = CC.readSettings('org.cinnamon.settings-daemon.plugins.color');
                this.lockdown = CC.readSettings('org.cinnamon.desktop.lockdown');
                this.screensaver = CC.readSettings('org.cinnamon.desktop.screensaver');
                for (const settings of [this.notifications, this.color, this.lockdown, this.screensaver])
                    if (settings)
                        for (const signal of ['changed', 'writable-changed'])
                            this.scope.connect(settings, signal, () => this.changed());
                this.ready = true;
                this.connectColorDaemon();
            }
            catch (error) {
                this.fail('desktop settings initialization', error);
            }
            this.connectSessionServices();
        }
        connectSessionServices() {
            try {
                imports.misc.gnomeSession.SessionManager((proxy, error) => {
                    if (error || !this.scope.alive)
                        return;
                    this.sessionProxy = proxy;
                    this.scope.connect(proxy, 'notify::g-name-owner', () => this.changed());
                    this.changed();
                }, this.scope.cancellable);
            }
            catch (_error) { /* Session services can be unavailable. */ }
            if (!this.lockController)
                this.connectScreenSaver();
        }
        /** Before Cinnamon 6.8 the lock screen is a separate service, reached through Cinnamon's own proxy. */
        connectScreenSaver() {
            try {
                this.screenSaverProxy = imports.misc.screenSaver.ScreenSaverProxy();
                this.scope.connect(this.screenSaverProxy, 'notify::g-name-owner', () => this.changed());
            }
            catch (_error) {
                this.screenSaverProxy = null;
                return;
            }
            try {
                const id = CC.Gio.DBus.session.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'ActivatableServicesChanged', '/org/freedesktop/DBus', null, CC.Gio.DBusSignalFlags.NONE, () => this.readActivatableServices());
                this.scope.add(() => CC.Gio.DBus.session.signal_unsubscribe(id));
            }
            catch (_error) { /* Older buses do not announce activation changes. */ }
            this.readActivatableServices();
        }
        readActivatableServices() {
            const generation = ++this.activationGeneration;
            CC.dbusCall(CC.Gio.DBus.session, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListActivatableNames', null, this.scope, (result, error) => {
                if (generation !== this.activationGeneration)
                    return;
                this.screenSaverActivatable = !error && Array.isArray(result?.[0]) &&
                    result[0].includes(this.screenSaverProxy.g_name);
                this.changed();
            }, 5000);
        }
        connectColorDaemon() {
            try {
                CC.Gio.DBusProxy.new_for_bus(CC.Gio.BusType.SESSION, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, 'org.cinnamon.SettingsDaemon.Color', '/org/cinnamon/SettingsDaemon/Color', 'org.cinnamon.SettingsDaemon.Color', this.scope.cancellable, (_source, result) => {
                    let proxy;
                    try {
                        proxy = CC.Gio.DBusProxy.new_for_bus_finish(result);
                    }
                    catch (_error) {
                        return;
                    }
                    if (!this.scope.alive)
                        return;
                    this.colorProxy = proxy;
                    this.scope.connect(proxy, 'g-properties-changed', () => this.changed());
                    this.scope.connect(proxy, 'notify::g-name-owner', () => this.changed());
                    this.changed();
                });
            }
            catch (_error) { /* Older systems can lack the optional Color daemon. */ }
        }
        colorState(key) {
            if (!this.colorProxy)
                return null;
            const owner = CC.proxyOwner(this.colorProxy);
            if (!owner)
                return null;
            const value = CC.cached(this.colorProxy, key, null);
            return typeof value === 'boolean' ? value : null;
        }
        get nightActive() { return this.colorState('NightLightActive'); }
        get nightState() {
            if (!this.nightEnabled)
                return CC._('Off');
            if (this.colorState('DisabledUntilTomorrow') === true)
                return CC._('Paused until tomorrow');
            const active = this.nightActive;
            // Name the next change from Cinnamon's schedule: "Starts at 20:00", "On until sunrise".
            const mode = CC.hasKey(this.color, 'night-light-schedule-mode') ? this.color.get_string('night-light-schedule-mode') : '';
            if (active === true) {
                if (mode === 'auto')
                    return CC._('On until sunrise');
                const until = mode === 'manual' ? this.nightTime('night-light-schedule-to') : '';
                return until ? CC._('On until %s').replace('%s', until) : CC._('Active now');
            }
            if (active === false) {
                if (mode === 'auto')
                    return CC._('Starts at sunset');
                const from = mode === 'manual' ? this.nightTime('night-light-schedule-from') : '';
                return from ? CC._('Starts at %s').replace('%s', from) : CC._('Scheduled');
            }
            return CC._('On');
        }
        /** A schedule hour such as 20.5, as the local clock shows it ("20:30" or "8:30 PM"). */
        nightTime(key) {
            if (!CC.hasKey(this.color, key) || typeof this.color.get_double !== 'function')
                return '';
            const hours = this.color.get_double(key);
            if (!Number.isFinite(hours) || hours < 0 || hours >= 24)
                return '';
            const minutes = Math.round(hours * 60) % 1440;
            return new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        }
        get nightHighlight() {
            return this.nightEnabled && this.nightActive !== false &&
                this.colorState('DisabledUntilTomorrow') !== true;
        }
        get hasNotifications() { return CC.hasKey(this.notifications, 'display-notifications'); }
        get dnd() { return this.hasNotifications && !this.notifications.get_boolean('display-notifications'); }
        get hasNightLight() { return CC.hasKey(this.color, 'night-light-enabled'); }
        get canToggleNotifications() { return this.scope.alive && this.hasNotifications && this.notifications.is_writable('display-notifications'); }
        get canToggleNightLight() { return this.scope.alive && this.hasNightLight && this.color.is_writable('night-light-enabled'); }
        get nightEnabled() { return this.hasNightLight && this.color.get_boolean('night-light-enabled'); }
        restricted(key) { return CC.hasKey(this.lockdown, key) && this.lockdown.get_boolean(key); }
        get asksAwayMessage() {
            return CC.hasKey(this.screensaver, 'ask-for-away-message') && this.screensaver.get_boolean('ask-for-away-message');
        }
        /** The locker chosen in Cinnamon's settings: null without one, empty when it cannot be read. */
        get customLocker() {
            const command = CC.hasKey(this.screensaver, 'custom-screensaver-command') ?
                this.screensaver.get_string('custom-screensaver-command').trim() : '';
            if (!command)
                return null;
            try {
                const [ok, argv] = CC.GLib.shell_parse_argv(command);
                return ok ? argv.map(String) : [];
            }
            catch (_error) {
                return [];
            }
        }
        /** Cinnamon 6.8+ locks by itself, on Wayland too, and applies the away message and the custom locker. */
        get lockController() {
            const controller = CC.Main.screensaverController;
            return typeof controller?.lockScreen === 'function' ? controller : null;
        }
        get canLock() {
            if (!this.scope.alive || this.restricted('disable-lock-screen'))
                return false;
            if (this.lockController)
                return true;
            const away = this.asksAwayMessage, custom = this.customLocker, owner = CC.proxyOwner(this.screenSaverProxy);
            // Cinnamon's helper/activation wrapper rejects Wayland; an existing compatible service can still work.
            if (CC.GLib.getenv('XDG_SESSION_TYPE') === 'wayland' && (away || custom || !owner))
                return false;
            if (custom && !away)
                return custom.length > 0;
            return Boolean(owner || this.screenSaverActivatable) && (!away || Boolean(CC.optionalTool('cinnamon-screensaver-lock-dialog')));
        }
        get canLogout() { return this.scope.alive && !this.restricted('disable-log-out') && Boolean(CC.proxyOwner(this.sessionProxy)); }
        get canPowerDialog() { return this.scope.alive && Boolean(CC.proxyOwner(this.sessionProxy)); }
        get canRunCustomCommand() { return this.scope.alive && !this.restricted('disable-command-line'); }
        get canOpenUri() { return this.scope.alive && !this.restricted('disable-application-handlers'); }
        toggleDnd() {
            if (!this.scope.alive || !this.canToggleNotifications)
                return;
            this.clearError();
            try {
                if (!this.notifications.set_boolean('display-notifications', this.dnd))
                    throw new Error('Not writable');
            }
            catch (error) {
                this.fail('notification setting', error);
            }
        }
        toggleNightLight() {
            if (!this.scope.alive || !this.canToggleNightLight)
                return;
            this.clearError();
            try {
                if (!this.color.set_boolean('night-light-enabled', !this.nightEnabled))
                    throw new Error('Not writable');
            }
            catch (error) {
                this.fail('night light setting', error);
            }
        }
        lock() {
            if (this.busy || !this.canLock || !this.begin('screen lock'))
                return;
            const controller = this.lockController, helper = this.asksAwayMessage ? ['cinnamon-screensaver-lock-dialog'] : this.customLocker;
            if (controller) {
                let failure = null;
                try {
                    controller.lockScreen(true);
                }
                catch (error) {
                    failure = error;
                }
                this.end('screen lock', failure);
                return;
            }
            if (helper) {
                let failure = null;
                CC.launch(helper, error => { failure = error; });
                this.end('screen lock', failure);
                return;
            }
            // The proxy's own LockRemote() refuses to start a service that is not running yet; a call by name starts it.
            const proxy = this.screenSaverProxy;
            CC.dbusCall(CC.Gio.DBus.session, CC.proxyOwner(proxy) || proxy.g_name, proxy.g_object_path, proxy.g_interface_name, 'Lock', new CC.GLib.Variant('(s)', ['']), this.scope, (_result, error) => this.end('screen lock', error));
        }
        logout() {
            if (this.busy || !this.canLogout || !this.begin('session logout'))
                return;
            // Mode 0 retains confirmation.
            this.callSession('Logout', new CC.GLib.Variant('(u)', [0]), 'session logout');
        }
        powerDialog() {
            if (this.busy || !this.canPowerDialog || !this.begin('power dialog'))
                return;
            this.callSession('Shutdown', null, 'power dialog');
        }
        /** Sent to the session manager that is running now, never to one started by the request. */
        callSession(method, args, action) {
            const proxy = this.sessionProxy;
            CC.dbusCall(CC.Gio.DBus.session, CC.proxyOwner(proxy), proxy.g_object_path, proxy.g_interface_name, method, args, this.scope, (_result, error) => this.end(action, error));
        }
        settings(module) {
            if (!this.scope.alive)
                return;
            this.clearError();
            CC.launch(module ? ['cinnamon-settings', module] : ['cinnamon-settings'], error => this.fail('open settings', error));
        }
        runCustom(row) {
            if (!this.scope.alive)
                return;
            // Errors name the button and a fixed reason; the command text never reaches logs or the UI.
            const fail = (problem, error) => {
                if (!this.scope.alive)
                    return;
                if (error !== undefined)
                    CC.report('custom shortcut', error);
                this.failAction(row.name + ': ' + customProblemText(problem));
            };
            if (row.app) {
                let info = null;
                try {
                    if (CC.isDesktopId(row.app))
                        info = CC.Gio.DesktopAppInfo.new(row.app);
                }
                catch (_error) {
                    info = null;
                }
                if (!info) {
                    fail('app-missing');
                    return;
                }
                this.clearError();
                try {
                    if (!info.launch([], global.create_app_launch_context?.() || null))
                        fail('failed');
                }
                catch (error) {
                    fail('failed', error);
                }
                return;
            }
            if (!this.canRunCustomCommand)
                return;
            let argv;
            try {
                if (typeof row.command !== 'string' || row.command.length > 4096 || row.command.includes('\0'))
                    throw new Error('Invalid command');
                const [ok, parsed] = CC.GLib.shell_parse_argv(row.command);
                if (!ok || !parsed.length)
                    throw new Error('Invalid command');
                argv = parsed;
            }
            catch (error) {
                fail('invalid', error);
                return;
            }
            const home = CC.GLib.get_home_dir();
            const checked = CC.checkCustomArgv(argv, home);
            if ('problem' in checked) {
                fail(checked.problem);
                return;
            }
            const program = this.resolveProgram(checked.argv[0]);
            if (typeof program !== 'string') {
                fail(program.problem);
                return;
            }
            this.clearError();
            try {
                // FILE_AND_ARGV_ZERO: run exactly the file that was checked; argv[0] keeps the typed name.
                CC.GLib.spawn_async(home, [program, ...checked.argv], null, CC.GLib.SpawnFlags.FILE_AND_ARGV_ZERO |
                    CC.GLib.SpawnFlags.STDOUT_TO_DEV_NULL | CC.GLib.SpawnFlags.STDERR_TO_DEV_NULL, null);
            }
            catch (error) {
                fail('failed', error);
            }
        }
        resolveProgram(program) {
            if (!program.startsWith('/')) {
                // Same lookup a terminal does; PATH belongs to the user's session.
                const found = CC.GLib.find_program_in_path(program);
                return typeof found === 'string' && found.startsWith('/') ? found : { problem: 'missing' };
            }
            // A full path the user typed: it must be an executable file that only this user or
            // root can replace, in a folder that others cannot write to (unless sticky, like /tmp).
            const me = CC.Gio.Credentials.new().get_unix_user();
            const safe = (info, folder) => {
                const mode = info.get_attribute_uint32('unix::mode'), uid = info.get_attribute_uint32('unix::uid');
                if (uid !== me && uid !== 0)
                    return false;
                return (mode & 0o022) === 0 || (folder && (mode & 0o1000) !== 0);
            };
            // Follow symlinks by hand (at most 8 hops) so the folder of every hop is checked too,
            // not only the folder of the name the user typed.
            const folders = [];
            let path = program, info;
            try {
                for (let hop = 0;; hop++) {
                    if (hop > 8)
                        return { problem: 'missing' };
                    const file = CC.Gio.File.new_for_path(path);
                    const link = file.query_info('standard::is-symlink,standard::symlink-target', CC.Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                    folders.push(file.get_parent());
                    if (!link.get_is_symlink())
                        break;
                    const target = link.get_symlink_target();
                    path = target.startsWith('/') ? target : file.get_parent().get_path() + '/' + target;
                }
                info = CC.Gio.File.new_for_path(path).query_info('standard::type,unix::mode,unix::uid,access::can-execute', CC.Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            }
            catch (_error) {
                return { problem: 'missing' };
            }
            if (info.get_file_type() !== CC.Gio.FileType.REGULAR || !info.get_attribute_boolean('access::can-execute'))
                return { problem: 'not-executable' };
            try {
                if (!safe(info, false))
                    return { problem: 'unsafe' };
                for (const folder of folders)
                    if (!safe(folder.query_info('unix::mode,unix::uid', CC.Gio.FileQueryInfoFlags.NONE, null), true))
                        return { problem: 'unsafe' };
            }
            catch (_error) {
                return { problem: 'unsafe' };
            }
            return program;
        }
        advancedNetwork(device, ap) {
            if (!this.scope.alive || !device)
                return;
            if (ap && CC.optionalTool('cinnamon-control-center')) {
                this.clearError();
                try {
                    CC.launch(['cinnamon-control-center', 'network', 'connect-8021x-wifi', CC.nmDevicePath(device), ap.get_path()], error => this.fail('advanced network configuration', error));
                }
                catch (error) {
                    this.fail('advanced network configuration', error);
                }
            }
            else {
                // No AP object (or missing cinnamon-control-center): open general network settings.
                this.settings('network');
            }
        }
        bluetoothManager() {
            if (!this.scope.alive)
                return;
            this.clearError();
            if (CC.GLib.find_program_in_path('blueman-manager'))
                CC.launch(['blueman-manager'], error => this.fail('Bluetooth pairing manager', error));
            else
                this.settings('bluetooth');
        }
        /** The editor lists, changes and deletes every saved connection; Cinnamon's network settings do not. */
        connectionEditor() {
            if (!this.scope.alive)
                return;
            if (!CC.optionalTool('nm-connection-editor')) {
                this.settings('network');
                return;
            }
            this.clearError();
            CC.launch(['nm-connection-editor'], error => this.fail('open settings', error));
        }
        networkLogin(uri) {
            if (!this.canOpenUri)
                return;
            if (!/^https?:\/\/[^\s\x00-\x1f]+$/i.test(uri)) {
                this.settings('network');
                return;
            }
            this.clearError();
            try {
                CC.Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context?.() || null);
            }
            catch (error) {
                this.fail('open settings', error);
            }
        }
    }
    CC.DesktopService = DesktopService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Outputs that cannot carry an analog signal themselves (modesetting, amdgpu and nvidia names). */
    const DIGITAL_PORT = /^(DP|DisplayPort|HDMI)\b/i;
    const displayProperty = (properties, key) => {
        const value = properties?.[key];
        return value?.deep_unpack?.() ?? value;
    };
    /** The identity Muffin gives a screen with this EDID, and whether it receives an analog signal. */
    function readEdid(bytes) {
        if (!(bytes?.length >= 128) || ![0, 255, 255, 255, 255, 255, 255, 0].every((byte, index) => bytes[index] === byte))
            return null;
        const text = (tag) => {
            for (let at = 54; at <= 108; at += 18) {
                if (bytes[at] || bytes[at + 1] || bytes[at + 3] !== tag)
                    continue;
                const codes = [...bytes.slice(at + 5, at + 18)], end = codes.findIndex(code => code === 0x0a || code === 0);
                return String.fromCharCode(...(end < 0 ? codes : codes.slice(0, end)));
            }
            return '';
        };
        const hex = (from, count) => '0x' + [...bytes.slice(from, from + count)].reverse()
            .map(byte => byte.toString(16).padStart(2, '0')).join('');
        const vendor = bytes[8] << 8 | bytes[9];
        return { identity: [String.fromCharCode(...[10, 5, 0].map(shift => 64 + (vendor >> shift & 31))),
                text(0xfc) || hex(10, 2), text(0xff) || hex(12, 4)].join(':'), analog: !(bytes[20] & 0x80) };
    }
    /** Physical displays come from Muffin, independently of DDC brightness support. */
    class DisplaysService extends CC.Service {
        constructor() {
            super();
            this.listRefresh = new CC.RefreshStatus(() => this.changed());
            this.manager = null;
            this.proxy = null;
            this.bindings = null;
            this.generation = 0;
            this.unread = false;
            this.monitors = [];
            this.mode = null;
            /** Screens receiving an analog signal, by identity; kept between reads so that a name does not flash. */
            this.analog = new Set();
            try {
                this.manager = imports.gi.Meta?.MonitorManager?.get?.();
                if (!this.manager)
                    return;
                this.scope.connect(this.manager, 'monitors-changed', () => this.refresh());
                this.bindings = CC.readSettings('org.cinnamon.desktop.keybindings.wm');
                if (this.bindings)
                    this.scope.connect(this.bindings, 'changed::switch-monitor', () => this.changed());
                CC.Gio.DBusProxy.new_for_bus(CC.Gio.BusType.SESSION, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, 'org.cinnamon.Muffin.DisplayConfig', '/org/cinnamon/Muffin/DisplayConfig', 'org.cinnamon.Muffin.DisplayConfig', this.scope.cancellable, (_source, result) => {
                    let proxy;
                    try {
                        proxy = CC.Gio.DBusProxy.new_for_bus_finish(result);
                    }
                    catch (_error) {
                        return;
                    }
                    if (!this.scope.alive)
                        return;
                    this.proxy = proxy;
                    this.scope.connect(proxy, 'notify::g-name-owner', () => this.refresh());
                    this.refresh();
                });
            }
            catch (error) {
                CC.report('optional display integration', error);
            }
        }
        get available() { return Boolean(this.manager) && CC.optionalTool('cinnamon-settings'); }
        /** The name Cinnamon shows for a DDC/CI monitor, matched by EDID identity; '' when unknown. */
        nameFor(identity) {
            const key = (identity || '').trim();
            return key ? this.monitors.find(monitor => monitor.identity === key)?.name || '' : '';
        }
        get shortcut() {
            try {
                if (!CC.hasKey(this.bindings, 'switch-monitor'))
                    return '';
                const key = this.bindings.get_strv('switch-monitor').find((key) => typeof key === 'string' && key && !key.startsWith('XF86'));
                if (!key)
                    return '';
                const Gtk = imports.gi.Gtk, [code, modifiers] = Gtk.accelerator_parse(key);
                return CC.cleanLabel(code ? Gtk.accelerator_get_label(code, modifiers) : key);
            }
            catch (_error) {
                return '';
            }
        }
        value(mode) {
            const values = imports.gi.Meta?.MonitorSwitchConfigType;
            return values?.[{ builtin: 'BUILTIN', mirror: 'ALL_MIRROR', extend: 'ALL_LINEAR', external: 'EXTERNAL' }[mode]];
        }
        get choices() {
            if (!this.ready || !CC.proxyOwner(this.proxy) || typeof this.manager?.switch_config !== 'function' ||
                typeof this.manager?.get_switch_config !== 'function' || !this.manager?.can_switch_config?.())
                return [];
            const builtin = this.monitors.some(m => m.builtin), external = this.monitors.some(m => !m.builtin);
            const mirror = this.monitors.length > 1 && this.monitors[0].sizes.some(size => this.monitors.every(m => m.sizes.includes(size)));
            return [
                { mode: 'builtin', name: CC._('Built-in display only'), detail: CC._('Use only the notebook screen.'), supported: builtin && external },
                { mode: 'external', name: CC._('External displays only'), detail: CC._('Use only the connected external displays.'), supported: builtin && external },
                { mode: 'extend', name: CC._('Extend'), detail: CC._('Use all displays as one workspace.'), supported: this.monitors.length > 1 },
                { mode: 'mirror', name: CC._('Mirror'), detail: CC._('Show the same content on all displays.'), supported: mirror }
            ]
                .filter(choice => choice.supported && Number.isInteger(this.value(choice.mode)))
                .map(choice => ({ ...choice, active: choice.mode === this.mode }));
        }
        get summary() {
            return this.mode === 'mirror' ? CC._('Mirror') : this.mode === 'extend' ? CC._('Extend') :
                this.mode === 'builtin' ? CC._('Built-in display only') : this.mode === 'external' ? CC._('External displays only') :
                    this.monitors.length ? CC.plural('%d monitor', '%d monitors', this.monitors.length) : CC._('Display settings');
        }
        /** Read again only if the last reading failed, for example while the PC was waking up. */
        retry() { if (this.unread)
            this.refresh(); }
        refresh(manual = false) {
            if (!this.scope.alive || (manual && !this.listRefresh.start()))
                return;
            const generation = ++this.generation, owner = CC.proxyOwner(this.proxy);
            if (!owner) {
                this.ready = false;
                this.monitors = [];
                this.mode = null;
                if (this.listRefresh.phase === 'running') {
                    const error = new Error();
                    error.name = 'ServiceUnknown';
                    this.listRefresh.finish(error);
                }
                this.changed();
                return;
            }
            CC.dbusCall(CC.Gio.DBus.session, owner, '/org/cinnamon/Muffin/DisplayConfig', 'org.cinnamon.Muffin.DisplayConfig', 'GetCurrentState', null, this.scope, (state, error) => {
                if (generation !== this.generation || CC.proxyOwner(this.proxy) !== owner)
                    return;
                this.ready = false;
                this.monitors = [];
                this.mode = null;
                this.unread = Boolean(error);
                let failure = error;
                if (!failure) {
                    try {
                        this.readState(state);
                        this.ready = true;
                    }
                    catch (invalid) {
                        failure = invalid;
                        CC.report('display state', invalid);
                        this.monitors = [];
                    }
                }
                if (this.listRefresh.phase === 'running')
                    this.listRefresh.finish(failure);
                this.namePorts();
                this.changed();
                if (this.ready)
                    this.readPlugs(generation);
            }, 5000);
        }
        namePorts() {
            for (const monitor of this.monitors)
                monitor.port =
                    DIGITAL_PORT.test(monitor.connector) && this.analog.has(monitor.identity) ? 'VGA' : monitor.connector;
        }
        /** Many desktop boards feed their VGA plug from a DisplayPort signal, and the driver only reports the latter. */
        readPlugs(generation) {
            if (!this.monitors.some(monitor => !monitor.builtin && DIGITAL_PORT.test(monitor.connector)))
                return;
            const folder = CC.Gio.File.new_for_path('/sys/class/drm'), files = [], cancellable = this.scope.cancellable;
            const next = (rows) => rows.next_files_async(64, CC.GLib.PRIORITY_DEFAULT, cancellable, (_rows, result) => {
                if (!this.scope.alive || generation !== this.generation)
                    return;
                let found;
                try {
                    found = rows.next_files_finish(result);
                }
                catch (_error) {
                    return;
                }
                for (const row of found)
                    if (/^card\d+-/.test(row.get_name()))
                        files.push(folder.get_child(row.get_name()).get_child('edid'));
                if (found.length)
                    next(rows);
                else
                    this.readEdids(files, generation);
            });
            folder.enumerate_children_async('standard::name', CC.Gio.FileQueryInfoFlags.NONE, CC.GLib.PRIORITY_DEFAULT, cancellable, (_folder, result) => {
                if (!this.scope.alive)
                    return;
                // A system without this folder keeps the driver's names.
                try {
                    next(folder.enumerate_children_finish(result));
                }
                catch (_error) {
                    return;
                }
            });
        }
        readEdids(files, generation) {
            const inputs = new Map();
            let pending = files.length;
            // Not read at once: the kernel can hold these files while it probes the outputs.
            for (const file of files)
                file.load_contents_async(this.scope.cancellable, (_file, result) => {
                    if (!this.scope.alive)
                        return;
                    try {
                        const edid = readEdid(file.load_contents_finish(result)[1]);
                        if (edid)
                            inputs.set(edid.identity, [...(inputs.get(edid.identity) || []), edid.analog]);
                    }
                    catch (_error) { /* An output without this file keeps the driver's name. */ }
                    if (--pending || generation !== this.generation)
                        return;
                    this.analog = new Set([...inputs].filter(([, analog]) => analog.every(Boolean)).map(([identity]) => identity));
                    const before = this.monitors.map(monitor => monitor.port).join();
                    this.namePorts();
                    if (this.monitors.map(monitor => monitor.port).join() !== before)
                        this.changed();
                });
        }
        readState(state) {
            if (!Array.isArray(state) || !Array.isArray(state[1]) || !Array.isArray(state[2]))
                throw new Error('InvalidDisplayState');
            const logical = state[2];
            for (const monitor of state[1]) {
                const [spec, modes, properties] = monitor;
                if (!Array.isArray(spec) || typeof spec[0] !== 'string' || !Array.isArray(modes))
                    throw new Error('InvalidDisplayState');
                const group = logical.find(row => Array.isArray(row[5]) && row[5].some((candidate) => Array.isArray(candidate) && candidate.length === spec.length && candidate.every((part, index) => part === spec[index])));
                const current = modes.find((mode) => displayProperty(mode?.[6], 'is-current') === true);
                const dimensions = current && Number.isFinite(current[1]) && Number.isFinite(current[2]) ? current[1] + ' × ' + current[2] : '';
                const rate = current && Number.isFinite(current[3]) ? current[3].toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' Hz' : '';
                const scale = group && Number.isFinite(group[2]) && group[2] > 0 ? CC._('Scale') + ' ' + Math.round(group[2] * 100) + '%' : '';
                this.monitors.push({ connector: CC.cleanLabel(spec[0]), port: '', name: CC.cleanLabel(displayProperty(properties, 'display-name') || spec[0]),
                    identity: spec.slice(1, 4).every((part) => typeof part === 'string') ? spec.slice(1, 4).join(':') : '',
                    builtin: displayProperty(properties, 'is-builtin') === true, active: Boolean(group),
                    primary: group?.[4] === true && group[5].length === 1,
                    detail: group ? [dimensions, rate, scale].filter(Boolean).join(' · ') : CC._('Inactive'),
                    sizes: modes.filter((mode) => Array.isArray(mode) && Number.isInteger(mode[1]) && mode[1] > 0 &&
                        Number.isInteger(mode[2]) && mode[2] > 0).map((mode) => mode[1] + 'x' + mode[2]) });
            }
            this.monitors.sort((a, b) => Number(b.primary) - Number(a.primary) || Number(b.active) - Number(a.active) ||
                Number(b.builtin) - Number(a.builtin) || a.connector.localeCompare(b.connector));
            const active = this.monitors.filter(m => m.active);
            const external = this.monitors.filter(m => !m.builtin);
            this.mode = active.length && this.monitors.some(m => m.builtin) && active.length === external.length &&
                active.every(m => !m.builtin) ? 'external' :
                active.length === this.monitors.length && logical.length === 1 && active.length > 1 ? 'mirror' :
                    active.length === this.monitors.length && logical.length === active.length && active.length > 1 ? 'extend' :
                        active.length === 1 && active[0].builtin ? 'builtin' : null;
        }
        select(mode) {
            if (!this.scope.alive || !this.choices.some(choice => choice.mode === mode && !choice.active))
                return;
            const value = this.value(mode);
            if (!this.begin('display configuration'))
                return;
            try {
                // Reuse Cinnamon's temporary projection modes; persistent layouts stay in native settings.
                this.manager.switch_config(value);
                if (this.manager.get_switch_config() !== value)
                    throw new Error('DisplayModeNotApplied');
                this.end('display configuration');
            }
            catch (error) {
                this.end('display configuration', error);
            }
            this.refresh();
        }
    }
    CC.DisplaysService = DisplaysService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    class BacklightService extends CC.Service {
        constructor(iface = 'org.cinnamon.SettingsDaemon.Power.Screen', minimum = 1) {
            super();
            this.iface = iface;
            this.minimum = minimum;
            this.screen = null;
            this.screenScope = new CC.Scope();
            this.endpoint = null;
            this.desiredTarget = null;
            this.brightnessAvailable = false;
            this.brightness = 0;
            this.desired = null;
            this.steps = 0;
            this.writeId = 0;
            this.writing = false;
            this.readSerial = 0;
            this.writeSerial = 0;
            /** The last percentage this applet set, while the hardware still holds it. */
            this.written = -1;
            this.scope.add(() => this.screenScope.destroy());
            try {
                imports.misc.interfaces.getDBusProxyAsync(iface, (proxy, error) => {
                    if (!this.scope.alive)
                        return;
                    if (error) {
                        CC.report('optional power service', error);
                        return;
                    }
                    this.ready = true;
                    this.screen = proxy;
                    this.scope.connect(proxy, 'g-signal', (_p, _sender, signal) => {
                        if (signal === 'Changed' && !this.writing && this.desired === null && !this.steps)
                            this.readBrightness();
                    });
                    this.scope.connect(proxy, 'notify::g-name-owner', () => {
                        this.screenScope.destroy();
                        this.screenScope = new CC.Scope();
                        this.endpoint = null;
                        this.desiredTarget = null;
                        this.writeSerial++;
                        this.writing = false;
                        this.desired = null;
                        this.steps = 0;
                        this.scope.cancel(this.writeId);
                        this.writeId = 0;
                        this.readBrightness();
                    });
                    this.readBrightness();
                });
            }
            catch (error) {
                CC.report('optional power service', error);
            }
        }
        get brightnessTarget() {
            const owner = CC.proxyOwner(this.screen);
            if (!owner)
                return this.endpoint = null;
            if (!this.endpoint || this.endpoint.proxy !== this.screen || this.endpoint.owner !== owner)
                this.endpoint = { proxy: this.screen, owner };
            return this.endpoint;
        }
        createProxy(bus, name, path, iface, ready, scope = this.scope) {
            try {
                CC.Gio.DBusProxy.new_for_bus(bus, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, name, path, iface, scope.cancellable, (_obj, result) => {
                    let proxy;
                    try {
                        proxy = CC.Gio.DBusProxy.new_for_bus_finish(result);
                    }
                    catch (error) {
                        if (scope.alive)
                            CC.report('optional power service', error);
                        return;
                    }
                    if (scope.alive) {
                        this.ready = true;
                        ready(proxy);
                    }
                });
            }
            catch (error) {
                CC.report('optional power service', error);
            }
        }
        readBrightness(notifyOnlyOnChange = false) {
            const serial = ++this.readSerial;
            if (!this.screen?.g_name_owner) {
                const available = this.brightnessAvailable;
                this.brightnessAvailable = false;
                if (!notifyOnlyOnChange || available)
                    this.changed();
                return;
            }
            this.call('GetPercentage', null, (result, error) => {
                if (serial !== this.readSerial)
                    return;
                const available = this.brightnessAvailable, brightness = this.brightness;
                // No backlight is a normal condition on desktops, not an alert.
                this.brightnessAvailable = !error && Number.isFinite(result?.[0]) && result[0] >= 0 && result[0] <= 100;
                if (this.brightnessAvailable && !this.writing && this.desired === null && !this.steps) {
                    // The daemon rounds down when reading: most values come back one lower than they were set.
                    if (result[0] !== this.written && result[0] !== this.written - 1)
                        this.written = -1;
                    this.brightness = (this.written >= 0 ? this.written : result[0]) / 100;
                }
                if (!notifyOnlyOnChange || available !== this.brightnessAvailable || brightness !== this.brightness)
                    this.changed();
            });
        }
        call(method, args, callback) {
            const target = this.brightnessTarget;
            if (!target) {
                const error = new Error();
                error.name = 'ServiceUnknown';
                callback(null, error);
                return;
            }
            CC.dbusCall(CC.Gio.DBus.session, target.owner, '/org/cinnamon/SettingsDaemon/Power', this.iface, method, args, this.screenScope, (result, error) => {
                if (target === this.brightnessTarget)
                    callback(result, error);
            }, 5000);
        }
        setBrightness(value, target) {
            if (!this.brightnessAvailable || !Number.isFinite(value) ||
                (target !== undefined && target !== this.brightnessTarget))
                return;
            this.readSerial++;
            this.desiredTarget = this.brightnessTarget;
            this.desired = Math.round(CC.clamp(value, this.minimum / 100, 1) * 100);
            this.steps = 0;
            this.scheduleWrite();
        }
        stepBrightness(up, target) {
            if (!this.brightnessAvailable || (target !== undefined && target !== this.brightnessTarget))
                return;
            this.readSerial++;
            this.desired = null;
            this.desiredTarget = this.brightnessTarget;
            this.steps = CC.clamp(this.steps + (up ? 1 : -1), -100, 100);
            this.scheduleWrite();
        }
        scheduleWrite() {
            if (!this.writeId && !this.writing)
                this.writeId = this.scope.later(90, () => { this.writeId = 0; this.flushBrightness(); });
        }
        flushBrightness() {
            if (this.writing || (this.desired === null && !this.steps))
                return;
            if (!this.brightnessAvailable || !this.screen?.g_name_owner || this.desiredTarget !== this.brightnessTarget) {
                this.desired = null;
                this.steps = 0;
                return;
            }
            const value = this.desired;
            const method = value !== null ? 'SetPercentage' : this.steps > 0 ? 'StepUp' : 'StepDown';
            if (value === null)
                this.steps -= this.steps > 0 ? 1 : -1;
            this.desired = null;
            this.writing = true;
            this.error = '';
            const serial = ++this.writeSerial;
            this.call(method, value === null ? null : new CC.GLib.Variant('(u)', [value]), (result, error) => {
                if (serial !== this.writeSerial)
                    return;
                this.writing = false;
                if (error) {
                    this.desired = null;
                    this.steps = 0;
                    this.fail('brightness change', error);
                }
                else if (Number.isFinite(result?.[0]))
                    this.brightness = CC.clamp(result[0] / 100);
                if (!error)
                    this.written = value !== null && result?.[0] === value ? value : -1;
                this.changed();
                if (this.desired !== null || this.steps)
                    this.flushBrightness();
                // Reconcile hardware keys and other clients whose Changed signal arrived during the write.
                else
                    this.readBrightness();
            });
        }
        destroy() { super.destroy(); this.screen = null; }
    }
    class KeyboardBacklightService extends CC.Service {
        constructor() {
            super();
            this.proxy = null;
            this.endpoint = null;
            this.desiredTarget = null;
            this.maximum = 0;
            this.level = 0;
            this.readSerial = 0;
            this.writeSerial = 0;
            this.writing = false;
            this.target = null;
            this.root = null;
            this.path = '/org/freedesktop/UPower/KbdBacklight';
            this.paths = [];
            this.discoverySerial = 0;
            this.deviceScope = new CC.Scope();
            this.remembered = new Map();
            this.desired = null;
            this.writeId = 0;
            this.confirmId = 0;
            this.confirmations = 0;
            try {
                CC.Gio.DBusProxy.new_for_bus(CC.Gio.BusType.SYSTEM, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, 'org.freedesktop.UPower', '/org/freedesktop/UPower', 'org.freedesktop.UPower', this.scope.cancellable, (_source, result) => {
                    let proxy;
                    try {
                        proxy = CC.Gio.DBusProxy.new_for_bus_finish(result);
                    }
                    catch (_error) {
                        return;
                    }
                    if (!this.scope.alive)
                        return;
                    this.root = proxy;
                    this.scope.connect(proxy, 'notify::g-name-owner', () => {
                        this.remembered.clear();
                        this.reset();
                        this.refreshDevices();
                    });
                    this.scope.connect(proxy, 'g-signal', (_p, _sender, signal, args) => {
                        if (signal === 'DeviceRemoved') {
                            const path = args?.deep_unpack?.()?.[0];
                            this.remembered.delete(path);
                            this.paths = this.paths.filter(p => p !== path);
                            if (path === this.path)
                                this.reset();
                        }
                        if (signal === 'DeviceAdded' || signal === 'DeviceRemoved')
                            this.refreshDevices();
                    });
                    this.refreshDevices();
                });
            }
            catch (_error) { /* Keyboard backlight is optional. */ }
        }
        reset() {
            this.readSerial++;
            this.writeSerial++;
            this.deviceScope.destroy();
            this.deviceScope = new CC.Scope();
            this.scope.cancel(this.writeId);
            this.writeId = 0;
            this.desired = null;
            this.scope.cancel(this.confirmId);
            this.confirmId = 0;
            this.writing = false;
            this.maximum = 0;
            this.ready = false;
            this.proxy = null;
            this.endpoint = null;
            this.desiredTarget = null;
            if (this.target !== null) {
                const error = new Error();
                error.name = 'ServiceUnknown';
                this.finish(error);
            }
            this.changed();
        }
        refreshDevices() {
            const serial = ++this.discoverySerial, owner = this.root?.g_name_owner;
            if (!owner) {
                this.paths = [];
                this.reset();
                return;
            }
            CC.dbusCall(CC.Gio.DBus.system, owner, '/org/freedesktop/UPower', 'org.freedesktop.UPower', 'EnumerateKbdBacklights', null, this.scope, (result, error) => {
                if (serial !== this.discoverySerial)
                    return;
                if (error && !/(?:^|\.)(?:UnknownMethod|UnknownInterface)$/.test(CC.errorName(error)))
                    return;
                const raw = error ? ['/org/freedesktop/UPower/KbdBacklight'] : result?.[0];
                if (!Array.isArray(raw))
                    return;
                const paths = [...new Set(raw.filter((p) => typeof p === 'string' &&
                        /^\/org\/freedesktop\/UPower\/KbdBacklight(?:\/[A-Za-z0-9_]+)?$/.test(p)))].sort().slice(0, 64);
                let pending = paths.length;
                const supported = new Set();
                const done = () => {
                    if (serial !== this.discoverySerial)
                        return;
                    this.paths = paths.filter(p => supported.has(p));
                    for (const p of this.remembered.keys())
                        if (!this.paths.includes(p))
                            this.remembered.delete(p);
                    if (!this.paths.length) {
                        this.reset();
                        return;
                    }
                    if (!this.proxy || !this.paths.includes(this.path))
                        this.selectDevice(this.paths[0]);
                    else
                        this.readBrightness();
                    this.changed();
                };
                if (!pending) {
                    done();
                    return;
                }
                for (const path of paths)
                    CC.dbusCall(CC.Gio.DBus.system, owner, path, 'org.freedesktop.UPower.KbdBacklight', 'GetMaxBrightness', null, this.scope, (value, failure) => {
                        if (serial !== this.discoverySerial)
                            return;
                        if (!failure && Number.isInteger(value?.[0]) && value[0] > 0 && value[0] <= 2147483647)
                            supported.add(path);
                        if (--pending === 0)
                            done();
                    }, 5000);
            }, 5000);
        }
        get devices() {
            return this.paths.map((path, i) => ({ path, name: CC._('Keyboard backlight') + ' ' + (i + 1), active: path === this.path }));
        }
        selectDevice(path) {
            if (!this.paths.includes(path) || (this.proxy && path === this.path))
                return;
            this.reset();
            this.path = path;
            const scope = this.deviceScope;
            try {
                CC.Gio.DBusProxy.new_for_bus(CC.Gio.BusType.SYSTEM, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, 'org.freedesktop.UPower', path, 'org.freedesktop.UPower.KbdBacklight', scope.cancellable, (_source, result) => {
                    let proxy;
                    try {
                        proxy = CC.Gio.DBusProxy.new_for_bus_finish(result);
                    }
                    catch (_error) {
                        return;
                    }
                    if (!this.scope.alive || !scope.alive)
                        return;
                    this.proxy = proxy;
                    scope.connect(proxy, 'g-signal', (_p, _sender, signal) => {
                        if (signal === 'BrightnessChanged' || signal === 'BrightnessChangedWithSource')
                            this.readBrightness();
                    });
                    scope.connect(proxy, 'notify::g-name-owner', () => {
                        this.reset();
                        this.refreshDevices();
                    });
                    this.readBrightness();
                });
            }
            catch (_error) { /* A device can disappear during enumeration. */ }
        }
        get brightnessAvailable() { return this.maximum > 0; }
        get brightnessTarget() {
            const owner = CC.proxyOwner(this.proxy);
            if (!owner)
                return this.endpoint = null;
            if (!this.endpoint || this.endpoint.proxy !== this.proxy || this.endpoint.owner !== owner)
                this.endpoint = { proxy: this.proxy, owner };
            return this.endpoint;
        }
        get maxLevel() { return this.maximum; }
        get brightness() { return this.maximum ? this.level / this.maximum : 0; }
        get on() { return this.brightnessAvailable && this.level > 0; }
        get levels() {
            if (!this.brightnessAvailable || this.maximum > KeyboardBacklightService.levelListMaximum)
                return [];
            return Array.from({ length: this.maximum + 1 }, (_v, value) => {
                return { value, name: Math.round(value / this.maximum * 100) + '%', active: value === this.level };
            });
        }
        call(method, args, callback) {
            const target = this.brightnessTarget;
            if (!target) {
                const error = new Error();
                error.name = 'ServiceUnknown';
                callback(null, error);
                return;
            }
            CC.dbusCall(CC.Gio.DBus.system, target.owner, this.path, 'org.freedesktop.UPower.KbdBacklight', method, args, this.deviceScope, (result, error) => {
                if (target === this.brightnessTarget)
                    callback(result, error);
            }, 5000);
        }
        readBrightness() {
            if (this.writing)
                return;
            const serial = ++this.readSerial;
            if (!this.proxy?.g_name_owner) {
                this.maximum = 0;
                this.changed();
                return;
            }
            const fail = (error) => {
                this.maximum = 0;
                this.ready = false;
                if (this.target !== null)
                    this.finish(error || new Error('InvalidBrightness'));
                this.changed();
            };
            this.call('GetMaxBrightness', null, (result, error) => {
                if (serial !== this.readSerial)
                    return;
                const maximum = result?.[0];
                if (error || !Number.isInteger(maximum) || maximum <= 0 || maximum > 2147483647) {
                    fail(error);
                    return;
                }
                this.call('GetBrightness', null, (current, failure) => {
                    if (serial !== this.readSerial)
                        return;
                    const level = current?.[0];
                    if (failure || !Number.isInteger(level) || level < 0 || level > maximum) {
                        fail(failure);
                        return;
                    }
                    this.maximum = maximum;
                    this.level = level;
                    this.ready = true;
                    if (level > 0)
                        this.remembered.set(this.path, level);
                    if (this.target !== null) {
                        if (level === this.target)
                            this.finish();
                        else if (this.confirmations >= 4)
                            this.finish(new Error('BrightnessNotApplied'));
                        else if (!this.confirmId)
                            this.confirmId = this.scope.later(150, () => {
                                this.confirmId = 0;
                                this.confirmations++;
                                this.readBrightness();
                            });
                    }
                    this.changed();
                });
            });
        }
        toggle(target) { this.setLevel(this.on ? 0 : Math.min(this.maximum, this.remembered.get(this.path) || 1), target); }
        setLevel(level, target) {
            if (!this.brightnessAvailable || !this.proxy?.g_name_owner || !Number.isInteger(level) ||
                level < 0 || level > this.maximum || level === this.level ||
                (target !== undefined && target !== this.brightnessTarget) || !this.begin('keyboard backlight'))
                return;
            this.readSerial++;
            this.target = level;
            this.writing = true;
            this.confirmations = 0;
            const serial = ++this.writeSerial;
            const done = (_result, error) => {
                if (serial !== this.writeSerial)
                    return;
                this.writing = false;
                if (error)
                    this.finish(error);
                else
                    this.readBrightness();
            };
            this.call('SetBrightness', new CC.GLib.Variant('(i)', [level]), done);
        }
        get brightnessLabel() { return this.on && this.brightness < .005 ? CC._('<1%') : CC.percent(this.brightness); }
        setBrightness(value, target) {
            if (!this.brightnessAvailable || !Number.isFinite(value) ||
                (target !== undefined && target !== this.brightnessTarget))
                return;
            this.desired = Math.round(CC.clamp(value) * this.maximum);
            this.desiredTarget = this.brightnessTarget;
            this.scope.cancel(this.writeId);
            this.writeId = this.scope.later(90, () => { this.writeId = 0; this.flushDesired(); });
        }
        flushDesired() {
            if (this.busy || this.desired === null)
                return;
            const level = this.desired;
            this.desired = null;
            this.setLevel(level, this.desiredTarget);
        }
        finish(error) {
            this.scope.cancel(this.confirmId);
            this.confirmId = 0;
            this.target = null;
            this.end('keyboard backlight', error);
            if (error)
                this.desired = null;
            else if (!this.writeId)
                this.flushDesired();
        }
        destroy() { this.discoverySerial++; this.deviceScope.destroy(); super.destroy(); this.proxy = this.root = null; }
    }
    /** Up to six choices (0..5) read well as a list; finer hardware gets a slider. */
    KeyboardBacklightService.levelListMaximum = 5;
    CC.KeyboardBacklightService = KeyboardBacklightService;
    class PowerService extends BacklightService {
        fail(context, error) {
            this.errorRevision++;
            super.fail(context, error);
        }
        constructor() {
            super();
            this.keyboard = new KeyboardBacklightService();
            this.battery = null;
            this.upower = null;
            this.devices = new Map();
            this.deviceSerial = 0;
            this.enumerating = false;
            this.removedDuringLoad = new Set();
            this.changingLimit = new Set();
            this.errorRevision = 0;
            let keyboardError = '', keyboardRevision = -1;
            this.scope.add(this.keyboard.subscribe(() => {
                const newError = this.keyboard.error;
                if (newError && newError !== keyboardError) {
                    // Keyboard backlight raised a new error; surface it on the parent service.
                    this.failAction(newError);
                    keyboardRevision = this.errorRevision;
                }
                else if (!newError && keyboardRevision >= 0 && keyboardRevision === this.errorRevision) {
                    // Keyboard error was cleared and no other error has replaced it since.
                    this.error = '';
                    keyboardRevision = -1;
                }
                keyboardError = newError;
                this.changed();
            }));
            this.createProxy(CC.Gio.BusType.SYSTEM, 'org.freedesktop.UPower', '/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device', proxy => {
                this.battery = proxy;
                this.scope.connect(proxy, 'g-properties-changed', () => this.changed());
                this.scope.connect(proxy, 'notify::g-name-owner', () => this.changed());
                this.changed();
            });
            this.createProxy(CC.Gio.BusType.SYSTEM, 'org.freedesktop.UPower', '/org/freedesktop/UPower', 'org.freedesktop.UPower', proxy => {
                this.upower = proxy;
                this.scope.connect(proxy, 'notify::g-name-owner', () => this.loadDevices());
                this.scope.connect(proxy, 'g-signal', (_p, _sender, signal, args) => {
                    const path = args?.deep_unpack?.()?.[0];
                    if (signal === 'DeviceAdded') {
                        this.removedDuringLoad.delete(path);
                        this.addDevice(path);
                    }
                    else if (signal === 'DeviceRemoved') {
                        if (this.enumerating)
                            this.removedDuringLoad.add(path);
                        this.removeDevice(path);
                    }
                });
                this.loadDevices();
            });
        }
        loadDevices() {
            const serial = ++this.deviceSerial;
            for (const path of this.devices.keys())
                this.removeDevice(path);
            this.enumerating = false;
            this.removedDuringLoad.clear();
            if (!this.upower?.g_name_owner)
                return;
            this.enumerating = true;
            CC.dbusCall(CC.Gio.DBus.system, this.upower.g_name_owner, '/org/freedesktop/UPower', 'org.freedesktop.UPower', 'EnumerateDevices', null, this.scope, (result, error) => {
                if (serial !== this.deviceSerial)
                    return;
                this.enumerating = false;
                if (!error && Array.isArray(result?.[0]))
                    for (const path of result[0])
                        if (!this.removedDuringLoad.has(path))
                            this.addDevice(path);
                this.removedDuringLoad.clear();
            });
        }
        addDevice(path) {
            if (typeof path !== 'string' || !/^\/org\/freedesktop\/UPower\/devices\/[A-Za-z0-9_]+$/.test(path) ||
                path.endsWith('/DisplayDevice') || this.devices.has(path) || !this.upower?.g_name_owner)
                return;
            const device = { proxy: null, scope: new CC.Scope(), revision: 0, thresholdRevision: 0, limitUnavailable: false };
            this.devices.set(path, device);
            this.createProxy(CC.Gio.BusType.SYSTEM, 'org.freedesktop.UPower', path, 'org.freedesktop.UPower.Device', proxy => {
                device.proxy = proxy;
                device.scope.connect(proxy, 'g-properties-changed', (_p, changed, invalidated) => {
                    device.revision++;
                    const values = changed?.deep_unpack?.() || {};
                    const has = (name) => Object.prototype.hasOwnProperty.call(values, name) || Boolean(invalidated?.includes(name));
                    if ((!changed && !invalidated) || ['ChargeThresholdEnabled', 'ChargeThresholdSupported', 'ChargeThresholdSettingsSupported'].some(has))
                        device.thresholdRevision++;
                    if (['ChargeThresholdSupported', 'ChargeThresholdSettingsSupported'].some(has))
                        device.limitUnavailable = false;
                    this.changed();
                });
                device.scope.connect(proxy, 'notify::g-name-owner', () => this.changed());
                this.changed();
            }, device.scope);
        }
        removeDevice(path) {
            this.devices.get(path)?.scope.destroy();
            this.devices.delete(path);
            if (this.changingLimit.delete(path))
                this.end('charge limit');
            this.changed();
        }
        get hasBattery() {
            return Boolean(this.battery?.g_name_owner && CC.cached(this.battery, 'IsPresent', false) &&
                [2, 3].includes(CC.cached(this.battery, 'Type', 0)));
        }
        percentage(proxy) {
            const value = CC.cached(proxy, 'Percentage', null);
            return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
        }
        get batteryPercent() { return this.percentage(this.battery) ?? 0; }
        get batteryPercentAvailable() {
            return CC.cached(this.battery, 'BatteryLevel', 1) === 1 && this.percentage(this.battery) !== null;
        }
        get charging() { return CC.cached(this.battery, 'State', 0) === 1; }
        chargeLimited(proxy) {
            const reached = (p) => {
                const percentage = this.percentage(p), end = CC.cached(p, 'ChargeEndThreshold', null);
                return Boolean(p?.g_name_owner && CC.cached(p, 'IsPresent', false) && CC.cached(p, 'State', 0) === 5 &&
                    CC.cached(p, 'ChargeThresholdEnabled', false) === true && percentage !== null &&
                    Number.isInteger(end) && end > 0 && end <= 100 && percentage >= end);
            };
            if (CC.cached(proxy, 'State', 0) !== 5)
                return false;
            if (reached(proxy))
                return true;
            if (proxy !== this.battery)
                return false;
            const supplies = [...this.devices.values()].map(device => device.proxy).filter(p => p?.g_name_owner && CC.cached(p, 'IsPresent', false) && CC.cached(p, 'PowerSupply', false) &&
                [2, 3].includes(CC.cached(p, 'Type', 0)));
            return supplies.length > 0 && supplies.every(reached);
        }
        deviceIcon(proxy) {
            const level = CC.cached(proxy, 'BatteryLevel', 1);
            if (level !== 1) {
                const icons = { 3: 'battery-low-symbolic', 4: 'battery-caution-symbolic',
                    6: 'battery-good-symbolic', 7: 'battery-full-symbolic', 8: 'battery-full-symbolic' };
                return icons[level] || 'battery-missing-symbolic';
            }
            const percentage = this.percentage(proxy);
            return percentage === null ? 'battery-missing-symbolic' :
                CC.batteryIcon(percentage, CC.cached(proxy, 'State', 0), this.chargeLimited(proxy));
        }
        get icon() { return this.deviceIcon(this.battery); }
        summary(proxy) {
            const state = CC.cached(proxy, 'State', 0), level = CC.cached(proxy, 'BatteryLevel', 1);
            const states = { 1: CC._('Charging'), 2: CC._('On battery'),
                3: CC._('Fully discharged'), 4: CC._('Fully charged'), 5: CC._('Not charging'), 6: CC._('Waiting to discharge') };
            const levels = { 3: CC._('Low battery'), 4: CC._('Critically low battery'),
                6: CC._('Battery good'), 7: CC._('Battery almost full'), 8: CC._('Battery full') };
            const percentage = this.percentage(proxy);
            const amount = level !== 1 ? (levels[level] || CC._('Battery level unavailable')) :
                percentage !== null ? Math.round(percentage) + '%' : CC._('Battery level unavailable');
            const parts = [amount, this.chargeLimited(proxy) ? CC._('Plugged in · charge limit reached') :
                    (states[state] || CC._('Battery status unavailable'))];
            const seconds = CC.cached(proxy, state === 1 ? 'TimeToFull' : 'TimeToEmpty', 0);
            if ([1, 2].includes(state) && Number.isFinite(seconds) && seconds >= 60) {
                const minutes = Math.round(seconds / 60), hours = Math.floor(minutes / 60);
                const time = hours ? (minutes % 60 ? CC._('%d h %d min').replace('%d', String(hours)).replace('%d', String(minutes % 60)) :
                    CC.plural('%d hour', '%d hours', hours)) : CC.plural('%d minute', '%d minutes', minutes);
                parts.push((state === 1 ? CC._('%s until fully charged') : CC._('%s remaining')).replace('%s', time));
            }
            const warning = CC.cached(proxy, 'WarningLevel', 0);
            if (warning >= 4)
                parts.push(CC._('Critically low battery'));
            else if (warning === 3)
                parts.push(CC._('Low battery'));
            return parts.join(' · ');
        }
        get batterySummary() { return this.hasBattery ? this.summary(this.battery) : ''; }
        get batteryRows() {
            const rows = [];
            const systemBatteries = [];
            if (this.hasBattery)
                rows.push({ key: 'summary', name: CC.cached(this.battery, 'Type', 0) === 3 ? CC._('UPS') : CC._('System battery'), detail: this.batterySummary,
                    icon: this.icon, percent: this.batteryPercentAvailable ? this.batteryPercent : null, limited: false, canLimit: false, busy: false });
            for (const [path, device] of this.devices) {
                const p = device.proxy, kind = CC.cached(p, 'Type', 0);
                if (!p?.g_name_owner || !CC.cached(p, 'IsPresent', false) || kind <= 1)
                    continue;
                const kinds = { 2: CC._('Battery'), 3: CC._('UPS'), 5: CC._('Mouse'), 6: CC._('Keyboard'),
                    8: CC._('Phone'), 10: CC._('Tablet'), 12: CC._('Game controller'), 17: CC._('Headset'), 19: CC._('Headphones') };
                const icons = { 5: 'input-mouse-symbolic', 6: 'input-keyboard-symbolic',
                    8: 'phone-symbolic', 10: 'input-tablet-symbolic', 12: 'input-gaming-symbolic',
                    17: 'audio-headset-symbolic', 19: 'audio-headphones-symbolic' };
                // Require advertised threshold/mode capabilities before offering a hardware write.
                const settings = CC.cached(p, 'ChargeThresholdSettingsSupported', 0);
                const supported = kind === 2 && CC.cached(p, 'PowerSupply', false) && CC.cached(p, 'ChargeThresholdSupported', false) === true &&
                    Number.isInteger(settings) && settings > 0 && settings <= 0xffffffff && (settings & 7) !== 0;
                const canLimit = supported && !device.limitUnavailable;
                const limited = CC.cached(p, 'ChargeThresholdEnabled', false) === true;
                let detail = this.summary(p);
                if (supported || limited)
                    detail += ' · ' + (limited ? CC._('Charge limit enabled') : CC._('Charge limit disabled'));
                const end = CC.cached(p, 'ChargeEndThreshold', 0);
                if (limited && Number.isFinite(end) && end > 0 && end <= 100)
                    detail += ' (' + Math.round(end) + '%)';
                if (device.limitUnavailable)
                    detail += ' · ' + CC._('Charge limit unavailable');
                rows.push({ key: path, name: CC.cleanLabel(CC.cached(p, 'Model', '')).trim() || kinds[kind] || CC._('Device battery'),
                    detail, icon: icons[kind] || this.deviceIcon(p),
                    percent: CC.cached(p, 'BatteryLevel', 1) === 1 ? this.percentage(p) : null,
                    limited, canLimit, busy: this.changingLimit.has(path) });
                if (kind === 2 && CC.cached(p, 'PowerSupply', false))
                    systemBatteries.push(rows[rows.length - 1]);
            }
            // UPower's composite DisplayDevice repeats a single laptop battery: show that battery once,
            // under the system name, keeping its own row for the charge-limit control.
            const summary = rows.findIndex(row => row.key === 'summary');
            if (summary >= 0 && systemBatteries.length === 1) {
                const battery = systemBatteries[0];
                if (battery.name !== CC._('Battery'))
                    battery.detail = battery.name + ' · ' + battery.detail;
                battery.name = rows[summary].name;
                rows.splice(summary, 1);
            }
            return rows.sort((a, b) => Number(b.key === 'summary') - Number(a.key === 'summary') || a.key.localeCompare(b.key));
        }
        setChargeLimit(path, enabled) {
            const device = this.devices.get(path);
            const row = this.batteryRows.find(r => r.key === path);
            if (!device || !row?.canLimit || row.limited === enabled || this.changingLimit.has(path))
                return;
            const key = 'charge limit';
            if (!this.begin(key))
                return;
            this.changingLimit.add(path);
            const owner = device.proxy.g_name_owner;
            const finish = (error) => { this.changingLimit.delete(path); this.end(key, error); };
            CC.dbusCall(CC.Gio.DBus.system, owner, path, 'org.freedesktop.UPower.Device', 'EnableChargeThreshold', new CC.GLib.Variant('(b)', [enabled]), device.scope, (_result, error) => {
                if (error) {
                    // Recheck after the device or daemon is replaced, without probing hardware writes.
                    if (CC.chargeLimitWriteFailed(error) || /(?:\.NotSupported|\.UnknownMethod)$/.test(CC.errorName(error)))
                        device.limitUnavailable = true;
                    finish(error);
                    return;
                }
                const thresholdRevision = device.thresholdRevision;
                CC.dbusCall(CC.Gio.DBus.system, owner, path, 'org.freedesktop.DBus.Properties', 'Get', new CC.GLib.Variant('(ss)', ['org.freedesktop.UPower.Device', 'ChargeThresholdEnabled']), device.scope, (result, failure) => {
                    if (failure) {
                        finish(failure);
                        return;
                    }
                    const value = result?.[0]?.deep_unpack?.() ?? result?.[0];
                    if (this.devices.get(path) !== device || device.proxy?.g_name_owner !== owner) {
                        const unavailable = new Error();
                        unavailable.name = 'NoSuchDevice';
                        finish(unavailable);
                        return;
                    }
                    if (value !== enabled || (thresholdRevision !== device.thresholdRevision && CC.cached(device.proxy, 'ChargeThresholdEnabled', false) !== enabled)) {
                        finish(new Error('ChargeLimitNotApplied'));
                        return;
                    }
                    if (thresholdRevision === device.thresholdRevision)
                        device.proxy.set_cached_property('ChargeThresholdEnabled', new CC.GLib.Variant('b', value));
                    finish();
                }, 5000);
            }, 8000);
        }
        clearError() { this.keyboard.clearError(); super.clearError(); }
        destroy() {
            for (const device of this.devices.values())
                device.scope.destroy();
            this.devices.clear();
            this.changingLimit.clear();
            this.keyboard.destroy();
            super.destroy();
            this.battery = null;
            this.upower = null;
        }
    }
    CC.PowerService = PowerService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    class PowerModeService extends CC.Service {
        constructor() {
            super();
            this.endpoints = [
                { name: 'org.freedesktop.UPower.PowerProfiles', path: '/org/freedesktop/UPower/PowerProfiles' },
                { name: 'net.hadess.PowerProfiles', path: '/net/hadess/PowerProfiles' }
            ].map(endpoint => ({ ...endpoint, proxy: null, owner: '', checked: false, supported: false, blocked: false, revision: 0, generation: 0 }));
            this.endpoint = null;
            this.profiles = [];
            // The quick toggle alternates Balanced with the last other profile, kept across restarts.
            this.lastProfile = CC.SessionState.get('power-mode-last') === 'performance' ? 'performance' : 'power-saver';
            this.target = null;
            this.writeTimeout = 0;
            this.writeSerial = 0;
            this.targetOwner = '';
            this.write = null;
            for (const endpoint of this.endpoints) {
                try {
                    CC.Gio.DBusProxy.new_for_bus(CC.Gio.BusType.SYSTEM, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, endpoint.name, endpoint.path, endpoint.name, this.scope.cancellable, (_source, result) => {
                        let proxy;
                        try {
                            proxy = CC.Gio.DBusProxy.new_for_bus_finish(result);
                        }
                        catch (_error) {
                            return;
                        }
                        if (!this.scope.alive)
                            return;
                        endpoint.proxy = proxy;
                        this.scope.connect(proxy, 'g-properties-changed', () => {
                            endpoint.revision++;
                            if (endpoint.blocked || !endpoint.supported)
                                endpoint.owner = '';
                            this.refresh();
                        });
                        this.scope.connect(proxy, 'notify::g-name-owner', () => this.refresh());
                        this.refresh();
                    });
                }
                catch (_error) { /* The daemon and system bus are optional. */ }
            }
        }
        refresh() {
            const previous = this.endpoint;
            for (const endpoint of this.endpoints) {
                const proxy = endpoint.proxy;
                const owner = CC.proxyOwner(proxy);
                if (owner === endpoint.owner)
                    continue;
                endpoint.owner = owner;
                endpoint.checked = false;
                endpoint.supported = false;
                endpoint.blocked = false;
                const generation = ++endpoint.generation;
                if (!owner)
                    continue;
                const revision = endpoint.revision;
                CC.dbusCall(CC.Gio.DBus.system, owner, endpoint.path, 'org.freedesktop.DBus.Properties', 'GetAll', new CC.GLib.Variant('(s)', [endpoint.name]), this.scope, (result, error) => {
                    if (endpoint.owner !== owner || endpoint.generation !== generation)
                        return;
                    endpoint.checked = true;
                    endpoint.blocked = Boolean(error && !/(?:^|\.)(?:UnknownMethod|UnknownInterface|UnknownObject)$/.test(CC.errorName(error)));
                    const properties = result?.[0], profiles = properties?.Profiles?.deep_unpack?.() ?? properties?.Profiles;
                    endpoint.supported = !error && Array.isArray(profiles);
                    if (!error && revision === endpoint.revision && properties && typeof properties === 'object')
                        for (const key of Object.keys(properties))
                            if (typeof properties[key]?.deep_unpack === 'function')
                                proxy.set_cached_property(key, properties[key]);
                    this.refresh();
                }, 5000);
            }
            this.endpoint = null;
            for (const endpoint of this.endpoints) {
                if (!endpoint.owner)
                    continue;
                // A denial or pending read cannot be treated as an absent API.
                if (!endpoint.checked || endpoint.blocked)
                    break;
                const profiles = CC.cached(endpoint.proxy, 'Profiles', []);
                if (endpoint.supported && Array.isArray(profiles) && profiles.some(p => ['power-saver', 'balanced', 'performance'].includes(p?.Profile?.deep_unpack?.() ?? p?.Profile) &&
                    (p?.Profile?.deep_unpack?.() ?? p?.Profile) === CC.cached(endpoint.proxy, 'ActiveProfile', ''))) {
                    this.endpoint = endpoint;
                    break;
                }
            }
            this.ready = this.endpoint !== null;
            const raw = CC.cached(this.endpoint?.proxy, 'Profiles', []);
            this.profiles = Array.isArray(raw)
                ? raw.map(p => p?.Profile?.deep_unpack?.() ?? p?.Profile)
                    .filter((p) => ['power-saver', 'balanced', 'performance'].includes(p))
                : [];
            if (this.active !== 'balanced' && this.profiles.includes(this.active) && this.lastProfile !== this.active) {
                this.lastProfile = this.active;
                CC.SessionState.set('power-mode-last', this.lastProfile);
            }
            if (this.target) {
                if (previous !== this.endpoint || this.endpoint?.owner !== this.targetOwner || !this.available || !this.profiles.includes(this.target)) {
                    const error = new Error();
                    error.name = 'ServiceUnknown';
                    this.finishProfile(error);
                }
                else if (this.active === this.target)
                    this.finishProfile();
            }
            this.changed();
        }
        get available() {
            return this.scope.alive && this.ready && this.profiles.length > 0 && Boolean(this.endpoint?.owner &&
                CC.proxyOwner(this.endpoint.proxy) === this.endpoint.owner);
        }
        get active() { return CC.cached(this.endpoint?.proxy, 'ActiveProfile', ''); }
        get isPerformance() { return this.active === 'performance'; }
        get isSaver() { return this.active === 'power-saver'; }
        get degradation() {
            // Several drivers may report reasons at once, separated by commas.
            const reasons = String(CC.cached(this.endpoint?.proxy, 'PerformanceDegraded', '') || '').split(',').map(r => r.trim()).filter(Boolean);
            if (!reasons.length)
                return '';
            const reason = reasons.length === 1 ? reasons[0] : '';
            if (reason === 'high-operating-temperature')
                return CC._('Performance limited by high temperature');
            if (reason === 'lap-detected')
                return CC._('Performance limited while the device is on your lap');
            return CC._('Performance is temporarily limited');
        }
        get holds() {
            const raw = CC.cached(this.endpoint?.proxy, 'ActiveProfileHolds', []);
            if (!Array.isArray(raw))
                return [];
            return raw.slice(0, 32).map((hold, index) => {
                const profile = hold?.Profile?.deep_unpack?.() ?? hold?.Profile;
                const id = CC.cleanLabel(hold?.ApplicationId?.deep_unpack?.() ?? hold?.ApplicationId ?? '').trim();
                const reason = CC.cleanLabel(hold?.Reason?.deep_unpack?.() ?? hold?.Reason ?? '').trim();
                if (!id || !['power-saver', 'performance'].includes(profile))
                    return null;
                let name = id;
                try {
                    name = CC.cleanLabel(CC.Gio.DesktopAppInfo.new(id.endsWith('.desktop') ? id : id + '.desktop')?.get_display_name() || id);
                }
                catch (_error) { /* The requesting application may no longer be installed. */ }
                return { key: 'hold-' + index, name,
                    detail: (profile === 'performance' ? CC._('Performance requested by this application') : CC._('Power saver requested by this application')) +
                        (reason ? ' · ' + reason : ''), icon: 'application-x-executable-symbolic' };
            }).filter((row) => row !== null);
        }
        get modes() {
            const choices = [
                { id: 'performance', name: CC._('Performance'), detail: CC._('Higher performance and power consumption'), icon: 'power-profile-performance-symbolic' },
                { id: 'balanced', name: CC._('Balanced'), detail: CC._('Balance performance and power consumption'), icon: 'power-profile-balanced-symbolic' },
                { id: 'power-saver', name: CC._('Power saver'), detail: CC._('Reduce power consumption and performance'), icon: 'power-profile-power-saver-symbolic' }
            ];
            return choices.filter(mode => this.profiles.includes(mode.id)).map(mode => ({ ...mode, active: mode.id === this.active }));
        }
        get icon() { return this.modes.find(mode => mode.active)?.icon || 'power-profile-balanced-symbolic'; }
        get label() { return this.modes.find(mode => mode.active)?.name || CC._('Service unavailable'); }
        /** The daemon reports degradation whatever the active profile; it limits only Performance. */
        get limited() { return this.isPerformance && Boolean(this.degradation); }
        get summary() { return this.label + (this.limited ? ' · ' + CC._('Limited') : ''); }
        get canToggle() {
            return this.available && this.profiles.includes('balanced') && this.profiles.some(profile => profile !== 'balanced');
        }
        /** The profile the tile's main action switches to: balanced, or back to the last other choice. */
        get toggleTarget() {
            if (!this.canToggle)
                return null;
            const alternate = this.profiles.includes(this.lastProfile) ? this.lastProfile :
                this.profiles.find(profile => profile !== 'balanced');
            return this.active === 'balanced' ? alternate : 'balanced';
        }
        get toggleTargetName() {
            const target = this.toggleTarget;
            return this.modes.find(mode => mode.id === target)?.name || '';
        }
        toggle() {
            const target = this.toggleTarget;
            if (target)
                this.setProfile(target);
        }
        setProfile(profile) {
            if (!this.available || !this.profiles.includes(profile) || this.busy || this.active === profile || !this.endpoint)
                return;
            if (!this.begin('power mode'))
                return;
            this.target = profile;
            const serial = ++this.writeSerial;
            const endpoint = this.endpoint;
            this.targetOwner = endpoint.owner;
            const scope = new CC.Scope();
            this.write = { scope, detach: this.scope.add(() => scope.destroy()) };
            this.writeTimeout = this.scope.later(8000, () => {
                const error = new Error();
                error.name = 'TimedOut';
                this.finishProfile(error);
            });
            CC.dbusCall(CC.Gio.DBus.system, endpoint.owner, endpoint.path, 'org.freedesktop.DBus.Properties', 'Set', new CC.GLib.Variant('(ssv)', [endpoint.name, 'ActiveProfile', new CC.GLib.Variant('s', profile)]), scope, (_result, error) => {
                if (serial !== this.writeSerial)
                    return;
                if (error)
                    this.finishProfile(error);
                else
                    this.refresh();
            }, 6500);
        }
        finishProfile(error) {
            this.writeSerial++;
            this.write?.scope.destroy();
            this.write?.detach();
            this.write = null;
            this.scope.cancel(this.writeTimeout);
            this.writeTimeout = 0;
            this.target = null;
            this.end('power mode', error);
        }
        destroy() {
            this.write?.scope.destroy();
            this.write?.detach();
            this.write = null;
            super.destroy();
            this.endpoint = null;
            this.profiles = [];
            this.target = null;
            for (const endpoint of this.endpoints)
                endpoint.proxy = null;
        }
    }
    CC.PowerModeService = PowerModeService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** A password dialog waits this long (ms). A removal waits for the system to finish writing: minutes on a slow stick. */
    const MOUNT_WAIT = 300000, REMOVAL_WAIT = 3600000;
    class DrivesService extends CC.Service {
        constructor(path) {
            super();
            this.path = path;
            this.monitor = null;
            this.operation = null;
            this.volumeKeys = new WeakMap();
            this.nextVolume = 0;
            try {
                this.monitor = CC.Gio.VolumeMonitor.get();
                for (const signal of ['mount-added', 'mount-removed', 'mount-changed', 'volume-added', 'volume-removed',
                    'volume-changed', 'drive-connected', 'drive-disconnected', 'drive-changed'])
                    this.scope.connect(this.monitor, signal, (_monitor, removed) => {
                        const operation = this.operation;
                        // Unmount/eject normally remove mounts before their completion callback.
                        if (operation && !operation.row.mounted && removed && ((signal === 'volume-removed' && removed === operation.row.volume) ||
                            (signal === 'drive-disconnected' && removed === operation.drive)))
                            this.finishOperation(operation);
                        this.changed();
                    });
                this.ready = true;
            }
            catch (error) {
                this.fail('removable devices initialization', error);
            }
        }
        removable(volume) {
            const drive = volume?.get_drive?.();
            const uri = volume?.get_mount?.()?.get_root?.()?.get_uri?.() ||
                volume?.get_activation_root?.()?.get_uri?.() || '';
            if (uri === 'file:///')
                return false;
            // Some USB sticks report is_removable() while others expose eject.
            // Never expose internal disks or nonremovable root partitions.
            return /^(?:mtp|gphoto2|afc):\/\//i.test(uri) ||
                Boolean(drive && (drive.is_removable?.() || drive.is_media_removable?.() || drive.can_eject?.()));
        }
        target(volume, mount) {
            const device = volume?.get_identifier?.('unix-device') || '';
            const uuid = volume?.get_uuid?.() || '';
            const uri = volume?.get_activation_root?.()?.get_uri?.() || '';
            if (volume && (device || uuid || uri))
                return { kind: 'volume', device, uuid, uri };
            const root = mount?.get_root?.()?.get_uri?.();
            return root ? { kind: 'mount', uri: root } : null;
        }
        canStop(drive) {
            return Boolean(drive?.can_stop?.() && drive.get_start_stop_type?.() === CC.Gio.DriveStartStopType.SHUTDOWN);
        }
        get rows() {
            const result = [];
            const seen = new Set();
            const volumes = this.monitor?.get_volumes?.() || [];
            const mounts = this.monitor?.get_mounts?.() || [];
            const rootDrives = new Set(mounts.filter(mount => mount.get_root?.()?.get_uri?.() === 'file:///')
                .map(mount => mount.get_drive?.()).filter(Boolean));
            for (const volume of volumes) {
                if (!this.removable(volume))
                    continue;
                const mount = volume.get_mount?.();
                let key = String(volume.get_identifier?.('unix-device') || volume.get_uuid?.() ||
                    mount?.get_root?.()?.get_uri?.() || volume.get_activation_root?.()?.get_uri?.() || '');
                if (!key) {
                    key = this.volumeKeys.get(volume) || 'volume-' + ++this.nextVolume;
                    this.volumeKeys.set(volume, key);
                }
                if (!key || seen.has(key))
                    continue;
                seen.add(key);
                if (mount?.is_shadowed?.())
                    continue;
                const mounted = Boolean(mount);
                const drive = volume.get_drive?.();
                const eject = !rootDrives.has(drive) && Boolean(this.canStop(drive) || drive?.can_eject?.() || volume.can_eject?.() || mount?.can_eject?.());
                result.push({ key, name: CC.cleanLabel(volume.get_name()), volume,
                    mount, mounted, eject,
                    enabled: Boolean(this.target(volume, mount)) && (mounted ? Boolean(eject || mount?.can_unmount?.()) : Boolean(volume.can_mount?.())) });
            }
            // Include removable mounts without a GVolume (some automounters).
            for (const mount of mounts) {
                if (mount.is_shadowed?.() || mount.get_volume?.())
                    continue;
                const drive = mount.get_drive?.();
                const uri = String(mount.get_root?.()?.get_uri?.() || '');
                if (uri === 'file:///')
                    continue;
                const portable = /^(?:mtp|gphoto2|afc):\/\//i.test(uri);
                if (!portable && (!drive || !(drive.is_removable?.() || drive.is_media_removable?.() || drive.can_eject?.())))
                    continue;
                const key = uri;
                if (!key || seen.has(key))
                    continue;
                seen.add(key);
                const eject = !rootDrives.has(drive) && Boolean(this.canStop(drive) || drive?.can_eject?.() || mount.can_eject?.());
                result.push({ key, name: CC.cleanLabel(mount.get_name()), mount, mounted: true,
                    eject, enabled: Boolean(eject || mount.can_unmount?.()) });
            }
            // Several volumes on one stick or card: name the device, since Eject removes all of them.
            const drives = new Map();
            for (const row of result) {
                const drive = row.volume?.get_drive?.() || row.mount?.get_drive?.();
                if (drive)
                    drives.set(drive, [...(drives.get(drive) || []), row]);
            }
            for (const [drive, rows] of drives) {
                const name = rows.length > 1 ? CC.cleanLabel(drive.get_name?.()) : '';
                if (name)
                    for (const row of rows)
                        row.device = name;
            }
            return result.sort((a, b) => Number(b.mounted) - Number(a.mounted) || a.name.localeCompare(b.name));
        }
        operate(row) {
            const current = this.rows.find(candidate => candidate.key === row.key);
            if (!current || current.mount !== row.mount || current.volume !== row.volume)
                return;
            row = current;
            if (!row.enabled || !this.begin('safe device removal'))
                return;
            const drive = row.mount?.get_drive?.() || row.volume?.get_drive?.();
            const operation = { row, drive, scope: new CC.Scope(), notice: null, noticeDestroy: 0, completed: false, safe: false };
            this.operation = operation;
            if (row.mounted)
                this.notifyRemoval(operation, 'pending');
            // GTK password/busy dialogs must never run inside the compositor process.
            const request = { action: !row.mounted ? 'mount' : row.eject ? 'eject' : 'unmount',
                target: this.target(row.volume, row.mount) };
            CC.commandAsync(['python3', this.path + '/removable-devices.py', JSON.stringify(request)], operation.scope, (output, error) => {
                if (!error)
                    try {
                        const result = JSON.parse(output || '');
                        operation.completed = result.status === 'ok';
                        operation.safe = operation.row.eject && result.safeToRemove === true;
                        if (result.status === 'cancelled') {
                            error = new Error();
                            error.name = 'Cancelled';
                        }
                        else if (result.status !== 'ok') {
                            error = new Error();
                            error.name =
                                ['PermissionDenied', 'TimedOut', 'NoSuchDevice', 'Busy', 'NotSupported'].includes(result.error) ? result.error : 'DeviceOperationFailed';
                        }
                    }
                    catch (_error) {
                        error = new Error('InvalidDeviceResult');
                    }
                this.finishOperation(operation, error);
            }, row.mounted ? REMOVAL_WAIT : MOUNT_WAIT);
        }
        finishOperation(operation, error) {
            if (this.operation !== operation)
                return;
            this.operation = null;
            operation.scope.destroy();
            this.end('safe device removal', error);
            // A removal has its own notification; a failed mount is announced like any other action.
            if (operation.row.mounted)
                this.unseenError = '';
            if (operation.row.mounted)
                this.notifyRemoval(operation, error ? CC.operationCancelled(error) ? 'cancelled' : 'failed' :
                    operation.completed ? 'done' : 'interrupted', error ? CC.operationError('safe device removal', error) : '');
        }
        notifyRemoval(operation, state, detail = '') {
            const title = state === 'pending' ? CC._('Removing device...') : state === 'failed' ? CC._('Could not remove device') :
                state === 'cancelled' ? CC._('Device removal cancelled') : state === 'interrupted' ? CC._('Device removal interrupted') :
                    operation.safe ? CC._('Device can be safely removed') : operation.row.eject ? CC._('Media ejected') : CC._('Volume unmounted');
            const message = state === 'pending' ? CC._('Do not disconnect the device until removal is confirmed.') :
                state === 'done' ? operation.safe ? '' : CC._('Other volumes on this device may still be in use.') :
                    state === 'interrupted' ? CC._('Safe removal was not confirmed.') : CC._('Keep the device connected and try again.');
            const body = [operation.row.name, detail, message].filter(Boolean).join('\n');
            try {
                const tray = imports.ui.messageTray;
                if (!operation.notice) {
                    const source = new tray.SystemNotificationSource();
                    CC.Main.messageTray.add(source);
                    operation.notice = new tray.Notification(source, title, body);
                    operation.noticeDestroy = operation.notice.connect('destroy', () => { operation.notice = null; });
                }
                else
                    operation.notice.update(title, body);
                operation.notice.setResident(state === 'pending');
                operation.notice.setTransient(false);
                operation.notice.setUrgency(state === 'failed' || state === 'interrupted' ? tray.Urgency.HIGH : tray.Urgency.NORMAL);
                if (state !== 'pending') {
                    operation.notice.disconnect(operation.noticeDestroy);
                    operation.noticeDestroy = 0;
                }
                operation.notice.source.notify(operation.notice);
            }
            catch (error) {
                CC.report('device removal notification', error);
            }
        }
        destroy() {
            if (this.operation)
                this.finishOperation(this.operation);
            super.destroy();
            this.monitor = null;
        }
    }
    CC.DrivesService = DrivesService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Optional system tools run without a shell, off the Cinnamon UI thread.
     *  One-shot timeout and cancellable cleanup prevent orphan processes. */
    const TOOL_CACHE_TTL_US = 15000000;
    const toolCache = new Map();
    let toolFinder = null;
    let toolPath = null;
    function optionalTool(program) {
        const finder = CC.GLib.find_program_in_path;
        let path = null;
        try {
            path = typeof CC.GLib.getenv === 'function' ? CC.GLib.getenv('PATH') ?? null : null;
        }
        catch (_error) {
            path = null;
        }
        const now = typeof CC.GLib.get_monotonic_time === 'function' ? CC.GLib.get_monotonic_time() : Date.now() * 1000;
        if (finder !== toolFinder || path !== toolPath) {
            toolCache.clear();
            toolFinder = finder;
            toolPath = path;
        }
        else {
            const entry = toolCache.get(program);
            if (entry && now - entry.checkedAt < TOOL_CACHE_TTL_US)
                return entry.present;
        }
        try {
            const present = Boolean(finder(program));
            toolCache.set(program, { present, checkedAt: now });
            return present;
        }
        catch (_error) {
            return false;
        }
    }
    CC.optionalTool = optionalTool;
    function printerId(value) {
        return typeof value === 'string' && value.length > 0 && value.length <= 127 && !/[\s\x00-\x1f\x7f/#]/.test(value);
    }
    function parseCupsJobs(output) {
        return output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
            const match = /^(\S+)-(\d+)\s+(\S+)\s+\d+\s*(.*)$/.exec(line);
            if (!match || !printerId(match[1]))
                return null;
            return { key: match[1] + '-' + match[2], name: CC._('Print job') + ' #' + match[2], printer: match[1], state: 0, warning: false,
                detail: CC.cleanLabel(match[1]) + ' · #' + match[2] + ' · ' + CC.cleanLabel(match[3]) };
        }).filter((entry) => entry !== null);
    }
    CC.parseCupsJobs = parseCupsJobs;
    function printJobState(state) {
        return state === 3 ? CC._('Queued') : state === 4 ? CC._('Held') : state === 5 ? CC._('Printing') :
            state === 6 ? CC._('Stopped') : CC._('State unavailable');
    }
    CC.printJobState = printJobState;
    function printReasons(value) {
        const jobProgress = ['none', 'job-incoming', 'job-data-insufficient', 'job-interpreting', 'job-outgoing',
            'job-printing', 'job-queued', 'job-queued-for-marker', 'job-spooling', 'job-transforming'];
        const reasons = (typeof value === 'string' ? [value] : Array.isArray(value) ? value : [])
            .filter((r) => typeof r === 'string' && r.trim().length > 0).map(r => r.trim()).slice(0, 16)
            .filter(r => !jobProgress.includes(r.replace(/-report$/, '')));
        const labels = { 'media-empty': CC._('Out of paper'), 'media-jam': CC._('Paper jam'),
            'offline': CC._('Printer offline'), 'toner-low': CC._('Low toner'), 'marker-supply-low': CC._('Low ink'),
            'cover-open': CC._('Cover open'), 'door-open': CC._('Cover open'), 'paused': CC._('Paused'),
            'printer-stopped': CC._('Printer stopped'), 'job-hold-until-specified': CC._('Held'),
            'cups-pki-expired': CC._('Printer certificate expired'),
            'cups-pki-invalid': CC._('Printer certificate invalid'), 'cups-pki-changed': CC._('Printer certificate changed'),
            'connecting-to-device': CC._('Connecting to printer'), 'warming-up': CC._('Printer warming up'),
            'cups-waiting-for-job-completed': CC._('Waiting for printer'),
            // Common IPP/CUPS reasons (RFC 8011, PWG 5100.9) that printers report while idle.
            'media-low': CC._('Low paper'), 'media-needed': CC._('Load paper'), 'input-tray-missing': CC._('Paper tray missing'),
            'output-area-almost-full': CC._('Output tray full'), 'output-area-full': CC._('Output tray full'),
            'toner-empty': CC._('Out of toner'), 'marker-supply-empty': CC._('Out of ink'),
            'marker-waste-almost-full': CC._('Waste ink container full'), 'marker-waste-full': CC._('Waste ink container full'),
            'opc-near-eol': CC._('Drum nearly worn out'), 'opc-life-over': CC._('Drum worn out'),
            'interlock-open': CC._('Cover open'), 'moving-to-paused': CC._('Paused'), 'shutdown': CC._('Printer off'),
            'timed-out': CC._('Printer not responding'), 'spool-area-full': CC._('Print queue full'),
            'cups-missing-filter': CC._('Printer driver missing'), 'other': CC._('Printer warning') };
        const normal = ['connecting-to-device', 'warming-up', 'cups-waiting-for-job-completed'];
        return { labels: [...new Set(reasons.map(r => {
                    const reason = r.replace(/-(warning|error|report)$/, '');
                    return labels[reason] || CC._('Printer warning') + ': ' + CC.cleanLabel(reason);
                }))], warning: reasons.some(r => !r.endsWith('-report') &&
                (!normal.includes(r.replace(/-(warning|error|report)$/, '')) || /-(warning|error)$/.test(r))) };
    }
    class PrintersService extends CC.Service {
        constructor(path) {
            super();
            this.path = path;
            this.listRefresh = new CC.RefreshStatus(() => this.changed());
            this.available = optionalTool('lpstat');
            this.jobs = [];
            this.printers = [];
            this.jobCount = 0;
            this.printerCount = 0;
            this.queried = false;
            this.refreshedAt = 0;
            this.eventTimer = 0;
            this.queued = false;
            this.capabilityProbe = false;
            this.pendingRefresh = false;
            this.attention = false;
            this.users = new Set();
            this.managed = false;
            if (this.available)
                this.watchEvents();
            else if (optionalTool('python3')) {
                this.capabilityProbe = true;
                CC.commandAsync(['python3', this.path + '/printer-status.py', '--capabilities'], this.scope, (output, error) => {
                    this.capabilityProbe = false;
                    if (!error)
                        try {
                            this.available = JSON.parse(output || '').available === true;
                        }
                        catch (failure) {
                            CC.report('optional printer capabilities', failure);
                        }
                    if (this.available)
                        this.watchEvents();
                    if (this.available && this.pendingRefresh)
                        this.refresh(true);
                    this.pendingRefresh = false;
                    this.changed();
                }, 5000);
            }
        }
        watchEvents() {
            try {
                const id = CC.Gio.DBus.system.signal_subscribe(null, 'org.cups.cupsd.Notifier', null, '/org/cups/cupsd/Notifier', null, CC.Gio.DBusSignalFlags.NONE, () => {
                    // No instance shows printers: read again on the next visible opening instead.
                    if (this.managed && !this.users.size) {
                        this.queried = false;
                        return;
                    }
                    // Job progress arrives in bursts; spawn the helper at most every 2 s.
                    const elapsed = CC.GLib.get_monotonic_time() / 1000 - this.refreshedAt;
                    if (!this.eventTimer)
                        this.eventTimer = this.scope.later(Math.max(300, Math.round(2000 - elapsed)), () => {
                            this.eventTimer = 0;
                            if (this.busy)
                                this.queued = true;
                            else
                                this.refresh(true);
                        });
                });
                this.scope.add(() => CC.Gio.DBus.system.signal_unsubscribe(id));
            }
            catch (error) {
                CC.report('optional printer events', error);
            }
        }
        /** Instances that show the Printers module; event refreshes stop when none does. */
        setEnabled(enabled, owner) {
            if (!this.scope.alive)
                return;
            this.managed = true;
            if (enabled)
                this.users.add(owner);
            else
                this.users.delete(owner);
        }
        get truncated() { return this.jobCount > this.jobs.length || this.printerCount > this.printers.length; }
        get needsAttention() { return this.attention || this.printers.some(p => p.warning) || this.jobs.some(j => j.warning); }
        get icon() { return this.error || this.needsAttention ? 'printer-error-symbolic' : 'printer-symbolic'; }
        /** The summary without the attention notice, which the home row shows on its own. */
        get jobsSummary() {
            if (!this.available || !this.ready)
                return CC._('Printing service unavailable');
            return this.jobCount ? CC.plural('%d print job', '%d print jobs', this.jobCount) : this.needsAttention ? '' : CC._('No pending jobs');
        }
        get summary() {
            if (!this.available || !this.ready)
                return CC._('Printing service unavailable');
            return [this.jobCount ? CC.plural('%d print job', '%d print jobs', this.jobCount) : '',
                this.needsAttention ? CC._('Needs attention') : ''].filter(Boolean).join(' · ') || CC._('No pending jobs');
        }
        load(raw) {
            if (!raw || !Array.isArray(raw.jobs) || !Array.isArray(raw.printers) ||
                !Number.isSafeInteger(raw.total) || raw.total < raw.jobs.length ||
                !Number.isSafeInteger(raw.printersTotal) || raw.printersTotal < raw.printers.length ||
                (raw.attention !== undefined && typeof raw.attention !== 'boolean'))
                throw new Error('InvalidPrinterStatus');
            const printers = raw.printers.slice(0, 64).map((p) => {
                if (!printerId(p?.id) || !Number.isInteger(p.state))
                    throw new Error('InvalidPrinter');
                const status = p.state === 3 ? CC._('Idle') : p.state === 4 ? CC._('Printing') : p.state === 5 ? CC._('Stopped') : CC._('State unavailable');
                const reasons = printReasons(p.reasons);
                return { id: p.id, name: CC.cleanLabel(p.name, p.id), warning: p.state === 5 || p.accepting === false || reasons.warning,
                    detail: [p.default ? CC._('Default printer') : '', status, p.accepting === false ? CC._('Not accepting jobs') : '',
                        ...reasons.labels, CC.cleanLabel(p.message)].filter(Boolean).join(' · ') };
            });
            const jobs = raw.jobs.slice(0, 50).map((j) => {
                if (!Number.isSafeInteger(j?.id) || j.id < 1 || j.id > 2147483647 ||
                    !printerId(j.printer) || !Number.isInteger(j.state))
                    throw new Error('InvalidPrintJob');
                const reasons = printReasons(j.reasons);
                return { key: j.printer + '-' + j.id, printer: j.printer, name: CC.cleanLabel(j.name) || CC._('Print job') + ' #' + j.id,
                    state: j.state, warning: j.state === 4 || j.state === 6 || reasons.warning,
                    detail: [CC.cleanLabel(j.printer), '#' + j.id, CC.cleanLabel(j.owner),
                        ...reasons.labels.filter(label => label !== printJobState(j.state)),
                        CC.cleanLabel(j.message)].filter(Boolean).join(' · ') };
            });
            this.printers = printers;
            this.jobs = jobs;
            this.attention = raw.attention === true;
            this.jobCount = raw.total;
            this.printerCount = raw.printersTotal;
            this.ready = true;
        }
        refresh(force = false) {
            if (!this.available) {
                if (this.capabilityProbe)
                    this.pendingRefresh = true;
                return;
            }
            if (this.busy) {
                if (force)
                    this.queued = true;
                return;
            }
            const now = CC.GLib.get_monotonic_time() / 1000;
            if (!force && this.queried && now - this.refreshedAt < 15000)
                return;
            this.queried = true;
            this.refreshedAt = now;
            if (!this.begin('printer queue'))
                return;
            this.listRefresh.start();
            const helper = optionalTool('python3');
            CC.commandAsync(helper ? ['python3', this.path + '/printer-status.py'] : ['lpstat', '-W', 'not-completed', '-o'], this.scope, (output, error) => {
                if (!error)
                    try {
                        if (helper) {
                            const data = JSON.parse(output || '');
                            if (data.error) {
                                const failure = new Error();
                                failure.name = data.error === 'denied' ? 'AccessDenied' : 'ServiceUnknown';
                                throw failure;
                            }
                            this.load(data);
                        }
                        else {
                            const jobs = parseCupsJobs(output || '');
                            this.jobCount = jobs.length;
                            this.jobs = jobs.slice(0, 50);
                            this.ready = true;
                            this.printers = [];
                            this.printerCount = 0;
                            this.attention = false;
                        }
                    }
                    catch (failure) {
                        error = failure;
                    }
                if (error)
                    this.ready = false;
                // An unstarted CUPS daemon is reported via listRefresh/summary, not as a global error banner.
                this.end('printer queue', error && CC.errorName(error) !== 'ServiceUnknown' ? error : undefined);
                this.listRefresh.finish(error);
                if (this.queued) {
                    this.queued = false;
                    this.scope.later(300, () => this.refresh(true));
                }
            }, 8500);
        }
        openManager(printer) {
            if (!this.scope.alive || (printer !== undefined && !printerId(printer)))
                return;
            if (optionalTool('system-config-printer'))
                CC.launch(printer ? ['system-config-printer', '--show-jobs=' + printer] : ['system-config-printer'], error => this.fail('printer manager', error));
            else
                this.fail('printer manager', new Error('Unavailable'));
        }
    }
    CC.PrintersService = PrintersService;
    function parseDdcDisplays(output) {
        const result = [];
        const blocks = output.split(/^\s*Display\s+\d+\s*$/m);
        for (const block of blocks.slice(1, 17)) {
            const bus = /I2C bus:\s*\/dev\/i2c-(\d+)/.exec(block);
            if (!bus)
                continue; // other transports deliberately unsupported
            const n = Number(bus[1]);
            if (!Number.isInteger(n) || n < 0 || n > 65535 || result.some(d => d.bus === n))
                continue;
            const model = /Monitor:\s*([^\r\n]+)/.exec(block);
            const name = CC.cleanLabel(model ? model[1].split(':')[1] || model[1] : 'Display ' + (result.length + 1));
            result.push({ key: 'bus-' + n, bus: n, name, identity: model?.[1].trim(), value: 0, maximum: 100, ready: false });
        }
        return result;
    }
    CC.parseDdcDisplays = parseDdcDisplays;
    function parseDdcBrightness(output) {
        const match = /\bVCP\s+10\s+C\s+(\d+)\s+(\d+)\b/.exec(output);
        if (!match)
            return null;
        const value = Number(match[1]);
        const maximum = Number(match[2]);
        return maximum > 0 && maximum <= 65535 && value >= 0 && value <= maximum ? { value, maximum } : null;
    }
    CC.parseDdcBrightness = parseDdcBrightness;
    /** A connected monitor that did not answer: it may still be waking up. A notebook's own panel never answers. */
    function ddcMonitorSilent(output) {
        return output.split(/^(?=\S)/m).some(block => /^(?:Invalid|Busy) display\b/.test(block) &&
            /DRM.connector:\s*card\d+-(?!eDP|LVDS|DSI)/.test(block));
    }
    CC.ddcMonitorSilent = ddcMonitorSilent;
    /** How long a reading lasts (ms), and how soon and how often openings look again for a monitor that did not answer. */
    const DDC_READING_LASTS = 120000, DDC_LOOK_AGAIN = 10000, DDC_LOOKS = 2;
    class DdcService extends CC.Service {
        constructor() {
            super();
            this.listRefresh = new CC.RefreshStatus(() => this.changed());
            this.available = optionalTool('ddcutil');
            this.displays = [];
            this.detectAt = -Infinity;
            this.detecting = false;
            this.silent = false;
            this.looksLeft = DDC_LOOKS;
            this.pending = new Map();
            this.activeWrites = new Set();
            this.writeTimers = new Map();
            this.generation = 0;
            this.rediscover = false;
            this.invalidateTimer = 0;
            this.users = new Set();
            if (this.available)
                this.scope.connect(CC.Main.layoutManager, 'monitors-changed', () => this.invalidate());
        }
        setEnabled(enabled, owner) {
            if (!this.scope.alive || !this.available)
                return;
            if (enabled) {
                this.users.add(owner);
                this.detect();
            }
            else
                this.users.delete(owner);
        }
        /** A topology change invalidates the target before any queued gesture can be sent. */
        invalidate() {
            this.generation++;
            this.detectAt = -Infinity;
            this.rediscover = true;
            this.silent = false;
            this.looksLeft = DDC_LOOKS;
            for (const timer of this.writeTimers.values())
                this.scope.cancel(timer);
            this.writeTimers.clear();
            this.pending.clear();
            this.displays = [];
            this.ready = false;
            this.clearError();
            this.queueDiscovery();
        }
        queueDiscovery() {
            if (!this.scope.alive || !this.rediscover || !this.users.size || this.invalidateTimer ||
                this.detecting || this.activeWrites.size)
                return;
            this.invalidateTimer = this.scope.later(0, () => {
                this.invalidateTimer = 0;
                if (this.users.size)
                    this.detect(true);
            });
        }
        /** Discover at startup, display changes or explicit activity; never poll the i2c bus. */
        detect(force = false) {
            if (!this.scope.alive || !this.available || this.detecting || this.invalidateTimer)
                return;
            if (this.activeWrites.size || this.pending.size) {
                if (force) {
                    this.listRefresh.start();
                    const error = new Error();
                    error.name = 'RefreshBusy';
                    this.listRefresh.finish(error);
                }
                return;
            }
            const now = CC.GLib.get_monotonic_time() / 1000;
            const again = this.looksLeft > 0 && (this.silent || this.displays.some(display => !display.ready));
            if (!force && now - this.detectAt < (again ? DDC_LOOK_AGAIN : DDC_READING_LASTS))
                return;
            // A successful discovery stays valid until monitors-changed or a manual refresh.
            // Later openings only re-read brightness (monitor OSD buttons can change it);
            // probing every I2C bus again is slow and keeps the bus busy.
            const known = this.ready && !this.rediscover && !force && !(again && this.silent);
            if (known && !this.displays.length)
                return;
            if (again)
                this.looksLeft--;
            this.detectAt = now;
            this.detecting = true;
            this.rediscover = false;
            this.changed();
            const generation = this.generation;
            const finish = (error) => {
                this.detecting = false;
                if (!this.silent && this.displays.every(display => display.ready))
                    this.looksLeft = DDC_LOOKS;
                if (generation === this.generation)
                    this.listRefresh.finish(error);
                else {
                    const cancelled = new Error();
                    cancelled.name = 'Cancelled';
                    this.listRefresh.finish(cancelled);
                }
                this.changed();
                this.queueDiscovery();
            };
            this.listRefresh.start();
            const readAll = () => {
                let pending = this.displays.length;
                let firstError;
                const done = (failure) => {
                    if (failure && !firstError)
                        firstError = failure;
                    if (pending > 0 && --pending > 0)
                        return;
                    finish(firstError);
                };
                if (!pending)
                    done();
                else
                    for (const display of this.displays)
                        this.read(display, done, generation);
            };
            if (known) {
                readAll();
                return;
            }
            CC.commandAsync(['ddcutil', 'detect', '--brief'], this.scope, (output, error) => {
                if (generation !== this.generation) {
                    finish();
                    return;
                }
                if (error) {
                    this.ready = false;
                    this.displays = [];
                    finish(error);
                    return;
                }
                const previous = this.displays;
                this.silent = ddcMonitorSilent(output || '');
                this.displays = parseDdcDisplays(output || '').map(display => {
                    const match = display.identity && previous.find(old => old.bus === display.bus && old.identity === display.identity);
                    return match || display;
                });
                this.ready = true;
                this.changed();
                readAll();
            }, 15000);
        }
        get scanning() { return this.detecting || (this.rediscover && this.users.size > 0); }
        read(display, done, generation) {
            CC.commandAsync(['ddcutil', '--bus', String(display.bus), 'getvcp', '10', '--terse'], this.scope, (output, error) => {
                if (generation !== this.generation || !this.displays.includes(display)) {
                    done();
                    return;
                }
                if (error) {
                    display.ready = false;
                    done(error);
                    return;
                }
                const data = parseDdcBrightness(output || '');
                if (!data) {
                    display.ready = false;
                    done(new Error('InvalidBrightness'));
                    return;
                }
                display.value = data.value;
                display.maximum = data.maximum;
                display.ready = true;
                this.changed();
                done();
            }, 8500);
        }
        setBrightness(bus, normalized, target) {
            if (!this.scope.alive || this.scanning || !Number.isFinite(normalized))
                return;
            const display = this.displays.find(d => d.bus === bus);
            if (!display || (target !== undefined && target !== display) || !this.available || !display.ready || display.maximum <= 0)
                return;
            // Debounce dragging, queue just the most recent value per monitor.
            const value = Math.round(CC.clamp(normalized) * display.maximum);
            this.pending.set(bus, value);
            const existing = this.writeTimers.get(bus);
            if (existing)
                this.scope.cancel(existing);
            this.writeTimers.set(bus, this.scope.later(360, () => {
                this.writeTimers.delete(bus);
                this.flush(display);
            }));
        }
        flush(display) {
            const bus = display.bus;
            if (!this.displays.includes(display) || this.scanning || this.activeWrites.has(bus) || !this.pending.has(bus))
                return;
            const value = this.pending.get(bus);
            this.pending.delete(bus);
            this.activeWrites.add(bus);
            CC.commandAsync(['ddcutil', '--bus', String(bus), 'setvcp', '10', String(value)], this.scope, (_output, error) => {
                this.activeWrites.delete(bus);
                if (this.displays.includes(display)) {
                    if (error)
                        this.fail('external brightness', error);
                    else {
                        display.value = value;
                        this.clearError();
                    }
                }
                // If the user moved again during the write, schedule one more.
                if (this.pending.has(bus))
                    this.flush(display);
                this.queueDiscovery();
            }, 11000);
        }
        destroy() {
            super.destroy();
            this.displays = [];
            this.pending.clear();
            this.activeWrites.clear();
            this.writeTimers.clear();
            this.users.clear();
            this.detecting = this.rediscover = false;
            this.invalidateTimer = 0;
        }
    }
    CC.DdcService = DdcService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    function savedAirplane() {
        const raw = CC.SessionState.get('airplane');
        if (!raw || typeof raw.wifi !== 'boolean' ||
            !Array.isArray(raw.bluetooth) || raw.bluetooth.length > 16 ||
            raw.bluetooth.some((path) => typeof path !== 'string' || !/^\/[A-Za-z0-9_/]{1,255}$/.test(path)))
            return null;
        return { wifi: raw.wifi, bluetooth: raw.bluetooth };
    }
    /**
     * Airplane mode turns the radios off (Wi-Fi and Bluetooth) and leaves wired links alone,
     * as GNOME and Windows do: a cable emits nothing. Leaving it turns back on only the radios
     * that were on, without editing saved connection profiles.
     */
    class AirplaneService extends CC.Service {
        constructor(network, bluetooth) {
            super();
            this.network = network;
            this.bluetooth = bluetooth;
            this.active = false;
            this.priorWifi = false;
            this.priorBluetooth = null;
            this.priorBluetoothPaths = [];
            this.wifiRestored = false;
            this.bluetoothRestored = false;
            this.resuming = null;
            this.detachResume = null;
            this.saved = savedAirplane();
            this.ready = true;
            this.scope.add(network.subscribe(() => { this.restoreSaved(); this.changed(); }));
            this.scope.add(bluetooth.subscribe(() => { this.releaseHeldBluetooth(); this.changed(); }));
            this.restoreSaved();
        }
        /** Resume a mode left on before Cinnamon restarted, if the system is still in that state. */
        restoreSaved() {
            const saved = this.saved;
            if (!saved || !this.network.ready)
                return;
            this.saved = null;
            const wifiOff = saved.wifi && this.network.hasWifi && !this.network.wifiTarget;
            if (this.active || this.resuming || (!wifiOff && !saved.bluetooth.length)) {
                if (!this.active)
                    CC.SessionState.set('airplane', null);
                return;
            }
            this.priorWifi = saved.wifi;
            this.priorBluetooth = null;
            this.priorBluetoothPaths = saved.bluetooth;
            // Wi-Fi is back (a selective exit, or another tool): the mode still holds Bluetooth
            // off, and ends on its own once Bluetooth is on again (BlueZ powers it on at boot).
            this.wifiRestored = !wifiOff;
            this.bluetoothRestored = false;
            this.active = true;
            this.save();
            this.releaseHeldBluetooth();
        }
        /** True while a selective exit restored Wi-Fi and the mode still holds Bluetooth off. */
        get holdsBluetoothOnly() {
            return this.active && this.wifiRestored && !this.bluetoothRestored && !this.resuming;
        }
        /** Bluetooth turned on by other means leaves nothing to restore: the mode ends. */
        releaseHeldBluetooth() {
            if (!this.holdsBluetoothOnly || !this.bluetooth.available || !this.bluetooth.powered || this.bluetooth.powerBusy)
                return;
            this.active = false;
            this.forget();
            this.save();
        }
        forget() {
            this.priorWifi = false;
            this.priorBluetooth = null;
            this.priorBluetoothPaths = [];
        }
        save() {
            CC.SessionState.set('airplane', this.active ? { wifi: this.priorWifi,
                bluetooth: this.priorBluetooth ? this.priorBluetooth.adapters.map(a => a.get_object_path()) : this.priorBluetoothPaths } : null);
        }
        get available() {
            return this.active || Boolean(this.resuming) || (this.network.ready && this.network.hasWifi) || this.bluetooth.available;
        }
        /** True while the mode holds Wi-Fi off: turning Wi-Fi on is then a selective exit. */
        get holdsWifi() { return (this.active || Boolean(this.resuming)) && !this.wifiRestored; }
        get canToggle() {
            return this.scope.alive && this.available && !this.bluetooth.powerBusy &&
                (this.active || !this.bluetooth.powered || this.bluetooth.canTogglePower);
        }
        get engaged() {
            return this.active && !this.wifiRestored && (!this.network.hasWifi || !this.network.wifiEnabled) &&
                (!this.bluetooth.available || !this.bluetooth.powered);
        }
        get status() {
            if (!this.available)
                return CC._('Network unavailable');
            if (this.resuming || (this.active && (this.network.wifiPowerBusy || this.bluetooth.powerBusy)))
                return CC._('Changing...');
            if (!this.active)
                return CC._('Off');
            if (this.holdsBluetoothOnly)
                return CC._('Bluetooth off');
            return this.engaged ? CC._('On') : CC._('Partially disabled');
        }
        cancelResume() {
            this.resuming?.destroy();
            this.resuming = null;
            this.detachResume?.();
            this.detachResume = null;
        }
        /** Turning Wi-Fi on during the mode restores only Wi-Fi; the mode keeps Bluetooth off, as phones do. */
        enableWifi() {
            if (!this.scope.alive || !this.holdsWifi)
                return false;
            if (this.resuming)
                return true;
            this.leave(true);
            return true;
        }
        leave(wifiOnly) {
            this.cancelResume();
            this.clearError();
            // A mode restored after a restart knows only adapter paths; resolve them against current BlueZ objects.
            if (!this.priorBluetooth && this.priorBluetoothPaths.length)
                this.priorBluetooth = this.bluetooth.powerSnapshotFor(this.priorBluetoothPaths);
            if (!this.wifiRestored && (wifiOnly || this.priorWifi))
                this.network.restoreWifi();
            this.wifiRestored = true;
            const restoreBluetooth = !this.bluetoothRestored && this.priorBluetooth?.adapters.length ? this.priorBluetooth : null;
            if (wifiOnly || !restoreBluetooth) {
                this.active = wifiOnly && Boolean(restoreBluetooth || (!this.bluetoothRestored && this.priorBluetoothPaths.length));
                if (!this.active)
                    this.forget();
                this.save();
                this.changed();
                return;
            }
            this.active = false;
            const scope = new CC.Scope();
            this.resuming = scope;
            this.detachResume = this.scope.add(() => scope.destroy());
            this.bluetooth.restorePower(restoreBluetooth, error => {
                if (!scope.alive)
                    return;
                this.cancelResume();
                // A failed restore keeps the mode for Bluetooth, so turning it off again retries.
                if (error) {
                    this.fail('Bluetooth power', error);
                    this.active = true;
                }
                else {
                    this.bluetoothRestored = true;
                    this.forget();
                }
                this.save();
                this.changed();
            });
            this.changed();
        }
        toggle() {
            if (!this.canToggle)
                return;
            if (this.active) {
                this.leave(false);
                return;
            }
            // Re-entering while Bluetooth is still being restored keeps the original restore state.
            if (!this.resuming) {
                this.priorWifi = this.network.ready && this.network.hasWifi && this.network.wifiTarget;
                this.priorBluetooth = this.bluetooth.snapshotPower();
                this.priorBluetoothPaths = [];
            }
            this.wifiRestored = false;
            this.bluetoothRestored = false;
            this.cancelResume();
            this.clearError();
            this.active = true;
            this.save();
            if (this.network.ready && this.network.hasWifi && this.network.wifiTarget)
                this.network.setWifiEnabled(false);
            if (this.bluetooth.powered)
                this.bluetooth.setPower(false);
            this.changed();
        }
        destroy() {
            super.destroy();
            this.priorBluetooth = null;
            this.resuming = null;
            this.detachResume = null;
        }
    }
    CC.AirplaneService = AirplaneService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    // Position has its own event-based clock; unrelated property reads must not restart it.
    const MEDIA_PROPERTIES = { Metadata: 'a{sv}', PlaybackStatus: 's', Rate: 'd',
        CanControl: 'b', CanPlay: 'b', CanPause: 'b', CanGoNext: 'b', CanGoPrevious: 'b', CanSeek: 'b' };
    const MEDIA_PROPERTY_KEYS = Object.keys(MEDIA_PROPERTIES);
    /** MPRIS 2 is optional. Watch the session bus without starting players or polling. */
    class MediaService extends CC.Service {
        constructor() {
            super();
            this.players = new Map();
            this.playerScopes = new Map();
            this.pendingNames = new Map();
            this.sourceEntry = '';
            this.sourceApp = null;
            this.controlling = null;
            this.seeking = null;
            /** A player the user picked with the switcher; cleared when another one starts playing. */
            this.pinned = '';
            try {
                const bus = CC.Gio.DBus.session;
                if (typeof bus.signal_subscribe === 'function') {
                    const id = bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus', null, CC.Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _signal, params) => {
                        const [name, _oldOwner, newOwner] = params.deep_unpack();
                        if (!String(name).startsWith('org.mpris.MediaPlayer2.'))
                            return;
                        this.drop(name);
                        if (newOwner)
                            this.add(name);
                    });
                    this.scope.add(() => bus.signal_unsubscribe(id));
                }
                CC.dbusCall(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames', null, this.scope, (result, error) => {
                    if (error)
                        return;
                    for (const name of result?.[0] || [])
                        if (String(name).startsWith('org.mpris.MediaPlayer2.'))
                            this.add(String(name));
                }, 5000);
            }
            catch (_error) { /* Optional; never block Control Center startup. */ }
        }
        add(name) {
            if (this.players.has(name) || this.pendingNames.has(name) || !this.scope.alive)
                return;
            const pending = new CC.Scope();
            const detach = this.scope.add(() => pending.destroy());
            pending.add(detach);
            this.pendingNames.set(name, pending);
            try {
                CC.Gio.DBusProxy.new_for_bus(CC.Gio.BusType.SESSION, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START | CC.Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES, null, name, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', pending.cancellable, (_source, result) => {
                    let proxy;
                    try {
                        proxy = CC.Gio.DBusProxy.new_for_bus_finish(result);
                    }
                    catch (_error) {
                        if (this.pendingNames.get(name) === pending) {
                            this.pendingNames.delete(name);
                            detach();
                        }
                        return;
                    }
                    if (!this.scope.alive || this.pendingNames.get(name) !== pending)
                        return;
                    this.pendingNames.delete(name);
                    detach();
                    if (!proxy.g_name_owner)
                        return;
                    const player = { name, proxy, position: null, positionAt: 0,
                        status: '', rate: 1, key: '', revision: 0, duration: 0, root: null,
                        metadata: {}, settleId: 0, positionPending: false, propertiesId: 0, propertiesRevision: 0, activeAt: 0 };
                    this.players.set(name, player);
                    const signals = new CC.Scope();
                    this.playerScopes.set(name, signals);
                    signals.connect(proxy, 'g-properties-changed', (_proxy, properties, invalidated = []) => {
                        const changed = properties?.deep_unpack?.() ?? {};
                        const relevant = MEDIA_PROPERTY_KEYS.some(key => key in changed || invalidated.includes(key));
                        if (relevant)
                            player.propertiesRevision++;
                        this.syncPosition(player, changed, invalidated);
                        if (relevant)
                            this.refreshProperties(player);
                        if (!properties || relevant || 'Position' in changed || invalidated.includes('Position'))
                            this.changed();
                    });
                    signals.connect(proxy, 'g-signal', (_proxy, _sender, signal, params) => {
                        if (signal === 'Seeked') {
                            if (!player.settleId)
                                this.recordPosition(player, params?.deep_unpack?.()?.[0]);
                            this.changed();
                        }
                    });
                    signals.connect(proxy, 'notify::g-name-owner', () => {
                        if (!proxy.g_name_owner)
                            this.drop(name);
                        else
                            this.changed();
                    });
                    this.syncPosition(player);
                    CC.Gio.DBusProxy.new_for_bus(CC.Gio.BusType.SESSION, CC.Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, CC.proxyOwner(proxy), '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2', signals.cancellable, (_source, result) => {
                        let root;
                        try {
                            root = CC.Gio.DBusProxy.new_for_bus_finish(result);
                        }
                        catch (_error) {
                            return;
                        }
                        if (!signals.alive || this.players.get(name) !== player || CC.proxyOwner(root) !== CC.proxyOwner(proxy))
                            return;
                        player.root = root;
                        signals.connect(root, 'g-properties-changed', () => this.changed());
                        this.changed();
                    });
                    this.changed();
                });
            }
            catch (_error) {
                this.pendingNames.delete(name);
                detach();
                /* Some players do not implement the Player interface. */
            }
        }
        drop(name) {
            // Cancel any in-flight proxy creation for this bus name and reject late results.
            const pending = this.pendingNames.get(name);
            if (pending) {
                pending.destroy();
                this.pendingNames.delete(name);
            }
            const signals = this.playerScopes.get(name);
            if (signals) {
                signals.destroy();
                this.playerScopes.delete(name);
            }
            if (this.controlling?.name === name) {
                this.controlling = null;
                this.end('media control');
            }
            if (this.seeking?.name === name) {
                this.seeking = null;
                this.end('media seek');
            }
            if (this.pinned === name)
                this.pinned = '';
            if (this.players.delete(name))
                this.changed();
        }
        /** Players that can be shown (playing or paused), in a stable discovery order. */
        get activePlayers() {
            return [...this.players.values()].filter(p => p.proxy?.g_name_owner && ['Playing', 'Paused'].includes(p.status));
        }
        /** Show the next or previous player (the card's switcher). */
        selectPlayer(step) {
            const players = this.activePlayers, current = this.player;
            if (players.length < 2 || !current)
                return;
            const index = players.indexOf(current);
            this.pinned = players[(index + step + players.length) % players.length].name;
            this.changed();
        }
        get player() {
            const players = this.activePlayers;
            const pinned = this.pinned ? players.find(p => p.name === this.pinned) : null;
            if (pinned)
                return pinned;
            // The player used last, not the one found first: pausing a video must not hand the
            // Play button to another paused player. Ties keep discovery order.
            const latest = (list) => list.reduce((best, p) => !best || p.activeAt > best.activeAt ? p : best, null);
            return latest(players.filter(p => p.status === 'Playing')) || latest(players);
        }
        get playing() { return this.player?.status === 'Playing'; }
        get timingPending() { return Boolean(this.player?.positionPending); }
        refresh() { for (const player of this.players.values())
            this.refreshProperties(player); }
        refreshProperties(player, retry = true) {
            const scope = this.playerScopes.get(player.name);
            if (!scope)
                return;
            scope.cancel(player.propertiesId);
            player.propertiesId = scope.later(150, () => {
                player.propertiesId = 0;
                const owner = CC.proxyOwner(player.proxy), revision = ++player.propertiesRevision;
                if (!owner)
                    return;
                CC.dbusCall(CC.Gio.DBus.session, owner, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'GetAll', new CC.GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']), scope, (result, error) => {
                    if (this.players.get(player.name) !== player || CC.proxyOwner(player.proxy) !== owner ||
                        player.propertiesRevision !== revision)
                        return;
                    if (error) {
                        if (retry)
                            this.refreshProperties(player, false);
                        return;
                    }
                    const changed = {};
                    for (const [key, type] of Object.entries(MEDIA_PROPERTIES)) {
                        const value = result?.[0]?.[key];
                        if (value?.get_type_string?.() !== type)
                            continue;
                        const previous = player.proxy.get_cached_property(key);
                        if (previous && value.equal(previous))
                            continue;
                        player.proxy.set_cached_property(key, value);
                        changed[key] = value;
                    }
                    if (Object.keys(changed).length) {
                        this.syncPosition(player, changed);
                        this.changed();
                    }
                }, 5000);
            });
        }
        duration(player) {
            return player.duration;
        }
        announcedDuration(player, metadata = player.metadata) {
            const raw = metadata?.['mpris:length'];
            const value = raw?.deep_unpack?.() ?? raw;
            return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
        }
        trackId(player, metadata = player.metadata) {
            const raw = metadata?.['mpris:trackid'];
            const value = raw?.deep_unpack?.() ?? raw;
            return typeof value === 'string' && /^\/(?:[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*)?$/.test(value) &&
                value !== '/org/mpris/MediaPlayer2/TrackList/NoTrack' ? value : '';
        }
        positionOf(player) {
            if (player.position === null)
                return null;
            const elapsed = player.status === 'Playing' ? Math.max(0, CC.GLib.get_monotonic_time() - player.positionAt) * player.rate : 0;
            return CC.clamp(player.position + elapsed, 0, this.duration(player));
        }
        recordPosition(player, raw) {
            const value = raw?.deep_unpack?.() ?? raw;
            // A transient read/seek failure does not revoke a known position for this track.
            if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || !this.duration(player))
                return false;
            player.position = Math.min(value, this.duration(player));
            player.positionPending = false;
            player.positionAt = CC.GLib.get_monotonic_time();
            player.revision++;
            return true;
        }
        syncPosition(player, changed = {}, invalidated = [], settled = false) {
            const metadata = CC.cached(player.proxy, 'Metadata', {}) || {};
            const status = CC.cached(player.proxy, 'PlaybackStatus', '');
            const scope = this.playerScopes.get(player.name);
            const unpack = (key) => metadata?.[key]?.deep_unpack?.() ?? metadata?.[key];
            const track = this.trackId(player, metadata);
            const identity = track || [unpack('xesam:title'), unpack('xesam:artist')];
            const previousIdentity = this.trackId(player) || ['xesam:title', 'xesam:artist']
                .map(field => player.metadata?.[field]?.deep_unpack?.() ?? player.metadata?.[field]);
            // Some players reuse a track path; the announced resource distinguishes automatic advances.
            const resource = unpack('xesam:url') ?? (JSON.stringify(identity) === JSON.stringify(previousIdentity) ?
                (player.metadata?.['xesam:url']?.deep_unpack?.() ?? player.metadata?.['xesam:url']) : '');
            const key = JSON.stringify([player.name, CC.proxyOwner(player.proxy), identity, resource || '']);
            // Players can briefly stop or clear metadata between tracks; commit a real stop once it settles.
            if (!settled && player.key && (!['Playing', 'Paused'].includes(status) || !Object.keys(metadata).length ||
                (key !== player.key && player.duration > 0 && !this.announcedDuration(player, metadata)))) {
                if (!player.settleId) {
                    player.revision++;
                    player.positionPending = false;
                    player.settleId = scope.later(400, () => {
                        player.settleId = 0;
                        this.syncPosition(player, {}, [], true);
                        this.changed();
                    });
                }
                return;
            }
            const wasSettling = Boolean(player.settleId);
            scope.cancel(player.settleId);
            player.settleId = 0;
            const previous = player.metadata;
            player.metadata = { ...metadata };
            if (key === player.key) {
                for (const field of ['mpris:artUrl', 'xesam:url'])
                    if (!(field in metadata) && field in previous)
                        player.metadata[field] = previous[field];
            }
            const position = key === player.key ? this.positionOf(player) : null;
            if (key !== player.key)
                player.duration = 0;
            // Firefox can omit length after seeking; only a new identity discards known timing.
            player.duration = this.announcedDuration(player) || player.duration;
            const rawRate = CC.cached(player.proxy, 'Rate', 1);
            const nextRate = typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate !== 0 ? rawRate : 1;
            const resync = wasSettling || key !== player.key || status !== player.status || nextRate !== player.rate ||
                ['Metadata', 'Position'].some(p => p in changed || invalidated.includes(p));
            player.position = position;
            player.positionAt = CC.GLib.get_monotonic_time();
            if (status === 'Playing' && player.status !== 'Playing') {
                player.activeAt = CC.GLib.get_monotonic_time();
                // Something else started playing: follow it instead of the player picked earlier.
                if (this.pinned && this.pinned !== player.name)
                    this.pinned = '';
            }
            player.key = key;
            player.status = status;
            player.rate = nextRate;
            if ('Position' in changed)
                this.recordPosition(player, changed.Position);
            else if (resync)
                this.refreshPosition(player);
        }
        refreshPosition(player = this.player, retry = true) {
            if (!player)
                return;
            const scope = this.playerScopes.get(player.name), owner = CC.proxyOwner(player.proxy);
            const revision = ++player.revision;
            player.positionPending = false;
            if (player.settleId)
                return;
            if (!scope || !owner || !this.duration(player)) {
                player.position = null;
                return;
            }
            if (!this.announcedDuration(player) && player.position !== null)
                return;
            player.positionPending = true;
            // Position has no periodic PropertiesChanged signal; rebase on events and visibility.
            CC.dbusCall(CC.Gio.DBus.session, owner, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'Get', new CC.GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Position']), scope, (result, error) => {
                if (this.players.get(player.name) !== player || CC.proxyOwner(player.proxy) !== owner ||
                    player.revision !== revision)
                    return;
                const valid = this.recordPosition(player, error ? null : result?.[0]);
                if (valid || !retry)
                    player.positionPending = false;
                if (!valid && retry)
                    scope.later(250, () => {
                        if (this.players.get(player.name) === player && player.revision === revision)
                            this.refreshPosition(player, false);
                    });
                this.changed();
            }, 5000);
        }
        get timeline() {
            const player = this.player;
            if (!player)
                return null;
            const duration = this.duration(player), position = this.positionOf(player);
            return duration && position !== null ? { key: player.key, duration, position,
                canSeek: !player.settleId && Boolean(this.trackId(player)) && CC.cached(player.proxy, 'CanControl', false) === true &&
                    CC.cached(player.proxy, 'CanSeek', false) === true } : null;
        }
        seek(value, key) {
            const player = this.player, timeline = this.timeline;
            if (!player || !timeline?.canSeek || this.busy || timeline.key !== key || !Number.isFinite(value) || value < 0 || value > 1)
                return;
            const owner = CC.proxyOwner(player.proxy), track = this.trackId(player);
            const scope = this.playerScopes.get(player.name);
            if (!owner || !track || !scope || !this.begin('media seek'))
                return;
            this.seeking = player;
            CC.dbusCall(CC.Gio.DBus.session, owner, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', 'SetPosition', new CC.GLib.Variant('(ox)', [track, Math.round(value * timeline.duration)]), scope, (_result, error) => {
                if (this.seeking !== player)
                    return;
                this.seeking = null;
                const current = this.players.get(player.name) === player && CC.proxyOwner(player.proxy) === owner && player.key === key;
                this.end('media seek', current ? error : undefined);
                if (current)
                    this.refreshPosition(player);
            }, 6000);
        }
        get title() {
            const metadata = this.player?.metadata;
            const raw = metadata?.['xesam:title'];
            return CC.cleanLabel(raw?.deep_unpack?.() ?? raw) || this.fileTitle(metadata?.['xesam:url']) || CC._('Media player');
        }
        /** "file:///…/Minhas%20f%C3%A9rias.mp4" → "Minhas férias": players without tags still name the file. */
        fileTitle(raw) {
            const value = raw?.deep_unpack?.() ?? raw;
            if (typeof value !== 'string' || value.length > 8192 || !/^(?:file|smb|sftp|nfs):\/\//i.test(value))
                return '';
            let name = value.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() || '';
            try {
                name = decodeURIComponent(name);
            }
            catch (_error) {
                return '';
            }
            return CC.cleanLabel(name.replace(/\.[A-Za-z0-9]{1,5}$/, ''));
        }
        get source() {
            const root = this.player?.root;
            if (!root || !CC.proxyOwner(root))
                return null;
            const raw = CC.cached(root, 'DesktopEntry', '');
            const entry = typeof raw === 'string' && raw.length <= 255 && /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(raw) ? raw : '';
            if (entry !== this.sourceEntry) {
                this.sourceEntry = entry;
                this.sourceApp = null;
                try {
                    if (entry)
                        this.sourceApp = CC.Gio.DesktopAppInfo.new(entry + '.desktop');
                }
                catch (_error) { /* Optional app icon. */ }
            }
            // The menu's own (translated) app name first: players' Identity can be off ("Mozilla firefox").
            let appName = '';
            try {
                appName = this.sourceApp?.get_display_name?.() || '';
            }
            catch (_error) { /* Fall back to Identity. */ }
            const name = CC.cleanLabel(appName || CC.cached(root, 'Identity', ''));
            return name ? { name, icon: this.sourceApp?.get_icon?.() || null } : null;
        }
        /** The player application can bring its window forward (MPRIS CanRaise). */
        get canRaise() {
            const root = this.player?.root;
            return Boolean(root && CC.proxyOwner(root) && CC.cached(root, 'CanRaise', false) === true);
        }
        raise() {
            const player = this.player, root = player?.root, owner = CC.proxyOwner(root);
            const scope = player ? this.playerScopes.get(player.name) : null;
            if (!this.canRaise || !owner || !scope)
                return;
            CC.dbusCall(CC.Gio.DBus.session, owner, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2', 'Raise', null, scope, (_result, error) => { if (error)
                this.fail('media control', error); }, 5000);
        }
        get artist() {
            const metadata = this.player?.metadata;
            const raw = metadata?.['xesam:artist'];
            const list = raw?.deep_unpack?.() ?? raw ?? [];
            return CC.cleanLabel(Array.isArray(list) ? list.join(', ') : list);
        }
        get artUrl() {
            const raw = this.player?.metadata?.['mpris:artUrl'];
            const value = raw?.deep_unpack?.() ?? raw;
            return typeof value === 'string' && value.length <= 8192 &&
                !/[\x00-\x1f\x7f]/.test(value) && /^(?:file:\/\/\/|https?:\/\/)/i.test(value) ? value : '';
        }
        get trackKey() {
            return this.player?.key || '';
        }
        canControl(method) {
            const active = this.player;
            if (!active || CC.cached(active.proxy, 'CanControl', false) !== true || this.busy)
                return false;
            const property = method === 'Next' ? 'CanGoNext' : method === 'Previous' ? 'CanGoPrevious' :
                this.playing ? 'CanPause' : 'CanPlay';
            return CC.cached(active.proxy, property, false) === true;
        }
        control(method) {
            if (!this.canControl(method))
                return;
            const active = this.player, owner = CC.proxyOwner(active.proxy);
            const scope = this.playerScopes.get(active.name);
            if (!owner || !scope)
                return;
            if (!this.begin('media control'))
                return;
            this.controlling = active;
            active.activeAt = CC.GLib.get_monotonic_time();
            const action = method === 'PlayPause' ? (this.playing ? 'Pause' : 'Play') : method;
            CC.dbusCall(CC.Gio.DBus.session, owner, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', action, null, scope, (_result, error) => {
                if (this.controlling !== active)
                    return;
                this.controlling = null;
                const current = this.players.get(active.name) === active && CC.proxyOwner(active.proxy) === owner;
                this.end('media control', current ? error : undefined);
                if (current)
                    this.refreshProperties(active);
            }, 6000);
        }
        destroy() {
            super.destroy();
            for (const signals of this.playerScopes.values())
                signals.destroy();
            for (const pending of this.pendingNames.values())
                pending.destroy();
            this.playerScopes.clear();
            this.players.clear();
            this.pendingNames.clear();
        }
    }
    CC.MediaService = MediaService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** "14:31" today, "Yesterday, 14:31", "12/10, 14:31" this year, the full date otherwise. */
    function notificationTime(date, now = new Date()) {
        if (typeof date?.getTime !== 'function' || !Number.isFinite(date.getTime()))
            return '';
        const clock = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const day = (value) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
        const days = Math.round((day(now) - day(date)) / 86400000);
        if (days === 0)
            return clock;
        if (days === 1)
            return CC._('Yesterday') + ', ' + clock;
        const sameYear = date.getFullYear() === now.getFullYear();
        return date.toLocaleDateString([], sameYear ? { day: '2-digit', month: '2-digit' } :
            { day: '2-digit', month: '2-digit', year: 'numeric' }) + ', ' + clock;
    }
    CC.notificationTime = notificationTime;
    const cleanText = (value) => String(value || '')
        .replace(/[\x00-\x08\x0b-\x1f\x7f\u200b-\u200d\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').slice(0, 4096);
    /** Adapt Cinnamon's archive; notification actors always remain owned by Cinnamon. */
    class NotificationsService extends CC.Service {
        invalidate() { this.revision++; this.changed(); }
        constructor(enabled = true) {
            super();
            this.tray = CC.Main.messageTray;
            this.api = imports.ui.messageTray;
            this.records = new Map();
            this.serial = 0;
            this.users = new Set();
            this.integration = null;
            this.watched = new Set();
            this.held = [];
            this.revision = 0;
            if (enabled)
                this.setEnabled(true);
        }
        setEnabled(enabled, owner = this) {
            if (!this.scope.alive)
                return;
            if (enabled)
                this.users.add(owner);
            else
                this.users.delete(owner);
            if (this.users.size) {
                if (!this.integration)
                    this.start();
            }
            else if (this.integration)
                this.stop();
        }
        start() {
            if (typeof this.tray?.connect !== 'function' || typeof this.api.extensionsHandlingNotifications !== 'number' ||
                typeof this.api.State?.SHOWN !== 'number')
                return;
            const integration = this.integration = new CC.Scope();
            this.api.extensionsHandlingNotifications++;
            integration.add(() => this.api.extensionsHandlingNotifications--);
            integration.connect(this.tray, 'notify-applet-update', (_tray, notice) => this.remember(notice));
            // Session memory survives an applet reload. Never write notification contents to disk.
            const history = Array.isArray(this.tray._controlCenterNotifications) ? this.tray._controlCenterNotifications : [];
            this.tray._controlCenterNotifications = [];
            // Copies kept from an earlier instance reserve their IDs before the archive is renumbered.
            this.held = Array.isArray(this.tray._controlCenterHeld) ? this.tray._controlCenterHeld : [];
            this.tray._controlCenterHeld = this.held;
            for (const record of this.held)
                this.serial = Math.max(this.serial, record.id);
            for (const notice of history)
                this.remember(notice);
            for (const source of [...(Array.isArray(this.tray._sources) ? this.tray._sources : []),
                ...(Array.isArray(CC.Main.notificationDaemon?._sources) ? CC.Main.notificationDaemon._sources : [])])
                this.watch(source);
            try {
                for (const applet of imports.ui.appletManager.getRunningInstancesForUuid('notifications@cinnamon.org'))
                    for (const notice of applet.notifications || [])
                        this.remember(notice);
            }
            catch (_error) { /* The native notification applet is optional. */ }
            this.ready = true;
            this.invalidate();
        }
        get available() { return this.ready && this.scope.alive; }
        /**
         * Copy each new notification of a source as it arrives ('notification-added' comes before the
         * tray decides), and keep the copy when the tray discarded it for Do not disturb. Cinnamon does
         * not announce new sources, so one is followed from its first archived notification on.
         */
        watch(source) {
            const integration = this.integration, watched = this.watched;
            if (!integration || !source || watched.has(source) || typeof source.connect !== 'function' || source.isTransient)
                return;
            watched.add(source);
            let copy = null;
            integration.connect(source, 'notification-added', (_source, notice) => {
                copy = notice && !notice.isTransient ? { notice, record: this.snapshot(notice) } : null;
            });
            // Connected after the tray's own handler, so it runs once the tray has decided.
            integration.connect(source, 'notify', (_source, notice) => {
                const pending = copy;
                copy = null;
                if (!pending || pending.notice !== notice || !notice._destroyed || this.tray._notificationsEnabled !== false)
                    return;
                this.held.push({ ...pending.record, id: ++this.serial });
                if (this.held.length > 100)
                    this.held.splice(0, this.held.length - 100);
                this.invalidate();
            });
            integration.connect(source, 'destroy', () => watched.delete(source));
        }
        snapshot(notice) {
            return { id: 0, source: CC.cleanLabel(notice.source?.title, CC._('Notification')),
                title: CC.cleanLabel(notice._titleLabel?.get_text?.() ?? notice.title),
                body: cleanText(notice._bodyUrlHighlighter?.actor?.get_text?.() ?? notice.body),
                timestamp: typeof notice._timestamp?.getTime === 'function' ? notice._timestamp : new Date(),
                urgency: Number(notice.urgency) || 0, gicon: notice._icon?.gicon || null,
                iconName: notice._icon?.icon_name || 'dialog-information-symbolic' };
        }
        remember(notice) {
            if (!this.integration?.alive || !notice || notice._destroyed || notice.isTransient)
                return;
            this.watch(notice.source);
            if (!this.records.has(notice)) {
                const entry = { id: ++this.serial, scope: new CC.Scope(), pending: false };
                this.records.set(notice, entry);
                this.tray._controlCenterNotifications.push(notice);
                entry.scope.connect(notice, 'destroy', () => {
                    entry.scope.destroy();
                    this.records.delete(notice);
                    this.tray._controlCenterNotifications = this.tray._controlCenterNotifications.filter((item) => item !== notice);
                    this.invalidate();
                });
                if (typeof notice.source?.connect === 'function')
                    entry.scope.connect(notice.source, 'notify', (_source, updated) => {
                        if (updated === notice)
                            this.invalidate();
                    });
            }
            this.invalidate();
        }
        defaultActions() {
            const defaults = new Set();
            for (const data of Object.values(CC.Main.notificationDaemon?._notifications || {}))
                if (Array.isArray(data?.actions) && data.actions.includes('default'))
                    defaults.add(data.notification);
            return defaults;
        }
        canActivate(notice, defaults) {
            return notice.actor?.reactive !== false && (defaults.has(notice) ||
                Boolean(notice.source?.app && typeof notice.source.open === 'function'));
        }
        get items() {
            const items = [];
            const defaults = this.defaultActions();
            for (const [notice, entry] of this.records) {
                if (notice._destroyed || notice.isTransient)
                    continue;
                try {
                    const text = cleanText;
                    const actions = (notice._actionArea?.get_children() || []).map((button) => ({
                        button, title: CC.cleanLabel(button.label || button.accessible_name),
                        iconName: button.get_child?.()?.icon_name || '', enabled: button.reactive !== false
                    }));
                    items.push({ id: entry.id, source: CC.cleanLabel(notice.source?.title, CC._('Notification')),
                        title: CC.cleanLabel(notice._titleLabel?.get_text() ?? notice.title),
                        body: text(notice._bodyUrlHighlighter?.actor.get_text() ?? notice.body),
                        time: notificationTime(notice._timestamp),
                        timestamp: Number(notice._timestamp?.getTime()) || 0,
                        urgency: Number(notice.urgency) || 0, pending: entry.pending, activatable: this.canActivate(notice, defaults),
                        gicon: notice._icon?.gicon || null, iconName: notice._icon?.icon_name || 'dialog-information-symbolic', actions });
                }
                catch (error) {
                    CC.report('optional notification contents', error);
                }
            }
            for (const record of this.held)
                items.push({ id: record.id, source: record.source, title: record.title, body: record.body,
                    time: notificationTime(record.timestamp), timestamp: record.timestamp.getTime() || 0,
                    urgency: record.urgency, pending: false, activatable: false, gicon: record.gicon,
                    iconName: record.iconName, actions: [] });
            return items.sort((a, b) => b.timestamp - a.timestamp || b.id - a.id);
        }
        get count() {
            return [...this.records.keys()].filter(notice => !notice._destroyed && !notice.isTransient).length + this.held.length;
        }
        get important() {
            return [...this.records.keys()].some(notice => !notice._destroyed && !notice.isTransient && notice.urgency >= this.api.Urgency.HIGH) ||
                this.held.some(record => record.urgency >= this.api.Urgency.HIGH);
        }
        dismiss(id) {
            const index = this.held.findIndex(record => record.id === id);
            if (index >= 0) {
                if (this.available) {
                    this.held.splice(index, 1);
                    this.invalidate();
                }
                return;
            }
            this.perform(id);
        }
        clear() {
            if (this.available && this.held.length) {
                this.held.splice(0);
                this.invalidate();
            }
            for (const [notice, entry] of [...this.records])
                if (!notice._destroyed && !notice.isTransient)
                    this.dismiss(entry.id);
        }
        activate(id, button = null) { this.perform(id, true, button); }
        perform(id, activate = false, button = null) {
            const pair = [...this.records].find(([, entry]) => entry.id === id);
            if (!this.available || !pair || pair[0]._destroyed || pair[1].pending)
                return;
            const [notice, entry] = pair;
            if (activate && !button && !this.canActivate(notice, this.defaultActions()))
                return;
            entry.pending = true;
            this.error = '';
            this.invalidate();
            let attempts = 0;
            const run = () => {
                if (!this.records.has(notice) || notice._destroyed)
                    return;
                // Cinnamon 6.6 cannot destroy a banner during SHOWING/HIDING safely.
                if (this.tray._notification === notice && this.tray._notificationState !== this.api.State.SHOWN) {
                    if (++attempts < 100) {
                        entry.scope.later(50, run);
                        return;
                    }
                    entry.pending = false;
                    this.revision++;
                    this.fail('notification action', new Error('NotificationBusy'));
                    return;
                }
                try {
                    if (!activate)
                        notice.destroy(this.api.NotificationDestroyedReason.DISMISSED);
                    else if (button) {
                        if ((notice._actionArea?.get_children() || []).includes(button) && button.reactive !== false)
                            button.emit('clicked', 1);
                    }
                    else if (notice.actor?.reactive !== false)
                        notice.actor.emit('clicked', 1);
                }
                catch (error) {
                    this.fail('notification action', error);
                }
                entry.pending = false;
                this.invalidate();
            };
            run();
        }
        stop() {
            this.ready = false;
            this.error = '';
            for (const entry of this.records.values())
                entry.scope.destroy();
            this.records.clear();
            if (Array.isArray(this.tray?._controlCenterNotifications))
                this.tray._controlCenterNotifications = this.tray._controlCenterNotifications.filter((notice) => notice && !notice._destroyed && !notice.isTransient);
            this.integration?.destroy();
            this.integration = null;
            this.watched.clear();
            // The copies stay in the tray's session memory for the next instance or reload.
            this.held = [];
            this.invalidate();
        }
        destroy() {
            this.users.clear();
            this.stop();
            super.destroy();
        }
    }
    CC.NotificationsService = NotificationsService;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    // Theme-aware primitives: icons, labels, accents, tooltips and icon buttons.
    const opticalSizes = new Map();
    /** Forget measured icon sizes (the icon theme changed). */
    function clearOpticalIconSizes() { opticalSizes.clear(); }
    CC.clearOpticalIconSizes = clearOpticalIconSizes;
    /**
     * The icon size whose drawn glyph is closest to `glyph` pixels. Icon themes pad their
     * symbolic artwork very differently: at 24px Papirus draws a 14px glyph, Mint-Y and Adwaita
     * about 22px. Measured once per theme from the alpha channel; `fallback` if anything fails.
     */
    function opticalIconSize(names, glyph, fallback, min = 16, max = 32) {
        return opticalIcon(names, glyph, fallback, min, max).size;
    }
    CC.opticalIconSize = opticalIconSize;
    /** Like opticalIconSize, plus the glyph actually drawn at that size (0 when unknown). */
    function opticalIcon(names, glyph, fallback, min = 16, max = 32) {
        let theme = null, key = '';
        try {
            const Gtk = imports.gi.Gtk;
            theme = Gtk.IconTheme.get_default();
            const themeName = Gtk.Settings.get_default()?.gtk_icon_theme_name || '';
            key = [themeName, glyph, min, max, ...names].join('\0');
            const known = opticalSizes.get(key);
            if (known !== undefined)
                return known;
            const measure = (name, size) => {
                const pixbuf = theme.load_icon(name, size, Gtk.IconLookupFlags.FORCE_SIZE);
                if (!pixbuf?.get_has_alpha?.())
                    return 0;
                const width = pixbuf.get_width(), height = pixbuf.get_height(), stride = pixbuf.get_rowstride();
                const channels = pixbuf.get_n_channels(), pixels = pixbuf.get_pixels();
                let x0 = width, x1 = -1, y0 = height, y1 = -1;
                for (let y = 0; y < height; y++)
                    for (let x = 0; x < width; x++)
                        if (pixels[y * stride + x * channels + 3] > 40) {
                            if (x < x0)
                                x0 = x;
                            if (x > x1)
                                x1 = x;
                            if (y < y0)
                                y0 = y;
                            if (y > y1)
                                y1 = y;
                        }
                return x1 < 0 ? 0 : Math.max(x1 - x0 + 1, y1 - y0 + 1);
            };
            let best = { size: fallback, glyph: 0 }, bestError = Infinity;
            for (let size = min; size <= max; size++) {
                const glyphs = names.map(name => measure(name, size)).filter(value => value > 0).sort((a, b) => a - b);
                if (!glyphs.length)
                    continue;
                const drawn = glyphs[Math.floor(glyphs.length / 2)], error = Math.abs(drawn - glyph);
                if (error < bestError) {
                    best = { size, glyph: drawn };
                    bestError = error;
                }
            }
            opticalSizes.set(key, best);
            return best;
        }
        catch (_error) {
            const failed = { size: fallback, glyph: 0 };
            if (key)
                opticalSizes.set(key, failed);
            return failed;
        }
    }
    CC.opticalIcon = opticalIcon;
    function horizontalInset(actor, fallback = 0) {
        if (!actor?.get_stage?.())
            return fallback;
        try {
            const node = actor.get_theme_node();
            if (typeof node?.get_horizontal_padding !== 'function' && typeof node?.get_padding !== 'function')
                return fallback;
            const scale = global.ui_scale || 1;
            const padding = typeof node.get_horizontal_padding === 'function' ? node.get_horizontal_padding() :
                ((node.get_padding(CC.St.Side.LEFT) || 0) + (node.get_padding(CC.St.Side.RIGHT) || 0));
            const border = typeof node.get_border_width === 'function' ?
                ((node.get_border_width(CC.St.Side.LEFT) || 0) + (node.get_border_width(CC.St.Side.RIGHT) || 0)) : 0;
            const total = padding + border;
            return Number.isFinite(total) && total >= 0 ? Math.round(total / scale) : fallback;
        }
        catch (_error) {
            return fallback;
        }
    }
    CC.horizontalInset = horizontalInset;
    function constrainTooltip(bubble, area) {
        if (!area)
            return;
        const node = bubble.get_theme_node();
        const marginX = node.get_margin(CC.St.Side.LEFT) + node.get_margin(CC.St.Side.RIGHT);
        const marginY = node.get_margin(CC.St.Side.TOP) + node.get_margin(CC.St.Side.BOTTOM);
        const width = Math.min(area.width, Math.ceil(bubble.get_preferred_width(-1)[1]));
        const height = Math.min(area.height, Math.ceil(bubble.get_preferred_height(width)[1]));
        // Preferred sizes include theme margins; explicit actor sizes do not.
        bubble.set_size(Math.max(1, width - marginX), Math.max(1, height - marginY));
        bubble.set_position(Math.round(CC.clamp(bubble.x, area.x, area.x + area.width - width)), Math.round(CC.clamp(bubble.y, area.y, area.y + area.height - height)));
    }
    CC.constrainTooltip = constrainTooltip;
    class BatteryTooltip extends imports.ui.tooltips.Tooltip {
        constructor(item, text, anchor = null) {
            super(item, text);
            this.anchor = anchor;
        }
        set_text(text) {
            if (this._tooltip.get_text() === text)
                return;
            super.set_text(text);
            if (this.visible)
                this.show();
        }
        show() {
            if (!this.item.mapped) {
                this.hide();
                return;
            }
            this._tooltip.set_size(-1, -1);
            super.show();
            if (!this.visible)
                return;
            const area = CC.Main.layoutManager.findMonitorForActor(this.item);
            if (this.anchor && area) {
                const [x, y] = this.anchor.get_transformed_position(), [width, height] = this.anchor.get_transformed_size();
                const bubbleWidth = Math.min(area.width, this._tooltip.get_preferred_width(-1)[1]);
                const bubbleHeight = Math.min(area.height, this._tooltip.get_preferred_height(bubbleWidth)[1]);
                const gap = 6 * (global.ui_scale || 1), below = y + height + gap;
                this._tooltip.set_position(x + (width - bubbleWidth) / 2, below + bubbleHeight <= area.y + area.height ? below : y - gap - bubbleHeight);
            }
            constrainTooltip(this._tooltip, area);
        }
    }
    CC.BatteryTooltip = BatteryTooltip;
    function icon(name, size = 18) {
        const image = new CC.St.Icon({ icon_type: CC.St.IconType.SYMBOLIC, icon_size: size, y_align: CC.Clutter.ActorAlign.CENTER });
        setIcon(image, name);
        return image;
    }
    CC.icon = icon;
    /** Shows a theme icon, or one of the applet's own glyphs from its file. */
    function setIcon(image, name) {
        const path = CC.packagedGlyph(name);
        if (path)
            image.gicon = new CC.Gio.FileIcon({ file: CC.Gio.File.new_for_path(path) });
        else
            image.icon_name = name;
    }
    CC.setIcon = setIcon;
    /** Icons may be dimmed with opacity. TEXT never is: opacity forces offscreen
     *  rendering and tints sub-pixel antialiased glyphs (blue/beige fringes). */
    CC.DIM_OPACITY = 175;
    function label(text = '', styleClass = '', dim = false) {
        const actor = new CC.St.Label({ text, style_class: styleClass, y_align: CC.Clutter.ActorAlign.CENTER, x_expand: true });
        actor.clutter_text.ellipsize = CC.Pango.EllipsizeMode.END;
        if (dim)
            actor.add_style_class_name('cc-dim');
        return actor;
    }
    CC.label = label;
    /** Each popup owns its palette, including widgets temporarily detached by pagination. */
    class UIStyle {
        constructor() {
            this.dimCss = '';
            this.dimmed = new Set();
            this.textCss = '';
            this.accent = null;
            /** Tiles draw a bare glyph (default) instead of a glyph inside a filled circle. */
            this.plainTileIcons = true;
            /** A bare ON glyph takes the accent color; off, it keeps the theme text color like OFF glyphs. */
            this.colorTileIcons = true;
            /** The theme paints the active tile itself: an accent-colored glyph would vanish on it. */
            this.themeOwnsTiles = false;
            /** Accent for bare glyphs, made readable on the theme's own background. */
            this.glyphCss = null;
        }
        label(text = '', styleClass = '', dim = false) {
            const actor = label(text, styleClass, dim);
            if (!dim)
                return actor;
            const apply = actor.set_style.bind(actor);
            let css = '';
            const compose = () => (css + (css && this.dimCss ? ' ' : '') + this.dimCss) || null;
            actor.set_style = (value) => { css = value || ''; apply(compose()); };
            actor.refreshDim = () => apply(compose());
            this.dimmed.add(actor);
            actor.connect('destroy', () => this.dimmed.delete(actor));
            actor.refreshDim();
            return actor;
        }
        setDimColor(color) {
            const css = color ? 'color: ' + color + '; ' : '';
            if (css === this.dimCss)
                return;
            this.dimCss = css;
            for (const actor of this.dimmed)
                actor.refreshDim();
        }
        setAccent(accent, foreground) {
            this.accent = accent;
            this.glyphCss = accent && 'color: ' + readableAccent(accent, foreground) + ';';
        }
        setTextColor(color) { this.textCss = color ? 'color: ' + color + '; ' : ''; }
        activeTint(active) {
            return active && this.accent ? 'background-color: ' + this.accent.tint + '; ' : '';
        }
        /**
         * Tile icon: bare glyph by default (accent-colored when on; the tile surface itself also
         * changes), or, as an option, the glyph inside a circle filled with the accent.
         */
        paintTileIcon(badge, glyph, active) {
            if (!this.plainTileIcons) {
                this.paintActive(badge, glyph, active);
                return;
            }
            badge.change_style_pseudo_class('active', active);
            badge.set_style(null);
            glyph.set_style(active && this.colorTileIcons && !this.themeOwnsTiles ? this.glyphCss : null);
        }
        /** Row icons inside pages follow the tile icon style (bare glyph, without color, or circle). */
        paintListIcon(glyph, active) {
            if (!this.plainTileIcons) {
                this.paintActive(glyph, glyph, active);
                return;
            }
            glyph.change_style_pseudo_class('active', active);
            glyph.set_style(active && this.colorTileIcons ? this.glyphCss : null);
        }
        paintActive(surface, glyph, active) {
            surface.change_style_pseudo_class('active', active);
            const paint = active && this.accent;
            const background = paint ? 'background-color: ' + paint.background + '; ' : null;
            const foreground = paint ? 'color: ' + paint.foreground + '; ' : null;
            surface.set_style(surface === glyph ? (background && foreground ? background + foreground : background || foreground) : background);
            if (surface !== glyph)
                glyph.set_style(foreground);
        }
    }
    CC.UIStyle = UIStyle;
    function rgba(r, g, b, a) { return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')'; }
    function luminance(color) {
        const [r, g, b] = color.map(value => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    function blend(from, to, amount) {
        return from.map((value, index) => Math.round(value * (1 - amount) + to[index] * amount));
    }
    /** Typical row surface behind text of this color: St cannot tell the color of a theme's background image. */
    function surfaceFor(text) { const level = luminance(text) > 0.18 ? 36 : 224; return [level, level, level]; }
    /** The same surface when active: it carries the accent's tint. */
    function activeSurface(text, accent) { return blend(surfaceFor(text), channels(accent.background), 0.16); }
    function channels(color) { return (color.match(/[\d.]+/g) || []).slice(0, 3).map(Number); }
    /** Smallest share of `text` in the mix from `color` to `text` that reaches the contrast `ratio` on `surface`. */
    function readableShare(color, text, surface, ratio, start = 0) {
        const base = luminance(surface);
        for (let share = start; share < 1; share += 0.04) {
            const value = luminance(blend(color, text, share));
            if ((Math.max(value, base) + 0.05) / (Math.min(value, base) + 0.05) >= ratio)
                return share;
        }
        return 1;
    }
    /** The accent itself where it reads well (3:1); on light themes, darkened toward the text color until it does. */
    function readableAccent(accent, foreground) {
        const text = channels(foreground), color = channels(accent.background);
        if (text.length < 3)
            return accent.background;
        const [r, g, b] = blend(color, text, readableShare(color, text, activeSurface(text, accent), 3));
        return rgba(r, g, b, 1);
    }
    /** Softer than the title, but still 4.5:1 on resting and active rows (light themes need a little more than 0.68). */
    function secondaryText(foreground, accent) {
        const text = channels(foreground), surfaces = [surfaceFor(text), ...(accent ? [activeSurface(text, accent)] : [])];
        const share = Math.max(...surfaces.map(surface => readableShare(surface, text, surface, 4.5, 0.68)));
        return rgba(text[0], text[1], text[2], Number(share.toFixed(2)));
    }
    CC.secondaryText = secondaryText;
    function accentFrom(r, g, b) {
        // White glyphs need 3:1 contrast; brighter surfaces use dark glyphs.
        const light = luminance([r, g, b]) > 0.3;
        // A neutral accent (white/grey slider) cannot tell ON from OFF by color alone.
        const chromatic = (Math.max(r, g, b) - Math.min(r, g, b)) / 255 >= 0.18;
        return { background: rgba(r, g, b, 1), foreground: light ? 'rgba(0,0,0,0.87)' : 'rgba(255,255,255,1)',
            tint: rgba(r, g, b, 0.16), chromatic };
    }
    CC.accentFrom = accentFrom;
    /** Parses the colorchooser value ("rgb(r,g,b)" / "rgba(...)" / "#rrggbb"). */
    function accentFromCss(value) {
        const text = String(value || '');
        const rgb = /^\s*rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(text);
        if (rgb)
            return accentFrom(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]));
        const hex = /^\s*#([0-9a-f]{6})/i.exec(text);
        return hex ? accentFrom(parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16)) : null;
    }
    CC.accentFromCss = accentFromCss;
    /**
     * Reads the ACTIVE Cinnamon theme: the text color (for dimmed secondary text) and
     * the slider's active color, which Mint-Y and the default theme define as their
     * accent. A selected popup item is NOT used: Mint-Y paints it neutral grey.
     * Any failure leaves the stylesheet's neutral fallbacks in charge.
     */
    function probeTheme(root, slider) {
        const palette = { accent: null, dim: null, text: null, ownColors: false, foreground: '', sliderFallback: false };
        try {
            const foreground = root.get_theme_node().get_foreground_color();
            if (foreground) {
                palette.foreground = [foreground.red, foreground.green, foreground.blue, foreground.alpha].join(',');
                palette.dim = secondaryText(palette.foreground, null);
                palette.text = rgba(foreground.red, foreground.green, foreground.blue, 1);
                const [hasCssLabels, cssLabels] = root.get_theme_node().lookup_double('-cc-use-css-label-colors', false);
                palette.ownColors = Boolean(hasCssLabels && cssLabels === 1);
                root.change_style_pseudo_class('css-labels', palette.ownColors);
                if (palette.ownColors)
                    palette.dim = null;
            }
        }
        catch (_error) { /* neutral fallback */ }
        // Read the theme's own slider: the probe slider may carry our inline style (a muted level
        // is painted grey, a custom accent replaces the fill), which would hide the theme's color.
        const inline = slider.style;
        try {
            if (inline)
                slider.set_style(null);
            const node = slider.get_theme_node();
            // get_color() logs a warning for each color the theme leaves out.
            const read = (name) => { const [found, value] = node.lookup_color(name, false); return found ? value : null; };
            const color = read('-slider-active-background-color');
            if (color && color.alpha >= 100)
                palette.accent = accentFrom(color.red, color.green, color.blue);
            const track = read('-slider-background-color');
            palette.sliderFallback = !track?.alpha && !color?.alpha;
        }
        catch (_error) { /* neutral fallback */ }
        finally {
            if (inline)
                slider.set_style(inline);
        }
        return palette;
    }
    CC.probeTheme = probeTheme;
    /** Opacity of a disabled icon button: themes only drop its background, leaving a full-contrast glyph. */
    CC.DISABLED_OPACITY = 115;
    /**
     * Keyboard focus on an actor that just stopped accepting it would fall to the popup root and the
     * next Tab would restart at the top: hand it to the next control (or the previous one at the end).
     */
    function passFocusOn(actor, fallback = null) {
        // St navigates from a child of the container it is asked on, skipping the rest of that
        // child's subtree; so search outward one container at a time, nearest controls first.
        const ancestors = [];
        for (let parent = actor.get_parent?.(); parent; parent = parent.get_parent?.()) {
            ancestors.push(parent);
            if (parent.has_style_class_name?.('cc-root'))
                break;
        }
        const root = ancestors[ancestors.length - 1];
        if (!root)
            return;
        const moved = () => { const focus = global.stage.get_key_focus(); return focus !== actor && !actor.contains?.(focus); };
        try {
            // Cinnamon's St has no DirectionType: navigate_focus takes Gtk's.
            const Direction = imports.gi.Gtk.DirectionType;
            for (const direction of [Direction.TAB_FORWARD, Direction.TAB_BACKWARD])
                for (const container of ancestors)
                    if (container.navigate_focus?.(actor, direction, false) && moved())
                        return;
        }
        catch (_error) { /* Fall back below. */ }
        // Never leave focus on a control that no longer accepts it.
        if (!moved())
            (fallback ?? root).grab_key_focus?.();
    }
    CC.passFocusOn = passFocusOn;
    /** Writes a property only when it changes. Reading one takes under 1 µs, but every write takes about
     *  30 µs even with the same value (GObject notifies all listeners), and a refresh sets hundreds. */
    function put(object, property, value) {
        if (object[property] !== value)
            object[property] = value;
    }
    CC.put = put;
    const enabledStates = new WeakMap();
    /** dimmed: show it as unavailable. A row that is simply the current choice is disabled but not dimmed. */
    function enable(actor, enabled, focusFallback = null, dimmed = !enabled) {
        const state = enabled + ':' + dimmed;
        if (enabledStates.get(actor) === state && actor.reactive === enabled && actor.can_focus === enabled)
            return;
        enabledStates.set(actor, state);
        const focused = !enabled && actor.can_focus && global.stage?.get_key_focus?.() === actor;
        if (!enabled) {
            actor.fake_release?.();
            actor.set_hover?.(false);
        }
        put(actor, 'reactive', enabled);
        put(actor, 'can_focus', enabled);
        if (focused)
            passFocusOn(actor, focusFallback);
        actor.change_style_pseudo_class('insensitive', dimmed);
        // Decorative icons (redundant to assistive technology) are not actions and keep their contrast.
        if (actor.has_style_class_name?.('cc-icon-button') && actor.accessible_role !== CC.Atk.Role.REDUNDANT_OBJECT)
            actor.opacity = enabled ? 255 : CC.DISABLED_OPACITY;
    }
    CC.enable = enable;
    function setChecked(button, checked) {
        button.checked = checked;
        if (checked)
            button.add_accessible_state(CC.Atk.StateType.CHECKED);
        else
            button.remove_accessible_state(CC.Atk.StateType.CHECKED);
    }
    CC.setChecked = setChecked;
    function describe(actor, text) {
        const accessible = actor.get_accessible();
        // Atk.Action shadows the object's description method on native buttons.
        if (accessible && CC.Atk.Object.prototype.get_description.call(accessible) !== text)
            CC.Atk.Object.prototype.set_description.call(accessible, text);
    }
    CC.describe = describe;
    function buttonTooltip(button) {
        const tooltip = new BatteryTooltip(button, button.accessible_name || '');
        button.connect('notify::accessible-name', () => tooltip.set_text(button.accessible_name || ''));
    }
    CC.buttonTooltip = buttonTooltip;
    function iconButton(name, title, action) {
        const button = new CC.St.Button({ style_class: 'cc-icon-button', can_focus: true, track_hover: true,
            accessible_name: title, accessible_role: CC.Atk.Role.PUSH_BUTTON });
        button.set_child(icon(name, 16));
        button.connect('clicked', action);
        buttonTooltip(button);
        return button;
    }
    CC.iconButton = iconButton;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /*
     * Short, optional motion. Only opacity and translation change: never size, position in the
     * layout or parent, and nothing is driven by allocation or adjustment signals. Nothing runs
     * when Cinnamon's animations are off or the actor is not on screen.
     */
    const PAGE_SHIFT = 16, PAGE_TIME = 180, FADE_TIME = 150, PULSE_TIME = 1400;
    /** Slow work (creating a process, building long lists) waits this long so it never lands inside the motion. */
    CC.AFTER_FADE = 150, CC.AFTER_PAGE = PAGE_TIME + 60;
    /** Pages still sliding in: rows built with them arrive with the page, not one by one. */
    const entering = new WeakSet();
    function motionAllowed(actor) {
        return Boolean(actor?.mapped) && !actor.is_finalized?.() && CC.St.Settings.get().animations_enabled !== false;
    }
    CC.motionAllowed = motionAllowed;
    /** Ends any motion and leaves the actor fully visible in its place. */
    function settleMotion(actor) {
        if (!actor || actor.is_finalized?.())
            return;
        actor.remove_all_transitions();
        entering.delete(actor);
        if (actor._ccMotionId) {
            actor.disconnect(actor._ccMotionId);
            actor._ccMotionId = 0;
        }
        actor.opacity = 255;
        actor.translation_x = 0;
    }
    CC.settleMotion = settleMotion;
    function run(actor, params, done) {
        // A closed popup can stop the frame clock mid-way; never keep a page half-transparent.
        actor._ccMotionId = actor.connect('notify::mapped', () => { if (!actor.mapped)
            settleMotion(actor); });
        actor.ease({ ...params, mode: CC.Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => {
                if (actor._ccMotionId) {
                    actor.disconnect(actor._ccMotionId);
                    actor._ccMotionId = 0;
                }
                done?.();
            } });
    }
    /** direction > 0: forward, the page comes from the trailing side; < 0: back. */
    function enterPage(actor, direction) {
        settleMotion(actor);
        if (!motionAllowed(actor))
            return;
        const rtl = actor.get_direction?.() === CC.St.TextDirection.RTL;
        entering.add(actor);
        actor.opacity = 0;
        actor.translation_x = (direction < 0 ? -1 : 1) * (rtl ? -1 : 1) * PAGE_SHIFT * (global.ui_scale || 1);
        run(actor, { opacity: 255, translation_x: 0, duration: PAGE_TIME }, () => entering.delete(actor));
    }
    CC.enterPage = enterPage;
    /** Fades an actor in. `gate` decides whether motion is allowed (an actor just added may not be mapped yet). */
    function fadeIn(actor, gate = actor) {
        settleMotion(actor);
        if (!motionAllowed(gate) || withinEnteringPage(gate))
            return;
        actor.opacity = 0;
        run(actor, { opacity: 255, duration: FADE_TIME });
    }
    CC.fadeIn = fadeIn;
    function withinEnteringPage(actor) {
        for (let current = actor; current; current = current.get_parent?.())
            if (entering.has(current))
                return true;
        return false;
    }
    /** Gently dims and restores an icon while something is in progress (e.g. connecting). */
    class Pulse {
        constructor(actor) {
            this.actor = actor;
            this.timeline = null;
            this.active = false;
            this.ids = [];
            this.settings = CC.St.Settings.get();
        }
        set(active) {
            if (active === this.active)
                return;
            this.active = active;
            if (active && !this.timeline) {
                this.timeline = new CC.Clutter.Timeline({ duration: PULSE_TIME, repeat_count: -1 });
                this.ids = [[this.timeline, this.timeline.connect('new-frame', () => {
                            const phase = this.timeline.get_elapsed_time() / PULSE_TIME;
                            this.actor.opacity = Math.round(255 * (0.7 + 0.3 * Math.cos(2 * Math.PI * phase)));
                        })], [this.actor, this.actor.connect('notify::mapped', () => this.sync())],
                    [this.settings, this.settings.connect('notify::animations-enabled', () => this.sync())],
                    [this.actor, this.actor.connect('destroy', () => this.destroy())]];
            }
            this.sync();
        }
        sync() {
            if (!this.timeline)
                return;
            if (this.active && motionAllowed(this.actor)) {
                if (!this.timeline.is_playing()) {
                    this.actor.remove_all_transitions();
                    this.timeline.start();
                }
            }
            else {
                this.timeline.stop();
                if (!this.actor.is_finalized?.())
                    this.actor.opacity = 255;
            }
        }
        destroy() {
            this.timeline?.stop();
            for (const [object, id] of this.ids)
                object.disconnect(id);
            this.ids = [];
            this.timeline = null;
            this.active = false;
        }
    }
    CC.Pulse = Pulse;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    // Refresh buttons, home tiles and toggle rows.
    class RefreshButton {
        constructor(title, status, action) {
            this.title = title;
            this.status = status;
            this.glyph = CC.icon('view-refresh-symbolic', 16);
            this.timeline = new CC.Clutter.Timeline({ duration: 900, repeat_count: -1 });
            this.scope = new CC.Scope();
            this.settings = CC.St.Settings.get();
            this.phase = 'idle';
            this.resetId = 0;
            this.targetIcon = '';
            this.actor = new CC.St.Button({ style_class: 'cc-icon-button cc-refresh-action', can_focus: true,
                track_hover: true, accessible_role: CC.Atk.Role.PUSH_BUTTON });
            // St.Bin's x_align property uses St.Align, unlike the actor setter.
            this.actor.set_x_align(CC.Clutter.ActorAlign.END);
            this.glyph.set_pivot_point(0.5, 0.5);
            this.actor.set_child(this.glyph);
            this.tooltip = new CC.BatteryTooltip(this.actor, title);
            this.actor.connect('clicked', () => { action(); this.update(); });
            this.scope.connect(this.timeline, 'new-frame', () => {
                this.glyph.rotation_angle_z = this.timeline.get_elapsed_time() * 360 / 900;
            });
            this.scope.connect(this.actor, 'notify::mapped', () => this.update());
            this.scope.connect(this.settings, 'notify::animations-enabled', () => this.update());
            this.actor.connect('destroy', () => {
                this.glyph.remove_all_transitions();
                this.timeline.stop();
                this.scope.destroy();
                this.tooltip.destroy();
            });
            this.update();
        }
        update() {
            if (this.phase !== this.status.phase) {
                this.scope.cancel(this.resetId);
                this.phase = this.status.phase;
                this.resetId = this.phase === 'done' ? this.scope.later(1200, () => {
                    this.resetId = 0;
                    this.update();
                }) : 0;
            }
            const phase = this.phase === 'done' && !this.resetId ? 'idle' : this.phase;
            const message = phase === 'running' ? CC._('Updating...') : phase === 'done' ?
                (this.status.message || CC._('Updated')) : phase === 'error' ? CC._('Refresh failed') : CC._('Refresh');
            this.changeIcon(phase === 'done' ? 'object-select-symbolic' : phase === 'error' ?
                'dialog-warning-symbolic' : 'view-refresh-symbolic');
            CC.put(this.actor, 'accessible_name', this.title + ': ' + message);
            this.tooltip.set_text(this.title + (this.status.message ? '\n' + this.status.message : ''));
            this.actor.change_style_pseudo_class('busy', phase === 'running');
            if (phase === 'running')
                this.actor.add_accessible_state(CC.Atk.StateType.BUSY);
            else
                this.actor.remove_accessible_state(CC.Atk.StateType.BUSY);
            this.syncAnimation();
        }
        changeIcon(name) {
            const animate = this.actor.mapped && this.settings.animations_enabled;
            if (name === this.targetIcon && (animate ||
                (this.glyph.icon_name === name && this.glyph.opacity === 255 &&
                    this.glyph.rotation_angle_z === 0 && !this.timeline.is_playing())))
                return;
            this.targetIcon = name;
            this.glyph.remove_all_transitions();
            // Swap while invisible so the old arrow never snaps upright on screen.
            const replace = () => {
                this.glyph.icon_name = this.targetIcon;
                this.glyph.rotation_angle_z = 0;
                this.syncAnimation();
            };
            if (!animate) {
                replace();
                this.glyph.opacity = 255;
                return;
            }
            this.glyph.ease({ opacity: 0, duration: 100, mode: CC.Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => {
                    if (!this.scope.alive)
                        return;
                    replace();
                    this.glyph.ease({ opacity: 255, duration: 150, mode: CC.Clutter.AnimationMode.EASE_OUT_QUAD,
                        onComplete: () => { if (!this.scope.alive)
                            return; } });
                } });
        }
        syncAnimation() {
            if (this.status.phase === 'running' && this.glyph.icon_name === 'view-refresh-symbolic' &&
                this.actor.mapped && this.settings.animations_enabled) {
                if (!this.timeline.is_playing())
                    this.timeline.start();
            }
            else {
                this.timeline.stop();
                if (!this.actor.mapped || !this.settings.animations_enabled)
                    this.glyph.rotation_angle_z = 0;
            }
        }
    }
    CC.RefreshButton = RefreshButton;
    /** Quick actions and chevrons share a card surface but keep separate targets. */
    class Tile {
        constructor(action, details, asToggle = false, showNavigation = true, theme = new CC.UIStyle()) {
            this.asToggle = asToggle;
            this.theme = theme;
            this.indicator = null;
            this.tall = false;
            this.dense = false;
            this.shellWidth = 0;
            this.shellHeight = 60;
            this.contentHeight = 60;
            this.fitKey = '';
            this.tint = '';
            this.currentIcon = '';
            this.busy = false;
            this.actor = new CC.St.BoxLayout({ style_class: 'cc-tile-shell', reactive: false, x_expand: true,
                x_align: CC.Clutter.ActorAlign.FILL });
            this.main = new CC.St.Button({ style_class: 'cc-tile', can_focus: true, track_hover: true, x_expand: true, x_fill: true,
                y_expand: true, y_fill: true, accessible_role: asToggle ? CC.Atk.Role.TOGGLE_BUTTON : CC.Atk.Role.PUSH_BUTTON });
            const outer = new CC.St.BoxLayout({ style_class: 'cc-tile-body', x_expand: true });
            this.left = new CC.St.BoxLayout({ style_class: 'cc-tile-body', vertical: false, x_expand: true });
            // Icon slot: a bare glyph by default (accent-colored or, as 'mono', theme-colored when ON);
            // optionally a round, accent-filled badge (tile-icon-style 'circle').
            this.badge = new CC.St.BoxLayout({ style_class: 'cc-tile-badge', y_align: CC.Clutter.ActorAlign.CENTER,
                x_align: CC.Clutter.ActorAlign.START });
            this.image = CC.icon('preferences-system-symbolic', 16);
            this.image.x_expand = true;
            this.image.y_expand = true;
            this.image.x_align = CC.Clutter.ActorAlign.CENTER;
            this.badge.add_actor(this.image);
            this.pulse = new CC.Pulse(this.image);
            this.content = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-tile-content', x_expand: true,
                y_align: CC.Clutter.ActorAlign.CENTER });
            // Fill the column (text still starts at the left): an allocation taken from Muffin's
            // natural width can keep an earlier ellipsized width and cut the text with room to spare.
            this.title = this.theme.label('', 'cc-tile-title');
            this.title.x_align = CC.Clutter.ActorAlign.FILL;
            this.subtitle = this.theme.label('', 'cc-tile-subtitle', true);
            this.subtitle.x_align = CC.Clutter.ActorAlign.FILL;
            this.content.add_actor(this.title);
            this.content.add_actor(this.subtitle);
            this.left.add_actor(this.badge);
            this.left.add_actor(this.content);
            outer.add_actor(this.left);
            if (!details && !asToggle && showNavigation) {
                this.indicator = CC.icon('go-next-symbolic', 13);
                this.indicator.add_style_class_name('cc-navigate-icon');
                this.indicator.opacity = CC.DIM_OPACITY;
                outer.add_actor(this.indicator);
            }
            this.main.set_child(outer);
            this.main.connect('clicked', action);
            this.actor.add_actor(this.main);
            if (asToggle)
                CC.buttonTooltip(this.main);
            this.arrow = details ? new CC.St.Button({ style_class: 'cc-tile-arrow', can_focus: true, track_hover: true,
                y_expand: true, y_fill: true, y_align: CC.Clutter.ActorAlign.FILL,
                accessible_role: CC.Atk.Role.PUSH_BUTTON }) : null;
            if (details) {
                this.main.add_style_class_name('cc-tile-split');
                const chevron = CC.icon('go-next-symbolic', 13);
                chevron.opacity = CC.DIM_OPACITY;
                this.arrow.set_child(chevron);
                this.arrow.connect('clicked', details);
                this.actor.add_actor(this.arrow);
                CC.buttonTooltip(this.arrow);
            }
        }
        /** Both density modes retain the horizontal alpha.9 icon/text alignment. */
        setLayout(tall) {
            if (tall === this.tall)
                return;
            this.tall = tall;
            for (const [actor, cls] of [[this.actor, 'cc-tile-tall'], [this.main, 'cc-tile-main-tall']]) {
                if (tall)
                    actor.add_style_class_name(cls);
                else
                    actor.remove_style_class_name(cls);
            }
        }
        get minimumHeight() { return this.shellHeight; }
        get naturalHeight() { return this.contentHeight; }
        matchHeight(height) {
            const next = Math.max(this.contentHeight, height);
            if (next === this.shellHeight)
                return;
            this.shellHeight = next;
            this.applyShell();
        }
        applyShell() {
            if (this.shellWidth > 0)
                this.actor.set_style('width: ' + this.shellWidth + 'px; min-height: ' + this.shellHeight + 'px;' + (this.tint ? ' ' + this.tint.trim() : ''));
        }
        /** dense: short screens trade some vertical padding before the popup scrolls (tall stays tall). */
        /** What decides the text height at a given width: the title and whether there is a second line. */
        get textKey() { return this.title.text + '\0' + this.subtitle.visible; }
        fit(width, tall = false, dense = false) {
            const w = Math.max(96, Math.floor(width)), narrow = w < 170;
            dense = dense && !tall;
            this.dense = dense;
            this.setLayout(tall);
            if (narrow)
                this.actor.add_style_class_name('cc-tile-narrow');
            else
                this.actor.remove_style_class_name('cc-tile-narrow');
            if (dense)
                this.actor.add_style_class_name('cc-tile-dense');
            else
                this.actor.remove_style_class_name('cc-tile-dense');
            const staged = Boolean(this.actor.get_stage());
            const key = JSON.stringify([w, tall, dense, this.title.text, this.subtitle.text, global.ui_scale, staged,
                // The system text size changes the font resolution, not the font name.
                CC.Clutter.get_default_backend?.()?.get_resolution?.(),
                ...[this.title, this.subtitle].map(text => staged ? text.get_theme_node().get_font?.()?.to_string() : '')]);
            if (key === this.fitKey)
                return;
            this.fitKey = key;
            this.shellWidth = w;
            // Narrow CSS keeps the icon, label and chevron within the cell.
            const reserved = narrow ? 24 + 4 + 10 + (this.arrow ? 26 : this.indicator ? 21 : 0)
                : this.arrow ? 86 : 80;
            const labelWidth = Math.max(24, w - reserved);
            const scale = global.ui_scale || 1, layout = this.title.clutter_text.get_layout().copy();
            layout.set_width(-1);
            layout.set_ellipsize(CC.Pango.EllipsizeMode.NONE);
            layout.set_text('Ag', -1);
            const lineHeight = layout.get_pixel_size()[1];
            let titleHeight = Math.ceil(lineHeight / scale);
            layout.set_text(this.title.text, -1);
            // Larger system text or a long name: a second line rather than a cut title.
            const wrap = narrow || layout.get_pixel_size()[0] > labelWidth * scale;
            this.title.clutter_text.line_wrap = wrap;
            this.title.clutter_text.line_wrap_mode = CC.Pango.WrapMode.WORD_CHAR;
            if (wrap) {
                layout.set_width(Math.floor(labelWidth * scale * CC.Pango.SCALE));
                titleHeight = Math.ceil(Math.max(lineHeight, Math.min(lineHeight * 2, layout.get_pixel_size()[1])) / scale);
            }
            this.title.set_style('max-width: ' + labelWidth + 'px;' + (wrap ? ' height: ' + titleHeight + 'px;' : ''));
            this.subtitle.set_style('max-width: ' + labelWidth + 'px;');
            CC.put(this.subtitle, 'visible', Boolean(this.subtitle.text));
            const subtitle = this.subtitle.clutter_text.get_layout().copy();
            subtitle.set_width(-1);
            subtitle.set_text(this.subtitle.text, -1);
            const subtitleHeight = this.subtitle.visible ? Math.ceil(subtitle.get_pixel_size()[1] / scale) + 3 : 0;
            // The scroll viewport may shrink a row unless its content is also its minimum.
            this.contentHeight = Math.max(tall ? 88 : dense ? 52 : 60, titleHeight + subtitleHeight + (tall && !wrap ? 28 : dense ? 12 : 16));
            if (staged)
                this.contentHeight = Math.max(this.contentHeight, Math.ceil(this.main.get_preferred_height(-1)[1] / scale));
            this.shellHeight = this.contentHeight;
            this.applyShell();
        }
        update(state) {
            if (state.icon !== this.currentIcon) {
                const first = !this.currentIcon;
                this.currentIcon = state.icon;
                if (state.icon.startsWith('/'))
                    this.image.gicon = CC.Gio.FileIcon.new(CC.Gio.File.new_for_path(state.icon));
                else
                    this.image.icon_name = state.icon;
                if (!first && !this.busy)
                    CC.fadeIn(this.image);
            }
            this.busy = Boolean(state.busy);
            this.pulse.set(this.busy);
            const textChanged = this.title.text !== state.title || this.subtitle.text !== state.subtitle;
            if (this.title.text !== state.title)
                CC.put(this.title, 'text', state.title);
            if (this.subtitle.text !== state.subtitle)
                CC.put(this.subtitle, 'text', state.subtitle);
            if (this.shellWidth && textChanged)
                this.fit(this.shellWidth, this.tall, this.dense);
            this.actor.change_style_pseudo_class('active', state.active);
            this.actor.change_style_pseudo_class('inactive', !state.active);
            this.tint = this.theme.activeTint(state.active);
            this.applyShell();
            const plain = this.theme.plainTileIcons;
            // 22 is a standard icon size that themes draw natively; Papirus's 24 px asset has more
            // padding and draws a smaller glyph (14 px) than its 22 px one (16 px).
            this.image.icon_size = plain ? 22 : 16;
            this.theme.paintTileIcon(this.badge, this.image, state.active);
            const checked = state.checked ?? state.active;
            CC.put(this.main, 'accessible_name', this.asToggle ? state.actionDescription ||
                state.title + ': ' + (checked ? CC._('Turn off') : CC._('Turn on')) :
                this.indicator ? CC._('Open') + ' ' + state.title : state.title + ': ' + state.subtitle);
            CC.describe(this.main, state.subtitle);
            if (this.asToggle)
                CC.setChecked(this.main, checked);
            if (this.arrow)
                CC.put(this.arrow, 'accessible_name', state.title + ' - ' + CC._('More options'));
            CC.enable(this.main, state.enabled);
        }
    }
    CC.Tile = Tile;
    /** A non-clickable row with the actual Cinnamon-themed switch as the hit target. */
    class ToggleRow {
        constructor(onToggle, theme = new CC.UIStyle()) {
            this.theme = theme;
            this.actor = new CC.St.BoxLayout({ style_class: 'cc-toggle-row', reactive: false, x_expand: true });
            this.image = CC.icon('preferences-system-symbolic', 16);
            this.image.add_style_class_name('cc-list-icon');
            this.actor.add_actor(this.image);
            this.textColumn = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-list-text', x_expand: true });
            this.title = this.theme.label('', 'cc-list-name');
            this.detail = this.theme.label('', 'cc-meta-text', true);
            this.textColumn.add_actor(this.title);
            this.textColumn.add_actor(this.detail);
            this.actor.add_actor(this.textColumn);
            // A real PopupMenu.Switch automatically draws its ON/OFF appearance
            // using the selected Cinnamon theme (including Mint-Y variations).
            this.switchControl = new CC.PopupMenu.Switch(false);
            this.switchControl.actor.add_style_class_name('toggle-switch-intl');
            this.switchControl.actor.remove_style_class_name('toggle-switch-us');
            this.switchControl.actor.accessible_role = CC.Atk.Role.REDUNDANT_OBJECT;
            this.button = new CC.St.Button({ style_class: 'cc-toggle-hit', can_focus: true,
                accessible_role: CC.Atk.Role.CHECK_BOX });
            this.button.set_child(this.switchControl.actor);
            this.button.connect('clicked', onToggle);
            this.actor.add_actor(this.button);
        }
        fit(width) {
            const w = Math.max(154, Math.floor(width));
            const contentWidth = Math.max(80, w - CC.horizontalInset(this.actor, 20));
            this.actor.set_style('width: ' + contentWidth + 'px;');
            // The theme may change the native switch dimensions. Leave a generous
            // fixed budget and ellipsize the descriptive text, never the switch.
            CC.put(this.image, 'visible', w >= 220);
            this.textColumn.set_style('width: ' + Math.max(35, contentWidth - (this.image.visible ? 116 : 76)) + 'px;');
        }
        update(title, detail, iconName, active, enabled = true) {
            CC.put(this.title, 'text', title);
            CC.put(this.detail, 'text', detail);
            this.image.icon_name = iconName;
            this.switchControl.setToggleState(active);
            CC.setChecked(this.button, active);
            this.actor.change_style_pseudo_class('active', active);
            this.theme.paintListIcon(this.image, active);
            this.actor.change_style_pseudo_class('insensitive', !enabled);
            CC.put(this.button, 'accessible_name', title + ': ' + (active ? CC._('Turn off') : CC._('Turn on')));
            CC.describe(this.button, detail);
            CC.enable(this.button, enabled);
        }
    }
    CC.ToggleRow = ToggleRow;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    // Sliders, level controls and the media timeline.
    function scrollUp(event) {
        const direction = event.get_scroll_direction();
        if (direction === CC.Clutter.ScrollDirection.UP)
            return true;
        if (direction === CC.Clutter.ScrollDirection.DOWN)
            return false;
        if (CC.Clutter.ScrollDirection.SMOOTH !== undefined && direction === CC.Clutter.ScrollDirection.SMOOTH &&
            typeof event.get_scroll_delta === 'function') {
            const [, dy] = event.get_scroll_delta();
            if (dy < -0.05)
                return true;
            if (dy > 0.05)
                return false;
        }
        return null;
    }
    class BacklightSlider extends CC.SliderAPI.Slider {
        constructor(step) {
            super(0);
            this.step = step;
        }
        _onScrollEvent(_actor, event) {
            const up = scrollUp(event);
            if (up !== null)
                this.step(up);
            return CC.Clutter.EVENT_STOP;
        }
        _onKeyPressEvent(actor, event) {
            const key = event.get_key_symbol();
            if (key === CC.Clutter.KEY_Left || key === CC.Clutter.KEY_Right) {
                const rtl = this.actor?.get_direction?.() === CC.St.TextDirection.RTL;
                this.step((key === CC.Clutter.KEY_Right) !== rtl);
                return CC.Clutter.EVENT_STOP;
            }
            return super._onKeyPressEvent(actor, event);
        }
    }
    /** Keep Cinnamon's themed painting and drag lifecycle; only the axis changes. */
    class VerticalSlider extends CC.SliderAPI.Slider {
        constructor(step = null) {
            super(0);
            this.step = step;
            this.vertical = true;
            /** Vertical track length; short screens trade some of it before the popup scrolls. */
            this.track = 128;
            this.actor.set_direction(CC.St.TextDirection.LTR);
            this.syncScale();
            this.actor.add_accessible_state(CC.Atk.StateType.VERTICAL);
        }
        syncScale() {
            const scale = global.ui_scale || 1;
            this.actor.set_size(this.vertical ? Math.round(42 * scale) : -1, Math.round((this.vertical ? this.track : 26) * scale));
        }
        setTrack(length) {
            if (length === this.track)
                return;
            this.track = length;
            this.syncScale();
            // A fixed-size actor is measured without clearing its relayout flags, so Clutter stops a
            // second resize in the same pass at the slider: invalidate its row so the cards remeasure.
            this.actor.get_parent()?.queue_relayout?.();
        }
        setVertical(value) {
            this.vertical = value;
            this.syncScale();
            if (value)
                this.actor.add_accessible_state(CC.Atk.StateType.VERTICAL);
            else
                this.actor.remove_accessible_state(CC.Atk.StateType.VERTICAL);
        }
        _sliderRepaint(area) {
            if (!this.vertical) {
                super._sliderRepaint(area);
                return;
            }
            const [width, height] = area.get_surface_size(), cr = area.get_context();
            cr.translate(0, height);
            cr.rotate(-Math.PI / 2);
            super._sliderRepaint({ get_context: () => cr, get_surface_size: () => [height, width],
                get_theme_node: () => area.get_theme_node() });
        }
        _moveHandle(x, y) {
            if (!this.vertical) {
                super._moveHandle(x, y);
                return;
            }
            const [ok, _localX, localY] = this.actor.transform_stage_point(x, y);
            if (!ok)
                return;
            const radius = this.actor.get_theme_node().get_length('-slider-handle-radius');
            this.setValue(1 - CC.clamp((localY - radius) / Math.max(1, this.actor.height - 2 * radius)));
            this.emit('value-changed', this.value);
        }
        _onScrollEvent(actor, event) {
            const up = this.step ? scrollUp(event) : null;
            if (up !== null) {
                this.step(up);
                return CC.Clutter.EVENT_STOP;
            }
            return super._onScrollEvent(actor, event);
        }
        _onKeyPressEvent(actor, event) {
            const key = event.get_key_symbol();
            if (!this.vertical) {
                if (this.step && [CC.Clutter.KEY_Left, CC.Clutter.KEY_Right].includes(key)) {
                    this.step(key === CC.Clutter.KEY_Right);
                    return CC.Clutter.EVENT_STOP;
                }
                return super._onKeyPressEvent(actor, event);
            }
            if (![CC.Clutter.KEY_Up, CC.Clutter.KEY_Down, CC.Clutter.KEY_Left, CC.Clutter.KEY_Right].includes(key))
                return CC.Clutter.EVENT_PROPAGATE;
            const up = key === CC.Clutter.KEY_Up || key === CC.Clutter.KEY_Right;
            if (this.step)
                this.step(up);
            else {
                this.setValue(CC.clamp(this.value + (up ? .05 : -.05)));
                this.emit('value-changed', this.value);
                this.emit('drag-end');
            }
            return CC.Clutter.EVENT_STOP;
        }
    }
    CC.VerticalSlider = VerticalSlider;
    function sliderAccessible(slider) {
        const factory = CC.St.GenericAccessible?.new_for_actor;
        // Cinnamon 6.6 lacks this native factory; its slider still exposes role/name and keyboard input.
        if (typeof factory !== 'function')
            return null;
        const accessible = factory(slider.actor), scope = new CC.Scope();
        scope.connect(accessible, 'get-current-value', () => CC.clamp(slider.value) * 100);
        scope.connect(accessible, 'get-minimum-value', () => 0);
        scope.connect(accessible, 'get-maximum-value', () => 100);
        scope.connect(accessible, 'get-minimum-increment', () => 0);
        scope.connect(accessible, 'set-current-value', (_accessible, value) => {
            if (!Number.isFinite(value) || !slider.actor.reactive || slider.actor.mapped === false)
                return;
            slider.setValue(CC.clamp(value / 100));
            slider.emit('value-changed', slider.value);
        });
        slider.actor.set_accessible(accessible);
        slider.actor.connect('destroy', () => scope.destroy());
        return accessible;
    }
    function mediaTime(microseconds) {
        const seconds = Math.floor(Math.max(0, microseconds) / 1000000);
        const pad = (value) => String(value).padStart(2, '0');
        return seconds >= 3600 ? Math.floor(seconds / 3600) + ':' + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60)
            : Math.floor(seconds / 60) + ':' + pad(seconds % 60);
    }
    CC.mediaTime = mediaTime;
    /** Native slider; only its visible clock ticks, never a periodic D-Bus query. */
    class MediaTimeline {
        constructor(service, menu, theme) {
            this.service = service;
            this.menu = menu;
            this.actor = new CC.St.BoxLayout({ vertical: false, style_class: 'cc-media-position', x_expand: true, visible: false });
            this.slider = new CC.SliderAPI.Slider(0);
            this.scope = new CC.Scope();
            this.active = false;
            this.key = '';
            this.duration = 0;
            this.dragging = false;
            this.device = null;
            this.timer = 0;
            this.pending = 0;
            this.missingKey = '';
            this.missingTimer = 0;
            this.elapsed = theme.label('', 'cc-media-time', true);
            this.elapsed.x_expand = false;
            this.total = theme.label('', 'cc-media-time', true);
            this.total.x_expand = false;
            this.elapsed.clutter_text.ellipsize = this.total.clutter_text.ellipsize = CC.Pango.EllipsizeMode.NONE;
            this.slider.actor.x_expand = true;
            this.slider.actor.accessible_role = CC.Atk.Role.SLIDER;
            this.accessible = sliderAccessible(this.slider);
            this.actor.add_actor(this.elapsed);
            this.actor.add_actor(this.slider.actor);
            this.actor.add_actor(this.total);
            this.slider.connect('drag-begin', () => { this.dragging = true; menu.passEvents = true; });
            this.slider.connect('value-changed', (_slider, value) => {
                if (!this.slider.actor.reactive)
                    return;
                this.preview(CC.clamp(value));
                if (!this.dragging) {
                    this.scope.cancel(this.pending);
                    this.pending = this.scope.later(120, () => { this.pending = 0; this.commit(); });
                }
            });
            this.slider.connect('drag-end', () => {
                if (!this.dragging)
                    return;
                this.dragging = false;
                this.device = null;
                menu.passEvents = false;
                this.commit();
            });
            this.slider.actor.connect('button-press-event', (_actor, event) => {
                this.device = event.get_device();
                return CC.Clutter.EVENT_STOP;
            });
            this.slider.actor.connect('scroll-event', () => CC.Clutter.EVENT_STOP);
            // Cinnamon's slider moves 10% per arrow key (20 s of a 3:20 song): seek by time instead.
            // captured-event reaches the slider before its own key handler.
            this.slider.actor.connect('captured-event', (_actor, event) => {
                if (event.type() !== CC.Clutter.EventType.KEY_PRESS || !this.slider.actor.reactive || !this.duration)
                    return CC.Clutter.EVENT_PROPAGATE;
                const symbol = event.get_key_symbol(), seconds = 1000000;
                const steps = { [CC.Clutter.KEY_Right]: 5 * seconds, [CC.Clutter.KEY_Left]: -5 * seconds,
                    [CC.Clutter.KEY_Page_Up]: 30 * seconds, [CC.Clutter.KEY_Page_Down]: -30 * seconds };
                let target;
                if (symbol === CC.Clutter.KEY_Home)
                    target = 0;
                else if (symbol in steps)
                    target = this.slider.value * this.duration + steps[symbol];
                else
                    return CC.Clutter.EVENT_PROPAGATE;
                this.slider.setValue(CC.clamp(target / this.duration));
                this.preview(this.slider.value);
                this.scope.cancel(this.pending);
                this.pending = this.scope.later(250, () => { this.pending = 0; this.commit(); });
                return CC.Clutter.EVENT_STOP;
            });
            this.actor.connect('destroy', () => { this.cancelInput(); this.scope.destroy(); this.slider.disconnectAll(); });
        }
        applyAccent(accent) {
            this.slider.actor.set_style('min-width: 48px;' + (accent ? ' -slider-active-background-color: ' + accent.background +
                '; -slider-active-border-color: ' + accent.background + ';' : ''));
        }
        preview(value) {
            CC.put(this.elapsed, 'text', mediaTime(value * this.duration));
            CC.put(this.total, 'text', mediaTime(this.duration));
            const name = CC._('Playback position') + ': ' + this.elapsed.text + ' / ' + this.total.text;
            if (name !== this.slider.actor.accessible_name) {
                CC.put(this.slider.actor, 'accessible_name', name);
                this.accessible?.notify('accessible-value');
            }
        }
        commit() {
            this.scope.cancel(this.pending);
            this.pending = 0;
            if (this.active && this.service.timeline?.key === this.key && this.service.busy) {
                this.pending = this.scope.later(120, () => { this.pending = 0; this.commit(); });
                return;
            }
            if (this.active)
                this.service.seek(this.slider.value, this.key);
        }
        cancelInput() {
            this.scope.cancel(this.pending);
            this.pending = 0;
            if (this.dragging) {
                this.device?.ungrab();
                for (const id of [this.slider._releaseId, this.slider._motionId])
                    if (id)
                        this.slider.actor.disconnect(id);
                this.slider._dragging = false;
                this.dragging = false;
                this.device = null;
                this.menu.passEvents = false;
            }
        }
        update(active) {
            if (!this.scope.alive)
                return;
            const opened = active && !this.active;
            this.active = active;
            this.scope.cancel(this.timer);
            this.timer = 0;
            const state = this.service.timeline;
            const player = this.service.player;
            if (!active || !state || state.key !== this.key || !state.canSeek)
                this.cancelInput();
            if (state || !player || !active) {
                this.scope.cancel(this.missingTimer);
                this.missingTimer = 0;
                this.missingKey = '';
            }
            else if (this.key && this.missingKey !== player.key) {
                this.missingKey = player.key;
                this.scope.cancel(this.missingTimer);
                this.missingTimer = this.scope.later(600, () => { this.missingTimer = 0; this.update(this.active); });
            }
            const waiting = active && Boolean(player) && Boolean(this.key) && Boolean(this.missingTimer || this.service.timingPending);
            CC.put(this.actor, 'visible', Boolean(state) || waiting);
            CC.enable(this.slider.actor, Boolean(state?.canSeek));
            if (state) {
                this.key = state.key;
                this.duration = state.duration;
                if (!this.dragging && !this.pending) {
                    this.slider.setValue(state.position / state.duration);
                    this.preview(this.slider.value);
                }
            }
            else if (waiting) {
                this.slider.setValue(0);
                CC.put(this.elapsed, 'text', '–:––');
                CC.put(this.total, 'text', player.duration ? mediaTime(player.duration) : '–:––');
                CC.put(this.slider.actor, 'accessible_name', CC._('Playback position') + ': ' + CC._('Updating...'));
            }
            if (opened)
                this.service.refreshPosition();
            if (active && state && this.service.playing) {
                // Wake just after the next whole second of playback, so the clock never skips one.
                const rate = Math.abs(this.service.player?.rate || 1) || 1;
                const intoSecond = (state.position / 1000) % 1000;
                const delay = Math.max(50, Math.min(1000, Math.round((1000 - intoSecond) / rate) + 20));
                this.timer = this.scope.later(delay, () => this.update(this.active));
            }
        }
    }
    CC.MediaTimeline = MediaTimeline;
    /** Volume label plus a compact output selector; the slider stays separate.
     *  The selector expands devices inline in the popup, like GNOME quick settings. */
    class LevelControl {
        syncAccessible(text) {
            const name = this.titleText + ': ' + text + (this.muted ? ' - ' + CC._('Muted') : '');
            CC.put(this.slider.actor, 'accessible_name', name);
            const value = CC.clamp(this.slider.value) * 100;
            const position = value + ':' + name;
            if (position !== this.accessiblePosition) {
                this.accessiblePosition = position;
                this.valueAccessible?.notify('accessible-value');
            }
        }
        setSliderStyle() {
            // The track expands into the free space between the icon and the
            // right-aligned percentage; its width is not guessed in pixels.
            // A muted level keeps its position but loses the accent: a bright fill read as "playing".
            // Cinnamon paints the handle with `color`: grey too, still there because it can be moved.
            const fill = this.muted ? LevelControl.mutedFill : this.sliderAccent;
            this.slider.actor.set_style('min-width: ' + (this.vertical && !this.compact ? 42 : 45) + 'px;' +
                (fill ? ' ' + fill : ''));
        }
        constructor(title, onValue, onIcon, onSelect, menu, headingIcon = onSelect ? 'audio-volume-high-symbolic' : null, theme = new CC.UIStyle(), onStep = null, vertical = false) {
            this.menu = menu;
            this.theme = theme;
            this.vertical = vertical;
            this.headerIcon = null;
            this.pickerName = '';
            this.device = null;
            this.changing = false;
            /** Largest level as a multiple of 100% (Cinnamon's amplified output goes above it). */
            this.scale = 1;
            this.sliderAccent = null;
            this.accessiblePosition = '';
            this.muted = false;
            this.target = undefined;
            this.compact = false;
            this.fitKey = '';
            this.titleText = title;
            this.hasPicker = Boolean(onSelect);
            this.actor = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-level' });
            if (vertical) {
                this.actor.add_style_class_name('cc-level-vertical');
                this.actor.x_expand = true;
                this.actor.x_align = CC.Clutter.ActorAlign.CENTER;
            }
            this.header = new CC.St.BoxLayout({ style_class: 'cc-level-heading', x_expand: true });
            if (headingIcon) {
                this.headerIcon = CC.icon(headingIcon, 16);
                this.header.add_actor(this.headerIcon);
            }
            this.headerTitle = this.theme.label(title, 'cc-level-title');
            if (headingIcon)
                this.headerTitle.set_style('font-size: 1em;');
            // A permanently expanding title consumed the entire header width
            // before the output-device name received any allocation. Let the
            // short title use its natural width and give the rest to the picker.
            this.headerTitle.x_expand = false;
            this.header.add_actor(this.headerTitle);
            this.selector = new CC.St.Button({ style_class: onSelect && !vertical ? 'cc-monitor-summary cc-audio-summary' : 'cc-device-selector', can_focus: Boolean(onSelect),
                track_hover: Boolean(onSelect), x_expand: Boolean(onSelect), x_fill: true, accessible_role: CC.Atk.Role.PUSH_BUTTON });
            this.deviceLabel = this.theme.label('', 'cc-device-name', true);
            this.deviceLabel.clutter_text.ellipsize = CC.Pango.EllipsizeMode.END;
            this.deviceLabel.reactive = !this.hasPicker;
            const tooltipOwner = this.hasPicker ? this.selector : this.deviceLabel;
            this.captionTooltip = new CC.BatteryTooltip(tooltipOwner, '', tooltipOwner);
            this.actor.connect('destroy', () => this.captionTooltip.destroy());
            this.deviceLabel.x_align = CC.Clutter.ActorAlign.END;
            this.selectorChevron = CC.icon('go-next-symbolic', 13);
            if (onSelect) {
                if (vertical) {
                    const device = new CC.St.BoxLayout({ style_class: 'cc-device-selector-content', x_align: CC.Clutter.ActorAlign.CENTER });
                    this.deviceLabel.x_expand = false;
                    device.add_actor(this.deviceLabel);
                    device.add_actor(this.selectorChevron);
                    this.selector.set_child(device);
                }
                else {
                    this.header.add_actor(this.deviceLabel);
                    this.header.add_actor(this.selectorChevron);
                    this.selector.set_child(this.header);
                    this.header = this.selector;
                }
                this.selector.connect('clicked', onSelect);
            }
            else {
                if (!vertical) {
                    const selectorRow = new CC.St.BoxLayout({ style_class: 'cc-device-selector-content', x_expand: true });
                    selectorRow.add_actor(this.deviceLabel);
                    selectorRow.add_actor(this.selectorChevron);
                    this.selector.set_child(selectorRow);
                }
                CC.enable(this.selector, false);
                if (!vertical)
                    this.header.add_actor(this.selector);
                if (headingIcon && !vertical)
                    this.header.add_style_class_name('cc-level-summary');
            }
            this.actor.add_actor(this.header);
            this.sliderRow = new CC.St.BoxLayout({ style_class: 'cc-slider-row', x_expand: true });
            if (vertical) {
                this.sliderRow.vertical = true;
                if (this.headerIcon)
                    this.headerIcon.visible = false;
                this.headerTitle.clutter_text.line_wrap = false;
                this.headerTitle.x_expand = true;
                this.headerTitle.x_align = CC.Clutter.ActorAlign.CENTER;
            }
            this.mute = new CC.St.Button({ style_class: 'cc-icon-button', can_focus: Boolean(onIcon),
                track_hover: Boolean(onIcon), accessible_name: title,
                accessible_role: onIcon ? CC.Atk.Role.TOGGLE_BUTTON : CC.Atk.Role.REDUNDANT_OBJECT });
            this.image = CC.icon('audio-volume-high-symbolic', 18);
            this.mute.set_child(this.image);
            if (onIcon)
                CC.buttonTooltip(this.mute);
            if (onIcon)
                this.mute.connect('clicked', () => onIcon(this.target));
            else {
                this.mute.accessible_role = CC.Atk.Role.REDUNDANT_OBJECT;
                CC.enable(this.mute, false);
            }
            this.sliderRow.add_actor(this.mute);
            const step = onStep ? (up) => onStep(up, this.target) : null;
            this.slider = vertical ? new VerticalSlider(step) : step ? new BacklightSlider(step) : new CC.SliderAPI.Slider(0);
            this.valueAccessible = sliderAccessible(this.slider);
            // The theme's slider receives the remaining width automatically.
            // The percentage stays at the trailing edge of the same fixed row.
            this.slider.actor.x_expand = !vertical;
            this.slider.actor.x_align = vertical ? CC.Clutter.ActorAlign.CENTER : CC.Clutter.ActorAlign.FILL;
            this.slider.actor.can_focus = true;
            this.slider.actor.accessible_name = title;
            this.slider.actor.accessible_role = CC.Atk.Role.SLIDER;
            this.slider.connect('value-changed', (_slider, value) => {
                this.valueLabel.text = this.scale === 1 ? CC.percent(value) : Math.round(CC.clamp(value) * this.scale * 100) + '%';
                this.syncAccessible(this.valueLabel.text);
                if (!this.changing)
                    onValue(CC.clamp(value), this.target);
            });
            this.slider.connect('drag-begin', () => { menu.passEvents = true; });
            this.slider.connect('drag-end', () => { menu.passEvents = false; this.device = null; });
            this.slider.actor.connect('button-press-event', (_actor, event) => {
                this.device = event.get_device();
                return CC.Clutter.EVENT_STOP;
            });
            this.slider.actor.connect('scroll-event', () => CC.Clutter.EVENT_STOP);
            this.slider.actor.connect('notify::reactive', () => { if (!this.slider.actor.reactive)
                this.cancelInput(); });
            this.actor.connect('notify::mapped', () => { if (!this.actor.mapped)
                this.cancelInput(); });
            this.slider.actor.connect('destroy', () => {
                this.cancelInput();
                this.slider.disconnectAll();
            });
            this.sliderRow.add_actor(this.slider.actor);
            this.valueLabel = this.theme.label('0%', 'cc-level-value', true);
            this.valueLabel.x_expand = false;
            this.sliderRow.add_actor(this.valueLabel);
            if (vertical) {
                this.sliderRow.set_child_at_index(this.valueLabel, 0);
                this.sliderRow.set_child_at_index(this.mute, 2);
                this.mute.x_align = CC.St.Align.MIDDLE;
                this.mute.x_fill = false;
                this.mute.set_x_align(CC.Clutter.ActorAlign.CENTER);
            }
            this.actor.add_actor(this.sliderRow);
            if (vertical) {
                this.picker = new CC.St.Bin({ style_class: 'cc-level-picker', x_align: CC.St.Align.MIDDLE,
                    y_align: CC.St.Align.MIDDLE, x_fill: Boolean(onSelect), y_fill: false });
                this.deviceLabel.x_expand = false;
                this.deviceLabel.x_align = CC.Clutter.ActorAlign.CENTER;
                this.picker.set_child(onSelect ? this.selector : this.deviceLabel);
                this.actor.add_actor(this.picker);
            }
            this.syncAccessible('0%');
        }
        /** Only vertical sliders have a track that can shorten. */
        /** A vertical column, whose length can change; a horizontal level only has a width. */
        get hasTrack() { return this.vertical && !this.compact; }
        setTrack(length) { if (this.vertical)
            this.slider.setTrack(length); }
        setCompact(value) {
            if (!this.vertical || this.compact === value)
                return;
            this.cancelInput();
            this.compact = value;
            this.actor.remove_style_class_name(value ? 'cc-level-vertical' : 'cc-level-compact');
            this.actor.add_style_class_name(value ? 'cc-level-compact' : 'cc-level-vertical');
            this.slider.setVertical(!value);
            this.sliderRow.vertical = !value;
            this.slider.actor.x_expand = value;
            this.slider.actor.x_align = value ? CC.Clutter.ActorAlign.FILL : CC.Clutter.ActorAlign.CENTER;
            this.headerTitle.x_align = value ? CC.Clutter.ActorAlign.START : CC.Clutter.ActorAlign.CENTER;
            this.headerTitle.x_expand = !value;
            if (this.headerIcon)
                this.headerIcon.visible = value;
            this.selector.x_fill = !value;
            this.selector.x_align = value ? CC.St.Align.END : CC.St.Align.MIDDLE;
            const caption = this.hasPicker ? this.selector : this.deviceLabel;
            caption.get_parent().remove_actor(caption);
            if (value) {
                this.header.add_actor(caption);
                caption.x_expand = true;
                caption.set_x_align(CC.Clutter.ActorAlign.END);
                this.sliderRow.set_child_at_index(this.mute, 0);
                this.sliderRow.set_child_at_index(this.valueLabel, 2);
            }
            else {
                this.picker.set_child(caption);
                caption.x_expand = caption === this.selector;
                caption.set_x_align(caption === this.selector ? CC.Clutter.ActorAlign.FILL : CC.Clutter.ActorAlign.CENTER);
                this.sliderRow.set_child_at_index(this.valueLabel, 0);
                this.sliderRow.set_child_at_index(this.mute, 2);
            }
            this.picker.visible = !value;
        }
        setScale(scale) { this.scale = Number.isFinite(scale) && scale >= 1 ? scale : 1; }
        setPickerAvailable(value) {
            if (!this.hasPicker)
                return;
            if (!value && this.selector.contains(global.stage.get_key_focus()))
                this.slider.actor.grab_key_focus();
            CC.enable(this.selector, value);
            this.selector.track_hover = value;
            CC.put(this.deviceLabel, 'reactive', !value);
            const owner = value ? this.selector : this.deviceLabel;
            if (this.captionTooltip.item !== owner) {
                this.captionTooltip.destroy();
                this.captionTooltip = new CC.BatteryTooltip(owner, this.deviceLabel.text, this.selector);
            }
            CC.put(this.selectorChevron, 'visible', value);
            this.selector.accessible_role = value ? CC.Atk.Role.PUSH_BUTTON : CC.Atk.Role.REDUNDANT_OBJECT;
        }
        get caption() { return this.deviceLabel.text; }
        /** Selector width that is not caption: its padding plus, when it opens a picker, the chevron and spacing. */
        selectorChrome(withChevron) {
            const scale = global.ui_scale || 1;
            try {
                const padding = this.selector.get_theme_node().get_horizontal_padding() / scale;
                if (!withChevron)
                    return Math.ceil(padding) || 14;
                const content = this.selector.get_child();
                const spacing = content?.get_theme_node().get_length('spacing') / scale || 0;
                const chevron = this.selectorChevron.get_preferred_width(-1)[1] / scale || 0;
                return chevron ? Math.ceil(padding + spacing + chevron) : 36;
            }
            catch (_error) {
                return withChevron ? 36 : 14;
            }
        }
        get minimumWidth() {
            const layout = this.headerTitle.clutter_text.get_layout().copy();
            layout.set_width(-1);
            layout.set_ellipsize(CC.Pango.EllipsizeMode.NONE);
            layout.set_text(this.headerTitle.text, -1);
            return Math.max(84, Math.ceil(layout.get_pixel_size()[0] / (global.ui_scale || 1)) + LevelControl.horizontalPadding);
        }
        fit(width) {
            if (this.vertical) {
                const outer = Math.max(80, Math.floor(width));
                const inner = outer - LevelControl.horizontalPadding;
                const scale = global.ui_scale || 1;
                const captionShown = this.hasPicker ? this.selector.visible : this.deviceLabel.visible;
                const chrome = this.hasPicker ? this.selectorChrome(this.selector.can_focus) : 0;
                const key = [1, outer, this.compact ? 1 : 0, this.deviceLabel.text, captionShown ? 1 : 0,
                    this.selector.can_focus ? 1 : 0, this.headerTitle.text, this.sliderAccent || '', scale, chrome].join('\0');
                if (this.fitKey === key)
                    return;
                this.fitKey = key;
                if (this.slider instanceof VerticalSlider)
                    this.slider.syncScale();
                // St adds padding to CSS widths; the column's allocation already includes it.
                this.actor.width = Math.round(outer * scale);
                this.header.set_style('width: ' + inner + 'px;');
                this.sliderRow.set_style('width: ' + inner + 'px;');
                const hasCaption = this.deviceLabel.text && (this.hasPicker ? this.selector.visible : this.deviceLabel.visible);
                const captionWidth = this.compact ? (hasCaption ? Math.floor(inner * .55) : 0) : inner;
                const captionLimit = Math.max(24, captionWidth - chrome);
                const captionLayout = this.deviceLabel.clutter_text.get_layout().copy();
                captionLayout.set_width(-1);
                captionLayout.set_ellipsize(CC.Pango.EllipsizeMode.NONE);
                captionLayout.set_text(this.deviceLabel.text, -1);
                // A previously ellipsized St.Label can retain its narrow natural request.
                const captionSize = Math.min(captionLimit, Math.ceil(captionLayout.get_pixel_size()[0] / scale));
                this.deviceLabel.set_style('width: ' + captionSize + 'px; max-width: ' + captionLimit + 'px;');
                this.headerTitle.set_style('font-size: 1em; max-width: ' + Math.max(24, this.compact ? inner - captionWidth - (captionWidth ? 40 : 24) : inner) + 'px;');
                CC.put(this.valueLabel, 'visible', true);
                this.valueLabel.x_align = this.compact ? CC.Clutter.ActorAlign.END : CC.Clutter.ActorAlign.CENTER;
                this.valueLabel.set_style('min-width: 38px; text-align: ' + (this.compact ? 'right' : 'center') + ';');
                this.setSliderStyle();
                return;
            }
            const w = Math.max(154, Math.floor(width));
            const scale = global.ui_scale || 1;
            const inset = CC.horizontalInset(this.actor, this.vertical ? LevelControl.horizontalPadding : 0);
            const contentWidth = Math.max(80, w - inset);
            const key = [0, w, contentWidth, this.sliderAccent || ''].join('\0');
            if (this.fitKey === key)
                return;
            this.fitKey = key;
            if (this.vertical)
                this.actor.width = Math.round(w * scale);
            this.actor.set_style('width: ' + contentWidth + 'px;');
            this.header.set_style('width: ' + contentWidth + 'px;');
            this.sliderRow.set_style('width: ' + contentWidth + 'px;');
            CC.put(this.valueLabel, 'visible', w >= 230);
            // The old 48px percentage actor was wider than the text, leaving an
            // apparent ~25px empty margin on the right of sliders. Allocate only
            // the space needed for "100%" and let the track take the remainder.
            this.valueLabel.set_style('width: ' + (w >= 230 ? 38 : 0) + 'px;');
            this.valueLabel.x_align = CC.Clutter.ActorAlign.END;
            this.setSliderStyle();
            this.deviceLabel.set_style('max-width: ' + Math.max(48, Math.floor(contentWidth * 0.58)) + 'px;');
        }
        applyAccent(accent) {
            this.fitKey = '';
            this.sliderAccent = accent ? '-slider-active-background-color: ' + accent.background +
                '; -slider-active-border-color: ' + accent.background + ';' : null;
            this.setSliderStyle();
        }
        cancelInput() {
            if (!this.slider._dragging && !this.device)
                return;
            this.device?.ungrab();
            if (this.slider._dragging) {
                for (const id of [this.slider._releaseId, this.slider._motionId])
                    if (id)
                        this.slider.actor.disconnect(id);
            }
            this.slider._releaseId = this.slider._motionId = 0;
            this.slider._dragging = false;
            this.device = null;
            this.menu.passEvents = false;
        }
        update(value, image, deviceName, muted = false, valueText = CC.percent(value), target = undefined) {
            if (target !== this.target)
                this.cancelInput();
            this.target = target;
            this.image.icon_name = image;
            CC.put(this.deviceLabel, 'text', deviceName || (this.hasPicker ? CC._('Output devices') : ''));
            CC.put(this.deviceLabel, 'visible', Boolean(this.deviceLabel.text));
            this.captionTooltip.set_text(this.deviceLabel.text);
            CC.put(this.selector, 'visible', this.hasPicker);
            this.syncPickerLabel();
            CC.put(this.mute, 'accessible_name', this.mute.can_focus ? (muted ? CC._('Unmute') : CC._('Mute')) + ': ' + this.titleText : this.titleText);
            if (this.mute.can_focus)
                CC.setChecked(this.mute, muted);
            if (!this.slider._dragging && value !== this.slider.value) {
                this.changing = true;
                this.slider.setValue(value);
                this.changing = false;
            }
            if (!this.slider._dragging)
                CC.put(this.valueLabel, 'text', valueText);
            if (muted !== this.muted) {
                this.muted = muted;
                this.slider.actor.change_style_pseudo_class('muted', muted);
                this.valueLabel.opacity = muted ? CC.DISABLED_OPACITY : 255;
                this.setSliderStyle();
            }
            this.syncAccessible(this.valueLabel.text);
        }
        setTitle(value, accessibleName = value) {
            this.titleText = accessibleName;
            CC.put(this.headerTitle, 'text', value);
        }
        setPickerLabel(name = '') { this.pickerName = name; this.syncPickerLabel(); }
        syncPickerLabel() {
            CC.put(this.selector, 'accessible_name', this.pickerName || CC._('Select output device') + ': ' + this.deviceLabel.text);
        }
    }
    LevelControl.horizontalPadding = 16;
    LevelControl.mutedFill = 'color: rgba(127,127,127,1); -slider-active-background-color: rgba(127,127,127,0.55); -slider-active-border-color: rgba(127,127,127,0.55);';
    CC.LevelControl = LevelControl;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** A single keyboard-focusable click target for selecting a sound device,
     *  connecting to Wi-Fi, or activating a saved VPN. Never nests buttons.
     *  The check mark conveys selected state; titles remain regular text. */
    class SelectableRow {
        constructor(theme = new CC.UIStyle()) {
            this.theme = theme;
            this.action = () => { };
            this.available = true;
            this.width = 305;
            this.tint = '';
            this.actor = new CC.St.Button({ style_class: 'cc-selectable-row', can_focus: true, x_fill: true,
                accessible_role: CC.Atk.Role.PUSH_BUTTON });
            const body = new CC.St.BoxLayout({ style_class: 'cc-selectable-body', x_expand: true });
            this.image = CC.icon('audio-speakers-symbolic', 16);
            this.image.add_style_class_name('cc-list-icon');
            this.pulse = new CC.Pulse(this.image);
            body.add_actor(this.image);
            this.textColumn = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-list-text', x_expand: true,
                y_align: CC.Clutter.ActorAlign.CENTER });
            this.name = this.theme.label('', 'cc-list-name');
            this.detail = this.theme.label('', 'cc-meta-text', true);
            this.textColumn.add_actor(this.name);
            this.textColumn.add_actor(this.detail);
            body.add_actor(this.textColumn);
            this.stateIcon = CC.icon('object-select-symbolic', 15);
            this.stateIcon.opacity = CC.DIM_OPACITY;
            body.add_actor(this.stateIcon);
            this.actor.set_child(body);
            this.actor.connect('clicked', () => { if (this.available)
                this.action(); });
        }
        fit(width) {
            this.width = Math.max(154, Math.floor(width));
            const contentWidth = Math.max(80, this.width - CC.horizontalInset(this.actor, 20));
            this.actor.set_style('width: ' + contentWidth + 'px; ' + this.tint);
            CC.put(this.image, 'visible', this.width >= 218);
            // The right-hand icon is small and fixed; the name has all remaining
            // width, rather than competing with a redundant 100px Select button.
            const textWidth = Math.max(50, contentWidth - (this.image.visible ? 66 : 26));
            this.textColumn.set_style('width: ' + textWidth + 'px;');
            if (this.detail.clutter_text.line_wrap) {
                const scale = global.ui_scale || 1, layout = this.detail.clutter_text.get_layout().copy();
                layout.set_text(this.detail.text, -1);
                layout.set_width(textWidth * scale * CC.Pango.SCALE);
                // St.BoxLayout otherwise allocates one line even when the detail wraps below it.
                this.detail.set_style('height: ' + Math.ceil(layout.get_pixel_size()[1] / scale) + 'px;');
            }
            else
                this.detail.set_style(null);
        }
        update(entry) {
            this.image.icon_name = entry.icon;
            this.pulse.set(Boolean(entry.connecting) && !entry.active);
            CC.put(this.name, 'text', entry.name);
            CC.put(this.detail, 'text', entry.detail);
            CC.put(this.detail, 'visible', Boolean(entry.detail));
            this.detail.clutter_text.line_wrap = Boolean(entry.wrapDetail);
            this.detail.clutter_text.single_line_mode = !entry.wrapDetail;
            this.detail.clutter_text.line_wrap_mode = CC.Pango.WrapMode.WORD_CHAR;
            this.detail.clutter_text.ellipsize = entry.wrapDetail ? CC.Pango.EllipsizeMode.NONE : CC.Pango.EllipsizeMode.END;
            this.available = entry.enabled !== false;
            this.action = entry.action || (() => { });
            this.tint = this.theme.activeTint(Boolean(entry.active));
            this.actor.change_style_pseudo_class('active', Boolean(entry.active));
            // An unselected audio output must NOT get a check-shaped
            // object-select icon. A secured Wi-Fi network uses a padlock instead
            // of a +; an open/inactive row has an empty, fixed-width end slot.
            this.stateIcon.icon_name = entry.active ? 'object-select-symbolic' :
                (entry.trailingIcon || 'system-lock-screen-symbolic');
            CC.put(this.stateIcon, 'opacity', entry.active ? 255 : entry.trailingIcon ? CC.DIM_OPACITY : 0);
            this.theme.paintListIcon(this.image, Boolean(entry.active));
            CC.put(this.actor, 'accessible_name', entry.name + ': ' +
                (entry.actionLabel || (entry.active ? CC._('Selected') : CC._('Select'))));
            CC.describe(this.actor, entry.accessibleDetail || entry.detail);
            // A selected sound output is passive but must NOT look unavailable:
            // its active tint and check remain prominent, not greyed out.
            // (Not focusable: it is not a button. enable() hands keyboard focus on if it just got selected.)
            CC.enable(this.actor, this.available, null, !this.available && !entry.active);
            if (entry.active)
                this.actor.add_accessible_state(CC.Atk.StateType.SELECTED);
            else
                this.actor.remove_accessible_state(CC.Atk.StateType.SELECTED);
            this.fit(this.width);
        }
    }
    CC.SelectableRow = SelectableRow;
    /** Information is never a click target. The right-side action is a real button. */
    class ListItem {
        constructor(theme = new CC.UIStyle()) {
            this.theme = theme;
            this.action = () => { };
            this.width = 305;
            this.actionName = '';
            this.statusName = '';
            this.accessibleName = '';
            this.iconShown = false;
            this.available = true;
            this.rowTint = '';
            this.actor = new CC.St.BoxLayout({ style_class: 'cc-list-item', reactive: false, x_expand: true });
            this.image = CC.icon('preferences-system-symbolic', 16);
            this.image.add_style_class_name('cc-list-icon');
            this.actor.add_actor(this.image);
            this.pulse = new CC.Pulse(this.image);
            this.textColumn = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-list-text', x_expand: true });
            this.name = this.theme.label('', 'cc-list-name');
            this.detail = this.theme.label('', 'cc-meta-text', true);
            this.textColumn.add_actor(this.name);
            this.textColumn.add_actor(this.detail);
            this.actor.add_actor(this.textColumn);
            // The button's own text (St.Button.label) is the path every Cinnamon dialog uses.
            // A nested, custom St.Label rendered blank on most rows in a real session.
            this.actionButton = new CC.St.Button({ style_class: 'cc-row-action', can_focus: true,
                accessible_role: CC.Atk.Role.PUSH_BUTTON });
            CC.buttonTooltip(this.actionButton);
            this.actionIcon = CC.icon('go-next-symbolic', 13);
            this.actionButton.connect('clicked', () => { if (this.available)
                this.action(); });
            this.actor.add_actor(this.actionButton);
            this.statusText = this.theme.label('', 'cc-status-pill', true);
            this.statusText.x_expand = false;
            this.actor.add_actor(this.statusText);
        }
        fit(width) {
            const w = Math.max(154, Math.floor(width));
            this.width = w;
            const contentWidth = Math.max(80, w - CC.horizontalInset(this.actor, 20));
            this.actor.set_style('width: ' + contentWidth + 'px;' + (this.rowTint ? ' ' + this.rowTint.trim() : ''));
            const hasButton = Boolean(this.actionName);
            const compact = w < 275;
            CC.put(this.image, 'visible', w >= 218);
            // Without a button beside it the status may take the room the button would have used
            // ("Adaptador desligado" was cut at 95px on a row with nothing else on the right).
            const statusBudget = this.statusName ? (hasButton ? Math.min(95, Math.floor(w * 0.26)) : Math.min(150, Math.floor(w * 0.38))) : 0;
            const actionBudget = hasButton ? (compact ? 34 : Math.min(111, Math.floor(w * (statusBudget ? 0.26 : 0.34)))) : 0;
            const actionInset = hasButton ? CC.horizontalInset(this.actionButton, 20) : 0;
            this.actionButton.set_style('width: ' + (hasButton ? Math.max(12, actionBudget - actionInset) : 0) + 'px; ' + (this.available ? this.theme.textCss : ''));
            this.statusText.set_style('max-width: ' + statusBudget + 'px;');
            this.showAction(hasButton && !compact);
            const textWidth = Math.max(46, contentWidth - (this.image.visible ? 40 : 0) - (hasButton ? actionBudget + 10 : 0) - (statusBudget ? statusBudget + 10 : 0));
            this.textColumn.set_style('width: ' + textWidth + 'px;');
            if (this.detail.clutter_text.line_wrap) {
                const scale = global.ui_scale || 1, layout = this.detail.clutter_text.get_layout().copy();
                layout.set_text(this.detail.text, -1);
                layout.set_width(textWidth * scale * CC.Pango.SCALE);
                // St.BoxLayout otherwise allocates one line even when the detail wraps below it.
                this.detail.set_style('height: ' + Math.ceil(layout.get_pixel_size()[1] / scale) + 'px;');
            }
            else
                this.detail.set_style(null);
        }
        showAction(asText) {
            if (!this.actionName)
                return;
            if (asText) {
                // Re-assigning also re-applies the style to the text, which fixes rows whose
                // text was created before the popup was first styled.
                this.actionButton.label = this.actionName;
                this.iconShown = false;
            }
            else if (!this.iconShown) {
                this.actionButton.set_child(this.actionIcon);
                this.iconShown = true;
            }
            // St.Button.label overwrites the accessible name with its text.
            CC.put(this.actionButton, 'accessible_name', this.accessibleName);
        }
        update(entry) {
            CC.put(this.name, 'text', entry.name);
            CC.put(this.detail, 'text', entry.detail);
            CC.put(this.detail, 'visible', Boolean(entry.detail));
            this.image.icon_name = entry.icon;
            this.pulse.set(Boolean(entry.connecting) && !entry.active);
            this.detail.clutter_text.line_wrap = Boolean(entry.wrapDetail);
            this.detail.clutter_text.single_line_mode = !entry.wrapDetail;
            this.detail.clutter_text.line_wrap_mode = CC.Pango.WrapMode.WORD_CHAR;
            this.detail.clutter_text.ellipsize = entry.wrapDetail ? CC.Pango.EllipsizeMode.NONE : CC.Pango.EllipsizeMode.END;
            this.actionName = entry.actionLabel || '';
            this.statusName = entry.status || '';
            this.actionIcon.icon_name = entry.actionIcon || 'go-next-symbolic';
            CC.put(this.statusText, 'text', this.statusName);
            CC.put(this.actionButton, 'visible', Boolean(this.actionName));
            CC.put(this.statusText, 'visible', Boolean(this.statusName));
            this.available = entry.enabled !== false;
            this.actor.change_style_pseudo_class('active', Boolean(entry.active));
            this.rowTint = this.theme.activeTint(Boolean(entry.active));
            this.theme.paintListIcon(this.image, Boolean(entry.active));
            this.actor.change_style_pseudo_class('insensitive', !this.available && Boolean(this.actionName));
            this.action = entry.action || (() => { });
            this.accessibleName = entry.name + ' - ' + this.actionName;
            CC.describe(this.actionButton, [entry.detail, entry.status].filter(Boolean).join(' · '));
            // A disconnected, blocked or unavailable device cannot activate an
            // operation. It is still described by its noninteractive text.
            CC.enable(this.actionButton, this.available && Boolean(this.actionName));
            this.fit(this.width);
        }
    }
    CC.ListItem = ListItem;
    /** Preserve actors and keyboard focus during asynchronous service updates. */
    class KeyedList {
        constructor(theme = new CC.UIStyle()) {
            this.theme = theme;
            this.actor = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-list' });
            this.items = new Map();
            this.parkedKey = null;
            this.width = 305;
            /** Keys in the order shown. Rows keep their place until resetOrder(), so a row never
             *  moves under the pointer because a signal or state changed; new rows go last. */
            this.order = [];
            /** Rows shown so far. St styles every row of a page when it appears, so a long list starts with one screen. */
            this.limit = Infinity;
            this.entries = [];
        }
        /** Shows only the first rows again; grow() brings the others. */
        startWith(rows) {
            this.limit = rows;
            this.entries.slice(rows).forEach(entry => { const item = this.items.get(entry.key); if (item)
                CC.put(item.actor, 'visible', false); });
        }
        exceeds(rows) { return rows > this.limit; }
        get incomplete() { return this.exceeds(this.entries.length); }
        grow(rows) {
            const from = this.limit;
            this.limit += rows;
            this.entries.slice(from, this.limit).forEach((entry, index) => this.place(entry, from + index));
        }
        resize(width) {
            this.width = Math.max(154, Math.floor(width));
            this.actor.set_style('width: ' + this.width + 'px;');
            for (const item of this.items.values())
                item.fit(this.width);
        }
        resetOrder() { this.order = []; }
        update(entries) {
            if (!entries.length && !this.items.size) {
                this.entries = entries;
                return;
            }
            if (this.order.length) {
                const rank = new Map(this.order.map((key, index) => [key, index]));
                const shown = this.order.length;
                entries = entries.map((entry, index) => ({ entry, rank: rank.get(entry.key) ?? shown + index }))
                    .sort((a, b) => a.rank - b.rank).map(item => item.entry);
            }
            // Rows that join a list already on screen fade in; the first rows arrive with their page.
            const known = this.order.length ? new Set(this.order) : null;
            this.order = entries.map(entry => entry.key);
            this.entries = entries;
            const focus = global.stage.get_key_focus();
            const focused = [...this.items].find(([_key, item]) => focus && item.actor.contains(focus));
            if (focused) {
                const entry = entries.find(value => value.key === focused[0]);
                if (!entry || entry.enabled === false ||
                    ((focused[1] instanceof SelectableRow) !== Boolean(entry.rowAction)) ||
                    (focused[1] instanceof ListItem && !entry.actionLabel)) {
                    this.actor.grab_key_focus();
                    this.parkedKey = focused[0];
                }
            }
            const present = new Set(entries.map(e => e.key));
            for (const [key, item] of this.items) {
                if (!present.has(key)) {
                    item.actor.destroy();
                    this.items.delete(key);
                }
            }
            entries.forEach((entry, index) => {
                if (index < this.limit)
                    this.place(entry, index, Boolean(known) && !known.has(entry.key));
                else {
                    const item = this.items.get(entry.key);
                    if (item)
                        CC.put(item.actor, 'visible', false);
                }
            });
            this.restoreParkedFocus(entries.slice(0, this.limit));
        }
        place(entry, index, fade = false) {
            let item = this.items.get(entry.key);
            // A row may change between informational and interactive forms
            // after a service update; replace it without retaining stale clicks.
            if (item && ((item instanceof SelectableRow) !== Boolean(entry.rowAction))) {
                item.actor.destroy();
                this.items.delete(entry.key);
                item = undefined;
                fade = true;
            }
            const created = !item;
            if (!item) {
                item = entry.rowAction ? new SelectableRow(this.theme) : new ListItem(this.theme);
                this.items.set(entry.key, item);
            }
            item.update(entry);
            CC.put(item.actor, 'visible', true);
            if (item.actor.get_parent() !== this.actor)
                this.actor.insert_child_at_index(item.actor, index);
            else if (this.actor.get_child_at_index(index) !== item.actor)
                this.actor.set_child_at_index(item.actor, index);
            if (created && fade)
                CC.fadeIn(item.actor, this.actor);
        }
        /**
         * Focus parked on the list while its row was busy or replaced returns to that row, or the
         * nearest focusable one, as soon as one exists; otherwise it stays parked for the next update.
         */
        restoreParkedFocus(entries) {
            if (this.parkedKey === null)
                return;
            if (global.stage.get_key_focus() !== this.actor) {
                this.parkedKey = null;
                return;
            }
            const keys = entries.map(entry => entry.key);
            const at = Math.max(0, keys.indexOf(this.parkedKey));
            const order = [...keys.slice(at), ...keys.slice(0, at).reverse()];
            const focusable = (item) => item instanceof ListItem ? item.actionButton : item?.actor;
            const row = order.map(key => focusable(this.items.get(key)))
                .find(actor => actor?.can_focus && actor.visible && actor.reactive !== false);
            if (!row)
                return;
            this.parkedKey = null;
            row.grab_key_focus();
        }
    }
    CC.KeyedList = KeyedList;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    class NotificationCenter {
        constructor(parent, service, desktop, theme, onOpen, onLayoutChanged, enabled) {
            this.parent = parent;
            this.service = service;
            this.desktop = desktop;
            this.theme = theme;
            this.enabled = enabled;
            this.actor = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-notification-center' });
            this.scope = new CC.Scope();
            this.glyph = CC.icon('cinnamon-control-center-notifications-symbolic', 16);
            this.warning = CC.icon('dialog-warning-symbolic', 10);
            this.list = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-notification-list' });
            this.rows = new Map();
            this.active = false;
            this.limit = 20;
            this.width = 320;
            this.renderKey = '';
            this.indicatorKey = '';
            this.button = CC.iconButton('cinnamon-control-center-notifications-symbolic', CC._('Notifications'), () => {
                if (this.scope.alive)
                    onOpen();
            });
            this.button.add_style_class_name('cc-notification-button');
            const indicator = new CC.St.BoxLayout({ style_class: 'cc-notification-indicator' });
            indicator.add_actor(this.glyph);
            this.counter = theme.label('', 'cc-notification-count');
            this.counter.x_expand = false;
            indicator.add_actor(this.counter);
            indicator.add_actor(this.warning);
            this.button.set_child(indicator);
            this.actor.accessible_name = CC._('Notifications');
            this.actor.accessible_role = CC.Atk.Role.PANEL;
            const header = this.header = new CC.St.BoxLayout({ style_class: 'cc-section-row', x_expand: true });
            this.heading = theme.label('', 'cc-section-heading', true);
            header.add_actor(this.heading);
            this.clearButton = CC.iconButton('edit-delete-symbolic', CC._('Clear notifications'), () => service.clear());
            header.add_actor(this.clearButton);
            this.actor.add_actor(header);
            this.actor.add_actor(this.list);
            this.empty = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-notification-empty', x_align: CC.Clutter.ActorAlign.CENTER });
            this.empty.add_actor(CC.icon('cinnamon-control-center-notifications-symbolic', 24));
            const emptyLabel = theme.label(CC._('No notifications'), 'cc-subtitle', true);
            emptyLabel.x_expand = false;
            emptyLabel.x_align = CC.Clutter.ActorAlign.CENTER;
            emptyLabel.clutter_text.set_line_alignment?.(CC.Pango.Alignment.CENTER);
            this.empty.add_actor(emptyLabel);
            this.actor.add_actor(this.empty);
            this.moreButton = new CC.St.Button({ style_class: 'cc-advanced-action', can_focus: true,
                accessible_name: CC._('Show more notifications') });
            this.moreButton.set_child(theme.label(CC._('Show more notifications'), 'cc-subtitle'));
            this.moreButton.connect('clicked', () => { this.limit += 20; this.refresh(); onLayoutChanged(); });
            this.actor.add_actor(this.moreButton);
            this.scope.add(service.subscribe(() => this.refresh()));
            this.scope.add(desktop.subscribe(() => this.refresh()));
            this.actor.visible = false;
            this.refresh();
        }
        get available() { return this.enabled() && this.service.available; }
        get isOpen() { return this.active && this.parent.isOpen && this.available; }
        setOpen(open) {
            this.active = open;
            this.actor.visible = open && this.available;
            if (open) {
                this.limit = 20;
                this.renderKey = '';
                this.refresh();
            }
        }
        fit(width) {
            this.header.set_style('width: ' + width + 'px;');
            this.moreButton.set_style('width: ' + Math.max(80, width - CC.horizontalInset(this.moreButton, 24)) + 'px;');
            if (this.width === width)
                return;
            this.width = width;
            this.renderKey = '';
            this.actor.set_style('width: ' + width + 'px;');
            this.refresh();
        }
        applyTheme() {
            this.renderKey = '';
            this.indicatorKey = '';
            for (const row of this.rows.values())
                row.width = -1;
            this.refresh();
        }
        activate(id, action = null) {
            this.parent.close(false);
            this.scope.later(0, () => this.service.activate(id, action));
        }
        enableAction(button, enabled) {
            const focused = !enabled && button.contains(global.stage.get_key_focus());
            // enable() hands keyboard focus to the next control; the heading (plain text) is only
            // the last resort, so focus never stays on an unavailable button.
            CC.enable(button, enabled, this.heading);
            if (focused && button.contains(global.stage.get_key_focus()))
                this.heading.grab_key_focus();
        }
        refresh() {
            if (!this.scope.alive)
                return;
            const count = this.service.count, important = this.service.important;
            const indicatorKey = [this.available, count, important, this.desktop.dnd].join(':');
            if (indicatorKey !== this.indicatorKey) {
                this.indicatorKey = indicatorKey;
                this.button.visible = this.available;
                this.counter.text = count > 99 ? '99+' : String(count);
                this.counter.visible = count > 0;
                // St.Label can retain the narrower request of the previous count.
                if (this.counter.get_stage())
                    this.counter.get_theme_node();
                const layout = this.counter.clutter_text.get_layout().copy();
                layout.set_width(-1);
                layout.set_ellipsize(CC.Pango.EllipsizeMode.NONE);
                layout.set_text(this.counter.text, -1);
                this.counter.set_style('min-width: ' + Math.ceil(layout.get_pixel_size()[0] / (global.ui_scale || 1)) + 'px;');
                this.warning.visible = important;
                this.button.accessible_name = CC._('Notifications') + ': ' + CC.plural('%d notification', '%d notifications', count) +
                    (important ? ' · ' + CC._('Important notifications') : '') + (this.desktop.dnd ? ' · ' + CC._('Do not disturb') : '');
                CC.setIcon(this.glyph, this.desktop.dnd ? 'notifications-disabled-symbolic' : 'cinnamon-control-center-notifications-symbolic');
            }
            if (!this.available) {
                this.actor.visible = false;
                for (const row of this.rows.values())
                    row.actor.destroy();
                this.rows.clear();
                this.renderKey = '';
                return;
            }
            if (!this.isOpen)
                return;
            const key = [this.service.revision, this.width, this.limit].join(':');
            if (key === this.renderKey)
                return;
            this.renderKey = key;
            const items = this.service.items, visible = items.slice(0, this.limit), ids = new Set(visible.map(item => item.id));
            this.heading.text = CC.plural('%d notification', '%d notifications', count);
            let refocus = -1;
            for (const [id, row] of this.rows)
                if (!ids.has(id)) {
                    if (row.actor.contains(global.stage.get_key_focus())) {
                        refocus = this.list.get_children().indexOf(row.actor);
                        this.heading.grab_key_focus();
                    }
                    row.actor.destroy();
                    this.rows.delete(id);
                }
            // Row padding: 10px left, 6px right (the Dismiss glyph sits on the 10px inner line).
            const rowWidth = Math.max(90, this.width - 16), textWidth = Math.max(60, rowWidth);
            visible.forEach((item, index) => {
                let row = this.rows.get(item.id);
                if (!row) {
                    row = this.createRow(item.id);
                    this.rows.set(item.id, row);
                    this.list.add_actor(row.actor);
                }
                if (this.list.get_child_at_index(index) !== row.actor)
                    this.list.set_child_at_index(row.actor, index);
                const measure = row.width !== rowWidth || row.title.text !== item.title || row.body.text !== item.body ||
                    row.warning.visible !== (item.urgency >= imports.ui.messageTray.Urgency.HIGH);
                row.source.text = item.source;
                row.title.text = item.title;
                row.body.text = item.body;
                row.body.visible = Boolean(item.body);
                row.time.text = item.time;
                row.time.visible = Boolean(item.time);
                const clockWidth = row.time.get_preferred_width(-1)[1] / (global.ui_scale || 1);
                row.metadata.vertical = clockWidth + 70 > textWidth;
                row.source.set_style('max-width: ' + Math.max(20, textWidth - (row.metadata.vertical ? 20 : clockWidth + 26)) + 'px;');
                row.main.accessible_name = item.source + ': ' + item.title + (item.body ? '. ' + item.body : '');
                row.dismiss.accessible_name = CC._('Dismiss') + ': ' + item.title;
                row.open.accessible_name = CC._('Open notification') + ': ' + item.title;
                this.enableAction(row.open, !item.pending && item.activatable);
                this.enableAction(row.dismiss, !item.pending);
                row.open.visible = item.activatable;
                row.warning.visible = item.urgency >= imports.ui.messageTray.Urgency.HIGH;
                if (item.gicon)
                    row.icon.gicon = item.gicon;
                else
                    row.icon.icon_name = item.iconName;
                if (measure) {
                    row.width = rowWidth;
                    row.actor.set_style('width: ' + rowWidth + 'px;');
                    for (const [actor, lines] of [[row.title, 2], [row.body, 4]]) {
                        const layout = actor.clutter_text.get_layout().copy(), scale = global.ui_scale || 1;
                        layout.set_ellipsize(CC.Pango.EllipsizeMode.NONE);
                        layout.set_width(-1);
                        layout.set_text('Ag', -1);
                        const line = layout.get_pixel_size()[1];
                        const width = actor === row.title ? Math.max(40, textWidth - (item.urgency >= imports.ui.messageTray.Urgency.HIGH ? 48 : 30)) : textWidth;
                        layout.set_width(Math.floor(width * scale * CC.Pango.SCALE));
                        layout.set_text(actor.text, -1);
                        const height = Math.ceil(Math.min(line * lines, Math.max(line, layout.get_pixel_size()[1])) / scale);
                        actor.set_style('width: ' + width + 'px; height: ' + height + 'px;');
                    }
                }
                const same = row.buttons.length === item.actions.length && row.buttons.every((button, i) => button === item.actions[i].button);
                if (!same) {
                    if (row.actions.contains(global.stage.get_key_focus()))
                        this.heading.grab_key_focus();
                    row.actions.destroy_all_children();
                    row.buttons = item.actions.map(action => action.button);
                    for (const action of item.actions) {
                        const button = new CC.St.Button({ style_class: 'cc-notification-action', can_focus: true, track_hover: true });
                        button.set_x_align(CC.Clutter.ActorAlign.START);
                        button.connect('clicked', () => this.activate(item.id, action.button));
                        row.actions.add_actor(button);
                    }
                }
                row.actions.visible = item.actions.length > 0;
                row.actions.get_children().forEach((button, i) => {
                    const action = item.actions[i], glyph = action.iconName || 'go-next-symbolic';
                    button.accessible_name = action.title || CC._('Notification action');
                    button.set_style('max-width: ' + textWidth + 'px;');
                    if (action.title ? button.get_child()?.text !== action.title : button.get_child()?.icon_name !== glyph)
                        button.set_child(action.title ? this.theme.label(action.title) : CC.icon(glyph, 16));
                    this.enableAction(button, !item.pending && action.enabled);
                });
            });
            this.enableAction(this.moreButton, count > this.limit);
            this.empty.visible = count === 0;
            this.list.visible = count > 0;
            this.moreButton.visible = count > this.limit;
            this.enableAction(this.clearButton, items.some(item => !item.pending));
            // A dismissed row hands focus to the row that took its place (or the new last one), so
            // repeated Dismiss presses clear the list; an emptied list passes focus on.
            if (refocus >= 0 && global.stage.get_key_focus() === this.heading) {
                const next = visible.length ? this.rows.get(visible[Math.min(refocus, visible.length - 1)].id) : null;
                if (next?.dismiss.can_focus)
                    next.dismiss.grab_key_focus();
                else
                    CC.passFocusOn(this.heading);
            }
        }
        createRow(id) {
            const actor = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-notification-row' });
            const main = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-notification-text', reactive: false,
                accessible_role: CC.Atk.Role.NOTIFICATION });
            const header = new CC.St.BoxLayout({ style_class: 'cc-notification-header' });
            const title = this.theme.label('', 'cc-list-name'), body = this.theme.label('', 'cc-subtitle cc-notification-body', true);
            header.add_actor(title);
            const warning = CC.icon('dialog-warning-symbolic', 12);
            header.add_actor(warning);
            warning.y_align = CC.Clutter.ActorAlign.START;
            warning.set_style('margin-top: 4px;');
            const dismiss = CC.iconButton('window-close-symbolic', CC._('Dismiss'), () => this.service.dismiss(id));
            header.add_actor(dismiss);
            dismiss.set_y_align(CC.Clutter.ActorAlign.START);
            for (const label of [title, body]) {
                label.clutter_text.line_wrap = true;
                label.clutter_text.line_wrap_mode = CC.Pango.WrapMode.WORD_CHAR;
            }
            main.add_actor(header);
            main.add_actor(body);
            actor.add_actor(main);
            const open = new CC.St.Button({ style_class: 'cc-notification-action', can_focus: true, track_hover: true,
                accessible_name: CC._('Open notification') });
            open.set_child(this.theme.label(CC._('Open')));
            open.connect('clicked', () => this.activate(id));
            open.set_x_align(CC.Clutter.ActorAlign.START);
            actor.add_actor(open);
            const actions = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-notification-actions' });
            actor.add_actor(actions);
            const footer = new CC.St.BoxLayout({ style_class: 'cc-notification-metadata' });
            const origin = new CC.St.BoxLayout({ style_class: 'cc-notification-header', x_expand: true });
            const image = CC.icon('dialog-information-symbolic', 14);
            origin.add_actor(image);
            const source = this.theme.label('', 'cc-meta-text', true);
            origin.add_actor(source);
            footer.add_actor(origin);
            const time = this.theme.label('', 'cc-meta-text', true);
            time.x_expand = false;
            time.x_align = CC.Clutter.ActorAlign.END;
            time.set_style('text-align: right;');
            footer.add_actor(time);
            actor.add_actor(footer);
            return { actor, source, time, title, body, icon: image, warning, dismiss, main, open, actions, metadata: footer, buttons: [], width: -1 };
        }
        destroy() { this.scope.destroy(); this.actor.destroy(); this.rows.clear(); }
    }
    CC.NotificationCenter = NotificationCenter;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Fields of the Control Center view, initialized in declaration order. */
    class ViewState {
        constructor(owner, menu, services, visible) {
            this.owner = owner;
            this.menu = menu;
            this.services = services;
            this.visible = visible;
            this.theme = new CC.UIStyle();
            this.scope = new CC.Scope();
            /** The body scrolls; its thin bar then sits in the root's right margin. */
            this.bodyOverflow = false;
            this.bodyMaxHeight = 0;
            /** Short screens: tighter home spacing and tiles, then a shorter level track. */
            this.denseHome = false;
            this.levelTrack = 128;
            /** Removable devices and printers join the scrolling area on very short screens. */
            this.secondaryInside = false;
            this.fittingBody = false;
            this.headerIconSource = '';
            this.outputPicker = new CC.KeyedList(this.theme);
            this.brightnessWidth = 0;
            this.controlsDotRange = '';
            this.controlsPage = 0;
            this.controlsPages = [];
            this.brightnessChoices = [];
            this.levelsPage = '';
            this.levelsHeight = 262;
            this.networkLoginAction = null;
            this.energyAction = null;
            this.list = new CC.KeyedList(this.theme);
            this.tileKeys = [];
            this.tilePage = 0;
            this.tileDotRange = '';
            this.keyboardNavigation = false;
            this.tiles = new Map();
            this.layoutKey = '';
            this.sessionIcons = [];
            this.mediaArtUrl = '';
            this.mediaArtSquare = false;
            /** Artwork box width in CSS px: follows the image's shape, 64 (square) to 88 (wide). */
            this.mediaArtWidth = 64;
            this.mediaArtScale = 1;
            this.mediaFitKey = '';
            this.mediaArtScope = new CC.Scope();
            this.mediaDismissed = false;
            this.mediaDismissedTrack = '';
            this.mediaWasPlaying = false;
            this.homeMonitorLevels = new Map();
            this.levelAccent = null;
            this.monitorLevels = new Map();
            this.connectedDisplays = new CC.KeyedList(this.theme);
            this.displayRefreshStatus = new CC.RefreshStatus(() => { });
            this.current = 'home';
            this.history = [];
            this.pendingScroll = null;
            this.scrollRestoreTimer = 0;
            this.warmUpTimer = 0;
            this.keyboardTarget = undefined;
            this.listScrolls = [];
            this.availableHeight = 600;
            this.width = 420;
            this.inner = 420;
            this.columns = 2;
            this.popupAnchor = -1;
            this.readAfterPaint = false;
            this.openRead = 0;
            this.themeDirty = true;
            /** The last theme read ran while the popup was hidden, when St still hands out the previous theme's style. */
            this.themeProbedHidden = false;
            this.themeForeground = '';
            this.renderedVersions = [];
            this.fittedGeometry = '';
            this.wiredList = new CC.KeyedList(this.theme);
            this.wifiList = new CC.KeyedList(this.theme);
            this.wifiGrowth = 0;
            this.pageRead = 0;
            this.refreshActions = [];
        }
    }
    CC.ViewState = ViewState;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Popup geometry, tile pagination and scroll handling. */
    /** Matches .cc-root: right padding and spacing between its rows. */
    const ROOT_PADDING = 14, ROOT_SPACING = 10;
    /** Space between the cards and the thin body scrollbar drawn in the root's margin. */
    const BAR_GAP = 5;
    /** Level track: full, the shortest that still avoids scrolling, and the length kept when scrolling anyway. */
    const FULL_TRACK = 128, MIN_TRACK = 66, SCROLL_TRACK = 72;
    const trackFor = (excess) => FULL_TRACK - excess >= MIN_TRACK ? Math.floor(FULL_TRACK - excess) : SCROLL_TRACK;
    class ViewLayout extends CC.ViewState {
        constructor() {
            super(...arguments);
            this.rootMinHeight = 0;
            /** The state after the last complete home fit; the same state needs no new fit. */
            this.fittedHome = '';
            /** Height the dense home saves, by everything that decides it; see `densityKey`. */
            this.denseSavings = new Map();
        }
        reflow(keys) {
            this.tileKeys = keys;
            if (this.current !== 'home')
                return;
            const count = this.pageSize();
            const pages = Math.max(1, Math.ceil(keys.length / count));
            this.tilePage = Math.min(this.tilePage, pages - 1);
            if (pages === 1 && this.menu.isOpen && this.tilePager.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            CC.put(this.tilePager, 'visible', pages > 1);
            const first = Math.max(0, Math.min(this.tilePage - 3, pages - 7));
            const last = Math.min(pages, first + 7);
            const dotRange = first + ':' + last;
            if (dotRange !== this.tileDotRange) {
                const restore = this.menu.isOpen && this.tilePageDots.contains(global.stage.get_key_focus());
                if (restore)
                    this.settingsButton.grab_key_focus();
                this.tilePageDots.destroy_all_children();
                for (let index = first; index < last; index++) {
                    const dot = new CC.St.Button({ style_class: 'cc-page-dot', can_focus: true, track_hover: true,
                        accessible_role: CC.Atk.Role.TOGGLE_BUTTON });
                    dot.pageIndex = index;
                    dot.set_child(new CC.St.Bin({ style_class: 'cc-page-dot-mark' }));
                    this.trackPagerFocus(dot);
                    dot.connect('clicked', (_dot, button) => {
                        this.keyboardNavigation = button !== undefined ? button === 0 : true;
                        this.selectTilePage(index);
                        this.tilePageDots.get_children().find((current) => current.pageIndex === index)
                            ?.highlightFocus(this.keyboardNavigation);
                    });
                    this.tilePageDots.add_actor(dot);
                }
                this.tileDotRange = dotRange;
                if (restore && pages > 1)
                    this.tilePageDots.get_children()[this.tilePage - first]?.grab_key_focus();
            }
            for (const dot of this.tilePageDots.get_children()) {
                CC.put(dot, 'accessible_name', CC._('Page {0} of {1}').replace('{0}', String(dot.pageIndex + 1)).replace('{1}', String(pages)));
                CC.setChecked(dot, dot.pageIndex === this.tilePage);
                const mark = dot.get_children()[0];
                this.theme.paintActive(mark, mark, dot.pageIndex === this.tilePage);
            }
            CC.enable(this.tilePrevious, this.tilePage > 0);
            CC.enable(this.tileNext, this.tilePage < pages - 1);
            keys = keys.slice(this.tilePage * count, (this.tilePage + 1) * count);
            const signature = this.columns + ':' + keys.join('|');
            if (signature === this.layoutKey) {
                this.resizeTiles();
                return;
            }
            this.layoutKey = signature;
            const focus = global.stage.get_key_focus();
            const restoreFocus = this.menu.isOpen && focus && this.grid.contains(focus);
            if (restoreFocus)
                this.settingsButton.grab_key_focus();
            for (const tile of this.tiles.values()) {
                const parent = tile.actor.get_parent();
                if (parent)
                    parent.remove_actor(tile.actor);
            }
            this.grid.destroy_all_children();
            keys.forEach((key, index) => {
                this.grid.add(this.tiles.get(key).actor, {
                    row: Math.floor(index / this.columns), col: index % this.columns,
                    x_expand: true, x_fill: true, y_fill: true
                });
            });
            // Keep both table columns when a page has only one control.
            if (keys.length === 1 && this.columns === 2)
                this.grid.add(new CC.St.Bin({ reactive: false, can_focus: false }), { row: 0, col: 1 });
            this.resizeTiles();
            this.grid.visible = keys.length > 0;
            this.gridEmpty.visible = keys.length === 0;
            if (restoreFocus && this.grid.contains(focus) && focus.can_focus)
                focus.grab_key_focus();
        }
        trackPagerFocus(button) {
            // Native pointer focus persists after a click; only keyboard focus keeps the highlight.
            // Hover background is handled by the .cc-page-dot:hover CSS rule;
            // keyboard focus uses the :focus pseudo-class via add_style_pseudo_class.
            const highlight = () => { if (!button.reactive)
                button.set_hover(false); };
            button.highlightFocus = (focused) => {
                button.change_style_pseudo_class('focus', focused);
            };
            button.connect('notify::hover', highlight);
            button.connect('notify::reactive', () => {
                // Disabled arrows can miss the pointer leave event at a page boundary.
                highlight();
            });
            button.connect('key-focus-in', () => button.highlightFocus(this.keyboardNavigation));
            button.connect('key-focus-out', () => button.highlightFocus(false));
        }
        clearPointerFocus() {
            const focus = global.stage.get_key_focus();
            if (this.menu.isOpen && !this.keyboardNavigation && focus !== this.focusRest && focus !== this.menu.actor && this.menu.actor.contains(focus))
                this.focusRest.grab_key_focus();
        }
        pageSize() {
            const value = this.owner.option('buttons-per-page');
            const requested = Math.round(CC.clamp(Number.isFinite(value) ? value : 6, 1, 12));
            if (this.current !== 'home' || !this.mediaRow.visible)
                return requested;
            const scale = global.ui_scale || 1;
            const height = (actor) => actor.visible && actor.get_stage() ? actor.get_preferred_size()[3] / scale : 0;
            const font = this.title.clutter_text.get_layout().copy();
            font.set_width(-1);
            font.set_text('Ag', -1);
            // Reserve two title lines and a state line; detached pages have no theme node.
            const row = Math.max(this.owner.option('tile-layout') === 'tall' ? 88 : 60, Math.ceil(font.get_pixel_size()[1] * 3 / scale) + 19) + 8;
            // Leave the complete player visible before scrolling the level controls.
            const fixed = height(this.header) + height(this.errorBox) + height(this.footerGroup) +
                height(this.mediaRow) + 100;
            const rows = Math.max(1, Math.floor((this.availableHeight - fixed) / row));
            return Math.min(requested, rows * this.columns);
        }
        changeTilePage(offset) {
            this.selectTilePage(this.tilePage + offset);
            if (!this.scope.alive || !this.tilePager.visible)
                return;
            const button = offset > 0 ? this.tileNext : this.tilePrevious;
            (this.keyboardNavigation ? (button.can_focus ? button : offset > 0 ? this.tilePrevious : this.tileNext) : this.focusRest).grab_key_focus();
        }
        selectTilePage(page) {
            if (!this.scope.alive)
                return;
            const pages = Math.max(1, Math.ceil(this.tileKeys.length / this.pageSize()));
            const previous = this.tilePage;
            this.tilePage = Math.max(0, Math.min(pages - 1, page));
            this.reflow(this.tileKeys);
            if (this.tilePage !== previous && this.menu.isOpen)
                CC.enterPage(this.grid, this.tilePage - previous);
            if (!this.keyboardNavigation) {
                this.focusRest.grab_key_focus();
                return;
            }
            if (!this.tilePager.visible) {
                this.settingsButton.grab_key_focus();
                return;
            }
            this.tilePageDots.get_children().find((dot) => dot.pageIndex === this.tilePage)?.grab_key_focus();
        }
        resizeTiles() {
            const cell = Math.floor((this.inner - (this.columns - 1) * 8) / this.columns);
            // Keep automatic width responsiveness, but use the alpha.9 compact
            // height by default. Taller tiles are explicitly opt-in only.
            const roomy = this.owner.option('tile-layout') === 'tall';
            for (const tile of this.tiles.values())
                tile.fit(cell, roomy, this.denseHome);
            // St.Table averages homogeneous rows; give every visible card the same minimum.
            // Count the other pages too: one two-line title must not resize the popup on every page change.
            const height = Math.max(0, ...this.tileKeys.map(key => this.tiles.get(key)?.naturalHeight || 0));
            for (const tile of this.tiles.values())
                if (tile.actor.get_parent() === this.grid)
                    tile.matchHeight(height);
        }
        popupInsets() {
            let width = 0, height = 0;
            // Theme padding, borders and margins belong to the menu, outside our root.
            for (const actor of [this.menu.actor, this.menu.box]) {
                if (!actor)
                    continue;
                const node = actor.get_theme_node();
                width += (node.get_horizontal_padding?.() || 0);
                height += (node.get_vertical_padding?.() || 0);
                for (const side of [CC.St.Side.TOP, CC.St.Side.BOTTOM])
                    height += (node.get_border_width?.(side) || 0) + (node.get_margin?.(side) || 0);
                for (const side of [CC.St.Side.LEFT, CC.St.Side.RIGHT])
                    width += (node.get_border_width?.(side) || 0) + (node.get_margin?.(side) || 0);
            }
            return { width: width / (global.ui_scale || 1), height: height / (global.ui_scale || 1) };
        }
        fit(reuseGeometry = false) {
            const panel = this.owner.panel?.actor;
            const source = panel?.get_stage() ? panel : this.owner.actor.get_stage() ? this.owner.actor : null;
            const monitor = (source && CC.Main.layoutManager.findMonitorForActor(source)) || CC.Main.layoutManager.primaryMonitor;
            if (!monitor)
                return false;
            const scale = global.ui_scale || 1;
            const previousHeight = this.availableHeight, previousWidth = this.width;
            let area = monitor;
            try {
                area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
            }
            catch (_error) { /* Older compositors use monitor geometry. */ }
            const chrome = this.popupInsets();
            const vertical = this.owner.orientation === CC.St.Side.LEFT || this.owner.orientation === CC.St.Side.RIGHT;
            const extraGap = Math.max(0, this.menu.panelGap() - 2);
            const available = area.width / scale - (vertical ? extraGap : 0);
            this.availableHeight = Math.max(120, area.height / scale - chrome.height - 4 - (vertical ? 0 : extraGap));
            const size = (key, low, high) => {
                const value = this.owner.option(key);
                return Math.round(CC.clamp(Number.isFinite(value) ? value : this.owner.preferences.getDefaultValue(key), low, high));
            };
            // Flexible by default; a custom minimum must never hide overflowing controls.
            this.width = Math.floor(Math.max(154, Math.min(size('popup-width', 320, 800), available - chrome.width - 32)));
            if (this.width !== previousWidth || this.availableHeight !== previousHeight) {
                this.bodyOverflow = false;
                this.bodyMaxHeight = 0;
            }
            const flexible = this.owner.option('flexible-height') !== false;
            const height = flexible ? 0 : Math.floor(Math.max(180, Math.min(size('popup-height', 360, 1000), this.availableHeight - 24)));
            this.body.y_expand = !flexible;
            // St applies the root's padding outside its CSS width.
            const width = this.width;
            this.inner = width;
            this.columns = width < 318 ? 1 : 2;
            const footerHeight = size('footer-button-height', 56, 104);
            const geometry = [scale, this.width, this.inner, this.availableHeight, height, flexible,
                footerHeight, this.owner.option('tile-layout')].join(':');
            if (reuseGeometry && geometry === this.fittedGeometry)
                return false;
            this.fittedGeometry = geometry;
            if (this.owner.actor.get_stage())
                this.menu.setMaxHeight?.();
            // Pin the outer width and both page canvases. Without min/max bounds
            // the menu may size to the natural width of a newly visible detail
            // page, shifting its X position on every navigation.
            this.rootMinHeight = height;
            this.applyRootStyle();
            this.pages.set_style('width: ' + this.inner + 'px; min-width: ' + this.inner +
                'px; max-width: ' + this.inner + 'px;');
            // The header's padding puts its glyphs on the cards' inner line; the width excludes it.
            this.header.set_style('width: ' + (width - CC.horizontalInset(this.header, 6)) + 'px;');
            this.footer.set_style('width: ' + width + 'px;');
            this.errorBox.set_style('width: ' + Math.max(80, width - CC.horizontalInset(this.errorBox, 24)) + 'px;');
            for (const actor of [this.home, this.detail, this.grid, this.networkPage, this.detailActions,
                this.wifiNetworksHeader, this.wiredHeader, this.detailSectionHeader])
                actor.set_style('width: ' + this.inner + 'px;');
            this.tilePager.set_style('width: ' + (this.inner - CC.horizontalInset(this.tilePager, 10)) + 'px;');
            this.detailStatus.set_style('width: ' + Math.max(80, this.inner - CC.horizontalInset(this.detailStatus, 24)) + 'px;');
            this.detailEmpty.set_style('width: ' + Math.max(80, this.inner - CC.horizontalInset(this.detailEmpty, 28)) + 'px;');
            this.wifiEmpty.set_style('width: ' + Math.max(80, this.inner - CC.horizontalInset(this.wifiEmpty, 28)) + 'px;');
            this.applyBodyStyle();
            for (const row of [this.scrollHint, this.scrollHintTop])
                row.set_style('width: ' + width + 'px;');
            // Older theme rules can still paint a rectangle on the outer session button.
            for (const button of this.footer.get_children())
                button.set_style('min-height: ' + (footerHeight - 8) + 'px; background-color: transparent; box-shadow: none;');
            this.fitHomeLevels();
            this.input.fit(this.inner);
            this.detailOutput.fit(this.inner);
            this.keyboardLevel.fit(this.inner);
            this.detailSwitch.fit(this.inner);
            this.wifiSwitch.fit(this.inner);
            this.bluetoothSwitch.fit(this.inner);
            this.networkPowerSwitch.fit(this.inner);
            this.outputPicker.resize(this.inner);
            this.mediaRow.set_style('width: ' + this.inner + 'px; padding: 0;');
            this.mediaBody.vertical = this.inner < 288;
            const mediaTextWidth = Math.max(45, this.inner - 36 - (this.mediaArt.visible
                ? (this.mediaBody.vertical ? 0 : this.mediaArtWidth + 12) : 0));
            const titleScale = global.ui_scale || 1;
            const mediaFitKey = mediaTextWidth + '\0' + titleScale + '\0' + this.mediaTitle.text;
            if (mediaFitKey !== this.mediaFitKey) {
                this.mediaFitKey = mediaFitKey;
                const titleLayout = this.mediaTitle.clutter_text.get_layout().copy();
                titleLayout.set_width(-1);
                titleLayout.set_ellipsize(CC.Pango.EllipsizeMode.NONE);
                titleLayout.set_text('Ag', -1);
                const mediaLineHeight = titleLayout.get_pixel_size()[1];
                titleLayout.set_text(this.mediaTitle.text, -1);
                titleLayout.set_width(Math.floor(mediaTextWidth * titleScale * CC.Pango.SCALE));
                // Ellipsized St.Label requests one line unless its wrapped height is reserved explicitly.
                const titleHeight = Math.ceil(Math.max(mediaLineHeight, Math.min(mediaLineHeight * 2, titleLayout.get_pixel_size()[1])) / titleScale);
                this.mediaTitle.set_style('max-width: ' + mediaTextWidth + 'px; height: ' + titleHeight + 'px;');
                this.mediaArtist.set_style('max-width: ' + mediaTextWidth + 'px;');
            }
            for (const level of this.monitorLevels.values())
                level.fit(this.inner);
            this.secondaryBox.set_style('width: ' + width + 'px;');
            // Keep group spacing and summary insets stable across stylesheet reloads.
            this.footerGroup.set_style('width: ' + width + 'px; spacing: 8px;');
            this.monitorsBox.set_style('width: ' + this.inner + 'px;');
            this.printersRow.set_style('padding: 10px;');
            this.drivesRow.set_style('padding: 10px;');
            this.wiredList.resize(this.inner);
            // Its own page sizes it with room for the scroll bar; doing both would style every row twice.
            if (this.current !== 'wifi')
                this.wifiList.resize(this.inner);
            this.list.resize(this.inner);
            this.displayShortcut.set_style('max-width: ' + Math.floor(this.inner / 2) + 'px;');
            this.wifiAdapterLabel.set_style('width: ' + this.inner + 'px;');
            this.detailEmptyTitle.set_style('max-width: ' + Math.max(100, this.inner - 60) + 'px;');
            this.detailEmptyInfo.set_style('max-width: ' + Math.max(100, this.inner - 60) + 'px;');
            this.wifiEmptyTitle.set_style('max-width: ' + Math.max(100, this.inner - 60) + 'px;');
            this.wifiEmptyInfo.set_style('max-width: ' + Math.max(100, this.inner - 60) + 'px;');
            this.detailStatusInfo.set_style('max-width: ' + Math.max(95, this.inner - 65) + 'px;');
            this.detailStatusTitle.set_style('max-width: ' + Math.max(95, this.inner - 65) + 'px;');
            for (const button of this.detailActions.get_children())
                if (!this.refreshActions.some(action => action.actor === button))
                    button.set_style('width: ' + Math.max(80, this.inner - CC.horizontalInset(button, 24)) + 'px;');
            this.resizeTiles();
            this.notificationCenter.fit(this.inner);
            return true;
        }
        reposition(reset = false) {
            if (reset)
                this.popupAnchor = -1;
            if (!this.menu.isOpen)
                return;
            if (this.popupAnchor < 0)
                this.constrainPopupAnchor();
            this.menu.shiftToPosition?.(this.popupAnchor);
        }
        constrainPopupAnchor() {
            const [x, y] = this.owner.actor.get_transformed_position();
            const [width, height] = this.owner.actor.get_transformed_size();
            const vertical = this.owner.orientation === CC.St.Side.LEFT || this.owner.orientation === CC.St.Side.RIGHT;
            const start = vertical ? y : x, end = start + (vertical ? height : width);
            // Reopening stays stable while the anchor still belongs to the indicator group.
            this.popupAnchor = this.popupAnchor < 0 ? (vertical ? y : x + width / 2) : CC.clamp(this.popupAnchor, start, end);
        }
        scrollList(content, resize) {
            const viewport = new CC.St.ScrollView({ style_class: 'cc-list-scroll', overlay_scrollbars: false,
                enable_mouse_scrolling: true, hscrollbar_policy: CC.St.PolicyType.NEVER,
                vscrollbar_policy: CC.St.PolicyType.NEVER, x_expand: true, y_expand: false });
            viewport.add_actor(content);
            const bar = viewport.get_vscroll_bar();
            this.scope.connect(bar, 'scroll-start', () => { this.menu.passEvents = true; });
            this.scope.connect(bar, 'scroll-stop', () => { this.menu.passEvents = false; });
            this.listScrolls.push({ viewport, content, resize });
            return viewport;
        }
        /** A list keeps its own `visible` when its page is hidden, so its containers count too. */
        isShown(actor) {
            for (let current = actor; current && current !== this.root; current = current.get_parent())
                if (!current.visible)
                    return false;
            return true;
        }
        listWidth(viewport, overflow) {
            return this.inner - (overflow ? viewport.get_vscroll_bar().get_preferred_size()[2] / (global.ui_scale || 1) : 0);
        }
        fitListScrolls() {
            const scale = global.ui_scale || 1;
            const visible = this.listScrolls.filter(item => this.isShown(item.viewport));
            if (!visible.length)
                return;
            const viewportsHeight = visible.reduce((sum, item) => sum + item.viewport.get_preferred_size()[3], 0);
            const outside = (this.root.get_preferred_size()[3] - viewportsHeight) / scale;
            const totalBudget = Math.max(56 * visible.length, this.availableHeight - outside);
            const entries = visible.map((item, index) => {
                const cap = item.viewport === this.outputScroll
                    ? this.levelsHeight - this.levelsHeader.get_preferred_size()[3] / scale - 8 : Infinity;
                const natural = item.content.get_preferred_size()[3] / scale;
                return { item, index, cap, natural };
            });
            const heights = new Array(visible.length);
            if (visible.length === 1) {
                const only = entries[0];
                heights[0] = Math.floor(Math.max(56, Math.min(totalBudget, only.cap)));
            }
            else {
                // Share available height across simultaneous viewports (e.g. displays) without starving short lists.
                let remaining = totalBudget, count = entries.length;
                for (const entry of [...entries].sort((a, b) => a.natural - b.natural)) {
                    const share = remaining / count;
                    const desired = Math.max(56, Math.ceil(Math.min(entry.natural, entry.cap)));
                    const allocated = count > 1 && desired <= share ? desired : Math.floor(Math.max(56, Math.min(share, entry.cap)));
                    heights[entry.index] = allocated;
                    remaining = Math.max(0, remaining - allocated);
                    count--;
                }
            }
            visible.forEach(({ viewport, content, resize }, index) => {
                const height = heights[index];
                // A list still being completed keeps room for its bar: a later width change would restyle every row.
                const overflow = content.get_preferred_size()[3] / scale > height ||
                    (viewport === this.wifiScroll && this.wifiList.incomplete);
                CC.put(viewport, 'vscrollbar_policy', overflow ? CC.St.PolicyType.AUTOMATIC : CC.St.PolicyType.NEVER);
                viewport.set_style('width: ' + this.inner + 'px; min-width: ' + this.inner +
                    'px; max-width: ' + this.inner + 'px; max-height: ' + height + 'px;');
                resize(this.listWidth(viewport, overflow));
            });
        }
        scrollAdjustments() {
            return [this.body, this.brightnessScroll, ...this.listScrolls.map(item => item.viewport)]
                .map(viewport => viewport.get_vscroll_bar().get_adjustment());
        }
        applyScrollPositions(positions) {
            for (const [adjustment, value] of positions)
                adjustment.set_value(value);
        }
        restoreScrollPositions(positions) {
            this.pendingScroll = positions;
            this.applyScrollPositions(positions);
        }
        cancelScrollRestore() {
            this.scope.cancel(this.scrollRestoreTimer);
            this.scrollRestoreTimer = 0;
            this.pendingScroll = null;
        }
        resetScrollPositions(resetOverflow = true) {
            if (resetOverflow)
                this.bodyOverflow = false;
            // A fresh view of a page also shows its lists in their current order.
            for (const list of [this.list, this.wiredList, this.wifiList, this.outputPicker, this.connectedDisplays])
                list.resetOrder();
            this.cancelScrollRestore();
            for (const adjustment of this.scrollAdjustments())
                if (adjustment.get_value())
                    adjustment.set_value(0);
        }
        /** Width the scrollbar takes from the root's right padding: the bar plus its gap to the cards. */
        barRoom() {
            if (!this.bodyOverflow)
                return 0;
            const bar = this.body.get_vscroll_bar().get_preferred_size()[2] / (global.ui_scale || 1);
            return Math.min(ROOT_PADDING, Math.ceil(bar) + BAR_GAP);
        }
        applyRootStyle() {
            // The cards keep their full width; a scrolling body extends into the right padding for its bar.
            const room = this.barRoom(), width = this.width + room;
            this.root.set_style('width: ' + width + 'px; min-width: ' + width + 'px; max-width: ' + width +
                'px; min-height: ' + this.rootMinHeight + 'px;' + (room ? ' padding-right: ' + (ROOT_PADDING - room) + 'px;' : ''));
        }
        applyBodyStyle() {
            const width = this.width + this.barRoom();
            // The limit matters only while scrolling. St restyles every control inside whenever this text
            // changes, so writing each page's different room made every page switch slower.
            this.body.set_style('width: ' + width + 'px; min-width: ' + width + 'px; max-width: ' + width + 'px;' +
                (this.bodyOverflow && this.bodyMaxHeight > 0 ? ' max-height: ' + this.bodyMaxHeight + 'px;' : ''));
        }
        homeLevels() {
            return [this.output, this.homeInput, this.brightness, ...this.homeMonitorLevels.values()];
        }
        applyHomeDensity(dense, track) {
            if (dense !== this.denseHome) {
                this.denseHome = dense;
                if (dense)
                    this.home.add_style_class_name('cc-dense');
                else
                    this.home.remove_style_class_name('cc-dense');
                this.resizeTiles();
            }
            if (track !== this.levelTrack) {
                this.levelTrack = track;
                for (const level of this.homeLevels())
                    level.setTrack(track);
            }
        }
        /** Natural content height and the room the body has; a shown arrow row is not counted against it. */
        measureBody() {
            const scale = global.ui_scale || 1;
            const hint = this.hintRowsHeight(this.scrollHint.visible);
            const outside = (this.root.get_preferred_size()[3] - this.body.get_preferred_size()[3]) / scale - hint;
            return { need: this.pages.get_preferred_size()[3] / scale, room: Math.floor(Math.max(56, this.availableHeight - outside)) };
        }
        placeSecondary(inside) {
            if (inside === this.secondaryInside)
                return;
            const focus = global.stage.get_key_focus();
            const restore = this.menu.isOpen && focus && this.secondaryBox.contains(focus);
            for (const actor of [this.drivesDivider, this.secondaryBox])
                actor.get_parent()?.remove_actor(actor);
            if (inside) {
                this.home.add_actor(this.drivesDivider);
                this.home.add_actor(this.secondaryBox);
            }
            else {
                this.footerGroup.insert_child_at_index(this.drivesDivider, 0);
                this.footerGroup.insert_child_at_index(this.secondaryBox, 1);
            }
            this.secondaryInside = inside;
            if (restore)
                focus.grab_key_focus();
        }
        fitBodyScroll() {
            // Every decision here changes sizes; a measurement must never start another pass.
            if (this.fittingBody)
                return;
            this.fittingBody = true;
            try {
                this.fitBody();
            }
            finally {
                this.fittingBody = false;
            }
        }
        /** Everything the home's density, track length and summary position were decided from. */
        homeFitKey(need, room) {
            return [need, room, this.width, global.ui_scale || 1, this.denseHome, this.levelTrack, this.secondaryInside,
                this.secondaryBox.visible, this.homeMonitorLevels.size, this.layoutKey,
                ...this.home.get_children().map((child) => child.visible)].join('|');
        }
        /** Whether a level on screen is a vertical column; a single horizontal one has no length to give up. */
        hasTracks() {
            return this.homeLevels().some(level => level.hasTrack && level.actor.visible);
        }
        /** Everything that decides how much height the denser spacing and tiles save. */
        densityKey() {
            return [this.width, global.ui_scale || 1, CC.Clutter.get_default_backend?.()?.get_resolution?.(),
                this.owner.option('tile-layout'), this.layoutKey, this.secondaryInside,
                ...this.home.get_children().map((child) => child.visible),
                ...this.tileKeys.map(key => this.tiles.get(key)?.textKey)].join('|');
        }
        /**
         * The home's size without trying the larger ones on screen: each trial restyles every tile and level,
         * about 0.3 s on a slow PC, and each song with another cover or title length needs a new decision.
         * Null when the saving is not known yet or the result is not the calculated one.
         */
        calculateHome(need, room) {
            const saving = this.denseSavings.get(this.densityKey());
            if (saving === undefined)
                return null;
            const tracks = this.hasTracks();
            const full = need + (this.denseHome ? saving : 0) + (tracks ? FULL_TRACK - this.levelTrack : 0);
            const dense = full > room, excess = full - (dense ? saving : 0) - room;
            const track = tracks && excess > 0 ? trackFor(excess) : FULL_TRACK;
            if (dense === this.denseHome && track === this.levelTrack)
                return { need, room };
            this.applyHomeDensity(dense, track);
            const measured = this.measureBody();
            const expected = full - (dense ? saving : 0) - (tracks ? FULL_TRACK - track : 0);
            return Math.abs(measured.need - expected) <= 1 && measured.room === room ? measured : null;
        }
        /** Shrinks before scrolling: spacing and tiles first, then the vertical level track. */
        tryHome() {
            this.applyHomeDensity(false, FULL_TRACK);
            let size = this.measureBody();
            if (size.need <= size.room)
                return size;
            const full = size.need;
            this.applyHomeDensity(true, FULL_TRACK);
            size = this.measureBody();
            if (this.denseSavings.size > 32)
                this.denseSavings.clear();
            this.denseSavings.set(this.densityKey(), full - size.need);
            if (size.need > size.room && this.hasTracks()) {
                this.applyHomeDensity(true, trackFor(size.need - size.room));
                size = this.measureBody();
            }
            return size;
        }
        fitBody() {
            let { need, room } = this.measureBody();
            const home = this.current === 'home';
            if (home && this.homeFitKey(need, room) !== this.fittedHome) {
                ({ need, room } = this.calculateHome(need, room) || this.tryHome());
                // Moving the summaries changes content and room alike; the margin only avoids flip-flopping.
                const inside = this.secondaryBox.visible && need - room > (this.secondaryInside ? -12 : 0);
                if (inside !== this.secondaryInside) {
                    this.placeSecondary(inside);
                    ({ need, room } = this.measureBody());
                }
                this.fittedHome = this.homeFitKey(need, room);
            }
            const overflow = need > room;
            // The arrow rows keep their space for as long as the body scrolls; scrolling only fades their arrows.
            for (const row of [this.scrollHint, this.scrollHintTop])
                CC.put(row, 'visible', overflow);
            const height = Math.floor(Math.max(56, room - this.hintRowsHeight(overflow)));
            this.bodyMaxHeight = height;
            this.bodyOverflow = overflow;
            CC.put(this.body, 'vscrollbar_policy', overflow ? CC.St.PolicyType.AUTOMATIC : CC.St.PolicyType.NEVER);
            this.applyRootStyle();
            this.applyBodyStyle();
            this.syncScrollHint();
        }
        /** Height both reserved arrow rows take from the body, with the root spacing before each. */
        hintRowsHeight(shown) {
            if (!shown)
                return 0;
            const scale = global.ui_scale || 1;
            return [this.scrollHint, this.scrollHintTop].reduce((sum, row) => sum + row.get_preferred_size()[3] / scale + ROOT_SPACING, 0);
        }
        syncScrollHint() {
            // Opacity and reactivity only: size and visibility belong to the layout pass above.
            const adjustment = this.body.get_vscroll_bar().get_adjustment();
            const end = Math.max(0, (adjustment.upper || 0) - (adjustment.page_size || 0));
            const value = adjustment.get_value();
            const show = (button, more, name) => {
                const opacity = more ? 255 : 0;
                CC.put(button, 'opacity', opacity);
                CC.put(button, 'reactive', more);
                if (!more)
                    button.set_hover?.(false);
                CC.put(button, 'accessible_name', name);
            };
            show(this.scrollHintButton, end > 0 && value < end - 1, CC._('Scroll down'));
            show(this.scrollHintTopButton, value > 1, CC._('Scroll up'));
        }
        scrollByHint(direction) {
            const adjustment = this.body.get_vscroll_bar().get_adjustment();
            const page = adjustment.page_size || 0, end = Math.max(0, (adjustment.upper || 0) - page);
            const step = Math.max(24, Math.round(page * 0.8));
            const target = Math.max(0, Math.min(end, adjustment.get_value() + direction * step));
            if (typeof adjustment.ease === 'function')
                adjustment.ease(target, { duration: 180, mode: CC.Clutter.AnimationMode.EASE_OUT_QUAD });
            else
                adjustment.set_value(target);
        }
        revealListFocus() {
            // Back restores the previous reading position after the destination is allocated.
            if (!this.menu.isOpen || this.pendingScroll)
                return;
            const focus = global.stage.get_key_focus();
            if (!focus)
                return;
            const reveal = (viewport, target) => {
                const [, top] = viewport.get_transformed_position();
                const [, y] = target.get_transformed_position();
                const bottom = top + viewport.get_transformed_size()[1];
                const end = y + target.get_transformed_size()[1];
                const delta = y < top ? y - top : end > bottom ? end - bottom : 0;
                if (delta) {
                    const adjustment = viewport.get_vscroll_bar().get_adjustment();
                    adjustment.set_value(adjustment.get_value() + delta);
                }
            };
            let target = focus;
            for (const { viewport, content } of [{ viewport: this.brightnessScroll, content: this.brightnessControls }, ...this.listScrolls]) {
                if (!viewport.visible || focus === content || !content.contains(focus))
                    continue;
                reveal(viewport, focus);
                target = viewport;
                break;
            }
            if (this.body.vscrollbar_policy === CC.St.PolicyType.AUTOMATIC && this.body.contains(target))
                reveal(this.body, target);
        }
    }
    CC.ViewLayout = ViewLayout;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Home page: header, media card, level controls and monitor levels. */
    class ViewHome extends CC.ViewLayout {
        showLevelPage(page) {
            if (this.levelsPage === page)
                return;
            if (!page) {
                this.goBack();
                return;
            }
            const level = page === 'input' ? this.homeInput : page === 'brightness' ? this.brightness : this.output;
            if (this.menu.isOpen)
                this.history.push(this.navigationPosition(level.selector));
            this.displayPage('home', page, true);
        }
        selectControlsPage(page, dot = false) {
            if (page < 0 || page >= this.controlsPages.length)
                return;
            const forward = page > this.controlsPage, changed = page !== this.controlsPage;
            this.controlsPage = page;
            this.refresh();
            if (changed && this.menu.isOpen)
                CC.enterPage(this.levelsBox, forward ? 1 : -1);
            const button = forward ? this.controlsNext : this.controlsPrevious;
            const target = dot ? this.controlsDots.get_children().find((item) => item.pageIndex === page) :
                button.can_focus ? button : forward ? this.controlsPrevious : this.controlsNext;
            if (this.menu.isOpen)
                (this.keyboardNavigation && target ? target : this.focusRest).grab_key_focus();
            target?.highlightFocus(this.keyboardNavigation);
        }
        updateMediaArt(url) {
            const square = this.owner.option('square-media-artwork') === true;
            const uiScale = global.ui_scale || 1;
            if (url === this.mediaArtUrl && square === this.mediaArtSquare && uiScale === this.mediaArtScale)
                return;
            this.mediaArtScope.destroy();
            this.mediaArtScope = new CC.Scope();
            this.mediaArtUrl = url;
            this.mediaArtSquare = square;
            this.mediaArtScale = uiScale;
            // Start square (most album art); wide artwork widens the box once it has loaded.
            this.mediaArtWidth = 64;
            this.mediaArt.set_size(Math.round(64 * uiScale), Math.round(64 * uiScale));
            this.mediaArt.style_class = square ? 'cc-media-art-square' : '';
            this.mediaArt.visible = Boolean(url);
            this.mediaArt.destroy_all_children();
            if (url)
                this.mediaArt.set_child(CC.icon('audio-x-generic-symbolic', 28));
            this.fit();
            if (!url)
                return;
            try {
                const widthLimit = Math.round((square ? 56 : 88) * uiScale), heightLimit = Math.round((square ? 56 : 64) * uiScale);
                // Keep request dimensions stable: Cinnamon shares pending loads for the same URI.
                const texture = CC.St.TextureCache.get_default().load_uri_async(url, Math.round(88 * uiScale), -1);
                this.mediaArtScope.add(() => texture.destroy());
                let ready = false;
                const loaded = () => {
                    if (ready || !this.scope.alive || this.mediaArtUrl !== url ||
                        this.mediaArtSquare !== square || this.mediaArtScale !== uiScale)
                        return;
                    if (texture.opacity > 0) {
                        const [, , width, height] = texture.get_preferred_size();
                        if (width <= 0 || height <= 0)
                            return;
                        const scale = Math.min(1, widthLimit / width, heightLimit / height);
                        texture.request_mode = CC.Clutter.RequestMode.HEIGHT_FOR_WIDTH;
                        texture.set_size(width * scale, height * scale);
                        ready = true;
                        // The box takes the artwork's own width, so square covers sit on the
                        // card's inner line instead of floating in a wide box.
                        const boxWidth = square ? 64 : Math.max(64, Math.min(88, Math.round(width * scale / uiScale)));
                        if (boxWidth !== this.mediaArtWidth) {
                            this.mediaArtWidth = boxWidth;
                            this.mediaArt.set_size(Math.round(boxWidth * uiScale), Math.round(64 * uiScale));
                            this.fit();
                        }
                        this.mediaArt.destroy_all_children();
                        this.mediaArt.set_child(texture);
                    }
                };
                this.mediaArtScope.connect(texture, 'notify::opacity', loaded);
                loaded();
            }
            catch (_error) { /* Keep the themed placeholder when artwork is unavailable. */ }
        }
        refreshHeader() {
            const home = this.current === 'home';
            const custom = this.owner.option('header-custom') === true;
            const requestedSize = this.owner.option('header-icon-size');
            const size = custom && Number.isFinite(requestedSize) ? Math.round(CC.clamp(requestedSize, 16, 48)) : 24;
            this.homeIcon.icon_size = size;
            CC.put(this.homeIcon, 'visible', home);
            this.title.set_style('min-width: 0px; max-width: ' + Math.max(20, this.width - (home && this.batteryBox.visible ? 160 : 80) -
                (this.notificationCenter.button.visible ? 64 : 0) - (home ? size - 24 : 0)) + 'px;');
            if (!home)
                return;
            CC.put(this.title, 'text', custom ? CC.cleanLabel(this.owner.option('header-text')) : '');
            let name = custom ? this.owner.option('header-icon') : '';
            if (!name) {
                try {
                    const menus = imports.ui.appletManager.getRunningInstancesForUuid('menu@cinnamon.org');
                    const menu = menus.find((item) => item.panel && item.panel === this.owner.panel) || menus[0];
                    name = menu?.menuCustom && menu.menuIcon ? menu.menuIcon : '';
                }
                catch (_error) { /* Other menus and older Cinnamon use the standard fallback. */ }
                if (!name) {
                    try {
                        name = global.settings.get_string('app-menu-icon-name');
                    }
                    catch (_error) { /* Distribution settings are optional. */ }
                }
            }
            if (typeof name !== 'string' || !name || name.length > 4096 || /[\x00-\x1f\x7f]/.test(name))
                name = 'start-here-symbolic';
            if (name === this.headerIconSource)
                return;
            this.headerIconSource = name;
            if (!name.startsWith('/')) {
                let found = false;
                try {
                    found = Boolean(imports.gi.Gtk.IconTheme.get_default().lookup_icon(name, 24, 0));
                }
                catch (_error) { /* Without an icon theme the standard icon is used. */ }
                this.setHomeIcon(found ? name : 'start-here-symbolic');
                return;
            }
            // The picture can be on a slow or network folder: ask without stopping the panel, then show it.
            const file = CC.Gio.File.new_for_path(name);
            file.query_info_async('standard::type', CC.Gio.FileQueryInfoFlags.NONE, CC.GLib.PRIORITY_DEFAULT, this.scope.cancellable, (_file, result) => {
                if (!this.scope.alive || name !== this.headerIconSource)
                    return;
                try {
                    file.query_info_finish(result);
                }
                catch (_error) {
                    this.setHomeIcon('start-here-symbolic');
                    return;
                }
                this.setHomeIcon(name, new CC.Gio.FileIcon({ file }));
            });
        }
        setHomeIcon(name, picture = null) {
            if (picture)
                this.homeIcon.gicon = picture;
            else
                this.homeIcon.icon_name = name;
            this.homeIcon.icon_type = name.includes('-symbolic') ? CC.St.IconType.SYMBOLIC : CC.St.IconType.FULLCOLOR;
        }
        refreshOutputPicker() {
            const s = this.services.audio, input = this.levelsPage === 'input';
            const shown = this.current === 'home' && ['output', 'input'].includes(this.levelsPage);
            for (const actor of [this.outputScroll, this.outputPicker.actor])
                CC.put(actor, 'visible', shown);
            if (!shown) {
                this.outputPicker.update([]);
                return;
            }
            const pending = s.pendingSelection(input);
            this.outputPicker.update(s.devices(input).map(device => ({
                key: String(device.id), name: device.name, detail: pending === device.id ? CC._('Changing...') : device.detail,
                icon: input ? 'audio-input-microphone-symbolic' : 'audio-speakers-symbolic', active: device.active,
                rowAction: true, actionLabel: pending === device.id ? CC._('Changing...') : device.active ? CC._('Selected') : CC._('Select'),
                enabled: !device.active && pending === undefined,
                action: () => { s.select(device.id, input); this.showLevelPage(''); }
            })));
        }
        fitHomeLevels() {
            const main = this.levelsPage === '';
            const s = this.services.audio;
            const audioChoices = main ? [
                ...(this.visible('audio') && s.hasOutput ? [this.output] : []),
                ...(this.visible('microphone') && s.hasInput ? [this.homeInput] : [])
            ] : [];
            const brightChoices = main || this.levelsPage === 'brightness' ? this.brightnessChoices : [];
            const bodyWidth = this.inner;
            const gap = 12;
            const minimums = new Map([...audioChoices, ...brightChoices].map(control => [control, control.minimumWidth]));
            const required = (levels) => levels.reduce((sum, level) => sum + minimums.get(level), 0);
            const fits = (audio, brightness) => required(audio) + required(brightness) + (audio.length && brightness.length ? gap : 0) <= bodyWidth;
            let sharedAudio = audioChoices;
            if (audioChoices.length === 2 && brightChoices.length && !fits(audioChoices, brightChoices.slice(0, 1)) &&
                fits([this.output], brightChoices.slice(0, 1)))
                sharedAudio = [this.output];
            const brightPerPage = brightChoices.length > 1 && fits(sharedAudio, brightChoices.slice(0, 2)) ? 2 : 1;
            this.controlsPages = [];
            if (brightChoices.length && fits(sharedAudio, brightChoices.slice(0, 1))) {
                for (let i = 0; i < brightChoices.length; i += brightPerPage)
                    this.controlsPages.push({ audio: sharedAudio, brightness: brightChoices.slice(i, i + brightPerPage) });
                if (sharedAudio !== audioChoices)
                    this.controlsPages.push({ audio: [this.homeInput], brightness: [] });
            }
            else {
                const audioPerPage = fits(audioChoices, []) ? 2 : 1;
                for (let i = 0; i < audioChoices.length; i += audioPerPage)
                    this.controlsPages.push({ audio: audioChoices.slice(i, i + audioPerPage), brightness: [] });
                const separateBrightness = fits([], brightChoices.slice(0, 2)) ? 2 : 1;
                for (let i = 0; i < brightChoices.length; i += separateBrightness)
                    this.controlsPages.push({ audio: [], brightness: brightChoices.slice(i, i + separateBrightness) });
            }
            this.controlsPage = Math.min(this.controlsPage, Math.max(0, this.controlsPages.length - 1));
            const { audio, brightness } = this.controlsPages[this.controlsPage] || { audio: [], brightness: [] };
            for (const control of [this.output, this.homeInput, this.brightness, ...this.homeMonitorLevels.values()]) {
                const shown = audio.includes(control) || brightness.includes(control);
                if (!shown && control.actor.contains(global.stage.get_key_focus()))
                    this.settingsButton.grab_key_focus();
                if (!shown)
                    control.cancelInput();
                CC.put(control.actor, 'visible', shown);
            }
            const controls = [...audio, ...brightness];
            const count = controls.length;
            const available = Math.max(0, Math.floor(bodyWidth) - (audio.length && brightness.length ? gap : 0));
            const extra = (available - required(controls)) / Math.max(1, count);
            const rawWidths = controls.map(level => count === 1 ? available :
                extra < 0 ? available / count : minimums.get(level) + extra);
            const widths = new Map();
            if (count > 0) {
                let remaining = available;
                controls.forEach((level, index) => {
                    const base = Math.max(0, Math.floor(rawWidths[index]));
                    widths.set(level, base);
                    remaining -= base;
                });
                for (let index = 0; remaining > 0; index = (index + 1) % count, remaining--)
                    widths.set(controls[index], widths.get(controls[index]) + 1);
            }
            const audioWidth = audio.reduce((total, level) => total + widths.get(level), 0);
            const brightWidth = brightness.reduce((total, level) => total + widths.get(level), 0);
            this.brightnessWidth = brightWidth;
            CC.put(this.levelsBox, 'visible', count > 0);
            this.levelsBox.set_style('width: ' + bodyWidth + 'px;');
            CC.put(this.audioCard, 'visible', audio.length > 0);
            CC.put(this.brightnessCard, 'visible', brightness.length > 0);
            this.audioCard.set_style('width: ' + audioWidth + 'px;');
            this.brightnessCard.set_style('width: ' + brightWidth + 'px;');
            this.brightnessControls.set_style('width: ' + brightWidth + 'px;');
            this.brightnessScroll.set_style('width: ' + brightWidth + 'px; max-width: ' + brightWidth + 'px;');
            // Deliberate: several levels (volume, microphone, brightness) stand as vertical columns, so a
            // stack of same-direction bars never reads as endless controls (worse with the media player
            // above). A single level has no such risk and is laid out horizontally.
            for (const level of controls) {
                level.setCompact(count === 1);
                level.fit(widths.get(level));
            }
            this.refreshControlsPager();
        }
        refreshControlsPager() {
            const pages = this.controlsPages.length;
            const count = Math.max(1, Math.min(7, Math.floor((this.inner - 88) / 26)));
            const first = Math.max(0, Math.min(this.controlsPage - Math.floor(count / 2), pages - count));
            const last = Math.min(pages, first + count), range = first + ':' + last;
            if (range !== this.controlsDotRange) {
                const restore = this.controlsDots.contains(global.stage.get_key_focus());
                if (restore)
                    this.settingsButton.grab_key_focus();
                this.controlsDots.destroy_all_children();
                for (let index = first; index < last; index++) {
                    const dot = new CC.St.Button({ style_class: 'cc-page-dot', can_focus: true, track_hover: true,
                        accessible_role: CC.Atk.Role.TOGGLE_BUTTON });
                    dot.pageIndex = index;
                    dot.set_child(new CC.St.Bin({ style_class: 'cc-page-dot-mark' }));
                    this.trackPagerFocus(dot);
                    dot.connect('clicked', (_dot, button) => {
                        if (button !== undefined)
                            this.keyboardNavigation = button === 0;
                        this.selectControlsPage(index, true);
                    });
                    this.controlsDots.add_actor(dot);
                }
                this.controlsDotRange = range;
                if (restore && this.keyboardNavigation)
                    this.controlsDots.get_children().find((dot) => dot.pageIndex === this.controlsPage)?.grab_key_focus();
            }
            for (const dot of this.controlsDots.get_children()) {
                CC.put(dot, 'accessible_name', CC._('Page {0} of {1}').replace('{0}', String(dot.pageIndex + 1)).replace('{1}', String(pages)));
                CC.setChecked(dot, dot.pageIndex === this.controlsPage);
                const mark = dot.get_children()[0];
                this.theme.paintActive(mark, mark, dot.pageIndex === this.controlsPage);
            }
            if (pages <= 1 && this.controlsPager.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            CC.put(this.controlsPager, 'visible', pages > 1);
            CC.enable(this.controlsPrevious, this.controlsPage > 0);
            CC.enable(this.controlsNext, this.controlsPage < pages - 1);
        }
        fitBrightnessScroll() {
            if (!this.brightnessCard.visible)
                return;
            // The card keeps its natural height beside the volume card: short screens shrink the
            // home and then scroll the popup body, never a second area inside this card.
            CC.put(this.brightnessScroll, 'vscrollbar_policy', CC.St.PolicyType.NEVER);
            this.brightnessScroll.set_style('width: ' + this.brightnessWidth + 'px; max-width: ' + this.brightnessWidth + 'px;');
            const width = this.brightnessWidth;
            this.brightnessControls.set_style('width: ' + width + 'px;');
            const controls = this.brightnessChoices.filter(control => control.actor.visible);
            const count = controls.length;
            if (count > 0) {
                const base = Math.floor(width / count), remainder = width - base * count;
                controls.forEach((control, index) => control.fit(base + (index < remainder ? 1 : 0)));
            }
        }
        setControlVisible(actor, visible, fallback = this.current === 'home' ? this.settingsButton : this.back) {
            if (!visible && this.menu.isOpen && actor.contains(global.stage.get_key_focus()))
                fallback.grab_key_focus();
            CC.put(actor, 'visible', visible);
        }
        refreshHomeLevels() {
            const s = this.services, native = this.visible('brightness') && s.power.brightnessAvailable;
            const output = this.visible('audio') && s.audio.hasOutput, input = this.visible('microphone') && s.audio.hasInput;
            const externalEnabled = this.visible('displays');
            const external = externalEnabled && s.ddc.displays.some(display => display.ready && display.maximum > 0);
            if (this.current === 'home' && ((this.levelsPage === 'output' && !output) || (this.levelsPage === 'input' && !input) ||
                (this.levelsPage === 'brightness' && (!native || !externalEnabled || (!external && !s.ddc.scanning))))) {
                if (this.menu.isOpen)
                    this.settingsButton.grab_key_focus();
                const last = this.history[this.history.length - 1];
                if (last?.view === 'home') {
                    this.history.pop();
                    this.resetScrollPositions();
                    this.tilePage = last.tilePage;
                    this.controlsPage = last.controlsPage;
                    this.restoreScrollPositions(last.scroll);
                }
                this.levelsPage = '';
            }
            const main = this.levelsPage === '';
            const outputCaption = s.audio.pendingSelection() === undefined ? s.audio.outputName : CC._('Changing...');
            this.output.setScale(s.audio.outputScale);
            this.output.update(s.audio.volume, s.audio.icon, outputCaption, s.audio.muted, s.audio.volumeText, s.audio.volumeTarget);
            this.output.setPickerAvailable(s.audio.devices().length > 1);
            this.output.setPickerLabel();
            const inputCaption = s.audio.pendingSelection(true) === undefined ? s.audio.inputName : CC._('Changing...');
            this.homeInput.update(s.audio.inputVolume, s.audio.inputIcon, inputCaption, s.audio.inputMuted, undefined, s.audio.inputVolumeTarget);
            this.homeInput.setPickerAvailable(s.audio.devices(true).length > 1);
            this.homeInput.setPickerLabel(CC._('Input devices') + ': ' + inputCaption);
            const externalGroup = !native || this.levelsPage === 'brightness';
            const builtins = s.displays.monitors.filter(monitor => monitor.builtin && monitor.active);
            // A short caption: "Monitores externos" did not fit the narrow level column.
            this.brightness.update(s.power.brightness, 'display-brightness-symbolic', external ? CC._('Monitors') :
                builtins.length === 1 ? builtins[0].name : CC._('Screen'), false, undefined, s.power.brightnessTarget);
            if ((!native || !external) && this.brightness.selector.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            this.brightness.setPickerAvailable(native && external);
            this.brightness.setPickerLabel(CC._('Show monitor brightness'));
            this.refreshHomeMonitors();
            // Power.Screen reports one shared level; physical monitor metadata does not add controls.
            this.brightnessChoices = !externalGroup ? [this.brightness] :
                externalEnabled ? [...this.homeMonitorLevels.values()] : [];
            const hasLevels = output || input || this.brightnessChoices.length > 0;
            this.setControlVisible(this.levelsPanel, hasLevels, this.settingsButton);
            CC.put(this.levelsDivider, 'visible', hasLevels);
            this.setControlVisible(this.levelsHeader, !main, this.settingsButton);
            CC.put(this.levelsTitle, 'text', this.levelsPage === 'brightness' ? CC._('External monitors') :
                this.levelsPage === 'input' ? CC._('Input devices') : CC._('Output devices'));
            CC.describe(this.levelsBack, this.levelsTitle.text);
            this.refreshOutputPicker();
            this.fitHomeLevels();
        }
        refreshPendingContent() {
            // A service can change before its coalesced notification is delivered.
            if (Object.values(this.services).some((service, index) => service.changeVersion !== this.renderedVersions[index]))
                this.refresh();
        }
        activateCustom(id) {
            if (!this.scope.alive)
                return;
            const row = CC.customShortcuts(this.owner.option('custom-shortcuts')).find(row => row.id === id && row.enabled);
            if (!row)
                return;
            this.menu.close();
            this.services.desktop.runCustom(row);
        }
        refreshHomeMonitors() {
            const ddc = this.services.ddc;
            const displays = ddc.displays.filter(display => display.ready && display.maximum > 0);
            const buses = new Set(displays.map(display => display.bus));
            for (const [bus, control] of this.homeMonitorLevels) {
                if (!buses.has(bus)) {
                    if (control.actor.contains(global.stage.get_key_focus()))
                        this.settingsButton.grab_key_focus();
                    control.actor.destroy();
                    this.homeMonitorLevels.delete(bus);
                }
            }
            const names = new Map(), seen = new Map();
            const nameOf = (display) => this.services.displays.nameFor(display.identity) || display.name;
            for (const display of displays)
                names.set(nameOf(display), (names.get(nameOf(display)) || 0) + 1);
            for (const display of displays) {
                const name = nameOf(display);
                const index = (seen.get(name) || 0) + 1;
                seen.set(name, index);
                const caption = (names.get(name) || 0) > 1 ? name + ' · ' + index : name;
                let control = this.homeMonitorLevels.get(display.bus);
                if (!control) {
                    control = new CC.LevelControl(CC._('Brightness'), (value, target) => ddc.setBrightness(display.bus, value, target), null, null, this.menu, 'display-brightness-symbolic', this.theme, null, true);
                    this.brightnessControls.add_actor(control.actor);
                    this.homeMonitorLevels.set(display.bus, control);
                    control.setTrack(this.levelTrack);
                    control.applyAccent(this.levelAccent);
                }
                control.setTitle(CC._('Brightness'), CC._('Brightness') + ': ' + caption);
                control.update(display.value / display.maximum, 'display-brightness-symbolic', caption, false, undefined, display);
                CC.enable(control.slider.actor, !ddc.scanning);
            }
        }
    }
    CC.ViewHome = ViewHome;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Network rows per step, and milliseconds between steps. */
    const WIFI_STEP = 3, WIFI_TICK = 30;
    /** Detail pages: actions, network, monitors and per-module content. */
    class ViewDetail extends CC.ViewHome {
        /** Completes a long network list a few rows at a time, once the page has finished sliding in. */
        growWifiList(wait = CC.AFTER_PAGE) {
            if (this.wifiGrowth || !this.wifiList.incomplete)
                return;
            this.wifiGrowth = this.scope.later(wait, () => {
                this.wifiGrowth = 0;
                if (this.current !== 'wifi' || !this.menu.isOpen)
                    return;
                this.wifiList.grow(WIFI_STEP);
                if (this.wifiList.incomplete)
                    this.growWifiList(WIFI_TICK);
                else
                    this.fitListScrolls();
            });
        }
        displayPage(view, levelsPage, focus, position) {
            const changed = this.current !== view;
            const transition = changed || this.levelsPage !== levelsPage;
            if (transition) {
                this.cancelLevelInput();
                this.resetScrollPositions();
            }
            // Keep keyboard focus within the popup before hiding the current page.
            // Cinnamon's PopupMenuManager closes menus when the focused actor
            // disappears or focus leaves the active menu (not only on outside clicks).
            if (transition && focus && this.menu.isOpen)
                this.settingsButton.grab_key_focus();
            this.current = view;
            this.levelsPage = levelsPage;
            if (changed) {
                this.scope.cancel(this.wifiGrowth);
                this.wifiGrowth = 0;
                if (view === 'wifi') {
                    // Enough to fill the page: a row takes about 50 px and the rest of the page about 180.
                    this.wifiList.startWith(Math.max(8, Math.ceil((this.availableHeight - 180) / 50)));
                }
            }
            if (transition)
                this.controlsPage = position?.controlsPage ?? 0;
            if (position)
                this.tilePage = position.tilePage;
            this.notificationCenter.setOpen(view === 'notifications');
            if (view !== 'home')
                this.batteryTooltip.hide();
            // Update back-button visibility BEFORE grab_key_focus so the actor
            // is visible when focus is requested (Cinnamon ignores focus on hidden actors).
            this.back.visible = view !== 'home';
            this.home.visible = view === 'home';
            this.detail.visible = view !== 'home';
            this.footer.visible = view === 'home';
            this.footerGroup.visible = view === 'home';
            this.networkPage.visible = view === 'network' || view === 'wifi';
            this.detailHelp.visible = view === 'nightlight' || view === 'notifications';
            this.bluetoothSwitch.actor.visible = view === 'bluetooth';
            this.detailScroll.visible = this.list.actor.visible = !['home', 'network', 'wifi', 'nightlight', 'notifications'].includes(view);
            this.monitorsScroll.visible = this.monitorsBox.visible = view === 'displays';
            this.displayModesHeader.visible = view === 'displays';
            this.detailSectionHeader.visible = this.detailSectionTitle.visible = view === 'vpn' || view === 'bluetooth' || view === 'virtual-networks' ||
                view === 'output' || view === 'input' || view === 'drives' || view === 'printers';
            this.quickToggle.visible = view === 'nightlight' || view === 'notifications';
            // Bluetooth-off is a real informational notice. VPN connectivity
            // is already represented by its saved-connection rows; showing a
            // second status card would repeat the same information.
            this.detailStatus.visible = view === 'bluetooth' &&
                (!this.services.bluetooth.available || !this.services.bluetooth.canTogglePower);
            this.detailEmpty.visible = false;
            this.wifiEmpty.visible = false;
            this.detailOutput.actor.visible = view === 'output' && this.services.audio.hasOutput;
            this.keyboardLevel.actor.visible = view === 'keyboard' && this.services.power.keyboard.maxLevel > CC.KeyboardBacklightService.levelListMaximum;
            this.input.actor.visible = view === 'input' && this.services.audio.hasInput;
            const names = { home: '', network: this.services.network.otherInterfaces.length ? CC._('Network') : CC._('Ethernet'), wifi: CC._('Wi-Fi'), 'power-mode': CC._('Power mode'), power: CC._('Energy'), bluetooth: CC._('Bluetooth'),
                vpn: CC._('VPN'), 'virtual-networks': CC._('Virtual networks'), output: CC._('Output devices'), input: CC._('Input devices'), drives: CC._('Removable devices'),
                nightlight: CC._('Night light'), keyboard: CC._('Keyboard backlight'), notifications: this.visible('notification-center') ? CC._('Notifications') : CC._('Do not disturb'),
                printers: CC._('Print queue'), displays: CC._('Monitors') };
            this.title.text = names[view];
            // Focus lands on Back: a screen reader then also says which page this is.
            CC.describe(this.back, names[view]);
            // The empty home label still balances the battery and settings on the right.
            this.title.visible = true;
            if (changed) {
                this.list.update([]);
                this.buildDetailActions();
                this.scope.cancel(this.pageRead);
                this.pageRead = view !== 'printers' ? 0 : this.scope.later(CC.AFTER_PAGE, () => {
                    this.pageRead = 0;
                    if (this.menu.isOpen && !this.services.printers.busy)
                        this.services.printers.refresh(true);
                });
            }
            if (transition)
                this.fit();
            // Back (or home) slides in from the leading side, a deeper page from the trailing side.
            if (transition && this.menu.isOpen)
                CC.enterPage(view === 'home' ? this.home : this.detail, position || (view === 'home' && !levelsPage) ? -1 : 1);
            this.services.network.setListOpen(view === 'wifi' && this.menu.isOpen, this);
            this.refresh();
            if (focus && this.menu.isOpen) {
                const restored = this.levelsPage === levelsPage ? position : undefined;
                const tile = restored?.tileKey ? this.tileKeys.indexOf(restored.tileKey) : -1;
                if (tile >= 0 && view === 'home') {
                    const page = Math.floor(tile / this.pageSize());
                    if (page !== this.tilePage) {
                        this.tilePage = page;
                        this.reflow(this.tileKeys);
                    }
                }
                if (restored) {
                    // Adjustments can still have the bounds from the previous allocation.
                    this.restoreScrollPositions(restored.scroll);
                }
                const origin = restored?.detailAction ? this.detailActions.get_children().find((button) => button.accessible_name === restored.detailAction) : restored?.origin;
                const target = origin && !origin.is_finalized?.() && origin.can_focus && origin.visible &&
                    origin.mapped !== false && this.root.contains(origin) ? origin :
                    this.levelsPage ? this.levelsBack : view === 'home' ? this.settingsButton : this.back;
                (this.keyboardNavigation ? target : this.focusRest).grab_key_focus();
                if (target === origin) {
                    target.set_hover?.(false);
                    target.highlightFocus?.(this.keyboardNavigation);
                }
            }
        }
        addDetailAction(title, callback, image = 'preferences-system-symbolic') {
            const button = new CC.St.Button({ style_class: 'cc-advanced-action', can_focus: true, x_fill: true,
                accessible_name: title });
            const content = new CC.St.BoxLayout({ style_class: 'cc-advanced-content', x_expand: true });
            content.add_actor(CC.icon(image, 15));
            content.add_actor(this.theme.label(title, 'cc-action-name'));
            content.add_actor(CC.icon('go-next-symbolic', 12));
            button.set_child(content);
            button.set_style('width: ' + Math.max(80, this.inner - CC.horizontalInset(button, 24)) + 'px;');
            button.connect('clicked', callback);
            this.detailActions.add_actor(button);
            return button;
        }
        /** A list refresh belongs to its section heading, not to the settings links at the bottom. */
        addRefreshAction(title, status, callback, header) {
            const action = new CC.RefreshButton(title, status, callback);
            action.actor.add_style_class_name('cc-section-refresh');
            this.refreshActions.push(action);
            header.add_actor(action.actor);
        }
        buildDetailActions() {
            this.detailActions.destroy_all_children();
            for (const action of this.refreshActions)
                action.actor.destroy();
            this.refreshActions = [];
            this.networkLoginAction = null;
            this.energyAction = null;
            this.detailActions.add_actor(new CC.St.BoxLayout({ style_class: 'cc-separator' }));
            const s = this.services;
            switch (this.current) {
                case 'network':
                    this.addRefreshAction(CC._('Refresh interfaces'), s.network.wiredRefresh, () => s.network.refreshInterfaces(), this.wiredHeader);
                // falls through: the network view inherits the wifi login and settings actions
                case 'wifi':
                    this.networkLoginAction = this.addDetailAction(CC._('Sign in to network'), () => {
                        this.menu.close();
                        s.desktop.networkLogin(s.network.portalUri);
                    }, 'network-workgroup-symbolic');
                    this.networkLoginAction.visible = s.network.portal;
                    this.addDetailAction(CC._('Network settings'), () => this.openSettings('network'));
                    break;
                case 'bluetooth':
                    this.addRefreshAction(CC._('Refresh paired devices'), s.bluetooth.listRefresh, () => s.bluetooth.refreshDevices(), this.detailSectionHeader);
                    this.addDetailAction(CC._('Pair or remove Bluetooth devices'), () => {
                        this.menu.close();
                        s.desktop.bluetoothManager();
                    }, 'bluetooth-active-symbolic');
                    break;
                case 'virtual-networks':
                    this.addDetailAction(CC._('Manage virtual networks'), () => { this.menu.close(); s.desktop.connectionEditor(); });
                    break;
                case 'vpn':
                    this.addDetailAction(CC._('Manage VPN connections'), () => this.openSettings('network'));
                    break;
                case 'printers':
                    if (CC.optionalTool('system-config-printer'))
                        this.addDetailAction(CC._('Manage printers'), () => { this.menu.close(); s.printers.openManager(); }, 'printer-symbolic');
                    break;
                case 'displays':
                    this.addDetailAction(CC._('Display settings'), () => this.openSettings('display'), 'video-display-symbolic');
                    break;
                case 'power-mode':
                    this.energyAction = this.addDetailAction(CC._('Energy'), button => this.show('power', true, button), 'battery-symbolic');
                    this.energyAction.visible = s.power.batteryRows.length > 0;
                    this.addDetailAction(CC._('Power settings'), () => this.openSettings('power'));
                    break;
                case 'power':
                    if (s.powerMode.available)
                        this.addDetailAction(CC._('Power mode'), button => this.show('power-mode', true, button), s.powerMode.icon);
                    this.addDetailAction(CC._('Power settings'), () => this.openSettings('power'));
                    break;
                case 'keyboard':
                    this.addDetailAction(CC._('Power settings'), () => this.openSettings('power'));
                    break;
                case 'nightlight':
                    this.addDetailAction(CC._('Night light settings'), () => this.openSettings('nightlight'));
                    break;
                case 'notifications':
                    this.addDetailAction(CC._('Notification settings'), () => this.openSettings('notifications'));
                    break;
                case 'drives':
                    this.addDetailAction(CC._('Removable device settings'), () => this.openSettings('default'));
                    break;
                case 'output':
                case 'input':
                    this.addDetailAction(CC._('Sound settings'), () => this.openSettings('sound'));
                    break;
            }
        }
        syncDisplayRefresh() {
            const states = [...(this.services.displays.available ? [this.services.displays.listRefresh] : []),
                ...(this.services.ddc.available ? [this.services.ddc.listRefresh] : [])];
            this.displayRefreshStatus.phase = states.some(status => status.phase === 'running') ? 'running' :
                states.some(status => status.phase === 'error') ? 'error' : states.some(status => status.phase === 'done') ? 'done' : 'idle';
            this.displayRefreshStatus.message = states.filter(status => status.phase === 'error').map(status => status.message).filter(Boolean).join('\n');
            this.displayRefreshButton.update();
        }
        refreshMonitors() {
            const ddc = this.services.ddc;
            const displays = this.services.displays, choices = displays.choices;
            const brightnessDisplays = ddc.displays.filter(display => display.ready && display.maximum > 0);
            this.list.update(choices.map(choice => ({ key: 'mode:' + choice.mode, name: choice.name, detail: choice.detail,
                icon: 'video-display-symbolic', active: choice.active, rowAction: true, enabled: !choice.active && !displays.busy,
                actionLabel: choice.active ? CC._('Selected') : CC._('Select'),
                action: () => { this.menu.close(false); displays.select(choice.mode); } })));
            this.setControlVisible(this.detailScroll, choices.length > 0);
            CC.put(this.list.actor, 'visible', choices.length > 0);
            this.connectedDisplays.update(displays.monitors.map(monitor => ({ key: 'monitor:' + monitor.connector, name: monitor.name,
                detail: [monitor.detail, [monitor.port, monitor.primary ? CC._('Primary display') : ''].filter(Boolean).join(' · ')].filter(Boolean).join('\n'),
                wrapDetail: true, icon: 'video-display-symbolic' })));
            CC.put(this.connectedDisplaysHeader, 'visible', displays.available || ddc.available);
            CC.put(this.connectedDisplays.actor, 'visible', displays.monitors.length > 0);
            CC.put(this.monitorBrightnessHeading, 'visible', brightnessDisplays.length > 0);
            CC.put(this.detailSectionTitle, 'visible', false);
            CC.put(this.displayModesHeader, 'visible', choices.length > 0);
            const shortcut = displays.shortcut;
            CC.put(this.displayShortcut, 'text', shortcut);
            CC.put(this.displayShortcut, 'accessible_name', CC._('Switch displays') + ': ' + shortcut);
            CC.put(this.displayShortcut, 'visible', Boolean(shortcut));
            CC.put(this.detailHelp, 'visible', false);
            this.setControlVisible(this.monitorsScroll, displays.available || ddc.available);
            CC.put(this.monitorsBox, 'visible', displays.available || ddc.available);
            const buses = new Set(brightnessDisplays.map(display => display.bus));
            for (const [bus, control] of this.monitorLevels) {
                if (!buses.has(bus)) {
                    if (control.actor.contains(global.stage.get_key_focus()))
                        this.settingsButton.grab_key_focus();
                    control.actor.destroy();
                    this.monitorLevels.delete(bus);
                }
            }
            for (const display of brightnessDisplays) {
                let control = this.monitorLevels.get(display.bus);
                if (!control) {
                    control = new CC.LevelControl(display.name, (value, target) => ddc.setBrightness(display.bus, value, target), null, null, this.menu, undefined, this.theme);
                    control.fit(this.inner);
                    this.monitorsBox.add_actor(control.actor);
                    this.monitorLevels.set(display.bus, control);
                    control.applyAccent(this.levelAccent);
                }
                // The same name as in the connected displays list (matched by EDID), not ddcutil's model code.
                control.setTitle(displays.nameFor(display.identity) || display.name);
                control.update(display.maximum ? display.value / display.maximum : 0, 'display-brightness-symbolic', '', false, undefined, display);
                CC.enable(control.slider.actor, display.ready && !ddc.scanning);
            }
            const empty = !displays.monitors.length && !brightnessDisplays.length;
            CC.put(this.detailEmpty, 'visible', empty);
            CC.put(this.detailEmptyTitle, 'text', CC._('Display settings'));
            CC.put(this.detailEmptyInfo, 'text', CC._('Manage connected displays in Cinnamon settings.'));
            this.detailEmptyIcon.icon_name = 'display-brightness-symbolic';
        }
        refreshNetwork() {
            const s = this.services.network;
            const wireless = this.current === 'wifi';
            if (this.networkLoginAction) {
                CC.put(this.networkLoginAction, 'visible', s.portal);
                CC.enable(this.networkLoginAction, this.services.desktop.canOpenUri);
            }
            const networkingOff = s.ready && !s.networkingEnabled;
            const focus = global.stage.get_key_focus();
            if (!networkingOff && focus && this.networkPowerSwitch.actor.contains(focus))
                this.back.grab_key_focus();
            CC.put(this.networkPowerSwitch.actor, 'visible', networkingOff);
            this.networkPowerSwitch.update(CC._('Networking'), s.networkingEnabled ? CC._('On') : CC._('Off'), s.networkingEnabled ? 'network-wired-symbolic' : 'network-offline-symbolic', s.networkingTarget, s.ready);
            const wired = wireless ? [] : s.wiredRows.reduce((rows, row) => rows.concat(s.profileRows(row)), []);
            const other = wireless ? [] : s.otherInterfaces;
            for (const actor of [this.wiredHeader, this.wiredHeading])
                CC.put(actor, 'visible', !wireless && (wired.length > 0 || other.length > 0));
            const showWired = wired.length > 0 || other.length > 0;
            this.setControlVisible(this.wiredScroll, showWired);
            CC.put(this.wiredList.actor, 'visible', showWired);
            this.wiredList.update([...wired.map(row => ({ ...row,
                    name: CC._('Ethernet'),
                    detail: CC.cleanLabel(row.device?.get_iface(), CC._('Wired interface')) + ' · ' + row.detail,
                    actionLabel: row.active ? CC._('Disconnect') : row.connecting ? CC._('Cancel') : CC._('Connect'),
                    // Connecting is safe via the whole row; keep a distinct button
                    // for disconnecting an active wired link to avoid accidents.
                    rowAction: !row.active && !row.connecting,
                    actionIcon: row.active || row.connecting ? 'window-close-symbolic' : 'list-add-symbolic',
                    action: () => {
                        s.activate(row, (device, ap) => {
                            this.menu.close();
                            this.services.desktop.advancedNetwork(device, ap);
                        });
                    }
                })), ...other.map(row => ({ ...row, actionLabel: CC._('Network settings'), rowAction: true,
                    action: () => this.openSettings('network') }))]);
            const adapters = s.wifiAdapters;
            this.setControlVisible(this.wifiToggle, wireless && adapters.length > 0);
            const wifiSummary = !s.networkingEnabled ? CC._('Networking is off') :
                !s.hardwareEnabled ? CC._('Blocked by hardware') :
                    adapters.map(a => a.name + ' · ' + a.detail).join(' / ');
            this.wifiSwitch.update(CC._('Wi-Fi'), wifiSummary, s.wifiEnabled ? 'network-wireless-symbolic' : 'network-wireless-disabled-symbolic', s.wifiTarget && s.hardwareEnabled && s.networkingEnabled, s.ready && s.networkingEnabled && s.hardwareEnabled);
            CC.put(this.wifiAdapterLabel, 'visible', !s.ready || (wireless ? !adapters.length : !wired.length && !other.length));
            CC.put(this.wifiAdapterLabel, 'text', !s.ready ? CC._('NetworkManager is unavailable.') :
                wireless ? CC._('No Wi-Fi adapters detected.') : CC._('No wired interfaces detected.'));
            const hasNetworks = wireless && adapters.length > 0 && s.networkingEnabled && s.wifiEnabled && s.hardwareEnabled;
            this.setControlVisible(this.wifiNetworksHeader, hasNetworks);
            this.setControlVisible(this.wifiScroll, hasNetworks);
            CC.put(this.wifiList.actor, 'visible', hasNetworks);
            CC.enable(this.refreshNetworksAction, s.ready && hasNetworks);
            const networks = hasNetworks ? s.rows.filter(r => r.kind === 'wifi')
                .reduce((rows, row) => rows.concat(s.profileRows(row)), []) : [];
            if (this.wifiList.exceeds(networks.length))
                this.wifiList.resize(this.listWidth(this.wifiScroll, true));
            this.wifiList.update(networks.map(row => ({ ...row,
                actionLabel: row.active ? CC._('Disconnect') : row.connecting ? CC._('Cancel') : CC._('Connect'),
                // Connected = check; secured = padlock; open = no end glyph.
                trailingIcon: row.secure ? 'system-lock-screen-symbolic' : undefined,
                rowAction: true,
                action: () => {
                    s.activate(row, (device, ap) => {
                        this.menu.close();
                        this.services.desktop.advancedNetwork(device, ap);
                    });
                }
            })));
            this.growWifiList();
            CC.put(this.wifiEmpty, 'visible', hasNetworks && !networks.length);
            CC.put(this.wifiEmptyTitle, 'text', s.wifiRefresh.phase === 'running' ? CC._('Searching for Wi-Fi networks...') : CC._('No nearby networks'));
            CC.put(this.wifiEmptyInfo, 'text', s.wifiRefresh.phase === 'error' ? s.wifiRefresh.message : CC._('Try refreshing the network list.'));
        }
        renderStatus() {
            const s = this.services;
            if (this.current === 'bluetooth') {
                this.detailStatusIcon.icon_name = s.bluetooth.powered ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic';
                CC.put(this.detailStatusTitle, 'text', !s.bluetooth.available ? CC._('Bluetooth unavailable') :
                    s.bluetooth.powered ? CC._('Bluetooth is on') : CC._('Bluetooth is off'));
                CC.put(this.detailStatusInfo, 'text', s.bluetooth.powered ?
                    (s.bluetooth.connectedCount ? s.bluetooth.summary : CC._('No devices connected')) :
                    s.bluetooth.canTogglePower ? CC._('Turn on Bluetooth to see paired devices.') :
                        CC._('Bluetooth Manager can manage the adapter and pairing.'));
            }
            CC.put(this.detailStatusInfo, 'visible', Boolean(this.detailStatusInfo.text));
        }
        refreshDetail(drivesRows = this.services.drives.rows) {
            const s = this.services;
            this.renderStatus();
            this.setControlVisible(this.bluetoothSwitch.actor, this.current === 'bluetooth' && s.bluetooth.available);
            if (this.current === 'bluetooth') {
                this.bluetoothSwitch.update(CC._('Bluetooth'), s.bluetooth.powerBusy ? CC._('Changing...') : s.bluetooth.summary, s.bluetooth.powered ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic', s.bluetooth.powered, s.bluetooth.canTogglePower && !s.bluetooth.powerBusy);
                CC.put(this.detailStatus, 'visible', !s.bluetooth.available || !s.bluetooth.canTogglePower);
            }
            let help = '';
            CC.put(this.quickToggle, 'visible', this.current === 'nightlight' || this.current === 'notifications');
            if (this.current === 'nightlight') {
                this.detailSwitch.update(CC._('Night light'), s.desktop.nightState, s.desktop.nightEnabled ? 'weather-clear-night-symbolic' : 'weather-clear-symbolic', s.desktop.nightEnabled, s.desktop.canToggleNightLight);
                help = (s.desktop.canToggleNightLight ? CC._('Adjust the schedule and color temperature in Cinnamon settings.') : CC._('Managed by system policy'));
            }
            else if (this.current === 'notifications') {
                this.detailSwitch.update(CC._('Do not disturb'), s.desktop.dnd ? CC._('On') : CC._('Off'), 'notifications-disabled-symbolic', s.desktop.dnd, s.desktop.canToggleNotifications);
                if (!s.desktop.canToggleNotifications)
                    help = CC._('Managed by system policy');
            }
            if (help)
                CC.put(this.detailHelp, 'text', help);
            CC.put(this.detailHelp, 'visible', Boolean(help));
            if (this.current === 'network' || this.current === 'wifi') {
                CC.put(this.detailEmpty, 'visible', false);
                this.refreshNetwork();
                return;
            }
            if (this.current === 'displays') {
                this.refreshMonitors();
                return;
            }
            let entries = [];
            let section = '';
            let emptyTitle = '';
            let emptyInfo = '';
            let emptyIcon = 'dialog-information-symbolic';
            switch (this.current) {
                case 'keyboard':
                    const keyboard = s.power.keyboard, keyboardTarget = keyboard.brightnessTarget;
                    entries = keyboard.levels.map(level => ({ key: String(level.value), name: level.name,
                        detail: level.value === 0 ? CC._('Off') : '', icon: 'keyboard-brightness-symbolic', active: level.active, rowAction: true,
                        enabled: !level.active && !s.power.keyboard.busy,
                        actionLabel: level.active ? CC._('Selected') : CC._('Select'),
                        action: () => keyboard.setLevel(level.value, keyboardTarget) }));
                    if (keyboard.devices.length > 1)
                        entries.unshift(...keyboard.devices.map(device => ({
                            key: device.path, name: device.name, detail: device.active ? CC._('Selected') : '',
                            icon: 'input-keyboard-symbolic', active: device.active, rowAction: true,
                            enabled: !device.active && !keyboard.busy, actionLabel: CC._('Select'),
                            action: () => keyboard.selectDevice(device.path)
                        })));
                    if (keyboard.maxLevel <= CC.KeyboardBacklightService.levelListMaximum) {
                        if (this.keyboardLevel.actor.contains(global.stage.get_key_focus()))
                            this.settingsButton.grab_key_focus();
                        this.keyboardLevel.cancelInput();
                    }
                    CC.put(this.keyboardLevel.actor, 'visible', keyboard.maxLevel > CC.KeyboardBacklightService.levelListMaximum);
                    if (this.keyboardLevel.actor.visible)
                        this.keyboardLevel.update(keyboard.brightness, 'keyboard-brightness-symbolic', '', false, keyboard.brightnessLabel, keyboardTarget);
                    section = CC._('Brightness levels');
                    emptyTitle = CC._('Keyboard backlight unavailable');
                    emptyInfo = CC._('No supported keyboard backlight was detected.');
                    emptyIcon = 'keyboard-brightness-symbolic';
                    break;
                case 'power-mode':
                    entries = s.powerMode.modes.map(mode => ({ key: mode.id, name: mode.name, detail: mode.detail, wrapDetail: true,
                        icon: mode.icon, active: mode.active, rowAction: true,
                        enabled: !mode.active && !s.powerMode.busy,
                        actionLabel: mode.active ? CC._('Selected') : CC._('Select'),
                        action: () => s.powerMode.setProfile(mode.id) }));
                    if (s.powerMode.degradation)
                        entries.unshift({ key: 'degraded', name: CC._('Performance limited'),
                            detail: s.powerMode.degradation, icon: 'dialog-warning-symbolic', wrapDetail: true });
                    entries.push(...s.powerMode.holds.map(hold => ({ ...hold, wrapDetail: true })));
                    section = CC._('Power mode');
                    emptyTitle = CC._('Power profiles unavailable');
                    emptyInfo = CC._('Check that power-profiles-daemon is running.');
                    emptyIcon = 'power-profile-balanced-symbolic';
                    break;
                case 'power':
                    entries = s.power.batteryRows.map(row => ({ ...row, wrapDetail: true,
                        enabled: !s.power.busy,
                        actionLabel: row.canLimit ? (row.busy ? CC._('Changing...') : row.limited ? CC._('Disable charge limit') : CC._('Enable charge limit')) : '',
                        actionIcon: row.limited ? 'battery-full-charged-symbolic' : 'battery-good-symbolic',
                        action: () => s.power.setChargeLimit(row.key, !row.limited) }));
                    section = CC._('Batteries and devices');
                    emptyTitle = CC._('No batteries detected');
                    emptyInfo = CC._('Battery devices will appear when connected.');
                    emptyIcon = 'battery-missing-symbolic';
                    break;
                case 'virtual-networks':
                    entries = s.network.virtualRows.map(row => !row.profile ? { ...row, enabled: undefined } : { ...row,
                        actionLabel: row.active ? CC._('Disconnect') : row.connecting ? CC._('Cancel') : CC._('Connect'),
                        actionIcon: row.active || row.connecting ? 'window-close-symbolic' : 'list-add-symbolic',
                        rowAction: true,
                        action: () => s.network.activate(row, () => { }) });
                    section = CC._('Interfaces');
                    emptyTitle = CC._('No active virtual networks');
                    emptyIcon = 'network-workgroup-symbolic';
                    break;
                case 'vpn':
                    entries = s.network.vpnRows.map(row => ({ ...row,
                        actionLabel: row.active ? CC._('Disconnect') : row.connecting ? CC._('Cancel') : CC._('Connect'),
                        actionIcon: row.active || row.connecting ? 'window-close-symbolic' : 'list-add-symbolic',
                        rowAction: true,
                        action: () => s.network.activate(row, () => { }) }));
                    section = CC._('Saved connections');
                    emptyTitle = CC._('No saved VPN connections');
                    emptyInfo = CC._('Add a VPN connection in Network Settings.');
                    emptyIcon = 'network-vpn-symbolic';
                    break;
                case 'bluetooth':
                    entries = s.bluetooth.devices.map(device => ({ key: device.path, name: device.name,
                        detail: (device.blocked ? CC._('Blocked') : s.bluetooth.deviceAction(device.path) === 'connecting' ? CC._('Connecting...') :
                            s.bluetooth.deviceAction(device.path) === 'disconnecting' ? CC._('Disconnecting...') : device.connected ? CC._('Connected') : CC._('Paired')) +
                            (device.battery !== null ? ' · ' + device.battery + '%' : '') +
                            (s.bluetooth.adapterCount > 1 ? ' · ' + device.adapterName : ''),
                        icon: device.icon, active: device.connected,
                        connecting: s.bluetooth.deviceAction(device.path) === 'connecting',
                        enabled: device.available && !device.blocked && !s.bluetooth.powerBusy,
                        actionLabel: !device.generic && !device.connected ? CC._('Manage services') : s.bluetooth.deviceAction(device.path) === 'connecting' ? CC._('Cancel') :
                            s.bluetooth.deviceAction(device.path) === 'disconnecting' ? CC._('Connect') :
                                device.connected ? CC._('Disconnect') : s.bluetooth.powered && !device.blocked ? CC._('Connect') : '',
                        actionIcon: device.connected ? 'window-close-symbolic' : 'list-add-symbolic',
                        rowAction: device.available && !device.blocked,
                        status: !device.available ? CC._('Adapter is off') : device.blocked ? CC._('Blocked') : '',
                        action: () => {
                            if (!device.generic && !device.connected) {
                                this.menu.close(false);
                                s.desktop.bluetoothManager();
                            }
                            else {
                                const pending = s.bluetooth.deviceAction(device.path);
                                // Connecting may require Blueman's external authentication agent.
                                if (pending ? pending === 'disconnecting' : !device.connected)
                                    this.menu.close(false);
                                s.bluetooth.toggleDevice(device);
                            }
                        } }));
                    entries.push(...s.bluetooth.devices.filter(d => d.services && (d.generic || d.connected)).map(device => ({
                        key: device.path + ':services', name: device.name, detail: CC._('Manage services'),
                        icon: device.icon, rowAction: true, actionLabel: CC._('Manage services'),
                        action: () => { this.menu.close(); s.desktop.bluetoothManager(); }
                    })));
                    section = CC._('Paired devices');
                    emptyTitle = CC._('No paired devices');
                    emptyInfo = CC._('Pair a device using Bluetooth Manager.');
                    emptyIcon = 'bluetooth-disabled-symbolic';
                    break;
                case 'output':
                case 'input': {
                    const input = this.current === 'input';
                    const pending = s.audio.pendingSelection(input);
                    entries = s.audio.devices(input).map(device => ({ key: String(device.id), name: device.name,
                        detail: pending === device.id ? CC._('Changing...') : device.active ? CC._('Active device') : device.detail,
                        icon: input ? 'audio-input-microphone-symbolic' : 'audio-speakers-symbolic', active: device.active,
                        rowAction: true, enabled: !device.active && pending === undefined,
                        actionLabel: pending === device.id ? CC._('Changing...') : device.active ? CC._('Selected') : CC._('Select'),
                        actionIcon: 'object-select-symbolic',
                        action: () => s.audio.select(device.id, input) }));
                    section = input ? CC._('Recording devices') : CC._('Playback devices');
                    emptyTitle = CC._('No audio devices');
                    emptyInfo = CC._('Connect an audio device or check your sound settings.');
                    emptyIcon = 'audio-card-symbolic';
                    if (!(input && s.audio.hasInput)) {
                        if (this.input.actor.contains(global.stage.get_key_focus()))
                            this.settingsButton.grab_key_focus();
                        this.input.cancelInput();
                    }
                    CC.put(this.input.actor, 'visible', input && s.audio.hasInput);
                    if (input && s.audio.hasInput)
                        this.input.update(s.audio.inputVolume, s.audio.inputIcon, '', s.audio.inputMuted, undefined, s.audio.inputVolumeTarget);
                    if (!(!input && s.audio.hasOutput)) {
                        if (this.detailOutput.actor.contains(global.stage.get_key_focus()))
                            this.settingsButton.grab_key_focus();
                        this.detailOutput.cancelInput();
                    }
                    CC.put(this.detailOutput.actor, 'visible', !input && s.audio.hasOutput);
                    if (!input && s.audio.hasOutput) {
                        this.detailOutput.setScale(s.audio.outputScale);
                        this.detailOutput.update(s.audio.volume, s.audio.icon, '', s.audio.muted, s.audio.volumeText, s.audio.volumeTarget);
                    }
                    break;
                }
                case 'printers':
                    entries = s.printers.printers.map(printer => ({ key: 'printer:' + printer.id, name: printer.name,
                        detail: printer.detail, icon: printer.warning ? 'printer-error-symbolic' : 'printer-symbolic',
                        wrapDetail: true, rowAction: true, enabled: CC.optionalTool('system-config-printer'),
                        trailingIcon: 'go-next-symbolic',
                        actionLabel: CC._('Open this printer queue'),
                        action: () => { this.menu.close(); s.printers.openManager(printer.id); } }));
                    entries.push(...s.printers.jobs.map(job => ({ key: job.key, name: job.name,
                        detail: CC.printJobState(job.state) + ' · ' + job.detail,
                        icon: job.warning ? 'printer-error-symbolic' : 'printer-symbolic', wrapDetail: true,
                        trailingIcon: 'go-next-symbolic',
                        rowAction: true, enabled: CC.optionalTool('system-config-printer'), actionLabel: CC._('Open this printer queue'),
                        action: () => { this.menu.close(); s.printers.openManager(job.printer); } })));
                    if (s.printers.truncated)
                        entries.push({ key: 'more', name: CC._('List limited'),
                            detail: CC.plural('%d print job', '%d print jobs', s.printers.jobCount), icon: 'view-more-symbolic',
                            rowAction: true, enabled: CC.optionalTool('system-config-printer'), actionLabel: CC._('Manage printers'),
                            action: () => { this.menu.close(); s.printers.openManager(); } });
                    section = !s.printers.ready && entries.length ? CC._('Last known printer status') : CC._('Printers and jobs');
                    emptyTitle = s.printers.busy ? CC._('Loading print queue...') :
                        s.printers.ready ? CC._('No printers or pending jobs') : CC._('Printing service unavailable');
                    emptyInfo = s.printers.listRefresh.message || CC._('New print jobs will appear here.');
                    emptyIcon = 'printer-symbolic';
                    break;
                case 'drives':
                    entries = drivesRows.map(row => ({ key: row.key, name: row.name,
                        detail: [row.device || '', !row.mounted ? CC._('Not mounted') : row.eject ? CC._('Safely remove this device') : CC._('Mounted')]
                            .filter(Boolean).join(' · '),
                        icon: 'drive-removable-media-symbolic', actionLabel: !row.enabled ? '' : !row.mounted ? CC._('Mount') : row.eject ? CC._('Eject') : CC._('Unmount'),
                        actionIcon: 'media-eject-symbolic',
                        // Release the popup grab for native password and safe-removal dialogs.
                        enabled: row.enabled && !s.drives.busy, action: () => {
                            this.menu.close(false);
                            this.scope.later(0, () => s.drives.operate(row));
                        } }));
                    section = CC._('Removable devices');
                    emptyTitle = CC._('No removable devices');
                    emptyInfo = CC._('Removable storage devices will appear when connected.');
                    emptyIcon = 'drive-removable-media-symbolic';
                    break;
            }
            CC.put(this.detailSectionTitle, 'text', section);
            // A heading that only repeats the page title right above it adds nothing.
            for (const actor of [this.detailSectionHeader, this.detailSectionTitle])
                CC.put(actor, 'visible', Boolean(section) && section !== this.title.text &&
                    !(this.current === 'bluetooth' && !s.bluetooth.powered && !entries.length));
            if (!entries.length && this.list.actor.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            this.list.update(entries);
            CC.put(this.detailEmpty, 'visible', Boolean(section) && !entries.length &&
                !(this.current === 'keyboard' && s.power.keyboard.brightnessAvailable) &&
                !(this.current === 'bluetooth' && !s.bluetooth.powered));
            CC.put(this.detailEmptyTitle, 'text', emptyTitle);
            CC.put(this.detailEmptyInfo, 'text', emptyInfo);
            this.detailEmptyIcon.icon_name = emptyIcon;
        }
    }
    CC.ViewDetail = ViewDetail;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Quiet time after loading or a theme change, longest hold of the shell (µs) and rest between holds. */
    const WARM_UP_DELAY = 3000, WARM_UP_SLICE = 6000, WARM_UP_PAUSE = 25;
    /** Builds the actor tree once and connects menu, theme and input signals. */
    class ViewBuilder extends CC.ViewDetail {
        constructor() {
            super(...arguments);
            this.stopStageInput = null;
            this.preparedOnce = false;
        }
        connectNetworkAgent() {
            // Yield the popup grab to Cinnamon's native agent, including repeated password requests.
            try {
                const agent = CC.Main.networkAgent;
                if (agent?._native)
                    this.scope.connect(agent._native, 'new-request', (_native, id) => {
                        if (!this.menu.isOpen)
                            return;
                        this.menu.close(false);
                        this.scope.later(0, () => {
                            try {
                                const dialog = agent._dialogs?.[id], closed = imports.ui.modalDialog?.State?.CLOSED;
                                if (closed !== undefined && dialog?.state === closed && typeof dialog.open === 'function')
                                    dialog.open(global.get_current_time());
                            }
                            catch (error) {
                                CC.report('optional network dialog', error);
                            }
                        });
                    });
            }
            catch (error) {
                CC.report('optional network agent', error);
            }
        }
        buildHeader() {
            const s = this.services;
            const menu = this.menu;
            this.header = new CC.St.BoxLayout({ style_class: 'cc-header', x_align: CC.Clutter.ActorAlign.START });
            this.back = CC.iconButton('go-previous-symbolic', CC._('Back'), () => this.goBack());
            this.header.add_actor(this.back);
            this.homeIcon = CC.icon('start-here-symbolic', 24);
            this.homeIcon.add_style_class_name('cc-home-icon');
            this.homeIcon.accessible_name = CC._('Control Center');
            this.homeIcon.accessible_role = CC.Atk.Role.IMAGE;
            this.header.add_actor(this.homeIcon);
            this.title = this.theme.label('', 'cc-heading');
            this.header.add_actor(this.title);
            // Keep the header actions ordered: notifications, optional battery, applet options.
            this.batteryBox = new CC.St.Button({ style_class: 'cc-battery-indicator', can_focus: true, track_hover: true,
                y_align: CC.St.Align.MIDDLE, y_fill: false, accessible_role: CC.Atk.Role.PUSH_BUTTON });
            const batteryContent = new CC.St.BoxLayout({ style_class: 'cc-battery-content',
                y_align: CC.Clutter.ActorAlign.CENTER });
            this.batteryIcon = CC.icon('battery-good-symbolic', 16);
            batteryContent.add_actor(this.batteryIcon);
            this.battery = this.theme.label('', 'cc-battery-text');
            this.battery.x_expand = false;
            this.battery.set_style('padding: 0; font-size: 0.9em;');
            batteryContent.add_actor(this.battery);
            this.batteryBox.set_child(batteryContent);
            this.batteryBox.connect('clicked', () => this.show('power', true, this.batteryBox));
            this.batteryTooltip = new CC.BatteryTooltip(this.batteryBox, '');
            this.scope.add(() => this.batteryTooltip.destroy());
            this.notificationCenter = new CC.NotificationCenter(menu, s.notifications, s.desktop, this.theme, () => {
                if (this.current === 'notifications')
                    this.goBack();
                else
                    this.show('notifications', true, this.notificationCenter.button);
            }, () => this.refresh(), () => this.visible('notification-center'));
            this.header.add_actor(this.notificationCenter.button);
            this.header.add_actor(this.batteryBox);
            this.scope.add(() => this.notificationCenter.destroy());
            // Sliders mean customizing this applet; the footer gear retains the
            // distinct meaning of opening system Settings (cinnamon-settings).
            this.settingsButton = CC.iconButton('cinnamon-control-center-configure-symbolic', CC._('Configure Control Center'), () => this.openAppletPreferences());
            this.settingsButton.add_style_class_name('cc-config-button');
            this.header.add_actor(this.settingsButton);
            this.root.add_actor(this.header);
            this.errorBox = new CC.St.BoxLayout({ style_class: 'cc-error', reactive: false, x_align: CC.Clutter.ActorAlign.START });
            this.errorBox.add_actor(CC.icon('dialog-warning-symbolic', 16));
            this.errorLabel = this.theme.label('', 'cc-subtitle');
            this.errorLabel.clutter_text.line_wrap = true;
            this.errorLabel.clutter_text.ellipsize = CC.Pango.EllipsizeMode.END;
            this.errorBox.add_actor(this.errorLabel);
            this.errorBox.add_actor(CC.iconButton('window-close-symbolic', CC._('Dismiss'), () => {
                for (const service of Object.values(s))
                    service.clearError();
            }));
            this.root.add_actor(this.errorBox);
        }
        buildHome() {
            const s = this.services;
            this.body = new CC.St.ScrollView({ style_class: 'cc-body', y_expand: false, overlay_scrollbars: false,
                enable_mouse_scrolling: true, hscrollbar_policy: CC.St.PolicyType.NEVER, vscrollbar_policy: CC.St.PolicyType.NEVER });
            this.scope.connect(this.body.get_vscroll_bar(), 'scroll-start', () => { this.menu.passEvents = true; });
            this.scope.connect(this.body.get_vscroll_bar(), 'scroll-stop', () => { this.menu.passEvents = false; });
            const adjustment = this.body.get_vscroll_bar().get_adjustment();
            // The bar also reports from inside an allocation, where restyling the arrows would ask for another one.
            let hintUpdate = 0;
            const updateHint = () => {
                if (!hintUpdate)
                    hintUpdate = this.scope.later(0, () => { hintUpdate = 0; this.syncScrollHint(); });
            };
            this.scope.connect(adjustment, 'notify::value', updateHint);
            this.scope.connect(adjustment, 'changed', updateHint);
            // START keeps the cards at their width when a scrolling body extends into the margin for its bar.
            this.pages = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-pages', x_align: CC.Clutter.ActorAlign.START });
            this.home = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-home',
                y_expand: false, y_align: CC.Clutter.ActorAlign.START });
            this.grid = new CC.St.Table({ homogeneous: true, style_class: 'cc-grid', y_expand: false });
            this.home.add_actor(this.grid);
            this.tilePager = new CC.St.BoxLayout({ style_class: 'cc-inline cc-pager' });
            this.tilePrevious = CC.iconButton('go-previous-symbolic', CC._('Previous controls'), () => this.changeTilePage(-1));
            this.tilePageDots = new CC.St.BoxLayout({ style_class: 'cc-page-dots', x_expand: true,
                x_align: CC.Clutter.ActorAlign.CENTER, y_align: CC.Clutter.ActorAlign.CENTER });
            this.tileNext = CC.iconButton('go-next-symbolic', CC._('Next controls'), () => this.changeTilePage(1));
            this.trackPagerFocus(this.tilePrevious);
            this.trackPagerFocus(this.tileNext);
            for (const arrow of [this.tilePrevious, this.tileNext])
                arrow.add_style_class_name('cc-pager-arrow');
            this.tilePager.add_actor(this.tilePrevious);
            this.tilePager.add_actor(this.tilePageDots);
            this.tilePager.add_actor(this.tileNext);
            this.home.add_actor(this.tilePager);
            // Empty state: shown when the user has hidden every tile via preferences.
            this.gridEmpty = new CC.St.BoxLayout({ style_class: 'cc-grid-empty', vertical: true,
                x_align: CC.Clutter.ActorAlign.CENTER, y_align: CC.Clutter.ActorAlign.CENTER });
            this.gridEmpty.add_actor(CC.icon('preferences-system-symbolic', 32));
            this.gridEmpty.add_actor(this.theme.label(CC._('All modules are hidden. Configure in applet preferences.'), 'cc-subtitle', true));
            this.home.add_actor(this.gridEmpty);
            this.tiles.set('network', new CC.Tile(button => {
                if (s.network.wiredRows.length) {
                    s.network.toggleWired();
                }
                else {
                    this.show('network', true, button);
                }
            }, button => this.show('network', true, button), true, true, this.theme));
            this.tiles.set('bluetooth', new CC.Tile(() => s.bluetooth.togglePower(), button => this.show('bluetooth', true, button), true, true, this.theme));
            this.tiles.set('airplane', new CC.Tile(() => s.airplane.toggle(), null, true, true, this.theme));
            this.tiles.set('notifications', new CC.Tile(() => s.desktop.toggleDnd(), button => this.show('notifications', true, button), true, true, this.theme));
            // The Wi-Fi page contains only wireless controls and scan results.
            this.tiles.set('wifi', new CC.Tile(() => {
                if (!s.airplane.enableWifi())
                    s.network.setWifiEnabled(!s.network.wifiTarget);
            }, button => this.show('wifi', true, button), true, true, this.theme));
            this.tiles.set('virtual-networks', new CC.Tile(button => this.show('virtual-networks', true, button), null, false, true, this.theme));
            this.tiles.set('vpn', new CC.Tile(() => s.network.toggleVpn(), button => this.show('vpn', true, button), true, true, this.theme));
            this.tiles.set('microphone', new CC.Tile(() => s.audio.toggleMute(true), button => this.show('input', true, button), true, true, this.theme));
            this.tiles.set('nightlight', new CC.Tile(() => s.desktop.toggleNightLight(), button => this.show('nightlight', true, button), true, true, this.theme));
            this.tiles.set('keyboard', new CC.Tile(() => s.power.keyboard.toggle(this.keyboardTarget), button => this.show('keyboard', true, button), true, true, this.theme));
            this.tiles.set('power-mode', new CC.Tile(() => s.powerMode.toggle(), button => this.show('power-mode', true, button), true, true, this.theme));
            this.tiles.set('monitors', new CC.Tile(button => this.show('displays', true, button), null, false, true, this.theme));
        }
        buildLevels() {
            const s = this.services;
            const menu = this.menu;
            this.levelsDivider = new CC.St.BoxLayout({ style_class: 'cc-separator' });
            this.home.add_actor(this.levelsDivider);
            this.levelsPanel = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-levels-panel' });
            this.home.add_actor(this.levelsPanel);
            this.levelsHeader = new CC.St.BoxLayout({ style_class: 'cc-levels-header' });
            this.levelsBack = CC.iconButton('go-previous-symbolic', CC._('Back'), () => this.showLevelPage(''));
            this.levelsTitle = this.theme.label('', 'cc-heading');
            this.levelsHeader.add_actor(this.levelsBack);
            this.levelsHeader.add_actor(this.levelsTitle);
            this.levelsPanel.add_actor(this.levelsHeader);
            this.levelsBox = new CC.St.BoxLayout({ style_class: 'cc-home-levels' });
            this.levelsPanel.add_actor(this.levelsBox);
            this.audioCard = new CC.St.BoxLayout({ style_class: 'cc-level-card' });
            this.brightnessCard = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-level-card' });
            this.levelsBox.add_actor(this.audioCard);
            this.levelsBox.add_actor(this.brightnessCard);
            this.output = new CC.LevelControl(CC._('Volume'), (value, target) => s.audio.setVolume(value, false, target), target => s.audio.toggleMute(false, target), () => this.showLevelPage('output'), menu, undefined, this.theme, null, true);
            this.homeInput = new CC.LevelControl(CC._('Microphone'), (value, target) => s.audio.setVolume(value, true, target), target => s.audio.toggleMute(true, target), () => this.showLevelPage('input'), menu, 'audio-input-microphone-symbolic', this.theme, null, true);
            this.audioCard.add_actor(this.output.actor);
            this.audioCard.add_actor(this.homeInput.actor);
            this.brightnessControls = new CC.St.BoxLayout({ style_class: 'cc-brightness-controls' });
            this.brightnessScroll = new CC.St.ScrollView({ hscrollbar_policy: CC.St.PolicyType.NEVER,
                vscrollbar_policy: CC.St.PolicyType.NEVER, overlay_scrollbars: false, enable_mouse_scrolling: true });
            this.brightnessScroll.add_actor(this.brightnessControls);
            this.brightnessCard.add_actor(this.brightnessScroll);
            const brightnessBar = this.brightnessScroll.get_vscroll_bar();
            this.scope.connect(brightnessBar, 'scroll-start', () => { this.menu.passEvents = true; });
            this.scope.connect(brightnessBar, 'scroll-stop', () => { this.menu.passEvents = false; });
            this.brightness = new CC.LevelControl(CC._('Brightness'), (value, target) => s.power.setBrightness(value, target), null, () => this.showLevelPage('brightness'), menu, 'display-brightness-symbolic', this.theme, (up, target) => s.power.stepBrightness(up, target), true);
            this.brightnessControls.add_actor(this.brightness.actor);
            this.brightness.slider.connect('drag-end', () => s.power.readBrightness());
            this.controlsPager = new CC.St.BoxLayout({ style_class: 'cc-inline cc-pager' });
            this.controlsPrevious = CC.iconButton('go-previous-symbolic', CC._('Previous controls'), () => this.selectControlsPage(this.controlsPage - 1));
            this.controlsNext = CC.iconButton('go-next-symbolic', CC._('Next controls'), () => this.selectControlsPage(this.controlsPage + 1));
            for (const arrow of [this.controlsPrevious, this.controlsNext])
                arrow.add_style_class_name('cc-pager-arrow');
            this.controlsDots = new CC.St.BoxLayout({ style_class: 'cc-page-dots', x_expand: true,
                x_align: CC.Clutter.ActorAlign.CENTER, y_align: CC.Clutter.ActorAlign.CENTER });
            this.controlsPager.add_actor(this.controlsPrevious);
            this.controlsPager.add_actor(this.controlsDots);
            this.controlsPager.add_actor(this.controlsNext);
            this.levelsPanel.add_actor(this.controlsPager);
            for (const button of [this.output.selector, this.homeInput.selector, this.brightness.selector, this.controlsPrevious, this.controlsNext])
                this.trackPagerFocus(button);
            this.outputPicker.actor.add_style_class_name('cc-output-picker');
            this.outputScroll = this.scrollList(this.outputPicker.actor, width => this.outputPicker.resize(width));
            this.levelsPanel.add_actor(this.outputScroll);
        }
        buildMedia() {
            const s = this.services;
            const menu = this.menu;
            this.mediaRow = new CC.St.Widget({ style_class: 'cc-media-row', layout_manager: new CC.Clutter.BinLayout() });
            const mediaStack = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-media-stack', x_expand: true });
            const mediaHeader = new CC.St.BoxLayout({ style_class: 'cc-media-header', x_expand: true });
            this.mediaSourceIcon = CC.icon('multimedia-player-symbolic', 16);
            this.mediaSourceIcon.accessible_role = CC.Atk.Role.REDUNDANT_OBJECT;
            this.mediaSourceName = this.theme.label('', 'cc-meta-text', true);
            // The app name opens the player, as GNOME and Windows do; plain text when it cannot.
            const sourceBox = new CC.St.BoxLayout({ style_class: 'cc-media-source-box' });
            sourceBox.add_actor(this.mediaSourceIcon);
            sourceBox.add_actor(this.mediaSourceName);
            this.mediaSource = new CC.St.Button({ style_class: 'cc-media-source', child: sourceBox, can_focus: true,
                track_hover: true, x_expand: false, accessible_role: CC.Atk.Role.PUSH_BUTTON });
            this.mediaSource.connect('clicked', () => { if (!s.media.canRaise)
                return; menu.close(false); s.media.raise(); });
            const sourceSpacer = new CC.St.Widget({ x_expand: true });
            mediaHeader.add_actor(this.mediaSource);
            mediaHeader.add_actor(sourceSpacer);
            mediaStack.add_actor(mediaHeader);
            this.mediaBody = new CC.St.BoxLayout({ style_class: 'cc-media-body', x_expand: true, y_expand: true });
            this.mediaBody.set_style('padding: 0; spacing: 12px;');
            const mediaInfo = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-media-info', x_expand: true,
                y_align: CC.Clutter.ActorAlign.CENTER });
            mediaInfo.set_style('spacing: 4px;');
            this.mediaTitle = this.theme.label('', 'cc-list-name');
            this.mediaTitle.clutter_text.line_wrap = true;
            this.mediaTitle.clutter_text.single_line_mode = false;
            this.mediaTitle.clutter_text.line_wrap_mode = CC.Pango.WrapMode.WORD_CHAR;
            this.mediaArtist = this.theme.label('', 'cc-meta-text', true);
            mediaInfo.add_actor(this.mediaTitle);
            mediaInfo.add_actor(this.mediaArtist);
            this.mediaArt = new CC.St.Bin({ style_class: '', width: 88, height: 64, visible: false,
                x_align: CC.St.Align.MIDDLE, y_align: CC.St.Align.MIDDLE, x_fill: false, y_fill: false });
            this.mediaArt.set_clip_to_allocation(true);
            this.mediaBody.add_actor(this.mediaArt);
            this.mediaBody.add_actor(mediaInfo);
            mediaStack.add_actor(this.mediaBody);
            this.mediaRow.add_actor(mediaStack);
            this.mediaPrev = CC.iconButton('media-skip-backward-symbolic', CC._('Previous track'), () => s.media.control('Previous'));
            this.mediaToggle = CC.iconButton('media-playback-start-symbolic', CC._('Play or pause'), () => s.media.control('PlayPause'));
            this.mediaToggleIcon = this.mediaToggle.get_child?.() || this.mediaToggle.get_children?.()[0];
            this.mediaNext = CC.iconButton('media-skip-forward-symbolic', CC._('Next track'), () => s.media.control('Next'));
            const mediaControls = new CC.St.BoxLayout({ style_class: 'cc-media-controls',
                x_align: CC.Clutter.ActorAlign.CENTER });
            this.mediaToggle.add_style_class_name('cc-media-toggle');
            this.mediaToggleIcon.icon_size = 20;
            mediaControls.add_actor(this.mediaPrev);
            mediaControls.add_actor(this.mediaToggle);
            mediaControls.add_actor(this.mediaNext);
            this.mediaTimeline = new CC.MediaTimeline(s.media, menu, this.theme);
            mediaStack.add_actor(this.mediaTimeline.actor);
            mediaStack.add_actor(mediaControls);
            this.mediaClose = CC.iconButton('window-close-symbolic', CC._('Hide media player'), () => {
                this.mediaDismissed = true;
                this.mediaDismissedTrack = s.media.trackKey;
                this.mediaWasPlaying = s.media.playing;
                this.settingsButton.grab_key_focus();
                this.refresh();
            });
            this.mediaClose.style_class = 'cc-media-close';
            this.mediaClose.set_style('background-color: transparent;');
            const closeImage = this.mediaClose.get_children()[0];
            closeImage.icon_size = 12;
            const highlightClose = () => {
                closeImage.opacity = this.mediaClose.hover || global.stage.get_key_focus() === this.mediaClose ? 255 : CC.DIM_OPACITY;
            };
            for (const signal of ['notify::hover', 'key-focus-in', 'key-focus-out'])
                this.mediaClose.connect(signal, highlightClose);
            highlightClose();
            // Several players: "‹ 1/2 ›" switches the card between them (hidden with one player).
            this.mediaSwitcher = new CC.St.BoxLayout({ style_class: 'cc-media-switcher', visible: false,
                y_align: CC.Clutter.ActorAlign.CENTER });
            this.mediaPreviousPlayer = CC.iconButton('go-previous-symbolic', CC._('Previous player'), () => s.media.selectPlayer(-1));
            this.mediaNextPlayer = CC.iconButton('go-next-symbolic', CC._('Next player'), () => s.media.selectPlayer(1));
            this.mediaPlayerCount = this.theme.label('', 'cc-meta-text', true);
            this.mediaPlayerCount.y_align = CC.Clutter.ActorAlign.CENTER;
            for (const arrow of [this.mediaPreviousPlayer, this.mediaNextPlayer]) {
                arrow.add_style_class_name('cc-media-switch');
                arrow.get_children()[0].icon_size = 12;
            }
            this.mediaSwitcher.add_actor(this.mediaPreviousPlayer);
            this.mediaSwitcher.add_actor(this.mediaPlayerCount);
            this.mediaSwitcher.add_actor(this.mediaNextPlayer);
            mediaHeader.add_actor(this.mediaSwitcher);
            mediaHeader.add_actor(this.mediaClose);
            this.home.insert_child_at_index(this.mediaRow, this.home.get_children().indexOf(this.levelsPanel));
        }
        buildSecondaryRows() {
            this.drivesDivider = new CC.St.BoxLayout({ style_class: 'cc-separator' });
            this.secondaryBox = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-secondary-group' });
            this.drivesRow = new CC.St.Button({ style_class: 'cc-drive-summary', can_focus: true, x_fill: true,
                accessible_role: CC.Atk.Role.PUSH_BUTTON });
            const drives = new CC.St.BoxLayout({ style_class: 'cc-inline' });
            drives.add_actor(CC.icon('drive-removable-media-symbolic', 16));
            drives.add_actor(this.theme.label(CC._('Removable devices')));
            this.drivesLabel = this.theme.label('', 'cc-subtitle', true);
            this.drivesLabel.x_expand = false;
            const driveChevron = CC.icon('go-next-symbolic', 13);
            driveChevron.opacity = CC.DIM_OPACITY;
            drives.add_actor(this.drivesLabel);
            drives.add_actor(driveChevron);
            this.drivesRow.set_child(drives);
            this.drivesRow.connect('clicked', () => this.show('drives', true, this.drivesRow));
            this.secondaryBox.add_actor(this.drivesRow);
            // Secondary tools stay below the level controls, not in the main grid.
            // Their rows are genuine buttons; descriptions are not clickable.
            this.printersRow = new CC.St.Button({ style_class: 'cc-drive-summary', can_focus: true, x_fill: true,
                accessible_role: CC.Atk.Role.PUSH_BUTTON });
            const printersContent = new CC.St.BoxLayout({ style_class: 'cc-inline' });
            this.printersIcon = CC.icon('printer-symbolic', 16);
            printersContent.add_actor(this.printersIcon);
            printersContent.add_actor(this.theme.label(CC._('Printers')));
            this.printersLabel = this.theme.label('', 'cc-subtitle', true);
            this.printersLabel.x_expand = false;
            printersContent.add_actor(this.printersLabel);
            // Not a dimmed label: a problem must not read as secondary text.
            this.printersAttention = this.theme.label(CC._('Needs attention'), 'cc-subtitle cc-attention');
            this.printersAttention.x_expand = false;
            this.printersAttention.visible = false;
            printersContent.add_actor(this.printersAttention);
            const printersChevron = CC.icon('go-next-symbolic', 13);
            printersChevron.opacity = CC.DIM_OPACITY;
            printersContent.add_actor(printersChevron);
            this.printersRow.set_child(printersContent);
            this.printersRow.connect('clicked', () => this.show('printers', true, this.printersRow));
            this.secondaryBox.add_actor(this.printersRow);
        }
        buildDetail() {
            const s = this.services;
            this.detail = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-detail',
                y_expand: false, y_align: CC.Clutter.ActorAlign.START });
            this.detailStatus = new CC.St.BoxLayout({ style_class: 'cc-status-card', reactive: false });
            this.detailStatusIcon = CC.icon('dialog-information-symbolic', 21);
            this.detailStatus.add_actor(this.detailStatusIcon);
            const statusText = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-status-text', x_expand: true });
            this.detailStatusTitle = this.theme.label('', 'cc-status-title');
            this.detailStatusInfo = this.theme.label('', 'cc-status-info', true);
            this.detailStatusInfo.clutter_text.ellipsize = CC.Pango.EllipsizeMode.END;
            statusText.add_actor(this.detailStatusTitle);
            statusText.add_actor(this.detailStatusInfo);
            this.detailStatus.add_actor(statusText);
            this.detail.add_actor(this.detailStatus);
            // Status text is not clickable: only the native Cinnamon switch
            // toggles the setting, and its visual state follows GSettings.
            this.detailSwitch = new CC.ToggleRow(() => {
                if (this.current === 'nightlight')
                    s.desktop.toggleNightLight();
                else if (this.current === 'notifications')
                    s.desktop.toggleDnd();
            }, this.theme);
            this.quickToggle = this.detailSwitch.actor;
            this.detail.add_actor(this.quickToggle);
            this.detail.add_actor(this.notificationCenter.actor);
            this.bluetoothSwitch = new CC.ToggleRow(() => s.bluetooth.togglePower(), this.theme);
            this.detail.add_actor(this.bluetoothSwitch.actor);
        }
        buildNetworkPage() {
            const s = this.services;
            // Global network power is separate from interface-specific Wi-Fi.
            this.networkPage = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-network-page' });
            this.networkPowerSwitch = new CC.ToggleRow(() => s.network.setNetworkingEnabled(!s.network.networkingTarget), this.theme);
            this.networkPage.add_actor(this.networkPowerSwitch.actor);
            // The interface refresh sits in this heading row, like the Wi-Fi and printer refresh buttons.
            this.wiredHeader = new CC.St.BoxLayout({ style_class: 'cc-section-row' });
            this.wiredHeading = this.theme.label(CC._('Interfaces'), 'cc-section-heading', true);
            this.wiredHeader.add_actor(this.wiredHeading);
            this.networkPage.add_actor(this.wiredHeader);
            this.wiredScroll = this.scrollList(this.wiredList.actor, width => this.wiredList.resize(width));
            this.networkPage.add_actor(this.wiredScroll);
            this.wifiSwitch = new CC.ToggleRow(() => { if (!s.airplane.enableWifi())
                s.network.setWifiEnabled(!s.network.wifiTarget); }, this.theme);
            this.wifiToggle = this.wifiSwitch.actor;
            this.networkPage.add_actor(this.wifiToggle);
            this.wifiAdapterLabel = this.theme.label('', 'cc-help', true);
            this.wrapText(this.wifiAdapterLabel);
            this.networkPage.add_actor(this.wifiAdapterLabel);
            this.wifiNetworksHeader = new CC.St.BoxLayout({ style_class: 'cc-section-row' });
            this.wifiNetworksHeading = this.theme.label(CC._('Available networks'), 'cc-section-heading', true);
            this.wifiNetworksHeader.add_actor(this.wifiNetworksHeading);
            this.wifiRefreshButton = new CC.RefreshButton(CC._('Refresh Wi-Fi networks'), s.network.wifiRefresh, () => { this.wifiList.resetOrder(); s.network.scan(true); });
            this.refreshNetworksAction = this.wifiRefreshButton.actor;
            this.refreshNetworksAction.add_style_class_name('cc-section-refresh');
            this.wifiNetworksHeader.add_actor(this.refreshNetworksAction);
            this.networkPage.add_actor(this.wifiNetworksHeader);
            this.wifiScroll = this.scrollList(this.wifiList.actor, width => this.wifiList.resize(width));
            this.networkPage.add_actor(this.wifiScroll);
            this.wifiEmpty = new CC.St.BoxLayout({ style_class: 'cc-empty-card', reactive: false });
            this.wifiEmpty.add_actor(CC.icon('network-wireless-symbolic', 19));
            const wifiEmptyText = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-empty-text', x_expand: true });
            this.wifiEmptyTitle = this.theme.label(CC._('No nearby networks'), 'cc-empty-title');
            this.wifiEmptyInfo = this.theme.label(CC._('Try refreshing the network list.'), 'cc-subtitle', true);
            this.wrapText(this.wifiEmptyInfo);
            wifiEmptyText.add_actor(this.wifiEmptyTitle);
            wifiEmptyText.add_actor(this.wifiEmptyInfo);
            this.wifiEmpty.add_actor(wifiEmptyText);
            this.networkPage.add_actor(this.wifiEmpty);
            this.detail.add_actor(this.networkPage);
        }
        /** Explanations are read in full, on as many lines as they need. */
        wrapText(label) {
            label.clutter_text.line_wrap = true;
            label.clutter_text.ellipsize = CC.Pango.EllipsizeMode.NONE;
        }
        buildDetailSections() {
            const s = this.services;
            const menu = this.menu;
            this.detailHelp = this.theme.label('', 'cc-help', true);
            this.wrapText(this.detailHelp);
            this.detail.add_actor(this.detailHelp);
            this.detailEmpty = new CC.St.BoxLayout({ style_class: 'cc-empty-card', reactive: false });
            this.detailEmptyIcon = CC.icon('dialog-information-symbolic', 19);
            this.detailEmpty.add_actor(this.detailEmptyIcon);
            const emptyText = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-empty-text', x_expand: true });
            this.detailEmptyTitle = this.theme.label('', 'cc-empty-title');
            this.detailEmptyInfo = this.theme.label('', 'cc-subtitle', true);
            this.wrapText(this.detailEmptyInfo);
            emptyText.add_actor(this.detailEmptyTitle);
            emptyText.add_actor(this.detailEmptyInfo);
            this.detailEmpty.add_actor(emptyText);
            this.detailSectionTitle = this.theme.label('', 'cc-section-heading', true);
            this.input = new CC.LevelControl(CC._('Microphone'), (value, target) => s.audio.setVolume(value, true, target), target => s.audio.toggleMute(true, target), null, menu, undefined, this.theme);
            this.detail.add_actor(this.input.actor);
            this.detailOutput = new CC.LevelControl(CC._('Volume'), (value, target) => s.audio.setVolume(value, false, target), target => s.audio.toggleMute(false, target), null, menu, undefined, this.theme);
            this.detail.add_actor(this.detailOutput.actor);
            this.keyboardLevel = new CC.LevelControl(CC._('Keyboard backlight'), (value, target) => s.power.keyboard.setBrightness(value, target), null, null, menu, undefined, this.theme);
            this.detail.add_actor(this.keyboardLevel.actor);
            this.displayModesHeader = new CC.St.BoxLayout({ style_class: 'cc-section-row' });
            this.displayModesHeader.add_actor(this.theme.label(CC._('Display mode'), 'cc-section-heading', true));
            this.displayShortcut = this.theme.label('', 'cc-key-hint', true);
            this.displayShortcut.x_expand = false;
            this.displayModesHeader.add_actor(this.displayShortcut);
            this.detail.add_actor(this.displayModesHeader);
            this.detailSectionHeader = new CC.St.BoxLayout({ style_class: 'cc-section-row' });
            this.detailSectionHeader.add_actor(this.detailSectionTitle);
            this.printerRefreshButton = new CC.RefreshButton(CC._('Refresh print queue'), s.printers.listRefresh, () => s.printers.refresh(true));
            this.printerRefreshButton.actor.add_style_class_name('cc-section-refresh');
            this.detailSectionHeader.add_actor(this.printerRefreshButton.actor);
            this.detail.add_actor(this.detailSectionHeader);
            this.detailScroll = this.scrollList(this.list.actor, width => this.list.resize(width));
            this.detail.add_actor(this.detailScroll);
            this.monitorsBox = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-monitors' });
            this.connectedDisplaysHeader = new CC.St.BoxLayout({ style_class: 'cc-section-row' });
            this.connectedDisplaysHeading = this.theme.label(CC._('Connected displays'), 'cc-section-heading', true);
            this.connectedDisplaysHeader.add_actor(this.connectedDisplaysHeading);
            this.displayRefreshButton = new CC.RefreshButton(CC._('Refresh monitors'), this.displayRefreshStatus, () => {
                if (s.displays.available)
                    s.displays.refresh(true);
                if (s.ddc.available)
                    s.ddc.detect(true);
                this.syncDisplayRefresh();
            });
            this.displayRefreshButton.actor.add_style_class_name('cc-section-refresh');
            this.connectedDisplaysHeader.add_actor(this.displayRefreshButton.actor);
            this.monitorsBox.add_actor(this.connectedDisplaysHeader);
            this.monitorsBox.add_actor(this.connectedDisplays.actor);
            this.monitorBrightnessHeading = this.theme.label(CC._('Brightness'), 'cc-section-heading', true);
            this.monitorsBox.add_actor(this.monitorBrightnessHeading);
            this.monitorsScroll = this.scrollList(this.monitorsBox, width => {
                this.monitorsBox.set_style('width: ' + width + 'px;');
                this.connectedDisplays.resize(width);
                for (const control of this.monitorLevels.values())
                    control.fit(width);
            });
            this.detail.add_actor(this.monitorsScroll);
            this.detail.add_actor(this.detailEmpty);
            this.detailActions = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-detail-actions' });
            this.detail.add_actor(this.detailActions);
            this.pages.add_actor(this.home);
            this.pages.add_actor(this.detail);
            this.body.add_actor(this.pages);
            [this.scrollHintTop, this.scrollHintTopButton, this.scrollHintTopIcon] = this.moreHint('pan-up-symbolic', -1);
            this.root.add_actor(this.scrollHintTop);
            this.root.add_actor(this.body);
        }
        /** A row reserved beside a scrolling body whose arrow says more content lies that way, and pages to it. */
        moreHint(iconName, direction) {
            const row = new CC.St.BoxLayout({ style_class: 'cc-more-hint-row', visible: false, x_align: CC.Clutter.ActorAlign.START });
            const button = new CC.St.Button({ style_class: 'cc-more-hint', can_focus: false, track_hover: true,
                reactive: true, x_expand: true, accessible_role: CC.Atk.Role.PUSH_BUTTON });
            // St.Button's own x_align positions its child (St.Align); center the button itself.
            button.set_x_align(CC.Clutter.ActorAlign.CENTER);
            const glyph = CC.icon(iconName, 16);
            glyph.opacity = CC.DIM_OPACITY;
            button.set_child(glyph);
            button.connect('clicked', () => this.scrollByHint(direction));
            row.add_actor(button);
            return [row, button, glyph];
        }
        buildFooter() {
            const s = this.services;
            const menu = this.menu;
            this.footer = new CC.St.Table({ homogeneous: true, style_class: 'cc-footer' });
            this.lockButton = this.footerButton('system-lock-screen-symbolic', CC._('Lock'), () => s.desktop.lock());
            this.footer.add(this.lockButton, { row: 0, col: 0, x_fill: false, x_align: CC.St.Align.MIDDLE, y_fill: true });
            this.footer.add(this.footerButton('preferences-system-symbolic', CC._('Settings'), () => s.desktop.settings()), { row: 0, col: 1, x_fill: false, x_align: CC.St.Align.MIDDLE, y_fill: true });
            this.logoutButton = this.footerButton('system-log-out-symbolic', CC._('Log out'), () => s.desktop.logout());
            this.footer.add(this.logoutButton, { row: 0, col: 2, x_fill: false, x_align: CC.St.Align.MIDDLE, y_fill: true });
            this.powerButton = this.footerButton('system-shutdown-symbolic', CC._('Shut Down'), () => s.desktop.powerDialog());
            this.powerButton.add_style_class_name('cc-session-power');
            this.footer.add(this.powerButton, { row: 0, col: 3, x_fill: false, x_align: CC.St.Align.MIDDLE, y_fill: true });
            this.sizeSessionIcons();
            try {
                this.scope.connect(CC.St.TextureCache.get_default(), 'icon-theme-changed', () => {
                    CC.clearOpticalIconSizes();
                    this.sizeSessionIcons();
                });
            }
            catch (_error) { /* Older St: the size measured at startup stays. */ }
            this.footerDivider = new CC.St.BoxLayout({ style_class: 'cc-separator' });
            [this.scrollHint, this.scrollHintButton, this.scrollHintIcon] = this.moreHint('pan-down-symbolic', 1);
            this.root.add_actor(this.scrollHint);
            this.footerGroup = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-footer-group', y_expand: false,
                x_align: CC.Clutter.ActorAlign.START });
            this.footerGroup.add_actor(this.drivesDivider);
            this.footerGroup.add_actor(this.secondaryBox);
            this.footerGroup.add_actor(this.footerDivider);
            this.footerGroup.add_actor(this.footer);
            this.root.add_actor(this.footerGroup);
            menu.addActor(this.focusRest);
            menu.addActor(this.root);
        }
        connectMenuSignals() {
            const s = this.services;
            const menu = this.menu;
            this.scope.connect(menu, 'prepare-open', () => {
                const atHome = this.current === 'home' && !this.levelsPage;
                const firstPage = this.tilePage === 0 && this.controlsPage === 0;
                this.keyboardNavigation = false;
                this.resetScrollPositions(!atHome);
                this.tilePage = 0;
                this.controlsPage = 0;
                if (atHome)
                    this.prepareHome(firstPage);
                else {
                    if (this.themeDirty)
                        this.applyTheme();
                    this.show('home', false);
                }
                this.constrainPopupAnchor();
            });
            this.scope.connect(menu, 'open-state-changed', (_menu, open) => {
                this.listenToStage(open);
                if (open) {
                    this.scope.cancel(this.warmUpTimer);
                    this.warmUpTimer = 0;
                    this.scope.later(0, () => this.clearPointerFocus());
                    this.reposition();
                    this.mediaTimeline.update(this.mediaRow.visible && this.current === 'home');
                    this.readAfterPaint = true;
                }
                else {
                    this.readAfterPaint = false;
                    this.scope.cancel(this.openRead);
                    this.openRead = 0;
                    this.history.length = 0;
                    this.cancelScrollRestore();
                    this.notificationCenter.setOpen(false);
                    this.batteryTooltip.hide();
                    this.cancelLevelInput();
                    menu.passEvents = false;
                    s.network.setListOpen(false, this);
                    this.mediaTimeline.update(false);
                    for (const service of Object.values(s))
                        service.forgetSeenError();
                }
            });
            this.scope.connect(menu.actor, 'paint', () => {
                if (this.pendingScroll && !this.scrollRestoreTimer)
                    this.scrollRestoreTimer = this.scope.later(0, () => {
                        const positions = this.pendingScroll;
                        this.scrollRestoreTimer = 0;
                        this.pendingScroll = null;
                        if (!positions || !this.menu.isOpen)
                            return;
                        this.applyScrollPositions(positions);
                    });
                if (!this.readAfterPaint)
                    return;
                this.readAfterPaint = false;
                // Helpers may block during process creation; let the popup paint first.
                this.openRead = this.scope.later(0, () => {
                    this.openRead = 0;
                    if (!menu.isOpen)
                        return;
                    s.power.readBrightness(true);
                    s.power.keyboard.refreshDevices();
                    if (this.visible('media'))
                        s.media.refresh();
                    s.displays.retry();
                    this.openRead = this.scope.later(CC.AFTER_FADE, () => {
                        this.openRead = 0;
                        if (!menu.isOpen)
                            return;
                        if (this.visible('printers'))
                            s.printers.refresh();
                        if (this.visible('displays'))
                            s.ddc.detect();
                    });
                });
            });
            let themeUpdate = 0;
            const refreshTheme = () => {
                this.invalidateTheme();
                if (!menu.isOpen) {
                    this.warmUpLater();
                    return;
                }
                if (themeUpdate)
                    this.scope.cancel(themeUpdate);
                themeUpdate = this.scope.later(0, () => {
                    themeUpdate = 0;
                    if (!menu.isOpen || !this.themeDirty)
                        return;
                    this.applyTheme();
                    this.fit();
                    this.refresh();
                });
            };
            // Mapping the menu changes its actor style even when the theme is unchanged.
            const themeContext = CC.St.ThemeContext?.get_for_stage?.(global.stage);
            this.scope.connect(themeContext ?? menu.actor, themeContext ? 'changed' : 'style-changed', refreshTheme);
            if (CC.Main.themeManager)
                this.scope.connect(CC.Main.themeManager, 'theme-set', refreshTheme);
            // Both signals above arrive before widgets restyle, so a probe then can read the previous
            // theme. The root's own restyle is the first moment its colors are current; re-apply only
            // when the foreground really changed (mapping and pseudo-classes also restyle the root).
            this.scope.connect(this.root, 'style-changed', () => {
                if (!menu.isOpen)
                    return;
                // Read before mapping (on opening): themes sharing a text color differ only in accent,
                // so read again now that the styles are current.
                if (this.themeDirty || this.themeProbedHidden) {
                    refreshTheme();
                    return;
                }
                try {
                    const color = this.root.get_theme_node().get_foreground_color();
                    if ([color.red, color.green, color.blue, color.alpha].join(',') !== this.themeForeground)
                        refreshTheme();
                }
                catch (_error) { /* The next opening re-reads the theme. */ }
            });
        }
        /** What the home needs before it is shown; `firstPage`: it was left on its first tiles and levels. */
        prepareHome(firstPage) {
            this.preparedOnce = true;
            const themeChanged = this.themeDirty;
            if (themeChanged)
                this.applyTheme();
            const fitted = this.fit(!themeChanged);
            if (fitted || !firstPage)
                this.refresh();
            else
                this.refreshPendingContent();
        }
        /**
         * St works out a widget's style when it is first shown, about a millisecond each: 0.6 s for the first opening
         * after a login on a slow PC. Done beforehand in slices too short to notice, for what the home shows.
         */
        warmUpLater() {
            this.scope.cancel(this.warmUpTimer);
            this.warmUpTimer = this.scope.later(WARM_UP_DELAY, () => {
                // Right after loading, most tiles still wait for what their services have found since.
                this.refreshPendingContent();
                // Sizes are right only with the styles, and fitting a short screen changes some of them again.
                this.styleHome(() => {
                    if (this.preparedOnce)
                        return;
                    this.prepareHome(true);
                    this.styleHome();
                });
            });
        }
        styleHome(done) {
            const styled = new WeakSet();
            const slice = () => {
                this.warmUpTimer = 0;
                const end = CC.GLib.get_monotonic_time() + WARM_UP_SLICE;
                // Rows can be replaced between slices, so each one walks the tree again and keeps no actor.
                const visit = (actor) => {
                    if (!styled.has(actor)) {
                        if (CC.GLib.get_monotonic_time() >= end)
                            return false;
                        styled.add(actor);
                        actor.ensure_style?.();
                    }
                    return actor.get_children().every((child) => !child.visible || visit(child));
                };
                if (!visit(this.menu.actor))
                    this.warmUpTimer = this.scope.later(WARM_UP_PAUSE, slice);
                else if (done)
                    this.warmUpTimer = this.scope.later(WARM_UP_PAUSE, () => { this.warmUpTimer = 0; done(); });
            };
            slice();
        }
        /** The stage delivers every pointer move and key of the desktop, so it is heard only while open. */
        listenToStage(listen) {
            this.stopStageInput?.();
            this.stopStageInput = null;
            if (!listen)
                return;
            const stage = new CC.Scope(), detach = this.scope.add(() => stage.destroy());
            this.stopStageInput = () => { detach(); stage.destroy(); };
            stage.connect(global.stage, 'notify::key-focus', () => this.revealListFocus());
            // Clutter captures input on the stage, before buttons consume it.
            stage.connect(global.stage, 'captured-event', (_actor, event) => {
                const type = event.type();
                if (type === CC.Clutter.EventType.BUTTON_RELEASE || type === CC.Clutter.EventType.TOUCH_END) {
                    this.scope.later(0, () => this.clearPointerFocus());
                    return CC.Clutter.EVENT_PROPAGATE;
                }
                if (![CC.Clutter.EventType.KEY_PRESS, CC.Clutter.EventType.BUTTON_PRESS, CC.Clutter.EventType.TOUCH_BEGIN].includes(type))
                    return CC.Clutter.EVENT_PROPAGATE;
                const source = event.get_source();
                if (!source || !this.menu.actor.contains(source))
                    return CC.Clutter.EVENT_PROPAGATE;
                this.keyboardNavigation = type === CC.Clutter.EventType.KEY_PRESS;
                this.clearPointerFocus();
                if (this.keyboardNavigation && this.current === 'notifications' &&
                    [CC.Clutter.KEY_Tab, CC.Clutter.KEY_ISO_Left_Tab].includes(event.get_key_symbol())) {
                    const back = event.get_key_symbol() === CC.Clutter.KEY_ISO_Left_Tab || Boolean(event.get_state() & CC.Clutter.ModifierType.SHIFT_MASK);
                    const focus = global.stage.get_key_focus();
                    this.root.navigate_focus(this.root.contains(focus) ? focus : null, imports.gi.Gtk.DirectionType[back ? 'TAB_BACKWARD' : 'TAB_FORWARD'], true);
                    return CC.Clutter.EVENT_STOP;
                }
                [this.tilePrevious, this.tileNext, ...this.tilePageDots.get_children(), this.output.selector, this.homeInput.selector,
                    this.brightness.selector, this.controlsPrevious, this.controlsNext, ...this.controlsDots.get_children()]
                    .find((button) => button === global.stage.get_key_focus())
                    ?.highlightFocus(this.keyboardNavigation);
                return CC.Clutter.EVENT_PROPAGATE;
            });
        }
        connectInputSignals() {
            for (const actor of [this.root, this.focusRest])
                actor.connect('key-press-event', (_actor, event) => {
                    if (event.get_key_symbol() === CC.Clutter.KEY_Escape && (this.levelsPage || this.current !== 'home')) {
                        this.goBack();
                        return CC.Clutter.EVENT_STOP;
                    }
                    // Leave Tab traversal to Cinnamon's native focus manager.
                    return CC.Clutter.EVENT_PROPAGATE;
                });
        }
        /** Session buttons: a 40px circle whose symbol is drawn at ~16px, the same weight as
         *  the tile and level icons, whatever size the icon theme needs for that. */
        sizeSessionIcons() {
            const size = CC.opticalIconSize(this.sessionIcons.map(actor => actor.icon_name), 16, 24);
            const padding = Math.max(4, Math.round((40 - size) / 2));
            const radius = Math.ceil((size + 2 * padding) / 2);
            for (const actor of this.sessionIcons) {
                actor.icon_size = size;
                actor.set_style('padding: ' + padding + 'px; border-radius: ' + radius + 'px;');
            }
        }
        footerButton(image, title, callback) {
            // Sized to its circle and label (centered in the column): the click area is what is drawn.
            const button = new CC.St.Button({ style_class: 'cc-session-button', can_focus: true, x_fill: true,
                x_expand: false, accessible_name: title });
            const box = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-session-content',
                y_align: CC.Clutter.ActorAlign.CENTER });
            const imageActor = CC.icon(image, 24);
            imageActor.x_align = CC.Clutter.ActorAlign.CENTER;
            imageActor.add_style_class_name('cc-session-icon');
            this.sessionIcons.push(imageActor);
            const text = this.theme.label(title, 'cc-footer-label', true);
            text.x_align = CC.Clutter.ActorAlign.CENTER;
            text.x_expand = false;
            box.add_actor(imageActor);
            box.add_actor(text);
            button.set_child(box);
            button.connect('clicked', () => { this.menu.close(); callback(); });
            return button;
        }
    }
    CC.ViewBuilder = ViewBuilder;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    /** Entry point of the popup: navigation, refresh orchestration and teardown. */
    class ControlCenterView extends CC.ViewBuilder {
        constructor(owner, menu, services, visible) {
            super(owner, menu, services, visible);
            this.scope.add(() => this.mediaArtScope.destroy());
            this.connectNetworkAgent();
            this.root = new CC.St.BoxLayout({ vertical: true, style_class: 'cc-root' });
            this.focusRest = new CC.St.Widget({ reactive: false, can_focus: false, accessible_name: CC._('Control Center') });
            this.buildHeader();
            this.buildHome();
            this.buildLevels();
            this.buildMedia();
            this.buildSecondaryRows();
            this.buildDetail();
            this.buildNetworkPage();
            this.buildDetailSections();
            this.buildFooter();
            this.connectMenuSignals();
            this.connectInputSignals();
            this.fit();
            this.show('home', false);
            this.refresh();
            this.warmUpLater();
        }
        invalidateTheme() { this.themeDirty = true; }
        /** Re-reads the active theme (dim text color, slider accent) and the user's accent choice. */
        applyTheme() {
            this.themeDirty = false;
            this.denseSavings.clear();
            this.themeProbedHidden = !(this.menu.isOpen && this.root.mapped !== false);
            this.bodyOverflow = false;
            // Read the theme's slider color without the previous custom override.
            this.output.applyAccent(null);
            this.root.change_style_pseudo_class('slider-fallback', false);
            const palette = CC.probeTheme(this.root, this.output.slider.actor);
            this.root.change_style_pseudo_class('slider-fallback', palette.sliderFallback);
            this.themeForeground = palette.foreground;
            this.theme.setTextColor(palette.text);
            const source = this.owner.option('accent-source') || 'theme';
            // The theme's accent is used only when it has a hue: a white/grey slider cannot tell
            // ON from OFF, so the user's custom color (default blue) takes over in that case.
            const custom = CC.accentFromCss(this.owner.option('accent-color'));
            const themed = palette.accent && palette.accent.chromatic ? palette.accent : null;
            const accent = source === 'none' ? null : source === 'custom' ? custom : themed || custom;
            this.theme.setAccent(accent, palette.foreground);
            this.theme.setDimColor(palette.dim && CC.secondaryText(palette.foreground, accent));
            this.theme.themeOwnsTiles = palette.ownColors;
            // The theme paints sliders with its own accent; ours only replaces a neutral one.
            const owned = accent && accent !== themed ? accent : null;
            this.levelAccent = owned;
            for (const level of [this.output, this.homeInput, this.brightness, this.input, this.detailOutput, this.keyboardLevel,
                ...this.monitorLevels.values(), ...this.homeMonitorLevels.values()])
                level.applyAccent(owned);
            // 'mono': the played part in the theme text color, as the tile icons without color.
            const monoTimeline = this.owner.option('media-timeline-style') === 'mono' && palette.text;
            this.mediaTimeline.applyAccent(monoTimeline ? { background: palette.text, foreground: palette.text, tint: palette.text, chromatic: false } : owned);
            this.notificationCenter.applyTheme();
        }
        openSettings(module) { this.menu.close(); this.services.desktop.settings(module); }
        openAppletPreferences() {
            this.menu.close();
            this.owner.configureApplet();
        }
        cancelLevelInput() {
            for (const level of [this.output, this.homeInput, this.brightness, this.input, this.detailOutput, this.keyboardLevel,
                ...this.monitorLevels.values(), ...this.homeMonitorLevels.values()])
                level.cancelInput();
        }
        syncNotificationSetting() {
            if (this.current === 'notifications') {
                if (this.visible('notification-center'))
                    this.show('notifications');
                else
                    this.goBack();
            }
            this.notificationCenter.refresh();
        }
        show(view, focus = true, origin) {
            if (view === 'home')
                this.history.length = 0;
            else if (view !== this.current && focus && this.menu.isOpen) {
                if (this.history[this.history.length - 1]?.view === view) {
                    this.goBack();
                    return;
                }
                this.history.push(this.navigationPosition(origin));
            }
            this.displayPage(view, '', focus);
        }
        navigationPosition(origin = global.stage.get_key_focus()) {
            const detailAction = this.detailActions.get_children().find((button) => button === origin)?.accessible_name;
            const tileKey = origin && this.current === 'home' ? [...this.tiles].find(([, tile]) => tile.actor.contains(origin))?.[0] : undefined;
            return { view: this.current, levelsPage: this.levelsPage, tilePage: this.tilePage, controlsPage: this.controlsPage, tileKey,
                origin: detailAction ? null : origin, detailAction, scroll: this.pendingScroll ??
                    this.scrollAdjustments().map(adjustment => [adjustment, adjustment.get_value()]) };
        }
        goBack() {
            const position = this.history.pop();
            this.displayPage(position?.view ?? 'home', position?.levelsPage ?? '', true, position);
        }
        refresh() {
            const iconStyle = this.owner.option('tile-icon-style');
            const plainIcons = iconStyle !== 'circle';
            // 'mono': bare glyphs in the theme text color (white on dark themes, black on light ones).
            this.theme.colorTileIcons = iconStyle !== 'mono';
            if (plainIcons !== this.theme.plainTileIcons) {
                this.theme.plainTileIcons = plainIcons;
                this.root.change_style_pseudo_class('circle-icons', !plainIcons);
            }
            if (!this.scope.alive)
                return;
            this.renderedVersions = Object.values(this.services).map(service => service.changeVersion);
            this.wifiRefreshButton.update();
            this.setControlVisible(this.printerRefreshButton.actor, this.current === 'printers' && this.services.printers.available);
            this.printerRefreshButton.update();
            this.syncDisplayRefresh();
            for (const action of this.refreshActions)
                action.update();
            if (this.current === 'notifications' && !this.notificationCenter.available)
                this.setControlVisible(this.notificationCenter.actor, false);
            this.refreshHeader();
            const s = this.services;
            const keys = [];
            const updateTile = (key, available, state) => {
                const tile = this.tiles.get(key);
                tile.update(state);
                if (this.visible(key) && available)
                    keys.push(key);
            };
            const wired = s.network.wiredRows;
            const wiredConnectivity = s.network.connectivityStatusFor('wired');
            const wiredActive = wired.some(row => row.active);
            const wiredConnecting = wired.some(row => row.connecting);
            const wiredCanToggle = wired.some(row => row.enabled);
            updateTile('network', s.network.hasNonWifiHardware, { title: wired.length ? CC._('Ethernet') : CC._('Network'),
                subtitle: !wired.length ? s.network.summary : (s.network.networkPowerBusy ? CC._('Changing...') : wiredConnectivity || wired.find(row => row.active)?.detail ||
                    wired[0]?.detail || (s.network.ready ? CC._('No wired interfaces detected.') : CC._('Service unavailable'))),
                icon: !wired.length ? s.network.icon : wiredConnectivity ? 'network-wired-no-route-symbolic' :
                    wiredActive ? 'network-wired-symbolic' : 'network-offline-symbolic',
                active: wiredActive || (!wired.length && s.network.connected),
                checked: wiredActive || wiredConnecting || (!wired.length && s.network.connected),
                busy: wiredConnecting && !wiredActive,
                enabled: wired.length ? s.network.ready && wiredCanToggle : true,
                actionDescription: wired.length ? (wiredActive || wiredConnecting ? CC._('Disconnect Ethernet') : CC._('Connect Ethernet')) : undefined });
            updateTile('bluetooth', s.bluetooth.available, { title: CC._('Bluetooth'),
                subtitle: s.bluetooth.powerBusy ? CC._('Changing...') : s.bluetooth.summary,
                icon: s.bluetooth.powered ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic',
                active: s.bluetooth.powered, enabled: s.bluetooth.canTogglePower && !s.bluetooth.powerBusy,
                actionDescription: s.bluetooth.powered ? CC._('Turn off Bluetooth') : CC._('Turn on Bluetooth') });
            updateTile('airplane', s.airplane.available, { title: CC._('Airplane mode'),
                subtitle: s.airplane.status, icon: 'airplane-mode-symbolic',
                active: s.airplane.engaged, checked: s.airplane.active, enabled: s.airplane.canToggle,
                actionDescription: s.airplane.active ? CC._('Turn off Airplane mode') : CC._('Turn on Airplane mode') });
            updateTile('notifications', s.desktop.hasNotifications, { title: CC._('Do not disturb'),
                subtitle: !s.desktop.canToggleNotifications ? CC._('Managed by system policy') : s.desktop.dnd ? CC._('On') : CC._('Off'),
                icon: 'notifications-disabled-symbolic', active: s.desktop.dnd, enabled: s.desktop.canToggleNotifications });
            updateTile('microphone', s.audio.hasInput, { title: CC._('Microphone'), subtitle: s.audio.inputMuted ? CC._('Muted') : CC._('Volume') + ': ' + CC.percent(s.audio.inputVolume),
                icon: s.audio.inputIcon,
                active: !s.audio.inputMuted, enabled: true,
                actionDescription: CC._('Microphone') + ': ' + (s.audio.inputMuted ? CC._('Unmute') : CC._('Mute')) });
            updateTile('nightlight', s.desktop.hasNightLight, { title: CC._('Night light'),
                subtitle: !s.desktop.canToggleNightLight ? CC._('Managed by system policy') : s.desktop.nightState,
                icon: 'weather-clear-night-symbolic', active: s.desktop.nightHighlight,
                checked: s.desktop.nightEnabled, enabled: s.desktop.canToggleNightLight });
            this.keyboardTarget = s.power.keyboard.brightnessTarget;
            updateTile('keyboard', s.power.keyboard.brightnessAvailable, { title: CC._('Keyboard light'),
                subtitle: s.power.keyboard.busy ? CC._('Changing...') : s.power.keyboard.on ? s.power.keyboard.brightnessLabel : CC._('Off'),
                icon: 'keyboard-brightness-symbolic', active: s.power.keyboard.on, enabled: !s.power.keyboard.busy,
                actionDescription: CC._('Keyboard backlight') + ': ' + (s.power.keyboard.on ? CC._('Turn off') : CC._('Turn on')) });
            // Wi-Fi tile: shows connected SSID (or status) and toggles wireless radio.
            const wifiConnectivity = s.network.connectivityStatusFor('wifi');
            const wifiSubtitle = s.network.wifiPowerBusy ? CC._('Changing...') :
                !s.network.networkingEnabled ? CC._('Networking off') :
                    !s.network.hardwareEnabled ? CC._('Hardware blocked') :
                        s.network.wifiEnabled ? ((s.network.activeWifi && wifiConnectivity ? s.network.activeWifi + ' · ' + wifiConnectivity : s.network.activeWifi) || (s.network.wifiConnecting ? CC._('Connecting...') : CC._('On'))) : CC._('Off');
            updateTile('wifi', s.network.ready && s.network.hasWifi, {
                title: CC._('Wi-Fi'), subtitle: wifiSubtitle,
                icon: s.network.wifiTarget && s.network.networkingEnabled && s.network.hardwareEnabled
                    ? s.network.wifiIcon : 'network-wireless-disabled-symbolic',
                active: s.network.wifiTarget && s.network.networkingEnabled && s.network.hardwareEnabled,
                enabled: s.network.ready && s.network.networkingEnabled && s.network.hardwareEnabled,
                busy: s.network.wifiEnabled && s.network.wifiConnecting,
                actionDescription: s.network.wifiTarget ? CC._('Turn off Wi-Fi') : CC._('Turn on Wi-Fi')
            });
            const virtualRows = s.network.virtualRows, virtualCount = virtualRows.filter(row => row.active).length;
            updateTile('virtual-networks', virtualRows.length > 0, {
                title: CC._('Virtual networks'),
                subtitle: virtualCount ? CC.plural('%d active interface', '%d active interfaces', virtualCount) : CC._('Disconnected'),
                icon: 'network-workgroup-symbolic', active: virtualCount > 0, enabled: true
            });
            // Balanced is the default; the main action restores the last non-default profile.
            updateTile('power-mode', s.powerMode.available, { title: CC._('Power mode'),
                subtitle: s.powerMode.busy ? CC._('Changing...') : s.powerMode.summary,
                icon: s.powerMode.icon,
                active: s.powerMode.isPerformance || s.powerMode.isSaver,
                enabled: s.powerMode.canToggle && !s.powerMode.busy,
                actionDescription: [s.powerMode.summary, s.powerMode.limited && s.powerMode.degradation,
                    s.powerMode.toggleTargetName && CC._('Switch to %s').replace('%s', s.powerMode.toggleTargetName)].filter(Boolean).join('. ') });
            // Active private connections remain visible even without a readable saved profile.
            const vpnRows = s.network.vpnRows;
            const vpnActive = s.network.vpnActive;
            const vpnConnecting = vpnRows.some(row => row.connecting);
            const activeVpn = vpnRows.find(row => row.active || row.connecting);
            updateTile('vpn', s.network.ready && vpnRows.length > 0, { title: CC._('VPN'),
                subtitle: activeVpn ? (vpnConnecting && !vpnActive ? activeVpn.name + ' · ' + CC._('Connecting...') : activeVpn.name) : CC._('Disconnected'),
                icon: 'network-vpn-symbolic', active: vpnActive, checked: vpnActive || vpnConnecting,
                busy: vpnConnecting && !vpnActive,
                enabled: s.network.ready && s.network.networkingEnabled && vpnRows.some(row => row.enabled),
                actionDescription: vpnActive || vpnConnecting ? CC._('Disconnect VPN') : CC._('Connect VPN') });
            updateTile('monitors', s.displays.available, { title: CC._('Monitors'), subtitle: s.displays.summary,
                icon: 'video-display-symbolic', active: false, enabled: true });
            const custom = CC.customShortcuts(this.owner.option('custom-shortcuts'));
            const customKeys = custom.filter(row => row.enabled).map(row => 'custom:' + row.id);
            for (const [key, tile] of this.tiles) {
                if (!key.startsWith('custom:') || customKeys.includes(key))
                    continue;
                if (tile.actor.contains(global.stage.get_key_focus()))
                    this.settingsButton.grab_key_focus();
                tile.actor.destroy();
                this.tiles.delete(key);
            }
            for (const row of custom.filter(row => row.enabled)) {
                const key = 'custom:' + row.id;
                let tile = this.tiles.get(key);
                if (!tile) {
                    tile = new CC.Tile(() => this.activateCustom(row.id), null, false, false, this.theme);
                    this.tiles.set(key, tile);
                    this.layoutKey = '';
                }
                const allowed = row.app !== '' || s.desktop.canRunCustomCommand;
                tile.update({ title: row.name, icon: row.icon,
                    subtitle: row.app ? CC._('Open application') : allowed ? CC._('Run command') : CC._('Managed by system policy'),
                    active: false, enabled: allowed });
            }
            // shortcut: custom buttons follow system buttons; extend the shared order editor if interleaving is needed.
            this.refreshHomeLevels();
            if (this.mediaDismissed && s.media.playing &&
                (!this.mediaWasPlaying || s.media.trackKey !== this.mediaDismissedTrack))
                this.mediaDismissed = false;
            this.mediaWasPlaying = s.media.playing;
            const showMedia = this.visible('media') && Boolean(s.media.player) && !this.mediaDismissed;
            if (!showMedia && this.menu.isOpen && this.mediaRow.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            CC.put(this.mediaRow, 'visible', showMedia);
            this.updateMediaArt(this.mediaRow.visible ? s.media.artUrl : '');
            if (this.mediaTitle.text !== s.media.title) {
                CC.put(this.mediaTitle, 'text', s.media.title);
                this.fit();
            }
            const mediaActive = this.mediaRow.visible && this.menu.isOpen && this.current === 'home';
            if (this.menu.isOpen && global.stage.get_key_focus() === this.mediaTimeline.slider.actor &&
                (!mediaActive || !s.media.timeline?.canSeek))
                this.settingsButton.grab_key_focus();
            this.mediaTimeline.update(mediaActive);
            if (this.mediaRow.visible) {
                const source = s.media.source;
                const sourceName = source?.name || CC._('Media player');
                if (this.mediaSourceName.text !== sourceName) {
                    CC.put(this.mediaSourceName, 'text', sourceName);
                    // St keeps an ellipsized label's earlier (empty) width after a text change;
                    // re-applying the mode drops that cached layout. Seen with Firefox: 1px name.
                    const text = this.mediaSourceName.clutter_text, mode = text.ellipsize;
                    text.ellipsize = CC.Pango.EllipsizeMode.NONE;
                    text.ellipsize = mode;
                }
                const raisable = s.media.canRaise;
                CC.enable(this.mediaSource, raisable);
                // Enabled or not, the name reads as plain text, never as a greyed-out control.
                CC.put(this.mediaSource, 'opacity', 255);
                CC.put(this.mediaSource, 'accessible_name', raisable ? CC._('Open %s').replace('%s', this.mediaSourceName.text) : this.mediaSourceName.text);
                if (source?.icon) {
                    this.mediaSourceIcon.gicon = source.icon;
                    this.mediaSourceIcon.icon_type = CC.St.IconType.FULLCOLOR;
                }
                else {
                    this.mediaSourceIcon.icon_name = 'multimedia-player-symbolic';
                    this.mediaSourceIcon.icon_type = CC.St.IconType.SYMBOLIC;
                }
                const players = s.media.activePlayers, playerIndex = players.indexOf(s.media.player);
                const switching = players.length > 1 && playerIndex >= 0;
                if (!switching && this.mediaSwitcher.contains(global.stage.get_key_focus()))
                    this.mediaToggle.grab_key_focus();
                CC.put(this.mediaSwitcher, 'visible', switching);
                if (switching) {
                    CC.put(this.mediaPlayerCount, 'text', (playerIndex + 1) + '/' + players.length);
                    CC.put(this.mediaSwitcher, 'accessible_name', CC._('Player %d of %d').replace('%d', String(playerIndex + 1)).replace('%d', String(players.length)));
                }
                CC.put(this.mediaArtist, 'text', s.media.artist);
                CC.put(this.mediaArtist, 'visible', Boolean(this.mediaArtist.text));
                this.mediaToggleIcon.icon_name = s.media.playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
                CC.enable(this.mediaPrev, s.media.canControl('Previous'));
                CC.enable(this.mediaNext, s.media.canControl('Next'));
                CC.enable(this.mediaToggle, s.media.canControl('PlayPause'));
            }
            const batteries = s.power.batteryRows, hasPowerInfo = batteries.length > 0;
            // A PC without a battery of its own shows the wireless device closest to running out.
            const device = s.power.hasBattery ? null : [...batteries].sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101))[0];
            const level = s.power.hasBattery ? (s.power.batteryPercentAvailable ? s.power.batteryPercent : null) : device?.percent ?? null;
            const charge = level !== null ? Math.round(level) + '%' : s.power.hasBattery ? CC._('Battery') : '';
            const summary = device ? device.name + ': ' + device.detail : s.power.batterySummary;
            if (this.energyAction) {
                if (!hasPowerInfo && this.energyAction.contains(global.stage.get_key_focus()))
                    this.back.grab_key_focus();
                CC.put(this.energyAction, 'visible', hasPowerInfo);
            }
            if (!hasPowerInfo && this.batteryBox.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            for (const actor of [this.batteryBox, this.batteryIcon])
                CC.put(actor, 'visible', hasPowerInfo && this.current === 'home');
            CC.put(this.battery, 'visible', Boolean(charge) && hasPowerInfo && this.current === 'home');
            this.batteryIcon.icon_name = device ? device.icon : s.power.icon;
            CC.put(this.battery, 'text', charge);
            CC.put(this.battery, 'accessible_name', summary);
            CC.put(this.batteryBox, 'accessible_name', summary + '. ' + CC._('Energy'));
            this.batteryTooltip.set_text(this.batteryBox.accessible_name);
            const drivesRows = s.drives.rows;
            const showDrives = this.visible('drives') && drivesRows.length > 0;
            if (!showDrives && this.drivesRow.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            CC.put(this.drivesRow, 'visible', showDrives);
            const showPrinters = this.visible('printers') &&
                (s.printers.available || CC.optionalTool('system-config-printer'));
            if (!showPrinters && this.printersRow.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            CC.put(this.printersRow, 'visible', showPrinters);
            CC.put(this.printersLabel, 'text', s.printers.jobsSummary);
            CC.put(this.printersLabel, 'visible', Boolean(this.printersLabel.text));
            CC.put(this.printersAttention, 'visible', s.printers.available && s.printers.ready && s.printers.needsAttention);
            CC.put(this.printersRow, 'accessible_name', CC._('Printers') + ': ' + s.printers.summary);
            this.printersIcon.icon_name = s.printers.icon;
            CC.put(this.secondaryBox, 'visible', this.drivesRow.visible || this.printersRow.visible);
            CC.put(this.drivesDivider, 'visible', this.secondaryBox.visible);
            CC.put(this.footerDivider, 'visible', this.current === 'home' && this.secondaryBox.visible);
            CC.put(this.drivesLabel, 'text', drivesRows.length === 1 ? drivesRows[0].name : String(drivesRows.length));
            CC.put(this.drivesRow, 'accessible_name', CC._('Removable devices') + ': ' + this.drivesLabel.text);
            CC.enable(this.lockButton, s.desktop.canLock && !s.desktop.busy);
            CC.enable(this.logoutButton, s.desktop.canLogout && !s.desktop.busy);
            CC.enable(this.powerButton, s.desktop.canPowerDialog && !s.desktop.busy);
            const errors = Object.values(s).filter(service => service.error);
            if (!errors.length && this.errorBox.contains(global.stage.get_key_focus()))
                this.settingsButton.grab_key_focus();
            CC.put(this.errorBox, 'visible', errors.length > 0);
            CC.put(this.errorLabel, 'text', errors.length ? errors.map(svc => svc.error).join(' · ') : '');
            this.reflow([...CC.shortcutOrder(this.owner.option('shortcut-order')).filter(key => keys.includes(key)), ...customKeys]);
            if (this.current !== 'home')
                this.refreshDetail(drivesRows);
            this.fitBrightnessScroll();
            this.fitListScrolls();
            this.fitBodyScroll();
            // Theme changes can keep the same allocation, so Cinnamon may not reposition automatically.
            this.reposition();
        }
        destroy() {
            this.services.network.setListOpen(false, this);
            this.scope.destroy();
            for (const tile of this.tiles.values())
                tile.actor.destroy();
            this.tiles.clear();
            this.monitorLevels.clear();
            this.homeMonitorLevels.clear();
            this.root.destroy();
        }
    }
    CC.ControlCenterView = ControlCenterView;
})(CC || (CC = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CC;
(function (CC) {
    class ControlCenterPopupMenu extends CC.AppletAPI.AppletPopupMenu {
        constructor(launcher, orientation) {
            super(launcher, orientation);
            this.positionWarned = false;
        }
        open(animate = false) {
            if (this.isOpen || this.actor.is_finalized())
                return;
            this.actor.remove_all_transitions();
            // An interrupted native close leaves a fixed size on the menu actor.
            this.actor.set_size(-1, -1);
            const fade = animate && CC.Main.wm.desktop_effects_menus && CC.St.Settings.get().animations_enabled;
            this.actor.opacity = fade ? 0 : 255;
            this.emit('prepare-open');
            super.open(false);
            if (fade) {
                this.animating = true;
                this.actor.ease({ opacity: 255, duration: 120, mode: CC.Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => { this.animating = false; } });
            }
        }
        panelGap() {
            const value = this.launcher?.option?.('popup-gap');
            return Number.isFinite(value) ? Math.round(CC.clamp(value, 0, 32)) : 2;
        }
        _calculatePosition() {
            let position = [0, 0];
            try {
                const native = typeof super._calculatePosition === 'function' ? super._calculatePosition() :
                    this.launcher?.actor?.get_transformed_position?.();
                if (Array.isArray(native) && native.length === 2 && native.every(Number.isFinite))
                    position = [...native];
                const panel = this.launcher?.panel?.actor;
                if (!panel?.get_stage())
                    return position;
                const monitor = CC.Main.layoutManager.findMonitorForActor(panel);
                if (!monitor)
                    return position;
                let area = monitor;
                try {
                    area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
                }
                catch (_error) { /* Older compositors use monitor geometry. */ }
                const [x, y] = panel.get_transformed_position();
                const [panelWidth, panelHeight] = panel.get_transformed_size();
                const [, , width, height] = this.actor.get_preferred_size();
                // Native positioning assumes an edge panel; floating panels need their actual rectangle.
                const horizontal = this._orientation === CC.St.Side.TOP || this._orientation === CC.St.Side.BOTTOM;
                const gap = this.panelGap() * (global.ui_scale || 1);
                const node = this.actor.get_theme_node();
                const marginBefore = node.get_margin?.(horizontal ? CC.St.Side.BOTTOM : CC.St.Side.RIGHT) || 0;
                const marginAfter = node.get_margin?.(horizontal ? CC.St.Side.TOP : CC.St.Side.LEFT) || 0;
                const start = horizontal ? y : x, end = start + (horizontal ? panelHeight : panelWidth);
                const length = horizontal ? height : width;
                const requiredBefore = length + gap - marginBefore;
                const requiredSpace = length + gap - marginBefore - marginAfter;
                const before = start - (horizontal ? area.y : area.x);
                const after = (horizontal ? area.y + area.height : area.x + area.width) - end;
                const preferBefore = this._orientation === CC.St.Side.BOTTOM || this._orientation === CC.St.Side.RIGHT;
                this.sideFlipped = preferBefore ? before >= requiredSpace || (after < requiredSpace && before >= after)
                    : after < requiredSpace && before > after;
                position[horizontal ? 1 : 0] = this.sideFlipped ? start - requiredBefore : end + gap - marginAfter;
                // Clamp the visible edge on the opening axis, so theme margins do not impose a minimum gap.
                const minX = area.x - (horizontal ? 0 : marginAfter), minY = area.y - (horizontal ? marginAfter : 0);
                return [Math.round(CC.clamp(position[0], minX, Math.max(minX, area.x + area.width - width + (horizontal ? 0 : marginBefore)))),
                    Math.round(CC.clamp(position[1], minY, Math.max(minY, area.y + area.height - height + (horizontal ? marginBefore : 0))))];
            }
            catch (error) {
                if (!this.positionWarned) {
                    this.positionWarned = true;
                    CC.report('optional popup positioning', error);
                }
                return position;
            }
        }
    }
    CC.ControlCenterPopupMenu = ControlCenterPopupMenu;
    let sessionServices = null;
    let serviceUsers = 0;
    const keyOwners = new Set();
    function acquireServices(path) {
        if (!sessionServices) {
            const services = {};
            try {
                services.network = new CC.NetworkService();
                services.bluetooth = new CC.BluetoothService();
                services.audio = new CC.AudioService();
                services.desktop = new CC.DesktopService();
                services.notifications = new CC.NotificationsService(false);
                services.displays = new CC.DisplaysService();
                services.power = new CC.PowerService();
                services.drives = new CC.DrivesService(path);
                services.printers = new CC.PrintersService(path);
                services.ddc = new CC.DdcService();
                services.media = new CC.MediaService();
                services.powerMode = new CC.PowerModeService();
                services.airplane = new CC.AirplaneService(services.network, services.bluetooth);
                sessionServices = services;
            }
            catch (error) {
                for (const service of Object.values(services))
                    service.destroy();
                throw error;
            }
        }
        serviceUsers++;
        return sessionServices;
    }
    function releaseServices(services) {
        if (services !== sessionServices || --serviceUsers > 0)
            return;
        for (const service of Object.values(services))
            service.destroy();
        sessionServices = null;
    }
    class ControlCenterApplet extends CC.AppletAPI.Applet {
        constructor(metadata, orientation, height, instance) {
            super(orientation, height, instance);
            this.scope = new CC.Scope();
            this.panelIcons = new Map();
            this.options = {};
            this.added = false;
            this.refreshId = 0;
            this.panelSignature = '';
            this.panelBadgeWidths = new Map();
            this.lastPanelTooltip = '';
            this.batchingPreferences = false;
            this.boundKey = null;
            this.xletKey = false;
            this.orientation = orientation;
            this.instance = instance;
            try {
                CC.initTranslations(metadata.path);
                this.setAllowedLayout(CC.AppletAPI.AllowedLayout.BOTH);
                this.set_applet_tooltip(CC._('Control Center'));
                const tooltip = this._applet_tooltip;
                if (tooltip?._tooltip) {
                    const show = tooltip.show;
                    tooltip.show = () => {
                        tooltip._tooltip.set_size(-1, -1);
                        show.call(tooltip);
                        if (tooltip.visible)
                            CC.constrainTooltip(tooltip._tooltip, CC.Main.layoutManager.findMonitorForActor(this.actor));
                    };
                    this.scope.add(() => { tooltip.show = show; });
                }
                this.panelBox = new CC.St.BoxLayout({ style_class: 'cc-panel-indicators', reactive: false });
                this.actor.add_actor(this.panelBox);
                this.panelBatteryPercentage = CC.label('', 'applet-label');
                this.panelBatteryPercentage.x_expand = false;
                this.panelNotificationCount = CC.label('', 'applet-label');
                this.panelNotificationCount.x_expand = false;
                this.preferences = new CC.Settings.AppletSettings(this.options, metadata.uuid, instance);
                const keys = ['panel-mode', 'show-network', 'show-wifi', 'show-virtual-networks', 'show-bluetooth', 'show-vpn', 'show-audio', 'show-microphone',
                    'show-notifications', 'show-notification-center', 'show-nightlight', 'show-brightness', 'show-keyboard', 'show-drives', 'show-airplane', 'show-printers',
                    'show-displays', 'show-monitors', 'show-media', 'square-media-artwork', 'media-timeline-style', 'show-power-mode', 'show-battery-percentage', 'scroll-volume', 'key-open',
                    'accent-source', 'accent-color', 'tile-icon-style', 'tile-layout', 'shortcut-order', 'header-custom', 'header-icon', 'header-icon-size', 'header-text',
                    'popup-width', 'popup-height', 'popup-gap', 'flexible-height', 'footer-button-height', 'custom-shortcuts', 'buttons-per-page'];
                for (const key of keys)
                    this.preferences.bind(key, key, () => {
                        if (!this.scope.alive || this.batchingPreferences)
                            return;
                        if (this.added && key === 'key-open')
                            this.bindKey();
                        if (key.startsWith('accent-') || key === 'media-timeline-style') {
                            if (this.menu?.isOpen)
                                this.view?.applyTheme();
                            else
                                this.view?.invalidateTheme();
                        }
                        if (key === 'show-displays')
                            this.services?.ddc.setEnabled(this.enabled('displays'), this);
                        if (key === 'show-printers')
                            this.services?.printers.setEnabled(this.enabled('printers'), this);
                        if (key === 'show-notification-center') {
                            this.services?.notifications.setEnabled(this.enabled('notification-center'), this);
                            this.view?.syncNotificationSetting();
                        }
                        if (['tile-layout', 'popup-width', 'popup-height', 'popup-gap', 'flexible-height', 'footer-button-height'].includes(key))
                            this.view?.fit();
                        this.view?.refresh();
                        this.refreshPanel();
                    });
                this.menuManager = new CC.PopupMenu.PopupMenuManager(this);
                this.menu = new ControlCenterPopupMenu(this, orientation);
                if (typeof this.menu.setCustomStyleClass === 'function')
                    this.menu.setCustomStyleClass('cc-popup');
                else
                    this.menu.actor.add_style_class_name('cc-popup');
                this.menuManager.addMenu(this.menu);
                this.menu.actor.add_style_class_name('cc-popup');
                this.services = acquireServices(metadata.path);
                this.services.notifications.setEnabled(this.enabled('notification-center'), this);
                this.scope.add(() => this.services.notifications.setEnabled(false, this));
                this.view = new CC.ControlCenterView(this, this.menu, this.services, key => this.enabled(key));
                for (const service of Object.values(this.services))
                    this.scope.add(service.subscribe(() => this.queueRefresh()));
                this.services.ddc.setEnabled(this.enabled('displays'), this);
                this.scope.add(() => this.services.ddc.setEnabled(false, this));
                this.services.printers.setEnabled(this.enabled('printers'), this);
                this.scope.add(() => this.services.printers.setEnabled(false, this));
                this.scope.connect(this.actor, 'scroll-event', (_actor, event) => {
                    if (!this.options['scroll-volume'] || global.settings.get_boolean('panel-edit-mode') || !this.services.audio.hasOutput)
                        return CC.Clutter.EVENT_PROPAGATE;
                    const direction = event.get_scroll_direction();
                    const step = direction === CC.Clutter.ScrollDirection.UP ? 0.05 : direction === CC.Clutter.ScrollDirection.DOWN ? -0.05 : 0;
                    if (!step)
                        return CC.Clutter.EVENT_PROPAGATE;
                    // Five points of 100% per notch, also when the range goes above 100%.
                    this.services.audio.setVolume(this.services.audio.volume + step / this.services.audio.outputScale);
                    return CC.Clutter.EVENT_STOP;
                });
                this.scope.connect(CC.Main.layoutManager, 'monitors-changed', () => {
                    this.view.reposition(true);
                    if (this.menu.isOpen) {
                        this.view.fit();
                        this.view.refresh();
                    }
                });
                this.refreshPanel();
                global.log('[Control Center] ' + CC.VERSION + ' loaded');
            }
            catch (error) {
                this.releaseResources();
                throw error;
            }
        }
        option(key) { return this.options[key]; }
        resetPopupSize() {
            if (!this.scope.alive)
                return;
            this.batchingPreferences = true;
            try {
                for (const key of ['popup-width', 'popup-height', 'popup-gap', 'flexible-height', 'footer-button-height', 'tile-layout', 'buttons-per-page'])
                    this.preferences.setValue(key, this.preferences.getDefaultValue(key));
            }
            finally {
                this.batchingPreferences = false;
            }
            this.view.fit();
            this.view.refresh();
            this.refreshPanel();
        }
        enabled(key) { return this.options['show-' + key] !== false; }
        queueRefresh() {
            if (this.refreshId || !this.scope.alive)
                return;
            this.refreshId = this.scope.later(20, () => {
                this.refreshId = 0;
                this.refreshPanel();
                const unseen = Object.values(this.services).map(service => service.takeUnseenError()).filter(Boolean);
                // The closed menu is not repainted for every daemon event.
                if (this.menu.isOpen)
                    this.view.refreshPendingContent();
                else
                    for (const message of unseen)
                        CC.Main.notifyError(CC._('Control Center'), message);
            });
        }
        bindKey() {
            const binding = this.options['key-open'] || '';
            if (binding === this.boundKey)
                return;
            const previousBinding = this.boundKey;
            const name = CC.UUID + '-toggle-' + this.instance;
            const manager = CC.Main.keybindingManager;
            const unbind = () => {
                if (this.xletKey)
                    manager.removeXletHotKey(this, 'toggle');
                else
                    manager.removeHotKey(name);
                this.xletKey = false;
                keyOwners.delete(this);
            };
            const cleanup = () => {
                manager.removeXletHotKey?.(this, 'toggle');
                manager.removeHotKey(name);
                this.xletKey = false;
                keyOwners.delete(this);
            };
            const apply = (target) => {
                this.boundKey = target;
                if (!target)
                    return;
                const callback = () => { if (this.scope.alive)
                    this.menu.toggle(); };
                if (typeof manager.addXletHotKey === 'function' && typeof manager.removeXletHotKey === 'function') {
                    const shared = new Set([...keyOwners].filter(owner => owner.xletKey)
                        .reduce((keys, owner) => keys.concat((owner.boundKey || '').split('::')), []));
                    // Xlet registration commits asynchronously; check unshared combinations through the native API first.
                    for (const key of target.split('::'))
                        if (key && !shared.has(key)) {
                            const accepted = manager.addHotKey(name, key, callback);
                            manager.removeHotKey(name);
                            if (accepted === false)
                                throw new Error('ShortcutUnavailable');
                        }
                    if (manager.addXletHotKey(this, 'toggle', target, callback) === false)
                        throw new Error('ShortcutUnavailable');
                    this.xletKey = true;
                    keyOwners.add(this);
                }
                else if (manager.addHotKey(name, target, callback) === false)
                    throw new Error('ShortcutUnavailable');
            };
            unbind();
            try {
                apply(binding);
            }
            catch (error) {
                cleanup();
                this.boundKey = null;
                if (previousBinding && previousBinding !== binding) {
                    try {
                        apply(previousBinding);
                    }
                    catch (_restoreError) {
                        cleanup();
                        this.boundKey = null;
                    }
                }
                CC.report('keyboard shortcut', error);
                CC.Main.notifyError(CC._('Control Center'), CC._('Could not register the keyboard shortcut. It may already be in use.'));
            }
        }
        configureApplet() {
            if (!this.scope.alive)
                return;
            this.services.desktop.clearError();
            CC.launch(['xlet-settings', 'applet', CC.UUID, '-i', String(this.instance)], error => CC.report('applet preferences', error));
        }
        refreshPanel() {
            if (!this.panelBox || !this.services || !this.scope.alive)
                return;
            const s = this.services;
            const indicators = [];
            const wired = this.enabled('network') && s.network.hasNonWifiHardware;
            const wifi = this.enabled('wifi') && s.network.hasWifi;
            if (this.enabled('power-mode') && s.powerMode.available && (s.powerMode.isPerformance || s.powerMode.isSaver))
                indicators.push({ id: 'power-mode', icon: s.powerMode.icon, text: CC._('Power mode') + ': ' + s.powerMode.label });
            if (wired || wifi)
                indicators.push({ id: 'network', icon: s.network.icon, text: CC._('Network') + ': ' + s.network.summary });
            if (this.enabled('airplane') && s.airplane.engaged)
                indicators.push({ id: 'airplane', icon: 'airplane-mode-symbolic', text: CC._('Airplane mode') + ': ' + CC._('On') });
            if (this.enabled('bluetooth') && s.bluetooth.powered)
                indicators.push({ id: 'bluetooth', icon: s.bluetooth.connectedCount > 0 ? 'bluetooth-active-symbolic' : 'bluetooth-symbolic',
                    text: CC._('Bluetooth') + ': ' + s.bluetooth.summary });
            if (this.enabled('vpn') && s.network.vpnActive)
                indicators.push({ id: 'vpn', icon: 'network-vpn-symbolic', text: CC._('VPN') + ': ' + CC._('Connected') });
            const backlight = this.enabled('brightness') && s.power.brightnessAvailable;
            const keyboard = this.enabled('keyboard') && s.power.keyboard.brightnessAvailable;
            const monitors = this.enabled('displays') ? s.ddc.displays.filter(display => display.ready && display.maximum > 0).length : 0;
            if (backlight || monitors)
                indicators.push({ id: 'brightness', icon: 'display-brightness-symbolic', text: CC._('Brightness') + ': ' +
                        (backlight ? CC.percent(s.power.brightness) : CC.plural('%d monitor', '%d monitors', monitors)) });
            else if (keyboard)
                indicators.push({ id: 'brightness', icon: 'keyboard-brightness-symbolic',
                    text: CC._('Keyboard backlight') + ': ' + CC.percent(s.power.keyboard.brightness) });
            if (this.enabled('audio') && s.audio.hasOutput)
                indicators.push({ id: 'audio', icon: s.audio.icon, text: CC._('Volume') + ': ' + (s.audio.muted ? CC._('Muted') : s.audio.volumeText) });
            if (this.enabled('microphone') && s.audio.hasInput)
                indicators.push({ id: 'microphone', icon: s.audio.inputIcon,
                    text: CC._('Microphone') + ': ' + (s.audio.inputMuted ? CC._('Muted') : CC.percent(s.audio.inputVolume)) });
            const notificationCount = this.enabled('notification-center') && s.notifications.available ? s.notifications.count : 0;
            if (notificationCount || (this.enabled('notifications') && s.desktop.dnd))
                indicators.push({ id: 'notifications', icon: s.desktop.dnd ? 'notifications-disabled-symbolic' :
                        'cinnamon-control-center-notifications-symbolic', text: notificationCount ?
                        CC.plural('%d notification', '%d notifications', notificationCount) + (s.desktop.dnd ? ' · ' + CC._('Do not disturb') : '') : CC._('Do not disturb') });
            if (this.enabled('nightlight') && s.desktop.nightHighlight)
                indicators.push({ id: 'nightlight', icon: 'weather-clear-night-symbolic', text: CC._('Night light') + ': ' + s.desktop.nightState });
            if (s.power.hasBattery)
                indicators.push({ id: 'battery', icon: s.power.icon, text: s.power.batterySummary });
            if (this.enabled('printers') && s.printers.available &&
                (s.printers.jobCount || s.printers.needsAttention || s.printers.error))
                indicators.push({ id: 'printers', icon: s.printers.icon, text: CC._('Printers') + ': ' + s.printers.summary });
            if (this.enabled('media') && s.media.playing)
                indicators.push({ id: 'media', icon: 'media-playback-start-symbolic', text: CC._('Media player') + ': ' + s.media.title });
            // Wired and Wi-Fi share one status icon at the first visible network shortcut.
            const order = CC.shortcutOrder(this.options['shortcut-order'])
                .filter(key => (key !== 'network' || wired) && (key !== 'wifi' || wifi))
                .map(key => key === 'wifi' ? 'network' : key);
            // Volume is not a tile: it goes just before the microphone so the two audio levels sit
            // together; brightness stays beside the battery (power group).
            const microphone = order.indexOf('microphone');
            if (microphone >= 0)
                order.splice(microphone, 0, 'audio');
            else
                order.push('audio');
            order.push('brightness', 'battery', 'printers', 'media');
            indicators.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
            const mode = this.options['panel-mode'] === 'compact' ? 'compact' : 'grouped';
            const selected = mode === 'compact' && notificationCount ? indicators.filter(item => item.id === 'notifications') :
                CC.selectIndicators(mode, indicators);
            this.panelNotificationCount.text = notificationCount ? (notificationCount > 99 ? '99+' : String(notificationCount)) : '';
            const batteryPercentage = this.options['show-battery-percentage'] !== false && s.power.batteryPercentAvailable && selected.some(item => item.id === 'battery');
            this.panelBatteryPercentage.text = batteryPercentage ? Math.round(s.power.batteryPercent) + '%' : '';
            const vertical = this.orientation === CC.St.Side.LEFT || this.orientation === CC.St.Side.RIGHT;
            this.panelBox.vertical = vertical;
            const size = this.getPanelIconSize(CC.St.IconType.SYMBOLIC) || 16;
            const signature = selected.map(i => i.id + ':' + i.icon).join('|') + ':' + size + ':' + vertical + ':' + batteryPercentage + ':' + Boolean(notificationCount);
            if (signature !== this.panelSignature) {
                // Remove stale icons first, then re-add remaining ones in correct order.
                // Using set_child_at_index() causes a clutter_actor_iter_next age mismatch
                // when the actor tree is traversed concurrently during a paint cycle.
                this.panelSignature = signature;
                this.panelBadgeWidths.clear();
                this.panelBatteryPercentage.get_parent()?.remove_actor(this.panelBatteryPercentage);
                this.panelNotificationCount.get_parent()?.remove_actor(this.panelNotificationCount);
                const present = new Set(selected.map(i => i.id));
                for (const [id, image] of this.panelIcons) {
                    if (!present.has(id)) {
                        image.destroy();
                        this.panelIcons.delete(id);
                    }
                }
                for (const item of selected) {
                    let image = this.panelIcons.get(item.id);
                    if (!image) {
                        image = CC.icon(item.icon, size);
                        image.add_style_class_name('system-status-icon');
                        this.panelIcons.set(item.id, image);
                    }
                    else {
                        this.panelBox.remove_actor(image);
                    }
                    CC.setIcon(image, item.icon);
                    image.icon_size = size;
                    image.set_style((vertical ? 'margin-top: ' : 'margin-left: ') + (item === selected[0] ? 0 : 3) + 'px;');
                    this.panelBox.add_actor(image);
                    if (item.id === 'notifications' && notificationCount)
                        this.panelBox.add_actor(this.panelNotificationCount);
                    if (item.id === 'battery' && batteryPercentage)
                        this.panelBox.add_actor(this.panelBatteryPercentage);
                }
            }
            const badgeScale = global.ui_scale || 1;
            for (const text of [this.panelBatteryPercentage, this.panelNotificationCount])
                if (text.get_parent() && text.get_stage()) {
                    const badgeKey = this.panelSignature + '\0' + badgeScale + '\0' + text.text;
                    if (this.panelBadgeWidths.get(text) === badgeKey)
                        continue;
                    this.panelBadgeWidths.set(text, badgeKey);
                    // The panel can retain an empty label's width; reserve the full themed text width.
                    text.get_theme_node();
                    const layout = text.clutter_text.get_layout().copy();
                    layout.set_width(-1);
                    layout.set_ellipsize(CC.Pango.EllipsizeMode.NONE);
                    layout.set_text(text.text, -1);
                    text.set_style('min-width: ' + Math.ceil(layout.get_pixel_size()[0] / badgeScale) + 'px;');
                }
            const nextTooltip = [CC._('Control Center'), ...indicators.map(i => i.text)].join('\n');
            if (nextTooltip !== this.lastPanelTooltip) {
                this.lastPanelTooltip = nextTooltip;
                this.set_applet_tooltip(nextTooltip);
            }
        }
        on_applet_clicked() { this.menu?.toggle(); }
        on_applet_added_to_panel() {
            if (!this.scope.alive)
                return;
            this.added = true;
            this.bindKey();
            this.refreshPanel();
            this.view.reposition(true);
        }
        on_orientation_changed(orientation) {
            this.orientation = orientation;
            if (this.panelBox) {
                this.panelSignature = '';
                this.refreshPanel();
            }
            this.view?.reposition(true);
            if (this.menu?.isOpen) {
                this.view.fit();
                this.view.refresh();
            }
        }
        on_panel_height_changed() {
            if (this.panelBox) {
                this.panelSignature = '';
                this.refreshPanel();
            }
            this.view?.reposition(true);
            if (this.menu?.isOpen) {
                this.view.fit();
                this.view.refresh();
            }
        }
        on_panel_icon_size_changed() { this.on_panel_height_changed(); }
        on_applet_removed_from_panel() { this.releaseResources(); }
        releaseResources() {
            if (!this.scope.alive)
                return;
            this.scope.destroy();
            if (this.xletKey)
                CC.Main.keybindingManager.removeXletHotKey(this, 'toggle');
            else
                CC.Main.keybindingManager.removeHotKey(CC.UUID + '-toggle-' + this.instance);
            keyOwners.delete(this);
            this.menu?.close(false);
            this.view?.destroy();
            this.menu?.destroy();
            this.panelBatteryPercentage?.destroy();
            this.panelNotificationCount?.destroy();
            // Cinnamon makes these two for every applet and never destroys them. They would stay on the
            // stage after each reload, holding this whole instance in memory.
            try {
                this._applet_context_menu?.close?.(false);
                this._applet_context_menu?.destroy?.();
                this._applet_tooltip?.destroy?.();
            }
            catch (error) {
                CC.report('panel leftovers', error);
            }
            if (this.services)
                releaseServices(this.services);
            this.preferences?.finalize();
            this.panelIcons.clear();
            global.log('[Control Center] resources released');
        }
    }
    CC.ControlCenterApplet = ControlCenterApplet;
})(CC || (CC = {}));
// Cinnamon's legacy loader requires this module-level entry point (no Node runtime).
function main(metadata, orientation, panelHeight, instanceId) {
    return new CC.ControlCenterApplet(metadata, orientation, panelHeight, instanceId);
}
