import { expect, test } from "vitest";
import {
    convert_local_datetime_to_unix,
    convert_unix_to_local_datetime,
} from "@platform/datetime.js";

test("`platform/datetime.js` is replaced by its node twin", () =>
    void expect(convert_unix_to_local_datetime(0, "Europe/Paris")).toEqual({
        date: { year: 1970, month: 1, day: 1 },
        time: { hour: 1, minute: 0, second: 0 },
    }));

test("`platform/datetime.js`'s node twin returns `null` for an unknown timezone", () =>
    void expect({
        local: convert_unix_to_local_datetime(0, "Not/A_zone"),
        unix: convert_local_datetime_to_unix(
            {
                date: { year: 1970, month: 1, day: 1 },
                time: { hour: 0, minute: 0, second: 0 },
            },
            "Not/A_zone",
        ),
    }).toEqual({ local: null, unix: null }));
