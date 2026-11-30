import { compute_next_twilights } from "./_twilights_computing.js";
import * as datetime from "./_datetime.js";
import { find_location } from "../../../_platform/timezone_location/timezone_location.js";
export class Daylight_computer {
    inputs;
    /** @param inputs - Also controllable via `this.inputs` afterwards */
    constructor(inputs) {
        this.inputs = inputs;
    }
    /** `null` if the timezone has no known location */
    get auto_location() {
        return find_location(this.inputs.timezone);
    }
    /** `null` if neither set manually nor known from the timezone */
    get location() {
        return this.inputs.manual_location ?? this.auto_location;
    }
    /** `null` if it cannot be computed */
    get location_twilights() {
        if (this.location === null) return null;
        return compute_next_twilights(
            this.inputs.time,
            this.location,
            this.inputs.auto_twilights_level,
        );
    }
    /** Unix timestamp in seconds (s), `null` if it cannot be computed */
    get sunrise() {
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
    get sunset() {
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
    get next_twilight() {
        if (this.sunrise === null || this.sunset === null) return null;
        return Math.min(this.sunrise, this.sunset);
    }
    /** `false` if sunrise and sunset are equal, `null` if it cannot be computed */
    get is_night() {
        if (this.sunrise === null || this.sunset === null) return null;
        return this.sunrise < this.sunset;
    }
    /** Why the computation failed, `null` if successful */
    get failure() {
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
