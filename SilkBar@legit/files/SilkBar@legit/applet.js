
const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Meta = imports.gi.Meta;
const Cinnamon = imports.gi.Cinnamon;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Util = imports.misc.util;

class SilkBarApplet extends Applet.Applet {
    constructor(orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);
        this.menuManager = new PopupMenu.PopupMenuManager(this);

        this.settings = new Settings.AppletSettings(this, "SilkBar@legit", instanceId);
        this.settings.bind("show-sys-icon", "showSysIcon", () => this._applyAppearance());
        this.settings.bind("sys-icon-name", "sysIconName", () => this._updateSysIcon());
        this.settings.bind("show-app-name", "showAppName", () => this._applyAppearance());
        this.settings.bind("show-dynamic-menus", "showDynamicMenus", () => this._applyAppearance());

        this.settings.bind("space-left-icon", "spaceLeftIcon", () => this._applyAppearance());
        this.settings.bind("space-icon-bold", "spaceIconBold", () => this._applyAppearance());
        this.settings.bind("space-bold-row", "spaceBoldRow", () => this._applyAppearance());
        this.settings.bind("space-action-items", "spaceActionItems", () => this._applyAppearance());
        this.settings.bind("sys-icon-size", "sysIconSize", () => this._applyAppearance());
        this.settings.bind("bold-font-size", "boldFontSize", () => this._applyAppearance());
        this.settings.bind("action-font-size", "actionFontSize", () => this._applyAppearance());

        this._box = new St.BoxLayout({
            style_class: "mac-menubar-box",
            vertical: false,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER
        });

        this.actor.set_style("padding-top: 0px; padding-bottom: 0px;");
        this.actor.add_child(this._box);

        this._activeWindow = null;
        this._activeApp = null;
        this._activeAppName = "Files";
        this._activeWmClass = "nemo";

        this._virtualKeyboard = null;
        this._hiddenToggleTimeoutId = 0;
        this._sysIconActor = null;

        this._menus = new Array();

        this._buildMenus();
        this._updateSysIcon();
        this._applyAppearance();

        this._focusSignalId = global.display.connect(
            "notify::focus-window",
            () => this._onFocusChanged()
        );

