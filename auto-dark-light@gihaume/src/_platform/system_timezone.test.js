/**
 * To be launched manually with `cjs -m <this file path>`.
 *
 * The console log must immediately write the correct current system timezone then changing it must trigger the console log writing the correct new one.
 */

import GLib from "gi://GLib";

import * as system_timezone from "./system_timezone.js";

const initial_value = system_timezone.get();
console.log(`Initial value: ${initial_value}`);

system_timezone.subscribe(value => void console.log(`Changed to: ${value}`));

new GLib.MainLoop(null, false).run();
