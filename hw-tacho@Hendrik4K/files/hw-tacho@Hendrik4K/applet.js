// Hardware Tacho: tiny gauges in the Cinnamon panel – GPU load, VRAM, CPU load, RAM.
// The load arcs are green and their tip turns yellow the closer the temperature gets to the
// throttling limit; the tip glows orange and a flickering flame appears while the chip is
// throttled because of heat. A yellow star on the needle hub means the power limit is reached.
// The memory arcs (VRAM, RAM) are lilac and run out into pink as they fill up.
// Hovering over GPU or CPU shows the temperature instead of the label.
// All values come straight from /sys and /proc – no helper programs, no root. Files are read
// asynchronously, so the panel never waits for a sensor.
//
// Light on resources: one timer (default every 2 s), sensors of hidden sections are not read,
// gauges only repaint when what they show actually changed, and the needle animation stops
// as soon as the needles are at rest.
const Applet = imports.ui.applet;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Clutter = imports.gi.Clutter;
const Cairo = imports.cairo;
const Tooltips = imports.ui.tooltips;
const Settings = imports.ui.settings;
const Util = imports.misc.util;
const Gettext = imports.gettext;

const UUID = "hw-tacho@Hendrik4K";
Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + "/locale");
function _(str) {
    return Gettext.dgettext(UUID, str);
}

// "{name} {temp} °C" + {name: "GPU", temp: 80} -> "GPU 80 °C" (named placeholders are easier to translate)
function fill(str, values) {
    return str.replace(/\{(\w+)\}/g, (m, key) => (key in values ? String(values[key]) : m));
}

const GAUGE_W = 36;
const GAUGE_H = 28;
const GAUGE_ZOOM = 32 / 28;   // gauges as high as the 32 px panel icons; drawing stays in 36×28
const FLAME_W = 10;
const FLAME_H = 12;
const HOLD_MS = 3000;         // flame and star stay this long, so they do not flicker on and off
const FLAME_FRAME_MS = 70;
const ANIM_FRAME_MS = 40;
const POWER_AMBER = [0.95, 0.7, 0.16];
const GLOW_ORANGE = [1.0, 0.45, 0.08];   // tip of the load arc while throttling because of heat

// Label "GPU"/"CPU"; while hovering the temperature, as large as fits into the label's width
let F = 1;   // grows with the panel height (40 px = 1)
function labelStyle() {
    return `font-size: ${(7.5 * F).toFixed(1)}pt; font-weight: bold; opacity: 0.8; text-align: center;`;
}
const LABEL_HOVER_PT = [10.5, 10, 9.5, 9, 8.5, 8, 7.5];

// Idle temperatures (°C): from here the tip fades from green to yellow, reaching yellow at the
// throttling temperature (GPU: hotspot limit from temp*_crit, CPU: Tjmax)
const GPU_IDLE = 50;
const CPU_IDLE = 45;
// GPU heat throttling only counts this close to a sensor's limit (temp*_crit)
const GPU_THERMAL_MARGIN = 15;
// the tooltip warns this many °C before the limit, before throttling starts
const WARN_MARGIN = 10;
const MEM_LILAC = [0.66, 0.47, 0.96];
const MEM_PINK = [1.0, 0.45, 0.78];

// Bits in indep_throttle_status (amdgpu SMU_THROTTLER_*): [from, to, kind, name, sensor]
const THROTTLE_REASONS = [
    [0, 15, "power"],                        // PPT: power draw (watts) at the limit
    [16, 31, "current"],                     // TDC/EDC: current (amps) at the limit
    [32, 32, "temp", _("GPU"), "edge"],
    [33, 33, "temp", _("Core"), "edge"],
    [34, 34, "temp", _("Memory"), "mem"],
    [35, 35, "temp", _("Chip"), "edge"],
    [36, 36, "temp", _("Hotspot"), "junction"],
    [37, 37, "temp", _("SoC")],
    [38, 41, "temp", _("Voltage regulator")],
    [42, 43, "temp", _("Coolant")],
    [44, 45, "temp", _("Voltage regulator")],
    [48, 49, "temp", _("Mainboard (PROCHOT)")],
];

// programs opened by a click, first one found wins (can be overridden in the settings)
const MONITORS = ["gnome-system-monitor", "mate-system-monitor", "xfce4-taskmanager",
                  "missioncenter", "plasma-systemmonitor", "ksysguard"];

