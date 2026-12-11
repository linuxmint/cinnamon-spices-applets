import GLib from "gi://GLib";
import Gio from "gi://Gio";

/** @returns {string} */
export function get() {
    return GLib.TimeZone.new_local().get_identifier(); // DBus is slower
}

/**
 * @param {(timezone: string) => void} callback
 * @returns {() => void} Disposer
 */
export function subscribe(callback) {
    const subscription_id = Gio.DBus.system.signal_subscribe(
        /** sender */ "org.freedesktop.timedate1",
        /** interface_name */ "org.freedesktop.DBus.Properties",
        /** member */ "PropertiesChanged",
        /** object_path */ "/org/freedesktop/timedate1",
        /** arg0 */ "org.freedesktop.timedate1",
        /** flags */ Gio.DBusSignalFlags.NONE,
        /** callback */ (
            _connection,
            _sender_name,
            _object_path,
            _interface_name,
            _signal_name,
            /** @type {GLib.Variant<'(sa{sv}as)'>} */ parameters,
        ) => {
            const changed_properties = parameters.deep_unpack()[1];
            if (!("Timezone" in changed_properties)) return;
            const timezone = /** @type {string} */ (
                changed_properties.Timezone.deep_unpack()
            );
            callback(timezone);
        },
    );
    return () => void Gio.DBus.system.signal_unsubscribe(subscription_id);
}
