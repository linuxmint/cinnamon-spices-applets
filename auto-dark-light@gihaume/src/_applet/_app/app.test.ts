import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { Daylight_computer } from "./_core/daylight_computer.js";
import { App } from "./app.js";

const wall_clock_subscribers = vi.hoisted(() => new Set<() => void>());

vi.mock(import("@platform/wall_clock.js"), () => ({
    get: () => Date.now() / 1e3,
    subscribe: callback => {
        wall_clock_subscribers.add(callback);
        return () => void wall_clock_subscribers.delete(callback);
    },
}));

vi.mock(import("@platform/timeout.js"), () => ({
    set: (callback, delay) =>
        Number(
            setTimeout(
                callback,
                // Whole seconds below 2^31 ms, as longer delays would fire after 1 ms; an early call is re-armed by `schedule_ticks`
                Math.min(delay, Math.floor((2 ** 31 - 1) / 1e3)) * 1e3,
            ),
        ),
    clear: id => void clearTimeout(id),
}));

const system_timezone_mock = vi.hoisted(() => ({
    timezone: "UTC",
    subscribers: new Set<(timezone: string) => void>(),
}));

vi.mock(import("@platform/system_timezone.js"), () => ({
    get: () => system_timezone_mock.timezone,
    subscribe: callback => {
        system_timezone_mock.subscribers.add(callback);
        return () => void system_timezone_mock.subscribers.delete(callback);
    },
}));

beforeEach(() => {
    vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
    });
    system_timezone_mock.timezone = "UTC";
});

afterEach(() => void vi.useRealTimers());

