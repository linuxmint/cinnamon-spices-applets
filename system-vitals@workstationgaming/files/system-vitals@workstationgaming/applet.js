// System Vitals — a Cinnamon panel applet by Workstation Gaming (workstationgaming.com)
// Shows CPU / GPU / VRAM / RAM / drive readings that turn a warning color,
// then a critical color, as they near limits you choose.

const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const Util = imports.misc.util;
const Gettext = imports.gettext;
const { St, Gio, GLib, Clutter, Pango } = imports.gi;

const UUID = "system-vitals@workstationgaming";
Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + "/locale");
function _(s) { return Gettext.dgettext(UUID, s); }

// Every settings key, bound to a property of the same name with "-" -> "_".
const KEYS = [
    "show-cpu", "show-cputemp", "show-gpu", "show-gputemp", "show-vram", "gpu-source",
    "show-ram", "show-swap", "show-drivetemp", "disk-mode", "disk-path", "show-net",
    "cputemp-warn", "cputemp-crit", "cpu-warn", "cpu-crit",
    "gputemp-warn", "gputemp-crit", "gpu-warn", "gpu-crit", "vram-warn", "vram-crit",
    "ram-warn", "ram-crit", "swap-warn", "swap-crit",
    "drivetemp-warn", "drivetemp-crit", "disk-warn", "disk-crit",
    "label-style", "temp-unit", "use-custom-font", "custom-font",
    "color-mode", "use-custom-normal-color", "normal-color", "warn-color", "crit-color",
    "crit-bold", "crit-blink", "group-spacing", "item-spacing",
    "refresh-interval", "click-command",
];

const decoder = new TextDecoder();

// Async reads for everything sampled on each tick, so a slow sensor (a SATA drive
// answering through drivetemp, say) can never stall the panel.
function readTextAsync(path, cancellable) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(cancellable, (file, res) => {
            try {
                let [ok, bytes] = file.load_contents_finish(res);
                resolve(ok ? decoder.decode(bytes).trim() : null);
            } catch (e) {
                resolve(null);
            }
        });
    });
}

async function readIntAsync(path, cancellable) {
    if (!path) return null;
    let t = await readTextAsync(path, cancellable);
    if (t === null) return null;
    let n = parseInt(t, 10);
    return isNaN(n) ? null : n;
}

function listDirAsync(path, cancellable) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).enumerate_children_async("standard::name", Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, cancellable, (dir, res) => {
                let en;
                try {
                    en = dir.enumerate_children_finish(res);
                } catch (e) {
                    resolve([]);   // missing directory
                    return;
                }
                let names = [];
                let next = () => en.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable, (e2, res2) => {
                    let infos = [];
                    try { infos = e2.next_files_finish(res2); } catch (e) { /* stop */ }
                    if (infos.length === 0) {
                        en.close_async(GLib.PRIORITY_DEFAULT, null, null);
                        resolve(names.sort());
                        return;
                    }
                    for (let info of infos) names.push(info.get_name());
                    next();
                });
                next();
            });
    });
}

// Find a hwmon directory by its driver name (coretemp, k10temp, nvme, amdgpu, ...).
async function findHwmon(names, cancellable) {
    for (let d of await listDirAsync("/sys/class/hwmon", cancellable)) {
        let dir = "/sys/class/hwmon/" + d;
        if (names.includes(await readTextAsync(dir + "/name", cancellable))) return dir;
    }
    return null;
}

// A path if it can be read, else null.
async function readable(path, cancellable) {
    return path && (await readTextAsync(path, cancellable)) !== null ? path : null;
}

// Inside a hwmon dir, find the temp input whose label matches, else temp1.
async function pickTempInput(dir, preferredLabels, cancellable) {
    if (!dir) return null;
    for (let f of await listDirAsync(dir, cancellable)) {
        let m = f.match(/^temp(\d+)_label$/);
        if (!m) continue;
        let label = (await readTextAsync(dir + "/" + f, cancellable)) || "";
        if (preferredLabels.some(l => label.startsWith(l))) {
            let p = await readable(dir + "/temp" + m[1] + "_input", cancellable);
            if (p) return p;
        }
    }
    return readable(dir + "/temp1_input", cancellable);
}

