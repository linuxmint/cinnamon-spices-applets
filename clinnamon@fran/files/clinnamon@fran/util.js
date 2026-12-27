/*
 * Clinnamon — shared helpers: i18n, formatting, themes, small widgets
 */

const Tooltips = imports.ui.tooltips;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const UUID = "clinnamon@fran";

// The applet's own files: the way of Cinnamon 6.8, or the older one that 6.6 still needs.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const local = name => (Me ? Me[name] : require("./" + name + ".js")).exports_;
const I18n = local("i18n");
const _ = I18n._;
const setLanguage = I18n.setLanguage;
const getLocale = I18n.getLocale;
const setDirection = I18n.setDirection;
const isRtl = I18n.isRtl;

/* "%s of %s"; a translation that needs another order writes %2$s … %1$s */
function fmt(s, ...args) { let i = 0; return s.replace(/%(?:(\d)\$)?s/g, (m, n) => isolate(String(args[n ? n - 1 : i++]))); }

/* In a right-to-left sentence, keeps a value such as "42 k" or a path in one piece. */
function isolate(s) { return isRtl() ? "\u2068" + s + "\u2069" : s; }

/* ------------------------------------------------------------------ themes */

/* Each theme: background gradient (bg1 → bg2), accent color, muted text.
   tools/themes.py generates the matching CSS from the same values, and
   cairo uses accent/track/pace for the bars drawn in code. */
const THEMES = {
    midnight: { name: "Midnight", bg1: "#262c50", bg2: "#13162c", accent: "#7c91ef" },
    ocean:    { name: "Ocean",    bg1: "#164a5f", bg2: "#0c2734", accent: "#33bdd8" },
    forest:   { name: "Forest",   bg1: "#1c4b2f", bg2: "#0e2317", accent: "#4fca7c" },
    violet:   { name: "Violet",   bg1: "#472b6f", bg2: "#201437", accent: "#b38bf1" },
    rose:     { name: "Rose",     bg1: "#632545", bg2: "#2a0e1d", accent: "#ec63a1" },
    ember:    { name: "Ember",    bg1: "#5f2c1f", bg2: "#27120d", accent: "#e87845" },
    sunset:   { name: "Sunset",   bg1: "#71374c", bg2: "#28142c", accent: "#e9a94e" },
    nord:     { name: "Nord",     bg1: "#3e434f", bg2: "#292d34", accent: "#86b5c3" },
    graphite: { name: "Graphite", bg1: "#2e2f33", bg2: "#17181b", accent: "#d7dae0", brand: "#4f8ff7" },
    contrast: { name: "High contrast", bg1: "#000000", bg2: "#000000", accent: "#ffd60a" },
    light:    { name: "Light",    bg1: "#f7f8fb", bg2: "#e6eaf2", accent: "#5d80e4", light: true },
    paper:    { name: "Paper",    bg1: "#fbf6ec", bg2: "#efe4cf", accent: "#c16334", light: true },
};
const THEME_ORDER = Object.keys(THEMES);
function _hex(h) { return [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16) / 255); }
for (let k in THEMES) {
    let t = THEMES[k];
    t.neutral = _hex(t.accent);
    t.track = t.light ? [0, 0, 0, 0.10] : [1, 1, 1, 0.13];
    t.pace = t.light ? [0, 0, 0, 0.55] : [1, 1, 1, 0.80];
}
function theme(key) { return THEMES[key] || THEMES.midnight; }

/* The name as a wordmark, like "Ly" + "nx": "Clin" in the title colour, "namon"
   in the theme's accent, shading letter by letter into a lighter tint.
   Returns [[text, colour], ...]: one label per piece, coloured by its inline style,
   because St re-applies the CSS colour over Pango markup whenever the style changes. */
function brandPieces(key) {
    let t = theme(key);
    let lead = t.light ? "#151a26" : "#ffffff";
    // a near-white accent (Graphite) would not stand apart from "Clin": use a blue
    let a = _hex(t.brand || t.accent);
    let to = t.light ? a.map(c => c * 0.62) : a.map(c => c + (1 - c) * 0.45);
    let hex = v => "#" + v.map(c => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, "0")).join("");
    let tail = "namon";
    let out = [["Clin", lead]];
    for (let i = 0; i < tail.length; i++) {
        let k = i / (tail.length - 1);
        out.push([tail[i], hex(a.map((c, j) => c + (to[j] - c) * k))]);
    }
    return out;
}

