/**
 * Source: /usr/share/cinnamon/js/misc/screenSaver.js
 * @type {{ ScreenSaverProxy: () => {
 *     screenSaverActive: boolean,
 *     connectSignal: (
 *         signal_name: 'ActiveChanged',
 *         callback: (proxy: unknown, sender_name: string, args: [is_active: boolean]) => void,
 *     ) => number,
 *     disconnectSignal: (signal_id: number) => void,
 *     g_name_owner: string | null,
 *     connect: (signal_name: 'notify::g-name-owner', callback: () => void) => number,
 *     disconnect: (handler_id: number) => void,
 * } }}
 */
// @ts-expect-error: Cinnamon provides this module
const { ScreenSaverProxy } = imports.misc.screenSaver;

/** The lock state is only learned from the changes signaled after the creation, so the result is to be kept rather than recreated. */
export function create_session_lock() {
    const proxy = ScreenSaverProxy();

    /** @returns {boolean} `true` if the screen is locked, `false` otherwise */
    function get() {
        return proxy.screenSaverActive;
    }

    /**
     * @param {(is_locked: boolean) => void} callback
     * @returns {() => void} Disposer
     */
    function subscribe(callback) {
        const signal_id = proxy.connectSignal(
            "ActiveChanged",
            (_proxy, _sender_name, [is_active]) => void callback(is_active),
        );
        // A lock screen that crashes never signals its unlocking
        const handler_id = proxy.connect("notify::g-name-owner", () => {
            if (!proxy.g_name_owner) callback(false);
        });
        return () => {
            proxy.disconnectSignal(signal_id);
            proxy.disconnect(handler_id);
        };
    }

    return {
        /**
         * Resolves once the session is unlocked, immediately if it already is.
         * @returns {Promise<void>}
         */
        async wait_if_locked() {
            return new Promise(resolve => {
                if (!get()) return void resolve();
                const unsubscribe = subscribe(is_locked => {
                    if (is_locked) return;
                    unsubscribe();
                    resolve();
                });
            });
        },
    };
}