function formatRate(bytesPerSec) {
    if (bytesPerSec >= 1024 * 1024) return (bytesPerSec / 1048576).toFixed(bytesPerSec >= 10485760 ? 0 : 1) + "M";
    return Math.round(bytesPerSec / 1024) + "K";
}

class SystemVitalsApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._box = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER });
        this.actor.add_child(this._box);
        this._labels = [];
        this._timer = 0;
        this._blinkTimer = 0;
        this._blinkOn = true;
        this._removed = false;

        this._data = {};
        this._gpu = null;          // latest GPU reading
        this._ticking = false;
        this._cancellable = new Gio.Cancellable();
        this._prevCpu = null;
        this._prevNet = null;

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);
        for (let k of KEYS)
            this.settings.bind(k, k.replace(/-/g, "_"), () => this._onSettingsChanged(k));

        this._cpuTempPath = this._driveTempPath = this._amd = null;
        this._hasNvidia = false;
        this._driveIsNvme = false;
        this.on_orientation_changed(orientation);
        this.set_applet_tooltip(_("System Vitals"));
        this._detectSensors().catch(e => global.logError(`${UUID}: ${e}`)).finally(() => {
            if (this._removed) return;
            this._tick();          // sets the CPU / network baselines; real numbers follow on the next tick
            this._startTimer();
        });
    }

    // ---------- sensor discovery ----------

    // Runs once at startup: work out which sensor files this machine has.
    async _detectSensors() {
        let c = this._cancellable;

        // CPU package temperature: Intel coretemp, AMD k10temp/zenpower, else thermal zone.
        this._cpuTempPath = await pickTempInput(await findHwmon(["coretemp", "k10temp", "zenpower"], c),
            ["Package", "Tctl", "Tdie"], c);
        if (!this._cpuTempPath) {
            for (let z of await listDirAsync("/sys/class/thermal", c)) {
                if (z.startsWith("thermal_zone") &&
                    (await readTextAsync(`/sys/class/thermal/${z}/type`, c)) === "x86_pkg_temp") {
                    this._cpuTempPath = `/sys/class/thermal/${z}/temp`;
                    break;
                }
            }
        }

        // Drive temperature: first NVMe, else a SATA drive via the drivetemp module.
        let nvme = await findHwmon(["nvme"], c);
        this._driveIsNvme = !!nvme;
        this._driveTempPath = await pickTempInput(nvme || await findHwmon(["drivetemp"], c), ["Composite"], c);

        // GPUs
        this._hasNvidia = GLib.find_program_in_path("nvidia-smi") !== null;
        this._amd = null;
        for (let card of await listDirAsync("/sys/class/drm", c)) {
            if (!/^card\d+$/.test(card)) continue;
            let dev = `/sys/class/drm/${card}/device`;
            if (!(await readable(dev + "/gpu_busy_percent", c))) continue;
            let hw = (await listDirAsync(dev + "/hwmon", c))[0];
            hw = hw ? `${dev}/hwmon/${hw}` : null;
            this._amd = {
                busy: dev + "/gpu_busy_percent",
                vramUsed: dev + "/mem_info_vram_used",
                vramTotal: dev + "/mem_info_vram_total",
                temp: await pickTempInput(hw, ["edge"], c),
                power: hw ? await readable(hw + "/power1_average", c) : null,
            };
            break;
        }
    }

    _gpuSource() {
        let s = this.gpu_source;
        if (s === "auto") return this._hasNvidia ? "nvidia" : (this._amd ? "amd" : "none");
        if (s === "nvidia" && !this._hasNvidia) return "none";
        if (s === "amd" && !this._amd) return "none";
        return s;
    }

    // ---------- sampling ----------

    _parseCpu(stat) {
        let line = (stat || "").split("\n")[0].split(/\s+/).slice(1).map(Number);
        if (line.length < 7) return null;
        let idle = line[3] + line[4];
        let total = line.slice(0, 7).reduce((a, b) => a + b, 0);
        let pct = null;
        if (this._prevCpu) {
            let dt = total - this._prevCpu.total, di = idle - this._prevCpu.idle;
            if (dt > 0) pct = Math.max(0, Math.min(100, Math.round((dt - di) * 100 / dt)));
        }
        this._prevCpu = { total, idle };
        return pct;
    }

    _parseNet(netdev) {
        let rx = 0, tx = 0;
        for (let l of (netdev || "").split("\n").slice(2)) {
            let [name, rest] = l.split(":");
            if (!rest) continue;
            name = name.trim();
            if (/^(lo|veth|docker|br-|virbr|tailscale|tun|tap|wg|zt)/.test(name)) continue;
            let f = rest.trim().split(/\s+/).map(Number);
            rx += f[0]; tx += f[8];
        }
        let now = GLib.get_monotonic_time();
        let res = null;
        if (this._prevNet) {
            let secs = (now - this._prevNet.t) / 1e6;
            if (secs > 0) res = { down: (rx - this._prevNet.rx) / secs, up: (tx - this._prevNet.tx) / secs };
        }
        this._prevNet = { rx, tx, t: now };
        return res;
    }

    _parseMem(meminfo) {
        let m = {};
        for (let l of (meminfo || "").split("\n")) {
            let p = l.match(/^(\w+):\s+(\d+)/);
            if (p) m[p[1]] = parseInt(p[2], 10);
        }
        let r = {};
        if (m.MemTotal) {
            r.ramUsedMB = Math.round((m.MemTotal - (m.MemAvailable ?? m.MemFree)) / 1024);
            r.ramTotalMB = Math.round(m.MemTotal / 1024);
            r.ram = Math.round(r.ramUsedMB * 100 / r.ramTotalMB);
        }
        if (m.SwapTotal > 0) {
            r.swapUsedMB = Math.round((m.SwapTotal - m.SwapFree) / 1024);
            r.swapTotalMB = Math.round(m.SwapTotal / 1024);
            r.swap = Math.round(r.swapUsedMB * 100 / r.swapTotalMB);
        }
        return r;
    }

    _sampleDisk() {
        return new Promise(resolve => {
            Gio.File.new_for_path(this.disk_path || "/").query_filesystem_info_async(
                "filesystem::size,filesystem::free", GLib.PRIORITY_DEFAULT, this._cancellable, (file, res) => {
                    try {
                        let info = file.query_filesystem_info_finish(res);
                        let size = info.get_attribute_uint64("filesystem::size");
                        let free = info.get_attribute_uint64("filesystem::free");
                        if (size > 0) {
                            resolve({ disk: Math.round((size - free) * 100 / size), diskFreeGB: free / 1073741824 });
                            return;
                        }
                    } catch (e) { /* bad path */ }
                    resolve({});
                });
        });
    }

    async _sampleAmd() {
        let a = this._amd, c = this._cancellable;
        let [busy, used, total, t, p] = await Promise.all([
            readIntAsync(a.busy, c), readIntAsync(a.vramUsed, c), readIntAsync(a.vramTotal, c),
            readIntAsync(a.temp, c), readIntAsync(a.power, c),
        ]);
        return {
            util: busy,
            temp: t !== null ? Math.round(t / 1000) : null,
            vram: used !== null && total ? Math.round(used * 100 / total) : null,
            vramUsedMB: used !== null ? Math.round(used / 1048576) : null,
            vramTotalMB: total ? Math.round(total / 1048576) : null,
            power: p !== null ? Math.round(p / 1e6) : null,
        };
    }

    _sampleNvidia() {
        return new Promise(resolve => {
            try {
                let proc = Gio.Subprocess.new(
                    ["nvidia-smi", "--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,name",
                        "--format=csv,noheader,nounits", "--id=0"],
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
                proc.communicate_utf8_async(null, this._cancellable, (pr, res) => {
                    try {
                        let out = pr.communicate_utf8_finish(res)[1] || "";
                        let f = out.trim().split(",").map(x => x.trim());
                        let num = x => { let n = parseFloat(x); return isNaN(n) ? null : Math.round(n); };
                        let used = num(f[2]), total = num(f[3]);
                        resolve({
                            util: num(f[0]), temp: num(f[1]),
                            vram: used !== null && total ? Math.round(used * 100 / total) : null,
                            vramUsedMB: used, vramTotalMB: total, power: num(f[4]), name: f[5] || null,
                        });
                    } catch (e) {
                        resolve(null);
                    }
                });
            } catch (e) {
                resolve(null);
            }
        });
    }

    _sampleGpu() {
        let src = this._gpuSource();
        if (!(this.show_gpu || this.show_gputemp || this.show_vram) || src === "none") return Promise.resolve(null);
        return src === "amd" ? this._sampleAmd() : this._sampleNvidia();
    }

    // One reading of everything, all reads in parallel. Skipped if the last one is still running.
    async _tick() {
        if (this._ticking || this._removed) return;
        this._ticking = true;
        try {
            let c = this._cancellable;
            let [stat, meminfo, netdev, cpuT, driveT, disk, gpu] = await Promise.all([
                readTextAsync("/proc/stat", c),
                readTextAsync("/proc/meminfo", c),
                readTextAsync("/proc/net/dev", c),
                this.show_cputemp ? readIntAsync(this._cpuTempPath, c) : null,
                this.show_drivetemp ? readIntAsync(this._driveTempPath, c) : null,
                this.disk_mode !== "never" ? this._sampleDisk() : {},
                this._sampleGpu(),
            ]);
            if (this._removed) return;
            let d = this._parseMem(meminfo);
            d.cpu = this._parseCpu(stat);
            d.net = this._parseNet(netdev);
            d.cputemp = cpuT !== null ? Math.round(cpuT / 1000) : null;
            d.drivetemp = driveT !== null ? Math.round(driveT / 1000) : null;
            Object.assign(d, disk);
            this._data = d;
            this._gpu = gpu;
            this._render();
        } catch (e) {
            global.logError(`${UUID}: ${e}`);
        } finally {
            this._ticking = false;
        }
    }

    _startTimer() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Math.max(1, this.refresh_interval), () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // ---------- display ----------

    _level(value, warn, crit) {
        if (value === null || value === undefined) return 0;
        if (value >= crit) return 2;
        if (value >= warn) return 1;
        return 0;
    }

    _temp(c) {
        if (this.temp_unit === "f") return Math.round(c * 9 / 5 + 32) + "°";
        return c + "°";
    }

    // Build the list of panel segments: { text, level, gap: "first" | "item" | "group" }
    _segments() {
        let d = this._data, g = this._gpu || {};
        let style = this.label_style;
        let name = (full, short) => style === "full" ? full : (style === "short" ? short : "");
        let pct = v => v + "%";

        let groups = [
            { name: name("CPU", "C"), items: [
                { show: this.show_cpu, v: d.cpu, fmt: pct, w: this.cpu_warn, c: this.cpu_crit },
                { show: this.show_cputemp, v: d.cputemp, fmt: t => this._temp(t), w: this.cputemp_warn, c: this.cputemp_crit },
            ] },
            { name: name("GPU", "G"), items: [
                { show: this.show_gpu, v: g.util, fmt: pct, w: this.gpu_warn, c: this.gpu_crit },
                { show: this.show_gputemp, v: g.temp, fmt: t => this._temp(t), w: this.gputemp_warn, c: this.gputemp_crit },
                { show: this.show_vram, own: name("VRAM", "V"), v: g.vram, fmt: pct, w: this.vram_warn, c: this.vram_crit },
            ] },
            { name: name("RAM", "R"), items: [
                { show: this.show_ram, v: d.ram, fmt: pct, w: this.ram_warn, c: this.ram_crit },
                { show: this.show_swap, own: name("SWAP", "S"), v: d.swap, fmt: pct, w: this.swap_warn, c: this.swap_crit },
            ] },
            { name: name(this._driveIsNvme ? "SSD" : "DRIVE", "D"), items: [
                { show: this.show_drivetemp, v: d.drivetemp, fmt: t => this._temp(t), w: this.drivetemp_warn, c: this.drivetemp_crit },
            ] },
            { name: name("DISK", "F"), items: [
                { show: this.disk_mode === "always" || (this.disk_mode === "auto" && d.disk >= this.disk_warn),
                  v: d.disk, fmt: pct, w: this.disk_warn, c: this.disk_crit },
            ] },
            { name: "", items: [
                { show: this.show_net, v: d.net ? 0 : null, fmt: () => "↓" + formatRate(d.net.down) + " ↑" + formatRate(d.net.up), w: Infinity, c: Infinity },
            ] },
        ];

        let segs = [];
        for (let grp of groups) {
            let first = true;
            for (let it of grp.items) {
                if (!it.show || it.v === null || it.v === undefined) continue;
                let label = first ? (it.own || grp.name) : (it.own || "");
                let text = (label ? label + " " : "") + it.fmt(it.v);
                segs.push({ text, level: this._level(it.v, it.w, it.c), gap: segs.length === 0 ? "first" : (first ? "group" : "item") });
                first = false;
            }
        }
        return segs;
    }

    _fontCss() {
        if (!this.use_custom_font || !this.custom_font) return "";
        try {
            let fd = Pango.FontDescription.from_string(this.custom_font);
            let css = `font-family: "${fd.get_family()}";`;
            let size = fd.get_size() / Pango.SCALE;
            if (size > 0) css += fd.get_size_is_absolute() ? ` font-size: ${Math.round(size)}px;` : ` font-size: ${size}pt;`;
            let w = fd.get_weight();
            if (w >= 600) css += " font-weight: bold;";
            if (fd.get_style() !== Pango.Style.NORMAL) css += " font-style: italic;";
            return css;
        } catch (e) {
            return "";
        }
    }

    _render() {
        if (this._removed) return;
        let segs = this._segments();
        if (segs.length === 0) segs = [{ text: "—", level: 0, gap: "first" }];

        while (this._labels.length < segs.length) {
            let l = new St.Label({ style_class: "applet-label", y_align: Clutter.ActorAlign.CENTER });
            this._box.add_child(l);
            this._labels.push(l);
        }
        while (this._labels.length > segs.length) this._labels.pop().destroy();

        let font = this._fontCss();
        let badge = this.color_mode === "badge";
        let anyCrit = false;

        segs.forEach((s, i) => {
            let css = font;
            if (!this._vertical) {
                if (s.gap === "group") css += ` margin-left: ${this.group_spacing}px;`;
                else if (s.gap === "item") css += ` margin-left: ${this.item_spacing}px;`;
            }
            if (s.level === 0) {
                if (this.use_custom_normal_color) css += ` color: ${this.normal_color};`;
            } else {
                let col = s.level === 2 ? this.crit_color : this.warn_color;
                css += badge
                    ? ` background-color: ${col}; color: #121212; border-radius: 4px; padding: 0 4px;`
                    : ` color: ${col};`;
                if (s.level === 2 && this.crit_bold) css += " font-weight: bold;";
            }
            if (s.level === 2) anyCrit = true;

            let lab = this._labels[i];
            lab.set_text(s.text);
            lab.set_style(css);
            lab._vitalsLevel = s.level;
            lab.opacity = 255;
        });

        this._updateBlink(anyCrit && this.crit_blink);
        this._updateTooltip();
    }

    _updateBlink(on) {
        if (on && !this._blinkTimer) {
            this._blinkTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
                this._blinkOn = !this._blinkOn;
                for (let l of this._labels)
                    if (l._vitalsLevel === 2) l.opacity = this._blinkOn ? 255 : 70;
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!on && this._blinkTimer) {
            GLib.source_remove(this._blinkTimer);
            this._blinkTimer = 0;
            this._blinkOn = true;
        }
    }

    _updateTooltip() {
        let d = this._data, g = this._gpu, lines = [];
        let t = c => this.temp_unit === "f" ? Math.round(c * 9 / 5 + 32) + " °F" : c + " °C";
        let cpu = [];
        if (d.cpu !== null && d.cpu !== undefined) cpu.push(d.cpu + "%");
        if (d.cputemp !== null && d.cputemp !== undefined) cpu.push(t(d.cputemp));
        if (cpu.length) lines.push(_("CPU") + "   " + cpu.join("   "));
        if (g) {
            let gp = [];
            if (g.util !== null) gp.push(g.util + "%");
            if (g.temp !== null) gp.push(t(g.temp));
            if (g.power !== null) gp.push(g.power + " W");
            lines.push(_("GPU") + "   " + gp.join("   ") + (g.name ? "   (" + g.name + ")" : ""));
            if (g.vramTotalMB) lines.push(_("VRAM") + "   " + g.vramUsedMB + " / " + g.vramTotalMB + " MiB   (" + g.vram + "%)");
        }
        if (d.ramTotalMB) lines.push(_("RAM") + "   " + (d.ramUsedMB / 1024).toFixed(1) + " / " + (d.ramTotalMB / 1024).toFixed(1) + " GiB   (" + d.ram + "%)");
        if (d.swapTotalMB) lines.push(_("Swap") + "   " + (d.swapUsedMB / 1024).toFixed(1) + " / " + (d.swapTotalMB / 1024).toFixed(1) + " GiB");
        if (d.drivetemp !== null && d.drivetemp !== undefined) lines.push((this._driveIsNvme ? _("SSD") : _("Drive")) + "   " + t(d.drivetemp));
        if (d.disk !== undefined) lines.push(_("Disk   %d%% full,  %s GB free").format(d.disk, d.diskFreeGB.toFixed(0)));
        if (d.net) lines.push(_("Network") + "   ↓ " + formatRate(d.net.down) + "B/s   ↑ " + formatRate(d.net.up) + "B/s");
        this.set_applet_tooltip(lines.length ? lines.join("\n") : _("System Vitals"));
    }

    // ---------- Cinnamon hooks ----------

    _onSettingsChanged(key) {
        if (key === "gpu-source") this._gpu = null;
        if (key === "refresh-interval") { this._startTimer(); return; }
        this._render();
    }

    on_orientation_changed(orientation) {
        this._vertical = orientation === St.Side.LEFT || orientation === St.Side.RIGHT;
        this._box.vertical = this._vertical;
        this._render();
    }

    on_applet_clicked(event) {
        let cmd = (this.click_command || "").trim();
        if (!cmd) return;
        let argv = null;
        try {
            argv = GLib.shell_parse_argv(cmd)[1];
        } catch (e) {
            global.logError(`${UUID}: can't read click command "${cmd}": ${e}`);
            return;
        }
        // If the chosen program isn't installed, open whichever system monitor is.
        if (!GLib.find_program_in_path(argv[0])) argv = this._fallbackMonitor();
        if (argv) Util.spawn(argv);
    }

    _fallbackMonitor() {
        for (let app of ["gnome-system-monitor", "mate-system-monitor", "xfce4-taskmanager", "missioncenter"])
            if (GLib.find_program_in_path(app)) return [app];
        let term = GLib.find_program_in_path("x-terminal-emulator") ? "x-terminal-emulator" : null;
        if (!term) return null;
        for (let tool of ["btop", "htop", "top"])
            if (GLib.find_program_in_path(tool)) return [term, "-e", tool];
        return null;
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        this._cancellable.cancel();
        if (this._timer) { GLib.source_remove(this._timer); this._timer = 0; }
        this._updateBlink(false);
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new SystemVitalsApplet(metadata, orientation, panelHeight, instanceId);
}
