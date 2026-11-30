import type { Datetime } from "./datetime.js";

interface __ensure_interface<
    _ extends typeof import("./datetime.js") =
        typeof import("./datetime.node.js"),
> {}

const MILLISECONDS_PER_SECOND = 1e3;

/** @returns `null` if the timezone is unknown to `Intl`. */
function _create_format(timezone: string): Intl.DateTimeFormat | null {
    try {
        return new Intl.DateTimeFormat("en-US", {
            timeZone: timezone,
            hourCycle: "h23",
            year: "numeric",
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "numeric",
            second: "numeric",
        });
    } catch (error) {
        if (error instanceof RangeError) return null;
        throw error;
    }
}

/** @param time - Unix timestamp in integer seconds (s). */
function _format_to_datetime(
    format: Intl.DateTimeFormat,
    time: number,
): Datetime {
    const parts = Object.fromEntries(
        format
            .formatToParts(time * MILLISECONDS_PER_SECOND)
            .map(({ type, value }) => [type, Number(value)]),
    );
    return {
        date: { year: parts.year, month: parts.month, day: parts.day },
        time: { hour: parts.hour, minute: parts.minute, second: parts.second },
    };
}

/**
 * @param time - Unix timestamp in integer seconds (s).
 * @param timezone - IANA.
 * @returns Local time in the given timezone, `null` if the timezone is unknown to `Intl`.
 */
export function convert_unix_to_local_datetime(
    time: number,
    timezone: string,
): Datetime | null {
    const format = _create_format(timezone);
    return format === null ? null : _format_to_datetime(format, time);
}

/**
 * Unlike `datetime.js`, a local time that does not exist or happens twice may give another instant, so daylight saving transitions are only tested by `datetime.test.js`.
 * @param datetime - Local time in the given timezone.
 * @param timezone - IANA.
 * @returns Unix timestamp in integer seconds (s), `null` if the timezone is unknown to `Intl`.
 */
export function convert_local_datetime_to_unix(
    datetime: Readonly<Datetime>,
    timezone: string,
): number | null {
    const format = _create_format(timezone);
    if (format === null) return null;
    const {
        date: { year, month, day },
        time: { hour, minute, second },
    } = datetime;
    const biased_unix =
        Date.UTC(year, month - 1, day, hour, minute, second)
        / MILLISECONDS_PER_SECOND;
    const guess = biased_unix - _get_offset(format, biased_unix);
    return biased_unix - _get_offset(format, guess);
}

/** @returns Offset of the format's timezone from UTC at `time`, in seconds (s). */
function _get_offset(format: Intl.DateTimeFormat, time: number): number {
    const {
        date: { year, month, day },
        time: { hour, minute, second },
    } = _format_to_datetime(format, time);
    return (
        Date.UTC(year, month - 1, day, hour, minute, second)
            / MILLISECONDS_PER_SECOND
        - time
    );
}