const DECODER = new TextDecoder();
const MEM_TOTAL_RE = /^MemTotal:\s+(\d+)/m;
const MEM_AVAIL_RE = /^MemAvailable:\s+(\d+)/m;

let ONE_DECIMAL;
try {
    ONE_DECIMAL = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
} catch (e) {
    ONE_DECIMAL = { format: (n) => n.toFixed(1) };
}

// whole file as bytes, or null; asynchronous, so the panel never blocks on a slow sensor
function readBytes(path) {
    return new Promise((resolve) => {
        try {
            Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
                try {
                    const [ok, bytes] = file.load_contents_finish(res);
                    resolve(ok ? bytes : null);
                } catch (e) {
                    resolve(null);
                }
            });
        } catch (e) {
            resolve(null);
        }
    });
}

async function readText(path) {
    const bytes = await readBytes(path);
    return bytes ? DECODER.decode(bytes).trim() : null;
}

async function readNum(path) {
    const t = await readText(path);
    const n = t === null ? NaN : Number(t);
    return Number.isFinite(n) ? n : null;
}

function listDir(path) {
    const names = [];
    try {
        const dir = GLib.Dir.open(path, 0);
        let name;
        while ((name = dir.read_name()) !== null) names.push(name);
        dir.close();
    } catch (e) {}
    return names;
}

async function hwmonByName(names) {
    for (const h of listDir("/sys/class/hwmon")) {
        const p = `/sys/class/hwmon/${h}`;
        if (names.includes(await readText(`${p}/name`))) return p;
    }
    return null;
}

// temperature sensors of a hwmon by label: {edge: ".../temp1_input", ...}
async function tempInputs(hwmon) {
    const map = {};
    for (const f of listDir(hwmon)) {
        const m = f.match(/^(temp\d+)_label$/);
        if (m) map[await readText(`${hwmon}/${f}`)] = `${hwmon}/${m[1]}_input`;
    }
    return map;
}

async function readTemp(path) {
    const v = path ? await readNum(path) : null;
    return v === null ? null : v / 1000;
}

// 0..1 within [cool, hot] -> colour from green (hue 120°) to yellow (52°)
function tempColor(temp, [cool, hot]) {
    if (temp === null) return [0.55, 0.6, 0.68];
    const f = Math.min(Math.max((temp - cool) / (hot - cool), 0), 1);
    const h = 120 - 68 * f, s = 0.75 + 0.15 * f, l = 0.5 + 0.03 * f;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const c = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [c(0), c(8), c(4)];
}

const IDLE_GREEN = tempColor(0, [0, 1]);

// tip of a load arc: temperature gradient, glowing orange while the flame is shown
function tipColor(temp, range, flame) {
    return flame.burning ? GLOW_ORANGE : tempColor(temp, range);
}

function mixColor(a, b, t) {
    return a.map((c, i) => c + (b[i] - c) * t);
}

// "Hotspot 112 °C – 2 °C above max (110 °C)"; rounded first, so the numbers in the text add up
function limitText(name, temp, max) {
    const v = { name, temp: Math.round(temp), max: Math.round(max) };
    v.diff = Math.abs(v.temp - v.max);
    if (v.temp > v.max) return fill(_("{name} {temp} °C – {diff} °C above max ({max} °C)"), v);
    if (v.temp < v.max) return fill(_("{name} {temp} °C – {diff} °C below max ({max} °C)"), v);
    return fill(_("{name} {temp} °C – exactly at max ({max} °C)"), v);
}

// "Temperature 85 °C – 4 °C left to max (89 °C)"
function warnText(name, temp, max) {
    const v = { name, temp: Math.round(temp), max: Math.round(max) };
    v.left = v.max - v.temp;
    return v.left > 0 ? fill(_("{name} {temp} °C – {left} °C left to max ({max} °C)"), v)
                      : limitText(name, temp, max);
}

// --- Sensors ----------------------------------------------------------------

