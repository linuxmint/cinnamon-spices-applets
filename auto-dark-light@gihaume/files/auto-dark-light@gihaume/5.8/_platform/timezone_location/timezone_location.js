import { database } from "./_database.js";
/**
 * @param timezone - IANA canonical zone, as listed in the system's `zone.tab` (aliases such as `UTC` are not).
 * @returns `null` if the timezone is empty or not found in the database.
 */
export function find_location(timezone) {
    const entry = database[timezone];
    if (entry === undefined) return null;
    const [latitude, longitude] = entry;
    return { latitude, longitude };
}
