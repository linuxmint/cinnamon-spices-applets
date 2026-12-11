import GLib from "gi://GLib";

const { CinnamonDesktop } = imports.gi;

const _MICROSECONDS_PER_SECOND = 1e6;
/** In seconds (s), well above the gradual corrections of NTP (at most 0.5 ms per second) */
const _JUMP_TOLERANCE = 1;

/** @returns {number} Unix timestamp in seconds (s) */
export function get() {
    return GLib.get_real_time() / _MICROSECONDS_PER_SECOND;
}

/** @returns {number} Time in seconds (s) since an arbitrary point, which never jumps and stands still during sleep */
function _get_monotonic() {
    return GLib.get_monotonic_time() / _MICROSECONDS_PER_SECOND;
}

/**
 * Calls back immediately when the wall time is changed (set by user, network or sleep wake up).
 * @param {() => void} callback
 * @returns {() => void} Disposer
 */
export function subscribe(callback) {
    const wall_clock = new CinnamonDesktop.WallClock();
    // The default format follows Cinnamon's "Display seconds" setting, which would call back every second.
    wall_clock.set_format_string("%H:%M");
    // It also calls back at each minute, ignored as only a change shifts the wall clock from the monotonic one
    let offset = get() - _get_monotonic();
    wall_clock.connect("notify::clock", () => {
        const new_offset = get() - _get_monotonic();
        if (Math.abs(new_offset - offset) > _JUMP_TOLERANCE) callback();
        offset = new_offset;
    });
    return () => void wall_clock.run_dispose();
}
