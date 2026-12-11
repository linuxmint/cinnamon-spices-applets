/** To be launched manually with `cjs -m <this file path>`. */

import System from "system";

import * as datetime from "./datetime.js";
import * as subprocess from "./subprocess.js";
import { assert_equal, passed, failed } from "./_testing_framework.js";

/** @import { Datetime } from './datetime.js' */

/**
 * Reference value for `datetime.convert_unix_to_local_datetime`, computed by the independent glibc `date`.
 * @param {number} unix
 * @param {string} timezone
 * @returns {Promise<Datetime>}
 */
async function convert_unix_to_local_datetime(unix, timezone) {
    const { stdout, stderr } = await subprocess.run([
        "env",
        `TZ=${timezone}`,
        "date",
        "-d",
        `@${unix}`,
        "+%Y %m %d %H %M %S",
    ]);
    const output = stdout.trim();
    if (!output) throw new Error(`reference failed: ${stderr.trim()}`);
    const [year, month, day, hour, minute, second] = output
        .split(" ")
        .map(Number);
    return { date: { year, month, day }, time: { hour, minute, second } };
}

/**
 * Reference value for `datetime.convert_local_datetime_to_unix`, computed by the independent glibc `date`.
 * @param {Readonly<Datetime>} dt
 * @param {string} timezone
 * @returns {Promise<number>}
 */
async function convert_local_datetime_to_unix(dt, timezone) {
    const {
        date: { year, month, day },
        time: { hour, minute, second },
    } = dt;
    const wall =
        `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} `
        + `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
    const { stdout, stderr } = await subprocess.run([
        "env",
        `TZ=${timezone}`,
        "date",
        "-d",
        wall,
        "+%s",
    ]);
    const output = stdout.trim();
    if (!output) throw new Error(`reference failed: ${stderr.trim()}`);
    return Number(output);
}

console.log("convert_unix_to_local_datetime");

assert_equal(
    datetime.convert_unix_to_local_datetime(0, "UTC"),
    await convert_unix_to_local_datetime(0, "UTC"),
    "epoch → UTC",
);

// 2020-01-01 00:00:00 UTC
assert_equal(
    datetime.convert_unix_to_local_datetime(1577836800, "UTC"),
    await convert_unix_to_local_datetime(1577836800, "UTC"),
    "2020-01-01 → UTC",
);

// 2020-01-01 00:00:00 UTC → Paris CET (UTC+1) → 01:00:00
assert_equal(
    datetime.convert_unix_to_local_datetime(1577836800, "Europe/Paris"),
    await convert_unix_to_local_datetime(1577836800, "Europe/Paris"),
    "2020-01-01 → Paris (winter, UTC+1)",
);

// 2020-07-01 00:00:00 UTC → Paris CEST (UTC+2) → 02:00:00
assert_equal(
    datetime.convert_unix_to_local_datetime(1593561600, "Europe/Paris"),
    await convert_unix_to_local_datetime(1593561600, "Europe/Paris"),
    "2020-07-01 → Paris (summer, UTC+2)",
);

console.log("convert_local_datetime_to_unix");

const epoch_utc = {
    date: { year: 1970, month: 1, day: 1 },
    time: { hour: 0, minute: 0, second: 0 },
};
assert_equal(
    datetime.convert_local_datetime_to_unix(epoch_utc, "UTC"),
    await convert_local_datetime_to_unix(epoch_utc, "UTC"),
    "epoch UTC → 0",
);

const paris_winter = {
    date: { year: 2020, month: 1, day: 1 },
    time: { hour: 1, minute: 0, second: 0 },
};
// 2020-01-01 01:00:00 Paris (CET) → 2020-01-01 00:00:00 UTC
assert_equal(
    datetime.convert_local_datetime_to_unix(paris_winter, "Europe/Paris"),
    await convert_local_datetime_to_unix(paris_winter, "Europe/Paris"),
    "2020-01-01 01:00 Paris → UTC",
);

const paris_summer = {
    date: { year: 2020, month: 7, day: 1 },
    time: { hour: 2, minute: 0, second: 0 },
};
// 2020-07-01 02:00:00 Paris (CEST) → 2020-07-01 00:00:00 UTC
assert_equal(
    datetime.convert_local_datetime_to_unix(paris_summer, "Europe/Paris"),
    await convert_local_datetime_to_unix(paris_summer, "Europe/Paris"),
    "2020-07-01 02:00 Paris → UTC",
);

const paris_twice = {
    date: { year: 2026, month: 10, day: 25 },
    time: { hour: 2, minute: 30, second: 0 },
};
// 2026-10-25 02:30 Paris happens twice, at 00:30 UTC (CEST) and 01:30 UTC (CET)
assert_equal(
    datetime.convert_local_datetime_to_unix(paris_twice, "Europe/Paris"),
    await convert_local_datetime_to_unix(paris_twice, "Europe/Paris"),
    "2026-10-25 02:30 Paris (happens twice) → UTC",
);

const paris_nonexistent = {
    date: { year: 2026, month: 3, day: 29 },
    time: { hour: 2, minute: 30, second: 0 },
};
// 2026-03-29 02:30 Paris does not exist, the clocks jump from 02:00 to 03:00 at 01:00 UTC; `date` rejects it
const paris_transition = 1774746000;
const paris_nonexistent_unix = datetime.convert_local_datetime_to_unix(
    paris_nonexistent,
    "Europe/Paris",
);
assert_equal(
    paris_nonexistent_unix !== null
        && paris_transition - 3600 <= paris_nonexistent_unix
        && paris_nonexistent_unix <= paris_transition,
    true,
    "2026-03-29 02:30 Paris (nonexistent) → at most 60 min before the transition",
);

console.log("round-trip");

/** @type {Array<[number, string]>} */
const roundtrip_cases = [
    [1577836800, "Europe/Paris"],
    [1593561600, "Europe/Paris"],
    [1592222400, "UTC"],
    [1609459200, "America/New_York"],
];

for (const [unix, tz] of roundtrip_cases) {
    const dt = datetime.convert_unix_to_local_datetime(unix, tz);
    const back =
        dt === null ? null : datetime.convert_local_datetime_to_unix(dt, tz);
    assert_equal(back, unix, `${unix} (${tz})`);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) System.exit(1);