const LEVEL_COLORS = {
    ok: [0.36, 0.78, 0.55],
    warn: [1.00, 0.72, 0.30],
    crit: [1.00, 0.40, 0.40],
};

/* Window size: 0..1 slider value → dimensions in px. */
const SIZE = { minW: 386, maxW: 720, minChatH: 380, maxChatH: 820 };
function sizeFor(v) {
    v = Math.max(0, Math.min(1, v || 0));
    let mon = imports.ui.main.layoutManager.primaryMonitor;
    let maxH = mon ? mon.height - 260 : SIZE.maxChatH;
    return {
        width: Math.round(SIZE.minW + v * (SIZE.maxW - SIZE.minW)),
        chatHeight: Math.round(Math.min(maxH, SIZE.minChatH + v * (SIZE.maxChatH - SIZE.minChatH))),
    };
}

/* ------------------------------------------------------------------ formatting */

function num(v) { return typeof v === "number" && isFinite(v) ? v : null; }

function decSep() { return (1.5).toLocaleString(getLocale()).charAt(1); }

function fmtPct(p) {
    if (p === null || p === undefined || isNaN(p)) return "–";
    let s = p < 10 && p % 1 !== 0 ? p.toFixed(1) : String(Math.round(p));
    return s.replace(".", decSep()) + "\u202F%";
}

function fmtMoney(minor, exponent, currency) {
    let v = minor / Math.pow(10, exponent === undefined || exponent === null ? 2 : exponent);
    try { return v.toLocaleString(getLocale(), { style: "currency", currency: currency || "USD" }); }
    catch (e) { return v.toFixed(2) + " " + (currency || ""); }
}

function fmtDuration(ms) {
    if (ms <= 0) return _("now");
    let min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return fmt(_("%s min"), min);
    let h = Math.floor(min / 60), m = min % 60;
    if (h < 24) return fmt(_("%s h %s"), h, (m < 10 ? "0" : "") + m);
    return fmt(_("%s d %s h"), Math.floor(h / 24), h % 24);
}

let _use24h = null;
function use24h() {
    if (_use24h === null) {
        try { _use24h = new Gio.Settings({ schema_id: "org.cinnamon.desktop.interface" }).get_boolean("clock-use-24h"); }
        catch (e) { _use24h = true; }
    }
    return _use24h;
}

function fmtTime(date) {
    let dt = GLib.DateTime.new_from_unix_local(Math.floor(date.getTime() / 1000));
    return dt.format(use24h() ? "%H:%M" : "%l:%M %p").trim();
}

function fmtWhen(date) {
    let now = new Date();
    let t = fmtTime(date);
    if (date.toDateString() === now.toDateString()) return fmt(_("today at %s"), t);
    if (date.toDateString() === new Date(now.getTime() + 86400e3).toDateString()) return fmt(_("tomorrow at %s"), t);
    let day = getLocale()
        ? date.toLocaleDateString(getLocale(), { weekday: "short", day: "numeric", month: "short" }).replace(",", "")
        : GLib.DateTime.new_from_unix_local(Math.floor(date.getTime() / 1000)).format("%a %e %b").replace(/\s+/g, " ");
    return fmt(_("%s at %s"), day, t);
}

/* 950 → "950", 42310 → "42 k", 1250000 → "1.3 M" */
function fmtTokens(n) {
    if (n < 1000) return String(n);
    if (n < 1e6) return Math.round(n / 1000) + " k";
    return (n / 1e6).toFixed(1).replace(/\.0$/, "") + " M";
}

/* The claude command: on the PATH, or where its installers put it. */
function findClaude() {
    let home = GLib.get_home_dir();
    return GLib.find_program_in_path("claude") ||
        [home + "/.local/bin/claude", home + "/.claude/local/claude", "/usr/local/bin/claude"]
            .find(p => GLib.file_test(p, GLib.FileTest.IS_EXECUTABLE)) || null;
}

function isDir(path) { return GLib.file_test(path, GLib.FileTest.IS_DIR); }

