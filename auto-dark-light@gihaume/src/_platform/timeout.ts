import GLib from "gi://GLib";

/**
 * Sets a timeout to execute the callback after a specified delay.
 * @param callback - The function to execute.
 * @param delay - The delay in integer positive seconds (s).
 * @returns An ID to clear it if needed.
 */
export function set(callback: () => void, delay: number): number {
    return GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
        callback();
        return GLib.SOURCE_REMOVE;
    });
}

/**
 * Clears the timeout with the specified ID.
 * @param id - The ID of the timeout to clear.
 */
export function clear(id: number): void {
    GLib.source_remove(id);
}
