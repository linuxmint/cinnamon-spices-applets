// @ts-nocheck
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

// shortcuts for easier to read formulas
const { PI, sin, cos, asin, atan2: atan, acos, sqrt, abs, round, floor } = Math;
const rad = PI / 180;

// date/time constants and conversions

const dayMs = 1000 * 60 * 60 * 24;
const J1970 = 2440588;
const J2000 = 2451545;

function fromJulian(j) {
    return new Date((j + 0.5 - J1970) * dayMs);
}
function toDays(date) {
    return date.valueOf() / dayMs - 0.5 + J1970 - J2000;
}

// ΔT = TT − UT in seconds (Espenak & Meeus polynomial fits, good ~1900–2150). The Meeus position
// series are defined in Terrestrial Time, but SunCalc's input Dates are UT — so the position math
// runs on days-since-J2000 shifted by deltaT, while sidereal time stays on UT. ~69 s today;
// negligible for the Sun (<0.001°), real for the Moon. d only needs ~month accuracy here (ΔT
// changes <1 s/yr), so the decimal year is derived arithmetically from d rather than from the Date.
function deltaT(d) {
    const y = 2000 + d / 365.2425;
    let t;
    if (y < 1920) {
        t = y - 1900;
        return (
            -2.79
            + t * (1.494119 + t * (-0.0598939 + t * (0.0061966 - t * 0.000197)))
        );
    }
    if (y < 1941) {
        t = y - 1920;
        return 21.2 + t * (0.84493 + t * (-0.0761 + t * 0.0020936));
    }
    if (y < 1961) {
        t = y - 1950;
        return 29.07 + t * (0.407 + t * (-1 / 233 + t / 2547));
    }
    if (y < 1986) {
        t = y - 1975;
        return 45.45 + t * (1.067 + t * (-1 / 260 - t / 718));
    }
    if (y < 2005) {
        t = y - 2000;
        return (
            63.86
            + t
                * (0.3345
                    + t
                        * (-0.060374
                            + t
                                * (0.0017275
                                    + t * (0.000651814 + t * 0.00002373599))))
        );
    }
    if (y < 2050) {
        t = y - 2000;
        return 62.92 + t * (0.32217 + t * 0.005589);
    }
    t = (y - 1820) / 100;
    return -20 + 32 * t * t - 0.5628 * (2150 - y);
}
function toDaysTT(d) {
    return d + deltaT(d) / 86400;
}
function altitude(H, phi, dec) {
    return asin(sin(phi) * sin(dec) + cos(phi) * cos(dec) * cos(H));
}

// Greenwich mean sidereal time, formula 12.4 of Meeus (linear term; sub-arcsec T^2/T^3 dropped)
function siderealTime(d, lw) {
    return rad * (280.46061837 + 360.98564736629 * d) - lw;
}

// general sun calculations

// Sun's apparent equatorial coordinates, Meeus ch. 25. d = days since J2000 (TT); t = Julian centuries.
function sunCoords(d) {
    const t = d / 36525;
    const L0 = rad * (280.46646 + t * (36000.76983 + t * 0.0003032)); // 25.2 geometric mean longitude
    const M = rad * (357.52911 + t * (35999.05029 - t * 0.0001537)); // 25.3 mean anomaly
    const sinM = sin(M);
    const cosM = cos(M);
    const C =
        rad
        * ((1.914602 - t * (0.004817 + t * 0.000014)) * sinM // equation of center
            + (0.019993 - 0.000101 * t) * 2 * sinM * cosM
            + 0.000289 * sinM * (3 - 4 * sinM * sinM));
    const Om = rad * (125.04 - 1934.136 * t); // longitude of the ascending node
    const L = L0 + C - rad * (0.00569 + 0.00478 * sin(Om)); // apparent longitude (nutation + aberration)
    // 22.2 mean obliquity + 25.8 correction for apparent position
    const e =
        rad * (23.439291 - t * (0.0130042 + t * (0.00000016 - t * 0.000000504)))
        + rad * 0.00256 * cos(Om);

    return {
        ra: atan(cos(e) * sin(L), cos(L)), // 25.6
        dec: asin(sin(e) * sin(L)), // 25.7
        lon: L,
    };
}

