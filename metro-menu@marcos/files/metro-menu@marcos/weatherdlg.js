// Janela do clima: fundo animado conforme o tempo, o período do dia, a fase da lua e a estação do ano.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Mainloop = imports.mainloop;
const ModalDialog = imports.ui.modalDialog;
const { St, Clutter } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { themed, timeText, pad2, WEEKDAYS_SHORT } = AppletDir.util;
const { weatherInfo } = AppletDir.weather;
const { seasonFor, skyColors, moonPhase, makeParticles, tickParticles, buildScene, moveScene, SEASON_NAMES } = AppletDir.skyfx;

var WIN_W = 520;
var WIN_H = 400;

var WeatherDialogMixin = {

    _stopWeatherAnim() {
        if (this._weatherAnim) { try { Mainloop.source_remove(this._weatherAnim); } catch (e) { /* ignora */ } }
        this._weatherAnim = 0;
    },


    _openWeather() {
        this.menu.close();
        this._stopWeatherAnim();
        const dialog = new ModalDialog.ModalDialog({ styleClass: "metro-picker" });
        const stage = new St.Widget({ width: WIN_W, height: WIN_H, clip_to_allocation: true });
        dialog.contentLayout.add_actor(stage);
        let parts = [], entries = [], flash = null, flashLeft = 0;
        const shade = " color: white; text-shadow: 0 1px 4px rgba(0,0,0,0.65);";
        const L = (text, css) => new St.Label({ text: text, style: (css || "") + shade });
        const icon = (name, px) => new St.Icon({ gicon: themed(name), icon_type: St.IconType.SYMBOLIC, icon_size: px, style: "color: white;" });

        const build = () => {
            this._stopWeatherAnim();
            stage.destroy_all_children();
            parts = []; entries = []; flash = null;
            const d = this.weatherData, city = this._weatherCity();
            if (!city || !d || !d.cur || d.city !== city.toLowerCase()) {
                stage.set_style("background-color: rgba(60,70,85,1); border-radius: 10px;");
                const msg = new St.BoxLayout({ vertical: true, style: "padding: 24px;" });
                msg.add_actor(L(!city ? _("Choose the city in Settings > Widgets.") : (this._weatherErr || (this._weatherBusy ? _("Loading…") : _("No data yet. Tap Refresh.")))));
                msg.set_size(WIN_W, WIN_H);
                stage.add_actor(msg);
                return;
            }
            const info = weatherInfo(d.cur.code, d.cur.day), isDay = d.cur.day, now = new Date();
            const season = seasonFor(now, d.lat), sky = skyColors(info.kind, isDay, season);
            stage.set_style("background-gradient-direction: vertical; background-gradient-start:" + sky[0] + "; background-gradient-end:" + sky[1] + "; border-radius: 10px;");
            parts = makeParticles(info.kind, season, isDay, WIN_W, WIN_H, Math.random, { phase: moonPhase(now) });
            entries = buildScene(stage, parts, isDay, sky);
            moveScene(entries);
            if (info.kind === "storm") { flash = new St.Widget({ style: "background-color: white;", width: WIN_W, height: WIN_H, opacity: 0 }); stage.add_actor(flash); }

            const u = this._weatherUnit() === "f" ? ["°F", "mph"] : ["°C", "km/h"], today = d.days[0] || {};
            const col = new St.BoxLayout({ vertical: true, style: "padding: 18px 24px; spacing: 8px;" });
            col.add_actor(L(d.place, "font-size: 15pt; font-weight: bold;"));
            const row = new St.BoxLayout({ style: "spacing: 16px;" });
            row.add_actor(icon(info.icon, 72));
            const tcol = new St.BoxLayout({ vertical: true });
            tcol.add_actor(L(d.cur.temp + u[0], "font-size: 38px; font-weight: bold;"));
            tcol.add_actor(L(info.text, "font-size: 12pt;"));
            if (today.max !== undefined) tcol.add_actor(L(fmt(_("Today: max %s° · min %s°"), today.max, today.min) + (today.rain >= 0 ? fmt(_(" · rain %s%%"), today.rain) : ""), "font-size: 9pt;"));
            row.add_actor(tcol);
            col.add_actor(row);
            col.add_actor(L(fmt(_("Feels like %s°   ·   Humidity %s%%   ·   Wind %s %s"), d.cur.feels, d.cur.hum, d.cur.wind, u[1])));

            if ((d.hours || []).length) {   // próximas horas, de 2 em 2
                const hr = new St.BoxLayout({ style: "spacing: 20px; padding-top: 6px;" });
                d.hours.forEach(x => {
                    const b = new St.BoxLayout({ vertical: true });
                    b.add_actor(L(pad2(x.h) + "h", "font-size: 9pt; font-weight: bold;"));
                    b.add_actor(icon(weatherInfo(x.code, x.day).icon, 20));
                    b.add_actor(L(x.temp + "°", "font-size: 9pt;"));
                    hr.add_actor(b);
                });
                col.add_actor(hr);
            }
            const fc = new St.BoxLayout({ style: "spacing: 26px; padding-top: 4px;" });
            d.days.slice(1, 4).forEach(day => {
                const b = new St.BoxLayout({ vertical: true });
                b.add_actor(L(WEEKDAYS_SHORT[new Date(day.date + "T12:00:00").getDay()], "font-weight: bold;"));
                b.add_actor(icon(weatherInfo(day.code, true).icon, 22));
                b.add_actor(L(day.max + "°/" + day.min + "°", "font-size: 9pt;"));
                fc.add_actor(b);
            });
            col.add_actor(fc);
            const sun = d.sun && d.sun.rise ? "☀ " + d.sun.rise + "  ☾ " + d.sun.set + "  ·  " : "";
            col.add_actor(L(sun + fmt(_("Updated at %s"), timeText(new Date(d.t * 1000))) + " · Open-Meteo" + (season ? " · " + SEASON_NAMES[season] : ""), "font-size: 8pt;"));
            col.set_size(WIN_W, WIN_H);
            stage.add_actor(col);
            if (this.weatherAnimate !== false && parts.length) this._weatherAnim = Mainloop.timeout_add(40, tick);
        };

        const tick = () => {   // ~25 quadros por segundo; para sozinho se a janela some
            try {
                tickParticles(parts, 0.04, WIN_W, WIN_H, Math.random);
                moveScene(entries);
                if (flash) {
                    if (flashLeft > 0) { flashLeft--; flash.set_opacity(flashLeft > 0 ? 150 : 0); }
                    else if (Math.random() < 0.006) flashLeft = 3;
                }
                return true;
            } catch (e) { this._weatherAnim = 0; return false; }
        };

        build();
        dialog.connect("closed", () => this._stopWeatherAnim());
        dialog.setButtons([
            { label: _("Refresh"), action: () => { this._weatherRefresh(() => { try { build(); } catch (e) { /* janela fechada */ } }); } },
            { label: _("Close"), default: true, action: () => { this._stopWeatherAnim(); dialog.close(); }, key: Clutter.KEY_Escape },
        ]);
        dialog.open();
        if (this._weatherCity() && (this.weatherData || {}).city !== this._weatherCity().toLowerCase()) this._weatherRefresh(() => { try { build(); } catch (e) { /* ignora */ } });
    },
};
