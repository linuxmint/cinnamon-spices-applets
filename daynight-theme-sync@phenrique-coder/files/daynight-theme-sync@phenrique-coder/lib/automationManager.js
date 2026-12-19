const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const COLOR_BUS_NAME = "org.cinnamon.SettingsDaemon.Color";
const COLOR_OBJECT_PATH = "/org/cinnamon/SettingsDaemon/Color";
const COLOR_IFACE = "org.cinnamon.SettingsDaemon.Color";

var AutomationManager = class AutomationManager {
    constructor(onAutoStateChange) {
        this._onAutoStateChange = onAutoStateChange;
        this._mode = "manual";
        this._lightTime = { h: 7, m: 0 };
        this._darkTime = { h: 19, m: 0 };

        this._colorProxy = null;
        this._colorSignalId = null;
        this._scheduleTimeoutId = null;

        this._lastAutoState = null;
        this._manualOverride = false;
    }

    configure(mode, lightTime, darkTime) {
        const modeChanged = this._mode !== mode;
        this._mode = mode || "manual";
        this._lightTime = this._parseTime(lightTime, { h: 7, m: 0 });
        this._darkTime = this._parseTime(darkTime, { h: 19, m: 0 });

        if (modeChanged) {
            this._manualOverride = false;
            this._lastAutoState = null;
        }

        this._stopAll();

        if (this._mode === "night-light") {
            this._startNightLightMonitor();
        } else if (this._mode === "schedule") {
            this._startScheduleMonitor();
        }
    }

    markManualOverride() {
        if (this._mode !== "manual") {
            this._manualOverride = true;
        }
    }

    isManualOverrideActive() {
        return this._manualOverride && this._mode !== "manual";
    }

    clearManualOverride() {
        this._manualOverride = false;
        this._lastAutoState = null;
        if (this._mode === "night-light") {
            this._evaluateNightLight();
        } else if (this._mode === "schedule") {
            this._evaluateSchedule();
        }
    }

    _parseTime(value, fallback) {
        if (value && typeof value === "object" && typeof value.h === "number" && typeof value.m === "number") {
            return { h: value.h, m: value.m };
        }
        return fallback;
    }

    _startNightLightMonitor() {
        Gio.DBusProxy.new_for_bus(
            Gio.BusType.SESSION,
            Gio.DBusProxyFlags.NONE,
            null,
            COLOR_BUS_NAME,
            COLOR_OBJECT_PATH,
            COLOR_IFACE,
            null,
            (source, res) => {
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(res);
                    if (this._mode !== "night-light") {
                        return;
                    }
                    this._colorProxy = proxy;
                    this._colorSignalId = this._colorProxy.connect("g-properties-changed", (_p, changed) => {
                        const unpacked = changed.deep_unpack();
                        if ("NightLightActive" in unpacked) {
                            this._evaluateNightLight();
                        }
                    });
                    this._evaluateNightLight();
                } catch (e) {
                    global.logError(`[DayNight Theme Sync] Night Light D-Bus error: ${e.message}`);
                }
            }
        );
    }

    _evaluateNightLight() {
        if (!this._colorProxy || this._mode !== "night-light") {
            return;
        }
        const prop = this._colorProxy.get_cached_property("NightLightActive");
        if (!prop) {
            return;
        }
        const isNight = prop.unpack();
        this._handleAutoEvaluation(Boolean(isNight));
    }

    _startScheduleMonitor() {
        this._evaluateSchedule();
        this._scheduleTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
            this._evaluateSchedule();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _evaluateSchedule() {
        if (this._mode !== "schedule") {
            return;
        }
        const now = GLib.DateTime.new_now_local();
        const nowMinutes = now.get_hour() * 60 + now.get_minute();
        const lightMinutes = this._lightTime.h * 60 + this._lightTime.m;
        const darkMinutes = this._darkTime.h * 60 + this._darkTime.m;

        let isDark;
        if (lightMinutes < darkMinutes) {
            isDark = nowMinutes >= darkMinutes || nowMinutes < lightMinutes;
        } else {
            isDark = nowMinutes >= darkMinutes && nowMinutes < lightMinutes;
        }

        this._handleAutoEvaluation(isDark);
    }

    _handleAutoEvaluation(targetDark) {
        if (this._lastAutoState === null) {
            this._lastAutoState = targetDark;
            if (!this._manualOverride && this._onAutoStateChange) {
                this._onAutoStateChange(targetDark);
            }
            return;
        }

        if (targetDark !== this._lastAutoState) {
            this._lastAutoState = targetDark;
            this._manualOverride = false;
            if (this._onAutoStateChange) {
                this._onAutoStateChange(targetDark);
            }
        }
    }

    _stopAll() {
        if (this._colorProxy && this._colorSignalId) {
            this._colorProxy.disconnect(this._colorSignalId);
            this._colorSignalId = null;
        }
        this._colorProxy = null;

        if (this._scheduleTimeoutId) {
            GLib.source_remove(this._scheduleTimeoutId);
            this._scheduleTimeoutId = null;
        }
    }

    destroy() {
        this._stopAll();
        this._onAutoStateChange = null;
    }
};
