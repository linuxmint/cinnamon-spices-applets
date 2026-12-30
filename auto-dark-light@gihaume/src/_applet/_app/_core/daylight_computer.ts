import {
    compute_next_twilights,
    type Twilights,
    type TWILIGHTS_LEVELS,
} from "./_twilights_computing.js";
import * as datetime from "./_datetime.js";
import type { Clock_time } from "@platform/datetime.js";
import {
    find_location,
    type Geo_location,
} from "@platform/timezone_location/timezone_location.js";

export class Daylight_computer {
    readonly inputs: {
        timezone: string;
        /** `null` for auto */
        manual_location: Geo_location | null;
        /** Unix timestamp in seconds (s) */
        time: number;
        auto_twilights_level: keyof typeof TWILIGHTS_LEVELS;
        /** `null` for auto */
        manual_sunrise: Clock_time | null;
        /** `null` for auto */
        manual_sunset: Clock_time | null;
    };

    /** @param inputs - Also controllable via `this.inputs` afterwards */
    constructor(inputs: Daylight_computer["inputs"]) {
        this.inputs = inputs;
    }

    /** `null` if the timezone has no known location */
    get auto_location(): Geo_location | null {
        return find_location(this.inputs.timezone);
    }

    /** `null` if neither set manually nor known from the timezone */
    get location(): Geo_location | null {
        return this.inputs.manual_location ?? this.auto_location;
    }

    /** `null` if it cannot be computed */
    get location_twilights(): Twilights | null {
        if (this.location === null) return null;
        return compute_next_twilights(
            this.inputs.time,
            this.location,
            this.inputs.auto_twilights_level,
        );
    }

    /** Unix timestamp in seconds (s), `null` if it cannot be computed */
    get sunrise(): number | null {
        const { manual_sunrise, time, timezone } = this.inputs;
        return manual_sunrise === null
            ? (this.location_twilights?.sunrise ?? null)
            : datetime.get_next_time_of_day_occurrence_in_unix(
                  manual_sunrise,
                  time,
                  timezone,
              );
    }
    /** Unix timestamp in seconds (s), `null` if it cannot be computed */
    get sunset(): number | null {
        const { manual_sunset, time, timezone } = this.inputs;
        return manual_sunset === null
            ? (this.location_twilights?.sunset ?? null)
            : datetime.get_next_time_of_day_occurrence_in_unix(
                  manual_sunset,
                  time,
                  timezone,
              );
    }

    /** Unix timestamp in seconds (s), `null` if it cannot be computed */
    get next_twilight(): number | null {
        if (this.sunrise === null || this.sunset === null) return null;
        return Math.min(this.sunrise, this.sunset);
    }

    /** `false` if sunrise and sunset are equal, `null` if it cannot be computed */
    get is_night(): boolean | null {
        if (this.sunrise === null || this.sunset === null) return null;
        return this.sunrise < this.sunset;
    }

    /** Why the computation failed, `null` if successful */
    get failure():
        null | "unknown_location" | "no_twilights" | "unknown_timezone" {
        if (
            this.inputs.manual_sunrise === null
            || this.inputs.manual_sunset === null
        ) {
            if (this.location === null) return "unknown_location";
            if (this.location_twilights === null) return "no_twilights";
        }
        if (this.inputs.manual_sunrise !== null) {
            if (this.sunrise === null) return "unknown_timezone";
        }
        if (this.inputs.manual_sunset !== null) {
            if (this.sunset === null) return "unknown_timezone";
        }
        return null;
    }
}
