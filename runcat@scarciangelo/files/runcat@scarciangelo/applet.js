const Applet = imports.ui.applet;
const Mainloop = imports.mainloop;
const Settings = imports.ui.settings;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gdk = imports.gi.Gdk;
const ByteArray = imports.byteArray;
const Util = imports.misc.util;
const Main = imports.ui.main;
const Gettext = imports.gettext;

const UUID = "runcat@scarciangelo";
const LOCALE_DIR = GLib.get_home_dir() + "/.local/share/locale";
Gettext.bindtextdomain(UUID, LOCALE_DIR);

function _(text) {
    return Gettext.dgettext(UUID, text);
}

class RunCatApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this._rcDir = metadata.path;
        this._rcHeight = panelHeight;
        this._rcOrigFrames = this._loadFrames();
        this._rcFrames = this._rcOrigFrames;
        this._rcOrigSleep = this._loadFrames("/sleep");
        this._rcSleep = this._rcOrigSleep;
        this._rcSleepFrame = 0;
        this._rcColor = null;
        this._rcFrame = 0;
        this._rcUsage = 0;
        this._rcPrev = null;
        this._rcStopped = false;
        this._rcCpuTimer = null;
        this._rcAnimTimer = null;
        this._rcWritten = new Set();   // file colorati gia' rigenerati in questa sessione

        // Initialize Cinnamon settings
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        
        // Link GUI settings components to class properties
        this.settings.bindProperty(Settings.BindingDirection.IN, "icon_scale", "icon_scale", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN, "icon_offset_y", "icon_offset_y", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN, "color_low", "color_low", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN, "color_medium", "color_medium", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN, "color_high", "color_high", this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN, "cat_color_mode", "cat_color_mode", this._onCatColorChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN, "cat_color_custom", "cat_color_custom", this._onCatColorChanged, null);
        for (let key of ["show_percentage", "color_percentage", "threshold_medium", "threshold_high",
                         "speed", "sleep_enabled", "sleep_threshold", "open_monitor_on_click", "monitor_command"])
            this.settings.bindProperty(Settings.BindingDirection.IN, key, key, this._onSettingsChanged, null);
        this.settings.bindProperty(Settings.BindingDirection.IN, "update_interval", "update_interval", this._startCpuTimer, null);

        this.set_applet_tooltip("RunCat by Scarci Angelo");
        this._updateCatColor();
        this._readCpu();
        this._animate();
        this._startCpuTimer();
    }

    _startCpuTimer() {
        if (this._rcCpuTimer) Mainloop.source_remove(this._rcCpuTimer);
        let secs = Math.max(1, Math.round(this.update_interval || 1));
        this._rcCpuTimer = Mainloop.timeout_add_seconds(secs, () => {
            this._readCpu();
            return true;
        });
    }

    on_applet_clicked() {
        if (this.open_monitor_on_click) this._openMonitor();
    }

    // Comando scelto dall'utente, altrimenti Superlight (Mint 27) o GNOME System Monitor
    _openMonitor() {
        try {
            let custom = String(this.monitor_command || "").trim();
            if (custom) {
                Util.spawnCommandLine(custom);
                return;
            }
            let apps = Gio.AppInfo.get_all();
            for (let name of ["superlight", "gnome-system-monitor", "gnome.systemmonitor"]) {
                let app = apps.find(a => ((a.get_id() || "") + " " + (a.get_commandline() || "")).toLowerCase().includes(name));
                if (app) {
                    app.launch([], null);
                    return;
                }
            }
            for (let cmd of ["superlight", "gnome-system-monitor"]) {
                if (GLib.find_program_in_path(cmd)) {
                    Util.spawn([cmd]);
                    return;
                }
            }
            Main.notify("RunCat", _("No system monitor found. Set the command in the applet settings."));
        } catch (e) {
            global.logError("RunCat monitor: " + e);
        }
    }

    _onSettingsChanged() {
        try {
            this._applet_icon.set_icon_size(Math.round(this._rcHeight * this.icon_scale));
        } catch (e) {}
        this._applyIconOffset();
        this._updateCatColor();
        this._updateLabel();
    }

    // Alza il gatto per allinearlo verticalmente alla percentuale (valore in pixel, regolabile nelle impostazioni)
    _applyIconOffset() {
        try {
            let off = Number(this.icon_offset_y);
            if (isNaN(off)) off = 1;
            this._applet_icon.translation_y = -off;
        } catch (e) {}
    }

    _onCatColorChanged() {
        this._rcColor = null;   // forza la rigenerazione dei fotogrammi
        this._updateCatColor();
    }

    // Converte qualunque colore CSS ("rgb(r,g,b)", "rgba(...)", "#rgb", "#rrggbb", "rgb(10%,...)", nomi) in "#rrggbb"
    _toHex(c) {
        if (c === null || c === undefined) return null;
        c = String(c).trim();
        if (!c) return null;
        let h = (n) => ("0" + Math.max(0, Math.min(255, Math.round(n))).toString(16)).slice(-2);
        let m = c.match(/^#([0-9a-f]{3})$/i);
        if (m) return "#" + m[1].split("").map(x => x + x).join("").toLowerCase();
        m = c.match(/^#([0-9a-f]{6})/i);
        if (m) return "#" + m[1].toLowerCase();
        m = c.match(/^rgba?\(\s*([\d.]+)(%?)\s*[, ]\s*([\d.]+)(%?)\s*[, ]\s*([\d.]+)(%?)/i);
        if (m) {
            let v = (x, pct) => pct ? parseFloat(x) * 2.55 : parseFloat(x);
            return "#" + h(v(m[1], m[2])) + h(v(m[3], m[4])) + h(v(m[5], m[6]));
        }
        try {
            let rgba = new Gdk.RGBA();
            if (rgba.parse(c))
                return "#" + h(rgba.red * 255) + h(rgba.green * 255) + h(rgba.blue * 255);
        } catch (e) {}
        return null;
    }

    // Legge sempre il valore aggiornato dal file delle impostazioni
    _setting(key) {
        try {
            let v = this.settings.getValue(key);
            if (v !== undefined && v !== null) return v;
        } catch (e) {}
        return this[key];
    }

    // Colore legato al carico CPU (stessi colori e soglie dell'etichetta)
    _loadColor() {
        let color = this.color_low || "#C0BFBC";
        if (this._rcUsage >= this.threshold_high) color = this.color_high || "#FF3B30";
        else if (this._rcUsage >= this.threshold_medium) color = this.color_medium || "#FF9500";
        return color;
    }

    // Colore del gatto in base alla modalita' scelta nelle impostazioni
    _catHex() {
        let mode = String(this._setting("cat_color_mode") || "theme");
        let hex = null;
        if (mode === "custom") {
            let raw = this._setting("cat_color_custom");
            hex = this._toHex(raw);
            if (!hex) global.logError("RunCat: colore personalizzato non valido: " + raw);
        } else if (mode === "load") hex = this._toHex(this._loadColor());
        return hex || this._panelFgHex();
    }

    _loadFrames(sub) {
        sub = sub || "";
        let list = [];
        try {
            let dir = Gio.File.new_for_path(this._rcDir + "/icons" + sub);
            let en = dir.enumerate_children("standard::name", Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null)) !== null) {
                let m = info.get_name().match(/(\d+)[^\/]*\.(svg|png)$/i);
                if (m) list.push({ i: parseInt(m[1]), n: info.get_name() });
            }
            en.close(null);
        } catch (e) {
            global.logError("RunCat: " + e);
        }
        list.sort((a, b) => a.i - b.i);
        return list.map(x => this._rcDir + "/icons" + sub + "/" + x.n);
    }

    // Colore del testo del pannello (esadecimale): il gatto viene ridisegnato con questo colore,
    // cosi' e' scuro con il tema chiaro e chiaro con il tema scuro.
    _panelFgHex() {
        let cands = [this.actor];
        try { if (this.panel && this.panel.actor) cands.push(this.panel.actor); } catch (e) {}
        for (let a of cands) {
            try {
                let c = a.get_theme_node().get_foreground_color();
                let h = (n) => ("0" + n.toString(16)).slice(-2);
                return "#" + h(c.red) + h(c.green) + h(c.blue);
            } catch (e) {}
        }
        return null;
    }

    _updateCatColor() {
        try {
            let hex = this._catHex();
            if (!hex || hex === this._rcColor || this._rcOrigFrames.length === 0) return;
            let outDir = GLib.build_filenamev([GLib.get_user_cache_dir(), "runcat@scarciangelo", "v6-" + hex.substring(1)]);
            GLib.mkdir_with_parents(outDir, 493);
            let recolor = (list, prefix) => {
                let res = [];
                for (let p of list) {
                    let dest = GLib.build_filenamev([outDir, prefix + GLib.path_get_basename(p)]);
                    // i PNG non si possono ricolorare come testo: si usano cosi' come sono
                    if (!/\.svg$/i.test(p)) {
                        res.push(p);
                        continue;
                    }
                    // rigenera una volta per sessione, cosi' i fotogrammi sostituiti non restano vecchi
                    if (!this._rcWritten.has(dest) || !GLib.file_test(dest, GLib.FileTest.EXISTS)) {
                        let [ok, data] = GLib.file_get_contents(p);
                        if (!ok) throw new Error("cannot read " + p);
                        let txt = ByteArray.toString(data).replace(/#bebebe/gi, hex);
                        GLib.file_set_contents(dest, txt);
                        this._rcWritten.add(dest);
                    }
                    res.push(dest);
                }
                return res;
            };
            this._rcFrames = recolor(this._rcOrigFrames, "");
            this._rcSleep = recolor(this._rcOrigSleep, "z-");
            this._rcColor = hex;
        } catch (e) {
            global.logError("RunCat color: " + e);
            this._rcFrames = this._rcOrigFrames;
            this._rcSleep = this._rcOrigSleep;
        }
    }

    _readCpu() {
        try {
            let [ok, data] = GLib.file_get_contents("/proc/stat");
            if (!ok) return;
            
            let lines = ByteArray.toString(data).split("\n");
            let firstLine = lines[0]; 
            let v = firstLine.trim().split(/\s+/).slice(1, 9).map(Number);
            
            let idle = v[3] + v[4];
            let total = v.reduce((a, b) => a + b, 0);
            
            if (this._rcPrev) {
                let dt = total - this._rcPrev.total;
                let di = idle - this._rcPrev.idle;
                this._rcUsage = dt > 0 ? Math.round(100 * (dt - di) / dt) : 0;
            }
            this._rcPrev = { idle: idle, total: total };
            
            this._updateCatColor();
            this._updateLabel();
            this.set_applet_tooltip("RunCat by Scarci Angelo\n" + _("CPU Usage: ") + this._rcUsage + "%");
        } catch (e) {
            global.logError("RunCat Error: " + e);
        }
    }

    _updateLabel() {
        this.set_applet_label(this.show_percentage ? this._rcUsage + "%" : "");
        if (this._applet_label)
            this._applet_label.set_style(this.color_percentage ? `color: ${this._loadColor()};` : null);
    }

    _animate() {
        if (this._rcStopped) return;
        if (this._rcFrames.length === 0) {
            this.set_applet_icon_symbolic_name("dialog-warning-symbolic");
            this.set_applet_tooltip("RunCat by Scarci Angelo: " + _("no frames found in ") + this._rcDir + "/icons");
            return;
        }
        let delay;
        if (this.sleep_enabled && this._rcUsage <= this.sleep_threshold && this._rcSleep.length > 0) {
            // CPU sotto la soglia: il gatto dorme (respiro lento + "zzz")
            this.set_applet_icon_path(this._rcSleep[this._rcSleepFrame]);
            this._rcSleepFrame = (this._rcSleepFrame + 1) % this._rcSleep.length;
            delay = 900;
        } else {
            this._rcSleepFrame = 0;
            this.set_applet_icon_path(this._rcFrames[this._rcFrame]);
            this._rcFrame = (this._rcFrame + 1) % this._rcFrames.length;
            delay = Math.max(25, Math.round(Math.max(35, 260 - this._rcUsage * 2.3) / (this.speed || 1)));
        }
        try {
            this._applet_icon.set_icon_size(Math.round(this._rcHeight * this.icon_scale));
        } catch (e) {}
        this._applyIconOffset();
        this._rcAnimTimer = Mainloop.timeout_add(delay, () => {
            this._rcAnimTimer = null;
            this._animate();
            return false;
        });
    }

    on_panel_height_changed() {
        this._rcHeight = this.panel.height;
        this._onSettingsChanged();
    }

    on_applet_removed_from_panel() {
        this._rcStopped = true;
        if (this._rcCpuTimer) Mainloop.source_remove(this._rcCpuTimer);
        if (this._rcAnimTimer) Mainloop.source_remove(this._rcAnimTimer);
        this._rcCpuTimer = null;
        this._rcAnimTimer = null;
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new RunCatApplet(metadata, orientation, panelHeight, instanceId);
}

