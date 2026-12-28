/*
 * Atlas Meteo — backup forecast (MET Norway, CC BY 4.0) when Open-Meteo does not respond.
 * convert() returns the same structure as Open-Meteo; whatever MET Norway does not provide stays null ("Not available").
 */

const URL_BASE = "https://api.met.no/weatherapi/locationforecast/2.0/compact?";
const RAD = Math.PI / 180;

function url(lat, lon) { return URL_BASE + "lat=" + lat.toFixed(4) + "&lon=" + lon.toFixed(4); }

// MET Norway symbol → WMO weather code
function wmo(symbol) {
    let s = (symbol || "").replace(/_(day|night|polartwilight)$/, "");
    if (!s) return null;
    if (s === "clearsky") return 0;
    if (s === "fair") return 1;
    if (s === "partlycloudy") return 2;
    if (s === "cloudy") return 3;
    if (s === "fog") return 45;
    if (s.includes("thunder")) return 95;
    let n = s.startsWith("light") ? 0 : s.startsWith("heavy") ? 2 : 1;
    if (s.includes("sleet")) return n === 0 ? 66 : 67;
    if (s.includes("snow")) return s.includes("showers") ? (n === 2 ? 86 : 85) : [71, 73, 75][n];
    if (s.includes("rain")) return s.includes("showers") ? [80, 81, 82][n] : [61, 63, 65][n];
    return 3;
}

// Sunrise and sunset (s UTC) of the day whose solar noon is close to noonUTC; null if the sun does not rise or set
function sunTimes(noonUTC, lat, lon) {
    let d = noonUTC / 86400 - 10957.5;
    let g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d;
    let l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, e = 23.439 * RAD;
    let ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)) / RAD, dec = Math.asin(Math.sin(e) * Math.sin(l));
    let eqt = (((q - ra) % 360) + 540) % 360 - 180;                  // equation of time, in degrees
    let day = Math.floor((noonUTC + lon * 240) / 86400);             // local solar day
    let transit = day * 86400 + 43200 - (lon + eqt) * 240;
    let c = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * Math.sin(dec)) / (Math.cos(lat * RAD) * Math.cos(dec));
    if (c > 1) return { up: false };
    if (c < -1) return { up: true };
    let h = Math.acos(c) / RAD * 240;
    return { rise: transit - h, set: transit + h };
}

const iso = (sec, n) => new Date(sec * 1000).toISOString().slice(0, n);

// offset: UTC offset of the place, in seconds
function convert(json, lat, lon, offset, now) {
    let series = json.properties.timeseries.map(s => ({ t: Date.parse(s.time) / 1000, d: s.data }));
    let coords = json.geometry && json.geometry.coordinates;
    let suns = {};
    let sun = t => {
        let k = Math.floor((t + offset) / 86400);
        return (suns[k] = suns[k] || sunTimes(k * 86400 + 43200 - offset, lat, lon));
    };
    let isDay = t => { let s = sun(t); return s.up !== undefined ? +s.up : +(t >= s.rise && t < s.set); };

    // one-hour steps; beyond ~2 days the data comes every 6 h: interpolate, and spread the totals
    let rows = [];
    for (let i = 0; i < series.length; i++) {
        let a = series[i], b = series[i + 1], x = a.d.instant.details;
        let one = a.d.next_1_hours, next = one || a.d.next_6_hours;
        if (!next) continue;
        let n = one ? 1 : 6;
        if (b) n = Math.min(n, Math.max(1, Math.round((b.t - a.t) / 3600)));
        let y = b ? b.d.instant.details : x;
        for (let k = 0; k < n; k++) {
            let f = k / n, t = a.t + k * 3600, mix = p => x[p] === undefined ? null : x[p] + ((y[p] === undefined ? x[p] : y[p]) - x[p]) * f;
            rows.push({
                t, temp: mix("air_temperature"), wind: x.wind_speed === undefined ? null : mix("wind_speed") * 3.6,
                dir: x.wind_from_direction, cloud: mix("cloud_area_fraction"),
                rain: next.details && next.details.precipitation_amount !== undefined ? next.details.precipitation_amount / (one ? 1 : 6) : null,
                code: wmo(next.summary && next.summary.symbol_code), day: isDay(t),
            });
        }
    }
    if (!rows.length) throw new Error("empty MET Norway response");

    let days = {};
    for (let r of rows) {
        let k = iso(r.t + offset, 10);
        (days[k] = days[k] || []).push(r);
    }
    let today = iso(now + offset, 10);
    // first day kept as is (already under way); the following ones only if they are complete
    let keys = Object.keys(days).sort().filter(k => k === today || (k > today && days[k].length >= 23));
    let daily = { time: keys };
    let put = (name, fn) => { daily[name] = keys.map(k => fn(days[k], k)); };
    let max = (l, p) => { let v = l.map(r => r[p]).filter(x => x !== null); return v.length ? Math.max(...v) : null; };
    put("weather_code", l => max(l, "code"));
    put("temperature_2m_max", l => max(l, "temp"));
    put("temperature_2m_min", l => { let v = l.map(r => r.temp).filter(x => x !== null); return v.length ? Math.min(...v) : null; });
    put("precipitation_sum", l => l.some(r => r.rain === null) ? null : l.reduce((s, r) => s + r.rain, 0));
    put("wind_speed_10m_max", l => max(l, "wind"));
    put("wind_direction_10m_dominant", l => l.reduce((m, r) => (r.wind || 0) > (m.wind || 0) ? r : m, l[0]).dir);
    for (let name of ["wind_gusts_10m_max", "uv_index_max", "precipitation_probability_max"]) put(name, () => null);
    let at = (k, w) => { let s = sun(Date.parse(k + "T12:00Z") / 1000 - offset); return s[w] ? iso(s[w] + offset, 16) : null; };
    put("sunrise", (l, k) => at(k, "rise"));
    put("sunset", (l, k) => at(k, "set"));

    let cur = series[0];
    for (let s of series) if (s.t <= now) cur = s;
    let c = cur.d.instant.details, row = rows.find(r => r.t === cur.t) || rows[0], v = p => c[p] === undefined ? null : c[p];
    let kept = rows.filter(r => keys.includes(iso(r.t + offset, 10)));
    return {
        source: "metno", utc_offset_seconds: offset, elevation: coords && coords.length > 2 ? coords[2] : undefined,
        current: {
            time: iso(cur.t + offset, 16), temperature_2m: v("air_temperature"), apparent_temperature: null,
            relative_humidity_2m: v("relative_humidity"), is_day: isDay(now), precipitation: row.rain, weather_code: row.code,
            cloud_cover: v("cloud_area_fraction"), pressure_msl: v("air_pressure_at_sea_level"),
            wind_speed_10m: row.wind, wind_direction_10m: v("wind_from_direction"), wind_gusts_10m: null,
        },
        hourly: {
            time: kept.map(r => iso(r.t + offset, 16)), temperature_2m: kept.map(r => r.temp), precipitation: kept.map(r => r.rain),
            precipitation_probability: kept.map(() => null), weather_code: kept.map(r => r.code), is_day: kept.map(r => r.day),
            uv_index: kept.map(() => null), visibility: kept.map(() => null), cloud_cover: kept.map(r => r.cloud),
        },
        daily,
    };
}

var exports_ = { url, convert, wmo, sunTimes };
