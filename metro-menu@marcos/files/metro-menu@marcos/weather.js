// Clima: dados do Open-Meteo (gratuito, sem chave de API) e o tile do widget.
// Só acessa a internet com o widget ligado E uma cidade escolhida; envia o nome da cidade (geocoding-api.open-meteo.com)
// e as coordenadas (api.open-meteo.com), por meio do curl. Parte do Metro Menu (Cinnamon).
const Mainloop = imports.mainloop;
const { St } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { themed, isLight, pad2, WEEKDAYS_SHORT } = AppletDir.util;
const { seasonFor, skyColors, toHex, moonPhase, makeParticles, tickParticles, buildScene, moveScene } = AppletDir.skyfx;

var GEO_URL = "https://geocoding-api.open-meteo.com/v1/search?count=1&language=pt&format=json&name=";

var FORECAST_URL = "https://api.open-meteo.com/v1/forecast?current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset&forecast_days=4" +
    "&hourly=temperature_2m,weather_code,is_day&forecast_hours=12&timezone=auto";

var WEATHER_MAX_AGE = 1800;   // segundos até pedir dados novos

// ---------- funções puras (testadas sem desktop) ----------
// código WMO do Open-Meteo -> texto, ícone e "tipo" (usado no fundo animado)
var weatherInfo = (code, isDay) => {
    const day = isDay !== 0 && isDay !== false;
    const mk = (text, kind, icon, nightIcon) => ({ text: text, kind: kind, icon: day ? icon : (nightIcon || icon) });
    if (code === 0) return mk(_("Clear sky"), "clear", "weather-clear-symbolic", "weather-clear-night-symbolic");
    if (code === 1) return mk(_("Mostly clear"), "clear", "weather-clear-symbolic", "weather-clear-night-symbolic");
    if (code === 2) return mk(_("Partly cloudy"), "partly", "weather-few-clouds-symbolic", "weather-few-clouds-night-symbolic");
    if (code === 3) return mk(_("Overcast"), "cloudy", "weather-overcast-symbolic");
    if (code === 45 || code === 48) return mk(_("Fog"), "fog", "weather-fog-symbolic");
    if (code >= 51 && code <= 57) return mk(code >= 56 ? _("Freezing drizzle") : _("Drizzle"), "drizzle", "weather-showers-scattered-symbolic");
    if (code >= 61 && code <= 67) return mk(code === 61 ? _("Light rain") : code === 65 ? _("Heavy rain") : code >= 66 ? _("Freezing rain") : _("Rain"), "rain", "weather-showers-symbolic");
    if (code >= 71 && code <= 77) return mk(code === 77 ? _("Snow grains") : _("Snow"), "snow", "weather-snow-symbolic");
    if (code >= 80 && code <= 82) return mk(_("Rain showers"), "rain", "weather-showers-symbolic");
    if (code === 85 || code === 86) return mk(_("Snow showers"), "snow", "weather-snow-symbolic");
    if (code >= 95 && code <= 99) return mk(code === 95 ? _("Thunderstorm") : _("Thunderstorm with hail"), "storm", "weather-storm-symbolic");
    return mk("—", "cloudy", "weather-overcast-symbolic");
};

var parseGeocode = (text) => {
    try {
        const r = (JSON.parse(text).results || [])[0];
        if (!r || typeof r.name !== "string" || !Number.isFinite(r.latitude) || !Number.isFinite(r.longitude)) return null;
        if (Math.abs(r.latitude) > 90 || Math.abs(r.longitude) > 180) return null;
        const adm = typeof r.admin1 === "string" && r.admin1 !== r.name ? ", " + r.admin1.slice(0, 40) : "";
        return { place: r.name.slice(0, 60) + adm, lat: r.latitude, lon: r.longitude };
    } catch (e) { return null; }
};

var TIME_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;

