/*
 * Enhanced Night Light
 * Copyright 2026 Michael Freeman (mfreeman72)
 *
 * This file is part of Enhanced Night Light, a fork of QRedshift
 * (https://github.com/raphaelquintao/QRedshiftCinnamon,
 * Copyright 2019 Raphael Quintão, Apache License 2.0).
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Schedule and solar calculation helpers for Enhanced Night Light.
//
// The sunrise/sunset equations use the public-domain NOAA Solar Calculator
// formulas from https://gml.noaa.gov/grad/solcalc/calcdetails.html.
// Keeping the same equations makes the automatic schedule match Cinnamon
// Night Light.

function lerp(if_t_zero, if_t_one, t) {
    return (if_t_zero + (if_t_one - if_t_zero) * t);
}

function clampTemperature(temp) {
    temp = Math.round(Number(temp));
    if (!isFinite(temp)) return 6500;
    return Math.max(1000, Math.min(10000, temp));
}

function fracToHMS(frac) {
    if (!isFinite(frac)) return { h: 0, m: 0, s: 0 };
    let f = Number(frac) % 24;
    if (f < 0) f += 24;
    let totalMinutes = Math.round(f * 60) % 1440;
    let h = Math.floor(totalMinutes / 60);
    let m = totalMinutes % 60;
    return { h: h, m: m, s: 0 };
}

/**
 * Calculate local sunrise and sunset as fractional hours for the day of `date`.
 * Returns null for invalid coordinates or when the sun does not rise/set
 * (polar day or polar night).
 */
function getSunriseSunset(date, latitude, longitude) {
    if (!(date instanceof Date) || !isFinite(date.getTime())) return null;
    const lat = Number(latitude);
    const lon = Number(longitude);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    if (lat > 90 || lat < -90 || lon > 180 || lon < -180) return null;

    const toRadians = (degrees) => degrees * Math.PI / 180;
    const toDegrees = (radians) => radians * 180 / Math.PI;
    const sinDeg = (degrees) => Math.sin(toRadians(degrees));
    const cosDeg = (degrees) => Math.cos(toRadians(degrees));
    const tanDeg = (degrees) => Math.tan(toRadians(degrees));
    const wrap360 = (degrees) => ((degrees % 360) + 360) % 360;

    // NOAA's solar calculator uses an Excel-style day number and a Julian day.
    // Timezone offset is in hours; east of UTC is positive.
    const zoneHours = -date.getTimezoneOffset() / 60;
    const daysSince1900 = (date.getTime() - Date.UTC(1900, 0, 1)) / 86400000;
    const julianDay = daysSince1900 + 2 + 2415018.5 - zoneHours / 24;
    const julianCentury = (julianDay - 2451545) / 36525;

    const meanLongitude = wrap360(280.46646 + julianCentury *
        (36000.76983 + julianCentury * 0.0003032));
    const meanAnomaly = 357.52911 + julianCentury *
        (35999.05029 - 0.0001537 * julianCentury);
    const eccentricity = 0.016708634 - julianCentury *
        (0.000042037 + 0.0000001267 * julianCentury);

    const equationOfCenter = sinDeg(meanAnomaly) *
        (1.914602 - julianCentury * (0.004817 + 0.000014 * julianCentury)) +
        sinDeg(2 * meanAnomaly) * (0.019993 - 0.000101 * julianCentury) +
        sinDeg(3 * meanAnomaly) * 0.000289;
    const trueLongitude = meanLongitude + equationOfCenter;
    const apparentLongitude = trueLongitude - 0.00569 -
        0.00478 * sinDeg(125.04 - 1934.136 * julianCentury);

    const meanObliquity = 23 + (26 + (21.448 - julianCentury *
        (46.815 + julianCentury * (0.00059 - julianCentury * 0.001813))) / 60) / 60;
    const correctedObliquity = meanObliquity + 0.00256 *
        cosDeg(125.04 - 1934.136 * julianCentury);
    const declination = toDegrees(Math.asin(
        sinDeg(correctedObliquity) * sinDeg(apparentLongitude)));

    const y = tanDeg(correctedObliquity / 2);
    const ySquared = y * y;
    const equationOfTime = 4 * toDegrees(
        ySquared * sinDeg(2 * meanLongitude) -
        2 * eccentricity * sinDeg(meanAnomaly) +
        4 * eccentricity * ySquared * sinDeg(meanAnomaly) * cosDeg(2 * meanLongitude) -
        0.5 * ySquared * ySquared * sinDeg(4 * meanLongitude) -
        1.25 * eccentricity * eccentricity * sinDeg(2 * meanAnomaly));

    const altitude = 90.833;
    const hourAngleCos = cosDeg(altitude) /
        (cosDeg(lat) * cosDeg(declination)) -
        tanDeg(lat) * tanDeg(declination);
    if (!isFinite(hourAngleCos) || hourAngleCos < -1 || hourAngleCos > 1) return null;

    const hourAngle = toDegrees(Math.acos(hourAngleCos));
    const solarNoonMinutes = 720 - 4 * lon - equationOfTime + zoneHours * 60;
    const sunrise = (solarNoonMinutes - 4 * hourAngle) / 60;
    const sunset = (solarNoonMinutes + 4 * hourAngle) / 60;
    if (!isFinite(sunrise) || !isFinite(sunset)) return null;
    return { sunrise: sunrise, sunset: sunset };
}

