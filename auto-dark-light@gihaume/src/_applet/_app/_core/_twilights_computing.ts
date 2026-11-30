import * as suncalc from "@vendor/suncalc.js";

import type { Geo_location } from "@platform/timezone_location/timezone_location.js";

export const TWILIGHTS_LEVELS = {
    Half: { sunrise: "sunrise", sunset: "sunset" },
    Below: { sunrise: "sunriseEnd", sunset: "sunsetStart" },
    Civil: { sunrise: "dawn", sunset: "dusk" },
    Nautical: { sunrise: "nauticalDawn", sunset: "nauticalDusk" },
} as const satisfies Record<
    string,
    { sunrise: suncalc.SunTimeName; sunset: suncalc.SunTimeName }
>;

/** Unix timestamps in seconds (s) */
export type Twilights = { sunrise: number; sunset: number };

const _MILLISECONDS_PER_SECOND = 1e3;
const _SECONDS_PER_MINUTE = 60;
const _MINUTES_PER_HOUR = 60;
const _HOURS_PER_DAY = 24;

const _MILLISECONDS_PER_DAY =
    _MILLISECONDS_PER_SECOND
    * _SECONDS_PER_MINUTE
    * _MINUTES_PER_HOUR
    * _HOURS_PER_DAY;

/**
 * @param time - Unix timestamp in decimal or integer days.
 * @returns Unix timestamps in seconds (s), `null` when the event doesn't happen on that day (polar day/night).
 */
function _compute_day_twilights(
    time: number,
    location: Geo_location,
    level: keyof typeof TWILIGHTS_LEVELS,
): { sunrise: number | null; sunset: number | null } {
    const date = new Date(time * _MILLISECONDS_PER_DAY);
    const { latitude, longitude } = location;
    const {
        [TWILIGHTS_LEVELS[level].sunrise]: sunrise,
        [TWILIGHTS_LEVELS[level].sunset]: sunset,
    } = suncalc.getTimes(date, latitude, longitude);
    return {
        sunrise:
            sunrise && Math.round(sunrise.getTime() / _MILLISECONDS_PER_SECOND),
        sunset:
            sunset && Math.round(sunset.getTime() / _MILLISECONDS_PER_SECOND),
    };
}

const _SECONDS_PER_DAY =
    _SECONDS_PER_MINUTE * _MINUTES_PER_HOUR * _HOURS_PER_DAY;
const _DAYS_PER_YEAR = 365;

/**
 * Days without events (polar day/night) are skipped by stepping one day
 * forward until both times are found.
 *
 * A twilight happening exactly at `time` is considered over.
 *
 * @param time - Unix timestamp in seconds (s).
 * @returns Unix timestamps in seconds (s), `null` if no twilight is found within one year.
 */
export function compute_next_twilights(
    time: number,
    location: Geo_location,
    level: keyof typeof TWILIGHTS_LEVELS,
): Twilights | null {
    const time_in_days = time / _SECONDS_PER_DAY;
    let sunrise = null,
        sunset = null;
    for (let day = 0; day < _DAYS_PER_YEAR; day++) {
        const computed = _compute_day_twilights(
            time_in_days + day,
            location,
            level,
        );
        if (
            sunrise === null
            && computed.sunrise !== null
            && computed.sunrise > time
        )
            sunrise = computed.sunrise;
        if (
            sunset === null
            && computed.sunset !== null
            && computed.sunset > time
        )
            sunset = computed.sunset;
        if (!(sunrise === null && sunset === null) && sunrise === sunset)
            ((sunrise = null), (sunset = null));
        if (sunrise !== null && sunset !== null) return { sunrise, sunset };
    }
    return null;
}