/* Run a shell script in the user's terminal (Cinnamon's default terminal setting),
   keeping the window open at the end so its output can be read. */
function openTerminal(script) {
    let exec = "x-terminal-emulator";
    try {
        let s = new Gio.Settings({ schema_id: "org.cinnamon.desktop.default-applications.terminal" });
        exec = s.get_string("exec") || exec;
    } catch (e) { }
    let end = "; echo; read -r -p " + GLib.shell_quote(_("Press Enter to close this window.")) + " _";
    let cmd = ["bash", "-c", script + end];
    let name = GLib.path_get_basename(exec.split(/\s+/)[0]);
    let argv = /^(gnome-terminal|kgx|ptyxis)$/.test(name) ? [exec, "--"].concat(cmd)
             : /^(xfce4-terminal|mate-terminal|tilix|terminator|guake)$/.test(name) ? [exec, "-x"].concat(cmd)
             : [exec, "-e"].concat(cmd);
    if (!GLib.find_program_in_path(argv[0])) argv = ["x-terminal-emulator", "-e"].concat(cmd);
    GLib.spawn_async(null, argv, null, GLib.SpawnFlags.SEARCH_PATH, null);
}

function expandHome(p) {
    return p.startsWith("~") ? GLib.get_home_dir() + p.slice(1) : p;
}

function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

/* ------------------------------------------------------------------ widgets */

function label(text, cls) {
    let l = new St.Label({ text: text || "", style_class: cls || "" });
    // a single line is drawn from the left of its box: make the box hug it, on the right
    if (isRtl()) l.x_align = Clutter.ActorAlign.START;
    return l;
}

/* Cinnamon tooltip on any actor (St has none of its own). Calling it again
   on the same actor just changes the text. */
function tip(actor, text) {
    if (actor._cuTip) actor._cuTip.set_text(text);
    else actor._cuTip = new Tooltips.Tooltip(actor, text);
    return actor;
}

function iconButton(icon, tipText, cb) {
    let b = new St.Button({ style_class: "cu-btn", can_focus: true, reactive: true,
                            child: new St.Icon({ icon_name: icon, style_class: "cu-btn-icon" }) });
    b.connect("clicked", cb);
    b.set_accessible_name(tipText);
    tip(b, tipText);
    return b;
}

/* Rounded progress bar drawn with Cairo; optional "pace" marker (0..100). */
function bar(pct, pace, width, height, rgb, themeKey, levelColor) {
    // fluid: fills the width its row gives it, so it follows a resize live
    let area = new St.DrawingArea({ height: height + 4, style_class: "cu-bar", x_expand: true,
                                    y_align: Clutter.ActorAlign.CENTER });
    area.connect("notify::width", a => a.queue_repaint());
    area.connect("repaint", a => {
        let th = theme(themeKey);
        let cr = a.get_context();
        if (isRtl()) { cr.translate(a.get_surface_size()[0], 0); cr.scale(-1, 1); }   // fills from the right
        let [w, h] = a.get_surface_size();
        let y = 2, bh = h - 4, r = bh / 2;
        let rrect = (x, ww) => {
            cr.newSubPath();
            cr.arc(x + ww - r, y + r, r, -Math.PI / 2, Math.PI / 2);
            cr.arc(x + r, y + r, r, Math.PI / 2, 3 * Math.PI / 2);
            cr.closePath();
        };
        cr.setSourceRGBA(...th.track);
        rrect(0, w); cr.fill();
        let v = Math.max(0, Math.min(100, pct || 0));
        if (v > 0) {
            cr.setSourceRGB(...(rgb || levelColor));
            rrect(0, Math.max(bh, w * v / 100)); cr.fill();
        }
        if (pace !== null && pace !== undefined) {
            let x = Math.round(w * pace / 100) + 0.5;
            cr.setSourceRGBA(...th.pace);
            cr.setLineWidth(a._cuHot ? 4 : 2);   // under the pointer: see PaceCard
            cr.moveTo(x, 0); cr.lineTo(x, h); cr.stroke();
        }
        cr.$dispose();
    });
    return area;
}

/* A small, discreet horizontal slider. onChange(value) fires while dragging,
   onCommit(value) once released. */
