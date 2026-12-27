/*
 * Clinnamon — Cinnamon applet
 *
 * Shows how much of your Claude subscription (Pro, Max, Team, Enterprise) you
 * have used: rolling 5-hour session, weekly limit, per-model weekly limits,
 * weekly breakdown and extra-usage credits.
 *
 * Data source: https://api.anthropic.com/api/oauth/usage — the endpoint Claude
 * Code uses for its /usage screen. It is not a documented public API and may
 * change without notice; the parser below tolerates missing or unknown fields.
 *
 * Authentication: the OAuth access token that Claude Code stores locally
 * ($CLAUDE_CONFIG_DIR or ~/.claude, file .credentials.json). The applet only
 * reads it and sends it to api.anthropic.com. It never writes the file and
 * never uses the refresh token: when the access token has expired it asks
 * Claude Code itself to renew it, then re-reads the file. The command used,
 * `claude -p /cost --no-session-persistence`, is a local command: it sends
 * nothing to the model (no usage), saves no conversation, but Claude Code
 * renews its sign-in at start-up. (`claude auth status` only reads the file.)
 */

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Util = imports.misc.util;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Pango = imports.gi.Pango;
const Soup = imports.gi.Soup;
// The applet's own files: the way of Cinnamon 6.8, or the older one that 6.6 still needs.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const local = name => (Me ? Me[name] : require("./" + name + ".js")).exports_;
const U = local("util");
const Usage = local("usage");
const Chat = local("chat");
const Win = local("window");
const Drop = local("drop");
const Activity = local("activity");
const Files = local("files");
const { NOTES } = local("notes");
const MessageTray = imports.ui.messageTray;
const { _, fmt, UUID, label, num, fmtPct, fmtMoney, fmtDuration, fmtWhen, expandHome, capitalize } = U;

const API_URL = "https://api.anthropic.com/api/oauth/usage";
const MODELS_URL = "https://api.anthropic.com/v1/models?limit=100";
const PROJECT_PAGE = "https://github.com/linuxmint/cinnamon-spices-applets/tree/master/clinnamon%40fran/";
const REPORT_PAGE = "https://github.com/linuxmint/cinnamon-spices-applets/issues";
const USAGE_PAGE = "https://claude.ai/settings/usage";
const UA = "Cinnamon-Clinnamon-Applet/1.1";
const COLORS = U.LEVEL_COLORS;
const PANEL_TRACK = [1, 1, 1, 0.13];
const WINDOW_MS = { session: 5 * 3600e3, weekly: 7 * 86400e3 };

/* ------------------------------------------------------------------ applet */

class ClinnamonApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this._version = metadata.version || "";
        // the applet's own icons (same look whatever the icon theme)
        try { imports.gi.Gtk.IconTheme.get_default().append_search_path(metadata.path + "/icons"); } catch (e) { }
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this._data = null;
        this._error = null;
        this._fetchedAt = null;
        this._loading = false;
        this._renewing = false;
        this._lastRenew = 0;
        this._timer = 0;
        this._tick = 0;
        this._notified = {};
        this._plan = {};

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);
        this._windows = [];
        this._dir = metadata.path;
        this.settings.bind("language", "language", () => this._applyLanguage());
        this.settings.bind("panel-mode", "panel_mode", () => this._updatePanel());
        this.settings.bind("show-ring", "show_ring", () => this._updatePanel());
        this.settings.bind("show-reset", "show_reset", () => this._updatePanel());
        this.settings.bind("notify", "notify");
        this.settings.bind("warn-level", "warn_level", () => { this._updatePanel(); this._render(); });
        this.settings.bind("crit-level", "crit_level", () => { this._updatePanel(); this._render(); });
        this.settings.bind("refresh-minutes", "refresh_minutes", () => this._schedule());
        this.settings.bind("credentials-path", "credentials_path", () => { this._watchCredentials(); this._refresh(); });
        this.settings.bind("auto-renew", "auto_renew");
        this.settings.bind("tab", "tab");
        this.settings.bind("theme", "theme", () => this._setTheme(this.theme));
        this.settings.bind("popup-size", "popup_size");
        this.settings.bind("intro-seen", "intro_seen");
        this.settings.bind("windows", "windows_state");
        this.settings.bind("prompts", "prompts");
        this.settings.bind("default-prompt", "default_prompt");
        this.settings.bind("prompts-seeded", "prompts_seeded");
        this.settings.bind("seen-models", "seen_models");
        for (let k of ["chat-tools", "chat-model", "chat-directory"])
            this.settings.bind(k, k.replace(/-/g, "_"), () => {
                if (this._chat) this._chat.updateContext();
                for (let w of this._windows) w.updateContext();
            });
        this._drop = new Drop.DropHelper(metadata.path);
        this._activity = new Activity.ActivityMonitor(() => this._showActivityState());
        this.settings.bind("signal-mode", "signal_mode", () => this._toggleActivity());
        for (let s in Activity.COLOURS)
            this.settings.bind("colour-" + s, "colour_" + s, () => this._showActivityState());
        this.settings.bind("show-sweep", "show_sweep", () => this._updateSweep());

        this._http = new Soup.Session({ user_agent: UA, timeout: 20 });

        this._buildPanel();
        this.on_orientation_changed(orientation);

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.box.style = "padding: 0;";
        this._root = new St.BoxLayout({ vertical: true, style_class: "cu-root" });
        this.menu.box.add_child(this._root);
        this.menu.connect("open-state-changed", (m, open) => {
            this.textSelected = false;
            if (open) this._onOpen();
            else this._finished = [];
            if (open) this._renderAlerts();
        });

        this._start().catch(e => global.logError(UUID + ": " + e + "\n" + e.stack));
    }

    /* The rest needs files: the texts of the language, the list of models (the chats show
       the versions) and the last figures. Read in the background, a few milliseconds. */
    async _start() {
        await Promise.all([U.setLanguage(this._dir, this.language), this._loadModels(), this._loadCache()]);
        if (this._removed) return;
        this._seedPrompts();
        this._buildMenu();
        this._updatePanel();
        this._render();
        this._watchCredentials();
        this._refresh();
        this._schedule();
        this._toggleActivity();
        // first launch: open the popup on the presentation, once the panel is drawn
        if (!this.intro_seen) {
            this._introId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                this._introId = 0;
                if (!this.intro_seen && !this.menu.isOpen) this.menu.open();
                return GLib.SOURCE_REMOVE;
            });
        }
        // restore detached windows once the panel is laid out
        this._restoreId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 800, () => {
            this._restoreId = 0;
            for (let st of (Array.isArray(this.windows_state) ? this.windows_state : []))
                this._windows.push(new Win.FloatingWindow(this, st));
            return GLib.SOURCE_REMOVE;
        });
        // keep countdowns current without hitting the network
        this._tick = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 30, () => {
            this._render();
            this._updatePanel();
            return GLib.SOURCE_CONTINUE;
        });
    }

    /* ------------------------------------------------------------ panel */

    _ringSize() {
        return Math.max(16, Math.min(22, Math.round(this._panelHeight * 0.62)));
    }

    _buildPanel() {
        this._panelBox = new St.BoxLayout({ style_class: "cu-panel", y_align: Clutter.ActorAlign.CENTER });
        let size = this._ringSize();
        this._ring = new St.DrawingArea({ width: size, height: size, y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER });
        this._ring.connect("repaint", a => this._paintRing(a));
        this._panelLabel = new St.Label({ style_class: "cu-panel-label", y_align: Clutter.ActorAlign.CENTER });
        this._panelBox.add_child(this._ring);
        this._panelBox.add_child(this._panelLabel);
        this._panelBox.x_expand = this._panelBox.y_expand = true;    // centred on the light
        this._panelBox.x_align = Clutter.ActorAlign.CENTER;

        // the moving light lies behind the whole button: the padding of the theme's .applet-box
        // is given to the content instead (see .cu-applet), or it would stop short of the edges
        this._sweep = new St.DrawingArea({ visible: false, x_expand: true, y_expand: true });
        this._sweep.connect("repaint", a => {
            let cr = a.get_context(), [w, h] = a.get_surface_size();
            let paint = this._activity.state === "waiting" ? Activity.paintPulse : Activity.paintSweep;
            paint(cr, w, h, GLib.get_monotonic_time() / 1e6, this._stateColour(this._activity.state || "busy"));
            cr.$dispose();
        });
        this._panelStack = new St.Widget({ layout_manager: new Clutter.BinLayout() });
        this._panelStack.add_child(this._sweep);
        this._panelStack.add_child(this._panelBox);
        this.actor.add_style_class_name("cu-applet");
        this.actor.add_child(this._panelStack);
    }

    on_panel_height_changed() {
        let size = this._ringSize();
        this._ring.set_size(size, size);
    }

    on_orientation_changed(orientation) {
        this._panelBox.vertical = orientation === St.Side.LEFT || orientation === St.Side.RIGHT;
        // fill the thickness of the panel, never its length: said explicitly, or the
        // light's own wish to expand would spread to the applet and push its neighbours
        this._panelStack.x_expand = this._panelBox.vertical;
        this._panelStack.y_expand = !this._panelBox.vertical;
        this._updatePanel();
    }

    /* The two numbers the panel shows: session + weekly, with sensible fallbacks
       for plans that only expose other limits (or only extra-usage spend). */
    _panelValues() {
        let limits = this._limits();
        let byKey = k => { let l = limits.find(x => x.key === k); return l ? l.pct : null; };
        let s = byKey("session"), w = byKey("weekly");
        if (s === null && w === null && limits.length) {
            let sorted = limits.slice().sort((a, b) => b.pct - a.pct);
            w = sorted[0].pct;
        }
        if (s === null && w === null) {
            let sp = this._spend();
            if (sp && sp.pct !== null) w = sp.pct;
        }
        return [s, w];
    }

    /* ------------------------------------------------------------ activity
       The background of the panel button tells what Claude Code is doing: blue at
       work, orange waiting for an answer, green finished, red failed (the last two until
       the next click). */

    _toggleActivity() {
        if (this.signal_mode === "none") this._activity.disable();
        else this._activity.enable();
        this._showActivityState();
    }

    /* The state the background shows; null when colours are not wanted. */
    _colourState() {
        return ["colours", "both"].includes(this.signal_mode) ? this._activity.state : null;
    }

    /* The colour chosen for a state, [r, g, b]. */
    _stateColour(state) {
        return Activity.parseColour(this["colour_" + state], Activity.COLOURS[state]);
    }

    _showActivityState() {
        let state = this._colourState();
        this.actor.set_style(state ? "background-color: " + Activity.cssColour(this._stateColour(state)) + "; transition-duration: 300ms;" : null);
        this._updateSweep();
        this._notifySessions();
        if (this.menu && this.menu.isOpen) this._renderAlerts();
        this._updatePanel();   // the label and the ring take a colour that reads on it
    }

    /* settings button */
    resetColours() {
        for (let s in Activity.COLOURS) this["colour_" + s] = Activity.COLOURS[s];
        this._showActivityState();
    }

    /* One system notification when a session starts waiting, fails or finishes. It goes
       away by itself once the session has its answer or has been looked at. */
    _notifySessions() {
        let wanted = !this._removed && ["notify", "both"].includes(this.signal_mode);
        let old = this._notes || new Map(), now = new Map();
        for (let s of this._activity.list()) {
            if (s.state === "busy") continue;
            let id = s.key + " " + s.state, known = old.has(id);
            now.set(id, known ? old.get(id) : wanted && !this._isLookingAt(s) ? this._notifySession(s) : null);
        }
        for (let [id, n] of old)
            if (n && !now.has(id)) { try { n.destroy(); } catch (e) { } }
        this._notes = now;
    }

    _isLookingAt(s) {
        if (!s.pid) return !!s.seen;
        let win = global.display.focus_window;
        return !!win && !!s.title && (win.get_title() || "").includes(s.title) && win === this._sessionWindow(s);
    }

    _notifySession(s) {
        try {
            let what = { waiting: _("Claude is waiting for your answer"), error: _("Claude could not answer"), done: _("Claude has finished") }[s.state];
            let body = s.pid ? (s.title ? s.title + " · " : "") + s.name : (s.text || "").replace(/\s+/g, " ").trim().slice(0, 140);
            let source = new MessageTray.SystemNotificationSource();
            Main.messageTray.add(source);
            let n = new MessageTray.Notification(source, what, body);
            n.setTransient(s.state === "done");   // the others stay in the notification list
            n.addButton("go", _("Go there"));
            let gone = false;
            n.connect("destroy", () => { gone = true; });
            n.connect("action-invoked", () => this._goToSession(s));
            source.notify(n);
            return { destroy: () => { if (!gone) n.destroy(); } };
        } catch (e) {
            global.logError(UUID + ": notification: " + e.message);
            return null;
        }
    }

    /* The moving light: shown, and its timer running, only on blue (working)
       and orange (waiting for an answer); green and red stay still.
       Not tied to Main.animations_enabled: that one follows the workspace effects, which
       many people turn off; the light has its own switch. */
    _updateSweep() {
        let on = !this._removed && this.show_sweep && ["busy", "waiting"].includes(this._colourState()) && !Main.software_rendering;
        this._sweep.visible = on;
        if (on && !this._sweepTimer) {
            this._sweepTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, Activity.SWEEP_FRAME_MS, () => {
                this._sweep.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!on && this._sweepTimer) {
            GLib.source_remove(this._sweepTimer);
            this._sweepTimer = 0;
        }
    }

    /* ------------------------------------------------------------ terminal sessions
       When the colour of the panel comes from a session in a terminal, the popup says
       which one: a row per session, in the colour of its state; a click brings its
       window to the front. The applet's own chats need no row. */

    _renderAlerts() {
        if (!this._alerts) return;
        let rows = [];
        if (["colours", "both"].includes(this.signal_mode) && !this._intro) {
            rows = this._activity.list().filter(s => s.pid);
            // finished ones were acknowledged by the click that opened the popup: they
            // stay listed until it closes, unless they went back to work meanwhile
            for (let s of this._finished || [])
                if (!rows.some(x => x.key === s.key)) rows.push(s);
            rows = rows.slice(0, 3);
        }
        // rebuilt only if something changed: a row must not vanish under a click
        let sig = JSON.stringify(rows.map(s => [s.key, s.state, s.title, s.name, Math.floor((Date.now() - s.since) / 60000), this["colour_" + s.state]]));
        if (sig === this._alertSig) return;
        this._alertSig = sig;
        this._alerts.destroy_all_children();
        for (let s of rows) this._alerts.add_child(this._alertRow(s));
        this._alerts.visible = rows.length > 0;
        this._applyPopupSize(this.popup_size);   // the rows take their room from the tab
    }

    _alertRow(s) {
        let title = s.title || s.name;
        let base = this._stateColour(s.state), ink = "color: " + Activity.cssColour(Activity.textOn(base)) + ";";
        let b = new St.Button({ style_class: "cu-alert", x_expand: true, x_fill: true, reactive: true, track_hover: true });
        let paint = () => { b.style = "background-color: " + Activity.cssColour(b.hover ? Activity.mix(base, Activity.lit(base), 0.35) : base) + ";"; };
        paint();
        b.connect("notify::hover", paint);
        let info = { waiting: _("waiting for your answer"), error: _("failed"), done: _("finished"), busy: _("working") }[s.state];
        let ms = Date.now() - s.since;
        if (ms >= 60000) info += " · " + fmtDuration(ms);
        let line = new St.BoxLayout({ style_class: "cu-alert-line", x_expand: true });
        let name = new St.Label({ text: title, style_class: "cu-alert-title", style: ink, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        line.add_child(new St.Icon({ icon_name: "utilities-terminal-symbolic", icon_type: St.IconType.SYMBOLIC,
                                     style_class: "cu-alert-icon", style: ink, y_align: Clutter.ActorAlign.CENTER }));
        line.add_child(name);
        line.add_child(new St.Label({ text: info, style_class: "cu-alert-sub", style: ink, y_align: Clutter.ActorAlign.CENTER }));
        line.add_child(new St.Label({ text: U.isRtl() ? "←" : "→", style_class: "cu-alert-title", style: ink, y_align: Clutter.ActorAlign.CENTER }));
        b.set_child(line);
        U.tip(b, _("Claude Code session in a terminal") + " · " + s.name + "\n" + fmt(_("Bring its window to the front. If the window has tabs, it is the one named “%s”."), title));
        b.connect("clicked", () => this._goToSession(s));
        return b;
    }

    /* Brings the window of a session, or a chat of the applet, to the front. */
    _goToSession(s) {
        if (!s.pid) {   // one of the applet's own chats
            let w = this._windows.find(x => x.view && "chat-" + x.view.viewId === s.key);
            if (!w) {
                if (this.menu.isOpen) this._showTab("chat");
                else { this._activity.acknowledge(); this.tab = "chat"; this.menu.open(); }
                return;
            }
            this.menu.close();
            w.raise();
            w.view.acknowledge();
            return;
        }
        let win = this._sessionWindow(s);
        if (!win) {
            Main.notify(s.title || s.name, _("Its window was not found: it may run in tmux, over SSH or in a closed terminal."));
            return;
        }
        this.menu.close();
        let ws = win.get_workspace();
        Main.activateWindow(win, undefined, ws ? ws.index() : undefined);
    }

    /* The window a session runs in: the first of its parent processes that has one. A
       terminal often has a single process for all its windows: then the title, which
       Claude Code sets to the name of the session, tells them apart. */
    _sessionWindow(s) {
        let wins = global.get_window_actors().map(a => a.get_meta_window()).filter(w => w && !w.is_skip_taskbar());
        for (let pid of s.parents || [s.pid]) {
            let own = wins.filter(w => w.get_pid() === pid);
            if (own.length) return own.find(w => s.title && (w.get_title() || "").includes(s.title)) || own[0];
        }
        return null;
    }

    /* Tooltip lines: "● project   working   3 min". */
    _activityMarkup() {
        let list = this._activity.list();
        if (!list.length) return "";
        let esc = s => GLib.markup_escape_text(String(s), -1);
        let what = { waiting: _("waiting for your answer"), error: _("failed"), done: _("finished"), busy: _("working") };
        // lightened: tooltips are dark
        let colour = s => "#" + Activity.mix(this._stateColour(s), [1, 1, 1], 0.35).map(c => Math.round(c * 255).toString(16).padStart(2, "0")).join("");
        let more = list.length - 8;
        let rows = list.slice(0, 8).map(s => {
            let name = s.name.length > 24 ? s.name.slice(0, 23) + "…" : s.name;
            let ms = Date.now() - s.since;
            return [name, what[s.state], ms >= 60000 ? fmtDuration(ms) : "", colour(s.state)];
        });
        let w = [0, 1, 2].map(i => Math.max(...rows.map(r => r[i].length)));
        return "\n\n<span font_family=\"monospace\">" + rows.map(r =>
            "<span foreground=\"" + r[3] + "\">●</span> " + esc(r[0].padEnd(w[0])) + "   " + esc(r[1].padEnd(w[1])) +
            (w[2] ? "   <span alpha=\"65%\">" + esc(r[2].padEnd(w[2])) + "</span>" : "")).join("\n") + "</span>" +
            (more > 0 ? "\n" + esc(fmt(_("and %s more"), more)) : "");
    }

    _paintRing(area) {
        let cr = area.get_context();
        let [w, h] = area.get_surface_size();
        let cx = w / 2, cy = h / 2;
        let lw = Math.max(2, w / 8);
        let [s, wk] = this._panelValues();
        // on a coloured background the level colours would not show
        let state = this._colourState();
        let ink = state ? Activity.textOn(this._stateColour(state)) : null;
        let rings = [[s, w / 2 - lw / 2], [wk, w / 2 - lw * 1.75]];
        for (let [p, r] of rings) {
            cr.setLineWidth(lw);
            cr.setSourceRGBA(...(ink ? [...ink, 0.30] : PANEL_TRACK));
            cr.arc(cx, cy, r, 0, 2 * Math.PI);
            cr.stroke();
            if (p === null) continue;
            let v = Math.max(0, Math.min(100, p));
            if (v <= 0) continue;
            cr.setSourceRGB(...(ink || this._color(p)));
            cr.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * v / 100);
            cr.stroke();
        }
        if (this._error && !this._data) {
            cr.setSourceRGB(...COLORS.crit);
            cr.arc(cx, cy, lw * 0.7, 0, 2 * Math.PI);
            cr.fill();
        }
        cr.$dispose();
    }

    /* Time left before a limit resets, for the panel: " (2:05)", or on its own
       line in a vertical panel. Empty when the option is off or nothing is known. */
    _panelReset(key, vertical) {
        if (!this.show_reset) return "";
        let l = this._limits().find(x => x.key === key);
        let left = l && l.resets ? l.resets.getTime() - Date.now() : 0;
        if (!(left > 0)) return "";
        let min = Math.ceil(left / 60000);
        let text = min < 24 * 60 ? Math.floor(min / 60) + ":" + String(min % 60).padStart(2, "0") : fmtDuration(left);
        return vertical ? "\n" + text : " (" + text + ")";
    }

    _updatePanel() {
        let vertical = this._panelBox.vertical;
        this._ring.visible = this.show_ring || this.panel_mode === "none";
        this._ring.queue_repaint();

        let [s, w] = this._panelValues();
        let r = v => (v === null ? "–" : Math.round(v) + "%");
        let rs = () => r(s) + this._panelReset("session", vertical);
        let rw = () => r(w) + this._panelReset("weekly", vertical);
        let text;
        if (!this._data) text = this._setup ? "" : this._error ? "!" : "…";
        else switch (this.panel_mode) {
            case "session": text = s !== null ? rs() : rw(); break;
            case "weekly": text = w !== null ? rw() : rs(); break;
            case "max": text = (s || 0) >= (w || 0) && s !== null ? rs() : rw(); break;
            case "none": text = ""; break;
            default: text = s === null ? rw() : w === null ? rs() : rs() + (vertical ? "\n" : " · ") + r(w);
        }
        this._panelLabel.text = text;
        this._panelLabel.visible = text !== "";

        let worst = Math.max(s || 0, w || 0);
        let state = this._colourState();
        this._panelLabel.style = state ? "color: " + Activity.cssColour(Activity.textOn(this._stateColour(state))) + ";" : null;
        this._panelLabel.style_class = "cu-panel-label" +
            (state ? "" : worst >= this.crit_level ? " cu-crit" : worst >= this.warn_level ? " cu-warn" : "");
        this._updateTooltip();
    }

    _updateTooltip() {
        if (!this._data) {
            this.set_applet_tooltip(GLib.markup_escape_text(_("Clinnamon") + " — " + (this._error || _("loading…")), -1) + this._activityMarkup(), true);
            return;
        }
        let esc = s => GLib.markup_escape_text(String(s), -1);
        let pct = p => (p < 10 && p % 1 !== 0 ? p.toFixed(1).replace(".", U.decSep()) : String(Math.round(p))) + " %";

        // rows: [name, value, detail] laid out as aligned monospace columns
        let rows = this._limits().map(l => [
            l.title, pct(l.pct),
            l.resets ? fmt(_("resets in %s"), fmtDuration(l.resets - Date.now())) : "",
        ]);
        let sp = this._spend();
        if (sp) rows.push([_("Extra usage"), sp.pct !== null ? pct(sp.pct) : "", sp.text]);

        let head = "<b>" + esc(_("Clinnamon")) + "</b>";
        let plan = this._planName();
        if (plan) head += "  <span alpha=\"65%\">" + esc(plan) + "</span>";

        if (!rows.length) {
            this.set_applet_tooltip(head + "\n" + esc(_("No usage limits reported for this account.")) + this._activityMarkup(), true);
            return;
        }
        let w0 = Math.max(...rows.map(r => r[0].length));
        let w1 = Math.max(...rows.map(r => r[1].length));
        // the theme centres tooltip lines: pad every column so all lines share one width
        let w2 = Math.max(...rows.map(r => r[2].length));
        let body = rows.map(r => {
            let lvl = this._level(parseFloat(r[1].replace(",", ".")) || 0);
            let val = esc(r[1].padStart(w1));
            if (r[1] && lvl) val = "<span foreground=\"" + (lvl === 2 ? "#ff6666" : "#ffb84d") + "\">" + val + "</span>";
            else if (r[1]) val = "<b>" + val + "</b>";
            return esc(r[0].padEnd(w0)) + "   " + val +
                (w2 ? "   <span alpha=\"65%\">" + esc(r[2].padEnd(w2)) + "</span>" : "");
        }).join("\n");
        this.set_applet_tooltip(head + "\n<span font_family=\"monospace\">" + body + "</span>" + this._activityMarkup(), true);
    }

    /* ------------------------------------------------------------ data */

    _credentialsPath() {
        let p = (this.credentials_path || "").trim();
        if (p) return expandHome(p);
        let dir = GLib.getenv("CLAUDE_CONFIG_DIR");
        return (dir ? expandHome(dir) : GLib.get_home_dir() + "/.claude") + "/.credentials.json";
    }

    /* Refresh as soon as Claude Code writes a new token (sign-in, renewal), instead
       of waiting for the next cycle. Several events come per write: wait for calm. */
    _watchCredentials() {
        this._unwatchCredentials();
        try {
            this._credMonitor = Gio.File.new_for_path(this._credentialsPath()).monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._credMonitorId = this._credMonitor.connect("changed", () => {
                if (this._credTimer) GLib.source_remove(this._credTimer);
                this._credTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                    this._credTimer = 0;
                    this._readToken().then(cred => {
                        if (!cred.expired && cred.token !== this._lastToken) this._refresh();
                    }, () => { });   // being written, or signed out
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (e) {
            global.logError(UUID + ": credentials monitor: " + e.message);
        }
    }

    _unwatchCredentials() {
        if (this._credTimer) { GLib.source_remove(this._credTimer); this._credTimer = 0; }
        if (this._credMonitor) {
            this._credMonitor.disconnect(this._credMonitorId);
            this._credMonitor.cancel();
            this._credMonitor = null;
        }
    }

    /* Resolves to { token, expired } or throws a user-facing Error. */
    async _readToken() {
        let path = this._credentialsPath();
        let text;
        try { text = await Files.readText(path); }
        catch (e) {
            let err = new Error(fmt(_("Claude Code credentials not found (%s). Install Claude Code and sign in with “claude”, then /login."), path));
            err.setup = U.findClaude() ? "signin" : "install";
            throw err;
        }
        let o;
        try { o = JSON.parse(text).claudeAiOauth; }
        catch (e) { throw new Error(fmt(_("Unreadable credentials file (%s)."), path)); }
        if (!o || !o.accessToken)
            throw Object.assign(new Error(_("No Claude subscription sign-in found. Claude Code may be using an API key: run “claude”, then /login and choose your Claude account.")), { setup: "signin" });
        this._plan = { type: o.subscriptionType || "", tier: o.rateLimitTier || "" };
        return { token: o.accessToken, expired: !!(o.expiresAt && o.expiresAt < Date.now() + 30e3) };
    }

    async _refresh(afterRenew) {
        if (this._removed || this._loading || this._renewing) return;
        this._loading = true;
        let cred, error;
        try { cred = await this._readToken(); } catch (e) { error = e; }
        this._loading = false;
        if (this._removed) return;
        this._setSetup(error ? error.setup || null : null);
        if (error) { this._fail(error.message); return; }

        if (cred.expired) {
            if (!afterRenew && this._renew()) return;
            this._fail(_("Your Claude Code sign-in has expired. Run “claude” once to renew it — the applet will pick it up automatically."));
            return;
        }

        this._loading = true;
        this._lastToken = cred.token;
        this._setBusy(true);
        let msg = Soup.Message.new("GET", API_URL);
        let hd = msg.get_request_headers();
        hd.append("Authorization", "Bearer " + cred.token);
        hd.append("anthropic-beta", "oauth-2025-04-20");
        hd.append("Accept", "application/json");

        this._http.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
            if (this._removed) return;
            this._loading = false;
            this._setBusy(false);
            // read the raw code: get_status() throws on codes its enum lacks (e.g. 429)
            let status = msg.status_code;
            try {
                let bytes = s.send_and_read_finish(res);
                if (status === 401) {
                    if (!afterRenew && this._renew()) return;
                    throw new Error(_("Claude rejected the sign-in token. Run “claude” once to renew it."));
                }
                if (status === 403) throw new Error(_("This account has no access to plan usage data (HTTP 403)."));
                if (status === 429) {
                    // too many requests: keep showing the last figures, try again next cycle
                    if (this._data) { this._render(); return; }
                    throw new Error(_("Rate limited by the server — will retry on the next cycle."));
                }
                if (status < 200 || status >= 300) throw new Error(fmt(_("Server error (HTTP %s)."), status));
                this._data = JSON.parse(new TextDecoder().decode(bytes.get_data()));
                this._error = null;
                this._fetchedAt = new Date();
                this._saveCache(bytes);
                this._fetchModels(cred.token);
                this._updatePanel();
                this._render();
                this._checkAlerts();
            } catch (e) {
                let m = e.message || String(e);
                if (e instanceof GLib.Error || (status === 0 && !/HTTP/.test(m)))
                    m = _("Network error — check your connection.") + " (" + m + ")";
                this._fail(m);
            }
        });
    }

    /* Last figures on disk (no secrets in them), so a restart shows them at once,
       even if the server asks us to wait (HTTP 429). Ignored after 6 hours. */
    _cachePath() {
        return GLib.build_filenamev([GLib.get_user_cache_dir(), UUID, "usage.json"]);
    }

    _saveCache(bytes) { Files.write(this._cachePath(), bytes).catch(() => { }); }

    /* Model list for the chat's version menus (GET /v1/models), refreshed once a
       day and kept on disk. Only ids and names: no secrets. */
    _modelsPath() {
        return GLib.build_filenamev([GLib.get_user_cache_dir(), UUID, "models.json"]);
    }

    async _loadModels() {
        this._models = [];
        this._modelsAt = 0;
        try {
            let path = this._modelsPath();
            let info = await Files.info(path, "time::modified");
            let list = JSON.parse(await Files.readText(path));
            if (Array.isArray(list)) {
                this._models = list;
                this._modelsAt = Files.modified(info);
            }
        } catch (e) { }
    }

    _fetchModels(token) {
        if (this._modelsLoading || Date.now() - (this._modelsAt || 0) < 24 * 3600e3) return;
        this._modelsLoading = true;
        let msg = Soup.Message.new("GET", MODELS_URL);
        let hd = msg.get_request_headers();
        hd.append("Authorization", "Bearer " + token);
        hd.append("anthropic-beta", "oauth-2025-04-20");
        hd.append("anthropic-version", "2023-06-01");
        hd.append("Accept", "application/json");
        this._http.send_and_read_async(msg, GLib.PRIORITY_LOW, null, (s, res) => {
            this._modelsLoading = false;
            try {
                let bytes = s.send_and_read_finish(res);
                if (msg.status_code !== 200) return;
                let d = JSON.parse(new TextDecoder().decode(bytes.get_data()));
                let list = (d.data || []).filter(m => m && m.id).map(m => ({ id: m.id, name: m.display_name || m.id }));
                if (!list.length) return;
                this._models = list;
                this._modelsAt = Date.now();
                Files.write(this._modelsPath(), new TextEncoder().encode(JSON.stringify(list))).catch(() => { });
                for (let v of this._chatViews()) v.refreshModels();
            } catch (e) {
                global.logError(UUID + ": models: " + e.message);
            }
        });
    }

    _chatViews() {
        let out = this._chat ? [this._chat] : [];
        for (let w of this._windows) if (w.kind === "chat" && w.view) out.push(w.view);
        return out;
    }

    async _loadCache() {
        try {
            let path = this._cachePath();
            let mtime = Files.modified(await Files.info(path, "time::modified"));
            if (Date.now() - mtime > 6 * 3600e3) return;
            this._data = JSON.parse(await Files.readText(path));
            this._fetchedAt = new Date(mtime);
        } catch (e) { }
    }

    /* Ask Claude Code to renew its own token, at most every 5 minutes.
       Returns true if a renewal was started (the refresh resumes afterwards). */
    _renew() {
        if (!this.auto_renew || Date.now() - this._lastRenew < 300e3) return false;
        let claude = U.findClaude();
        if (!claude) return false;
        this._lastRenew = Date.now();
        this._renewing = true;
        this._setBusy(true);
        try {
            let launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE });
            launcher.set_cwd(GLib.get_tmp_dir());
            let proc = launcher.spawnv([claude, "-p", "/cost", "--no-session-persistence"]);
            try { proc.get_stdin_pipe().close(null); } catch (e) { }
            let pid = proc.get_identifier();
            this._activity.addOwnPid(pid);
            let done = false;
            let finish = () => {
                if (done) return;
                done = true;
                if (this._renewTimer) { GLib.source_remove(this._renewTimer); this._renewTimer = 0; }
                // applet removed meanwhile: Claude Code finishes on its own, nothing to update
                if (this._removed) return;
                this._renewing = false;
                this._setBusy(false);
                this._refresh(true);
            };
            proc.wait_async(null, () => { this._activity.removeOwnPid(pid); finish(); });
            this._renewTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
                this._renewTimer = 0;
                if (!done) { try { proc.force_exit(); } catch (e) { } finish(); }
                return GLib.SOURCE_REMOVE;
            });
            return true;
        } catch (e) {
            global.logError(UUID + ": renew failed: " + e);
            this._renewing = false;
            this._setBusy(false);
            return false;
        }
    }

    /* Welcome screen when Claude Code is missing ("install") or not signed in
       ("signin"). While it shows, the credentials are looked for every 5 s, so
       the figures appear as soon as the sign-in is done, without a restart. */
    _setSetup(kind) {
        if (this._setup === kind) return;
        this._setup = kind;
        if (kind && !this._setupTimer) {
            this._setupTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
                if (!this._setup) { this._setupTimer = 0; return GLib.SOURCE_REMOVE; }
                let kindNow = U.findClaude() ? "signin" : "install";
                this._readToken().then(() => { if (this._setup) this._refresh(); }, () => { });
                if (kindNow !== this._setup && this._setup !== null) { this._setup = kindNow; this._render(); }
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    _signIn() {
        if (this.menu.isOpen) this.menu.close();
        let claude = U.findClaude() || "claude";
        U.openTerminal("echo " + GLib.shell_quote(_("Sign in to Claude Code with your Claude account: follow the prompts in your browser.")) +
                       "; " + GLib.shell_quote(claude) + " auth login");
    }

    _fail(message) {
        this._error = message;
        global.log(UUID + ": " + message);
        this._updatePanel();
        this._render();
    }

    _schedule() {
        if (this._timer) GLib.source_remove(this._timer);
        let sec = Math.max(1, this.refresh_minutes || 5) * 60;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, sec, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _onOpen() {
        this._usage.render();
        this._render();
        if (!this.intro_seen) this._showAbout();
        if (this._intro) {
            this._fitPage();
            // the popup takes the keyboard focus as it opens: hand it to "Get started" after
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                if (this._introGo && this.menu.isOpen) this._introGo.grab_key_focus();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this._showTab(this.tab === "chat" ? "chat" : "usage");
        }
        if (!this._fetchedAt || Date.now() - this._fetchedAt.getTime() > 60e3) this._refresh();
    }

    _limitText(kind, scope, scopeKey, group) {
        let model = scope && scope.model && scope.model.display_name;
        let surface = scope && scope.surface && (scope.surface.display_name || scope.surface);
        let what = model || (typeof surface === "string" ? surface : null) || capitalize(scopeKey || "");
        switch (kind) {
            case "session": return [_("Current session"), _("Rolling 5-hour window"), WINDOW_MS.session];
            case "weekly_all": return [_("Weekly"), _("All models"), WINDOW_MS.weekly];
            case "weekly_scoped": return [fmt(_("Weekly — %s"), what || _("model")), what ? fmt(_("Separate limit for %s"), what) : "", WINDOW_MS.weekly];
        }
        let nice = capitalize(String(kind || "").replace(/_/g, " "));
        let win = /session/.test(kind) ? WINDOW_MS.session : /week/.test(kind || group || "") ? WINDOW_MS.weekly : null;
        return [what ? nice + " — " + what : nice, "", win];
    }

    /* Normalise the response into displayable limits:
       { key, title, sub, pct, resets: Date|null, win: ms|null, money: string|null } */
    _limits() {
        let d = this._data;
        if (!d) return [];
        let out = [];
        if (Array.isArray(d.limits) && d.limits.length) {
            for (let l of d.limits) {
                let pct = num(l.percent_precise) !== null ? l.percent_precise : num(l.percent);
                if (pct === null) continue;
                let [title, sub, win] = this._limitText(l.kind, l.scope, l.scope_key, l.group);
                out.push({
                    key: l.kind === "session" ? "session" : l.kind === "weekly_all" ? "weekly" : (l.kind + ":" + (l.scope_key || "")),
                    title, sub, pct, win, money: null,
                    resets: l.resets_at ? new Date(l.resets_at) : null,
                });
            }
        }
        if (!out.length) {
            let add = (key, o, title, sub, win) => {
                if (!o) return;
                let pct = num(o.utilization_precise) !== null ? o.utilization_precise : num(o.utilization);
                let money = null;
                if (num(o.used_dollars) !== null && num(o.limit_dollars) !== null) {
                    money = fmtMoney(o.used_dollars * 100, 2, "USD") + " / " + fmtMoney(o.limit_dollars * 100, 2, "USD");
                    if (pct === null && o.limit_dollars > 0) pct = 100 * o.used_dollars / o.limit_dollars;
                }
                if (pct === null) return;
                out.push({ key, title, sub, win, pct, money, resets: o.resets_at ? new Date(o.resets_at) : null });
            };
            add("session", d.five_hour, _("Current session"), _("Rolling 5-hour window"), WINDOW_MS.session);
            add("weekly", d.seven_day, _("Weekly"), _("All models"), WINDOW_MS.weekly);
            add("w:opus", d.seven_day_opus, fmt(_("Weekly — %s"), "Opus"), fmt(_("Separate limit for %s"), "Opus"), WINDOW_MS.weekly);
            add("w:sonnet", d.seven_day_sonnet, fmt(_("Weekly — %s"), "Sonnet"), fmt(_("Separate limit for %s"), "Sonnet"), WINDOW_MS.weekly);
            add("w:oauth", d.seven_day_oauth_apps, fmt(_("Weekly — %s"), _("connected apps")), "", WINDOW_MS.weekly);
        }
        return out;
    }

    /* Extra-usage / pay-as-you-go spend, if enabled for the account. */
    _spend() {
        let d = this._data;
        if (!d) return null;
        let sp = d.spend, ex = d.extra_usage;
        if (sp && sp.enabled && sp.used) {
            let text = fmtMoney(sp.used.amount_minor, sp.used.exponent, sp.used.currency);
            if (sp.limit && num(sp.limit.amount_minor) !== null)
                text += " / " + fmtMoney(sp.limit.amount_minor, sp.limit.exponent, sp.limit.currency);
            return { text, pct: num(sp.percent) };
        }
        if (ex && ex.is_enabled) {
            let dp = num(ex.decimal_places) !== null ? ex.decimal_places : 2;
            let text = num(ex.used_credits) !== null ? fmtMoney(ex.used_credits, dp, ex.currency) : "";
            if (num(ex.monthly_limit) !== null) text += " / " + fmtMoney(ex.monthly_limit, dp, ex.currency);
            return { text: text || _("enabled"), pct: num(ex.utilization) };
        }
        return null;
    }

    _lockReasons() {
        let d = this._data, out = [];
        if (!d) return out;
        for (let k of ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"])
            if (d[k] && d[k].locked_reason) out.push(String(d[k].locked_reason).replace(/_/g, " "));
        return out;
    }

    _color(p) {
        if (p >= this.crit_level) return COLORS.crit;
        if (p >= this.warn_level) return COLORS.warn;
        return COLORS.ok;
    }

    _level(p) { return p >= this.crit_level ? 2 : p >= this.warn_level ? 1 : 0; }

    _checkAlerts() {
        for (let l of this._limits()) {
            let lvl = this._level(l.pct);
            let prev = this._notified[l.key] || 0;
            this._notified[l.key] = lvl;
            if (!this.notify || lvl <= prev) continue;
            let body = fmt(_("%s: %s used"), l.title, fmtPct(l.pct));
            if (l.resets) body += " — " + fmt(_("resets %s (in %s)"), fmtWhen(l.resets), fmtDuration(l.resets - Date.now()));
            try { Main.notify(lvl === 2 ? _("Claude: limit almost reached") : _("Claude: high usage"), body); }
            catch (e) { global.logError(e); }
        }
    }

    /* ------------------------------------------------------------ menu */

    _buildMenu() {
        U.setDirection(this._root);
        U.applyThemeClass(this._root, this.theme);

        let header = new St.BoxLayout({ style_class: "cu-header" });
        let titles = new St.BoxLayout({ vertical: true, x_expand: true });
        this._brand = new St.BoxLayout({ style_class: "cu-brand" });
        this._paintBrand(this.theme);
        // clicking the name opens "About"
        // a button would centre the name in the column: the label itself is clickable
        let brandBox = new St.BoxLayout({ reactive: true, track_hover: true, style_class: "cu-brand-btn" });
        brandBox.add_child(this._brand);
        U.tip(brandBox, _("About Clinnamon"));
        brandBox.connect("button-release-event", (actor, e) => {
            if (e.get_button() === 1) this._togglePage("about");
            return Clutter.EVENT_STOP;
        });
        let line = new St.BoxLayout();
        line.add_child(brandBox);
        titles.add_child(line);
        // version (click: release notes) and plan
        let sub = new St.BoxLayout();
        let version = new St.Button({ label: "v" + this._version, style_class: "cu-plan cu-version", can_focus: true });
        U.tip(version, "Release notes");
        version.connect("clicked", () => this._togglePage("notes"));
        sub.add_child(version);
        this._planLabel = label("", "cu-plan");
        sub.add_child(this._planLabel);
        titles.add_child(sub);
        header.add_child(titles);

        this._refreshBtn = U.iconButton("view-refresh-symbolic", _("Update the usage percentages now (otherwise automatic every few minutes)"), () => this._refresh());
        header.add_child(this._refreshBtn);
        header.add_child(U.iconButton("web-browser-symbolic", _("Open the usage page on claude.ai"), () => {
            this.menu.close(); Util.spawn(["xdg-open", USAGE_PAGE]);
        }));
        header.add_child(U.iconButton("cu-pop-out-symbolic", _("Detach into a floating window (the conversation moves into it)"), () => this._detach(this.tab)));
        header.add_child(U.iconButton("emblem-system-symbolic", _("Applet settings"), () => {
            this.menu.close(); this.configureApplet();
        }));
        this._root.add_child(header);

        // tabs
        let tabs = new St.BoxLayout({ style_class: "cu-tabs" });
        this._tabsBox = tabs;
        this._tabBtns = {};
        for (let [key, text] of [["usage", _("Usage")], ["chat", _("Chat")]]) {
            let b = new St.Button({ label: text, style_class: "cu-tab", x_expand: true, can_focus: true });
            U.tip(b, key === "usage" ? _("Your plan's limits: session, week, breakdown") : _("Chat with Claude Code on your plan"));
            b.connect("clicked", () => this._showTab(key));
            this._tabBtns[key] = b;
            tabs.add_child(b);
        }
        this._alerts = new St.BoxLayout({ vertical: true, style_class: "cu-alerts", visible: false });
        this._root.add_child(this._alerts);
        this._root.add_child(tabs);

        this._usage = new Usage.UsageView(this);
        // as tall as the chat, whatever it contains: it scrolls if there is more
        this._usageScroll = new St.ScrollView({ clip_to_allocation: true, style_class: "cu-usage-scroll", x_expand: true,
                                                hscrollbar_policy: St.PolicyType.NEVER,
                                                vscrollbar_policy: St.PolicyType.AUTOMATIC });
        this._usageScroll.add_actor(this._usage.actor);
        this._root.add_child(this._usageScroll);

        this._chat = this._newPopupChat();
        this._root.add_child(this._chat.actor);

        this._controls = new U.WindowControls(this.popup_size,
            v => this._applyPopupSize(v),
            v => { this.popup_size = v; },
            this.theme, key => this._setTheme(key),
            () => { this.menu.close(); this.configureApplet(); });
        this._root.add_child(this._controls.panel);
        this._root.add_child(this._controls.actor);

        // one label per piece of the name: they must not be put in reverse
        this._brand.set_text_direction(Clutter.TextDirection.LTR);

        this._applyPopupSize(this.popup_size);
        this._showTab(this.tab === "chat" ? "chat" : "usage");
    }

    /* The language was changed in the settings: build everything again with the new texts.
       Conversations are reopened where they were, so a reply being written must end first. */
    async _applyLanguage() {
        if (!this._chat) return;   // still starting
        if (this._langTimer) { GLib.source_remove(this._langTimer); this._langTimer = 0; }
        if (this._chatViews().some(v => v.busy)) {
            this._langTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                this._langTimer = 0;
                this._applyLanguage();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        await U.setLanguage(this._dir, this.language);
        if (this._removed) return;
        this.menu.close(false);
        let saved = this._chat.snapshot(), page = this._intro && this._pageKind;
        this._chat.destroy();
        this._root.destroy_all_children();
        this._intro = this._introGo = null;
        this._alertSig = null;
        this._buildMenu();
        this._chat.restore(saved);
        if (page) this._togglePage(page);
        this._windows = this._windows.map(w => {
            let state = w.state, chat = w.kind === "chat" ? w.view.snapshot() : null;
            w.destroy();
            let n = new Win.FloatingWindow(this, state);
            if (chat) n.view.restore(chat);
            return n;
        });
        this._saveWindows();
        this._refresh();        // the errors and the names of the limits
        this._render();
        this._showActivityState();
    }

    /* "Attach files" dialog. The popup is modal and would block the dialog, so it
       closes meanwhile and reopens on the chat with the files attached. */
    _chooseFiles(view, folder) {
        let popup = view === this._chat;
        let id = "pick-" + view.viewId;
        // detached windows are drawn above every application window: they
        // would cover the dialog, so they step aside while it is open
        let hidden = this._windows.filter(w => w.actor.visible);
        let back = () => {
            for (let w of hidden) if (this._windows.includes(w)) w.actor.show();
            if (popup && view === this._chat) { this.menu.open(); this._showTab("chat"); }
        };
        this._drop.register(id, {
            files: m => {
                this._drop.unregister(id);
                back();
                if (!folder) { view.addFiles(m.uris); return; }
                let f = m.uris && m.uris[0] ? Gio.File.new_for_uri(m.uris[0]).get_path() : null;
                if (f) view.setCwd(f);
            },
            cancel: () => { this._drop.unregister(id); back(); },
        });
        if (popup) this.menu.close();
        for (let w of hidden) w.actor.hide();
        this._drop.choose(id, folder ? _("Choose the working folder") : _("Attach files"), folder);
    }

    /* ------------------------------------------------------------ system prompts
       [{ id, name, text }], shared by all chats. Settings only notice a new array:
       never modify the current one in place. */

    promptList() {
        return (Array.isArray(this.prompts) ? this.prompts : []).filter(p => p && p.id && p.name && p.text);
    }

    /* three prompts to start with, the first time only: they can be edited or deleted */
    _seedPrompts() {
        if (this.prompts_seeded) return;
        this.prompts_seeded = true;
        if (this.promptList().length) return;
        this.prompts = [
            { id: "short", name: _("Short answer"),
              text: _("Answer yes or no when the question allows it, otherwise in one sentence. No introduction and no explanation unless I ask for one.") },
            // each language's translation of this text pairs that language with English
            { id: "translator", name: _("Translator"),
              text: _("Translate everything I send into English, or into French if it is already in English. Give only the translation.") },
            { id: "expert", name: _("Expert"),
              text: _("Answer as an expert: be precise and complete, and give the reliability of your answer as a percentage. Consider the alternatives and point out the blind spots: what my question, or your answer, may be missing.") },
        ];
    }

    _promptsChanged() {
        for (let v of this._chatViews()) v.refreshPrompts();
    }

    /* id null: a new prompt. Returns its id. */
    savePrompt(id, name, text) {
        let list = this.promptList();
        if (id && list.some(p => p.id === id)) {
            this.prompts = list.map(p => (p.id === id ? { id, name, text } : p));
        } else {
            id = "p" + GLib.get_real_time().toString(36);
            this.prompts = list.concat([{ id, name, text }]);
        }
        this._promptsChanged();
        return id;
    }

    deletePrompt(id) {
        this.prompts = this.promptList().filter(p => p.id !== id);
        if (this.default_prompt === id) this.default_prompt = "";
        this._promptsChanged();
    }

    setDefaultPrompt(id) {
        this.default_prompt = id;
        this._promptsChanged();
    }

    _newPopupChat() {
        return new Chat.ChatView(this, {
            isVisible: () => this.menu.isOpen && this.tab === "chat",
        });
    }

    _applyPopupSize(v) {
        // both tabs have the same size: switching never moves or resizes the popup
        let d = U.sizeFor(v), inner = d.width - 32;
        this._root.style = "width: " + d.width + "px;";
        let rows = 0;
        if (this._alerts.visible) {
            this._alerts.set_width(inner);
            rows = this._alerts.get_preferred_height(inner)[1] + this._root.get_theme_node().get_length("spacing");
        }
        this._chat.setSize(d.width, d.chatHeight - rows);
        // resized twice before a redraw, it would give its previous height
        this._chat.actor.queue_relayout();
        this._usage.setWidth(d.width);
        this._usage.actor.set_width(-1);   // leaves room for the scrollbar
        this._usageRoom = this._chat.actor.get_preferred_height(inner)[1];
        this._usageScroll.set_size(inner, this._usageRoom);
        this._fitUsage();
    }

    /* A scroll view keeps room for its bar even while it is not needed, which left the
       cards short of the right edge: allow the bar only when the content is too tall. */
    _fitUsage() {
        if (!this._usageRoom) return;
        let tall = this._usage.actor.get_preferred_height(this._usageScroll.width)[1] > this._usageRoom;
        this._usageScroll.vscrollbar_policy = tall ? St.PolicyType.AUTOMATIC : St.PolicyType.NEVER;
    }

    /* ------------------------------------------------------------ pages: About, release notes */

    /* A page in place of the tabs (About, release notes). The window keeps its
       size: the body scrolls if it is too tall. first: the button that gets the focus */
    _showPage(head, body, buttons, first) {
        let box = new St.BoxLayout({ vertical: true, style_class: "cu-intro" });
        box.add_child(head);
        let scroll = new St.ScrollView({ clip_to_allocation: true, x_expand: true, y_expand: true,
                                         hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC });
        scroll.add_actor(body);
        box.add_child(scroll);
        box.add_child(buttons);
        this._intro = box;
        this._pageKind = null;
        this._pageScroll = scroll;
        this._pageBody = body;
        this._root.insert_child_above(box, this._tabsBox);
        // focus the page before hiding the tabs: if the focused field of the
        // chat disappeared, the popup would see the focus leave and close
        this._introGo = first;
        if (this.menu.isOpen) first.grab_key_focus();
        this._fitPage();
    }

    /* The name and the version number work as switches: a second click goes back to the tab. */
    _togglePage(kind) {
        let same = this._intro && this._pageKind === kind;
        if (this._intro) this._closeIntro();
        if (same) return;
        if (kind === "about") this._showAbout(); else this._showNotes();
    }

    /* Gives the page the height of all it replaces. */
    _fitPage() {
        let replaced = [this._tabsBox, this._usageScroll, this._controls.actor];
        // shown, hence styled, to be measured (see _showTab)
        for (let a of [...replaced, this._chat.actor]) a.visible = true;
        this._applyPopupSize(this.popup_size);
        let inner = this._usageScroll.width, gap = this._root.get_theme_node().get_length("spacing");
        if (this._alerts.visible) replaced.push(this._alerts);
        let height = replaced.reduce((sum, a) => sum + a.get_preferred_height(inner)[1] + gap, -gap);
        for (let a of [...replaced, this._chat.actor, this._controls.panel]) a.visible = false;

        let page = this._intro, scroll = this._pageScroll;
        page.set_height(-1);
        let node = page.get_theme_node(), width = node.adjust_for_width(inner);
        let around = page.get_children().filter(c => c !== scroll)
            .reduce((sum, c) => sum + c.get_preferred_height(width)[1] + node.get_length("spacing"), 0);
        let room = height - node.get_padding(St.Side.TOP) - node.get_padding(St.Side.BOTTOM) - around;
        // the bar takes room even when it is not needed (see _fitUsage)
        let tall = this._pageBody.get_preferred_height(width)[1] > room;
        scroll.vscrollbar_policy = tall ? St.PolicyType.AUTOMATIC : St.PolicyType.NEVER;
        scroll.set_height(Math.floor(room));
        page.set_height(height);
    }

    /* settings button of the About page */
    showAbout() {
        if (!this._chat) return;   // still starting
        if (this._intro) this._closeIntro();
        this._showAbout();
        if (!this.menu.isOpen) this.menu.open();
    }

    openProject() { this.menu.close(); Util.spawn(["xdg-open", PROJECT_PAGE]); }
    openReport() { this.menu.close(); Util.spawn(["xdg-open", REPORT_PAGE]); }

    /* Release notes (notes.js), always in English. */
    _showNotes() {
        if (this._intro) this._closeIntro();
        let head = new St.BoxLayout({ vertical: true, style_class: "cu-intro-head" });
        head.add_child(label("Release notes", "cu-intro-title"));
        head.add_child(label("What changed in Clinnamon, version by version", "cu-intro-sub"));

        let list = new St.BoxLayout({ vertical: true, style_class: "cu-notes" });
        let day = d => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
        for (let n of NOTES) {
            let card = new St.BoxLayout({ vertical: true, style_class: "cu-card cu-note" });
            let top = new St.BoxLayout({ style_class: "cu-note-head" });
            top.add_child(label(n.version, "cu-note-version"));
            top.add_child(label(n.title, "cu-note-title"));
            top.add_child(new St.Widget({ x_expand: true }));
            top.add_child(label(n.version === this._version ? "Installed" : day(n.date), n.version === this._version ? "cu-note-current" : "cu-note-date"));
            card.add_child(top);
            for (let [kind, text] of n.changes) {
                let row = new St.BoxLayout({ style_class: "cu-note-row" });
                let tag = label(kind, "cu-note-tag cu-note-" + kind.toLowerCase());
                tag.y_align = Clutter.ActorAlign.START;
                row.add_child(tag);
                let t = label(text, "cu-intro-text");
                t.clutter_text.line_wrap = true;
                t.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                let col = new St.BoxLayout({ vertical: true, x_expand: true });
                col.add_child(t);
                row.add_child(col);
                card.add_child(row);
            }
            list.add_child(card);
        }
        let buttons = new St.BoxLayout({ style_class: "cu-welcome-buttons" });
        let close = new St.Button({ style_class: "cu-welcome-btn", can_focus: true, label: _("Close") });
        close.connect("clicked", () => this._closeIntro());
        buttons.add_child(close);
        this._showPage(head, list, buttons, close);
        this._pageKind = "notes";
    }

    /* What the applet does, and who makes it. Also the welcome of the first launch. */
    _showAbout() {
        if (this._intro) return;
        let first = !this.intro_seen;
        let text = (t, cls) => {
            let l = label(t, cls);
            l.clutter_text.line_wrap = true;
            l.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            return l;
        };
        let button = (t, tip, style, run) => {
            let b = new St.Button({ style_class: style, can_focus: true, label: t, y_align: Clutter.ActorAlign.CENTER });
            if (tip) U.tip(b, tip);
            b.connect("clicked", run);
            return b;
        };

        let head = new St.BoxLayout({ style_class: "cu-intro-row" });
        head.add_child(new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(this._dir + "/icon.png") }),
                                     icon_size: 52, y_align: Clutter.ActorAlign.CENTER }));
        let names = new St.BoxLayout({ vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER, style_class: "cu-intro-head" });
        names.add_child(label(first ? _("Welcome to Clinnamon") : "Clinnamon", "cu-intro-title"));
        names.add_child(text(_("Your Claude plan, right in the Cinnamon panel."), "cu-intro-sub"));
        names.add_child(label(fmt(_("Version %s"), this._version) + " · " + fmt(_("Created by %s"), "François Billard"), "cu-muted"));
        head.add_child(names);

        let body = new St.BoxLayout({ vertical: true, style_class: "cu-page-body" });
        let card = new St.BoxLayout({ vertical: true, style_class: "cu-card cu-about-card" });
        for (let [icon, title, info] of [
            ["cu-ring-symbolic", _("Usage at a glance"),
             _("Click the ring in the panel: limits, reset times and what uses your plan.")],
            ["user-available-symbolic", _("Chat with Claude Code"),
             _("Questions, images, files, past conversations. Replies count against your plan.")],
            ["cu-pop-out-symbolic", _("Floating windows"),
             _("Detach the usage or chats, as many as you like, each with its own theme.")],
            ["security-high-symbolic", _("No password, no key"),
             _("Uses the Claude Code sign-in of this computer. Only talks to Anthropic.")],
        ]) {
            let row = new St.BoxLayout({ style_class: "cu-intro-row" });
            row.add_child(new St.Icon({ icon_name: icon, style_class: "cu-intro-icon", y_align: Clutter.ActorAlign.START }));
            let col = new St.BoxLayout({ vertical: true, x_expand: true });
            col.add_child(label(title, "cu-intro-item"));
            col.add_child(text(info, "cu-intro-text"));
            row.add_child(col);
            card.add_child(row);
        }
        body.add_child(card);
        body.add_child(text(this._setup
            ? _("You need Claude Code, signed in with a Pro, Max, Team or Enterprise plan. The next screen helps you set it up.")
            : "✓ " + _("Claude Code is set up: you are ready to go."), "cu-intro-text"));
        let links = new St.BoxLayout({ style_class: "cu-welcome-buttons" });
        links.add_child(button(_("Source code and help"), _("Opens the project's page on GitHub"), "cu-model-chip", () => this.openProject()));
        links.add_child(button(_("Report a problem"), _("Opens the list of reports on GitHub. The applet itself sends nothing."), "cu-model-chip", () => this.openReport()));
        body.add_child(links);
        body.add_child(text([
            _("Made with Claude: developed with its help, designed and tested by the author."),
            _("Free software under the MIT licence."),
            _("An independent project, not affiliated with or endorsed by Anthropic. “Claude” and “Claude Code” are Anthropic's trademarks."),
        ].join(" "), "cu-about-legal cu-muted"));

        let buttons = new St.BoxLayout({ style_class: "cu-welcome-buttons" });
        let main = button(first ? _("Get started") : _("Close"), null, "cu-welcome-btn", () => this._closeIntro());
        buttons.add_child(main);
        buttons.add_child(button(_("Settings"), _("Panel display, alerts, theme, and what Claude Code may do in the chat"), "cu-copy",
                                 () => { this._closeIntro(); this.menu.close(); this.configureApplet(); }));
        this._showPage(head, body, buttons, main);
        this._pageKind = "about";
    }

    _closeIntro() {
        if (!this._intro) return;
        this.intro_seen = true;
        this._tabsBox.visible = true;
        this._controls.actor.visible = true;
        let key = this.tab === "chat" ? "chat" : "usage";
        // move the keyboard focus out first: if the focused button disappears,
        // the popup sees the focus leave and closes
        this._tabBtns[key].grab_key_focus();
        this._intro.destroy();
        this._intro = null;
        this._introGo = null;
        this._showTab(key);
        this._renderAlerts();
    }

    _showTab(key) {
        // Move the keyboard focus out of the pane we are about to hide: if the
        // focused actor disappears, the popup menu sees the focus leave and closes.
        let f = global.stage.key_focus;
        let leaving = key === "chat" ? this._usage.actor : this._chat.actor;
        if (f && leaving.contains(f)) this._tabBtns[key].grab_key_focus();

        this.tab = key;
        for (let k in this._tabBtns) {
            if (k === key) this._tabBtns[k].add_style_pseudo_class("checked");
            else this._tabBtns[k].remove_style_pseudo_class("checked");
        }
        // the chat gives the height: it must be shown (styled) to be measured
        this._chat.actor.visible = true;
        this._applyPopupSize(this.popup_size);
        this._usageScroll.visible = key === "usage";
        this._chat.actor.visible = key === "chat";
        if (key === "chat" && this.menu.isOpen) { this._chat.updateContext(); this._chat.focus(); }
    }

    /* ------------------------------------------------------------ themes and windows */

    _paintBrand(key) {
        this._brand.destroy_all_children();
        for (let [text, colour] of U.brandPieces(key))
            this._brand.add_child(new St.Label({ text, style_class: "cu-title cu-brand-text", style: "color: " + colour + ";" }));
    }

    _setTheme(key) {
        if (!this._controls) return;   // still starting
        if (!U.THEMES[key]) key = "midnight";
        if (this.theme !== key) this.theme = key;   // saved setting; the bound callback lands here again
        U.applyThemeClass(this._root, key);
        if (this._brand) this._paintBrand(key);
        this._controls.setTheme(key);
        this._usage.render();
        for (let w of this._windows) w.followTheme(key);
    }

    _detach(kind) {
        // a new window starts with the popup's theme, then keeps its own
        let state = { kind: kind === "chat" ? "chat" : "usage", size: this.popup_size, theme: this.theme };
        if (state.kind === "chat") {
            // the current conversation moves to the window; the popup starts a fresh one
            let f = global.stage.key_focus;
            if (f && this._chat.actor.contains(f)) this._tabBtns.chat.grab_key_focus();
            let old = this._chat;
            state.view = old;
            state.model = old.model;
            this._chat = this._newPopupChat();
            this._root.insert_child_above(this._chat.actor, old.actor);
            this._applyPopupSize(this.popup_size);
            this._showTab(this.tab);
        }
        this.menu.close();
        let w = new Win.FloatingWindow(this, state);
        this._windows.push(w);
        this._saveWindows();
    }

    _closeWindow(w) {
        this._windows = this._windows.filter(x => x !== w);
        w.destroy();
        this._saveWindows();
    }

    _saveWindows() {
        this.windows_state = this._windows.map(w => w.state);
    }

    /* Called by a chat after each answer: a reply consumes plan usage. */
    _onChatTurnDone() {
        if (this._removed) return;
        if (this._turnTimer) GLib.source_remove(this._turnTimer);
        this._turnTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            this._turnTimer = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _setBusy(busy) {
        if (this._refreshBtn) this._refreshBtn.opacity = busy ? 110 : 255;
    }

    _planName() {
        let p = this._plan || {};
        let t = (p.type || "").toLowerCase();
        if (!t) return "";
        let name = { max: "Max", pro: "Pro", team: "Team", enterprise: "Enterprise", free: "Free" }[t] || capitalize(t);
        let m = /(\d+)x/.exec(p.tier || "");
        if (m) name += " " + m[1] + "×";
        return fmt(_("%s plan"), name);
    }

    _render() {
        if (!this._usage) return;
        let plan = this._planName();
        this._planLabel.text = plan ? "  ·  " + plan : "";
        if (this.menu.isOpen) { this._usage.render(); this._fitUsage(); }
        for (let w of this._windows) w.render();
    }

    /* ------------------------------------------------------------ lifecycle */

    /* Called by the menu manager for every event while the popup is open. It would
       swallow a middle click made elsewhere, just closing the popup: when some text
       has been selected in the chat, that click is meant to paste it. Close the popup,
       then make the click again for the window under the pointer. */
    menuEventFilter(event) {
        let t = event.type();
        if (t !== Clutter.EventType.BUTTON_PRESS && t !== Clutter.EventType.BUTTON_RELEASE) return false;
        if (event.get_button() !== 2) return false;
        if (t === Clutter.EventType.BUTTON_PRESS) {
            // only over the windows: on a panel, a middle click may close something
            let src = event.get_source();
            this._pasteClick = !!this.textSelected && this.menu.isOpen && !!src &&
                (src === global.stage || global.window_group.contains(src));
            return this._pasteClick;
        }
        if (!this._pasteClick) return false;
        this._pasteClick = false;
        this.menu.close();
        this._pasteTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._pasteTimer = 0;
            try {
                if (!this._pointer)
                    this._pointer = Clutter.get_default_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
                let now = GLib.get_monotonic_time();
                this._pointer.notify_button(now, 2, Clutter.ButtonState.PRESSED);
                this._pointer.notify_button(now + 20000, 2, Clutter.ButtonState.RELEASED);
            } catch (e) { global.logError(UUID + ": paste click: " + e.message); }
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }

    on_applet_clicked() {
        if (!this._chat) return;   // still starting
        if (!this.menu.isOpen) {
            // the popup's own chat has something new: show it
            let own = "chat-" + this._chat.viewId;
            if (this._activity.list().some(s => s.key === own && s.state !== "busy")) this.tab = "chat";
            this._finished = this._activity.list().filter(s => s.pid && s.state === "done");
        }
        this._activity.acknowledge();
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        this._unwatchCredentials();
        this._activity.destroy();
        this._updateSweep();   // stops its timer
        this._notifySessions();   // withdraws the notifications
        if (this._langTimer) { GLib.source_remove(this._langTimer); this._langTimer = 0; }
        if (this._pasteTimer) { GLib.source_remove(this._pasteTimer); this._pasteTimer = 0; }
        if (this._renewTimer) { GLib.source_remove(this._renewTimer); this._renewTimer = 0; }
        if (this._turnTimer) { GLib.source_remove(this._turnTimer); this._turnTimer = 0; }
        if (this._introId) { GLib.source_remove(this._introId); this._introId = 0; }
        if (this._setupTimer) { GLib.source_remove(this._setupTimer); this._setupTimer = 0; }
        if (this._timer) GLib.source_remove(this._timer);
        if (this._tick) GLib.source_remove(this._tick);
        this._timer = this._tick = 0;
        this._http.abort();
        if (this._restoreId) GLib.source_remove(this._restoreId);
        for (let w of this._windows) w.destroy();
        this._windows = [];
        if (this._chat) this._chat.destroy();
        this._drop.destroy();
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new ClinnamonApplet(metadata, orientation, panelHeight, instanceId);
}
