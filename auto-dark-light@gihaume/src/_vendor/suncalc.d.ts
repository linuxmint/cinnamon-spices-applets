// suncalc v2.1.4, automatically derived from NPM package by Rollup
/*
Copyright (c) 2026, Volodymyr Agafonkin
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are
permitted provided that the following conditions are met:

   1. Redistributions of source code must retain the above copyright notice, this list of
      conditions and the following disclaimer.

   2. Redistributions in binary form must reproduce the above copyright notice, this list
      of conditions and the following disclaimer in the documentation and/or other materials
      provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
*/

/** Built-in sun-time names (each may be `null` at high latitudes when the event doesn't occur). */
type SunTimeName =
    | "sunrise"
    | "sunset"
    | "sunriseEnd"
    | "sunsetStart"
    | "dawn"
    | "dusk"
    | "nauticalDawn"
    | "nauticalDusk"
    | "nightEnd"
    | "night"
    | "goldenHourEnd"
    | "goldenHour";

type SunTimes = Record<SunTimeName, Date | null> & {
    /** Local solar noon (Sun's highest point). */
    solarNoon: Date;
    /** Local solar midnight (Sun's lowest point). */
    nadir: Date;
    /** Set when the Sun stays above the rise/set altitude all day (polar day). */
    alwaysUp?: boolean;
    /** Set when the Sun stays below the rise/set altitude all day (polar night). */
    alwaysDown?: boolean;
    /** Custom times added via `addTime`. */
    [custom: string]: Date | boolean | null | undefined;
};

/**
 * Sun times at the given latitude/longitude and optional observer height in meters, for the local
 * solar day containing `date`, or for its civil day when the zone's `utcOffset` (minutes, positive
 * east of UTC) is given.
 */
declare function getTimes(
    date: Date,
    lat: number,
    lng: number,
    height?: number,
    utcOffset?: number,
): SunTimes;

export { getTimes };
export type { SunTimeName };
