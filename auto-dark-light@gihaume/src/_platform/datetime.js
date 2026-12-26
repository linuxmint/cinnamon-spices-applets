import GLib from "gi://GLib";

/**
 * All integers.
 * @typedef {{
 *     year: number,
 *     month: number,
 *     day: number,
 * }} Calendar_date
 *
 * All integers.
 * @typedef {{
 *     hour: number,
 *     minute: number,
 *     second: number,
 * }} Clock_time
 *
 * @typedef {{
 *     date: Calendar_date,
 *     time: Clock_time,
 * }} Datetime
 */

/** @type {GLib.TimeZone | null} */
let cached_timezone = null;

/**
 * @param {string} timezone
 * @returns {GLib.TimeZone | null} `null` if unknown to GLib.
 */
function _get_glib_timezone(timezone) {
    if (timezone !== cached_timezone?.get_identifier())
        cached_timezone = GLib.TimeZone.new_identifier(timezone);
    return cached_timezone;
}

const MILLISECONDS_PER_SECOND = 1e3;

/**
 * @param {number} time - Unix timestamp in integer seconds (s).
 * @param {string} timezone - IANA.
 * @returns {Datetime | null} Local time in the given timezone, `null` if the timezone is unknown to GLib.
 */
export function convert_unix_to_local_datetime(time, timezone) {
    const glib_timezone = _get_glib_timezone(timezone);
    if (glib_timezone === null) return null;
    const interval = glib_timezone.find_interval(GLib.TimeType.UNIVERSAL, time);
    const offset = glib_timezone.get_offset(interval);
    const date = new Date((time + offset) * MILLISECONDS_PER_SECOND);
    return {
        date: {
            year: date.getUTCFullYear(),
            month: date.getUTCMonth() + 1,
            day: date.getUTCDate(),
        },
        time: {
            hour: date.getUTCHours(),
            minute: date.getUTCMinutes(),
            second: date.getUTCSeconds(),
        },
    };
}

/**
 * If the local time does not exist (typically daylight savings transition), the value is interpreted as universal time instead, landing at or before the transition instant, within a single daylight saving step of it (at most 60 min for any current IANA zone).
 * If the local time happens twice (typically at the end of daylight saving time), the standard time one is taken.
 * @param {Readonly<Datetime>} datetime - Local time in the given timezone.
 * @param {string} timezone - IANA.
 * @returns {number | null} Unix timestamp in integer seconds (s), `null` if the timezone is unknown to GLib.
 */
export function convert_local_datetime_to_unix(datetime, timezone) {
    const {
        date: { year, month, day },
        time: { hour, minute, second },
    } = datetime;
    const biased_unix =
        Date.UTC(year, month - 1, day, hour, minute, second)
        / MILLISECONDS_PER_SECOND;
    const glib_tz = _get_glib_timezone(timezone);
    if (glib_tz === null) return null;
    let interval = glib_tz.find_interval(GLib.TimeType.STANDARD, biased_unix);
    if (interval === -1)
        interval = glib_tz.find_interval(GLib.TimeType.UNIVERSAL, biased_unix);
    return biased_unix - glib_tz.get_offset(interval);
}
