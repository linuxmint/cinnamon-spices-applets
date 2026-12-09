const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const Util = imports.misc.util;
const Main = imports.ui.main;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gettext = imports.gettext;

const UUID = "solar-forecast@biddns";
const CHART_H = 110;   // maximum bar height in px
const COL_W = 48;      // column width in px

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(str) {
    let custom = Gettext.dgettext(UUID, str);
    if (custom !== str) {
        return custom;
    }
    return Gettext.gettext(str);
}

// Minimal sprintf: supports %s (sequential) and %1$s (positional)
function sprintf(template, ...args) {
    let seq = 0;
    return template.replace(/%(?:(\d+)\$)?s/g, (m, pos) => {
        let i = pos ? parseInt(pos) - 1 : seq++;
        return String(args[i]);
    });
}

// The decimal separator is translatable ("." in English, "," in German, ...)
function fmt(x, d) {
    return x.toFixed(d).replace(".", _("."));
}

function pad2(n) {
    return (n < 10 ? "0" : "") + n;
}

function isoDate(date) {
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
}

function weekdayName(index) {
    return [_("Sun"), _("Mon"), _("Tue"), _("Wed"), _("Thu"), _("Fri"), _("Sat")][index];
}

class SolarApplet extends Applet.TextIconApplet {
    constructor(orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this._instanceId = instanceId;

        this.set_applet_icon_symbolic_name("weather-clear-symbolic");
        this.set_applet_label("…");
        this.set_applet_tooltip(_("Solar forecast"));

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);
        let refetchKeys = ["kwp", "tilt", "azimuth", "lat", "lon", "autoLocation", "eff", "gamma", "refresh"];
        for (let key of refetchKeys) {
            this.settings.bindProperty(Settings.BindingDirection.IN, key, key, () => this._update(), null);
        }
        // These only affect the display or the notification
        for (let key of ["notifyEnabled", "notifyHour"]) {
            this.settings.bindProperty(Settings.BindingDirection.IN, key, key, null, null);
        }
        this.settings.bindProperty(Settings.BindingDirection.IN, "notifyKwh", "notifyKwh", () => this._buildMenu(), null);
        this.settings.bindProperty(Settings.BindingDirection.BIDIRECTIONAL, "lastNotified", "lastNotified", null, null);

        this._timeout = null;
        this._notifyTimeout = null;
        this._days = null;
        this._error = null;
        this._loc = null;
        this._lastLoc = null;
        this._lastFetchAttempt = 0;

        this._buildMenu();
        this._update();

