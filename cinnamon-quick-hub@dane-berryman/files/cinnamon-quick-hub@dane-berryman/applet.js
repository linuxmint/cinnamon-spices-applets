// SPDX-License-Identifier: GPL-2.0-or-later
// Based on Quick Settings for Linux Mint, Copyright (C) Lucio Torelli.
// Modified for Cinnamon Quick Hub, 2024-2026. See NOTICE for details.

const Applet = imports.ui.applet;
const St = imports.gi.St;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Util = imports.misc.util;
const ModalDialog = imports.ui.modalDialog;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Pango = imports.gi.Pango;
const Meta = imports.gi.Meta;
const Settings = imports.ui.settings;
const Me = imports.ui.extension.getCurrentExtension();

// Action key, visible label, and optional KDE Connect plugin.
const KDE_ACTIONS = [
    ["ring", "Ring", "findmyphone"],
    ["browse", "Browse files", "sftp"],
    ["ping", "Ping", "ping"],
    ["file", "Send file", "share"],
    ["clipboard", "Send clipboard", "clipboard"],
    ["sms", "Messages", "sms"],
    ["text", "Send text", "share"],
    ["url", "Send link", "share"],
    ["pingmsg", "Custom ping", "ping"],
    ["notifications", "Notifications", "notifications"],
    ["keys", "Send keystrokes", "remotekeyboard"],
    ["contacts", "Sync contacts", "contacts"],
    ["previous", "Previous track", "mprisremote"],
    ["play", "Play / pause", "mprisremote"],
    ["next", "Next track", "mprisremote"],
    ["commands", "Remote commands", "remotecommands"],
    ["editcommands", "Add commands", "remotecommands"],
    ["lock", "Lock device", "lockdevice"],
    ["unlock", "Unlock device", "lockdevice"],
    ["unmount", "Unmount files", "sftp"],
    ["info", "Encryption info", ""],
    ["open", "Open device", ""],
    ["unpair", "Unpair", ""],
];

const DEFAULT_TOOLTIP = "Cinnamon Quick Hub";
const BRIGHTNESS_ADJUSTMENT_STEP = 5;

// Tile geometry, shared by the quick toggles so they line up.
const TILE_RADIUS = 14;
const TILE_IDLE = "rgba(255,255,255,0.07)";
const TILE_HOVER = "rgba(255,255,255,0.13)";

// Only used if the theme lookup below fails; matches Mint-Y-Dark-Orange.
const ACCENT_FALLBACK = "rgb(255,113,57)";

// Panel reveal curve. Must not overshoot: it drives a height and a scale that
// have to stay in lockstep, and EASE_OUT_BACK pushes both past their target
// and back, which shows up as the panel springing. The duration and whether
// it animates at all are settings.
const PANEL_ANIM_MODE = Clutter.AnimationMode.EASE_OUT_QUAD;

const SESSION_MANAGER = "org.gnome.SessionManager";
const SESSION_MANAGER_PATH = "/org/gnome/SessionManager";
const INHIBIT_SUSPEND = 4;
const INHIBIT_IDLE = 8;

function displayTimeout() {
    const source = Gio.SettingsSchemaSource.get_default();
    const schema = source.lookup("org.cinnamon.settings-daemon.plugins.power", true);
    if (!schema || !schema.has_key("sleep-display-ac")) return null;
    return new Gio.Settings({ settings_schema: schema }).get_int("sleep-display-ac");
}

/**
 * "10800" -> "3h", "900" -> "15m".
 *
 * @param {number} seconds - Duration.
 * @returns {string} Short human form.
 */
function shortDuration(seconds) {
    if (!seconds) {
        return "never";
    }
    if (seconds >= 3600) {
        const hours = seconds / 3600;
        return (Math.round(hours * 10) / 10) + "h";
    }
    return Math.round(seconds / 60) + "m";
}

// Reaction times for the strategies that share one curve, so the fan panel can
// say what actually differs between them.
const FAN_REACTION = { medium: "5s", agile: "3s", "very-agile": "2s" };

/**
 * Picks a readable foreground for a filled pill.
 *
 * White on Mint-Y's orange is glaring, but dark text would be unreadable on
 * the darker accents (blue, purple), so this decides from the accent's own
 * perceived brightness rather than assuming either.
 *
 * @param {string} css - An "rgb(r,g,b)" string.
 * @returns {string} A CSS colour.
 */
