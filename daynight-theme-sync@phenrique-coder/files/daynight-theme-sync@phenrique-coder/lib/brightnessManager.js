const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const POWER_BUS_NAME = "org.cinnamon.SettingsDaemon.Power";
const POWER_OBJECT_PATH = "/org/cinnamon/SettingsDaemon/Power";
const POWER_SCREEN_IFACE = "org.cinnamon.SettingsDaemon.Power.Screen";

var BrightnessManager = class BrightnessManager {
    constructor() {
        this._proxy = null;
        this._initProxy();
    }

    _initProxy() {
        Gio.DBusProxy.new_for_bus(
            Gio.BusType.SESSION,
            Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS,
            null,
            POWER_BUS_NAME,
            POWER_OBJECT_PATH,
            POWER_SCREEN_IFACE,
            null,
            (source, res) => {
                try {
                    this._proxy = Gio.DBusProxy.new_for_bus_finish(res);
                } catch (e) {
                    this._proxy = null;
                }
            }
        );
    }

    setBrightness(percentage) {
        const clamped = Math.max(5, Math.min(100, Math.round(percentage)));
        if (!this._proxy) {
            return;
        }

        this._proxy.call(
            "SetPercentage",
            new GLib.Variant("(u)", [clamped]),
            Gio.DBusCallFlags.NONE,
            2000,
            null,
            (proxy, res) => {
                try {
                    proxy.call_finish(res);
                } catch (e) {
                    // Desktop monitors without backlight control may return an error here
                }
            }
        );
    }

    destroy() {
        this._proxy = null;
    }
};