// AMD Radeon via amdgpu sysfs; other GPUs (NVIDIA, Intel) do not offer these files,
// then the GPU section simply stays hidden.
class GpuSensor {
    // finds the card once at start
    async init() {
        // the card with the most VRAM is the dedicated one (not the integrated graphics)
        let best = 0;
        for (const c of listDir("/sys/class/drm")) {
            if (!/^card\d+$/.test(c)) continue;
            const dev = `/sys/class/drm/${c}/device`;
            const total = (await readNum(`${dev}/mem_info_vram_total`)) || 0;
            if (total > best) {
                best = total;
                this.dev = dev;
            }
        }
        if (!this.dev) return;
        this.vramTotal = best;   // does not change, read once
        const hw = listDir(`${this.dev}/hwmon`)[0];
        this.hwmon = hw ? `${this.dev}/hwmon/${hw}` : null;
        this.temps = this.hwmon ? await tempInputs(this.hwmon) : {};
        this.crit = {};
        for (const [label, input] of Object.entries(this.temps))
            this.crit[label] = await readTemp(input.replace(/_input$/, "_crit"));
        this.throttleTemp = this.crit.junction || this.crit.edge || 110;
        const cap = this.hwmon ? await readNum(`${this.hwmon}/power1_cap`) : null;
        this.powerCap = cap ? cap / 1e6 : null;
        this.powerPath = this.hwmon ? `${this.hwmon}/power1_average` : null;
    }

    // RX 7000 cards report hotspot throttling at ~50 °C when idle; only believe it close to the limit
    _nearThermalLimit(r) {
        const temps = { edge: r.edge, junction: r.hotspot, mem: r.mem };
        const known = Object.keys(temps).filter((l) => this.crit[l] && temps[l] !== null);
        if (!known.length) return true;
        return known.some((l) => temps[l] >= this.crit[l] - GPU_THERMAL_MARGIN);
    }

    async read() {
        if (!this.dev) return null;
        const d = this.dev;
        const [load, vramUsed, edge, hotspot, mem, metrics] = await Promise.all([
            readNum(`${d}/gpu_busy_percent`), readNum(`${d}/mem_info_vram_used`),
            readTemp(this.temps.edge), readTemp(this.temps.junction), readTemp(this.temps.mem),
            readBytes(`${d}/gpu_metrics`)]);
        const r = { load, vramUsed, vramTotal: this.vramTotal, edge, hotspot, mem, reasons: [] };
        const hits = this._parseMetrics(r, metrics);
        // the power draw is only read when it is needed for the text
        const power = hits.some((h) => h[0] === "power") && this.powerPath ? await readNum(this.powerPath) : null;
        r.reasons = hits.map(([kind, name, sensor]) => ({ text: this._reasonText(r, kind, name, sensor, power),
                                                          thermal: kind === "temp", sensor }));
        if (!this._nearThermalLimit(r)) r.reasons = r.reasons.filter((x) => !x.thermal);

        // early warning for sensors close to their limit that are not already a throttling reason
        r.warnings = [];
        const reported = new Set(r.reasons.map((x) => x.sensor));
        for (const [sensor, name, temp] of [["edge", _("Chip"), r.edge], ["junction", _("Hotspot"), r.hotspot],
                                            ["mem", _("Memory"), r.mem]]) {
            const max = this.crit[sensor];
            if (temp !== null && max && temp >= max - WARN_MARGIN && !reported.has(sensor))
                r.warnings.push(warnText(name, temp, max));
        }
        return r;
    }

    // gpu_metrics v1.3: smoothed load (written into r) and why the GPU is throttled ([kind, name, sensor] list)
    _parseMetrics(r, bytes) {
        const hits = [];
        if (!bytes || bytes.length < 120) return hits;
        const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (v.getUint8(2) !== 1 || v.getUint8(3) !== 3) return hits;
        const activity = v.getUint16(16, true);
        if (activity <= 100) r.load = activity;
        const lo = v.getUint32(112, true), hi = v.getUint32(116, true);
        if (lo === 0xffffffff && hi === 0xffffffff) return hits;
        const bit = (n) => (n < 32 ? (lo >>> n) & 1 : (hi >>> (n - 32)) & 1);
        for (const [from, to, kind, name, sensor] of THROTTLE_REASONS) {
            for (let n = from; n <= to; n++) {
                if (bit(n)) {
                    hits.push([kind, name, sensor]);
                    break;
                }
            }
        }
        return hits;
    }

    _reasonText(r, kind, name, sensor, p) {
        if (kind === "power") {
            return p !== null && this.powerCap
                ? fill(_("Max. power reached: {power} of {cap} W"),
                       { power: Math.round(p / 1e6), cap: Math.round(this.powerCap) })
                : _("Max. power (watts) reached");
        }
        if (kind === "current")
            return _("Max. current (amps) of the power supply reached");
        const temp = { edge: r.edge, junction: r.hotspot, mem: r.mem }[sensor];
        const max = sensor && this.crit[sensor];
        return temp != null && max ? limitText(name, temp, max) : fill(_("{name} too hot"), { name });
    }
}

