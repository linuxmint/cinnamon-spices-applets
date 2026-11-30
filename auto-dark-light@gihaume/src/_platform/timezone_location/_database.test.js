/**
 * To be launched manually with `cjs -m <this file path>`.
 *
 * Every key of the database must resolve in GLib, so the console log must not print any `❌` line.
 */

import GLib from "gi://GLib";

import { database } from "./_database.js";

const keys = Object.keys(database);
const unresolved = keys.filter(
    key => GLib.TimeZone.new_identifier(key) === null,
);

for (const key of unresolved) console.log(`❌ ${key}`);

console.log(
    `${keys.length - unresolved.length} of ${keys.length} timezones resolve in GLib`,
);
