const Cinnamon = imports.gi.Cinnamon;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;

const UPOWER_BUS = "org.freedesktop.UPower";
const UPOWER_PATH = "/org/freedesktop/UPower";
const UPOWER_DISPLAY_PATH = "/org/freedesktop/UPower/devices/DisplayDevice";
const PROPS_IFACE = "org.freedesktop.DBus.Properties";

var AutomationManager = class AutomationManager {
    constructor(callbacks) {
        this._onAutoStateChanged = callbacks.onAutoStateChanged || (() => {});
        this._onPowerDisable = callbacks.onPowerDisable || (() => {});

        this._fullscreenEnabled = false;
        this._appWatchEnabled = false;
        this._watchedApps = [];

        this._disableOnBattery = false;
        this._disableOnLowBattery = false;
        this._lowBatteryThreshold = 20;

        this._fullscreenActive = false;
        this._appActive = false;

        this._onBattery = false;
        this._batteryPercentage = 100;
        this._hasBattery = false;
        this._powerDisabledTriggered = false;

        this._displaySignals = [];
        this._focusedWindow = null;
        this._focusedWindowFullscreenId = 0;
        this._windowTracker = null;
        this._trackedWindowsId = 0;
        this._recheckTimeoutId = 0;

        this._upowerProxy = null;
        this._displayDeviceProxy = null;
        this._upowerSignalId = 0;
        this._displayDeviceSignalId = 0;

        this._initWindowTracking();
        this._initPowerMonitoring();
    }

    updateConfig(config) {
        this._fullscreenEnabled = Boolean(config.fullscreenEnabled);
        this._appWatchEnabled = Boolean(config.appWatchEnabled);
        this._watchedApps = this._normalizeAppList(config.watchedApps || []);

        this._disableOnBattery = Boolean(config.disableOnBattery);
        this._disableOnLowBattery = Boolean(config.disableOnLowBattery);
        this._lowBatteryThreshold = Number(config.lowBatteryThreshold || 20);

        this._evaluateWindows();
        this._evaluatePowerRules();
    }

    _normalizeAppList(rawList) {
        if (!Array.isArray(rawList)) {
            return [];
        }
        const normalized = [];
        for (const item of rawList) {
            if (typeof item === "string") {
                const val = item.trim().toLowerCase();
                if (val) {
                    normalized.push(val);
                }
            } else if (item && typeof item === "object") {
                const val = String(item.app || item.name || "").trim().toLowerCase();
                if (val) {
                    normalized.push(val);
                }
            }
        }
        return normalized;
    }

    isAutoActive() {
        return this._fullscreenActive || this._appActive;
    }

    getAutoReasons() {
        const reasons = [];
        if (this._fullscreenActive) {
            reasons.push("fullscreen");
        }
        if (this._appActive) {
            reasons.push("app");
        }
        return reasons;
    }

    getPowerStatus() {
        return {
            hasBattery: this._hasBattery,
            onBattery: this._onBattery,
            percentage: this._batteryPercentage
        };
    }

    _initWindowTracking() {
        try {
            this._windowTracker = Cinnamon.WindowTracker.get_default();
            if (this._windowTracker) {
                this._trackedWindowsId = this._windowTracker.connect(
                    "tracked-windows-changed",
                    () => this._scheduleWindowEvaluation()
                );
            }
        } catch (e) {
            global.logWarning(`[caffeine] WindowTracker init warning: ${e.message}`);
        }

        try {
            this._displaySignals.push(
                global.display.connect("notify::focus-window", () => {
                    this._bindFocusedWindow();
                    this._scheduleWindowEvaluation();
                })
            );
            this._displaySignals.push(
                global.display.connect("window-created", () => {
                    this._scheduleWindowEvaluation();
                })
            );
            this._bindFocusedWindow();
        } catch (e) {
            global.logWarning(`[caffeine] Display signal init warning: ${e.message}`);
        }
    }

    _bindFocusedWindow() {
        if (this._focusedWindow && this._focusedWindowFullscreenId) {
            try {
                this._focusedWindow.disconnect(this._focusedWindowFullscreenId);
            } catch (e) {
                // Window may already be destroyed
            }
            this._focusedWindowFullscreenId = 0;
            this._focusedWindow = null;
        }

        try {
            const focusWin = global.display.get_focus_window();
            if (focusWin) {
                this._focusedWindow = focusWin;
                this._focusedWindowFullscreenId = focusWin.connect("notify::fullscreen", () => {
                    this._scheduleWindowEvaluation();
                });
            }
        } catch (e) {
            // Ignore
        }
    }

    _scheduleWindowEvaluation() {
        if (this._recheckTimeoutId) {
            GLib.source_remove(this._recheckTimeoutId);
            this._recheckTimeoutId = 0;
        }
        this._recheckTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._recheckTimeoutId = 0;
            this._evaluateWindows();
            return GLib.SOURCE_REMOVE;
        });
    }

    _isNormalWindow(metaWindow) {
        if (!metaWindow) {
            return false;
        }
        const type = metaWindow.get_window_type();
        return (
            type === Meta.WindowType.NORMAL ||
            type === Meta.WindowType.DIALOG ||
            type === Meta.WindowType.MODAL_DIALOG
        );
    }

    _evaluateWindows() {
        let fullscreenFound = false;
        let watchedAppFound = false;

        if (!this._fullscreenEnabled && !this._appWatchEnabled) {
            this._updateAutoFlags(false, false);
            return;
        }

        try {
            const actors = global.get_window_actors ? global.get_window_actors() : [];
            for (const actor of actors) {
                const win = actor.get_meta_window ? actor.get_meta_window() : null;
                if (!this._isNormalWindow(win)) {
                    continue;
                }

                if (this._fullscreenEnabled && !fullscreenFound) {
                    try {
                        if (typeof win.is_fullscreen === "function" && win.is_fullscreen()) {
                            fullscreenFound = true;
                        }
                    } catch (e) {
                        // Ignore
                    }
                }

                if (this._appWatchEnabled && this._watchedApps.length > 0 && !watchedAppFound) {
                    if (this._windowMatchesWatchedApp(win)) {
                        watchedAppFound = true;
                    }
                }

                if (
                    (!this._fullscreenEnabled || fullscreenFound) &&
                    (!this._appWatchEnabled || watchedAppFound)
                ) {
                    break;
                }
            }
        } catch (e) {
            global.logWarning(`[caffeine] Window evaluation error: ${e.message}`);
        }

        this._updateAutoFlags(
            this._fullscreenEnabled && fullscreenFound,
            this._appWatchEnabled && watchedAppFound
        );
    }

    _windowMatchesWatchedApp(metaWindow) {
        const candidates = [];

        try {
            const wmClass = metaWindow.get_wm_class();
            if (wmClass) {
                candidates.push(wmClass.toLowerCase());
            }
            const wmInstance = metaWindow.get_wm_class_instance();
            if (wmInstance) {
                candidates.push(wmInstance.toLowerCase());
            }
        } catch (e) {
            // Ignore
        }

        if (this._windowTracker) {
            try {
                const app = this._windowTracker.get_window_app(metaWindow);
                if (app) {
                    const appId = app.get_id();
                    if (appId) {
                        const lowerId = appId.toLowerCase();
                        candidates.push(lowerId);
                        candidates.push(lowerId.replace(/\.desktop$/, ""));
                    }
                    const appName = app.get_name();
                    if (appName) {
                        candidates.push(appName.toLowerCase());
                    }
                }
            } catch (e) {
                // Ignore
            }
        }

        for (const pattern of this._watchedApps) {
            for (const candidate of candidates) {
                if (candidate === pattern || candidate.includes(pattern)) {
                    return true;
                }
            }
        }
        return false;
    }

    _updateAutoFlags(fullscreenActive, appActive) {
        const changed =
            fullscreenActive !== this._fullscreenActive || appActive !== this._appActive;
        this._fullscreenActive = fullscreenActive;
        this._appActive = appActive;
        if (changed) {
            this._onAutoStateChanged(this.isAutoActive(), this.getAutoReasons());
        }
    }

    _initPowerMonitoring() {
        try {
            this._upowerProxy = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SYSTEM,
                Gio.DBusProxyFlags.NONE,
                null,
                UPOWER_BUS,
                UPOWER_PATH,
                PROPS_IFACE,
                null
            );

            this._displayDeviceProxy = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SYSTEM,
                Gio.DBusProxyFlags.NONE,
                null,
                UPOWER_BUS,
                UPOWER_DISPLAY_PATH,
                PROPS_IFACE,
                null
            );

            this._readPowerProperties();

            this._upowerSignalId = Gio.DBus.system.signal_subscribe(
                UPOWER_BUS,
                PROPS_IFACE,
                "PropertiesChanged",
                UPOWER_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                () => {
                    this._readPowerProperties();
                    this._evaluatePowerRules();
                }
            );

            this._displayDeviceSignalId = Gio.DBus.system.signal_subscribe(
                UPOWER_BUS,
                PROPS_IFACE,
                "PropertiesChanged",
                UPOWER_DISPLAY_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                () => {
                    this._readPowerProperties();
                    this._evaluatePowerRules();
                }
            );
        } catch (e) {
            global.logWarning(`[caffeine] UPower monitoring unavailable: ${e.message}`);
        }
    }

    _readPowerProperties() {
        try {
            if (this._upowerProxy) {
                const res = this._upowerProxy.call_sync(
                    "Get",
                    new GLib.Variant("(ss)", [UPOWER_BUS, "OnBattery"]),
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null
                );
                const val = res.deep_unpack()[0];
                this._onBattery = Boolean(val.deep_unpack ? val.deep_unpack() : val);
            }

            if (this._displayDeviceProxy) {
                const presentRes = this._displayDeviceProxy.call_sync(
                    "Get",
                    new GLib.Variant("(ss)", ["org.freedesktop.UPower.Device", "IsPresent"]),
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null
                );
                const presentVal = presentRes.deep_unpack()[0];
                this._hasBattery = Boolean(presentVal.deep_unpack ? presentVal.deep_unpack() : presentVal);

                const pctRes = this._displayDeviceProxy.call_sync(
                    "Get",
                    new GLib.Variant("(ss)", ["org.freedesktop.UPower.Device", "Percentage"]),
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null
                );
                const pctVal = pctRes.deep_unpack()[0];
                this._batteryPercentage = Number(pctVal.deep_unpack ? pctVal.deep_unpack() : pctVal);
            }
        } catch (e) {
            // Desktops without battery or transient UPower state
        }
    }

    _evaluatePowerRules() {
        if (!this._hasBattery || !this._onBattery) {
            this._powerDisabledTriggered = false;
            return;
        }

        let reason = null;
        if (this._disableOnBattery) {
            reason = "on-battery";
        } else if (this._disableOnLowBattery && this._batteryPercentage <= this._lowBatteryThreshold) {
            reason = "low-battery";
        }

        if (reason && !this._powerDisabledTriggered) {
            this._powerDisabledTriggered = true;
            this._onPowerDisable(reason, Math.round(this._batteryPercentage));
        } else if (!reason) {
            this._powerDisabledTriggered = false;
        }
    }

    destroy() {
        if (this._recheckTimeoutId) {
            GLib.source_remove(this._recheckTimeoutId);
            this._recheckTimeoutId = 0;
        }

        if (this._focusedWindow && this._focusedWindowFullscreenId) {
            try {
                this._focusedWindow.disconnect(this._focusedWindowFullscreenId);
            } catch (e) {
                // Ignore
            }
            this._focusedWindowFullscreenId = 0;
            this._focusedWindow = null;
        }

        for (const id of this._displaySignals) {
            try {
                global.display.disconnect(id);
            } catch (e) {
                // Ignore
            }
        }
        this._displaySignals = [];

        if (this._windowTracker && this._trackedWindowsId) {
            try {
                this._windowTracker.disconnect(this._trackedWindowsId);
            } catch (e) {
                // Ignore
            }
            this._trackedWindowsId = 0;
        }

        if (this._upowerSignalId) {
            try {
                Gio.DBus.system.signal_unsubscribe(this._upowerSignalId);
            } catch (e) {
                // Ignore
            }
            this._upowerSignalId = 0;
        }

        if (this._displayDeviceSignalId) {
            try {
                Gio.DBus.system.signal_unsubscribe(this._displayDeviceSignalId);
            } catch (e) {
                // Ignore
            }
            this._displayDeviceSignalId = 0;
        }
    }
};
