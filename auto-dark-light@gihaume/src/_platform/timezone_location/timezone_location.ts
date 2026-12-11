import { database } from "./_database.js";

export type Geo_location = {
    /** In degrees North (°N) in range [-80, 80] */ latitude: number;
    /** In degrees East (°E) in range [-180, 180] */ longitude: number;
};

/**
 * @param timezone - IANA canonical zone, as listed in the system's `zone.tab` (aliases such as `UTC` are not).
 * @returns `null` if the timezone is empty or not found in the database.
 */
export function find_location(timezone: string): Geo_location | null {
    const entry = database[timezone];
    if (entry === undefined) return null;
    const [latitude, longitude] = entry;
    return { latitude, longitude };
}
