import { afterEach, expect, test, vi } from "vitest";

import { compute_next_twilights } from "./_twilights_computing.js";
import { get_next_time_of_day_occurrence_in_unix } from "./_datetime.js";
import { Daylight_computer } from "./daylight_computer.js";

vi.mock(import("./_twilights_computing.js"), async import_original => {
    const original = await import_original();
    return {
        ...original,
        compute_next_twilights: vi.fn(original.compute_next_twilights),
    };
});

vi.mock(import("./_datetime.js"), async import_original => {
    const original = await import_original();
    return {
        ...original,
        get_next_time_of_day_occurrence_in_unix: vi.fn(
            original.get_next_time_of_day_occurrence_in_unix,
        ),
    };
});

afterEach(() => void vi.resetAllMocks());

const NOON = Date.UTC(2026, 5, 21, 12) / 1e3;

test("with the location from a timezone that has none, the night is unknown for the location", () => {
    const daylight = new Daylight_computer({
        time: NOON,
        timezone: "UTC", // Has no location
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: null,
        manual_sunset: null,
    });
    expect({ is_night: daylight.is_night, failure: daylight.failure }).toEqual({
        is_night: null,
        failure: "unknown_location",
    });
});

test("with the location from a timezone that has none and both twilights set manually, the night is known", () => {
    const daylight = new Daylight_computer({
        time: NOON,
        timezone: "UTC", // Has no location
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect({ is_night: daylight.is_night, failure: daylight.failure }).toEqual({
        is_night: false,
        failure: null,
    });
});

// Documents the current behavior, not a requirement
test("with the location from a timezone that has none and only the sunset set manually, the night is unknown for the location", () => {
    const daylight = new Daylight_computer({
        time: NOON,
        timezone: "UTC", // Has no location
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: null,
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect({ is_night: daylight.is_night, failure: daylight.failure }).toEqual({
        is_night: null,
        failure: "unknown_location",
    });
});

test("when no twilights are found for the location, the night is unknown for the twilights", () => {
    vi.mocked(compute_next_twilights).mockReturnValue(null);
    const daylight = new Daylight_computer({
        time: NOON,
        timezone: "UTC",
        manual_location: { latitude: 0, longitude: 0 },
        auto_twilights_level: "Half",
        manual_sunrise: null,
        manual_sunset: null,
    });
    expect({ is_night: daylight.is_night, failure: daylight.failure }).toEqual({
        is_night: null,
        failure: "no_twilights",
    });
});

test("when the manual twilights cannot be placed in the timezone, the night is unknown for the timezone", () => {
    vi.mocked(get_next_time_of_day_occurrence_in_unix).mockReturnValue(null);
    const daylight = new Daylight_computer({
        time: NOON,
        timezone: "UTC",
        manual_location: { latitude: 0, longitude: 0 },
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect({ is_night: daylight.is_night, failure: daylight.failure }).toEqual({
        is_night: null,
        failure: "unknown_timezone",
    });
});