        this._notifyTimeout = Mainloop.timeout_add_seconds(60, () => {
            this._checkNotify();
            return true;
        });
    }

    // ---------- Fetching data ----------

    _update() {
        if (this._timeout) {
            Mainloop.source_remove(this._timeout);
            this._timeout = null;
        }
        this._fetch();
        this._timeout = Mainloop.timeout_add_seconds(Math.max(10, this.refresh) * 60, () => {
            this._fetch();
            return true;
        });
    }

    // Determine the location via IP address; fall back to the last known / manual location
    _getLocation(cb) {
        let manual = { lat: this.lat, lon: this.lon, name: null, auto: false };
        if (!this.autoLocation) {
            cb(manual);
            return;
        }
        let providers = [
            {
                url: "https://ipwho.is/",
                parse: (j) => j.success ? { lat: j.latitude, lon: j.longitude, name: j.city, auto: true } : null
            },
            {
                url: "https://ipapi.co/json/",
                parse: (j) => (!j.error && j.latitude !== undefined) ? { lat: j.latitude, lon: j.longitude, name: j.city, auto: true } : null
            }
        ];
        let tryNext = (list) => {
            if (list.length === 0) {
                cb(this._lastLoc || manual);
                return;
            }
            Util.spawn_async(["curl", "-sS", "--max-time", "10", list[0].url], (out) => {
                try {
                    let loc = list[0].parse(JSON.parse(out));
                    if (!loc) throw new Error("no location");
                    this._lastLoc = loc;
                    cb(loc);
                } catch (e) {
                    tryNext(list.slice(1));
                }
            });
        };
        tryNext(providers);
    }

    _fetch(cb) {
        this._lastFetchAttempt = Date.now();
        this._getLocation((loc) => {
            this._loc = loc;
            let url = "https://api.open-meteo.com/v1/forecast"
                + "?latitude=" + loc.lat + "&longitude=" + loc.lon
                + "&hourly=global_tilted_irradiance,temperature_2m"
                + "&daily=sunshine_duration"
                + "&tilt=" + this.tilt + "&azimuth=" + (this.azimuth - 180)
                + "&timezone=auto&forecast_days=7";
            Util.spawn_async(["curl", "-sS", "--max-time", "20", url], (out) => {
                try {
                    this._days = this._compute(JSON.parse(out));
                    this._error = null;
                } catch (e) {
                    this._days = null;
                    this._error = sprintf(_("Fetch failed: %s"), e.message);
                }
                this._buildMenu();
                if (cb) cb();
            });
        });
    }

    // Hourly power: P = kWp * G/1000 * (1 + gamma*(Tcell-25)) * system efficiency
    _compute(data) {
        let h = data.hourly;
        let perDay = {};
        for (let i = 0; i < h.time.length; i++) {
            let g = h.global_tilted_irradiance[i];
            let t = h.temperature_2m[i];
            if (g === null || t === null) continue;
            let day = h.time[i].substring(0, 10);
            let tCell = t + 0.03 * g;
            let derate = 1 - (this.gamma / 100) * Math.max(0, tCell - 25);
            let kwh = this.kwp * (g / 1000) * derate * this.eff; // 1 h interval
            if (!perDay[day]) perDay[day] = { kwh: 0, irr: 0 };
            perDay[day].kwh += kwh;
            perDay[day].irr += g / 1000;
        }
        let result = [];
        for (let i = 0; i < data.daily.time.length; i++) {
            let day = data.daily.time[i];
            let d = perDay[day] || { kwh: 0, irr: 0 };
            result.push({
                date: day,
                kwh: d.kwh,
                irr: d.irr,
                sun: (data.daily.sunshine_duration[i] || 0) / 3600
            });
        }
        return result;
    }

    // ---------- Notification ----------

    _checkNotify() {
        if (!this.notifyEnabled) return;
        let now = new Date();
        let today = isoDate(now);
        if (this.lastNotified === today) return;
        if (now.getHours() < this.notifyHour) return;

        let proceed = () => {
            if (!this._days) return;
            let idx = this._days.findIndex((d) => d.date === today);
            if (idx < 0 || !this._days[idx + 1]) return;
            let tomorrow = this._days[idx + 1];
            this.lastNotified = today; // check only once per day
            if (tomorrow.kwh >= this.notifyKwh) this._sendNotification(tomorrow);
        };

        let stale = !this._days || this._days[0].date !== today;
        if (stale) {
            // Re-fetch, but on errors at most every 10 minutes
            if (Date.now() - this._lastFetchAttempt < 600000) return;
            this._fetch(proceed);
        } else {
            proceed();
        }
    }

    _sendNotification(day) {
        Main.notify(
            _("☀ Tomorrow will be a high-yield solar day"),
            sprintf(
                _("%1$s: about %2$s kWh expected with %3$s h of sunshine. A good day for the washing machine, dishwasher & co."),
                this._dayLabel(day.date), fmt(day.kwh, 1), fmt(day.sun, 1))
        );
    }

    // ---------- Display ----------

    _dayLabel(iso) {
        let d = new Date(iso + "T12:00:00");
        return sprintf(_("%1$s %2$s/%3$s"), weekdayName(d.getDay()), iso.substring(5, 7), iso.substring(8, 10));
    }

    _shortDate(iso) {
        return sprintf(_("%1$s/%2$s"), iso.substring(5, 7), iso.substring(8, 10));
    }

    _buildChart() {
        let max = Math.max(1, ...this._days.map((d) => d.kwh));
        let box = new St.BoxLayout({ vertical: false, style: "spacing: 6px; padding: 8px 4px 4px 4px;" });

        this._days.forEach((d, i) => {
            let h = Math.max(2, Math.round((d.kwh / max) * CHART_H));
            let color = d.kwh >= this.notifyKwh ? "#4caf50" : "#f5b301";

            let col = new St.BoxLayout({ vertical: true, style: "width: " + COL_W + "px;" });
            col.add_actor(new St.Widget({ style: "height: " + (CHART_H - h) + "px;" }));
            col.add_actor(new St.Label({
                text: fmt(d.kwh, 0),
                style: "font-size: 9pt; text-align: center;"
            }));
            col.add_actor(new St.Widget({
                style: "height: " + h + "px; margin-left: 8px; margin-right: 8px; "
                    + "background-color: " + color + "; border-radius: 3px;"
            }));
            let dt = new Date(d.date + "T12:00:00");
            col.add_actor(new St.Label({
                text: weekdayName(dt.getDay()) + "\n" + this._shortDate(d.date),
                style: "font-size: 8pt; text-align: center; padding-top: 3px;"
                    + (i === 0 ? " font-weight: bold;" : "")
            }));
            box.add_actor(col);
        });
        return box;
    }

    _buildMenu() {
        this.menu.removeAll();

        if (this._error || !this._days) {
            this.set_applet_label(_("n/a"));
            this.set_applet_tooltip(this._error || _("No data"));
            this.menu.addMenuItem(new PopupMenu.PopupMenuItem(this._error || _("Loading data …"), { reactive: false }));
        } else {
            let today = this._days[0];
            this.set_applet_label(fmt(today.kwh, 1) + " kWh");
            let total = this._days.reduce((s, d) => s + d.kwh, 0);
            this.set_applet_tooltip(sprintf(_("Today: %1$s kWh · 7 days: %2$s kWh"), fmt(today.kwh, 1), fmt(total, 0)));

            this.menu.addMenuItem(new PopupMenu.PopupMenuItem(
                sprintf(_("%1$s kWp · tilt %2$s° · azimuth %3$s°"), fmt(this.kwp, 1), this.tilt, this.azimuth),
                { reactive: false }));
            if (this._loc) {
                let mode = this._loc.auto ? _("automatic") : _("manual");
                let where = (this._loc.name ? this._loc.name + " " : "")
                    + "(" + fmt(this._loc.lat, 3) + "; " + fmt(this._loc.lon, 3) + ") – " + mode;
                this.menu.addMenuItem(new PopupMenu.PopupMenuItem(sprintf(_("Location: %s"), where), { reactive: false }));
            }
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            // Bar chart (daily yield in kWh; green = above the notification threshold)
            let chartItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
            chartItem.addActor(this._buildChart(), { expand: true, span: -1 });
            this.menu.addMenuItem(chartItem);
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            for (let d of this._days) {
                let line = this._dayLabel(d.date) + "   "
                    + fmt(d.kwh, 1).padStart(5) + " kWh   ·   "
                    + "☀ " + fmt(d.sun, 1) + " h   ·   "
                    + fmt(d.irr, 2) + " kWh/m²";
                this.menu.addMenuItem(new PopupMenu.PopupMenuItem(line, { reactive: false }));
            }
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this.menu.addMenuItem(new PopupMenu.PopupMenuItem(sprintf(_("7-day total: %s kWh"), fmt(total, 1)), { reactive: false }));
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        let refreshItem = new PopupMenu.PopupMenuItem(_("Refresh now"));
        refreshItem.connect("activate", () => this._fetch());
        this.menu.addMenuItem(refreshItem);

        if (this._days) {
            let testItem = new PopupMenu.PopupMenuItem(_("Test notification"));
            testItem.connect("activate", () => this._sendNotification(this._days[Math.min(1, this._days.length - 1)]));
            this.menu.addMenuItem(testItem);
        }

        let setupItem = new PopupMenu.PopupMenuItem(_("Settings …"));
        setupItem.connect("activate", () => this._openSettings());
        this.menu.addMenuItem(setupItem);
    }

    _openSettings() {
        this.menu.close();
        try {
            // xlet-settings (Cinnamon 4+), fall back to the applets page of cinnamon-settings
            let cmd = "xlet-settings applet " + UUID + " -i " + this._instanceId
                + " || cinnamon-settings applets " + UUID;
            Util.spawn_async(["sh", "-c", cmd], () => {});
        } catch (e) {
            global.logError(UUID + ": could not open settings: " + e);
        }
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        if (this._timeout) Mainloop.source_remove(this._timeout);
        if (this._notifyTimeout) Mainloop.source_remove(this._notifyTimeout);
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new SolarApplet(orientation, panelHeight, instanceId);
}