// AMD Ryzen (k10temp/zenpower), Intel (coretemp) and Raspberry Pi (cpu_thermal)
class CpuSensor {
    // finds the temperature sensor once at start
    async init() {
        const hw = await hwmonByName(["k10temp", "zenpower", "coretemp"]);
        const temps = hw ? await tempInputs(hw) : {};
        this.tempPath = temps.Tctl || temps["Package id 0"] || temps.Tdie || temps["Core 0"] || null;
        // Intel reports its limit itself (temp*_crit); Ryzen does not: X3D models throttle at 89 °C, the others at 95 °C
        const crit = this.tempPath ? await readTemp(this.tempPath.replace(/_input$/, "_crit")) : null;
        const model = ((await readText("/proc/cpuinfo")) || "").match(/model name\s*:\s*(.*)/);
        if (crit && crit >= 60 && crit <= 125) this.tjmax = crit;
        else this.tjmax = model && /X3D/.test(model[1]) ? 89 : 95;
        // Raspberry Pi: one unlabelled sensor, the firmware throttles from 85 °C
        const pi = !this.tempPath && await hwmonByName(["cpu_thermal"]);
        if (pi) {
            this.tempPath = `${pi}/temp1_input`;
            this.tjmax = 85;
        }
        this.prev = null;
    }

    async read(withRam) {
        const [statText, temp, mem] = await Promise.all([
            readText("/proc/stat"), readTemp(this.tempPath), withRam ? readText("/proc/meminfo") : null]);
        const stat = (statText || "").split("\n", 1)[0].split(/\s+/).slice(1).map(Number);
        const idle = stat[3] + (stat[4] || 0);
        const total = stat.slice(0, 8).reduce((a, b) => a + (b || 0), 0);
        let load = null;
        if (this.prev && total > this.prev.total)
            load = 100 * (1 - (idle - this.prev.idle) / (total - this.prev.total));
        this.prev = { idle, total };

        const reasons = [], warnings = [];
        if (temp !== null && temp >= this.tjmax - 2)
            reasons.push({ text: limitText(_("Temperature"), temp, this.tjmax), thermal: true });
        else if (temp !== null && temp >= this.tjmax - WARN_MARGIN)
            warnings.push(warnText(_("Temperature"), temp, this.tjmax));

        // used = total - available (cache the system can free at once does not count)
        let ramUsed = null, ramTotal = null;
        if (mem) {
            const t = mem.match(MEM_TOTAL_RE), a = mem.match(MEM_AVAIL_RE);
            if (t && a) {
                ramTotal = Number(t[1]) * 1024;
                ramUsed = ramTotal - Number(a[1]) * 1024;
            }
        }
        return { load, temp, reasons, warnings, ramUsed, ramTotal };
    }
}

// --- Display ----------------------------------------------------------------

class Gauge {
    constructor() {
        this.value = 0;      // target value 0..100
        this.shown = 0;      // value on screen, follows smoothly
        this.color = tempColor(null, [0, 1]);
        this.tip = null;
        this.star = false;   // power limit: yellow star on the needle hub
        this.text = "–";
        this._key = "";
        this.actor = new St.DrawingArea({ y_align: Clutter.ActorAlign.CENTER });
        this.resize();
        this.actor.connect("repaint", (area) => this._repaint(area));
    }

    resize() {
        const s = global.ui_scale || 1;
        this.actor.set_size(Math.round(GAUGE_W * GAUGE_ZOOM * F * s), Math.round(GAUGE_H * GAUGE_ZOOM * F * s));
    }

    // tip: colour the last part of the arc fades into (otherwise one colour).
    // Returns true if the needle has to move; repaints only when something visible changed.
    set(value, color, text, tip = null, smooth = true) {
        const v = value === null ? 0 : Math.round(Math.min(Math.max(value, 0), 100) * 2) / 2;
        const key = `${v}|${color}|${tip}|${text}|${this.star}`;
        if (key === this._key) return this.shown !== this.value;
        this._key = key;
        this.value = v;
        this.color = color;
        this.tip = tip;
        this.text = text;
        if (!smooth) this.shown = v;
        this.actor.queue_repaint();
        return this.shown !== this.value;
    }

    // one step towards the target; true while there is still movement
    step() {
        const diff = this.value - this.shown;
        if (diff === 0) return false;
        this.shown = Math.abs(diff) < 0.5 ? this.value : this.shown + diff * 0.3;
        this.actor.queue_repaint();
        return this.shown !== this.value;
    }

