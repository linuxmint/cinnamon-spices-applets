/**
 * To be launched manually with `cjs -m <this file path>`.
 *
 * The console log must immediately write the current wall time, then write it again immediately after each change of the system time and each wake up from sleep, and never just because a minute passes.
 */

import GLib from "gi://GLib";

import * as wall_clock from "./wall_clock.js";

/** @param {string} label */
function log_wall_time(label) {
    const time = new Date(wall_clock.get() * 1e3).toLocaleTimeString();
    console.log(`${label}: ${time}`);
}

log_wall_time("Initial");

// Kept, so that the wall clock it holds is not garbage collected
const _unsubscribe = wall_clock.subscribe(() => void log_wall_time("Changed"));

new GLib.MainLoop(null, false).run();
