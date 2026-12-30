import {
    convert_unix_to_local_datetime,
    convert_local_datetime_to_unix,
    type Calendar_date,
    type Clock_time,
} from "@platform/datetime.js";

const _MILLISECONDS_PER_DAY = 1e3 * 60 * 60 * 24;

/** @returns The date of the day after the given one. */
function _get_next_day(date: Readonly<Calendar_date>): Calendar_date {
    const date_ = new Date(
        Date.UTC(date.year, date.month - 1, date.day) + _MILLISECONDS_PER_DAY,
    );
    return {
        year: date_.getUTCFullYear(),
        month: date_.getUTCMonth() + 1,
        day: date_.getUTCDate(),
    };
}

/**
 * The next occurrence of a clock time (time of day), strictly after a given instant, in a given timezone.
 * @param time_of_day - The clock time for which to find the next occurrence.
 * @param unix_time - The reference Unix timestamp in seconds (s) after which to find the next occurrence.
 * @param timezone - IANA.
 * @returns Unix timestamp in seconds (s), `null` if the timezone is unknown.
 */
export function get_next_time_of_day_occurrence_in_unix(
    time_of_day: Readonly<Clock_time>,
    unix_time: number,
    timezone: string,
): number | null {
    const local_datetime = convert_unix_to_local_datetime(unix_time, timezone);
    if (local_datetime === null) return null;
    const { date } = local_datetime;
    const same_day_occurrence = convert_local_datetime_to_unix(
        { date, time: time_of_day },
        timezone,
    );
    if (same_day_occurrence === null || same_day_occurrence > unix_time)
        return same_day_occurrence;
    const next_day_occurrence = convert_local_datetime_to_unix(
        { date: _get_next_day(date), time: time_of_day },
        timezone,
    );
    return next_day_occurrence;
}
