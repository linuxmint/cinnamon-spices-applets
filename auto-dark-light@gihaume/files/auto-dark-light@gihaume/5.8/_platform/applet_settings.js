const { AppletSettings } = imports.ui.settings;
/** A wrapper for Cinnamon's `imports.ui.settings.AppletSettings`, providing full type-safety via its `settings-schema.json` mapping. */
export class Applet_settings {
    /** The names of the settings handled by `get`, `set` and `subscribe`. */
    keys;
    _settings;
    _applet;
    _subscribed_buttons_callbacks = new Set();
    /**
     * @param applet - It cannot have a property named as a button callback of the schema.
     * @param uuid - The UUID of the applet.
     * @throws {Error} If Cinnamon failed to load the settings.
     */
    constructor(applet, uuid) {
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
        );
    }
    /**
     * Defines a function to be called when the setting value is modified via the UI widget.
     * @param key - The name of the setting to subscribe to.
     * @param callback - the function called with the new value.
     */
    subscribe(key, callback) {
        this._settings.connect(
            `changed::${key}`,
            (_settings, _key, _old_value, value) => void callback(value),
        );
    }
    /**
     * @param key - The name of the setting to set.
     * @param value - The new value.
     */
    set(key, value) {
        this._settings.setValue(key, value);
    }
    /**
     * @param key - The name of the setting to get.
     * @returns The current value of the setting.
     */
    get(key) {
        return this._settings.getValue(key);
    }
    /**
     * Defines a function to be called when a settings button is clicked in the UI.
     * @param key - The name of the button setting to bind to.
     * @param callback - The function called when the button is clicked.
     */
    subscribe_to_button(key, callback) {
        this._applet[key] = callback;
        this._subscribed_buttons_callbacks.add(key);
    }
    /** Removes all subscriptions. */
    dispose() {
        for (const key of this._subscribed_buttons_callbacks)
            delete this._applet[key];
        this._settings.finalize();
    }
}