var parseForecast = (text) => {
    try {
        const j = JSON.parse(text), c = j.current, d = j.daily, n = (v) => Number.isFinite(v);
        if (!c || !d || ![c.temperature_2m, c.apparent_temperature, c.relative_humidity_2m, c.weather_code, c.wind_speed_10m].every(n)) return null;
        const days = [];
        for (let i = 0; i < Math.min(4, (d.time || []).length); i++) {
            if (typeof d.time[i] !== "string" || !n(d.weather_code[i]) || !n(d.temperature_2m_max[i]) || !n(d.temperature_2m_min[i])) return null;
            const rain = (d.precipitation_probability_max || [])[i];
            days.push({ date: d.time[i].slice(0, 10), code: d.weather_code[i], max: Math.round(d.temperature_2m_max[i]), min: Math.round(d.temperature_2m_min[i]), rain: n(rain) ? Math.round(rain) : -1 });
        }
        // próximas horas (de 2 em 2) e nascer/pôr do sol: opcionais, não derrubam o resto se faltarem
        const hours = [], H = j.hourly || {}, now = typeof c.time === "string" ? c.time.slice(0, 13) : "";
        (H.time || []).forEach((tm, i) => {
            if (hours.length >= 6 || typeof tm !== "string" || !TIME_RE.test(tm) || tm.slice(0, 13) < now || i % 2) return;
            if (n((H.temperature_2m || [])[i]) && n((H.weather_code || [])[i])) hours.push({ h: +tm.slice(11, 13), temp: Math.round(H.temperature_2m[i]), code: H.weather_code[i], day: (H.is_day || [])[i] !== 0 });
        });
        const ok = (v) => (Array.isArray(v) && typeof v[0] === "string" && TIME_RE.test(v[0]) ? v[0].slice(11, 16) : "");
        return { cur: { temp: Math.round(c.temperature_2m), feels: Math.round(c.apparent_temperature), hum: Math.round(c.relative_humidity_2m),
                        wind: Math.round(c.wind_speed_10m), code: c.weather_code, day: c.is_day !== 0 }, days: days, hours: hours, sun: { rise: ok(d.sunrise), set: ok(d.sunset) } };
    } catch (e) { return null; }
};

// quantas linhas cabem no tile: o que não couber (previsão, condição) sai, em vez de vazar para fora do tile
var weatherTileFit = (size, wide, extra) => {
    const avail = size - 24, line = (px) => Math.ceil(px * 1.4) + 2;
    let temp = Math.round(size * 0.24), small = Math.max(8, Math.round(size * 0.09));
    const f = { cond: true, fc: wide, ex: !!extra };
    const need = () => Math.max(Math.max(temp, line(temp)) + line(small) + (f.cond ? line(small) : 0), wide ? 3 * line(small) : 0) + (f.fc ? line(small) + 4 : 0) + (f.ex ? line(small) + 4 : 0);
    if (f.ex) {   // com as horas, a temperatura é um pouco menor; se mesmo assim não couber, as horas saem
        temp = Math.round(size * 0.2);
        if (need() > avail) { f.ex = false; temp = Math.round(size * 0.24); }
    }
    if (need() > avail) f.fc = false;
    if (need() > avail) f.cond = false;
    while (need() > avail && temp > 14) temp -= 2;
    return { temp: temp, small: small, cond: f.cond, fc: f.fc, ex: f.ex };
};

