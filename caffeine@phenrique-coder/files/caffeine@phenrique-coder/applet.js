const Applet = imports.ui.applet;
const AppletManager = imports.ui.appletManager;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const ModalDialog = imports.ui.modalDialog;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gettext = imports.gettext;

const UUID = "caffeine@phenrique-coder";
const LocalLib = AppletManager.applets[UUID].lib;
const { InhibitManager } = LocalLib.inhibitManager;
const { AutomationManager } = LocalLib.automationManager;

Gettext.bindtextdomain(UUID, `${GLib.get_home_dir()}/.local/share/locale`);

function _(str) {
    return Gettext.dgettext(UUID, str);
}

const DURATION_PRESETS = [
    { seconds: 0, label: "Indefinite" },
    { seconds: 900, label: "15 minutes" },
    { seconds: 1800, label: "30 minutes" },
    { seconds: 3600, label: "1 hour" },
    { seconds: 7200, label: "2 hours" },
    { seconds: 14400, label: "4 hours" }
];

class CaffeineApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this._uuid = metadata.uuid;
        this._appletPath = metadata.path;
        this._version = metadata.version || "1.0.0";
        this._website = metadata.website || "https://github.com/phenrique-coder/Caffeine-Cinnamon";
        this._author = metadata.author || "phenrique-coder";
        this._instanceId = instanceId;
        this._hotkeyId = `${UUID}-toggle-${instanceId}`;

        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._manualActive = false;
        this._autoActive = false;
        this._autoReasons = [];
        this._remainingSeconds = 0;
        this._countdownTimeoutId = 0;
        this._startupTimeoutId = 0;
        this._steamTimeoutId = 0;
        this._steamFrame = 0;
        this._lastActiveState = false;

        this._inhibitManager = new InhibitManager();
        this._automationManager = new AutomationManager({
            onAutoStateChanged: (autoActive, reasons) => {
                this._autoActive = autoActive;
                this._autoReasons = reasons;
                this._applyInhibitState();
            },
            onPowerDisable: (reason, pct) => {
                this._handlePowerDisable(reason, pct);
            }
        });

        this._initSettings();
        this._buildContextMenu();
        this._registerKeybinding();
        this._syncAutomationConfig();
        this._updateVisuals();
        this._scheduleStartupActivation();
    }

    _initSettings() {
        this.settings = new Settings.AppletSettings(this, this._uuid, this._instanceId);

        this.settings.bind("inhibit-scope", "inhibitScope", () => this._applyInhibitState());
        this.settings.bind("default-duration", "defaultDuration", null);
        this.settings.bind("use-systemd-inhibit", "useSystemdInhibit", () => this._applyInhibitState());

        this.settings.bind("start-enabled", "startEnabled", () => {
            if (this._startupMenuItem) {
                this._startupMenuItem.setToggleState(this.startEnabled);
            }
        });
        this.settings.bind("startup-delay", "startupDelay", null);
        this.settings.bind("startup-duration", "startupDuration", null);

        this.settings.bind("notify-on-toggle", "notifyOnToggle", null);
        this.settings.bind("notify-on-auto", "notifyOnAuto", null);

        this.settings.bind("auto-fullscreen", "autoFullscreen", () => this._syncAutomationConfig());
        this.settings.bind("auto-apps", "autoApps", () => this._syncAutomationConfig());
        this.settings.bind("watched-apps", "watchedApps", () => this._syncAutomationConfig());

        this.settings.bind("disable-on-battery", "disableOnBattery", () => this._syncAutomationConfig());
        this.settings.bind("disable-on-low-battery", "disableOnLowBattery", () => this._syncAutomationConfig());
        this.settings.bind("low-battery-threshold", "lowBatteryThreshold", () => this._syncAutomationConfig());

        this.settings.bind("icon-style", "iconStyle", () => this._updateVisuals(true));
        this.settings.bind("icon-animation-enabled", "iconAnimationEnabled", () => this._updateVisuals(false));
        this.settings.bind("custom-active-icon", "customActiveIcon", () => this._updateVisuals(false));
        this.settings.bind("custom-inactive-icon", "customInactiveIcon", () => this._updateVisuals(false));
        this.settings.bind("show-timer-label", "showTimerLabel", () => this._updateVisuals(false));

        this.settings.bind("toggle-keybinding", "toggleKeybinding", () => this._registerKeybinding());
    }

    _buildContextMenu() {
        this._statusItem = new PopupMenu.PopupMenuItem("", { reactive: false });
        this._statusItem.label.add_style_class_name("caffeine-status-item");
        this._applet_context_menu.addMenuItem(this._statusItem);

        this._sessionInfoItem = new PopupMenu.PopupMenuItem("", { reactive: false });
        this._sessionInfoItem.label.add_style_class_name("caffeine-mode-label");
        this._applet_context_menu.addMenuItem(this._sessionInfoItem);

        this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._toggleItem = new PopupMenu.PopupSwitchMenuItem(_("Keep screen awake"), false);
        this._toggleItem.connect("toggled", (_item, state) => {
            if (state) {
                this._activateManual(Number(this.defaultDuration || 0), false);
            } else {
                this._deactivateManual(false);
            }
        });
        this._applet_context_menu.addMenuItem(this._toggleItem);

        this._durationSubMenu = new PopupMenu.PopupSubMenuMenuItem(_("Activate for..."));
        for (const preset of DURATION_PRESETS) {
            const item = new PopupMenu.PopupMenuItem(_(preset.label));
            item.connect("activate", () => {
                this._activateManual(preset.seconds, true);
            });
            this._durationSubMenu.menu.addMenuItem(item);
        }
        this._applet_context_menu.addMenuItem(this._durationSubMenu);

        this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._startupMenuItem = new PopupMenu.PopupSwitchMenuItem(
            _("Enable on startup"),
            Boolean(this.startEnabled)
        );
        this._startupMenuItem.connect("toggled", (_item, state) => {
            this.startEnabled = state;
        });
        this._applet_context_menu.addMenuItem(this._startupMenuItem);
    }

    _registerKeybinding() {
        try {
            Main.keybindingManager.removeHotKey(this._hotkeyId);
        } catch (e) {
            // Ignore if not previously registered
        }

        if (this.toggleKeybinding && this.toggleKeybinding.trim() !== "") {
            Main.keybindingManager.addHotKey(
                this._hotkeyId,
                this.toggleKeybinding,
                () => this._toggleManual(true)
            );
        }
    }

    _scheduleStartupActivation() {
        if (!this.startEnabled) {
            return;
        }

        const delay = Math.max(0, Number(this.startupDelay || 0));
        const duration = Number(this.startupDuration || 0);

        if (delay === 0) {
            this._activateManual(duration, false);
            return;
        }

        this._startupTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
            this._startupTimeoutId = 0;
            if (this.startEnabled && !this._manualActive) {
                this._activateManual(duration, false);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncAutomationConfig() {
        this._automationManager.updateConfig({
            fullscreenEnabled: this.autoFullscreen,
            appWatchEnabled: this.autoApps,
            watchedApps: this.watchedApps,
            disableOnBattery: this.disableOnBattery,
            disableOnLowBattery: this.disableOnLowBattery,
            lowBatteryThreshold: this.lowBatteryThreshold
        });
    }

    _toggleManual(notifyUser = true) {
        if (this._manualActive) {
            this._deactivateManual(notifyUser);
        } else {
            this._activateManual(Number(this.defaultDuration || 0), notifyUser);
        }
    }

    _activateManual(durationSeconds = 0, notifyUser = false) {
        this._clearCountdown();
        this._stopSteamAnimation();
        this._manualActive = true;
        this._remainingSeconds = Math.max(0, Number(durationSeconds || 0));

        if (this._remainingSeconds > 0) {
            this._startCountdown();
        }

        this._applyInhibitState();

        if (notifyUser && this.notifyOnToggle) {
            const msg = this._remainingSeconds > 0
                ? _("Caffeine enabled for %s").format(this._formatDurationHuman(this._remainingSeconds))
                : _("Caffeine enabled (indefinite)");
            this._notify(_("Caffeine"), msg);
        }
    }

    _deactivateManual(notifyUser = false) {
        this._clearCountdown();
        this._stopSteamAnimation();
        this._manualActive = false;
        this._remainingSeconds = 0;
        this._applyInhibitState();

        if (notifyUser && this.notifyOnToggle) {
            this._notify(_("Caffeine"), _("Caffeine disabled"));
        }
    }

    _startCountdown() {
        this._clearCountdown();
        this._stopSteamAnimation();
        this._countdownTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (!this._manualActive || this._remainingSeconds <= 0) {
                this._countdownTimeoutId = 0;
                return GLib.SOURCE_REMOVE;
            }

            this._remainingSeconds -= 1;
            if (this._remainingSeconds <= 0) {
                this._countdownTimeoutId = 0;
                this._manualActive = false;
                this._applyInhibitState();
                if (this.notifyOnAuto) {
                    this._notify(_("Caffeine"), _("Timer expired — normal power management resumed."));
                }
                return GLib.SOURCE_REMOVE;
            }

            this._updateVisuals();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _clearCountdown() {
        if (this._countdownTimeoutId) {
            GLib.source_remove(this._countdownTimeoutId);
            this._countdownTimeoutId = 0;
        }
    }

    _handlePowerDisable(reason, percentage) {
        if (!this._manualActive) {
            return;
        }

        this._deactivateManual(false);

        if (this.notifyOnAuto) {
            if (reason === "on-battery") {
                this._notify(
                    _("Caffeine"),
                    _("Switched to battery power — Caffeine disabled automatically.")
                );
            } else if (reason === "low-battery") {
                this._notify(
                    _("Caffeine"),
                    _("Battery at %d%% — Caffeine disabled automatically.").format(percentage)
                );
            }
        }
    }

    _isEffectivelyActive() {
        return this._manualActive || this._autoActive;
    }

    _applyInhibitState() {
        const active = this._isEffectivelyActive();
        const scope = this.inhibitScope || "both";
        const useSystemd = Boolean(this.useSystemdInhibit);

        if (active) {
            this._inhibitManager.inhibit(scope, useSystemd, this._buildReasonText());
        } else {
            this._inhibitManager.uninhibit();
        }

        this._updateVisuals();
    }

    _buildReasonText() {
        if (this._manualActive && this._remainingSeconds > 0) {
            return `Caffeine active (${this._formatClock(this._remainingSeconds)} remaining)`;
        }
        if (this._manualActive) {
            return "Caffeine active (manual)";
        }
        if (this._autoReasons.includes("fullscreen")) {
            return "Caffeine active (fullscreen window)";
        }
        if (this._autoReasons.includes("app")) {
            return "Caffeine active (watched application)";
        }
        return "Caffeine active";
    }

    _formatClock(totalSeconds) {
        const hrs = Math.floor(totalSeconds / 3600);
        const mins = Math.floor((totalSeconds % 3600) / 60);
        const secs = totalSeconds % 60;
        const pad = (n) => (n < 10 ? `0${n}` : `${n}`);

        if (hrs > 0) {
            return `${hrs}:${pad(mins)}:${pad(secs)}`;
        }
        return `${pad(mins)}:${pad(secs)}`;
    }

    _formatDurationHuman(totalSeconds) {
        const hrs = Math.floor(totalSeconds / 3600);
        const mins = Math.floor((totalSeconds % 3600) / 60);
        if (hrs > 0 && mins > 0) {
            return _("%dh %dm").format(hrs, mins);
        }
        if (hrs > 0) {
            return _("%dh").format(hrs);
        }
        return _("%d min").format(Math.max(1, mins));
    }

    _resolveIcon(active, steamFrame = 0) {
        const style = this.iconStyle || "color";
        if (style === "custom") {
            const custom = active ? this.customActiveIcon : this.customInactiveIcon;
            if (custom && custom.trim() !== "") {
                return custom.trim();
            }
        }

        if (style === "color" && active) {
            const frameFiles = [
                "caffeine-active-color.svg",
                "caffeine-active-color-2.svg",
                "caffeine-active-color-3.svg"
            ];
            const idx = steamFrame % frameFiles.length;
            return `${this._appletPath}/icons/${frameFiles[idx]}`;
        }

        const suffix = style === "color" ? "color" : "symbolic";
        const stateName = active ? "active" : "inactive";
        return `${this._appletPath}/icons/caffeine-${stateName}-${suffix}.svg`;
    }

    _syncSteamAnimation(active) {
        const shouldAnimateSteam =
            active &&
            (this.iconStyle || "color") === "color" &&
            Boolean(this.iconAnimationEnabled);

        if (!shouldAnimateSteam) {
            this._stopSteamAnimation();
            return;
        }

        if (this._steamTimeoutId) {
            return;
        }

        this._steamFrame = 0;
        this._steamTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 420, () => {
            if (!this._isEffectivelyActive() || (this.iconStyle || "color") !== "color" || !this.iconAnimationEnabled) {
                this._steamTimeoutId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._steamFrame = (this._steamFrame + 1) % 3;
            this._applyPanelIcon(this._resolveIcon(true, this._steamFrame));
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopSteamAnimation() {
        if (this._steamTimeoutId) {
            GLib.source_remove(this._steamTimeoutId);
            this._steamTimeoutId = 0;
        }
        this._steamFrame = 0;
    }

    _animateIconToggle() {
        const iconActor = this._applet_icon;
        if (!this.iconAnimationEnabled || !iconActor || typeof iconActor.ease !== "function") {
            return;
        }

        iconActor.remove_all_transitions();
        iconActor.set_pivot_point(0.5, 0.5);
        iconActor.set_scale(0.78, 0.78);
        iconActor.ease({
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 240,
            mode: Clutter.AnimationMode.EASE_OUT_BACK
        });
    }

    _applyPanelIcon(iconSpec) {
        if (iconSpec.startsWith("/") || iconSpec.startsWith("file://")) {
            const cleanPath = iconSpec.replace(/^file:\/\//, "");
            if (iconSpec.includes("-symbolic")) {
                this.set_applet_icon_symbolic_path(cleanPath);
            } else {
                this.set_applet_icon_path(cleanPath);
            }
        } else if (iconSpec.includes("-symbolic")) {
            this.set_applet_icon_symbolic_name(iconSpec);
        } else {
            this.set_applet_icon_name(iconSpec);
        }
    }

    _updateVisuals(forceAnimate = false) {
        const active = this._isEffectivelyActive();
        const stateChanged = active !== this._lastActiveState;
        this._lastActiveState = active;

        this._applyPanelIcon(this._resolveIcon(active, this._steamFrame));
        this._syncSteamAnimation(active);

        if (forceAnimate || stateChanged) {
            this._animateIconToggle();
        }

        if (this._manualActive && this._remainingSeconds > 0 && this.showTimerLabel) {
            this.set_applet_label(this._formatClock(this._remainingSeconds));
            if (this._applet_label) {
                this._applet_label.add_style_class_name("caffeine-panel-label");
                this._applet_label.show();
            }
        } else {
            this.set_applet_label("");
            if (this._applet_label) {
                this._applet_label.hide();
            }
        }

        const sessionLabel = this._inhibitManager.getSessionType().toUpperCase();
        const scopeText = this._getScopeLabel(this.inhibitScope || "both");

        let statusText;
        let tooltipText;

        if (this._manualActive && this._remainingSeconds > 0) {
            const clock = this._formatClock(this._remainingSeconds);
            statusText = _("Active — %s left").format(clock);
            tooltipText = _("Caffeine: Active (%s remaining)\nMode: %s\nSession: %s").format(
                clock,
                scopeText,
                sessionLabel
            );
        } else if (this._manualActive) {
            statusText = _("Active — Indefinite");
            tooltipText = _("Caffeine: Active (Indefinite)\nMode: %s\nSession: %s").format(
                scopeText,
                sessionLabel
            );
        } else if (this._autoActive) {
            const reasonText = this._autoReasons.includes("fullscreen")
                ? _("Fullscreen")
                : _("App running");
            statusText = _("Active (Auto: %s)").format(reasonText);
            tooltipText = _("Caffeine: Auto-active (%s)\nMode: %s\nSession: %s").format(
                reasonText,
                scopeText,
                sessionLabel
            );
        } else {
            statusText = _("Inactive");
            tooltipText = _("Caffeine: Inactive (click to keep awake)\nSession: %s").format(
                sessionLabel
            );
        }

        this.set_applet_tooltip(tooltipText);

        if (this._statusItem) {
            this._statusItem.label.set_text(statusText);
        }
        if (this._sessionInfoItem) {
            this._sessionInfoItem.label.set_text(`${scopeText} • ${sessionLabel}`);
        }
        if (this._toggleItem) {
            this._toggleItem.setToggleState(this._manualActive);
        }
    }

    _getScopeLabel(scope) {
        if (scope === "screen") {
            return _("Screen awake only");
        }
        if (scope === "suspend") {
            return _("Prevent suspend only");
        }
        return _("Screen & suspend");
    }

    _notify(title, body) {
        try {
            Main.notify(title, body);
        } catch (e) {
            global.logWarning(`[caffeine] Notification error: ${e.message}`);
        }
    }

    openAbout() {
        const dialog = new ModalDialog.ModalDialog({ styleClass: "caffeine-about-dialog" });

        const box = new St.BoxLayout({
            vertical: true,
            style_class: "caffeine-about-box"
        });

        const iconFile = Gio.File.new_for_path(`${this._appletPath}/icon.svg`);
        const icon = new St.Icon({
            gicon: new Gio.FileIcon({ file: iconFile }),
            icon_size: 64,
            x_align: Clutter.ActorAlign.CENTER
        });
        box.add_child(icon);

        const title = new St.Label({
            text: `${_("Caffeine")}  v${this._version}`,
            style_class: "caffeine-about-title",
            x_align: Clutter.ActorAlign.CENTER
        });
        box.add_child(title);

        const sessionLabel = this._inhibitManager.getSessionType().toUpperCase();
        const metaLabel = new St.Label({
            text: _("By %s  •  Session: %s").format(this._author, sessionLabel),
            style_class: "caffeine-about-meta",
            x_align: Clutter.ActorAlign.CENTER
        });
        box.add_child(metaLabel);

        const desc = new St.Label({
            text: _("Keep your screen awake and prevent suspend with timers, startup activation, fullscreen/app detection, battery protection, and X11/Wayland support."),
            style_class: "caffeine-about-desc"
        });
        desc.clutter_text.set_line_wrap(true);
        desc.clutter_text.set_line_alignment(1);
        box.add_child(desc);

        const hints = new St.Label({
            text: _(
                "• Left-click: Toggle on/off\n" +
                "• Middle-click: Quick 30-minute timer\n" +
                "• Right-click: Presets, startup toggle & settings"
            ),
            style_class: "caffeine-about-hints"
        });
        hints.clutter_text.set_line_wrap(true);
        box.add_child(hints);

        dialog.contentLayout.add_child(box);

        dialog.setButtons([
            {
                label: _("GitHub"),
                action: () => {
                    dialog.close();
                    try {
                        Gio.AppInfo.launch_default_for_uri(this._website, null);
                    } catch (e) {
                        global.logWarning(`[caffeine] Failed to open website: ${e.message}`);
                    }
                }
            },
            {
                label: _("Configure"),
                action: () => {
                    dialog.close();
                    this.configureApplet();
                }
            },
            {
                label: _("Close"),
                action: () => dialog.close(),
                key: Clutter.KEY_Escape
            }
        ]);

        dialog.open();
    }

    on_applet_clicked() {
        this._toggleManual(true);
    }

    on_applet_middle_clicked() {
        if (this._manualActive) {
            this._deactivateManual(true);
        } else {
            this._activateManual(1800, true);
        }
    }

    on_applet_removed_from_panel() {
        if (this._startupTimeoutId) {
            GLib.source_remove(this._startupTimeoutId);
            this._startupTimeoutId = 0;
        }
        this._clearCountdown();
        this._stopSteamAnimation();

        try {
            Main.keybindingManager.removeHotKey(this._hotkeyId);
        } catch (e) {
            // Ignore
        }

        if (this._automationManager) {
            this._automationManager.destroy();
            this._automationManager = null;
        }
        if (this._inhibitManager) {
            this._inhibitManager.destroy();
            this._inhibitManager = null;
        }
        if (this.settings) {
            this.settings.finalize();
        }
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new CaffeineApplet(metadata, orientation, panelHeight, instanceId);
}
