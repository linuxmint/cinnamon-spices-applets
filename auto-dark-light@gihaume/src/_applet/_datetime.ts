import type { Datetime } from "@platform/datetime.js";

/** @returns In e.g. `Saturday, 1 January 2000 at 12:34:56` if the system locale is `en-GB`. */
export function get_datetime_as_fancy_locale_string(
    datetime: Readonly<Datetime>,
): string {
    const {
        date: { year, month, day },
        time: { hour, minute, second },
    } = datetime;
    return new Date(
        Date.UTC(year, month - 1, day, hour, minute, second),
    ).toLocaleString(undefined, {
        dateStyle: "full",
        timeStyle: "medium",
        timeZone: "UTC",
    });
}