// sun times configuration (angle, morning name, evening name)
const times = [
    [-0.833, "sunrise", "sunset"],
    [-0.3, "sunriseEnd", "sunsetStart"],
    [-6, "dawn", "dusk"],
    [-12, "nauticalDawn", "nauticalDusk"],
    [-18, "nightEnd", "night"],
    [6, "goldenHourEnd", "goldenHour"],
];

// calculations for sun times — Meeus ch.15 (rising, transit, setting), solving the Sun's
// local hour angle directly off the same apparent coordinates (sunCoords) and sidereal time
// used by getPosition. Day offsets d are in UT days since J2000; the position series run on TT.

const J0 = 0.0009;

function observerAngle(height) {
    return (-2.076 * sqrt(height)) / 60;
}

// wrap an angle to (-PI, PI]
function wrapPi(a) {
    return a - 2 * PI * round(a / (2 * PI));
}

// refines a transit time so the Sun's local hour angle is zero (Meeus 15.2; dH/dd ~= 2*PI/day,
// the sidereal excess and the Sun's own motion cancelling to one solar day).
function solarTransit(dt, lw) {
    for (let i = 0; i < 3; i++) {
        const H = wrapPi(siderealTime(dt, lw) - sunCoords(toDaysTT(dt)).ra);
        dt -= H / (2 * PI);
    }
    return dt;
}

// time the Sun reaches altitude h0 within the half day [a, b] between transit and nadir, given the
// sine of its altitude at both ends; NaN if it doesn't cross h0 there (altitude is monotonic over the
// half day, so a sign change means exactly one crossing). Seeds from the hour angle at transit
// declination, then Newton on sin(h) kept inside a shrinking bracket, bisecting whenever a step leaves
// it or fails to halve the previous step (as in rtsafe) — on near-grazing days the slope is tiny, so
// plain Newton steps land days away or ping-pong inside the bracket, barely shrinking it.
function getSetJ(h0, a, b, sa, sb, dt, lw, phi, decT) {
    const s0 = sin(h0);
    const rising = sa < sb;
    if (!((sa - s0) * (sb - s0) <= 0)) return NaN; // stays above / below h0 all half day, or NaN input

    const cosH0 = (s0 - sin(phi) * sin(decT)) / (cos(phi) * cos(decT));
    const H0 = cosH0 <= -1 ? PI : cosH0 >= 1 ? 0 : acos(cosH0);
    let d = dt + (rising ? -H0 : H0) / (2 * PI);
    let dx = b - a;

    for (;;) {
        const c = sunCoords(toDaysTT(d));
        const H = siderealTime(d, lw) - c.ra;
        const k = cos(phi) * cos(c.dec);
        const f = sin(phi) * sin(c.dec) + k * cos(H) - s0;
        if (f < 0 === rising) a = d;
        else b = d;

        const step = f / (2 * PI * k * sin(H));
        if (d + step > a && d + step < b && abs(step) <= abs(dx) / 2) {
            dx = step;
            d += step;
            if (abs(step) < 1e-5) return d; // ~1 s step, so quadratic convergence leaves ~µs error
        } else {
            dx = (b - a) / 2;
            d = a + dx;
            if (b - a < 1e-8) return d;
        }
    }
}

// start of the civil day containing date in a zone utcOffset minutes ahead of UTC, as a ms timestamp
function civilMidnight(date, utcOffset) {
    const offMs = utcOffset * 60000;
    return floor((date.valueOf() + offMs) / dayMs) * dayMs - offMs;
}