    // gradient over the last part of the arc from this.color to this.tip
    _tipGradient(cx, cy, r, end) {
        const start = Math.max(Math.PI, end - 0.35 * Math.PI);
        const pat = new Cairo.LinearGradient(cx + r * Math.cos(start), cy + r * Math.sin(start),
                                             cx + r * Math.cos(end), cy + r * Math.sin(end));
        pat.addColorStopRGBA(0, ...this.color, 1);
        pat.addColorStopRGBA(1, ...this.tip, 1);
        return pat;
    }

    _repaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        cr.scale(w / GAUGE_W, h / GAUGE_H);
        const fg = area.get_theme_node().get_foreground_color();
        const [fr, fgc, fb] = [fg.red / 255, fg.green / 255, fg.blue / 255];
        const cx = GAUGE_W / 2, cy = 16, r = 13;
        const f = this.shown / 100;

        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(3);
        cr.setSourceRGBA(fr, fgc, fb, 0.18);
        cr.arc(cx, cy, r, Math.PI, 2 * Math.PI);
        cr.stroke();
        if (f > 0.005) {
            const end = Math.PI * (1 + f);
            if (this.tip) cr.setSource(this._tipGradient(cx, cy, r, end));
            else cr.setSourceRGBA(...this.color, 1);
            cr.arc(cx, cy, r, Math.PI, end);
            cr.stroke();
        }

        // scale ticks at 0/25/50/75/100 %
        cr.setLineWidth(1);
        cr.setSourceRGBA(fr, fgc, fb, 0.35);
        for (let i = 0; i <= 4; i++) {
            const a = Math.PI * (1 + i / 4);
            cr.moveTo(cx + (r - 3.5) * Math.cos(a), cy + (r - 3.5) * Math.sin(a));
            cr.lineTo(cx + (r - 5.5) * Math.cos(a), cy + (r - 5.5) * Math.sin(a));
        }
        cr.stroke();

        // needle
        const a = Math.PI * (1 + f);
        cr.setLineWidth(1.6);
        cr.setSourceRGBA(fr, fgc, fb, 0.95);
        cr.moveTo(cx, cy);
        cr.lineTo(cx + (r - 3) * Math.cos(a), cy + (r - 3) * Math.sin(a));
        cr.stroke();
        if (this.star) {
            // power or current limit: five-pointed star instead of the hub dot, with a dark outline
            for (let i = 0; i < 10; i++) {
                const sr = i % 2 ? 2.2 : 5.2;
                const sa = -Math.PI / 2 + i * Math.PI / 5;
                cr.lineTo(cx + sr * Math.cos(sa), cy - 0.6 + sr * Math.sin(sa));
            }
            cr.closePath();
            cr.setSourceRGBA(0.08, 0.08, 0.1, 0.8);
            cr.setLineWidth(1.4);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.strokePreserve();
            cr.setSourceRGBA(...POWER_AMBER, 1);
            cr.fill();
        } else {
            cr.arc(cx, cy, 2.2, 0, 2 * Math.PI);
            cr.fill();
        }

        // digital value below the needle: bottom-aligned, growing up to the needle hub
        cr.selectFontFace("Sans", Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
        cr.setFontSize(10);
        cr.setSourceRGBA(fr, fgc, fb, 0.9);
        const ext = cr.textExtents(this.text);
        cr.moveTo(cx - ext.width / 2 - ext.xBearing, GAUGE_H - 1);
        cr.showText(this.text);
        cr.$dispose();
    }
}

// Heat throttling: a flickering flame below the label. The power limit sets `power`,
// which the applet shows as a star on the needle hub of the load gauge.
class Flame {
    constructor() {
        this.burning = false;
        this.power = false;
        this.until = 0;
        this.powerUntil = 0;
        this._flicker = 0;
        this.actor = new St.DrawingArea({ x_align: Clutter.ActorAlign.CENTER });
        this.resize();
        this.actor.connect("repaint", (area) => this._repaint(area));
        this.actor.hide();   // without throttling the label stays centred
    }

    resize() {
        const s = global.ui_scale || 1;
        this.actor.set_size(Math.round(FLAME_W * F * s), Math.round(FLAME_H * F * s));
    }