function contrastOn(css) {
    const text = String(css);
    let r;
    let g;
    let b;
    const rgb = text.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    const hex = text.match(/^#([0-9a-fA-F]{6})$/);
    if (rgb) {
        r = parseInt(rgb[1], 10);
        g = parseInt(rgb[2], 10);
        b = parseInt(rgb[3], 10);
    } else if (hex) {
        // The colour chooser can hand back either form.
        r = parseInt(hex[1].slice(0, 2), 16);
        g = parseInt(hex[1].slice(2, 4), 16);
        b = parseInt(hex[1].slice(4, 6), 16);
    } else {
        return "#ffffff";
    }
    // Rec. 601 luma. The 0.5 threshold puts Mint-Y's orange (0.58) on the dark
    // side and its blue (0.47) on the light side, which is where they belong.
    const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luma > 0.5 ? "rgba(0,0,0,0.85)" : "#ffffff";
}

/**
 * Picks the panel battery icon for a charge level and state.
 *
 * Cinnamon ships these in 10% steps as xsi-battery-level-N[-charging], plus a
 * -charged variant that only exists at 100. Names are returned without the
 * -symbolic suffix, which set_applet_icon_symbolic_name() appends itself.
 *
 * @param {number} percent - 0-100.
 * @param {string} status - The sysfs status string.
 * @returns {string} Icon name.
 */
function batteryIconName(percent, status) {
    const level = Math.max(0, Math.min(100, Math.round(percent / 10) * 10));
    if (status === "Charging") {
        return "xsi-battery-level-" + level + "-charging";
    }
    if (level === 100 && status !== "Discharging") {
        return "xsi-battery-level-100-charged";
    }
    return "xsi-battery-level-" + level;
}

/**
 * "power-saver" -> "Power Saver".
 *
 * @param {string} text - Hyphenated or underscored identifier.
 * @returns {string} Title-cased words.
 */
function titleCase(text) {
    return String(text)
        .split(/[-_]/)
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
}

/**
 * Reads the accent colour out of the active theme rather than hardcoding one.
 *
 * St has no CSS variables, so the way to stay native across Mint-Y-Blue,
 * -Orange, -Teal and the rest is to ask the theme what it paints a slider
 * with, and reuse that. Falls back to the stock orange if the lookup fails.
 *
 * @returns {string} A CSS colour string.
 */
function themeAccent() {
    let probe = null;
    try {
        // A theme node only resolves once the actor is on the stage.
        probe = new St.Widget({ style_class: "popup-slider-menu-item" });
        global.stage.add_child(probe);
        const [found, color] = probe
            .get_theme_node()
            .lookup_color("-slider-active-background-color", false);
        if (found) {
            return `rgb(${color.red},${color.green},${color.blue})`;
        }
    } catch (e) {
        global.logError("Cinnamon Quick Hub: theme accent lookup failed, using fallback: " + e);
    } finally {
        if (probe) {
            probe.destroy();
        }
    }
    return ACCENT_FALLBACK;
}

/**
 * Monitor class represents an external display and handles brightness and contrast control.
 */
class Monitor {
    /**
     * Constructor to initialize a Monitor object.
     *
     * @param {number} index - The index of the monitor in the system.
     * @param {string} name - The name of the monitor.
     * @param {number} bus - The I2C bus number used by the monitor.
     */
    constructor(index, name, bus) {
        this.index = index;
        this.name = name;
        this.brightness = 50;
        this.contrast = 50;
        // Not every monitor runs 0-100. The Dell S2716DG reports a contrast
        // max of 125, so a hardcoded /100 mis-scales the slider and sends the
        // wrong value back. Read the max ddcutil reports and scale by that.
        this.brightnessMax = 100;
        this.contrastMax = 100;
        this.bus = bus;
        this.menuLabel = null;
        this.menuSlider = null;
        this.promises = Promise.resolve(); // Sequential execution of brightness/contrast commands
    }

    /**
     * Fetches the current brightness value from the monitor and updates the menu.
     *
     * @returns {Promise} A promise that resolves when the brightness is updated.
     */
    updateBrightness() {
        return new Promise((resolve) => {
            const cmd = `ddcutil --bus=${this.bus} getvcp 10`; // Command to get monitor brightness
            Util.spawnCommandLineAsyncIO(cmd, (stdout, stderr, exitCode) => {
                setTimeout(resolve, 10);
                if (exitCode === 0) {
                    const matchRes = stdout.match(
                        /current value =\s*(\d+)(?:,\s*max value =\s*(\d+))?/
                    );
                    if (matchRes && matchRes[1]) {
                        this.brightness = parseInt(matchRes[1], 10);
                        if (matchRes[2]) {
                            this.brightnessMax = parseInt(matchRes[2], 10) || 100;
                        }
                        this.updateMenu(); // Update UI with new brightness value
                    }
                } else {
                    global.logError(`cmd: "${cmd}" returned exit code ${exitCode}`);
                    global.logError(stderr);
                }
            });
        });
    }

    /**
     * Fetches the current contrast value from the monitor and updates the menu.
     *
     * @returns {Promise} A promise that resolves when the contrast is updated.
     */
    updateContrast() {
        return new Promise((resolve) => {
            const cmd = `ddcutil --bus=${this.bus} getvcp 12`; // Command to get monitor contrast
            Util.spawnCommandLineAsyncIO(cmd, (stdout, stderr, exitCode) => {
                setTimeout(resolve, 10);
                if (exitCode === 0) {
                    const matchRes = stdout.match(
                        /current value =\s*(\d+)(?:,\s*max value =\s*(\d+))?/
                    );
                    if (matchRes && matchRes[1]) {
                        this.contrast = parseInt(matchRes[1], 10);
                        if (matchRes[2]) {
                            this.contrastMax = parseInt(matchRes[2], 10) || 100;
                        }
                        this.updateMenu(); // Update UI with new contrast value
                    }
                } else {
                    global.logError(`cmd: "${cmd}" returned exit code ${exitCode}`);
                    global.logError(stderr);
                }
            });
        });
    }

    /**
     * Updates the captions above each slider to reflect the current values.
     * The monitor's own label carries just the name now that each slider
     * states its own percentage.
     */
    updateLabel() {
        // The popup shows bare icon+bar rows now, so there are no captions to
        // maintain. Kept as a hook so updateMenu() reads the same either way.
    }

    /**
     * Updates the monitor's menu with the current brightness and contrast values.
     */
    updateMenu() {
        this.updateLabel();
        if (this.menuSlider) {
            this.menuSlider.setValue(this.brightness / this.brightnessMax);
        }
        if (this.contrastSlider) {
            this.contrastSlider.setValue(this.contrast / this.contrastMax);
        }
    }

    /**
     * Sets the brightness value for the monitor and updates the UI. Sends the new value to the monitor.
     *
     * @param {number} value - The new brightness value to set.
     */
    setBrightness(value) {
        this.brightness = Math.max(0, Math.min(this.brightnessMax, Math.round(value)));
        this.updateMenu(); // Reflect the change in the UI
        this.promises = this.promises.then(() => {
            return new Promise((resolve, reject) => {
                Util.spawnCommandLineAsync(
                    `ddcutil --bus=${this.bus} setvcp 10 ${this.brightness}`, // Command to set brightness
                    resolve,
                    reject
                );
            });
        });
    }

    /**
     * Sets the contrast value for the monitor and updates the UI. Sends the new value to the monitor.
     *
     * @param {number} value - The new contrast value to set.
     */
    setContrast(value) {
        this.contrast = Math.max(0, Math.min(this.contrastMax, Math.round(value)));
        this.updateMenu(); // Reflect the change in the UI
        this.promises = this.promises.then(() => {
            return new Promise((resolve, reject) => {
                Util.spawnCommandLineAsync(
                    `ddcutil --bus=${this.bus} setvcp 12 ${this.contrast}`, // Command to set contrast
                    resolve,
                    reject
                );
            });
        });
    }

}
/**
 * Reads the laptop panel backlight through the Cinnamon settings daemon.
 *
 * Going through csd rather than /sys/class/backlight matters: the sysfs node
 * is root-owned, and csd already holds the privileged helper. GetPercentage
 * is a method, not a property - asking for a "Brightness" property returns
 * InvalidArgs and reads as though the interface were missing.
 *
 * @param {Function} callback - Receives the percentage, or null on failure.
 */
function getPanelBrightness(callback) {
    Gio.DBus.session.call(
        "org.cinnamon.SettingsDaemon.Power",
        "/org/cinnamon/SettingsDaemon/Power",
        "org.cinnamon.SettingsDaemon.Power.Screen",
        "GetPercentage",
        null, null, Gio.DBusCallFlags.NONE, -1, null,
        (conn, res) => {
            try {
                callback(conn.call_finish(res).deep_unpack()[0]);
            } catch (e) {
                callback(null);
            }
        }
    );
}

/**
 * Sets the laptop panel backlight.
 *
 * @param {number} percent - 0-100.
 */
function setPanelBrightness(percent) {
    Gio.DBus.session.call(
        "org.cinnamon.SettingsDaemon.Power",
        "/org/cinnamon/SettingsDaemon/Power",
        "org.cinnamon.SettingsDaemon.Power.Screen",
        "SetPercentage",
        new GLib.Variant("(u)", [Math.max(0, Math.min(100, percent))]),
        null, Gio.DBusCallFlags.NONE, -1, null, null
    );
}

/**
 * Reads a boolean GSettings key, returning a default if the schema is absent.
 *
 * @param {string} schema - Schema id.
 * @param {string} key - Key name.
 * @param {boolean} fallback - Returned if the lookup throws.
 * @returns {boolean} The value.
 */
function getBool(schema, key, fallback) {
    try {
        return new Gio.Settings({ schema_id: schema }).get_boolean(key);
    } catch (e) {
        return fallback;
    }
}

/**
 * Writes a boolean GSettings key, ignoring a missing schema.
 *
 * @param {string} schema - Schema id.
 * @param {string} key - Key name.
 * @param {boolean} value - Value to write.
 */
function setBool(schema, key, value) {
    try {
        new Gio.Settings({ schema_id: schema }).set_boolean(key, value);
    } catch (e) {
        global.logError("Cinnamon Quick Hub: could not write " + schema + " " + key + ": " + e);
    }
}

/**
 * A GNOME-style quick settings pill.
 *
 * Two visually distinct segments in one rounded tile: the body, and - where
 * the spec offers somewhere to go - a chevron with its own background behind
 * a hairline divider, rounded to match the pill's right edge. St does not clip
 * children to a parent's border-radius, so the chevron carries its own
 * radius rather than relying on the tile to mask it.
 */
class QuickTile {
    /**
     * @param {object} spec - Tile definition.
     * @param {string} accent - Theme accent used for the active state.
     * @param {object} handlers - `{ onExpand, onLaunch }` callbacks.
     */
    constructor(spec, style, handlers) {
        this.spec = spec;
        this.accent = style.accent;
        this.style = style;
        this.foreground = style.foreground;
        this.darkForeground = this.foreground.indexOf("rgba(0,") === 0;
        this.active = false;
        this.hovered = false;

        this.actor = new St.BoxLayout({ vertical: false, reactive: true });
        this.actor.set_x_expand(true);

        // Reserve two lines even when a pill has no subtitle.
        const inner = new St.BoxLayout({ vertical: false, style: "spacing: 10px; min-height: 34px;" });
        this.icon = new St.Icon({
            icon_name: spec.icon,
            icon_type: St.IconType.SYMBOLIC,
            icon_size: style.iconSize,
        });
        inner.add_child(this.icon);

        const text = new St.BoxLayout({ vertical: true, y_align: Clutter.ActorAlign.CENTER });
        this.titleLabel = new St.Label({ text: spec.title });
        text.add_child(this.titleLabel);
        this.subtitleLabel = new St.Label({ text: "" });
        // The SSID lands after the tile is laid out; without this it would be
        // ellipsized to fit the empty placeholder's width.
        this.subtitleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this.subtitleLabel.hide();
        text.add_child(this.subtitleLabel);
        inner.add_child(text);

        // A pill without onToggle is a multi-choice one (Power Mode, Fan
        // Curve): there is nothing binary to flip, so both halves navigate.
        const toggleAction = spec.onToggle
            ? () => {
                  this.setActive(!this.active);
                  spec.onToggle(this.active);
              }
            : null;
        // The chevron either expands an inline panel or launches an app.
        const bodyToggles = style.bodyToggles;
        const chevronAction = spec.expand
            ? () => handlers.onExpand(spec.expand)
            : spec.onOpen
            ? () => handlers.onLaunch(spec.onOpen)
            : null;

        this.body = new St.Button({ child: inner, x_expand: true });
        // St.Bin centres its child by default, so each pill's icon sat at a
        // different offset depending on how wide its label happened to be -
        // 28px into Wired but 90px into Night Light. Filling the button makes
        // every icon start at the same place, so they line up as a column.
        this.body.x_fill = true;
        this.body.x_align = St.Align.START;
        const bodyAction =
            (bodyToggles || !chevronAction ? toggleAction : chevronAction) ||
            chevronAction;
        if (bodyAction) {
            this.body.connect("clicked", bodyAction);
        }
        this.actor.add_child(this.body);

        if (chevronAction) {
            this.chevron = new St.Button({
                child: new St.Icon({
                    icon_name: "go-next-symbolic",
                    icon_type: St.IconType.SYMBOLIC,
                    icon_size: 14,
                }),
            });
            this.chevron.connect(
                "clicked",
                (bodyToggles ? chevronAction : toggleAction) || chevronAction
            );
            this.actor.add_child(this.chevron);
        }

        this.actor.connect("enter-event", () => {
            this.hovered = true;
            this._paint();
        });
        this.actor.connect("leave-event", () => {
            this.hovered = false;
            this._paint();
        });

        this._paint();
    }

    /**
     * Repaints the tile for its current active/hover state.
     *
     * @private
     */
    _paint() {
        const background = this.active
            ? this.accent
            : this.hovered
            ? TILE_HOVER
            : TILE_IDLE;

        // No padding on the tile itself - each segment pads its own content, so
        // the chevron's background reaches the pill edge.
        const radius = this.style.radius;
        const pad = this.style.padding;
        this.actor.set_style(
            "padding: 0px; transition-duration: 150;" +
            "border-radius: " + radius + "px;" +
            "background-color: " + background + ";"
        );
        this.body.set_style(
            "background-color: transparent; border: none;" +
            "padding: " + pad + "px 14px;" +
            "border-radius: " + radius + "px 0px 0px " + radius + "px;"
        );

        if (this.active) {
            const muted = this.darkForeground
                ? "rgba(0,0,0,0.6)"
                : "rgba(255,255,255,0.8)";
            this.titleLabel.set_style("font-weight: bold; color: " + this.foreground + ";");
            this.subtitleLabel.set_style("font-size: 0.8em; color: " + muted + ";");
            this.icon.set_style("color: " + this.foreground + ";");
        } else {
            this.titleLabel.set_style("font-weight: bold;");
            this.subtitleLabel.set_style("font-size: 0.8em;");
            this.icon.set_style(null);
        }

        if (this.chevron) {
            // Darken over the accent, lighten over the idle grey - either way
            // the segment separates from the body without inventing a colour.
            const segment = this.active
                ? "rgba(0,0,0,0.20)"
                : "rgba(255,255,255,0.07)";
            const divider = !this.active
                ? "rgba(255,255,255,0.14)"
                : this.darkForeground
                ? "rgba(0,0,0,0.28)"
                : "rgba(255,255,255,0.30)";
            this.chevron.set_style(
                "padding: " + pad + "px 13px;" +
                "background-color: " + segment + ";" +
                "border-left: 1px solid " + divider + ";" +
                "border-radius: 0px " + radius + "px " + radius + "px 0px;" +
                (this.active ? "color: " + this.foreground + ";" : "")
            );
        }
    }

    /**
     * @param {boolean} state - New active state.
     */
    setActive(state) {
        this.active = Boolean(state);
        this._paint();
    }

    /**
     * @param {string} iconName - Replacement symbolic icon.
     */
    setIcon(iconName) {
        if (iconName) {
            this.icon.set_icon_name(iconName);
        }
    }

    /**
     * @param {string} text - Secondary line; hidden when empty.
     */
    setSubtitle(text) {
        if (text) {
            this.subtitleLabel.set_text(text);
            this.subtitleLabel.show();
        } else {
            this.subtitleLabel.hide();
        }
    }
}

function screenshotCommand() {
    for (const app of ["cinnamon-screenshot", "gnome-screenshot"]) {
        if (GLib.find_program_in_path(app)) return app + " -i";
    }
    return null;
}

/**
 * CinnamonQuickHubApplet - a GNOME-style control centre for Cinnamon.
 *
 * Layout, top to bottom: a header strip (battery plus screenshot and settings
 * buttons), full-width volume and panel-brightness sliders, a
 * two-column grid of toggle pills, then the DDC/CI monitor controls.
 *
 * @extends Applet.IconApplet
 */
class CinnamonQuickHubApplet extends Applet.TextIconApplet {
    /**
     * Constructor for initializing the CinnamonQuickHubApplet.
     *
     * @param {object} metadata - The applet metadata.
     * @param {string} orientation - The orientation of the applet in the panel.
     * @param {number} panel_height - The height of the panel in which the applet resides.
     * @param {number} instance_id - The unique ID for the applet instance.
     */
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this.kdeHelper = GLib.build_filenamev([metadata.path, "kdeActions.py"]);
        this.detecting = false;
        this._prefetchIds = new Set();
        this._invalidationIds = new Map();
        this._refreshCancellable = new Gio.Cancellable();
        this._statusSignals = [];
        this._radioEnabled = {};
        this._radioRequests = {};
        this._keepAwake = null;
        this._keepAwakeAppId = metadata.uuid;
        // Replaced by the battery readout as soon as one is found; this is
        // only what shows if the machine has no battery at all.
        this.set_applet_icon_symbolic_name("preferences-system");
        const radioIcon = (name, index) => {
            const icon = new St.Icon({
                icon_name: name, icon_type: St.IconType.SYMBOLIC,
                icon_size: this.getPanelIconSize(St.IconType.SYMBOLIC),
                style: "margin: 0 3px;",
            });
            this.actor.insert_child_at_index(icon, index);
            return icon;
        };
        this.wifiIcon = radioIcon("network-wireless-symbolic", 0);
        this.bluetoothIcon = radioIcon("bluetooth-symbolic", 1);
        this.panelIconName = null;
        this.set_show_label_in_vertical_panels(false);
        this.set_applet_tooltip(DEFAULT_TOOLTIP);
        this.actor.connect("scroll-event", (...args) => this._onScrollEvent(...args));
        this.lastTooltipTimeoutID = null;
        this._statusTooltip(this.wifiIcon, _("Wi-Fi"), update => {
            Util.spawnCommandLineAsyncIO("LC_ALL=C nmcli radio wifi", out => {
                const state = String(out).trim();
                if (state !== "enabled") return update(state === "disabled" ? _("Off") : _("Unavailable"));
                Util.spawnCommandLineAsyncIO("LC_ALL=C nmcli -t -e no -f ACTIVE,SIGNAL,SSID dev wifi list --rescan no", result => {
                    const match = String(result).match(/^yes:(\d+):(.*)$/m);
                    update(match ? (match[2] || _("Connected")) + " · " + match[1] + "% " + _("signal")
                        : _("On · Not connected"));
                });
            });
        });
        this._statusTooltip(this.bluetoothIcon, _("Bluetooth"), update => {
            Util.spawnCommandLineAsyncIO("LC_ALL=C bluetoothctl show", out => {
                const state = String(out).match(/Powered:\s+(yes|no)/);
                if (!state || state[1] === "no") return update(state ? _("Off") : _("Unavailable"));
                Util.spawnCommandLineAsyncIO("LC_ALL=C bluetoothctl devices Connected", result => {
                    const names = String(result).split("\n")
                        .map(line => (line.match(/^Device\s+\S+\s+(.+)$/) || [])[1]).filter(Boolean);
                    update(names.length ? _("Connected") + "\n" + names.join("\n") : _("On · No devices connected"));
                });
            });
        });
        this._statusTooltip(this._applet_icon_box, _("Battery"), update => {
            update(this._batteryStatus || _("Unavailable"));
        });
        this.monitors = [];
        this.tiles = {};
        this.expandedKey = null;
        this.panelCache = {};   // key -> row descriptors, warmed on open
        this.panelSlots = {};   // key -> { host, index } for insertion
        this.panelActor = null;

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instance_id);
        // Bound as key -> this.key_with_underscores, so the schema stays the
        // single place a setting is described.
        [
            "show-wired", "show-bluetooth", "show-kdeconnect", "show-wifi", "show-vpn", "show-power", "show-fan",
            "show-nightlight", "show-awake", "show-airplane",
            "body-toggles",
            "pill-padding", "pill-radius", "pill-icon-size", "pill-spacing",
            "use-theme-accent", "custom-accent", "text-contrast",
            "show-volume", "show-panel-brightness", "show-monitor-sliders",
            "panel-show-battery-icon", "panel-show-percentage",
            "animate-panels", "animation-duration", "prefetch-panels",
        ].forEach((key) => {
            this.settings.bind(key, key.replace(/-/g, "_"), () => this._onSettingsChanged());
        });

        // Keep the status button's hover surface separate from tray icons.
        this.statusButton = new St.BoxLayout({ reactive: true, track_hover: true, style_class: "applet-box" });
        this.statusButton.set_style("border-radius: 999px;");
        for (const child of this.actor.get_children()) {
            this.actor.remove_child(child);
            this.statusButton.add_child(child);
        }
        this.actor.remove_style_class_name("applet-box");
        this.actor.add_child(this.statusButton);
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu({ actor: this.statusButton, _applet: this }, orientation);
        this.menu.connect("open-state-changed", (menu, open) =>
            this.statusButton.change_style_pseudo_class("checked", open));
        this.menuManager.addMenu(this.menu);
        for (const key of ["popup-gap", "popup-rounded", "popup-radius"]) {
            this.settings.bind(key, key.replace(/-/g, "_"), () => this._stylePopup());
        }
        this.menu.actor.connect("notify::allocation", () => this._syncRightGap());
        // Cinnamon resets the actor style to its size limits on each open.
        this.menu.connect("open-state-changed", (menu, open) => {
            if (open) this._stylePopup();
        });

        // Swapping a monitor leaves the old scan in place - the applet only
        // looked for displays at startup, so the sliders simply vanished and
        // stayed gone. Rescan when the display layout changes, debounced
        // because the signal fires several times through a swap and DDC/CI
        // needs the panel to finish waking before it will answer.
        this._monitorsChangedId = Main.layoutManager.connect("monitors-changed", () => {
            if (this._monitorRescanId) {
                GLib.source_remove(this._monitorRescanId);
            }
            this._monitorRescanId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
                this._monitorRescanId = 0;
                if (!this.detecting) {
                    this.updateMonitors(false).catch(() => {});
                }
                return GLib.SOURCE_REMOVE;
            });
        });

        this.menu.connect("open-state-changed", (menu, open) => {
            if (open) {
                this.updateStatus();
                if (this.tiles.kdeconnect) {
                    delete this.panelCache.kdeconnect;
                    if (this.prefetch_panels === false) this._fetchKdeConnect();
                }
                this._prefetchPanels();
                return;
            }
            this._cancelPanelPrefetch();
            // Reopening should start collapsed rather than restoring whatever
            // was last expanded. Destroyed outright rather than animated out -
            // the popup is already hidden, so there is nothing to animate.
            this.expandedKey = null;
            if (this.panelActor && !this.panelActor.is_finalized()) {
                this.panelActor.destroy();
            }
            this.panelActor = null;
        });

        for (const key of [...KDE_ACTIONS.map(action => action[0]), "battery", "signal", "refresh", "manage"]) {
            this.settings.bind("kde-" + key, "kde_" + key, () => {
                if (this.expandedKey === "kdeconnect") this._syncExpansion();
            });
        }
        this._addMenuItems();
        this._watchPanelStatus(Gio.DBus.system);
        this._refreshRadio("wifi");
        this._refreshRadio("bluetooth");
        this.settings.bind("enable-tray", "enableTray", () => this._syncTray());
        this._syncTray();
        this.panelClock = new Me.imports.panelClock.PanelClock(this);

    }

    /**
     * Sets up the accent, draws the shell, then goes looking for displays.
     *
     * @private
     */
    /**
     * Rebuilds everything a setting could have changed.
     *
     * @private
     */
    _onSettingsChanged() {
        this.accent = this._resolveAccent();
        this.foreground = this._resolveForeground();
        this.updateMenu();
    }

    /**
     * @returns {string} The accent, from the theme or the chosen colour.
     * @private
     */
    _resolveAccent() {
        if (this.use_theme_accent === false) {
            return this.custom_accent || ACCENT_FALLBACK;
        }
        return themeAccent();
    }

    /**
     * @returns {string} Foreground for a filled pill.
     * @private
     */
    _resolveForeground() {
        if (this.text_contrast === "dark") {
            return "rgba(0,0,0,0.85)";
        }
        if (this.text_contrast === "light") {
            return "#ffffff";
        }
        return contrastOn(this.accent);
    }

    _addMenuItems() {
        this.accent = this._resolveAccent();
        this.foreground = this._resolveForeground();
        this.updateMenu();
        this.updateMonitors();
    }

    /**
     * A round icon button for the header strip.
     *
     * @param {string} iconName - Symbolic icon name.
     * @param {string} command - Command line to run.
     * @returns {object} The button actor.
     * @private
     */
    _circleButton(iconName, command) {
        const button = new St.Button({
            child: new St.Icon({
                icon_name: iconName,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 16,
            }),
        });
        const paint = (hovered) =>
            button.set_style(
                "width: 32px; height: 32px; border-radius: 16px;" +
                "transition-duration: 150;" +
                "background-color: " + (hovered ? TILE_HOVER : TILE_IDLE) + ";"
            );
        paint(false);
        button.connect("enter-event", () => paint(true));
        button.connect("leave-event", () => paint(false));
        button.connect("clicked", () => {
            this.menu.close(true);
            Util.spawnCommandLine(command);
        });
        return button;
    }

    /**
     * Header strip: battery readout on the left, system actions on the right.
     *
     * @returns {object} The row actor.
     * @private
     */
    _buildHeader() {
        const row = new St.BoxLayout({ vertical: false, style: "spacing: 6px; padding-bottom: 8px;" });
        row.set_x_expand(true);

        const battery = new St.BoxLayout({ vertical: false, style: "spacing: 6px;" });
        this.batteryIcon = new St.Icon({
            icon_name: "battery-good-symbolic",
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 16,
        });
        battery.add_child(this.batteryIcon);
        this.batteryLabel = new St.Label({
            text: "--%",
            y_align: Clutter.ActorAlign.CENTER,
        });
        // The percentage arrives asynchronously, after this pill has already
        // been allocated for the placeholder. Without this the longer text is
        // ellipsized to "..." rather than triggering a relayout.
        this.batteryLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        battery.add_child(this.batteryLabel);

        // The readout doubles as the way into Power Management, so the pill
        // becomes a button rather than a plain box. Styling moves onto the
        // button so the hover wash covers the whole thing.
        const batteryButton = new St.Button({ child: battery });
        const paintBattery = (hovered) =>
            batteryButton.set_style(
                "padding: 6px 14px; border-radius: 16px; transition-duration: 150;" +
                "background-color: " + (hovered ? TILE_HOVER : TILE_IDLE) + ";"
            );
        paintBattery(false);
        batteryButton.connect("enter-event", () => paintBattery(true));
        batteryButton.connect("leave-event", () => paintBattery(false));
        batteryButton.connect("clicked", () => {
            this.menu.close(true);
            Util.spawnCommandLine("cinnamon-settings power");
        });
        row.add_child(batteryButton);

        const spacer = new St.Widget();
        spacer.set_x_expand(true);
        row.add_child(spacer);

        const screenshot = screenshotCommand();
        if (screenshot) {
            row.add_child(this._circleButton("applets-screenshooter-symbolic", screenshot));
        }
        row.add_child(this._circleButton("emblem-system-symbolic", "cinnamon-settings"));

        return row;
    }

    /**
     * A slider styled to match the rest of the popup.
     *
     * @param {string} minWidth - CSS min-width for the track.
     * @returns {object} The PopupSliderMenuItem.
     * @private
     */
    _makeSlider(minWidth) {
        const slider = new PopupMenu.PopupSliderMenuItem(0);
        slider._slider.set_style(
            "min-width: " + minWidth + ";" +
            "-slider-height: 0.5em;" +
            "-slider-handle-radius: 0.55em;" +
            "-slider-active-background-color: " + this.accent + ";" +
            "-slider-background-color: rgba(255,255,255,0.12);"
        );
        slider.actor.set_style("padding: 0px;");
        slider.actor.set_x_expand(true);
        return slider;
    }

    /**
     * A small borderless icon button with a hover wash.
     *
     * @param {string} iconName - Symbolic icon name.
     * @param {number} size - Icon size.
     * @param {Function} onClick - Click handler.
     * @returns {object} The button actor.
     * @private
     */
    _iconButton(iconName, size, onClick) {
        const button = new St.Button({
            child: new St.Icon({
                icon_name: iconName,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: size,
            }),
        });
        const paint = (hovered) =>
            button.set_style(
                "padding: 5px; border-radius: 12px; transition-duration: 150;" +
                "background-color: " + (hovered ? TILE_HOVER : "transparent") + ";"
            );
        paint(false);
        button.connect("enter-event", () => paint(true));
        button.connect("leave-event", () => paint(false));
        button.connect("clicked", onClick);
        return button;
    }

    /**
     * One full-width slider with a leading icon, and optionally a trailing
     * chevron that opens a panel.
     *
     * @param {string} iconName - Symbolic icon name.
     * @param {Function} onCommit - Called with 0-100 on drag-end.
     * @param {string} [expandKey] - Panel to open from the chevron.
     * @returns {object} `{ actor, slider }`.
     * @private
     */
    _sliderRow(iconName, onCommit, expandKey) {
        const row = new St.BoxLayout({ vertical: false, style: "spacing: 12px; padding: 2px 6px;" });
        row.set_x_expand(true);
        row.add_child(
            new St.Icon({
                icon_name: iconName,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 18,
            })
        );

        const slider = this._makeSlider("14em");
        // Commit on drag-end only. Firing on value-changed would spawn a
        // process per motion event.
        slider.connect("drag-end", (s) => onCommit(Math.round(100 * s.value)));
        row.add_child(slider.actor);

        if (expandKey) {
            row.add_child(
                this._iconButton("go-next-symbolic", 14, () => this._toggleExpansion(expandKey))
            );
        }

        return { actor: row, slider };
    }

    /**
     * Brightness and contrast for one monitor, side by side on one line, with
     * the re-detect button closing the row.
     *
     * @param {object} monitor - The Monitor to bind to.
     * @returns {object} The row actor.
     * @private
     */
    _monitorRow(monitor) {
        const row = new St.BoxLayout({ vertical: false, style: "spacing: 8px; padding: 2px 6px;" });
        row.set_x_expand(true);

        const pair = (iconName, onCommit) => {
            row.add_child(
                new St.Icon({
                    icon_name: iconName,
                    icon_type: St.IconType.SYMBOLIC,
                    icon_size: 18,
                })
            );
            const slider = this._makeSlider("5em");
            slider.connect("drag-end", (s) => onCommit(s.value));
            row.add_child(slider.actor);
            return slider;
        };

        // The slider hands back a fraction; each control is scaled by its own
        // maximum rather than assuming 100.
        monitor.menuSlider = pair("video-display-symbolic", (f) =>
            monitor.setBrightness(f * monitor.brightnessMax)
        );
        monitor.contrastSlider = pair("preferences-color-symbolic", (f) =>
            monitor.setContrast(f * monitor.contrastMax)
        );

        row.add_child(this._detectButton());

        monitor.updateMenu(); // push the values already read onto the sliders
        return row;
    }

    /**
     * The re-detect button.
     *
     * Shared, because it also has to appear when nothing was detected. It used
     * to live only inside a monitor row, which meant that if the scan came back
     * empty - after a monitor swap, say - the row was never built and there was
     * no way left in the UI to scan again.
     *
     * @returns {object} The button actor.
     * @private
     */
    _detectButton() {
        return this._iconButton("emblem-synchronizing-symbolic", 16, () => {
            if (this.detecting) {
                return;
            }
            const infoOSD = new ModalDialog.InfoOSD("Detecting displays...");
            infoOSD.show();
            this.updateMonitors(false).then(
                () => {
                    if (!this._removed) this._openQuickSettings();
                },
                (e) => global.logError("Error: " + e)
            ).then(() => infoOSD.destroy());
        });
    }

    /**
     * The toggle pills, in the order they appear in the grid.
     *
     * `expand` opens an inline panel; `onOpen` launches an app instead.
     *
     * @returns {Array<object>} Tile specs.
     * @private
     */
    _tileSpecs() {
        // this["show_" + key] comes from the matching show-<key> schema entry.
        return this._allTileSpecs().filter((spec) =>
            this["show_" + spec.key] !== false &&
            (spec.key !== "kdeconnect" || GLib.find_program_in_path("kdeconnect-app"))
        );
    }

    /**
     * Every pill the applet knows how to build, before the visibility filter.
     *
     * @returns {Array<object>} Tile specs.
     * @private
     */
    _allTileSpecs() {
        return [
            {
                key: "wired",
                icon: "network-wired-symbolic",
                title: _("Wired"),
                expand: "wired",
                onToggle: (state) => this._setWired(state),
            },
            {
                key: "bluetooth",
                icon: "bluetooth-symbolic",
                title: _("Bluetooth"),
                expand: "bluetooth",
                onToggle: (state) => this._setBluetooth(state),
            },
            {
                key: "wifi",
                icon: "network-wireless-symbolic",
                title: _("Wi-Fi"),
                expand: "wifi",
                onToggle: (state) => this._setWifi(state),
            },
            {
                key: "vpn",
                icon: "network-vpn-symbolic",
                title: _("VPN"),
                expand: "vpn",
                onToggle: (state) => this._setVpn(state),
            },
            // Multi-choice pills: no onToggle, so both halves open the panel.
            {
                key: "kdeconnect",
                icon: "phone-symbolic",
                title: _("KDE Connect"),
                expand: "kdeconnect",
            },
            {
                key: "power",
                icon: "power-profile-balanced-symbolic",
                title: _("Power Mode"),
                expand: "power",
            },
            {
                key: "fan",
                icon: "weather-windy-symbolic",
                title: _("Fan Curve"),
                expand: "fan",
            },
            {
                key: "nightlight",
                icon: "night-light-symbolic",
                title: _("Night Light"),
                onToggle: (state) =>
                    setBool("org.cinnamon.settings-daemon.plugins.color", "night-light-enabled", state),
            },
            {
                key: "awake",
                icon: "preferences-desktop-screensaver-symbolic",
                title: _("Keep Awake"),
                onToggle: (state) => this._setKeepAwake(state),
            },
            {
                key: "airplane",
                icon: "airplane-mode-symbolic",
                title: _("Airplane Mode"),
                onToggle: (state) => this._setAirplane(state),
            },
        ];
    }

    /**
     * Opens or closes an inline panel.
     *
     * @param {string} key - Panel key, or the open one to close it.
     * @private
     */
    _toggleExpansion(key) {
        const opening = this.expandedKey !== key;
        this.expandedKey = opening ? key : null;

        if (opening && !this.panelCache[key]) {
            // Cold cache: wait for the rows rather than opening an empty panel
            // and filling it in. The prefetch on open usually means we never
            // get here, but when we do, a short pause beats a panel that
            // visibly assembles itself.
            this._fetchPanel(key, (rows) => {
                this.panelCache[key] = rows;
                if (this.expandedKey === key) {
                    this._syncExpansion();
                }
            });
            return;
        }
        this._syncExpansion();
    }

    /**
     * Swaps the open panel in or out without rebuilding the rest of the popup.
     *
     * This used to call updateMenu(), which tore down and recreated every
     * widget - header, sliders, all six pills - and then re-read the whole
     * system state, spawning about eight processes. All of that ran before the
     * animation got a chance to start, which is what made the reveal look
     * frozen. Only the panel actually changes, so only the panel is touched.
     *
     * @private
     */
    _syncExpansion() {
        const previous = this.panelActor;
        this.panelActor = null;

        if (previous && !previous.is_finalized()) {
            if (this.expandedKey) {
                // Switching panels: drop the old one at once. Two panels
                // animating opposite ways at the same time reads as a glitch.
                previous.destroy();
            } else {
                this._animateOut(previous);
            }
        }

        if (!this.expandedKey) {
            return;
        }
        const slot = this.panelSlots[this.expandedKey];
        if (!slot || slot.host.is_finalized()) {
            return;
        }
        this.panelActor = this._buildExpansionPanel(this.expandedKey);
        slot.host.insert_child_at_index(this.panelActor, slot.index);
        // Insert and animate in the same turn, so no frame is ever painted
        // with the panel at full height.
        this._animateIn(this.panelActor, slot.host.get_width());
    }

    // Stagger the fetches so they don't compete with drawing the popup.
    _prefetchPanels() {
        if (this.prefetch_panels === false) return;

        const keys = ["kdeconnect", "wired", "wifi", "vpn", "fan", "audio", "bluetooth"]
            .filter(key => this.panelSlots[key]);
        keys.forEach((key, i) => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 50 * i, () => {
                this._prefetchIds.delete(id);
                if (this.prefetch_panels !== false && this.panelSlots[key]) {
                    this._fetchPanel(key, rows => {
                        if (this.panelSlots[key]) this.panelCache[key] = rows;
                    });
                }
                return GLib.SOURCE_REMOVE;
            });
            this._prefetchIds.add(id);
        });
    }

    _cancelPanelPrefetch() {
        for (const id of this._prefetchIds) GLib.source_remove(id);
        this._prefetchIds.clear();
    }

    /**
     * Re-reads one panel after an action changed the thing it lists.
     *
     * @param {string} key - Panel to invalidate.
     * @private
     */
    _invalidatePanel(key) {
        delete this.panelCache[key];
        const pending = this._invalidationIds.get(key);
        if (pending) GLib.source_remove(pending);
        // Let the command land before asking what changed.
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            this._invalidationIds.delete(key);
            if (this.expandedKey === key) {
                this._syncExpansion();
            }
            this.updateStatus();
            return GLib.SOURCE_REMOVE;
        });
        this._invalidationIds.set(key, id);
    }

    /**
     * Grows a freshly built panel open.
     *
     * Two things move together. The shell's height is tweened 0 -> natural,
     * which forces every ancestor to re-allocate each frame so the popup grows
     * smoothly rather than snapping. The content inside is scaled vertically
     * over exactly the same duration and curve.
     *
     * The scale is the part that matters for how it reads. Clipping a growing
     * box on its own uncovers the rows one after another as the clip edge
     * passes them, which looks like text being typed out. Scaling the content
     * in step keeps its bottom edge pinned to the clip edge, so every row is
     * present from the first frame and the whole panel unfolds as one piece.
     *
     * The target is measured before the height is pinned, because set_height()
     * sets the natural height too - measure after and you read back the zero.
     * The height is released to -1 on completion, which corrects the small
     * error from measuring an unparented actor and lets a later cache refresh
     * resize the panel normally.
     *
     * @param {object} panel - The panel actor.
     * @private
     */
    _animateIn(panel, forWidth) {
        if (this.animate_panels === false || this.animation_duration === 0) {
            return; // appear immediately
        }
        const duration = this.animation_duration;
        // Measure at the width the panel will actually be given. An unparented
        // actor measured at -1 reported 260px for a panel that is really 626px,
        // so the tween finished at 40% and then snapped the rest of the way -
        // which is what made the rows look like they were loading in.
        const natural = panel.get_preferred_height(forWidth > 0 ? forWidth : -1)[1];
        const content = panel._content;

        panel.opacity = 0;
        if (natural <= 0 || !content) {
            // Could not measure; fall back to a plain fade so something happens.
            Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
                if (!this._removed && !panel.is_finalized()) {
                    panel.ease({
                        opacity: 255,
                        duration: duration,
                        mode: PANEL_ANIM_MODE,
                    });
                }
                return false;
            });
            return;
        }

        panel.set_clip_to_allocation(true);
        panel.set_height(0);
        content.set_pivot_point(0.5, 0);
        content.scale_y = 0;

        Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (this._removed || panel.is_finalized()) {
                return false;
            }
            panel.ease({
                height: natural,
                opacity: 255,
                duration: duration,
                mode: PANEL_ANIM_MODE,
                onComplete: () => {
                    if (panel.is_finalized()) {
                        return;
                    }
                    panel.set_height(-1);
                    panel.set_clip_to_allocation(false);
                },
            });
            content.ease({
                scale_y: 1,
                duration: duration,
                mode: PANEL_ANIM_MODE,
            });
            return false;
        });
    }

    /**
     * Folds a panel closed, then destroys it.
     *
     * The mirror of _animateIn, so the popup contracts the same way it grew
     * rather than the panel simply vanishing.
     *
     * @param {object} panel - The panel actor.
     * @private
     */
    _animateOut(panel) {
        if (!panel || panel.is_finalized()) {
            return;
        }
        if (this.animate_panels === false || this.animation_duration === 0) {
            panel.destroy();
            return;
        }
        const duration = Math.round(this.animation_duration * 0.75);
        const content = panel._content;

        panel.set_clip_to_allocation(true);
        panel.set_height(panel.get_height()); // pin the current height first

        if (content) {
            content.set_pivot_point(0.5, 0);
            content.ease({ scale_y: 0, duration: duration, mode: PANEL_ANIM_MODE });
        }
        panel.ease({
            height: 0,
            opacity: 0,
            duration: duration,
            mode: PANEL_ANIM_MODE,
            onStopped: () => {
                if (!panel.is_finalized()) {
                    panel.destroy();
                }
            },
        });
    }

    /**
     * One row inside an expansion panel: icon, name, and a trailing action.
     *
     * @param {string} iconName - Symbolic icon name.
     * @param {string} label - Row text.
     * @param {string} actionText - Trailing button caption.
     * @param {Function} onAction - Click handler.
     * @returns {object} The row actor.
     * @private
     */
    _panelRow(iconName, label, actionText, onAction) {
        const row = new St.BoxLayout({ vertical: false, style: "spacing: 10px; padding: 3px 2px;" });
        row.set_x_expand(true);
        row.add_child(
            new St.Icon({
                icon_name: iconName,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 16,
            })
        );
        const name = new St.Label({ text: label, y_align: Clutter.ActorAlign.CENTER });
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        row.add_child(name);

        const spacer = new St.Widget();
        spacer.set_x_expand(true);
        row.add_child(spacer);

        const action = new St.Button({
            child: new St.Label({ text: actionText, y_align: Clutter.ActorAlign.CENTER }),
        });
        const paint = (hovered) =>
            action.set_style(
                "border: none; padding: 3px 8px; border-radius: 10px;" +
                "background-color: " + (hovered ? TILE_HOVER : "transparent") + ";"
            );
        paint(false);
        action.connect("enter-event", () => paint(true));
        action.connect("leave-event", () => paint(false));
        action.connect("clicked", onAction);
        row.add_child(action);

        return row;
    }

    /**
     * A dim one-line message used when a panel list is empty.
     *
     * @param {string} text - Message.
     * @returns {object} A label actor.
     * @private
     */
    _panelNote(text) {
        const label = new St.Label({ text: text });
        label.set_style("padding: 4px 2px; color: rgba(255,255,255,0.45);");
        return label;
    }

    /**
     * A small uppercase heading used to split a panel into groups.
     *
     * @param {string} text - Heading text.
     * @returns {object} A label actor.
     * @private
     */
    _panelHeading(text) {
        const label = new St.Label({ text: text.toUpperCase() });
        label.set_style(
            "font-size: 0.7em; font-weight: bold; padding: 6px 2px 1px 2px;" +
            "color: rgba(255,255,255,0.45);"
        );
        return label;
    }

    /**
     * Runs commands one after another and hands back all their output.
     *
     * @param {Array<string>} commands - Command lines.
     * @param {Function} done - Receives an array of stdout strings.
     * @private
     */
    _runAll(commands, done) {
        const out = [];
        const step = (i) => {
            if (this._removed) return;
            if (i >= commands.length) {
                done(out);
                return;
            }
            Util.spawnCommandLineAsyncIO(commands[i], (stdout) => {
                out.push(String(stdout));
                step(i + 1);
            });
        };
        step(0);
    }

    /**
     * Turns row descriptors into actors.
     *
     * Panels are described as plain data so a result can be cached and
     * re-rendered instantly on the next open.
     *
     * @param {object} list - Container to fill.
     * @param {Array<object>} rows - Descriptors.
     * @private
     */
    _renderRows(list, rows) {
        list.destroy_all_children();
        rows.forEach((row) => {
            if (row.kind === "heading") {
                list.add_child(this._panelHeading(row.text));
            } else if (row.kind === "note") {
                list.add_child(this._panelNote(row.text));
            } else {
                list.add_child(this._panelRow(row.icon, row.label, row.action, row.run));
            }
        });
    }

    /**
     * Dispatches to the right fetcher for a panel.
     *
     * @param {string} key - Panel key.
     * @param {Function} cb - Receives an array of row descriptors.
     * @private
     */
    _fetchPanel(key, cb) {
        const fetchers = {
            wired: (c) => this._fetchWired(c),
            wifi: (c) => this._fetchWifi(c),
            vpn: (c) => this._fetchVpn(c),
            kdeconnect: (c) => this._fetchKdeConnect(c),
            bluetooth: (c) => this._fetchBluetooth(c),
            audio: (c) => this._fetchAudio(c),
            power: (c) => this._fetchPower(c),
            fan: (c) => this._fetchFan(c),
        };
        if (fetchers[key]) {
            fetchers[key](rows => {
                if (!this._removed) cb(rows);
            });
        }
    }

    /**
     * The inline panel a chevron opens: header, live list, footer action.
     *
     * @param {string} key - Panel key.
     * @returns {object} The panel actor.
     * @private
     */
    _buildExpansionPanel(key) {
        const meta = {
            wired: {
                icon: "network-wired-symbolic",
                title: _("Wired"),
                link: _("Network Settings"),
                command: "cinnamon-settings network",
            },
            wifi: {
                icon: "network-wireless-symbolic",
                title: _("Wi-Fi"),
                link: _("Wi-Fi Settings"),
                command: "cinnamon-settings network",
            },
            kdeconnect: {
                icon: "phone-symbolic",
                title: _("KDE Connect"),
            },
            bluetooth: {
                icon: "bluetooth-symbolic",
                title: _("Bluetooth"),
                link: _("Bluetooth Settings"),
                command: "blueman-manager",
            },
            audio: {
                icon: "audio-volume-high-symbolic",
                title: _("Sound"),
                link: _("Sound Settings"),
                command: "cinnamon-settings sound",
            },
            vpn: {
                icon: "network-vpn-symbolic",
                title: _("VPN"),
                link: _("Network Settings"),
                command: "cinnamon-settings network",
            },
            power: {
                icon: "power-profile-balanced-symbolic",
                title: _("Power Mode"),
                link: _("Power Settings"),
                command: "cinnamon-settings power",
            },
            fan: {
                icon: "weather-windy-symbolic",
                title: _("Fan Curve"),
                // No GUI exists for fw-fanctrl, so the footer runs the reset
                // rather than launching something.
                link: _("Reset to Default"),
                onLink: () => {
                    GLib.spawn_command_line_async("fw-fanctrl reset");
                    this._invalidatePanel("fan");
                },
            },
        }[key];

        // Two layers on purpose. The outer shell is what gets clipped and
        // height-tweened; the inner content is scaled to match, so the rows
        // unfold together instead of being uncovered one at a time.
        const panel = new St.BoxLayout({ vertical: true });
        panel.set_x_expand(true);
        panel.set_style(
            "border-radius: 18px; background-color: rgba(255,255,255,0.06);"
        );

        const content = new St.BoxLayout({ vertical: true });
        content.set_x_expand(true);
        content.set_style("padding: 12px 14px; spacing: 6px;");
        panel.add_child(content);
        panel._content = content;

        const header = new St.BoxLayout({ vertical: false, style: "spacing: 12px; padding-bottom: 4px;" });
        const badge = new St.Bin({
            child: new St.Icon({
                icon_name: meta.icon,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 18,
            }),
        });
        badge.set_style(
            "width: 34px; height: 34px; border-radius: 17px; color: #ffffff;" +
            "background-color: " + this.accent + ";"
        );
        header.add_child(badge);
        const title = new St.Label({ text: meta.title, y_align: Clutter.ActorAlign.CENTER });
        title.set_style("font-size: 1.15em; font-weight: bold;");
        header.add_child(title);
        content.add_child(header);

        const list = new St.BoxLayout({ vertical: true, style: "spacing: 1px;" });
        list.set_x_expand(true);
        content.add_child(list);

        if (key === "kdeconnect") {
            title.set_x_expand(true);
            list._status = new St.BoxLayout({style: "spacing: 10px;", y_align: Clutter.ActorAlign.CENTER});
            header.add_child(list._status);
            this._drawKde(list, this.panelCache[key] || []);
            return panel;
        }

        const rule = new St.Widget();
        rule.set_style("height: 1px; margin: 6px 0px; background-color: rgba(255,255,255,0.12);");
        content.add_child(rule);

        const link = new St.Button({ child: new St.Label({ text: meta.link }) });
        link.set_style("background-color: transparent; border: none; padding: 3px 2px;");
        link.connect("clicked", () => {
            if (meta.onLink) {
                meta.onLink();
                return;
            }
            this.menu.close(true);
            Util.spawnCommandLine(meta.command);
        });
        content.add_child(link);

        // Rows are always already known here - _toggleExpansion will not open a
        // panel until they are. Rendering a placeholder and swapping in the
        // real rows a moment later is exactly what made the contents appear to
        // load in progressively, so there is deliberately no re-fetch on open.
        // Freshness comes from the prefetch on open and from _invalidatePanel
        // after an action.
        if (key === "power") panel._powerList = list;
        this._renderRows(list, this.panelCache[key] || []);

        // Note: no _animateIn here. It needs the panel parented and needs to
        // know the width it will occupy before it can measure a target height,
        // so _syncExpansion drives it right after insertion.
        return panel;
    }

    /**
     * Builds the Sound panel's rows from pactl.
     *
     * @param {Function} cb - Receives row descriptors.
     * @private
     */
    _fetchAudio(cb) {
        this._runAll(
            ["pactl -f json list sinks", "pactl -f json list sources", "pactl info"],
            ([sinkOut, sourceOut, info]) => {
                const rows = [];
                const defaultOf = (label) => {
                    const m = info.match(new RegExp("^" + label + ":\\s*(.+)$", "m"));
                    return m ? m[1].trim() : "";
                };
                const parse = (json) => {
                    try {
                        return JSON.parse(json);
                    } catch (e) {
                        return [];
                    }
                };

                const group = (heading, devices, current, iconName, setCommand, key) => {
                    if (!devices.length) {
                        return;
                    }
                    rows.push({ kind: "heading", text: heading });
                    devices.forEach((device) => {
                        const isCurrent = device.name === current;
                        rows.push({
                            kind: "row",
                            icon: iconName,
                            label: device.description || device.name,
                            action: isCurrent ? _("Active") : _("Select"),
                            run: () => {
                                if (isCurrent) {
                                    return;
                                }
                                GLib.spawn_command_line_async(
                                    setCommand + " " + GLib.shell_quote(device.name)
                                );
                                this._invalidatePanel("audio");
                            },
                        });
                    });
                };

                group(
                    _("Output"),
                    parse(sinkOut),
                    defaultOf("Default Sink"),
                    "audio-speakers-symbolic",
                    "pactl set-default-sink"
                );
                // .monitor sources are loopbacks of each sink, not real inputs.
                group(
                    _("Input"),
                    parse(sourceOut).filter((d) => !String(d.name).endsWith(".monitor")),
                    defaultOf("Default Source"),
                    "audio-input-microphone-symbolic",
                    "pactl set-default-source"
                );

                if (!rows.length) {
                    rows.push({ kind: "note", text: _("No audio devices found") });
                }
                cb(rows);
            }
        );
    }

    // Both tuned-ppd and power-profiles-daemon implement this interface.
    _fetchPower(cb, legacy = false) {
        const service = legacy ? "net.hadess.PowerProfiles" : "org.freedesktop.UPower.PowerProfiles";
        const path = "/" + service.replace(/\./g, "/");
        const labels = {
            "power-saver": _("Battery Saver"),
            balanced: _("Optimised"),
            performance: _("Performance"),
        };
        Gio.DBus.system.call(service, path, "org.freedesktop.DBus.Properties",
            "GetAll", new GLib.Variant("(s)", [service]), null,
            Gio.DBusCallFlags.NONE, 4000, null, (bus, result) => {
                if (this._removed) return;
                let current, available;
                try {
                    const [props] = bus.call_finish(result).deep_unpack();
                    current = props.ActiveProfile.deep_unpack();
                    available = props.Profiles.deep_unpack().map(p => p.Profile.deep_unpack());
                } catch (error) {
                    if (!legacy) return this._fetchPower(cb, true);
                    available = [];
                }
                const tile = this.tiles.power;
                if (tile) {
                    tile.setSubtitle(labels[current] || _("Unavailable"));
                    tile.setActive(current === "performance");
                    tile.setIcon("power-profile-" + (current || "balanced") + "-symbolic");
                }
                const rows = Object.keys(labels).filter(id => available.includes(id)).map(id => ({
                    kind: "row",
                    icon: "power-profile-" + id + "-symbolic",
                    label: labels[id],
                    action: id === current ? _("Active") : _("Select"),
                    run: () => {
                        if (id !== current) this._setPower(service, path, id);
                    },
                }));
                cb(rows.length ? rows : [{ kind: "note", text: _("No power profiles available") }]);
            });
    }

    _setPower(service, path, id) {
        if (this._changingPower) return;
        this._changingPower = true;
        Gio.DBus.system.call(service, path, "org.freedesktop.DBus.Properties", "Set",
            new GLib.Variant("(ssv)", [service, "ActiveProfile", new GLib.Variant("s", id)]),
            null, Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, 15000, null, (bus, result) => {
                this._changingPower = false;
                if (this._removed) return;
                try {
                    bus.call_finish(result);
                } catch (error) {
                    Main.notifyError(_("Could not change power mode"), error.message);
                }
                this._refreshPower();
            });
    }

    _refreshPower() {
        this._fetchPower(rows => {
            this.panelCache.power = rows;
            if (this.expandedKey === "power" && this.panelActor && this.panelActor._powerList) {
                this._renderRows(this.panelActor._powerList, rows);
            }
        });
    }

    /**
     * Builds the Fan Curve panel's rows from fw-fanctrl.
     *
     * @param {Function} cb - Receives row descriptors.
     * @private
     */
    _fetchFan(cb) {
        this._runAll(
            ["fw-fanctrl print list", "fw-fanctrl print current"],
            ([listOut, currentOut]) => {
                const strategies = String(listOut)
                    .split("\n")
                    .map((line) => line.match(/^\s*-\s*(\S+)\s*$/))
                    .filter(Boolean)
                    .map((m) => m[1]);
                const current = (String(currentOut).match(/Strategy in use:\s*'([^']+)'/) || [])[1] || "";

                if (!strategies.length) {
                    cb([{ kind: "note", text: _("fw-fanctrl not responding") }]);
                    return;
                }

                cb(
                    strategies.map((name) => {
                        // medium/agile/very-agile share one curve and differ
                        // only in how fast they react, so say which is which.
                        const reaction = FAN_REACTION[name];
                        return {
                            kind: "row",
                            icon: "weather-windy-symbolic",
                            label: reaction ? name + "  (" + reaction + ")" : name,
                            action: name === current ? _("Active") : _("Select"),
                            run: () => {
                                if (name === current) {
                                    return;
                                }
                                GLib.spawn_command_line_async(
                                    "fw-fanctrl use " + GLib.shell_quote(name)
                                );
                                this._invalidatePanel("fan");
                            },
                        };
                    })
                );
            }
        );
    }

    /**
     * Builds the Wired panel's rows from nmcli.
     *
     * Driven by device rather than by connection: `nmcli device connect` works
     * whatever the profile happens to be called, whereas `con up` needs the
     * exact name and breaks the moment a profile is renamed.
     *
     * @param {Function} cb - Receives row descriptors.
     * @private
     */
    _fetchWired(cb) {
        this._runAll(
            ["nmcli -t -f DEVICE,TYPE,STATE,CONNECTION device status"],
            ([out]) => {
                const rows = [];
                String(out).split("\n").forEach((line) => {
                    // CONNECTION is last, so a name containing a colon cannot
                    // shift the fields before it.
                    const m = line.match(/^([^:]*):([^:]*):([^:]*):(.*)$/);
                    if (!m || m[2] !== "ethernet") {
                        return;
                    }
                    const device = m[1];
                    const up = m[3] === "connected";
                    const name = m[4].trim();
                    rows.push({
                        kind: "row",
                        icon: "network-wired-symbolic",
                        label: name || device,
                        action: up ? _("Disconnect") : _("Connect"),
                        run: () => {
                            GLib.spawn_command_line_async(
                                "nmcli device " +
                                    (up ? "disconnect " : "connect ") +
                                    GLib.shell_quote(device)
                            );
                            this._invalidatePanel("wired");
                        },
                    });
                });
                if (!rows.length) {
                    rows.push({ kind: "note", text: _("No wired adapter") });
                }
                cb(rows);
            }
        );
    }

    /**
     * Builds the VPN panel's rows from nmcli.
     *
     * Covers both `vpn` (OpenVPN, IPsec and friends) and `wireguard`, since
     * NetworkManager files WireGuard tunnels under their own type rather than
     * as VPNs - a filter on "vpn" alone finds nothing on a WireGuard setup.
     *
     * Connections are brought up by UUID rather than name: names are not
     * unique and can contain anything, whereas a UUID is stable.
     *
     * @param {Function} cb - Receives row descriptors.
     * @private
     */
    _fetchVpn(cb) {
        // NAME last, so a name containing a colon cannot shift the fields.
        this._runAll(["nmcli -t -f UUID,TYPE,ACTIVE,NAME con show"], ([out]) => {
            const rows = [];
            String(out).split("\n").forEach((line) => {
                const m = line.match(/^([^:]*):([^:]*):([^:]*):(.*)$/);
                if (!m || (m[2] !== "vpn" && m[2] !== "wireguard")) {
                    return;
                }
                const uuid = m[1];
                const up = m[3] === "yes";
                const name = m[4].trim();
                rows.push({
                    kind: "row",
                    icon: "network-vpn-symbolic",
                    label: name || uuid,
                    action: up ? _("Disconnect") : _("Connect"),
                    run: () => {
                        GLib.spawn_command_line_async(
                            "nmcli con " + (up ? "down " : "up ") + GLib.shell_quote(uuid)
                        );
                        this._invalidatePanel("vpn");
                    },
                });
            });
            if (!rows.length) {
                rows.push({ kind: "note", text: _("No VPN configured") });
            }
            cb(rows);
        });
    }

    /**
     * Builds the Wi-Fi panel's rows from nmcli.
     *
     * @param {Function} cb - Receives row descriptors.
     * @private
     */
    _fetchWifi(cb) {
        // SSID goes last so a name containing a colon cannot break the split.
        Util.spawnCommandLineAsyncIO("nmcli -t -f IN-USE,SIGNAL,SSID dev wifi", (stdout) => {
            const best = new Map();
            String(stdout).split("\n").forEach((line) => {
                const parts = line.match(/^([^:]*):([^:]*):(.*)$/);
                if (!parts) {
                    return;
                }
                const ssid = parts[3].replace(/\\:/g, ":").trim();
                if (!ssid) {
                    return; // hidden network, nothing to label it with
                }
                const signal = parseInt(parts[2], 10) || 0;
                const inUse = parts[1].trim() === "*";
                const prev = best.get(ssid);
                // The same SSID appears once per band and per AP; keep the
                // strongest, and let any in-use sighting win.
                best.set(ssid, {
                    ssid: ssid,
                    signal: Math.max(signal, prev ? prev.signal : 0),
                    inUse: inUse || (prev ? prev.inUse : false),
                });
            });

            const networks = Array.from(best.values())
                .sort((a, b) => (b.inUse - a.inUse) || (b.signal - a.signal))
                .slice(0, 6);

            if (!networks.length) {
                cb([{ kind: "note", text: _("No networks found") }]);
                return;
            }

            cb(
                networks.map((net) => ({
                    kind: "row",
                    icon:
                        net.signal > 60
                            ? "network-wireless-signal-excellent-symbolic"
                            : "network-wireless-signal-weak-symbolic",
                    label: net.ssid,
                    action: net.inUse ? _("Disconnect") : _("Connect"),
                    run: () => {
                        const quoted = GLib.shell_quote(net.ssid);
                        GLib.spawn_command_line_async(
                            net.inUse
                                ? "nmcli con down id " + quoted
                                : "nmcli dev wifi connect " + quoted
                        );
                        this.menu.close(true);
                    },
                }))
            );
        });
    }

    _fetchKdeConnect(cb) {
        // Ask for reachable, paired devices only. Keep names out of commands.
        Gio.DBus.session.call("org.kde.kdeconnect", "/modules/kdeconnect",
            "org.kde.kdeconnect.daemon", "deviceNames",
            new GLib.Variant("(bb)", [true, true]), null,
            Gio.DBusCallFlags.NONE, 3000, this._refreshCancellable, (bus, result) => {
                if (this._removed) return;
                let devices;
                try {
                    [devices] = bus.call_finish(result).deep_unpack();
                } catch (error) {
                    global.logError(error);
                }
                const ids = Object.keys(devices || {});
                const status = !devices ? _("Unavailable") :
                    !ids.length ? _("No devices connected") :
                    ids.length === 1 ? devices[ids[0]] : ids.length + _(" connected");
                const tile = this.tiles.kdeconnect;
                if (tile) {
                    tile.setActive(ids.length > 0);
                    tile.setSubtitle(status);
                }
                if (!cb) return;
                if (!ids.length) {
                    cb([{ status }]);
                    return;
                }
                const rows = ids.map(id => ({id, name: devices[id]}));
                let pending = rows.length;
                for (const row of rows) {
                    Gio.DBus.session.call("org.kde.kdeconnect", "/modules/kdeconnect/devices/" + row.id,
                        "org.kde.kdeconnect.device", "loadedPlugins", null, null,
                        Gio.DBusCallFlags.NONE, 2000, this._refreshCancellable, (conn, reply) => {
                            if (this._removed) return;
                            try {
                                [row.plugins] = conn.call_finish(reply).deep_unpack();
                            } catch (error) {
                                row.plugins = null; // Older daemons may lack loadedPlugins.
                            }
                            if (!--pending) cb(rows);
                        });
                }
            });
    }

    _kdeStatus(bar, device) {
        if (bar._device === device) return;
        bar._device = device;
        bar.destroy_all_children();
        if (!device || !device.id) return;

        const add = (plugin, format) => {
            if (device.plugins && !device.plugins.includes("kdeconnect_" + plugin)) return;
            const path = "/modules/kdeconnect/devices/" + device.id + "/" + plugin;
            const iface = "org.kde.kdeconnect.device." + plugin;
            const group = new St.BoxLayout({style: "spacing: 4px;", visible: false});
            const icon = new St.Icon({icon_type: St.IconType.SYMBOLIC, icon_size: 17});
            const label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
            group.add_child(icon);
            group.add_child(label);
            bar.add_child(group);

            const bus = Gio.DBus.session;
            const cancel = new Gio.Cancellable();
            const read = () => bus.call("org.kde.kdeconnect", path,
                "org.freedesktop.DBus.Properties", "GetAll", new GLib.Variant("(s)", [iface]),
                null, Gio.DBusCallFlags.NONE, 2500, cancel, (conn, reply) => {
                    if (cancel.is_cancelled()) return;
                    try {
                        const [props] = conn.call_finish(reply).deep_unpack();
                        const result = format(key => props[key].deep_unpack());
                        group.visible = !!result;
                        if (result) {
                            icon.icon_name = result[0];
                            label.set_text(result[1]);
                        }
                    } catch (e) {
                        group.hide(); // Device disconnected or plugin disabled.
                    }
                });
            const sub = bus.signal_subscribe("org.kde.kdeconnect", iface, "refreshed", path,
                null, Gio.DBusSignalFlags.NONE, read);
            group.connect("destroy", () => {
                cancel.cancel();
                bus.signal_unsubscribe(sub);
            });
            read();
        };
        if (this.kde_signal) add("connectivity_report", get => {
            const level = get("cellularNetworkStrength");
            const type = get("cellularNetworkType");
            if (level < 0 || !type) return null;
            const strength = ["weak", "ok", "good", "excellent", "excellent"][Math.min(level, 4)];
            return ["network-cellular-signal-" + strength + "-symbolic", type];
        });
        if (this.kde_battery) add("battery", get => {
            if (!get("hasBattery")) return null;
            const charge = get("charge");
            if (charge < 0 || charge > 100) return null;
            const status = get("isCharging") ? "Charging" : "Discharging";
            return [batteryIconName(charge, status) + "-symbolic", charge + "%"];
        });
    }

    _drawKde(list, devices, selected = 0, page = 0) {
        list.destroy_all_children();
        const device = devices[selected];
        this._kdeStatus(list._status, device);
        const line = () => {
            const row = new St.BoxLayout({style: "spacing: 6px; padding: 2px 0;"});
            list.add_child(row);
            return row;
        };
        const button = (row, title, click) => {
            const b = new St.Button({label: title, reactive: true, can_focus: true, track_hover: true});
            b.set_x_expand(true);
            const paint = () => b.set_style("padding: 6px 8px; border-radius: 10px; background-color: " +
                (b.hover ? TILE_HOVER : TILE_IDLE) + ";");
            paint();
            b.connect("notify::hover", paint);
            b.connect("clicked", click);
            row.add_child(b);
        };
        if (device && device.id) {
            const header = line();
            const label = new St.Label({text: device.name, y_align: Clutter.ActorAlign.CENTER});
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            label.set_x_expand(true);
            header.add_child(label);
            if (devices.length > 1) button(header, _("Next device"), () =>
                this._drawKde(list, devices, (selected + 1) % devices.length));
            const actions = KDE_ACTIONS.filter(([key, title, plugin]) =>
                this["kde_" + key] && (!plugin || !device.plugins || device.plugins.includes("kdeconnect_" + plugin))
                && (key !== "sms" || GLib.find_program_in_path("kdeconnect-sms")));
            let row;
            actions.slice(page * 6, page * 6 + 6).forEach(([key, title], index) => {
                if (index % (actions.length === 3 ? 3 : 2) === 0) row = line();
                button(row, _(title), () => {
                    this.menu.close(false);
                    const args = key === "open" || key === "sms"
                        ? [key === "sms" ? "kdeconnect-sms" : "kdeconnect-app", "--device", device.id]
                        : ["python3", this.kdeHelper, device.id, key];
                    Util.spawn(args);
                });
            });
            if (!actions.length) list.add_child(this._panelNote(_("No enabled actions for this device")));
            const pages = Math.ceil(actions.length / 6);
            if (pages > 1) {
                const nav = line();
                button(nav, _("‹ Previous"), () => this._drawKde(list, devices, selected, (page + pages - 1) % pages));
                nav.add_child(new St.Label({text: (page + 1) + " / " + pages, y_align: Clutter.ActorAlign.CENTER}));
                button(nav, _("Next ›"), () => this._drawKde(list, devices, selected, (page + 1) % pages));
            }
        } else {
            list.add_child(this._panelNote(device ? device.status : _("No devices connected")));
        }
        if (this.kde_refresh || this.kde_manage) {
            const footer = line();
            if (this.kde_refresh) button(footer, _("Refresh devices"), () => {
                Util.spawnCommandLineAsync("kdeconnect-cli --refresh", () => {
                    if (this._removed) return;
                    this._fetchKdeConnect(rows => {
                        this.panelCache.kdeconnect = rows;
                        if (this.expandedKey === "kdeconnect" && !list.is_finalized()) this._drawKde(list, rows);
                    });
                });
            });
            if (this.kde_manage) button(footer, _("Manage Devices"), () => {
                this.menu.close(false);
                Util.spawn(["kdeconnect-app"]);
            });
        }
    }

    /**
     * Builds the Bluetooth panel's rows from bluetoothctl.
     *
     * @param {Function} cb - Receives row descriptors.
     * @private
     */
    _fetchBluetooth(cb) {
        this._runAll(
            ["bluetoothctl devices Paired", "bluetoothctl devices Connected"],
            ([pairedOut, connectedOut]) => {
                const devices = String(pairedOut)
                    .split("\n")
                    .map((line) => line.match(/^Device\s+(\S+)\s+(.*)$/))
                    .filter(Boolean)
                    .map((m) => ({ mac: m[1], name: m[2].trim() }));

                if (!devices.length) {
                    cb([{ kind: "note", text: _("No paired devices") }]);
                    return;
                }

                const connected = new Set(
                    String(connectedOut)
                        .split("\n")
                        .map((line) => (line.match(/^Device\s+(\S+)/) || [])[1])
                        .filter(Boolean)
                );

                cb(
                    devices.map((device) => {
                        const isOn = connected.has(device.mac);
                        return {
                            kind: "row",
                            icon: "bluetooth-symbolic",
                            label: device.name,
                            action: isOn ? _("Disconnect") : _("Connect"),
                            run: () => {
                                GLib.spawn_command_line_async(
                                    "bluetoothctl " +
                                        (isOn ? "disconnect " : "connect ") +
                                        device.mac
                                );
                                this.menu.close(true);
                            },
                        };
                    })
                );
            }
        );
    }

    /**
     * Lays the tile specs out two to a row, dropping any open panel directly
     * beneath the row that owns it.
     *
     * @returns {object} The grid actor.
     * @private
     */
    _buildTileGrid() {
        const specs = this._tileSpecs();
        const gap = this.pill_spacing;
        // Redistribute vertical padding across the gaps without growing the grid.
        const rows = Math.ceil(specs.length / 2);
        const trim = rows > 1 && gap > 0 ? Math.min(2, Math.floor(gap / 4)) : 0;
        const rowGap = trim ? gap + Math.floor(2 * trim * rows / (rows - 1)) : gap;
        const grid = new St.BoxLayout({ vertical: true, style: "spacing: " + rowGap + "px;" });
        grid.set_x_expand(true);

        const tileStyle = {
            accent: this.accent,
            foreground: this.foreground,
            radius: this.pill_radius,
            padding: this.pill_padding - trim,
            iconSize: this.pill_icon_size,
            bodyToggles: this.body_toggles !== false,
        };

        for (let i = 0; i < specs.length; i += 2) {
            const rowSpecs = specs.slice(i, i + 2);
            // Clutter's BoxLayout rather than St's: only the layout manager
            // exposes `homogeneous`, and without it every pill is sized to its
            // own content, so "Do Not Disturb" comes out wider than "Night
            // Light" and the grid never lines up.
            const row = new Clutter.Actor({
                layout_manager: new Clutter.BoxLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    homogeneous: true,
                    spacing: gap,
                }),
                x_expand: true,
            });
            rowSpecs.forEach((spec) => {
                if (spec.expand) {
                    // Panels drop in directly beneath the row that owns them.
                    this.panelSlots[spec.expand] = { host: grid, index: i / 2 + 1 };
                }
                const tile = new QuickTile(spec, tileStyle, {
                    onExpand: (key) => this._toggleExpansion(key),
                    onLaunch: (command) => {
                        this.menu.close(true);
                        Util.spawnCommandLine(command);
                    },
                });
                this.tiles[spec.key] = tile;
                row.add_child(tile.actor);
            });
            if (rowSpecs.length === 1) {
                // Odd count: without a filler the homogeneous layout would
                // stretch the last pill across the full width.
                const filler = new St.Widget();
                filler.set_x_expand(true);
                row.add_child(filler);
            }
            grid.add_child(row);
        }
        return grid;
    }

    /**
     * The slider stack: volume (with its device chevron), panel backlight,
     * then each DDC/CI monitor's brightness and contrast on a single line.
     *
     * @returns {object} The stack actor.
     * @private
     */
    _buildSliderStack() {
        const box = new St.BoxLayout({ vertical: true, style: "spacing: 4px;" });
        box.set_x_expand(true);

        this.volumeRow = null;
        this.panelRow = null;

        if (this.show_volume !== false) {
            this.volumeRow = this._sliderRow(
                "audio-volume-high-symbolic",
                (v) => this._setVolume(v),
                "audio"
            );
            box.add_child(this.volumeRow.actor);
            // Index tracks the volume row, so the Sound panel opens under it.
            this.panelSlots.audio = { host: box, index: 1 };
        }

        if (this.show_panel_brightness !== false) {
            this.panelRow = this._sliderRow("display-brightness-symbolic", (v) => setPanelBrightness(v));
            box.add_child(this.panelRow.actor);
        }

        if (this.show_monitor_sliders !== false) {
            this.monitors.forEach((monitor) => box.add_child(this._monitorRow(monitor)));
        }

        return box;
    }

    /**
     * Rebuilds the whole popup from scratch.
     */
    updateMenu() {
        this.menu.removeAll();
        this.tiles = {};
        this.panelSlots = {};

        // Trim the stock chrome: .popup-menu-content pads 1em top and bottom,
        // and .popup-menu-item pads 1.75em left and right, which leaves a wide
        // dead margin around a grid like this one.
        this.menu.box.set_style("padding: 8px;");

        const root = new St.BoxLayout({ vertical: true, style: "spacing: 10px;" });
        root.set_x_expand(true);

        root.add_child(this._buildHeader());
        root.add_child(this._buildSliderStack());
        root.add_child(this._buildTileGrid());

        const shell = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            activate: false,
            hover: false,
        });
        shell.actor.set_style("padding: 0px;");
        shell.addActor(root, { span: -1, expand: true });
        this.menu.addMenuItem(shell);

        for (const key of Object.keys(this.panelCache)) {
            if (!this.panelSlots[key]) delete this.panelCache[key];
        }
        if (!this.panelSlots[this.expandedKey]) this.expandedKey = null;
        this.panelActor = null;
        this._syncExpansion();

        this._syncRadioState("wifi");
        this._syncRadioState("bluetooth");
        if (this.menu.isOpen) {
            this.updateStatus();
        } else {
            this._refreshBattery();
        }
    }

    /**
     * Detects connected monitors and retrieves their brightness and contrast settings.
     *
     * @param {boolean} [init=true] - Whether the detection is happening on initialization.
     * @returns {Promise<void>} Resolves once the monitors have been read.
     */
    async updateMonitors(init = true) {
        this.detecting = true;
        global.log("Detecting displays...");
        try {
            const displays = await getDisplays(() => !this._removed);
            if (this._removed) return;
            this.monitors = displays.map(d => new Monitor(d.index, d.name, d.bus));

            if (this.monitors.length === 0) {
                global.log("Could not find any ddc/ci displays.", "warning");
            }

            if (init) this.updateMenu();

            for (const monitor of this.monitors) {
                if (this._removed) return;
                global.log("Getting brightness of display " + monitor.index + "...");
                await monitor.updateBrightness();
                if (this._removed) return;
                await monitor.updateContrast();
            }

            if (!init && !this._removed) this.updateMenu();
        } finally {
            this.detecting = false;
        }
    }

    /**
     * Brings the wired adapter up or down.
     *
     * @param {boolean} state - True to connect.
     * @private
     */
    _setWired(state) {
        if (!this.wiredDevice) {
            return;
        }
        try {
            GLib.spawn_command_line_async(
                "nmcli device " +
                    (state ? "connect " : "disconnect ") +
                    GLib.shell_quote(this.wiredDevice)
            );
        } catch (e) {
            global.logError("Error toggling wired in Cinnamon Quick Hub applet: " + e);
        }
    }

    _setKeepAwake(on) {
        if (!on) {
            const request = this._keepAwake;
            this._keepAwake = null;
            if (request && request.connection) request.connection.close(null, null);
            if (!this._removed) this._refreshKeepAwake();
            return;
        }

        if (this._removed || this._keepAwake) return;
        const request = { connection: null, active: false };
        this._keepAwake = request;

        const failed = error => {
            if (this._keepAwake !== request) return;
            this._setKeepAwake(false);
            Main.notifyError(_("Could not keep the session awake"), error.message);
        };

        // The session manager releases the inhibitor when its D-Bus client
        // disconnects. A private connection makes that lifetime match this
        // toggle, including removal while the Inhibit call is still pending.
        try {
            const address = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null);
            const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
                Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
            Gio.DBusConnection.new_for_address(address, flags, null, null, (_source, result) => {
                let connection;
                try {
                    connection = Gio.DBusConnection.new_for_address_finish(result);
                } catch (error) {
                    failed(error);
                    return;
                }

                if (this._keepAwake !== request) {
                    connection.close(null, null);
                    return;
                }
                request.connection = connection;
                connection.connect("closed", () => failed(new Error(_("Session bus disconnected"))));
                const args = new GLib.Variant("(susu)", [
                    this._keepAwakeAppId, 0, _("Keep Awake"), INHIBIT_SUSPEND | INHIBIT_IDLE,
                ]);
                connection.call(SESSION_MANAGER, SESSION_MANAGER_PATH, SESSION_MANAGER, "Inhibit",
                    args, null, Gio.DBusCallFlags.NO_AUTO_START, 5000, null, (bus, reply) => {
                        if (this._keepAwake !== request) return;
                        try {
                            bus.call_finish(reply);
                            request.active = true;
                            this._refreshKeepAwake();
                        } catch (error) {
                            failed(error);
                        }
                    });
            });
        } catch (error) {
            failed(error);
        }
        this._refreshKeepAwake();
    }

    _refreshKeepAwake() {
        const tile = this.tiles.awake;
        if (!tile) return;

        const request = this._keepAwake;
        tile.setActive(Boolean(request));
        if (request) {
            tile.setSubtitle(request.active ? _("No timeout") : _("Requesting inhibition…"));
        } else {
            const timeout = displayTimeout();
            tile.setSubtitle(timeout === null ? "" : _("Screen off") + " " + shortDuration(timeout));
        }
    }

    /**
     * Brings the VPN up or down.
     *
     * Turning it off drops whatever is currently active; turning it on brings
     * up the last active tunnel, or the first configured one if none has been
     * up this session.
     *
     * @param {boolean} state - True to connect.
     * @private
     */
    _setVpn(state) {
        const uuid = state ? this.vpnDefaultUuid : this.vpnActiveUuid;
        if (!uuid) {
            return;
        }
        try {
            GLib.spawn_command_line_async(
                "nmcli con " + (state ? "up " : "down ") + GLib.shell_quote(uuid)
            );
        } catch (e) {
            global.logError("Error toggling VPN in Cinnamon Quick Hub applet: " + e);
        }
    }

    /**
     * Turns Wi-Fi on or off.
     *
     * Async on purpose: spawn_command_line_sync blocks the compositor for as
     * long as nmcli takes, which is visible as a stutter when you flip it.
     *
     * @param {boolean} state - Desired radio state.
     * @private
     */
    _setWifi(state) {
        try {
            this._runRadioCommand("wifi", state ? "nmcli radio wifi on" : "nmcli radio wifi off");
        } catch (e) {
            global.logError("Error toggling Wi-Fi in Cinnamon Quick Hub applet: " + e);
        }
    }

    /**
     * Turns Bluetooth on or off. Async for the same reason as _setWifi.
     *
     * @param {boolean} state - Desired radio state.
     * @private
     */
    _setBluetooth(state) {
        try {
            this._runRadioCommand("bluetooth", state ? "bluetoothctl power on" : "bluetoothctl power off");
        } catch (e) {
            global.logError("Error toggling Bluetooth in Cinnamon Quick Hub applet: " + e);
        }
    }

    /**
     * Airplane mode: every radio nmcli knows about.
     *
     * @param {boolean} state - True to switch the radios off.
     * @private
     */
    _setAirplane(state) {
        try {
            this._runRadioCommand("wifi", state ? "nmcli radio all off" : "nmcli radio all on");
        } catch (e) {
            global.logError("Error toggling airplane mode in Cinnamon Quick Hub applet: " + e);
        }
    }


    /**
     * Sets the default sink volume.
     *
     * pactl rather than Cvc: this only needs a fire-and-forget write on
     * drag-end, and Cvc would mean carrying a live MixerControl and its
     * state-changed handshake for no gain here.
     *
     * @param {number} percent - 0-100.
     * @private
     */
    _setVolume(percent) {
        try {
            GLib.spawn_command_line_async(
                "pactl set-sink-volume @DEFAULT_SINK@ " + Math.max(0, Math.min(100, percent)) + "%"
            );
        } catch (e) {
            global.logError("Error setting volume in Cinnamon Quick Hub applet: " + e);
        }
    }

    _runRadioCommand(key, command) {
        const refresh = () => {
            if (!this._removed) this._refreshRadio(key);
        };
        Util.spawnCommandLineAsync(command, refresh, refresh);
    }

    // During login the panel can exist before its zone sizes are ready.
    getPanelIconSize(type = St.IconType.FULLCOLOR) {
        const size = super.getPanelIconSize(type);
        const fallback = type === St.IconType.SYMBOLIC ? 16 : 24;
        const height = this.panel ? Math.floor(this._panelHeight / (global.ui_scale || 1)) : 0;
        const limit = height > 0 ? height : fallback;
        return Number.isFinite(size) && size > 0 && size <= limit ? size : Math.min(fallback, limit);
    }

    _syncPanelSizes() {
        const size = this.getPanelIconSize(St.IconType.SYMBOLIC);
        for (const icon of [this.wifiIcon, this.bluetoothIcon, this._applet_icon]) {
            if (icon) icon.set_icon_size(size);
        }
    }

    _statusTooltip(icon, title, read) {
        icon.reactive = true;
        icon.track_hover = true;
        icon.connect("notify::hover", () => {
            if (this._removed) return;
            if (!icon.hover) {
                if (this._hoveredStatus === icon) {
                    this._hoveredStatus = null;
                    this.set_applet_tooltip(DEFAULT_TOOLTIP);
                }
                return;
            }
            this._hoveredStatus = icon;
            const request = this._statusRequest = {};
            this._applet_tooltip.preventShow = false;
            this.set_applet_tooltip(title);
            read(status => {
                if (this._removed || this._hoveredStatus !== icon || this._statusRequest !== request) return;
                this.set_applet_tooltip(title + " · " + status);
                if (this._applet_tooltip.visible) this._applet_tooltip.show();
            });

        });
    }

    _watchPanelStatus(bus) {
        this._statusBus = bus;
        const subscribe = (sender, iface, member, path, arg0, changed) => {
            const id = bus.signal_subscribe(sender, iface, member, path, arg0, Gio.DBusSignalFlags.NONE,
                (_connection, _sender, _path, _iface, _member, params) => {
                    if (!this._removed) changed(params.deep_unpack());
                });
            this._statusSignals.push(id);
        };
        const properties = (sender, path, iface, keys, refresh) => {
            subscribe(sender, "org.freedesktop.DBus.Properties", "PropertiesChanged", path, iface,
                ([_iface, changed, invalidated]) => {
                    if (keys.some(key => key in changed || invalidated.includes(key))) refresh();
                });
        };
        const owner = (name, refresh) => {
            subscribe("org.freedesktop.DBus", "org.freedesktop.DBus", "NameOwnerChanged",
                "/org/freedesktop/DBus", name, refresh);
        };

        const nm = "org.freedesktop.NetworkManager";
        const wifi = () => this._refreshRadio("wifi");
        properties(nm, "/org/freedesktop/NetworkManager", nm,
            ["WirelessEnabled", "WirelessHardwareEnabled"], wifi);
        owner(nm, wifi);

        const bluez = "org.bluez";
        const adapter = "org.bluez.Adapter1";
        const bluetooth = () => this._refreshRadio("bluetooth");
        properties(bluez, null, adapter, ["Powered"], bluetooth);
        subscribe(bluez, "org.freedesktop.DBus.ObjectManager", "InterfacesAdded", "/", null,
            ([_path, interfaces]) => {
                if (adapter in interfaces) bluetooth();
            });
        subscribe(bluez, "org.freedesktop.DBus.ObjectManager", "InterfacesRemoved", "/", null,
            ([_path, interfaces]) => {
                if (interfaces.includes(adapter)) bluetooth();
            });
        owner(bluez, bluetooth);

        const upower = "org.freedesktop.UPower";
        const battery = () => this._refreshBattery();
        properties(upower, "/org/freedesktop/UPower/devices/DisplayDevice", upower + ".Device",
            ["Percentage", "State", "IsPresent"], battery);
        owner(upower, battery);
    }

    _refreshRadio(key) {
        const wifi = key === "wifi";
        const command = wifi ? "LC_ALL=C nmcli radio wifi" : "LC_ALL=C bluetoothctl show";
        const request = {};
        this._radioRequests[key] = request;
        Util.spawnCommandLineAsyncIO(command, out => {
            if (this._removed || this._radioRequests[key] !== request) return;
            this._radioEnabled[key] = wifi ? String(out).trim() === "enabled" : /Powered:\s+yes/.test(out);
            this._syncRadioState(key);
        });
    }

    _syncRadioState(key) {
        const on = this._radioEnabled[key];
        if (on === undefined) return;

        const wifi = key === "wifi";
        const icon = wifi ? this.wifiIcon : this.bluetoothIcon;
        const name = wifi ? "network-wireless" : "bluetooth";
        icon.icon_name = name + (on ? "-symbolic" : "-disabled-symbolic");
        icon.opacity = on ? 255 : 130;
        if (this.tiles[key]) this.tiles[key].setActive(on);
        if (wifi && this.tiles.airplane) this.tiles.airplane.setActive(!on);
    }

    /**
     * Refreshes every readout in the popup from the live system state.
     */
    updateStatus() {
        if (this._removed) return;
        this._refreshBattery();
        this._refreshVolume();
        this._refreshPanelBrightness();
        this._refreshTiles();
        this.monitors.forEach((monitor) => monitor.updateBrightness());
    }

    /**
     * @private
     */
    _refreshBattery() {
        this._batteryStatus = null;
        if (!this.batteryLabel) {
            return;
        }
        try {
            const name = this._findBattery();
            if (!name) {
                this.batteryLabel.set_text("--%");
                // Desktop with no battery: nothing useful to show in the panel.
                this.set_applet_label("");
                if (this.panelIconName !== "preferences-system") {
                    this.panelIconName = "preferences-system";
                    this.set_applet_icon_symbolic_name("preferences-system");
                }
                return;
            }
            const base = "/sys/class/power_supply/" + name + "/";
            const decoder = new TextDecoder();
            const read = (file) => {
                const [ok, contents] = GLib.file_get_contents(base + file);
                // decode(), not String(): file_get_contents hands back a
                // Uint8Array, and stringifying one is the deprecated path GJS
                // warns about on every call.
                return ok ? decoder.decode(contents).trim() : "";
            };
            const capacity = read("capacity");
            const status = read("status");
            this._batteryStatus = capacity + "% · " + status;

            this.batteryLabel.set_text(capacity + "%");
            if (this.batteryIcon) {
                this.batteryIcon.set_icon_name(
                    status === "Charging"
                        ? "battery-good-charging-symbolic"
                        : "battery-good-symbolic"
                );
            }

            // Panel readout: battery icon plus percentage, in place of the
            // static settings cog.
            this.set_applet_label(this.panel_show_percentage === false ? "" : capacity + "%");
            const iconName =
                this.panel_show_battery_icon === false
                    ? "preferences-system"
                    : batteryIconName(parseInt(capacity, 10) || 0, status);
            if (iconName !== this.panelIconName) {
                this.panelIconName = iconName;
                this.set_applet_icon_symbolic_name(iconName);
            }
        } catch (e) {
            this.batteryLabel.set_text("--%");
        }
    }

    /**
     * Finds the internal battery under /sys/class/power_supply.
     *
     * Not hardcoded to BAT0: this machine's pack is BAT1, and the directory
     * also carries hidpp_battery_0 for a paired Logitech device, which reports
     * its own charge and would otherwise be shown as the laptop's.
     *
     * @returns {string|null} Device directory name, or null if none.
     * @private
     */
    _findBattery() {
        try {
            const iter = Gio.File.new_for_path("/sys/class/power_supply")
                .enumerate_children("standard::name", Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = iter.next_file(null)) !== null) {
                if (/^BAT/i.test(info.get_name())) {
                    return info.get_name();
                }
            }
        } catch (e) {
            global.logError("Cinnamon Quick Hub: battery lookup failed: " + e);
        }
        return null;
    }

    /**
     * @private
     */
    _refreshVolume() {
        if (!this.volumeRow) {
            return;
        }
        Util.spawnCommandLineAsyncIO(
            "pactl get-sink-volume @DEFAULT_SINK@",
            (stdout) => {
                const match = String(stdout).match(/(\d+)%/);
                if (!this._removed && match && this.volumeRow) {
                    this.volumeRow.slider.setValue(Math.min(100, parseInt(match[1], 10)) / 100);
                }
            }
        );
    }

    /**
     * @private
     */
    _refreshPanelBrightness() {
        getPanelBrightness((percent) => {
            if (!this._removed && percent !== null && this.panelRow) {
                this.panelRow.slider.setValue(percent / 100);
            }
        });
    }

    /**
     * Pushes live state onto every tile.
     *
     * @private
     */
    _refreshTiles() {
        const tile = (key) => this._removed ? null : this.tiles[key];

        this._refreshKeepAwake();

        if (tile("wired")) {
            Util.spawnCommandLineAsyncIO(
                "nmcli -t -f DEVICE,TYPE,STATE,CONNECTION device status",
                (out) => {
                    if (!tile("wired")) {
                        return;
                    }
                    let device = null;
                    let name = "";
                    let up = false;
                    String(out).split("\n").forEach((line) => {
                        const m = line.match(/^([^:]*):([^:]*):([^:]*):(.*)$/);
                        if (!m || m[2] !== "ethernet") {
                            return;
                        }
                        // Prefer a connected adapter if there is more than one.
                        if (!device || m[3] === "connected") {
                            device = m[1];
                            up = m[3] === "connected";
                            name = m[4].trim();
                        }
                    });
                    this.wiredDevice = device;
                    tile("wired").setActive(up);
                    tile("wired").setSubtitle(
                        up ? name : device ? _("Not connected") : _("No adapter")
                    );
                }
            );
        }

        if (tile("vpn")) {
            Util.spawnCommandLineAsyncIO("nmcli -t -f UUID,TYPE,ACTIVE,NAME con show", (out) => {
                if (!tile("vpn")) {
                    return;
                }
                let activeUuid = null;
                let activeName = "";
                let firstUuid = null;
                let count = 0;
                String(out).split("\n").forEach((line) => {
                    const m = line.match(/^([^:]*):([^:]*):([^:]*):(.*)$/);
                    if (!m || (m[2] !== "vpn" && m[2] !== "wireguard")) {
                        return;
                    }
                    count += 1;
                    if (!firstUuid) {
                        firstUuid = m[1];
                    }
                    if (m[3] === "yes") {
                        activeUuid = m[1];
                        activeName = m[4].trim();
                    }
                });
                this.vpnActiveUuid = activeUuid;
                // Remember what to bring back up when the pill is switched on.
                this.vpnDefaultUuid = activeUuid || this.vpnDefaultUuid || firstUuid;
                tile("vpn").setActive(Boolean(activeUuid));
                tile("vpn").setSubtitle(
                    activeUuid
                        ? activeName
                        : count
                        ? _("Not connected")
                        : _("None configured")
                );
            });
        }

        if (tile("wifi")) {
            Util.spawnCommandLineAsyncIO(
                "nmcli -t -f active,ssid dev wifi",
                (stdout) => {
                    const line = String(stdout)
                        .split("\n")
                        .find((l) => l.startsWith("yes:"));
                    if (tile("wifi")) {
                        tile("wifi").setSubtitle(line ? line.slice(4) : "");
                    }
                }
            );
        }

        if (tile("bluetooth")) {
            // The connected device belongs on the pill, the same way the SSID
            // sits under Wi-Fi. Without this the pill said only "Bluetooth"
            // and you had to open the panel to see what was attached.
            Util.spawnCommandLineAsyncIO("bluetoothctl devices Connected", (out) => {
                if (!tile("bluetooth")) {
                    return;
                }
                const names = String(out)
                    .split("\n")
                    .map((line) => (line.match(/^Device\s+\S+\s+(.*)$/) || [])[1])
                    .filter(Boolean)
                    .map((name) => name.trim());
                tile("bluetooth").setSubtitle(
                    names.length > 1 ? names.length + " " + _("devices") : names[0] || ""
                );
            });
        }

        if (tile("power")) this._refreshPower();

        if (tile("fan")) {
            this._runAll(
                ["fw-fanctrl print current", "fw-fanctrl print speed"],
                ([current, speed]) => {
                    if (!tile("fan")) {
                        return;
                    }
                    const strategy = (current.match(/Strategy in use:\s*'([^']+)'/) || [])[1] || "";
                    const duty = (speed.match(/'(\d+%)'/) || [])[1] || "";
                    tile("fan").setSubtitle([strategy, duty].filter(Boolean).join("  \u00b7  "));
                }
            );
        }

        if (tile("nightlight")) {
            tile("nightlight").setActive(
                getBool("org.cinnamon.settings-daemon.plugins.color", "night-light-enabled", false)
            );
        }
    }

    /**
     * Only load XApp and the tray controller when the tray is enabled.
     */
    _syncTray() {
        if (this.enableTray && !this.tray) {
            this.tray = new Me.imports.tray.TrayOverflow(this, this._orientation);
            this.tray.manager_container.connect("enter-event", () => {
                this._applet_tooltip.hide();
                this._applet_tooltip.preventShow = true;
            });
            this.tray.manager_container.connect("leave-event", () => {
                this._applet_tooltip.preventShow = false;
            });
        } else if (!this.enableTray && this.tray) {
            this.tray.destroy();
            this.tray = null;
            this._applet_tooltip.preventShow = false;
        }
    }

    on_show_all_clicked() {
        if (this.tray) this.tray.on_show_all_clicked();
    }

    _syncRightGap() {
        if (!this.menu.isOpen || !this.statusButton.get_stage()) return;
        const actor = this.menu.actor;
        const monitor = Main.layoutManager.findMonitorForActor(this.statusButton);
        const limit = monitor.x + monitor.width - this.popup_gap * global.ui_scale;
        // Only shift a menu that would intrude into the right margin.
        actor.translation_x = Math.min(0, limit - actor.x - actor.width);
    }

    _stylePopup() {
        this._syncRightGap();
        const gap = this.popup_gap * global.ui_scale;
        const radius = this.popup_rounded ? this.popup_radius : 0;
        const actor = this.menu.actor;
        actor.translation_y = this._orientation === St.Side.BOTTOM ? -gap : gap;
        const limits = (actor.style || "").replace(/border-radius:[^;]+;/g, "").trim();
        actor.set_style(limits + " border-radius: " + radius + "px;");
    }

    _openQuickSettings() {
        if (this.menu.isOpen) return;
        const actor = this.menu.actor;
        actor.remove_transition("opacity");
        actor.opacity = 255;
        this.menu.open(false);
        if (Main.wm.desktop_effects_menus && this.menu.isOpen) {
            actor.opacity = 220;
            actor.ease({ opacity: 255, duration: 65, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
        }
    }

    on_applet_clicked() {
        if (this.menu.isOpen) {
            this.menu.close(true);
            return;
        }
        this._openQuickSettings();
    }

    /**
     * Releases session resources and detaches the applet's UI.
     */
    on_applet_removed_from_panel() {
        this._removed = true;
        this._setKeepAwake(false);
        this._refreshCancellable.cancel();
        this._cancelPanelPrefetch();
        for (const id of this._invalidationIds.values()) GLib.source_remove(id);
        this._invalidationIds.clear();
        if (this.lastTooltipTimeoutID !== null) {
            clearTimeout(this.lastTooltipTimeoutID);
            this.lastTooltipTimeoutID = null;
        }
        if (this._sizeSignals) {
            for (const [source, id] of this._sizeSignals) source.disconnect(id);
            this._sizeSignals = null;
        }
        if (this.panelClock) this.panelClock.destroy();
        if (this.tray) {
            this.tray.destroy();
            this.tray = null;
        }
        for (const id of this._statusSignals) this._statusBus.signal_unsubscribe(id);
        this._statusSignals.length = 0;
        if (this._monitorRescanId) {
            GLib.source_remove(this._monitorRescanId);
            this._monitorRescanId = 0;
        }
        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }
        for (const monitor of this.monitors) {
            monitor.menuSlider = null;
            monitor.contrastSlider = null;
        }
        this.menu.close(false);
        this.menu.destroy();
        this._applet_context_menu.close(false);
        this._applet_context_menu.destroy();
        this._applet_tooltip.destroy();
        this.settings.finalize();
    }

    /**
     * Handles the applet being added to the panel, initializing monitor detection.
     */
    on_applet_added_to_panel() {
        if (!this._sizeSignals) {
            this._sizeSignals = [[this.panel, "icon-size-changed"], [this.panel, "size-changed"],
                [global, "scale-changed"], [this.actor, "notify::mapped"]].map(([source, signal]) =>
                [source, source.connect(signal, () => this._syncPanelSizes())]);
        }
        this._syncPanelSizes();
        if (!this.detecting) {
            this.updateMonitors();
        }
    }

    /**
     * Handles scroll events on the applet, adjusting the brightness of the connected monitors.
     *
     * @param {object} actor - The actor receiving the scroll event.
     * @param {object} event - The scroll event object.
     * @private
     */
    _onScrollEvent(actor, event) {
        let direction = event.get_scroll_direction();
        if (direction == Clutter.ScrollDirection.SMOOTH) {
            return;
        }

        clearTimeout(this.lastTooltipTimeoutID);
        let percentStep = (direction == Clutter.ScrollDirection.UP) ? BRIGHTNESS_ADJUSTMENT_STEP : -BRIGHTNESS_ADJUSTMENT_STEP;
        let tooltipMessage = this.monitors.map(monitor => {
            // Step and readout are in percent; the device value is scaled to
            // whatever range that monitor actually reports.
            const step = Math.round((percentStep * monitor.brightnessMax) / 100) || percentStep;
            monitor.setBrightness(monitor.brightness + step);
            const percent = Math.round((monitor.brightness / monitor.brightnessMax) * 100);
            return `${monitor.name}: ${percent}%`;
        }).join("\n");

        this.set_applet_tooltip(tooltipMessage);
        this._applet_tooltip.show();
        this.lastTooltipTimeoutID = setTimeout(() => {
            this.lastTooltipTimeoutID = null;
            this._applet_tooltip.hide();
            this.set_applet_tooltip(DEFAULT_TOOLTIP);
        }, 2500);
    }
}

