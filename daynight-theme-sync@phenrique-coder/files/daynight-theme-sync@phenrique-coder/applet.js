const Applet = imports.ui.applet;
const AppletManager = imports.ui.appletManager;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Util = imports.misc.util;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const Gettext = imports.gettext;

const UUID = "daynight-theme-sync@phenrique-coder";
const LocalLib = AppletManager.applets[UUID].lib;
const { ThemeManager } = LocalLib.themeManager;
const { WallpaperManager } = LocalLib.wallpaperManager;
const { AppSync } = LocalLib.appSync;
const { BrightnessManager } = LocalLib.brightnessManager;
const { AutomationManager } = LocalLib.automationManager;
const { TransitionManager } = LocalLib.transitionManager;

Gettext.bindtextdomain(UUID, `${GLib.get_home_dir()}/.local/share/locale`);

function _(str) {
    return Gettext.dgettext(UUID, str);
}

class DayNightThemeSyncApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this._uuid = metadata.uuid;
        this._appletPath = metadata.path;
        this._instanceId = instanceId;
        this._hotkeyId = `${UUID}-toggle-${instanceId}`;

        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._themeManager = new ThemeManager();
        this._wallpaperManager = new WallpaperManager();
        this._appSync = new AppSync();
        this._brightnessManager = new BrightnessManager();
        this._transitionManager = new TransitionManager();
        this._automationManager = new AutomationManager((targetDark) => {
            this._applyMode(targetDark, false);
        });

        this._isDark = this._themeManager.isDarkMode();
        this._brightnessPreviewTimeoutId = null;
        this._themePreviewTimeoutId = null;
        this._pendingThemePreview = {};
        this._suppressThemePreview = true;

        this._initSettings();
        this._populateThemeOptions(true);
        this._populateAppOptions();
        this._suppressThemePreview = false;
        this._initMenu(orientation);
        this._registerKeybinding();
        this._updatePanelVisuals();
        this._syncAutomationConfig();

        this._themeManager.connectExternalColorSchemeChange((externalDark) => {
            if (externalDark !== this._isDark) {
                this._applyMode(externalDark, true);
            }
        });
    }

    _initSettings() {
        this.settings = new Settings.AppletSettings(this, this._uuid, this._instanceId);

        this.settings.bind("icon-style", "iconStyle", () => this._updatePanelVisuals(true));
        this.settings.bind("icon-animation-enabled", "iconAnimationEnabled", null);
        this.settings.bind("smooth-transition-enabled", "smoothTransitionEnabled", null);
        this.settings.bind("transition-duration", "transitionDuration", null);
        this.settings.bind("left-click-action", "leftClickAction", () => this._updatePanelVisuals(false));
        this.settings.bind("toggle-keybinding", "toggleKeybinding", () => this._registerKeybinding());

        this.settings.bind("automation-mode", "automationMode", () => this._syncAutomationConfig());
        this.settings.bind("schedule-light-time", "scheduleLightTime", () => this._syncAutomationConfig());
        this.settings.bind("schedule-dark-time", "scheduleDarkTime", () => this._syncAutomationConfig());

        this.settings.bind("sync-brightness", "syncBrightness", () => {
            if (this.syncBrightness) {
                const target = this._isDark ? this.brightnessDark : this.brightnessLight;
                this._previewBrightness(target);
            }
        });
        this.settings.bind("brightness-light", "brightnessLight", () => {
            if (this.syncBrightness) {
                this._previewBrightness(this.brightnessLight);
            }
        });
        this.settings.bind("brightness-dark", "brightnessDark", () => {
            if (this.syncBrightness) {
                this._previewBrightness(this.brightnessDark);
            }
        });

        this.settings.bind("gtk-theme-light", "gtkThemeLight", () => this._previewThemeChange({ gtkTheme: this.gtkThemeLight }));
        this.settings.bind("cinnamon-theme-light", "cinnamonThemeLight", () => this._previewThemeChange({ cinnamonTheme: this.cinnamonThemeLight }));
        this.settings.bind("icon-theme-light", "iconThemeLight", () => this._previewThemeChange({ iconTheme: this.iconThemeLight }));
        this.settings.bind("cursor-theme-light", "cursorThemeLight", () => this._previewThemeChange({ cursorTheme: this.cursorThemeLight }));

        this.settings.bind("gtk-theme-dark", "gtkThemeDark", () => this._previewThemeChange({ gtkTheme: this.gtkThemeDark }));
        this.settings.bind("cinnamon-theme-dark", "cinnamonThemeDark", () => this._previewThemeChange({ cinnamonTheme: this.cinnamonThemeDark }));
        this.settings.bind("icon-theme-dark", "iconThemeDark", () => this._previewThemeChange({ iconTheme: this.iconThemeDark }));
        this.settings.bind("cursor-theme-dark", "cursorThemeDark", () => this._previewThemeChange({ cursorTheme: this.cursorThemeDark }));

        this.settings.bind("wallpaper-sync-enabled", "wallpaperSyncEnabled", null);
        this.settings.bind("wallpaper-mode", "wallpaperMode", null);
        this.settings.bind("wallpaper-image-light", "wallpaperImageLight", null);
        this.settings.bind("wallpaper-image-dark", "wallpaperImageDark", null);
        this.settings.bind("wallpaper-folder-light", "wallpaperFolderLight", null);
        this.settings.bind("wallpaper-folder-dark", "wallpaperFolderDark", null);
        this.settings.bind("wallpaper-slideshow-interval", "wallpaperSlideshowInterval", null);
        this.settings.bind("wallpaper-slideshow-random", "wallpaperSlideshowRandom", null);

        this.settings.bind("enable-app-presets", "enableAppPresets", () => this._populateAppOptions());
        this.settings.bind("vscode-sync-enabled", "vscodeSyncEnabled", null);
        this.settings.bind("vscode-theme-light", "vscodeThemeLight", null);
        this.settings.bind("vscode-theme-dark", "vscodeThemeDark", null);
        this.settings.bind("antigravity-sync-enabled", "antigravitySyncEnabled", null);
        this.settings.bind("antigravity-theme-light", "antigravityThemeLight", null);
        this.settings.bind("antigravity-theme-dark", "antigravityThemeDark", null);
        this.settings.bind("zed-sync-enabled", "zedSyncEnabled", null);
        this.settings.bind("zed-theme-light", "zedThemeLight", null);
        this.settings.bind("zed-theme-dark", "zedThemeDark", null);
        this.settings.bind("alacritty-sync-enabled", "alacrittySyncEnabled", null);
        this.settings.bind("alacritty-theme-light", "alacrittyThemeLight", null);
        this.settings.bind("alacritty-theme-dark", "alacrittyThemeDark", null);
        this.settings.bind("kitty-sync-enabled", "kittySyncEnabled", null);
        this.settings.bind("kitty-theme-light", "kittyThemeLight", null);
        this.settings.bind("kitty-theme-dark", "kittyThemeDark", null);
        this.settings.bind("ghostty-sync-enabled", "ghosttySyncEnabled", null);
        this.settings.bind("ghostty-theme-light", "ghosttyThemeLight", null);
        this.settings.bind("ghostty-theme-dark", "ghosttyThemeDark", null);

        this.settings.bind("run-custom-commands", "runCustomCommands", null);
        this.settings.bind("custom-command-light", "customCommandLight", null);
        this.settings.bind("custom-command-dark", "customCommandDark", null);
    }

    _buildOptionsMap(items, currentLight, currentDark) {
        const map = {};
        map[_("(Unchanged)")] = "";
        const merged = new Set(items);
        if (currentLight) {
            merged.add(currentLight);
        }
        if (currentDark) {
            merged.add(currentDark);
        }
        for (const name of Array.from(merged).sort()) {
            map[name] = name;
        }
        return map;
    }

    _findThemePair(currentName, installedList) {
        if (!currentName) {
            return { light: "", dark: "" };
        }
        const installedSet = new Set(installedList);

        if (/-Dark(?=-|$)/i.test(currentName)) {
            const lightCandidate = currentName.replace(/-Dark(?=-|$)/i, "");
            return {
                light: installedSet.has(lightCandidate) ? lightCandidate : currentName,
                dark: currentName,
            };
        }

        const darkCandidates = [
            currentName.replace(/^(Mint-[YLX])(-.+)?$/, "$1-Dark$2"),
            `${currentName}-Dark`,
            `${currentName}-dark`,
        ];
        for (const candidate of darkCandidates) {
            if (candidate !== currentName && installedSet.has(candidate)) {
                return { light: currentName, dark: candidate };
            }
        }
        return { light: currentName, dark: currentName };
    }

    _autoDetectInitialThemes(installed) {
        const current = this._themeManager.captureCurrentThemes();

        if (!this.gtkThemeLight && !this.gtkThemeDark && current.gtkTheme) {
            const pair = this._findThemePair(current.gtkTheme, installed.gtk);
            this.settings.setValue("gtk-theme-light", pair.light);
            this.settings.setValue("gtk-theme-dark", pair.dark);
        }

        if (!this.cinnamonThemeLight && !this.cinnamonThemeDark && current.cinnamonTheme) {
            const pair = this._findThemePair(current.cinnamonTheme, installed.cinnamon);
            this.settings.setValue("cinnamon-theme-light", pair.light);
            this.settings.setValue("cinnamon-theme-dark", pair.dark);
        }

        if (!this.iconThemeLight && !this.iconThemeDark && current.iconTheme) {
            const pair = this._findThemePair(current.iconTheme, installed.icons);
            this.settings.setValue("icon-theme-light", pair.light);
            this.settings.setValue("icon-theme-dark", pair.dark);
        }

        if (!this.cursorThemeLight && !this.cursorThemeDark && current.cursorTheme) {
            this.settings.setValue("cursor-theme-light", current.cursorTheme);
            this.settings.setValue("cursor-theme-dark", current.cursorTheme);
        }
    }

    _populateThemeOptions(autoDetectIfEmpty = false) {
        const installed = this._themeManager.listInstalledThemes();

        if (autoDetectIfEmpty) {
            this._autoDetectInitialThemes(installed);
        }

        const gtkOptions = this._buildOptionsMap(installed.gtk, this.gtkThemeLight, this.gtkThemeDark);
        const cinnamonOptions = this._buildOptionsMap(installed.cinnamon, this.cinnamonThemeLight, this.cinnamonThemeDark);
        const iconOptions = this._buildOptionsMap(installed.icons, this.iconThemeLight, this.iconThemeDark);
        const cursorOptions = this._buildOptionsMap(installed.cursors, this.cursorThemeLight, this.cursorThemeDark);

        this.settings.setOptions("gtk-theme-light", gtkOptions);
        this.settings.setOptions("gtk-theme-dark", gtkOptions);
        this.settings.setOptions("cinnamon-theme-light", cinnamonOptions);
        this.settings.setOptions("cinnamon-theme-dark", cinnamonOptions);
        this.settings.setOptions("icon-theme-light", iconOptions);
        this.settings.setOptions("icon-theme-dark", iconOptions);
        this.settings.setOptions("cursor-theme-light", cursorOptions);
        this.settings.setOptions("cursor-theme-dark", cursorOptions);
    }

    _previewThemeChange(partialConfig) {
        if (this._suppressThemePreview || !this._themeManager) {
            return;
        }
        Object.assign(this._pendingThemePreview, partialConfig);
        if (this._themePreviewTimeoutId) {
            GLib.source_remove(this._themePreviewTimeoutId);
            this._themePreviewTimeoutId = null;
        }
        this._themePreviewTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
            this._themePreviewTimeoutId = null;
            const config = this._pendingThemePreview;
            this._pendingThemePreview = {};
            if (this._themeManager) {
                this._themeManager.applyThemes(this._isDark, config);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    onCaptureLightThemes() {
        const current = this._themeManager.captureCurrentThemes();
        this._suppressThemePreview = true;
        try {
            this.settings.setValue("gtk-theme-light", current.gtkTheme);
            this.settings.setValue("cinnamon-theme-light", current.cinnamonTheme);
            this.settings.setValue("icon-theme-light", current.iconTheme);
            this.settings.setValue("cursor-theme-light", current.cursorTheme);
        } finally {
            this._suppressThemePreview = false;
        }
        this._populateThemeOptions();
        Main.notify(_("DayNight Theme Sync"), _("Current system themes saved for Light mode."));
    }

    onCaptureDarkThemes() {
        const current = this._themeManager.captureCurrentThemes();
        this._suppressThemePreview = true;
        try {
            this.settings.setValue("gtk-theme-dark", current.gtkTheme);
            this.settings.setValue("cinnamon-theme-dark", current.cinnamonTheme);
            this.settings.setValue("icon-theme-dark", current.iconTheme);
            this.settings.setValue("cursor-theme-dark", current.cursorTheme);
        } finally {
            this._suppressThemePreview = false;
        }
        this._populateThemeOptions();
        Main.notify(_("DayNight Theme Sync"), _("Current system themes saved for Dark mode."));
    }

    onRefreshThemesList() {
        this._populateThemeOptions();
        Main.notify(_("DayNight Theme Sync"), _("Installed themes list refreshed."));
    }

    _populateAppOptions() {
        const result = this._appSync.detectAppsAndThemes();
        const enabled = Boolean(this.enableAppPresets);

        this.settings.setValue("app-detected-vscode", enabled && result.detected.vscode);
        this.settings.setValue("app-detected-antigravity", enabled && result.detected.antigravity);
        this.settings.setValue("app-detected-zed", enabled && result.detected.zed);
        this.settings.setValue("app-detected-alacritty", enabled && result.detected.alacritty);
        this.settings.setValue("app-detected-kitty", enabled && result.detected.kitty);
        this.settings.setValue("app-detected-ghostty", enabled && result.detected.ghostty);

        if (result.detected.vscode) {
            const opts = this._buildOptionsMap(result.themes.vscode, this.vscodeThemeLight, this.vscodeThemeDark);
            this.settings.setOptions("vscode-theme-light", opts);
            this.settings.setOptions("vscode-theme-dark", opts);
        }

        if (result.detected.antigravity) {
            const opts = this._buildOptionsMap(result.themes.antigravity, this.antigravityThemeLight, this.antigravityThemeDark);
            this.settings.setOptions("antigravity-theme-light", opts);
            this.settings.setOptions("antigravity-theme-dark", opts);
        }

        if (result.detected.zed) {
            const opts = this._buildOptionsMap(result.themes.zed, this.zedThemeLight, this.zedThemeDark);
            this.settings.setOptions("zed-theme-light", opts);
            this.settings.setOptions("zed-theme-dark", opts);
        }

        if (result.detected.ghostty) {
            const opts = this._buildOptionsMap(result.themes.ghostty, this.ghosttyThemeLight, this.ghosttyThemeDark);
            this.settings.setOptions("ghostty-theme-light", opts);
            this.settings.setOptions("ghostty-theme-dark", opts);
        }
    }

    onRefreshAppsList() {
        this._populateAppOptions();
        Main.notify(_("DayNight Theme Sync"), _("Detected apps and installed themes refreshed."));
    }

    _initMenu(orientation) {
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._statusItem = new PopupMenu.PopupMenuItem("", { reactive: false });
        this._statusItem.label.add_style_class_name("daynight-status-item");
        this.menu.addMenuItem(this._statusItem);

        this._autoInfoItem = new PopupMenu.PopupMenuItem("", { reactive: false });
        this._autoInfoItem.label.add_style_class_name("daynight-mode-label");
        this.menu.addMenuItem(this._autoInfoItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._darkSwitchItem = new PopupMenu.PopupSwitchMenuItem(_("Dark Mode"), this._isDark);
        this._darkSwitchItem.connect("toggled", (_item, state) => {
            this._applyMode(state, true);
        });
        this.menu.addMenuItem(this._darkSwitchItem);

        this._resumeAutoItem = new PopupMenu.PopupIconMenuItem(
            _("Resume automatic sync now"),
            "view-refresh-symbolic",
            St.IconType.SYMBOLIC
        );
        this._resumeAutoItem.connect("activate", () => {
            this._automationManager.clearManualOverride();
            this._updatePanelVisuals();
        });
        this.menu.addMenuItem(this._resumeAutoItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._modeSubMenu = new PopupMenu.PopupSubMenuMenuItem(_("Automation Mode"));
        this._modeItems = {};
        const modes = [
            { id: "manual", label: _("Manual only") },
            { id: "night-light", label: _("Follow Night Light") },
            { id: "schedule", label: _("Fixed schedule") },
        ];
        for (const modeDef of modes) {
            const item = new PopupMenu.PopupMenuItem(modeDef.label);
            item.connect("activate", () => {
                this.settings.setValue("automation-mode", modeDef.id);
            });
            this._modeSubMenu.menu.addMenuItem(item);
            this._modeItems[modeDef.id] = item;
        }
        this.menu.addMenuItem(this._modeSubMenu);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const configureItem = new PopupMenu.PopupIconMenuItem(
            _("Configure..."),
            "preferences-system-symbolic",
            St.IconType.SYMBOLIC
        );
        configureItem.connect("activate", () => {
            this.configureApplet();
        });
        this.menu.addMenuItem(configureItem);
    }

    _registerKeybinding() {
        Main.keybindingManager.removeHotKey(this._hotkeyId);
        if (this.toggleKeybinding && this.toggleKeybinding.trim() !== "") {
            Main.keybindingManager.addHotKey(this._hotkeyId, this.toggleKeybinding, () => {
                this._toggleMode();
            });
        }
    }

    _previewBrightness(percentage) {
        if (this._brightnessPreviewTimeoutId) {
            GLib.source_remove(this._brightnessPreviewTimeoutId);
            this._brightnessPreviewTimeoutId = null;
        }
        if (this._themePreviewTimeoutId) {
            GLib.source_remove(this._themePreviewTimeoutId);
            this._themePreviewTimeoutId = null;
        }
        this._brightnessPreviewTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._brightnessPreviewTimeoutId = null;
            if (this._brightnessManager) {
                this._brightnessManager.setBrightness(percentage);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncAutomationConfig() {
        this._automationManager.configure(
            this.automationMode,
            this.scheduleLightTime,
            this.scheduleDarkTime
        );
        this._updatePanelVisuals(true);
    }

    _toggleMode() {
        this._applyMode(!this._isDark, true);
    }

    _applyMode(isDark, isManual) {
        this._isDark = Boolean(isDark);

        if (isManual) {
            this._automationManager.markManualOverride();
        }

        if (this.menu && this.menu.isOpen) {
            this.menu.close(false);
        }

        const performSwitch = () => {
            this._appSync.syncThemes(this._isDark, {
                enabled: this.enableAppPresets,
                vscodeEnabled: this.vscodeSyncEnabled,
                vscodeLight: this.vscodeThemeLight,
                vscodeDark: this.vscodeThemeDark,
                antigravityEnabled: this.antigravitySyncEnabled,
                antigravityLight: this.antigravityThemeLight,
                antigravityDark: this.antigravityThemeDark,
                zedEnabled: this.zedSyncEnabled,
                zedLight: this.zedThemeLight,
                zedDark: this.zedThemeDark,
                alacrittyEnabled: this.alacrittySyncEnabled,
                alacrittyLight: this.alacrittyThemeLight,
                alacrittyDark: this.alacrittyThemeDark,
                kittyEnabled: this.kittySyncEnabled,
                kittyLight: this.kittyThemeLight,
                kittyDark: this.kittyThemeDark,
                ghosttyEnabled: this.ghosttySyncEnabled,
                ghosttyLight: this.ghosttyThemeLight,
                ghosttyDark: this.ghosttyThemeDark,
            });

            const themeConfig = this._isDark
                ? {
                    gtkTheme: this.gtkThemeDark,
                    cinnamonTheme: this.cinnamonThemeDark,
                    iconTheme: this.iconThemeDark,
                    cursorTheme: this.cursorThemeDark,
                }
                : {
                    gtkTheme: this.gtkThemeLight,
                    cinnamonTheme: this.cinnamonThemeLight,
                    iconTheme: this.iconThemeLight,
                    cursorTheme: this.cursorThemeLight,
                };

            this._themeManager.applyThemes(this._isDark, themeConfig);

            this._wallpaperManager.apply(this._isDark, {
                enabled: this.wallpaperSyncEnabled,
                mode: this.wallpaperMode,
                imageLight: this.wallpaperImageLight,
                imageDark: this.wallpaperImageDark,
                folderLight: this.wallpaperFolderLight,
                folderDark: this.wallpaperFolderDark,
                intervalMinutes: this.wallpaperSlideshowInterval,
                randomOrder: this.wallpaperSlideshowRandom,
            });

            if (this.syncBrightness) {
                const targetBrightness = this._isDark ? this.brightnessDark : this.brightnessLight;
                this._brightnessManager.setBrightness(targetBrightness);
            }

            if (this.runCustomCommands) {
                const cmd = this._isDark ? this.customCommandDark : this.customCommandLight;
                if (cmd && cmd.trim() !== "") {
                    Util.spawnCommandLineAsync(cmd);
                }
            }

            this._updatePanelVisuals(true);
        };

        const hasSlowApps = Boolean(
            this.enableAppPresets && (this.vscodeSyncEnabled || this.antigravitySyncEnabled)
        );

        if (this._transitionManager) {
            this._transitionManager.runWithTransition(
                this.smoothTransitionEnabled,
                this.transitionDuration,
                hasSlowApps,
                performSwitch
            );
        } else {
            performSwitch();
        }
    }

    _getAutomationLabel() {
        if (this.automationMode === "night-light") {
            return _("Night Light");
        }
        if (this.automationMode === "schedule") {
            const fmt = (t) => `${String(t.h).padStart(2, "0")}:${String(t.m).padStart(2, "0")}`;
            return `${_("Schedule")} (${fmt(this.scheduleLightTime)} / ${fmt(this.scheduleDarkTime)})`;
        }
        return _("Manual");
    }

    _setIconGraphic() {
        const isSymbolic = this.iconStyle === "symbolic";
        const fileName = this._isDark
            ? (isSymbolic ? "daynight-dark-symbolic.svg" : "daynight-dark-color.svg")
            : (isSymbolic ? "daynight-light-symbolic.svg" : "daynight-light-color.svg");
        const iconPath = `${this._appletPath}/icons/${fileName}`;

        if (isSymbolic) {
            this.set_applet_icon_symbolic_path(iconPath);
        } else {
            this.set_applet_icon_path(iconPath);
        }
    }

    _applyPanelIcon(animate) {
        const iconActor = this._applet_icon;
        if (!animate || !this.iconAnimationEnabled || !iconActor || typeof iconActor.ease !== "function") {
            if (iconActor) {
                iconActor.remove_all_transitions();
                iconActor.set_scale(1.0, 1.0);
                iconActor.rotation_angle_z = 0;
                iconActor.opacity = 255;
            }
            this._setIconGraphic();
            return;
        }

        const outAngle = this._isDark ? 90 : -90;
        const inAngle = -outAngle;

        iconActor.set_pivot_point(0.5, 0.5);
        iconActor.remove_all_transitions();

        iconActor.ease({
            rotation_angle_z: outAngle,
            scale_x: 0.35,
            scale_y: 0.35,
            opacity: 0,
            duration: 150,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                this._setIconGraphic();
                const newActor = this._applet_icon;
                if (!newActor) {
                    return;
                }
                newActor.set_pivot_point(0.5, 0.5);
                newActor.rotation_angle_z = inAngle;
                newActor.set_scale(0.35, 0.35);
                newActor.opacity = 0;
                newActor.ease({
                    rotation_angle_z: 0,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    opacity: 255,
                    duration: 240,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            },
        });
    }

    _updatePanelVisuals(animateIcon = false) {
        this._applyPanelIcon(animateIcon);

        const modeText = this._isDark ? _("Dark Mode") : _("Light Mode");
        const autoLabel = this._getAutomationLabel();
        const overrideText = this._automationManager.isManualOverrideActive()
            ? ` — ${_("Manual override active")}`
            : "";

        const clickHint = this.leftClickAction === "menu"
            ? _("Left-click: menu | Middle-click: toggle")
            : _("Left-click: toggle | Middle-click: menu");

        this.set_applet_tooltip(`${modeText}\n${_("Automation")}: ${autoLabel}${overrideText}\n${clickHint}`);

        if (this._statusItem) {
            this._statusItem.label.set_text(`${_("Current")}: ${modeText}`);
        }
        if (this._autoInfoItem) {
            this._autoInfoItem.label.set_text(`${_("Automation")}: ${autoLabel}${overrideText}`);
        }
        if (this._darkSwitchItem) {
            this._darkSwitchItem.setToggleState(this._isDark);
        }
        if (this._resumeAutoItem) {
            this._resumeAutoItem.actor.visible = this._automationManager.isManualOverrideActive();
        }
        if (this._modeItems) {
            for (const key of Object.keys(this._modeItems)) {
                this._modeItems[key].setShowDot(key === this.automationMode);
            }
        }
    }

    on_applet_clicked() {
        if (this.leftClickAction === "menu") {
            this.menu.toggle();
        } else {
            this._toggleMode();
        }
    }

    on_applet_middle_clicked() {
        if (this.leftClickAction === "menu") {
            this._toggleMode();
        } else {
            this.menu.toggle();
        }
    }

    on_applet_removed_from_panel() {
        Main.keybindingManager.removeHotKey(this._hotkeyId);

        if (this._brightnessPreviewTimeoutId) {
            GLib.source_remove(this._brightnessPreviewTimeoutId);
            this._brightnessPreviewTimeoutId = null;
        }
        if (this._themePreviewTimeoutId) {
            GLib.source_remove(this._themePreviewTimeoutId);
            this._themePreviewTimeoutId = null;
        }

        if (this._automationManager) {
            this._automationManager.destroy();
            this._automationManager = null;
        }
        if (this._themeManager) {
            this._themeManager.destroy();
            this._themeManager = null;
        }
        if (this._wallpaperManager) {
            this._wallpaperManager.destroy();
            this._wallpaperManager = null;
        }
        if (this._brightnessManager) {
            this._brightnessManager.destroy();
            this._brightnessManager = null;
        }
        if (this._transitionManager) {
            this._transitionManager.destroy();
            this._transitionManager = null;
        }
        if (this.settings) {
            this.settings.finalize();
            this.settings = null;
        }
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new DayNightThemeSyncApplet(metadata, orientation, panelHeight, instanceId);
}