var WeatherMixin = {

    _weatherCity() { return String(this.weatherCity || "").trim().slice(0, 60); },


    _weatherUnit() { return this.weatherUnit === "f" ? "f" : "c"; },


    // pede dados novos só se o widget está ligado, há cidade e os dados passaram de 30 minutos (ou são de outra cidade/unidade)
    _weatherMaybeRefresh() {
        const city = this._weatherCity(), d = this.weatherData;
        if (!this.widgetWeather || !city || this._weatherBusy) return;
        if (d && d.city === city.toLowerCase() && d.unit === this._weatherUnit() && Date.now() / 1000 - d.t < WEATHER_MAX_AGE) return;
        if (this._weatherFailAt && Date.now() - this._weatherFailAt < 300000) return;   // falhou há pouco: espera 5 min
        this._weatherRefresh();
    },


    _weatherRefresh(cb) {
        const city = this._weatherCity();
        if (!city || this._weatherBusy) { if (cb) cb(false); return; }
        this._weatherBusy = true;
        const unit = this._weatherUnit(), d = this.weatherData;
        const done = (ok, err) => {
            this._weatherBusy = false;
            this._weatherFailAt = ok ? 0 : Date.now();
            this._weatherErr = ok ? "" : err;
            this._weatherRefreshTiles();
            if (cb) cb(ok);
        };
        const forecast = (g) => this._exec(["curl", "-sSf", "--max-time", "10", "-A", "metro-menu-applet",
            FORECAST_URL + "&latitude=" + g.lat.toFixed(4) + "&longitude=" + g.lon.toFixed(4) +
            (unit === "f" ? "&temperature_unit=fahrenheit&wind_speed_unit=mph" : "&temperature_unit=celsius&wind_speed_unit=kmh")], (out) => {
            const f = parseForecast(out);
            if (!f) return done(false, _("No connection to the weather service"));
            this.weatherData = { t: Math.floor(Date.now() / 1000), city: city.toLowerCase(), unit: unit, place: g.place, lat: g.lat, lon: g.lon, cur: f.cur, days: f.days, hours: f.hours, sun: f.sun };
            done(true, "");
        });
        if (d && d.city === city.toLowerCase() && Number.isFinite(d.lat)) { forecast(d); return; }   // mesma cidade: não repete a busca de coordenadas
        this._exec(["curl", "-sSf", "--max-time", "10", "-A", "metro-menu-applet", GEO_URL + encodeURIComponent(city)], (out) => {
            const g = parseGeocode(out);
            if (!g) return done(false, out ? _("City not found") : _("No connection to the weather service"));
            forecast(g);
        });
    },


    // ---------- tile do clima: fundo do céu com partículas + texto que sempre cabe ----------
    _weatherWidget(app, width, size, color, large) {
        const holder = new St.Bin({});
        const slot = { holder: holder, width: width, size: size, wide: width > size || !!large, large: !!large, color: color, btn: null, base: "" };
        holder._onTile = (btn) => { slot.btn = btn; slot.base = btn._baseStyle; this._weatherFill(slot); };
        this._weatherSlots.push(slot);
        return holder;
    },


    _weatherFill(slot) {   // (re)monta o conteúdo do tile; chamado ao desenhar e quando chegam dados novos
        const old = slot.holder.get_child();
        if (old) { slot.holder.set_child(null); old.destroy(); }
        this._fxScenes = (this._fxScenes || []).filter(s => s.slot !== slot);
        const w = slot.width - 8, h = slot.size - 8, wide = slot.wide;
        const stage = new St.Widget({ width: w, height: h, clip_to_allocation: true });
        const d = this.weatherData, city = this._weatherCity();
        // fundo do tile: "sky" = céu do momento (padrão); "color" = cor dos outros tiles, com os efeitos; "plain" = cor dos tiles, sem efeitos
        const bg = this.weatherTileBg === "color" || this.weatherTileBg === "plain" ? this.weatherTileBg : "sky", onSky = bg === "sky";
        const dark = !onSky && isLight(slot.color);
        const shade = dark ? " color: #111111;" : " color: white; text-shadow: 0 1px 3px rgba(0,0,0,0.6);";
        const iconCss = dark ? "color: #111111;" : "color: white;";
        const L = (text, px, bold) => new St.Label({ text: text, style: "font-size:" + px + "px;" + (bold ? " font-weight: bold;" : "") + shade });
        const root = new St.BoxLayout({ vertical: true, style: "padding: 5px 7px; spacing: 2px;" });
        let skyStyle = "";
        if (!city || !d || !d.cur || d.city !== city.toLowerCase()) {
            const px = Math.max(8, Math.round(slot.size * 0.09));
            root.add_actor(L(_("Weather"), px + 1, true));
            const msg = L(!city ? _("Choose the city in the settings") : (this._weatherErr || (this._weatherBusy ? _("Loading…") : _("Open the menu to refresh"))), px);
            msg.clutter_text.line_wrap = true;
            root.add_actor(msg);
            if (onSky) skyStyle = " background-gradient-direction: vertical; background-gradient-start: #3d4a5c; background-gradient-end: #66788f;";
        } else {
            const info = weatherInfo(d.cur.code, d.cur.day), fit = weatherTileFit(slot.size, wide, slot.large && (d.hours || []).length);
            const season = seasonFor(new Date(), d.lat), sky = skyColors(info.kind, d.cur.day, season);
            if (onSky) skyStyle = " background-gradient-direction: vertical; background-gradient-start:" + sky[0] + "; background-gradient-end:" + sky[1] + ";";
            if (bg !== "plain") {
                const flat = toHex(slot.color), back = onSky ? sky : [flat, flat];   // sobre a cor do tile, a sombra da lua usa essa cor
                const parts = makeParticles(info.kind, season, d.cur.day, w, h, Math.random, { density: 0.3, scale: 0.55, phase: moonPhase(new Date()) });
                const entries = buildScene(stage, parts, d.cur.day, back);
                moveScene(entries);
                this._fxScenes.push({ slot: slot, parts: parts, entries: entries, w: w, h: h });
            }
            const leftW = wide ? Math.floor((w - 20) * 0.5) : w - 14, cut = (s) => { const n = Math.max(6, Math.floor(leftW / (fit.small * 0.56))); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };
            const cols = new St.BoxLayout({ style: "spacing: 8px;" }), left = new St.BoxLayout({ vertical: true, style: "spacing: 1px;" });
            const main = new St.BoxLayout({ style: "spacing: 5px;" });
            main.add_actor(new St.Icon({ gicon: themed(info.icon), icon_type: St.IconType.SYMBOLIC, icon_size: fit.temp, style: iconCss }));
            main.add_actor(L(d.cur.temp + "°", fit.temp, true));
            left.add_actor(main);
            left.add_actor(L(cut(d.place.split(",")[0]), fit.small, true));
            if (fit.cond) left.add_actor(L(cut(info.text), fit.small));
            cols.add_actor(left);
            if (wide) {
                const u = this._weatherUnit() === "f" ? "mph" : "km/h", right = new St.BoxLayout({ vertical: true, style: "spacing: 1px;" });
                [[fmt(_("Feels like %s°"), d.cur.feels)], [fmt(_("Humidity %s%%"), d.cur.hum)], [fmt(_("Wind %s %s"), d.cur.wind, u)]].forEach(x => right.add_actor(L(x[0], fit.small)));
                cols.add_actor(right);
            }
            root.add_actor(cols);
            if (fit.fc) {
                const row = new St.BoxLayout({ style: "spacing: 10px; padding-top: 2px;" });
                d.days.slice(1, 4).forEach(day => row.add_actor(L(WEEKDAYS_SHORT[new Date(day.date + "T12:00:00").getDay()] + " " + day.max + "°/" + day.min + "°", fit.small)));
                root.add_actor(row);
            }
            if (fit.ex) {   // tile grande: as próximas horas
                const hr = new St.BoxLayout({ style: "spacing: 12px; padding-top: 2px;" });
                d.hours.slice(0, 4).forEach(x => hr.add_actor(L(pad2(x.h) + "h " + x.temp + "°", fit.small)));
                root.add_actor(hr);
            }
        }
        root.set_size(w, h);
        stage.add_actor(root);
        slot.holder.set_child(stage);
        if (slot.btn) { slot.btn._baseStyle = slot.base + skyStyle; slot.btn.set_style(slot.btn._baseStyle); }
    },


    _weatherRefreshTiles() {
        this._weatherSlots = (this._weatherSlots || []).filter(s => {
            try { this._weatherFill(s); return true; } catch (e) { return false; }   // tile já destruído
        });
        this._widgetsEnd();
    },


    // ---------- animação dos tiles: um só relógio para todos, só com o menu aberto ----------
    _startFx() {
        if (this._fxTimer) return;
        this._fxTimer = Mainloop.timeout_add(50, () => {
            this._fxScenes = (this._fxScenes || []).filter(s => {
                try { tickParticles(s.parts, 0.05, s.w, s.h, Math.random); moveScene(s.entries); return true; } catch (e) { return false; }
            });
            if (!this._fxScenes.length) { this._fxTimer = 0; return false; }
            return true;
        });
    },


    _stopFx() {
        if (this._fxTimer) { try { Mainloop.source_remove(this._fxTimer); } catch (e) { /* ignora */ } }
        this._fxTimer = 0;
    },
};
