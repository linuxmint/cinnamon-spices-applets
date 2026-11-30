import * as mobx from "@vendor/mobx.js";

import { _ } from "@platform/gettext.js";
import * as logger from "@platform/logger.js";

import { fold_mobx_frames } from "./_mobx_stack_logs_formatting.js";

/**
 * Creates a MobX store kept in sync both ways with settings, one property per key. A value refused by the settings is logged and the property left unchanged.
 * @param settings - Not taking ownership.
 * @returns An object containing the MobX store and a dispose function to stop writing to the settings (to be called before `settings.dispose()`).
 */
export function create_settings_store<V>(settings: {
    readonly keys: KeysOf<V>;
    get<K extends keyof V>(key: K): V[K];
    /** @throws {Error} If the value is refused. */
    set<K extends keyof V>(key: K, value: V[K]): void;
    subscribe<K extends keyof V>(key: K, callback: (value: V[K]) => void): void;
}) {
    const entries = settings.keys.map(key => [key, settings.get(key)] as const);

    const store = mobx.observable(
        Object.fromEntries(entries) as { -readonly [K in keyof V]: V[K] },
        Object.fromEntries(
            entries
                .filter(([_key, value]) => value instanceof Object)
                .map(([key, _value]) => [key, mobx.observableStruct]),
        ) as { [K in keyof V]?: typeof mobx.observableStruct },
        { deep: false },
    );

    // A received value is not written back: before Cinnamon 6, the applet settings always see a reloaded object as changed and save it, which loops through their file monitor
    let is_receiving = false;
    const disposers = settings.keys.map(<K extends keyof V>(key: K) => {
        settings.subscribe(
            key,
            value =>
                void mobx.runInAction(() => {
                    // Inside the action, so that the reactions run once it is lowered
                    is_receiving = true;
                    try {
                        store[key] = value;
                    } finally {
                        is_receiving = false;
                    }
                }),
        );
        return mobx.intercept(store, key, change => {
            if (is_receiving) return change;
            try {
                settings.set(key, change.newValue);
            } catch (error) {
                logger.exception(
                    _("Failed to change a setting"),
                    error,
                    fold_mobx_frames,
                );
                return null;
            }
            return change;
        }) as () => void;
    });

    return {
        store,
        dispose: () => {
            for (const dispose of disposers) dispose();
        },
    };
}