/**
 * Emulate QRedshift's period check.
 * start and end are { h, m, s } objects for today.
 * Returns { period, is_night, percent } with period one of:
 *   'day', 'night', 'transition_to_day', 'transition_to_night'
 */
function checkPeriod(now, start, end, transitionDuration, smoothTransition) {
    const year = now.getFullYear();
    const month = now.getMonth();
    const day = now.getDate();
    const date_s = new Date(year, month, day, start.h || 0, start.m || 0, start.s || 0, 0);
    const date_e = new Date(year, month, day, end.h || 0, end.m || 0, end.s || 0, 0);
    const durationMs = Math.max(0, Number(transitionDuration) || 0) * 60000;
    const date_st = new Date(date_s.getTime() + durationMs);
    const date_et = new Date(date_e.getTime() + durationMs);

    let night;
    if (date_s <= date_e) {
        night = now >= date_s && now <= date_e;
    } else if (date_s > date_e && now >= date_s) {
        night = true;
    } else {
        night = now < date_e;
    }

    let percent = 0;
    let period;
    if (smoothTransition) {
        let reference = night ? date_s : date_e;
        let fraction = durationMs > 0 ?
            (now.getTime() - reference.getTime()) / durationMs : (night ? 0 : 1);
        percent = 1 - fraction;
        if (percent > 1.0 || percent < 0) percent = 0;

        if (night) {
            period = (percent > 0 && percent < 1) ? 'transition_to_night' : 'night';
        } else {
            period = (percent > 0 && percent < 1) ? 'transition_to_day' : 'day';
        }
    } else {
        period = night ? 'night' : 'day';
    }

    return { period: period, is_night: night, percent: percent };
}

/**
 * Compute the target color temperature for a given time.
 * opts: { enabledNight, dayTemp, nightTemp, smoothTransition, transitionDuration }
 */
function getTargetTemperature(now, opts, start, end) {
    const dayTemp = clampTemperature(opts.dayTemp);
    const nightTemp = clampTemperature(opts.nightTemp);
    if (!opts.enabledNight) {
        return { temperature: dayTemp, is_night: false, period: 'always', percent: 0 };
    }

    const prd = checkPeriod(now, start, end, opts.transitionDuration, opts.smoothTransition);
    let temperature;
    if (opts.smoothTransition) {
        temperature = prd.is_night ?
            lerp(nightTemp, dayTemp, prd.percent) :
            lerp(dayTemp, nightTemp, prd.percent);
    } else {
        temperature = prd.is_night ? nightTemp : dayTemp;
    }
    temperature = clampTemperature(temperature);
    return {
        temperature: temperature,
        is_night: prd.is_night,
        period: prd.period,
        percent: prd.percent
    };
}

module.exports = {
    lerp: lerp,
    clampTemperature: clampTemperature,
    fracToHMS: fracToHMS,
    getSunriseSunset: getSunriseSunset,
    checkPeriod: checkPeriod,
    getTargetTemperature: getTargetTemperature
};