class MiniSlider {
    constructor(value, onChange, onCommit) {
        this._value = Math.max(0, Math.min(1, value || 0));
        this._onChange = onChange;
        this._onCommit = onCommit;
        this.actor = new St.DrawingArea({ style_class: "cu-slider", reactive: true, width: 64, height: 14,
                                          y_align: Clutter.ActorAlign.CENTER });
        this.actor.connect("repaint", a => this._paint(a));
        this.actor.connect("button-press-event", (a, e) => this._start(e));
        this.actor.connect("scroll-event", (a, e) => {
            let d = e.get_scroll_direction();
            if (d === Clutter.ScrollDirection.UP) this._set(this._value + 0.05, true);
            else if (d === Clutter.ScrollDirection.DOWN) this._set(this._value - 0.05, true);
            return Clutter.EVENT_STOP;
        });
    }

    get value() { return this._value; }

    _paint(a) {
        let cr = a.get_context();
        let [w, h] = a.get_surface_size();
        let fg = a.get_theme_node().get_foreground_color();
        let c = [fg.red / 255, fg.green / 255, fg.blue / 255];
        let r = 4, x0 = r + 1, x1 = w - r - 1, y = h / 2;
        cr.setLineCap(1); // round
        cr.setLineWidth(2);
        cr.setSourceRGBA(c[0], c[1], c[2], 0.25);
        cr.moveTo(x0, y); cr.lineTo(x1, y); cr.stroke();
        let x = x0 + (x1 - x0) * this._value;
        cr.setSourceRGBA(c[0], c[1], c[2], 0.65);
        cr.moveTo(x0, y); cr.lineTo(x, y); cr.stroke();
        cr.setSourceRGBA(c[0], c[1], c[2], 0.95);
        cr.arc(x, y, r, 0, 2 * Math.PI); cr.fill();
        cr.$dispose();
    }

    _xToValue(stageX) {
        let [ok, x] = this.actor.transform_stage_point(stageX, 0);
        let w = this.actor.width;
        return (x - 5) / Math.max(1, w - 10);
    }

    _set(v, commit) {
        v = Math.max(0, Math.min(1, v));
        if (Math.abs(v - this._value) < 0.001 && !commit) return;
        this._value = v;
        this.actor.queue_repaint();
        if (this._onChange) this._onChange(v);
        if (commit && this._onCommit) this._onCommit(v);
    }

    _start(event) {
        let device = event.get_device();
        device.grab(this.actor);
        this._set(this._xToValue(event.get_coords()[0]));
        let motion = this.actor.connect("motion-event", (a, e) => {
            this._set(this._xToValue(e.get_coords()[0]));
            return Clutter.EVENT_STOP;
        });
        let release = this.actor.connect("button-release-event", (a, e) => {
            this.actor.disconnect(motion);
            this.actor.disconnect(release);
            device.ungrab();
            this._set(this._value, true);
            return Clutter.EVENT_STOP;
        });
        return Clutter.EVENT_STOP;
    }
}

/* Footer controls shared by the popup and detached windows:
   a size slider (centre) and the theme menu (right). */