// solar transit (days since J2000) anchoring the day shared by getTimes and getMoonTimes: the one
// nearest the instant (the solar day containing it), or nearest civil noon when an offset is given
function solarDayTransit(date, lw, utcOffset) {
    const anchor =
        utcOffset === undefined
            ? date.valueOf()
            : civilMidnight(date, utcOffset) + dayMs / 2;
    const lon = J0 + lw / (2 * PI);
    return solarTransit(round(toDays(anchor) - lon) + lon, lw);
}

// calculates sun times for a given date, latitude/longitude, and, optionally, the observer height
// (in meters) relative to the horizon and the UTC offset (in minutes) of the observer's time zone

function getTimes(date, lat, lng, height = 0, utcOffset) {
    const lw = rad * -lng;
    const phi = rad * lat;
    const dh = observerAngle(height);
    const dt = solarDayTransit(date, lw, utcOffset);
    const dec = sunCoords(toDaysTT(dt)).dec; // declination at transit, shared by every rise/set solve

    // sine of the Sun's altitude at transit and at the nadirs either side (H = 0 and π), bracketing
    // every rise and set; the nadirs use their own declination, which matters on regime-boundary days
    const sNoon = cos(phi - dec);
    const sNadir1 = -cos(phi + sunCoords(toDaysTT(dt - 0.5)).dec);
    const sNadir2 = -cos(phi + sunCoords(toDaysTT(dt + 0.5)).dec);

    // the window is the solar day [dt - 0.5, dt + 0.5), or with an offset the civil day, which is just as
    // long but shifted by up to half a day: it then also takes in the evening of the previous solar day
    // or the morning of the next one, where events cut off from this solar day are looked up instead
    const start =
        utcOffset === undefined
            ? dt - 0.5
            : toDays(civilMidnight(date, utcOffset));
    const end = start + 1;
    const prev = start < dt - 0.5;
    const next = end > dt + 0.5;
    const dt2 = prev
        ? solarTransit(dt - 1, lw)
        : next
          ? solarTransit(dt + 1, lw)
          : dt;
    const dec2 = dt2 === dt ? dec : sunCoords(toDaysTT(dt2)).dec;
    const sNoon2 = cos(phi - dec2);

    // solar days run up to ~30 s longer than 24 h, so a civil day can miss a nadir by seconds; keep
    // this solar day's one then
    const result = {
        solarNoon: fromJulian(dt + J2000),
        nadir: fromJulian((next && dt2 - 0.5 < end ? dt2 : dt) - 0.5 + J2000),
    };

    for (const [angle, riseName, setName] of times) {
        const h0 = (angle + dh) * rad;
        let jrise = getSetJ(h0, dt - 0.5, dt, sNadir1, sNoon, dt, lw, phi, dec);
        let jset = getSetJ(h0, dt, dt + 0.5, sNoon, sNadir2, dt, lw, phi, dec);
        if (next && !(jrise >= start))
            jrise = getSetJ(
                h0,
                dt + 0.5,
                dt2,
                sNadir2,
                sNoon2,
                dt2,
                lw,
                phi,
                dec2,
            );
        if (prev && !(jset < end))
            jset = getSetJ(
                h0,
                dt2,
                dt - 0.5,
                sNoon2,
                sNadir1,
                dt2,
                lw,
                phi,
                dec2,
            );

        // NaN (the Sun never reaches this altitude) or outside the window: report null, not Invalid Date
        result[riseName] =
            jrise >= start && jrise < end ? fromJulian(jrise + J2000) : null;
        result[setName] =
            jset >= start && jset < end ? fromJulian(jset + J2000) : null;
    }

    // polar day/night: when the Sun never crosses the standard rise/set altitude, flag which side it
    // stays on by comparing its altitude at solar noon (its daily maximum) against that threshold.
    if (result.sunrise === null && result.sunset === null) {
        const noonAlt = altitude(0, phi, dec);
        const riseSetAlt = (times[0][0] + dh) * rad;
        result.alwaysUp = noonAlt > riseSetAlt;
        result.alwaysDown = noonAlt <= riseSetAlt;
    }

    return result;
}

export { getTimes };