test("in auto, the appearance is set to the night at creation", () => {
    vi.setSystemTime(new Date("2026-06-21T23:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect(app.is_appearance_dark).toBe(true);

    app.dispose();
});

test("in auto, the appearance switches to dark at sunset, then to light at sunrise", () => {
    vi.setSystemTime(new Date("2026-06-21T17:59:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect(app.is_appearance_dark).toBe(false);

    vi.advanceTimersByTime(60e3); // 18:00
    expect(app.is_appearance_dark).toBe(true);

    vi.advanceTimersByTime(12 * 3600e3); // 06:00
    expect(app.is_appearance_dark).toBe(false);

    app.dispose();
});

test("switching to auto sets the appearance to the night", () => {
    vi.setSystemTime(new Date("2026-06-21T23:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: false,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect(app.is_appearance_dark).toBe(false);

    app.is_appearance_auto = true;
    expect(app.is_appearance_dark).toBe(true);

    app.dispose();
});

test("in auto, an appearance set against the night stays until the next twilight", () => {
    vi.setSystemTime(new Date("2026-06-21T12:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    app.is_appearance_dark = true;

    vi.advanceTimersByTime(6 * 3600e3 - 1e3); // 17:59:59
    expect({
        is_appearance_dark: app.is_appearance_dark,
        is_appearance_unsynced: app.is_appearance_unsynced,
    }).toEqual({ is_appearance_dark: true, is_appearance_unsynced: true });

    vi.advanceTimersByTime(1e3); // 18:00
    expect({
        is_appearance_dark: app.is_appearance_dark,
        is_appearance_unsynced: app.is_appearance_unsynced,
    }).toEqual({ is_appearance_dark: true, is_appearance_unsynced: false });

    app.dispose();
});

test("in auto, setting the sunset before the current time switches to dark immediately", () => {
    vi.setSystemTime(new Date("2026-06-21T12:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect(app.is_appearance_dark).toBe(false);

    app.manual_sunset = { hour: 11, minute: 0, second: 0 };
    expect(app.is_appearance_dark).toBe(true);

    app.dispose();
});

test("in manual, the appearance stays at a twilight", () => {
    vi.setSystemTime(new Date("2026-06-21T17:59:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: false,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });

    vi.advanceTimersByTime(60e3); // 18:00
    expect(app.is_appearance_dark).toBe(false);

    app.dispose();
});

test("in manual, all outputs are `null`", () => {
    vi.setSystemTime(new Date("2026-06-21T12:00:00Z"));
    system_timezone_mock.timezone = "Europe/Paris"; // Has a location, so all outputs would be known in auto
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: false,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: null,
        manual_sunset: null,
    });
    expect({
        is_appearance_unsynced: app.is_appearance_unsynced,
        auto_location: app.auto_location,
        auto_sunrise: app.auto_sunrise,
        auto_sunset: app.auto_sunset,
        next_update: app.next_update,
        failure: app.failure,
    }).toEqual({
        is_appearance_unsynced: null,
        auto_location: null,
        auto_sunrise: null,
        auto_sunset: null,
        next_update: null,
        failure: null,
    });

    app.dispose();
});

test("in auto, with the location from a timezone that has none, the appearance stays and the failure is `unknown_location`", () => {
    vi.setSystemTime(new Date("2026-06-21T23:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: null,
        manual_sunset: null,
    }); // The mocked system timezone, 'UTC', has no location
    expect({
        is_appearance_dark: app.is_appearance_dark,
        failure: app.failure,
    }).toEqual({ is_appearance_dark: false, failure: "unknown_location" });

    app.dispose();
});

test("in auto, with both twilights set manually and an unknown timezone, the appearance stays and the failure is `unknown_timezone`", () => {
    vi.setSystemTime(new Date("2026-06-21T23:00:00Z"));
    system_timezone_mock.timezone = "Not/A_zone";
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect({
        is_appearance_dark: app.is_appearance_dark,
        failure: app.failure,
    }).toEqual({ is_appearance_dark: false, failure: "unknown_timezone" });

    app.dispose();
});

// Documents the current behavior, not a requirement
test("in auto, with the location set manually and an unknown timezone, the appearance follows the night but the twilight times are `null`", () => {
    vi.setSystemTime(new Date("2026-06-21T23:00:00Z"));
    system_timezone_mock.timezone = "Not/A_zone";
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: { latitude: 0, longitude: 0 },
        auto_twilights_level: "Half",
        manual_sunrise: null,
        manual_sunset: null,
    });
    expect({
        is_appearance_dark: app.is_appearance_dark,
        failure: app.failure,
        auto_sunrise: app.auto_sunrise,
        auto_sunset: app.auto_sunset,
        next_update: app.next_update,
    }).toEqual({
        is_appearance_dark: true,
        failure: null,
        auto_sunrise: null,
        auto_sunset: null,
        next_update: null,
    });

    app.dispose();
});

test("in auto, a wall clock jump past the sunset switches to dark immediately", () => {
    vi.setSystemTime(new Date("2026-06-21T12:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect(app.is_appearance_dark).toBe(false);

    vi.setSystemTime(new Date("2026-06-21T19:00:00Z")); // Fires no timer
    for (const callback of wall_clock_subscribers) callback();
    expect(app.is_appearance_dark).toBe(true);

    app.dispose();
});

test("in auto, a timezone change to one where it is night switches to dark immediately", () => {
    vi.setSystemTime(new Date("2026-06-21T17:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 18, minute: 0, second: 0 },
    });
    expect(app.is_appearance_dark).toBe(false);

    system_timezone_mock.timezone = "Europe/Paris"; // 19:00 local in summer
    for (const callback of system_timezone_mock.subscribers)
        callback("Europe/Paris");
    expect(app.is_appearance_dark).toBe(true);

    app.dispose();
});

// Documents the current behavior, not a requirement
test("in auto, with the sunrise and the sunset set manually to the same time, the appearance stays light and the failure is `null`", () => {
    vi.setSystemTime(new Date("2026-06-21T23:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: null,
        auto_twilights_level: "Half",
        manual_sunrise: { hour: 6, minute: 0, second: 0 },
        manual_sunset: { hour: 6, minute: 0, second: 0 },
    });

    vi.advanceTimersByTime(24 * 3600e3);
    expect({
        is_appearance_dark: app.is_appearance_dark,
        failure: app.failure,
    }).toEqual({ is_appearance_dark: false, failure: null });

    app.dispose();
});

// Documents the current behavior, not a requirement
test("in auto, an appearance set against the night is reset when the night becomes unknown then known again", () => {
    vi.setSystemTime(new Date("2026-06-21T12:00:00Z"));
    const app = new App({
        is_appearance_dark: false,
        is_appearance_auto: true,
        manual_location: { latitude: 0, longitude: 0 },
        auto_twilights_level: "Half",
        manual_sunrise: null,
        manual_sunset: null,
    });
    app.is_appearance_dark = true;

    app.manual_location = null; // The mocked system timezone, 'UTC', has no location
    app.manual_location = { latitude: 0, longitude: 0 };
    expect(app.is_appearance_dark).toBe(false);

    app.dispose();
});

test.for([
    { place: "the equator", latitude: 0 },
    { place: "Paris", latitude: 48.9 },
    { place: "Svalbard", latitude: 78 }, // Polar day and night
])(
    "in auto, over a year at $place, the appearance switches at each twilight",
    ({ latitude }) => {
        const start = Date.UTC(2026, 0, 1) / 1e3;
        const end = start + 365 * 24 * 3600;
        const location = { latitude, longitude: 0 };

        // Twilights and nights from the core alone, without App's time driving
        const oracle_inputs = {
            time: start,
            timezone: "UTC",
            manual_location: location,
            auto_twilights_level: "Half" as const,
            manual_sunrise: null,
            manual_sunset: null,
        };
        const oracle = new Daylight_computer(oracle_inputs);
        const twilights: number[] = [];
        const expected: (boolean | null)[] = [];
        for (
            let twilight = oracle.next_twilight;
            twilight !== null && twilight < end;
            twilight = oracle.next_twilight
        ) {
            twilights.push(twilight);
            oracle_inputs.time = twilight - 1;
            expected.push(oracle.is_night);
            oracle_inputs.time = twilight;
            expected.push(oracle.is_night);
        }

        vi.setSystemTime(start * 1e3);
        const app = new App({
            is_appearance_dark: false,
            is_appearance_auto: true,
            manual_location: location,
            auto_twilights_level: "Half",
            manual_sunrise: null,
            manual_sunset: null,
        });
        const observed: boolean[] = [];
        for (const twilight of twilights) {
            vi.advanceTimersByTime((twilight - 1) * 1e3 - Date.now());
            observed.push(app.is_appearance_dark);
            vi.advanceTimersByTime(1e3);
            observed.push(app.is_appearance_dark);
        }
        expect(observed).toEqual(expected);

        app.dispose();
    },
);