        this._onFocusChanged();
    }

    _createTopItem(labelText, isBold, isSysIcon, populate) {
        let btn = new St.BoxLayout({
            style_class: "mac-menubar-item",
            reactive: true,
            track_hover: true,
            vertical: false,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER
        });

        if (isSysIcon) {
            this._sysIconActor = new St.Icon({
                icon_name: this.sysIconName || "linuxmint-logo-badge-symbolic",
                icon_size: this.sysIconSize || 16,
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: "system-status-icon"
            });

            btn.add_child(this._sysIconActor);
        }

        let label = null;

        if (labelText !== null) {
            label = new St.Label({
                text: labelText,
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: isBold
                    ? "mac-menubar-app-label"
                    : "mac-menubar-menu-label"
            });

            label.clutter_text.y_align = Clutter.ActorAlign.CENTER;
            btn.add_child(label);
        }

        let menu = new PopupMenu.PopupMenu(btn, this._orientation);

        menu.actor.add_style_class_name("menu");
        menu.actor.add_style_class_name("mac-menubar-popup");

        Main.uiGroup.add_actor(menu.actor);
        menu.actor.hide();

        this.menuManager.addMenu(menu);

        let openMenu = () => {
            if (populate) populate();
            menu.open();
        };

        btn.connect("button-press-event", (actor, event) => {
            if (event.get_button() !== 1) {
                return Clutter.EVENT_PROPAGATE;
            }

            this._menus.forEach(m => {
                if (m !== menu && m.isOpen) {
                    m.close();
                }
            });

            if (menu.isOpen) {
                menu.close();
            } else {
                openMenu();
            }

            return Clutter.EVENT_STOP;
        });

        btn.connect("enter-event", () => {
            let anyOpen = this._menus.some(m => m.isOpen);

            if (anyOpen && !menu.isOpen) {
                this._menus.forEach(m => {
                    if (m.isOpen) m.close();
                });

                openMenu();
            }
        });

        this._box.add_child(btn);
        this._menus.push(menu);

        return {
            btn: btn,
            label: label,
            menu: menu
        };
    }

    _updateSysIcon() {
        if (!this._sysIconActor) return;

        let val = this.sysIconName || "linuxmint-logo-badge-symbolic";

        if (val.startsWith("/")) {
            let file = Gio.File.new_for_path(val);
            this._sysIconActor.set_gicon(new Gio.FileIcon({ file: file }));
        } else {
            this._sysIconActor.set_icon_name(val);
        }
    }

    _applyAppearance() {
        let iconVis = this.showSysIcon;
        let appVis = this.showAppName;
        let dynVis = this.showDynamicMenus;

        let gapLeftIcon = this.spaceLeftIcon !== undefined ? this.spaceLeftIcon : 10;
        let gapIconBold = this.spaceIconBold !== undefined ? this.spaceIconBold : 8;
        let gapBoldRow = this.spaceBoldRow !== undefined ? this.spaceBoldRow : 10;
        let gapAction = this.spaceActionItems !== undefined ? this.spaceActionItems : 12;

        let iconSz = this.sysIconSize || 16;
        let boldPt = this.boldFontSize || 10;
        let actPt = this.actionFontSize || 10;

        if (this._sysIconActor) {
            this._sysIconActor.set_icon_size(iconSz);
        }

        // With the icon shown, the slider is the only space to its left, so drop
        // the theme's applet padding and the box's own left padding.
        this.actor.set_style(
            "padding-top: 0px; padding-bottom: 0px;" +
            (iconVis ? " padding-left: 0px;" : "")
        );
        this._box.set_style(iconVis ? "padding-left: 0px;" : null);

        if (this._sysItem) {
            this._sysItem.btn.visible = iconVis;

            let rightPad = (appVis || dynVis) ? gapIconBold : 4;

            this._sysItem.btn.set_style(
                "padding-left: " + gapLeftIcon + "px; padding-right: " + rightPad + "px;"
            );
        }

        if (this._appItem) {
            this._appItem.btn.visible = appVis;

            let rightPad = dynVis ? gapBoldRow : 4;

            this._appItem.btn.set_style(
                "padding-left: 0px; padding-right: " + rightPad + "px;"
            );

            if (this._appItem.label) {
                this._appItem.label.set_style("font-size: " + boldPt + "pt;");
            }
        }

        let actionItems = new Array(
            this._fileItem,
            this._editItem,
            this._viewItem,
            this._winItem
        );

        let halfGap = Math.floor(gapAction / 2);
        let remGap = gapAction - halfGap;

        actionItems.forEach((item, idx) => {
            if (!item) return;

            item.btn.visible = dynVis;

            let leftP = (idx === 0) ? 0 : halfGap;
            let rightP = (idx === actionItems.length - 1) ? 4 : remGap;

            item.btn.set_style(
                "padding-left: " + leftP + "px; padding-right: " + rightP + "px;"
            );

            if (item.label) {
                item.label.set_style("font-size: " + actPt + "pt;");
            }
        });
    }

    _openNewInstance() {
        if (this._activeApp &&
            typeof this._activeApp.open_new_window === "function") {

            this._activeApp.open_new_window(-1);

        } else if (this._activeWmClass.toLowerCase().includes("nemo")) {
            Util.spawnCommandLine("nemo");

        } else {
            Main.notify(
                "SilkBar",
                "The active application does not provide a New Window action."
            );
        }
    }

    _openNemoLocation(path) {
        if (!path) {
            Main.notify(
                "SilkBar",
                "That folder is not configured in your user directories."
            );
            return;
        }

        let folder = Gio.File.new_for_path(path);

        if (!folder.query_exists(null)) {
            Main.notify("SilkBar", "Folder not found: " + path);
            return;
        }

        // Reuse an existing Nemo window and safely quote the folder path.
        Util.spawnCommandLine(
            "nemo --existing-window " + GLib.shell_quote(path)
        );
    }

    _toggleNemoHiddenFiles() {
        if (!this._activeWindow ||
            !this._activeWmClass.toLowerCase().includes("nemo")) {

            Main.notify("SilkBar", "Open Files before toggling hidden files.");
            return;
        }

        let targetWindow = this._activeWindow;
        targetWindow.activate(global.get_current_time());

        // Prevent multiple pending shortcut operations.
        if (this._hiddenToggleTimeoutId) {
            GLib.source_remove(this._hiddenToggleTimeoutId);
            this._hiddenToggleTimeoutId = 0;
        }

        // Wait for Nemo to receive focus and the applet menu to close.
        this._hiddenToggleTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            150,
            () => {
                this._hiddenToggleTimeoutId = 0;

                let keyboard = null;
                let controlPressed = false;
                let hPressed = false;

                try {
                    if (!this._virtualKeyboard) {
                        let backend = Clutter.get_default_backend();
                        let seat = backend
                            ? backend.get_default_seat()
                            : null;

                        if (!seat ||
                            typeof seat.create_virtual_device !== "function") {

                            throw new Error(
                                "Cinnamon's virtual keyboard API is unavailable."
                            );
                        }

                        this._virtualKeyboard = seat.create_virtual_device(
                            Clutter.InputDeviceType.KEYBOARD_DEVICE
                        );
                    }

                    keyboard = this._virtualKeyboard;

                    if (!keyboard) {
                        throw new Error("Could not create virtual keyboard.");
                    }

                    // Press Control.
                    keyboard.notify_keyval(
                        GLib.get_monotonic_time(),
                        Clutter.KEY_Control_L,
                        Clutter.KeyState.PRESSED
                    );

                    controlPressed = true;

                    // Press H.
                    keyboard.notify_keyval(
                        GLib.get_monotonic_time(),
                        Clutter.KEY_h,
                        Clutter.KeyState.PRESSED
                    );

                    hPressed = true;

                    // Release H.
                    keyboard.notify_keyval(
                        GLib.get_monotonic_time(),
                        Clutter.KEY_h,
                        Clutter.KeyState.RELEASED
                    );

                    hPressed = false;

                    // Release Control.
                    keyboard.notify_keyval(
                        GLib.get_monotonic_time(),
                        Clutter.KEY_Control_L,
                        Clutter.KeyState.RELEASED
                    );

                    controlPressed = false;

                } catch (err) {
                    Main.notify(
                        "SilkBar",
                        "Could not toggle hidden files: " + err.message
                    );

                } finally {
                    // Attempt to release any keys still marked as pressed.
                    if (keyboard && hPressed) {
                        try {
                            keyboard.notify_keyval(
                                GLib.get_monotonic_time(),
                                Clutter.KEY_h,
                                Clutter.KeyState.RELEASED
                            );
                        } catch (releaseError) {
                            Main.notify(
                                "SilkBar",
                                "Warning: Could not release H key."
                            );
                        }
                    }

                    if (keyboard && controlPressed) {
                        try {
                            keyboard.notify_keyval(
                                GLib.get_monotonic_time(),
                                Clutter.KEY_Control_L,
                                Clutter.KeyState.RELEASED
                            );
                        } catch (releaseError) {
                            Main.notify(
                                "SilkBar",
                                "Warning: Could not release Control key."
                            );
                        }
                    }
                }

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _showApplicationInfo() {
        let details = "Application: " + this._activeAppName;

        if (this._activeWindow) {
            let title = this._activeWindow.get_title();

            if (title) {
                details += "\nWindow: " + title;
            }
        }

        if (this._activeWmClass) {
            details += "\nWindow class: " + this._activeWmClass;
        }

        Main.notify("Application Info", details);
    }

    _openPrivateBrowserWindow() {
        // Prefer the browser's own launcher action. It always targets the
        // active browser and also works for Flatpak installs.
        let appInfo = this._activeApp ? this._activeApp.get_app_info() : null;

        if (appInfo) {
            let action = appInfo.list_actions().find(
                name => /private|incognito/i.test(name)
            );

            if (action) {
                appInfo.launch_action(
                    action,
                    global.create_app_launch_context()
                );
                return;
            }
        }

        let wm = this._activeWmClass.toLowerCase();
        let candidates = [];
        let arg = "--incognito";

        if (wm.includes("firefox")) {
            candidates = ["firefox"];
            arg = "--private-window";
        } else if (wm.includes("brave")) {
            candidates = ["brave-browser", "brave"];
        } else if (wm.includes("chromium")) {
            candidates = ["chromium", "chromium-browser"];
        } else if (wm.includes("chrome")) {
            candidates = ["google-chrome-stable", "google-chrome"];
        }

        let executable = candidates.find(
            name => GLib.find_program_in_path(name)
        );

        if (executable) {
            Util.spawn([executable, arg]);
            return;
        }

        Main.notify(
            "SilkBar",
            "Could not find a supported executable for this browser."
        );
    }

    _tileActiveWindow(direction, tileMode) {
        let win = this._activeWindow;

        // push_tile() moves one step at a time, so a window tiled on the
        // opposite side needs a second push.
        for (let i = 0; win && i < 2 && win.tile_mode !== tileMode; i++) {
            global.display.push_tile(win, direction);
        }
    }

    _addAction(menu, title, callback) {
        let item = new PopupMenu.PopupMenuItem(title);

        item.connect("activate", () => callback());
        menu.addMenuItem(item);
    }

    _buildMenus() {
        this._sysItem = this._createTopItem(null, false, true);
        this._populateSystemMenu();

        this._appItem = this._createTopItem(
            "Files", true, false, () => this._populateAppMenu()
        );
        this._fileItem = this._createTopItem(
            "File", false, false, () => this._populateFileMenu()
        );
        this._editItem = this._createTopItem(
            "Edit", false, false, () => this._populateEditMenu()
        );
        this._viewItem = this._createTopItem(
            "View", false, false, () => this._populateViewMenu()
        );
        this._winItem = this._createTopItem(
            "Window", false, false, () => this._populateWindowMenu()
        );
    }

    _populateSystemMenu() {
        let m = this._sysItem.menu;
        m.removeAll();

        // Prefer neofetch; fall back to fastfetch.
        this._addAction(m, "About This System", () => {
            let script =
                'if command -v neofetch >/dev/null 2>&1 && neofetch; then :; ' +
                'elif command -v fastfetch >/dev/null 2>&1; then fastfetch; ' +
                'else echo "Neither neofetch nor fastfetch is installed."; fi; ' +
                'echo; read -r -n 1 -s -p "Press any key to close..."';

            Util.spawnCommandLine(
                "x-terminal-emulator -e bash -lc " + GLib.shell_quote(script)
            );
        });

        this._addAction(
            m,
            "System Settings",
            () => Util.spawnCommandLine("cinnamon-settings")
        );

        this._addAction(
            m,
            "System Monitor",
            () => Util.spawnCommandLine("gnome-system-monitor")
        );

        m.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._addAction(
            m,
            "Lock Screen",
            () => Util.spawnCommandLine("cinnamon-screensaver-command -l")
        );

        this._addAction(
            m,
            "Suspend / Sleep",
            () => Util.spawnCommandLine("systemctl suspend")
        );

        this._addAction(
            m,
            "Restart",
            () => Util.spawnCommandLine("cinnamon-session-quit --reboot")
        );

        this._addAction(
            m,
            "Shut Down",
            () => Util.spawnCommandLine("cinnamon-session-quit --power-off")
        );
    }

    // Each menu is filled just before it opens, so switching windows only has
    // to update the application label.
    _populateAppMenu() {
        let appName = this._activeAppName;
        let appM = this._appItem.menu;
        appM.removeAll();

        this._addAction(
            appM,
            "Application Info",
            () => this._showApplicationInfo()
        );

        appM.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._addAction(
            appM,
            "New " + appName + " Window",
            () => this._openNewInstance()
        );

        this._addAction(appM, "Hide " + appName, () => {
            let windows = (
                this._activeApp &&
                typeof this._activeApp.get_windows === "function"
            ) ? this._activeApp.get_windows() : [];

            if (windows && windows.length) {
                windows.slice().forEach(w => w.minimize());
            } else if (this._activeWindow) {
                this._activeWindow.minimize();
            }
        });

        this._addAction(appM, "Quit " + appName, () => {
            let windows = (
                this._activeApp &&
                typeof this._activeApp.get_windows === "function"
            ) ? this._activeApp.get_windows() : [];

            if (windows && windows.length) {
                windows.slice().forEach(
                    w => w.delete(global.get_current_time())
                );
            } else if (this._activeWindow) {
                this._activeWindow.delete(global.get_current_time());
            }
        });
    }

    _populateFileMenu() {
        let wm = this._activeWmClass.toLowerCase();
        let fileM = this._fileItem.menu;
        fileM.removeAll();

        if (wm.includes("nemo")) {
            this._addAction(
                fileM,
                "New File Manager Window",
                () => Util.spawnCommandLine("nemo")
            );

            this._addAction(
                fileM,
                "Open Home Folder",
                () => this._openNemoLocation(GLib.get_home_dir())
            );

            this._addAction(
                fileM,
                "Open Desktop",
                () => this._openNemoLocation(
                    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP)
                )
            );

            this._addAction(
                fileM,
                "Open Downloads",
                () => this._openNemoLocation(
                    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)
                )
            );

        } else if (
            wm.includes("firefox") ||
            wm.includes("chrom") ||
            wm.includes("brave")
        ) {
            this._addAction(
                fileM,
                "New Browser Window",
                () => this._openNewInstance()
            );

            this._addAction(
                fileM,
                "New Private / Incognito Window",
                () => this._openPrivateBrowserWindow()
            );

            this._addAction(fileM, "Close Window", () => {
                if (this._activeWindow) {
                    this._activeWindow.delete(global.get_current_time());
                }
            });

        } else if (wm.includes("terminal")) {
            this._addAction(
                fileM,
                "New Terminal Window",
                () => Util.spawnCommandLine("x-terminal-emulator")
            );

            this._addAction(fileM, "Close Terminal", () => {
                if (this._activeWindow) {
                    this._activeWindow.delete(global.get_current_time());
                }
            });

        } else {
            this._addAction(
                fileM,
                "New Window",
                () => this._openNewInstance()
            );

            this._addAction(fileM, "Close Window", () => {
                if (this._activeWindow) {
                    this._activeWindow.delete(global.get_current_time());
                }
            });
        }
    }

    // Edit / Quick Tools menu.
    _populateEditMenu() {
        let editM = this._editItem.menu;
        editM.removeAll();

        this._addAction(editM, "Copy Window Title to Clipboard", () => {
            let txt = this._activeWindow
                ? (this._activeWindow.get_title() || this._activeAppName)
                : this._activeAppName;

            St.Clipboard.get_default().set_text(
                St.ClipboardType.CLIPBOARD,
                txt
            );
        });

        this._addAction(editM, "Clear Clipboard", () => {
            St.Clipboard.get_default().set_text(
                St.ClipboardType.CLIPBOARD,
                ""
            );
        });

        editM.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._addAction(
            editM,
            "Take Screenshot",
            () => Util.spawnCommandLine("gnome-screenshot -i")
        );
    }

    // Nemo tracks hidden-file visibility per window.
    _populateViewMenu() {
        let wm = this._activeWmClass.toLowerCase();
        let viewM = this._viewItem.menu;
        viewM.removeAll();

        if (wm.includes("nemo") && this._activeWindow) {
            this._addAction(
                viewM,
                "Toggle Hidden Files (Ctrl+H)",
                () => this._toggleNemoHiddenFiles()
            );

            viewM.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        this._addAction(viewM, "Toggle Fullscreen", () => {
            if (!this._activeWindow) return;

            if (this._activeWindow.is_fullscreen()) {
                this._activeWindow.unmake_fullscreen();
            } else {
                this._activeWindow.make_fullscreen();
            }
        });

        this._addAction(viewM, "Show Desktop", () => {
            global.workspace_manager.toggle_desktop(
                global.get_current_time()
            );
        });
    }

    // Window management menu.
    _populateWindowMenu() {
        let winM = this._winItem.menu;
        winM.removeAll();

        this._addAction(winM, "Minimize", () => {
            if (this._activeWindow) {
                this._activeWindow.minimize();
            }
        });

        this._addAction(winM, "Toggle Maximize", () => {
            if (!this._activeWindow) return;

            if (this._activeWindow.get_maximized()) {
                this._activeWindow.unmaximize(Meta.MaximizeFlags.BOTH);
            } else {
                this._activeWindow.maximize(Meta.MaximizeFlags.BOTH);
            }
        });

        this._addAction(winM, "Tile Left", () => this._tileActiveWindow(
            Meta.MotionDirection.LEFT, Meta.TileMode.LEFT
        ));

        this._addAction(winM, "Tile Right", () => this._tileActiveWindow(
            Meta.MotionDirection.RIGHT, Meta.TileMode.RIGHT
        ));

        this._addAction(winM, "Always on Top", () => {
            if (!this._activeWindow) return;

            if (this._activeWindow.is_above()) {
                this._activeWindow.unmake_above();
            } else {
                this._activeWindow.make_above();
            }
        });

        winM.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._addAction(
            winM,
            "Show All Windows (Overview)",
            () => Main.overview.toggle()
        );

        this._addAction(
            winM,
            "Show Workspaces (Expo)",
            () => Main.expo.toggle()
        );
    }

    _onFocusChanged() {
        let win = global.display.focus_window;

        // The desktop counts as "no window", so a closed app never lingers here.
        if (!win || win.get_window_type() === Meta.WindowType.DESKTOP) {
            win = null;
            this._activeWindow = null;
            this._activeApp = null;
            this._activeAppName = "Files";
            this._activeWmClass = "nemo";

        } else if (win.get_window_type() !== Meta.WindowType.NORMAL) {
            // Preserve the parent application's context for dialogs.
            let parent = (
                typeof win.get_transient_for === "function"
            ) ? win.get_transient_for() : null;

            if (!parent ||
                parent.get_window_type() !== Meta.WindowType.NORMAL) {
                return;
            }

            win = parent;
        }

        if (win && win.get_window_type() === Meta.WindowType.NORMAL) {
            this._activeWindow = win;

            let wmClass = win.get_wm_class() || "";
            this._activeWmClass = wmClass;

            let tracker = Cinnamon.WindowTracker.get_default();
            let app = tracker ? tracker.get_window_app(win) : null;

            this._activeApp = app;

            let rawName = (app && app.get_name())
                ? app.get_name()
                : "";

            if (!rawName || rawName.endsWith(".py")) {
                let title = win.get_title() || wmClass || "Application";
                rawName = title.split(/\s[-—–]\s/)[0].trim();
            }

            rawName = rawName.replace(/\.(py|sh|exe)$/i, "");

            let lowerName = rawName.toLowerCase();

            if (lowerName === "cinnamon-settings") {
                rawName = "System Settings";
            } else if (lowerName === "nemo") {
                rawName = "Files";
            } else if (
                lowerName === "firefox web browser" ||
                lowerName === "mozilla firefox"
            ) {
                rawName = "Firefox";
            } else if (lowerName === "google chrome") {
                rawName = "Chrome";
            } else if (lowerName === "brave web browser") {
                rawName = "Brave";
            } else if (lowerName.startsWith("libreoffice ")) {
                rawName = rawName.substring(12);
            }

            this._activeAppName =
                rawName.charAt(0).toUpperCase() + rawName.slice(1);
        }

        if (this._appItem && this._appItem.label) {
            this._appItem.label.set_text(this._activeAppName);
        }
    }

    on_orientation_changed(orientation) {
        this._menus.forEach(m => m.setOrientation(orientation));
    }

    on_applet_removed_from_panel() {
        if (this._focusSignalId) {
            global.display.disconnect(this._focusSignalId);
            this._focusSignalId = null;
        }

        // Cancel a pending keyboard shortcut if the applet is removed.
        if (this._hiddenToggleTimeoutId) {
            GLib.source_remove(this._hiddenToggleTimeoutId);
            this._hiddenToggleTimeoutId = 0;
        }

        this._menus.forEach(m => m.destroy());

        if (this.settings) {
            this.settings.finalize();
        }
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new SilkBarApplet(
        orientation,
        panelHeight,
        instanceId
    );
}