/**
 * Asynchronously detects connected displays using the `ddcutil detect` command and parses the output
 * to retrieve the display index, bus number, and model name.
 *
 * @returns {Promise<Array<object>>} A promise that resolves with an array of display objects.
 * Each display object contains the following properties:
 *   - {number} index - The display index.
 *   - {string} name - The display name, typically the model name.
 *   - {number} bus - The I2C bus number used to communicate with the display.
 *
 * @throws {Error} If the `ddcutil detect` command fails, logs the error and shows a notification dialog.
 */
async function getDisplays(isActive) {
    if (!GLib.find_program_in_path("ddcutil")) return [];
    const ddcutilOutput = await new Promise((resolve, reject) => {
        Util.spawnCommandLineAsyncIO(
            `ddcutil detect`,
            (stdout, stderr, exitCode) => {
                if (!isActive()) {
                    resolve("");
                } else if (exitCode == 0) {
                    resolve(stdout); // Command successful, resolve with output
                } else {
                    // Log the error and show a notification dialog for failure
                    global.logError("Failed to detect displays: " + stderr);
                    const dialog = new ModalDialog.NotifyDialog([
                        "Failed to detect displays.",
                        "Make sure you have ddcutil installed and the correct permissions.",
                        "Error: " + stderr
                    ].join("\n"));
                    dialog.open();
                    reject(stderr);
                }
            }
        );
    });

    let displays = []; // Array to store detected displays
    const lines = ddcutilOutput.split("\n");
    let currentDisplay = null;

    // Parse the output from ddcutil to extract display information
    for (const line of lines) {
        const displayMR = line.match(/^Display (\d+)$/); // Match for display index

        if (displayMR && displayMR.length === 2) {
            const index = parseInt(displayMR[1], 10); // Extract display index

            // If a display was being processed, complete its info and push it to the list
            if (currentDisplay) {
                if (currentDisplay.name === undefined) {
                    currentDisplay.name = currentDisplay.fallbackName;
                }
                displays.push(currentDisplay);
            }

            // Start processing a new display
            currentDisplay = {
                index,
                fallbackName: displayMR[0], // Use fallback name if model is unavailable
            };
        } else {
            // Continue processing the current display
            if (currentDisplay) {
                // Match for I2C bus number
                const busMR = line.match(/^\s+I2C bus:\s+\/dev\/i2c-(\d+)$/);

                if (busMR && busMR.length === 2 && currentDisplay.bus === undefined) {
                    currentDisplay.bus = parseInt(busMR[1], 10); // Extract and assign the bus number
                } else {
                    // Match for model name
                    const modelMR = line.match(/^\s+Model:\s+(.+)$/);

                    if (modelMR && modelMR.length === 2 && currentDisplay.name === undefined) {
                        currentDisplay.name = modelMR[1]; // Assign the model name if available
                    }
                }
            } else {
                continue; // Skip lines if no current display is being processed
            }
        }
    }

    // Finalize the last detected display and add it to the list
    if (currentDisplay) {
        if (currentDisplay.name === undefined) {
            currentDisplay.name = currentDisplay.fallbackName;
        }
        displays.push(currentDisplay);
    }

    global.log(`Detected ${displays.length} displays.`); // Log the number of detected displays
    return displays;
}

/**
 * Entry point function that creates and returns a new instance of the CinnamonQuickHubApplet.
 *
 * @param {object} metadata - Metadata about the applet.
 * @param {string} orientation - The orientation of the applet within the panel.
 * @param {number} panel_height - The height of the panel.
 * @param {number} instance_id - A unique instance identifier for the applet.
 *
 * @returns {CinnamonQuickHubApplet} A new instance of the CinnamonQuickHubApplet.
 */
function main(metadata, orientation, panel_height, instance_id) {
    const applet = new CinnamonQuickHubApplet(metadata, orientation, panel_height, instance_id);
    return applet;
}