class WindowControls {
    constructor(sizeValue, onSize, onSizeCommit, themeKey, onTheme, onSettings) {
        // size slider centred, theme dots on the right (overlaid, so the slider stays centred)
        this.actor = new St.Widget({ style_class: "cu-controls", layout_manager: new Clutter.BinLayout(), x_expand: true });
        if (onSize) {   // detached windows are resized by their edges instead
            let sizeBox = this.sizeBox = new St.BoxLayout({ style_class: "cu-size", x_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, reactive: true });
            sizeBox.add_child(new St.Icon({ icon_name: "zoom-in-symbolic", style_class: "cu-size-icon", y_align: Clutter.ActorAlign.CENTER }));
            this.slider = new MiniSlider(sizeValue, onSize, onSizeCommit);
            sizeBox.add_child(this.slider.actor);
            tip(sizeBox, _("Window size: drag or scroll to enlarge"));
            this.actor.add_child(sizeBox);
        }

        // theme: one discreet dot showing the current theme; it opens the theme menu
        this._onTheme = onTheme;
        this._dot = new St.Button({ style_class: "cu-theme-current", can_focus: true, reactive: true, x_expand: true });
        // St.Button's own x_align/y_align are St.Align: set the Clutter ones
        Clutter.Actor.prototype.set_x_align.call(this._dot, Clutter.ActorAlign.END);
        Clutter.Actor.prototype.set_y_align.call(this._dot, Clutter.ActorAlign.CENTER);
        tip(this._dot, _("Change the theme"));
        this._dot.connect("clicked", () => { this.panel.visible = !this.panel.visible; });
        this.actor.add_child(this._dot);

        // the menu itself: owners put this.panel just above this.actor
        this.panel = new St.BoxLayout({ vertical: true, style_class: "cu-theme-panel", visible: false });
        let head = new St.BoxLayout();
        head.add_child(new St.Label({ text: _("Theme"), style_class: "cu-card-title", x_expand: true, y_align: Clutter.ActorAlign.CENTER }));
        if (onSettings) {
            let more = new St.Button({ style_class: "cu-copy", label: _("More settings…") });
            tip(more, _("Open the applet settings"));
            more.connect("clicked", () => { this.panel.visible = false; onSettings(); });
            head.add_child(more);
        }
        this.panel.add_child(head);
        this._swatches = {};
        const COLS = 4;
        let row = null;
        THEME_ORDER.forEach((key, i) => {
            if (i % COLS === 0) { row = new St.BoxLayout({ style_class: "cu-theme-grid-row" }); this.panel.add_child(row); }
            let t = THEMES[key];
            let b = new St.Button({ style_class: "cu-theme-swatch", can_focus: true, reactive: true, x_expand: true });
            let box = new St.BoxLayout({ vertical: true, style_class: "cu-theme-swatch-box" });
            let chip = new St.Widget({ style_class: "cu-theme-chip", x_align: Clutter.ActorAlign.CENTER,
                style: "background-gradient-direction: vertical; background-gradient-start: " + t.bg1 + "; background-gradient-end: " + t.bg2 + "; border-color: " + t.accent + ";" });
            box.add_child(chip);
            box.add_child(new St.Label({ text: _(t.name), style_class: "cu-theme-name", x_align: Clutter.ActorAlign.CENTER }));
            b.set_child(box);
            b.set_accessible_name(_(t.name));
            tip(b, fmt(_("Apply the %s theme"), _(t.name)));
            b.connect("clicked", () => onTheme(key));
            this._swatches[key] = b;
            row.add_child(b);
        });
        while (row && row.get_n_children() < COLS) row.add_child(new St.Widget({ x_expand: true }));
        this.setTheme(themeKey);
    }

    setTheme(key) {
        let t = theme(key);
        this._dot.style = "background-gradient-direction: vertical; background-gradient-start: " + t.bg1 +
                          "; background-gradient-end: " + t.bg2 + "; border-color: " + t.accent + ";";
        for (let k in this._swatches) {
            if (k === key) this._swatches[k].add_style_pseudo_class("checked");
            else this._swatches[k].remove_style_pseudo_class("checked");
        }
    }
}

/* Theme class handling for a window root. */
function applyThemeClass(actor, key) {
    for (let k of THEME_ORDER) actor.remove_style_class_name("cu-theme-" + k);
    actor.add_style_class_name("cu-theme-" + (THEMES[key] ? key : "midnight"));
    if (theme(key).light) actor.add_style_class_name("cu-light");
    else actor.remove_style_class_name("cu-light");
}

/* Keep the theme names in the translation template. */
function _themeNamesForXgettext() {
    return [_("Midnight"), _("Ocean"), _("Forest"), _("Violet"), _("Rose"), _("Ember"), _("Sunset"),
            _("Nord"), _("Graphite"), _("High contrast"), _("Light"), _("Paper")];
}

var exports_ = { _, applyThemeClass, bar, brandPieces, capitalize, decSep, expandHome, findClaude, fmt,
                 fmtDuration, fmtMoney, fmtPct, fmtTime, fmtTokens, fmtWhen, iconButton, isDir, isRtl,
                 label, LEVEL_COLORS, num, openTerminal, setDirection, setLanguage, SIZE, sizeFor, theme,
                 THEMES, tip, UUID, WindowControls };