    // reasons of the current reading; flame and star stay a little after they are gone
    update(reasons, now) {
        if (reasons.some((r) => r.thermal)) this.until = now + HOLD_MS;
        if (reasons.some((r) => !r.thermal)) this.powerUntil = now + HOLD_MS;
        this.power = now <= this.powerUntil;
        const burning = now <= this.until;
        if (burning === this.burning) return;
        this.burning = burning;
        this.actor.visible = burning;
        this.actor.queue_repaint();
        // the flicker timer only runs while the flame is visible
        if (burning && !this._flicker)
            this._flicker = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FLAME_FRAME_MS, () => {
                if (!this.burning) {
                    this._flicker = 0;
                    return GLib.SOURCE_REMOVE;
                }
                this.actor.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
    }

    destroy() {
        if (this._flicker) GLib.source_remove(this._flicker);
        this._flicker = 0;
    }

    _repaint(area) {
        const cr = area.get_context();
        if (this.burning) {
            const [w, h] = area.get_surface_size();
            cr.scale(w / FLAME_W, h / FLAME_H);
            const cx = FLAME_W / 2, bottom = FLAME_H - 0.4;
            const t = Date.now() / 1000;
            const sway = 0.9 * Math.sin(t * 9.3) + 0.4 * Math.sin(t * 23.1);   // the tip dances sideways
            const lift = 0.6 * Math.sin(t * 13.7);                             // and a little up and down
            const flame = (width, tipY, dx) => {
                cr.moveTo(cx + dx, tipY);
                cr.curveTo(cx + dx * 0.4 + width * 0.25, tipY + 2.5, cx + width, bottom - 5, cx + width * 0.9, bottom - 2.6);
                cr.curveTo(cx + width * 0.8, bottom - 0.6, cx + width * 0.35, bottom, cx, bottom);
                cr.curveTo(cx - width * 0.35, bottom, cx - width * 0.8, bottom - 0.6, cx - width * 0.9, bottom - 2.6);
                cr.curveTo(cx - width, bottom - 5, cx + dx * 0.4 - width * 0.25, tipY + 2.5, cx + dx, tipY);
                cr.closePath();
            };
            // outside: from yellow at the bottom via orange to red at the tip
            const outer = new Cairo.LinearGradient(0, bottom, 0, 0);
            outer.addColorStopRGBA(0, 1.0, 0.85, 0.2, 1);
            outer.addColorStopRGBA(0.45, 1.0, 0.45, 0.05, 1);
            outer.addColorStopRGBA(1, 0.9, 0.1, 0.05, 0.95);
            flame(4.6, 0.6 + lift, sway);
            cr.setSource(outer);
            cr.fill();
            // inside: bright core
            const inner = new Cairo.LinearGradient(0, bottom, 0, 4);
            inner.addColorStopRGBA(0, 1.0, 1.0, 0.85, 1);
            inner.addColorStopRGBA(1, 1.0, 0.8, 0.2, 0.9);
            flame(2.2, 5.2 + lift * 0.6, sway * 0.6);
            cr.setSource(inner);
            cr.fill();
        }
        cr.$dispose();
    }
}

class HwTachoApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        F = Math.max(1, panelHeight / (40 * (global.ui_scale || 1)));
        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);

        this.showGpu = true;
        this.showCpu = true;
        this.showMemory = true;
        this.interval = 2;
        this.smooth = true;
        this.clickCommand = "";
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind("show-gpu", "showGpu", () => this._applyVisibility());
        this.settings.bind("show-cpu", "showCpu", () => this._applyVisibility());
        this.settings.bind("show-memory", "showMemory", () => this._applyVisibility());
        this.settings.bind("update-interval", "interval", () => this._startTimer());
        this.settings.bind("smooth", "smooth");
        this.settings.bind("click-command", "clickCommand");

        this.gpu = new GpuSensor();
        this.cpu = new CpuSensor();
        this.sensorsReady = false;

        this.box = new St.BoxLayout({ style: "spacing: 2px; padding: 0 6px;" });
        this.actor.add_child(this.box);
        this.gpuLoad = new Gauge();
        this.vram = new Gauge();
        this.gpuFlame = new Flame();
        this.cpuLoad = new Gauge();
        this.cpuFlame = new Flame();
        this.ram = new Gauge();
        this.gpuSection = this._section(orientation, "GPU", this.gpuFlame, [this.gpuLoad, this.vram]);
        this.cpuSection = this._section(orientation, "CPU", this.cpuFlame, [this.cpuLoad, this.ram]);
        this.box.add_child(this.gpuSection.actor);
        this.box.add_child(this.cpuSection.actor);
        this.gauges = [this.gpuLoad, this.vram, this.cpuLoad, this.ram];

        this._applyVisibility();
        this._initSensors();
    }

    // finds the sensors in the background; the gauges start once that is done
    async _initSensors() {
        try {
            await Promise.all([this.gpu.init(), this.cpu.init()]);
        } catch (e) {
            global.logError(`${UUID}: ${e}`);
        }
        if (this.removed) return;
        this.sensorsReady = true;
        this._applyVisibility();
        this._startTimer();
    }

    // which sections are shown: GPU only with an AMD card; if everything is switched off, CPU stays
    _applyVisibility() {
        this.gpuVisible = this.showGpu && !!this.gpu.dev;
        this.cpuVisible = this.showCpu || !this.gpuVisible;
        this.gpuSection.actor.visible = this.gpuVisible;
        this.cpuSection.actor.visible = this.cpuVisible;
        this.vram.actor.visible = this.showMemory;
        this.ram.actor.visible = this.showMemory;
        this.cpuSection.actor.set_style(this.gpuVisible ? "spacing: 2px; margin-left: 6px;" : "spacing: 2px;");
        this._update();
    }

    _startTimer() {
        if (!this.sensorsReady) return;
        if (this._timer) GLib.source_remove(this._timer);
        const seconds = Math.min(Math.max(Number(this.interval) || 2, 1), 10);
        // timeout_add_seconds lets the system bundle wakeups with other timers
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // opens the program from the settings, or else the first system monitor that is installed
    on_applet_clicked() {
        const cmd = (this.clickCommand || "").trim();
        if (cmd) {
            try {
                Util.spawn(GLib.shell_parse_argv(cmd)[1]);
            } catch (e) {
                global.logError(`${UUID}: ${e}`);
            }
            return;
        }
        for (const program of MONITORS) {
            try {
                Util.trySpawn([program]);
                return;
            } catch (e) {}   // not installed, try the next one
        }
    }

    // panel made higher/lower: gauges, flames and labels grow with it
    on_panel_height_changed() {
        F = Math.max(1, this._panelHeight / (40 * (global.ui_scale || 1)));
        for (const g of this.gauges) g.resize();
        for (const fl of [this.gpuFlame, this.cpuFlame]) fl.resize();
        for (const sec of [this.gpuSection, this.cpuSection]) {
            sec.width = 0;
            sec.shownLabel = null;
            sec.label.set_width(-1);
            sec.label.set_style(labelStyle());
        }
    }

    // Label with the flame below it and the gauges next to it; each section has its own tooltip,
    // depending on whether the mouse is over GPU or CPU. While hovering, the label shows the temperature.
    _section(orientation, text, flame, gauges) {
        const section = { actor: new St.BoxLayout({ reactive: true, track_hover: true, style: "spacing: 2px;" }),
                          _applet: this, name: text, temp: null, shownLabel: null, tipText: null };
        const col = new St.BoxLayout({ vertical: true, y_align: Clutter.ActorAlign.CENTER });
        section.label = new St.Label({ text, x_align: Clutter.ActorAlign.CENTER, style: labelStyle() });
        col.add_child(section.label);
        col.add_child(flame.actor);
        section.actor.connect("notify::hover", () => this._setLabel(section));
        section.actor.add_child(col);
        for (const gauge of gauges) section.actor.add_child(gauge.actor);
        section.tooltip = new Tooltips.PanelItemTooltip(section, "", orientation);
        return section;
    }

    // "GPU"/"CPU", while hovering the current temperature ("62°"). The label keeps the width of
    // "GPU"/"CPU" (nothing next to it shifts); the number gets as large as fits into that width.
    // Only touches the label when the text actually changes (style changes cost a relayout).
    _setLabel(section) {
        const hover = section.actor.hover && section.temp !== null;
        const label = section.label;
        if (!section.width && label.mapped && !hover) {
            label.set_text(section.name);
            section.width = label.get_preferred_width(-1)[1];
            section.shownLabel = section.name;
        }
        const want = hover ? `${Math.round(section.temp)}°` : section.name;
        if (want === section.shownLabel) return;
        section.shownLabel = want;
        if (!hover) {
            label.set_style(labelStyle());
            label.set_text(section.name);
            if (section.width) label.set_width(section.width);
            return;
        }
        label.set_text(want);
        if (!section.width) return;
        label.set_width(-1);   // briefly without a fixed width for measuring
        for (const pt of LABEL_HOVER_PT) {
            label.set_style(`font-size: ${(pt * F).toFixed(1)}pt; font-weight: bold; opacity: 0.95; text-align: center;`);
            if (label.get_preferred_width(-1)[1] <= section.width) break;
        }
        label.set_width(section.width);
    }

    // from 30 % use the tip turns pink, fully pink at 95 %
    _setMemory(gauge, used, total) {
        if (used === null || !total) return gauge.set(null, MEM_LILAC, "–", null, this.smooth);
        const pct = 100 * used / total;
        const pink = Math.round(Math.min(Math.max((pct / 100 - 0.3) / 0.65, 0), 1) * 20) / 20;
        return gauge.set(pct, MEM_LILAC, `${ONE_DECIMAL.format(used / 2 ** 30)}G`,
                         mixColor(MEM_LILAC, MEM_PINK, pink), this.smooth);
    }

    // throttling reasons (🔥 heat, ★ power limit) and early warnings (⚠); if both are empty there is no tooltip
    _setInfo(section, name, reasons, warnings) {
        const lines = [...reasons.map((r) => `${name} ${r.thermal ? "🔥" : "★"} ${r.text}`),
                       ...warnings.map((w) => `${name} ⚠ ${w}`)];
        const text = lines.join("\n");
        if (text === section.tipText) return;
        section.tipText = text;
        section.tooltip.set_text(text);
        if (!lines.length) section.tooltip.hide();
    }

    // reads all shown sensors in the background, then updates the gauges; never runs twice at the same time
    async _update() {
        if (!this.sensorsReady || this.updating) return;
        this.updating = true;
        try {
            const [g, c] = await Promise.all([this.gpuVisible ? this.gpu.read() : null,
                                              this.cpuVisible ? this.cpu.read(this.showMemory) : null]);
            if (!this.removed) this._show(g, c);
        } catch (e) {
            global.logError(`${UUID}: ${e}`);
        } finally {
            this.updating = false;
        }
    }

    _show(g, c) {
        const now = Date.now();
        let moving = false;

        if (g) {
            this.gpuFlame.update(g.reasons, now);
            this.gpuLoad.star = this.gpuFlame.power;
            moving = this.gpuLoad.set(g.load, IDLE_GREEN, g.load === null ? "–" : `${Math.round(g.load)}%`,
                                      tipColor(g.hotspot ?? g.edge, [GPU_IDLE, this.gpu.throttleTemp], this.gpuFlame),
                                      this.smooth) || moving;
            if (this.showMemory) moving = this._setMemory(this.vram, g.vramUsed, g.vramTotal) || moving;
            this._setInfo(this.gpuSection, "GPU", g.reasons, g.warnings);
            this.gpuSection.temp = g.edge ?? g.hotspot;   // chip temperature, as most programs show it
            this._setLabel(this.gpuSection);
        }

        if (c) {
            this.cpuFlame.update(c.reasons, now);
            this.cpuLoad.star = this.cpuFlame.power;
            moving = this.cpuLoad.set(c.load, IDLE_GREEN, c.load === null ? "–" : `${Math.round(c.load)}%`,
                                      tipColor(c.temp, [CPU_IDLE, this.cpu.tjmax], this.cpuFlame),
                                      this.smooth) || moving;
            if (this.showMemory) moving = this._setMemory(this.ram, c.ramUsed, c.ramTotal) || moving;
            this._setInfo(this.cpuSection, "CPU", c.reasons, c.warnings);
            this.cpuSection.temp = c.temp;
            this._setLabel(this.cpuSection);
        }

        if (moving && this.smooth) this._animate();
    }

    // needle animation: runs only while a needle is moving and then stops by itself
    _animate() {
        if (this._anim) return;
        this._anim = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ANIM_FRAME_MS, () => {
            let moving = false;
            for (const gauge of this.gauges) moving = gauge.step() || moving;
            if (moving) return GLib.SOURCE_CONTINUE;
            this._anim = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    on_applet_removed_from_panel() {
        this.removed = true;
        if (this._timer) GLib.source_remove(this._timer);
        if (this._anim) GLib.source_remove(this._anim);
        this._timer = this._anim = 0;
        this.gpuFlame.destroy();
        this.cpuFlame.destroy();
        this.gpuSection.tooltip.destroy();
        this.cpuSection.tooltip.destroy();
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new HwTachoApplet(metadata, orientation, panelHeight, instanceId);
}
