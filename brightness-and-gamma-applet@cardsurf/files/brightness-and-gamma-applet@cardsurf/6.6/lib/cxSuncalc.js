//!/usr/bin/cjs
/**
 * Code from the suncalc.js library written by:
 *  (c) 2011-2015, Vladimir Agafonkin
 * SunCalc is a JavaScript library for calculating sun/moon position and light phases.
 * https://github.com/mourner/suncalc
*/

const Extension = imports.ui.extension;

// shortcuts for easier to read formulas

var PI   = Math.PI,
    sin  = Math.sin,
    cos  = Math.cos,
    tan  = Math.tan,
    asin = Math.asin,
    atan = Math.atan2,
    acos = Math.acos,
    rad  = PI / 180;

// sun calculations are based on http://aa.quae.nl/en/reken/zonpositie.html formulas


// date/time constants and conversions

var dayMs = 1000 * 60 * 60 * 24,
    J1970 = 2440588,
    J2000 = 2451545;
var J0 = 0.0009;

var sunCalc = class sunCalc {
    constructor () {
        // Sun times configuration (angle, morning name, evening name):
        this.times = [
            [-0.833, 'sunrise',       'sunset'      ],
            [  -0.3, 'sunriseEnd',    'sunsetStart' ],
            [    -6, 'dawn',          'dusk'        ],
            [   -12, 'nauticalDawn',  'nauticalDusk'],
            [   -18, 'nightEnd',      'night'       ],
            [     6, 'goldenHourEnd', 'goldenHour'  ]
        ]
    }

    toJulian(date) { return date.valueOf() / dayMs - 0.5 + J1970; }
    fromJulian(j)  { return new Date((j + 0.5 - J1970) * dayMs); }
    toDays(date)   { return this.toJulian(date) - J2000; }

    // General calculations for position:
    rightAscension(l, b) {
        var e = rad * 23.4397; // obliquity of the Earth
        return atan(sin(l) * cos(e) - tan(b) * sin(e), cos(l));
    }
    declination(l, b)    {
        var e = rad * 23.4397; // obliquity of the Earth
        return asin(sin(b) * cos(e) + cos(b) * sin(e) * sin(l));
    }

    azimuth(H, phi, dec)  { return atan(sin(H), cos(H) * sin(phi) - tan(dec) * cos(phi)); }
    altitude(H, phi, dec) { return asin(sin(phi) * sin(dec) + cos(phi) * cos(dec) * cos(H)); }

    siderealTime(d, lw) { return rad * (280.16 + 360.9856235 * d) - lw; }

    astroRefraction(h) {
        if (h < 0) // the following formula works for positive altitudes only.
            h = 0; // if h = -0.08901179 a div/0 would occur.

        // formula 16.4 of "Astronomical Algorithms" 2nd edition by Jean Meeus (Willmann-Bell, Richmond) 1998.
        // 1.02 / tan(h + 10.26 / (h + 5.10)) h in degrees, result in arc minutes -> converted to rad:
        return 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179));
    }

    // general sun calculations

    solarMeanAnomaly(d) { return rad * (357.5291 + 0.98560028 * d); }

    eclipticLongitude(M) {

        var C = rad * (1.9148 * sin(M) + 0.02 * sin(2 * M) + 0.0003 * sin(3 * M)), // equation of center
            P = rad * 102.9372; // perihelion of the Earth

        return M + C + P + PI;
    }

    sunCoords(d) {

        var M = this.solarMeanAnomaly(d),
            L = this.eclipticLongitude(M);

        return {
            dec: this.declination(L, 0),
            ra: this.rightAscension(L, 0)
        };
    }

    getPosition (date, lat, lng) {
        var lw  = rad * -lng,
            phi = rad * lat,
            d   = this.toDays(date),

            c  = this.sunCoords(d),
            H  = this.siderealTime(d, lw) - c.ra;

        return {
            azimuth: this.azimuth(H, phi, c.dec),
            altitude: this.altitude(H, phi, c.dec)
        };
    }

    addTime(angle, riseName, setName) {
        // Adds a custom time to the times config
        this.times.push([angle, riseName, setName]);
    }

    // calculations for sun times:
    julianCycle(d, lw) {
        return Math.round(d - J0 - lw / (2 * PI));
    }
    approxTransit(Ht, lw, n) {
        return J0 + (Ht + lw) / (2 * PI) + n;
    }
    solarTransitJ(ds, M, L) {
        return J2000 + ds + 0.0053 * sin(M) - 0.0069 * sin(2 * L);
    }
    hourAngle(h, phi, d) {
        return acos((sin(h) - sin(phi) * sin(d)) / (cos(phi) * cos(d)));
    }
    observerAngle(height) {
        return -2.076 * Math.sqrt(height) / 60;
    }

    // Returns set time for the given sun altitude:
    getSetJ(h, lw, phi, dec, n, M, L) {

        var w = this.hourAngle(h, phi, dec),
            a = this.approxTransit(w, lw, n);
        return this.solarTransitJ(a, M, L);
    }

    // Calculates sun times for a given date, latitude/longitude, and, optionally,
    // the observer height (in meters) relative to the horizon:
    getTimes(date, lat, lng, height=0) {
        //~ height = height || 0;

        var lw = rad * -lng,
            phi = rad * lat,

            dh = this.observerAngle(height),

            d = this.toDays(date),
            n = this.julianCycle(d, lw),
            ds = this.approxTransit(0, lw, n),

            M = this.solarMeanAnomaly(ds),
            L = this.eclipticLongitude(M),
            dec = this.declination(L, 0),

            Jnoon = this.solarTransitJ(ds, M, L),

            i, len, time, h0, Jset, Jrise;


        var result = {
            solarNoon: this.fromJulian(Jnoon),
            nadir: this.fromJulian(Jnoon - 0.5)
        };

        for (i = 0, len = this.times.length; i < len; i += 1) {
            time = this.times[i];
            h0 = (time[0] + dh) * rad;

            Jset = this.getSetJ(h0, lw, phi, dec, n, M, L);
            Jrise = Jnoon - (Jset - Jnoon);

            result[time[1]] = this.fromJulian(Jrise);
            result[time[2]] = this.fromJulian(Jset);
        }

        return result;
    }

    // Moon calculations, based on http://aa.quae.nl/en/reken/hemelpositie.html formulas:
    moonCoords(d) {
        // Geocentric ecliptic coordinates of the moon:
        var L = rad * (218.316 + 13.176396 * d), // ecliptic longitude
            M = rad * (134.963 + 13.064993 * d), // mean anomaly
            F = rad * (93.272 + 13.229350 * d),  // mean distance

            l  = L + rad * 6.289 * sin(M), // longitude
            b  = rad * 5.128 * sin(F),     // latitude
            dt = 385001 - 20905 * cos(M);  // distance to the moon in km

        return {
            ra: this.rightAscension(l, b),
            dec: this.declination(l, b),
            dist: dt
        };
    }

    getMoonPosition(date, lat, lng) {
        var lw  = rad * -lng,
            phi = rad * lat,
            d   = this.toDays(date),

            c = this.moonCoords(d),
            H = this.siderealTime(d, lw) - c.ra,
            h = this.altitude(H, phi, c.dec),
            // formula 14.1 of "Astronomical Algorithms" 2nd edition by Jean Meeus (Willmann-Bell, Richmond) 1998.
            pa = atan(sin(H), tan(phi) * cos(c.dec) - sin(c.dec) * cos(H));

        h = h + this.astroRefraction(h); // altitude correction for refraction

        return {
            azimuth: this.azimuth(H, phi, c.dec),
            altitude: h,
            distance: c.dist,
            parallacticAngle: pa
        };
    }

    getMoonIllumination(date) {
        // Calculations for illumination parameters of the moon,
        // based on http://idlastro.gsfc.nasa.gov/ftp/pro/astro/mphase.pro formulas and
        // Chapter 48 of "Astronomical Algorithms" 2nd edition by Jean Meeus (Willmann-Bell, Richmond) 1998.
        var d = this.toDays(date || new Date()),
            s = this.sunCoords(d),
            m = this.moonCoords(d),

            sdist = 149598000, // distance from Earth to Sun in km

            phi = acos(sin(s.dec) * sin(m.dec) + cos(s.dec) * cos(m.dec) * cos(s.ra - m.ra)),
            inc = atan(sdist * sin(phi), m.dist - sdist * cos(phi)),
            angle = atan(cos(s.dec) * sin(s.ra - m.ra), sin(s.dec) * cos(m.dec) -
                    cos(s.dec) * sin(m.dec) * cos(s.ra - m.ra));

        return {
            fraction: (1 + cos(inc)) / 2,
            phase: 0.5 + 0.5 * inc * (angle < 0 ? -1 : 1) / Math.PI,
            angle: angle
        };
    }

    hoursLater(date, h) {
        return new Date(date.valueOf() + h * dayMs / 24);
    }

    getMoonTimes(date, lat, lng, inUTC) {
        var t = new Date(date);
        if (inUTC) t.setUTCHours(0, 0, 0, 0);
        else t.setHours(0, 0, 0, 0);

        var hc = 0.133 * rad,
            h0 = this.getMoonPosition(t, lat, lng).altitude - hc,
            h1, h2, _rise, _set, a, b, xe, ye, d, roots, x1, x2, dx;

        // go in 2-hour chunks, each time seeing if a 3-point quadratic curve crosses zero (which means rise or set)
        for (var i = 1; i <= 24; i += 2) {
            h1 = this.getMoonPosition(this.hoursLater(t, i), lat, lng).altitude - hc;
            h2 = this.getMoonPosition(this.hoursLater(t, i + 1), lat, lng).altitude - hc;

            a = (h0 + h2) / 2 - h1;
            b = (h2 - h0) / 2;
            xe = -b / (2 * a);
            ye = (a * xe + b) * xe + h1;
            d = b * b - 4 * a * h1;
            roots = 0;

            if (d >= 0) {
                dx = Math.sqrt(d) / (Math.abs(a) * 2);
                x1 = xe - dx;
                x2 = xe + dx;
                if (Math.abs(x1) <= 1) roots++;
                if (Math.abs(x2) <= 1) roots++;
                if (x1 < -1) x1 = x2;
            }

            if (roots === 1) {
                if (h0 < 0) _rise = i + x1;
                else _set = i + x1;

            } else if (roots === 2) {
                _rise = i + (ye < 0 ? x2 : x1);
                _set = i + (ye < 0 ? x1 : x2);
            }

            if (_rise && _set) break;

            h0 = h2;
        }

        var result = {};

        if (_rise) result.rise = this.hoursLater(t, _rise);
        if (_set) result.set = this.hoursLater(t, _set);

        if (!_rise && !_set) result[ye > 0 ? 'alwaysUp' : 'alwaysDown'] = true;

        return result;
    }


}

if (!Extension.getCurrentExtension) {
    module.exports = { sunCalc };
}
