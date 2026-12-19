import Gio from "gi://Gio";
import GLib from "gi://GLib";

/**
 * The keys of the system schemas used, with their value type.
 * @typedef {{
 *     'org.x.apps.portal': {
 *         'color-scheme': string,
 *     },
 *     'org.cinnamon.desktop.interface': {
 *         'cursor-theme': string,
 *         'gtk-theme': string,
 *         'icon-theme': string,
 *     },
 *     'org.cinnamon.theme': {
 *         'name': string,
 *     },
 *     'org.cinnamon.desktop.background': {
 *         'picture-uri': string,
 *         'picture-options': string,
 *         'color-shading-type': string,
 *         'primary-color': string,
 *         'secondary-color': string,
 *     },
 *     'org.cinnamon.desktop.background.slideshow': {
 *         'slideshow-enabled': boolean,
 *         'image-source': string,
 *         'delay': number,
 *         'random-order': boolean,
 *     },
 * }} Schemas
 */

/**
 * @template M
 * @typedef {{
 *     [K in keyof M]: M[K] extends readonly [infer S extends keyof Schemas, infer G, unknown]
 *         ? Schemas[S][G & keyof Schemas[S]]
 *         : never
 * }} Settings_types
 */

/**
 * GSettings keys under names of our own.
 * @template {Record<string, {
 *     [S in keyof Schemas]: {
 *         [G in keyof Schemas[S]]: readonly [
 *             S,
 *             G,
 *             Schemas[S][G] extends string ? 's'
 *                 : Schemas[S][G] extends boolean ? 'b'
 *                 : Schemas[S][G] extends number ? 'i'
 *                 : never,
 *         ]
 *     }[keyof Schemas[S]]
 * }[keyof Schemas]>} M - Name → schema id, key, GVariant type
 * @implements {Disposable}
 */
export class Gsettings {
    /**
     * The names of the settings handled by `get`, `set` and `subscribe`.
     * @readonly @type {KeysOf<Settings_types<M>>}
     */
    keys;

    /** @private @readonly @type {M} */ _keys_mapping;
    /** @private @readonly @type {Record<string, Gio.Settings>} */ _settings =
        {};
    /** @private @readonly @type {(() => void)[]} */ _disconnectors = [];

    /** @param {M} keys_mapping */
    constructor(keys_mapping) {
        this._keys_mapping = keys_mapping;
        this.keys = /** @type {(keyof M)[]} */ (Object.keys(keys_mapping));
        for (const [schema_id] of Object.values(keys_mapping))
            this._settings[schema_id] ??= Gio.Settings.new(schema_id);
    }

    /**
     * @template {keyof M} K
     * @param {K} key
     * @returns {Settings_types<M>[K]}
     * @throws {Error} If the setting is not available.
     */
    get(key) {
        const [schema_id, gsettings_key] = this._keys_mapping[key];
        return /** @type {Settings_types<M>[K]} */ (
            this._settings[schema_id].get_value(gsettings_key).deepUnpack()
        );
    }

    /**
     * @template {keyof M} K
     * @param {K} key
     * @param {Settings_types<M>[K]} value
     * @returns {void}
     * @throws {Error} If the setting is not writable.
     */
    set(key, value) {
        // Widens the type as the `GLib.Variant` typings cannot parse a generic signature
        /** @type {readonly [string, string, 's' | 'b' | 'i']} */
        const [schema_id, gsettings_key, variant_type] =
            this._keys_mapping[key];
        const success = this._settings[schema_id].set_value(
            gsettings_key,
            new GLib.Variant(variant_type, value),
        );
        if (!success)
            throw new Error(`Setting "${gsettings_key}" is not writable`);
    }

    /**
     * Calls back once the running code completes, with the value at that time, so never during a `set`. A call already pending may still happen after disposal.
     * @template {keyof M} K
     * @param {K} key
     * @param {(value: Settings_types<M>[K]) => void} callback
     * @returns {void}
     */
    subscribe(key, callback) {
        const [schema_id, gsettings_key] = this._keys_mapping[key];
        const settings = this._settings[schema_id];
        const signal_id = settings.connect(
            `changed::${gsettings_key}`,
            () =>
                void Promise.resolve().then(() => void callback(this.get(key))),
        );
        this._disconnectors.push(() => void settings.disconnect(signal_id));
    }

    /** Removes all subscriptions. */
    dispose() {
        for (const disconnect of this._disconnectors) disconnect();
    }
}
