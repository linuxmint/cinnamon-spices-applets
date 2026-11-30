const { AppletSettings } = imports.ui.settings;

type Schema = typeof import("@settings-schema.json");

/** Settings name to type mapping. A setting holds a value if and only if it has a type and a default value, as Cinnamon does. */
type Settings_types = {
    [
        K in keyof Schema as Schema[K] extends {
            type: unknown;
            default: unknown;
        }
            ? K
            : never
    ]: Schema[K] extends { options: infer Options }
        ? Options[keyof Options]
        : Schema[K] extends { default: infer Default }
          ? WidenLiterals<Default>
          : never;
};

type Buttons_callbacks = {
    [K in keyof Schema]: Schema[K] extends { type: "button"; callback: infer V }
        ? V
        : never;
}[keyof Schema];

/** A wrapper for Cinnamon's `imports.ui.settings.AppletSettings`, providing full type-safety via its `settings-schema.json` mapping. */
export class Applet_settings implements Disposable {
    /** The names of the settings handled by `get`, `set` and `subscribe`. */
    readonly keys: KeysOf<Settings_types>;

    private readonly _settings: imports.ui.settings.AppletSettings;
    private readonly _applet: imports.ui.applet.Applet & {
        [_ in Buttons_callbacks]?: () => void;
    };
    private readonly _subscribed_buttons_callbacks =
        new Set<Buttons_callbacks>();

    /**
     * @param applet - It cannot have a property named as a button callback of the schema.
     * @param uuid - The UUID of the applet.
     * @throws {Error} If Cinnamon failed to load the settings.
     */
    constructor(
        applet: imports.ui.applet.Applet & { [_ in Buttons_callbacks]?: never },
        uuid: imports.ui.applet.AppletMetadata["uuid"],
    ) {
        this._applet = applet;
        this._settings = new AppletSettings({}, uuid, applet.instance_id);
        if (!this._settings.isReady)
            throw new Error(
                `Cinnamon failed to load the settings of ${uuid}, see its logs`,
            );

        const data = this._settings.settingsData;
        this.keys = Object.keys(data).filter(
            key =>
                data[key] instanceof Object
                && "type" in data[key]
                && "default" in data[key],
        ) as (keyof Settings_types)[];
    }

    /**
     * Defines a function to be called when the setting value is modified via the UI widget.
     * @param key - The name of the setting to subscribe to.
     * @param callback - the function called with the new value.
     */
    subscribe<K extends keyof Settings_types>(
        key: K,
        callback: (value: Settings_types[K]) => void,
    ): void {
        this._settings.connect(
            `changed::${key}`,
            (
                _settings: typeof this._settings,
                _key: K,
                _old_value: Settings_types[K],
                value: Settings_types[K],
            ) => void callback(value),
        );
    }

    /**
     * @param key - The name of the setting to set.
     * @param value - The new value.
     */
    set<K extends keyof Settings_types>(
        key: K,
        value: Settings_types[K],
    ): void {
        this._settings.setValue(key, value);
    }

    /**
     * @param key - The name of the setting to get.
     * @returns The current value of the setting.
     */
    get<K extends keyof Settings_types>(key: K): Settings_types[K] {
        return this._settings.getValue(key) as Settings_types[K];
    }

    /**
     * Defines a function to be called when a settings button is clicked in the UI.
     * @param key - The name of the button setting to bind to.
     * @param callback - The function called when the button is clicked.
     */
    subscribe_to_button(key: Buttons_callbacks, callback: () => void): void {
        this._applet[key] = callback;
        this._subscribed_buttons_callbacks.add(key);
    }

    /** Removes all subscriptions. */
    dispose(): void {
        for (const key of this._subscribed_buttons_callbacks)
            delete this._applet[key];
        this._settings.finalize();
    }
}
