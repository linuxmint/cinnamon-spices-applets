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
        this._sysIconActor = null;

        this._menus = new Array();
        this._buildMenus();
        this._updateSysIcon();
        this._applyAppearance();

        this._focusSignalId = global.display.connect("notify::focus-window", () => this._onFocusChanged());
        this._onFocusChanged();
    }

    _createTopItem(labelText, isBold, isSysIcon) {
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
                style_class: isBold ? "mac-menubar-app-label" : "mac-menubar-menu-label"
            });
            label.clutter_text.y_align = Clutter.ActorAlign.CENTER;
            btn.add_child(label);
        }

        let menu = new PopupMenu.PopupMenu(btn, 0.0, this.orientation, 0);
        menu.actor.add_style_class_name("menu");
        menu.actor.add_style_class_name("mac-menubar-popup");
        Main.uiGroup.add_actor(menu.actor);
        menu.actor.hide();
        this.menuManager.addMenu(menu);

        btn.connect("button-press-event", (actor, event) => {
            if (event.get_button() !== 1) {
                return Clutter.EVENT_PROPAGATE;
            }
            this._menus.forEach(m => {
                if (m !== menu && m.isOpen) m.close();
            });
            menu.toggle();
            return Clutter.EVENT_STOP;
        });

        btn.connect("enter-event", () => {
            let anyOpen = this._menus.some(m => m.isOpen);
            if (anyOpen && !menu.isOpen) {
                this._menus.forEach(m => { if (m.isOpen) m.close(); });
                menu.open();
            }
        });

        this._box.add_child(btn);
        this._menus.push(menu);

        return { btn: btn, label: label, menu: menu };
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

        let gapIconBold = this.spaceIconBold !== undefined ? this.spaceIconBold : 8;
        let gapBoldRow = this.spaceBoldRow !== undefined ? this.spaceBoldRow : 10;
        let gapAction = this.spaceActionItems !== undefined ? this.spaceActionItems : 12;

        let iconSz = this.sysIconSize || 16;
        let boldPt = this.boldFontSize || 10;
        let actPt = this.actionFontSize || 10;

        if (this._sysIconActor) {
            this._sysIconActor.set_icon_size(iconSz);
        }

        if (this._sysItem) {
            this._sysItem.btn.visible = iconVis;
            let rightPad = (appVis || dynVis) ? gapIconBold : 4;
            this._sysItem.btn.set_style("padding-left: 4px; padding-right: " + rightPad + "px;");
        }

        if (this._appItem) {
            this._appItem.btn.visible = appVis;
            let rightPad = dynVis ? gapBoldRow : 4;
            this._appItem.btn.set_style("padding-left: 0px; padding-right: " + rightPad + "px;");
            if (this._appItem.label) {
                this._appItem.label.set_style("font-size: " + boldPt + "pt;");
            }
        }

        let actionItems = new Array(this._fileItem, this._editItem, this._viewItem, this._winItem);
        let halfGap = Math.floor(gapAction / 2);
        let remGap = gapAction - halfGap;

        actionItems.forEach((item, idx) => {
            if (!item) return;
            item.btn.visible = dynVis;
            let leftP = (idx === 0) ? 0 : halfGap;
            let rightP = (idx === actionItems.length - 1) ? 4 : remGap;
            item.btn.set_style("padding-left: " + leftP + "px; padding-right: " + rightP + "px;");
            if (item.label) {
                item.label.set_style("font-size: " + actPt + "pt;");
            }
        });
    }

    _openNewInstance() {
        if (this._activeApp && typeof this._activeApp.open_new_window === "function") {
            this._activeApp.open_new_window(-1);
        } else {
            Util.spawnCommandLine("nemo");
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

        this._appItem = this._createTopItem("Files", true, false);
        this._fileItem = this._createTopItem("File", false, false);
        this._editItem = this._createTopItem("Edit", false, false);
        this._viewItem = this._createTopItem("View", false, false);
        this._winItem = this._createTopItem("Window", false, false);
    }

    _populateSystemMenu() {
        let m = this._sysItem.menu;
        m.removeAll();
        this._addAction(m, "About This System", () => {
            Util.spawnCommandLine("x-terminal-emulator -e bash -c 'command -v neofetch >/dev/null && neofetch || fastfetch; echo; read -n 1 -s -r -p \"Press any key to close...\"'");
        });
        m.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction(m, "System Settings", () => Util.spawnCommandLine("cinnamon-settings"));
        this._addAction(m, "System Monitor", () => Util.spawnCommandLine("gnome-system-monitor"));
        m.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction(m, "Lock Screen", () => Util.spawnCommandLine("cinnamon-screensaver-command -l"));
        this._addAction(m, "Suspend / Sleep", () => Util.spawnCommandLine("systemctl suspend"));
        this._addAction(m, "Restart", () => Util.spawnCommandLine("cinnamon-session-quit --reboot"));
        this._addAction(m, "Shut Down", () => Util.spawnCommandLine("cinnamon-session-quit --power-off"));
    }

    _rebuildDynamicMenus() {
        let wm = this._activeWmClass.toLowerCase();
        let appName = this._activeAppName;

        let appM = this._appItem.menu;
        appM.removeAll();
        this._addAction(appM, "About " + appName, () => {
            Util.spawnCommandLine("x-terminal-emulator -e bash -c 'command -v neofetch >/dev/null && neofetch || fastfetch; echo; read -n 1 -s -r -p \"Press any key to close...\"'");
        });
        appM.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction(appM, "New " + appName + " Window", () => this._openNewInstance());
        this._addAction(appM, "Hide " + appName, () => {
            if (this._activeWindow) this._activeWindow.minimize();
        });
        this._addAction(appM, "Quit " + appName, () => {
            if (this._activeWindow) this._activeWindow.delete(global.get_current_time());
        });

        // Native File Menu (Uses Gio.AppInfo, Cinnamon.WindowTracker, and native commands—zero xdotool)
        let fileM = this._fileItem.menu;
        fileM.removeAll();
        if (wm.includes("nemo")) {
            this._addAction(fileM, "New File Manager Window", () => Util.spawnCommandLine("nemo"));
            this._addAction(fileM, "Open Home Folder", () => Util.spawnCommandLine("nemo " + GLib.get_home_dir()));
            this._addAction(fileM, "Open Desktop", () => Util.spawnCommandLine("nemo " + GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP)));
            this._addAction(fileM, "Open Downloads", () => Util.spawnCommandLine("nemo " + GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)));
        } else if (wm.includes("firefox") || wm.includes("chrom") || wm.includes("brave")) {
            this._addAction(fileM, "New Browser Window", () => this._openNewInstance());
            if (wm.includes("firefox")) {
                this._addAction(fileM, "New Private Window", () => Util.spawnCommandLine("firefox --private-window"));
            } else if (wm.includes("chrom")) {
                this._addAction(fileM, "New Incognito Window", () => Util.spawnCommandLine("google-chrome --incognito"));
            }
            this._addAction(fileM, "Close Window", () => {
                if (this._activeWindow) this._activeWindow.delete(global.get_current_time());
            });
        } else if (wm.includes("terminal")) {
            this._addAction(fileM, "New Terminal Window", () => Util.spawnCommandLine("x-terminal-emulator"));
            this._addAction(fileM, "Close Terminal", () => {
                if (this._activeWindow) this._activeWindow.delete(global.get_current_time());
            });
        } else {
            this._addAction(fileM, "New Window", () => this._openNewInstance());
            this._addAction(fileM, "Close Window", () => {
                if (this._activeWindow) this._activeWindow.delete(global.get_current_time());
            });
        }

        // Native Edit / Quick Tools Menu (Uses St.Clipboard & built-in Mint tools)
        let editM = this._editItem.menu;
        editM.removeAll();
        this._addAction(editM, "Copy Window Title to Clipboard", () => {
            let txt = this._activeWindow ? (this._activeWindow.get_title() || this._activeAppName) : this._activeAppName;
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, txt);
        });
        this._addAction(editM, "Clear Clipboard", () => {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, "");
        });
        editM.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction(editM, "Take Screenshot", () => Util.spawnCommandLine("gnome-screenshot -i"));

        // Native View / Desktop Layout Menu (Uses Gio.Settings & Cinnamon overview APIs)
        let viewM = this._viewItem.menu;
        viewM.removeAll();
        let nemoSettings = new Gio.Settings({ schema_id: "org.nemo.preferences" });
        let showHidden = nemoSettings.get_boolean("show-hidden-files");
        this._addAction(viewM, (showHidden ? "Hide Hidden Files" : "Show Hidden Files"), () => {
            nemoSettings.set_boolean("show-hidden-files", !showHidden);
            this._rebuildDynamicMenus();
        });
        viewM.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction(viewM, "Toggle Fullscreen", () => {
            if (!this._activeWindow) return;
            if (this._activeWindow.is_fullscreen()) this._activeWindow.unmake_fullscreen();
            else this._activeWindow.make_fullscreen();
        });
        this._addAction(viewM, "Show Desktop", () => {
            global.workspace_manager.toggle_desktop(global.get_current_time());
        });

        // Native Window Management Menu
        let winM = this._winItem.menu;
        winM.removeAll();
        this._addAction(winM, "Minimize", () => {
            if (this._activeWindow) this._activeWindow.minimize();
        });
        this._addAction(winM, "Toggle Maximize", () => {
            if (!this._activeWindow) return;
            if (this._activeWindow.get_maximized()) {
                this._activeWindow.unmaximize(Meta.MaximizeFlags.BOTH);
            } else {
                this._activeWindow.maximize(Meta.MaximizeFlags.BOTH);
            }
        });
        this._addAction(winM, "Tile Left", () => {
            if (this._activeWindow) this._activeWindow.tile(Meta.TileMode.LEFT, false);
        });
        this._addAction(winM, "Tile Right", () => {
            if (this._activeWindow) this._activeWindow.tile(Meta.TileMode.RIGHT, false);
        });
        this._addAction(winM, "Always on Top", () => {
            if (!this._activeWindow) return;
            if (this._activeWindow.is_above()) this._activeWindow.unmake_above();
            else this._activeWindow.make_above();
        });
        winM.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction(winM, "Show All Windows (Scale)", () => Main.overview.toggle());
        this._addAction(winM, "Show Workspaces (Expo)", () => Main.expo.toggle());
    }

    _onFocusChanged() {
        let win = global.display.focus_window;
        if (!win || win.get_window_type() !== Meta.WindowType.NORMAL) {
            this._activeWindow = null;
            this._activeApp = null;
            this._activeAppName = "Files";
            this._activeWmClass = "nemo";
        } else {
            this._activeWindow = win;
            let wmClass = win.get_wm_class() || "";
            this._activeWmClass = wmClass;

            let tracker = Cinnamon.WindowTracker.get_default();
            let app = tracker ? tracker.get_window_app(win) : null;
            this._activeApp = app;
            let rawName = (app && app.get_name()) ? app.get_name() : "";

            if (!rawName || rawName.endsWith(".py")) {
                let title = win.get_title() || wmClass || "Application";
                rawName = title.split(/\s[-—–]\s/)[0].trim();
            }

            rawName = rawName.replace(/\.(py|sh|exe)$/i, "");
            let lowerName = rawName.toLowerCase();
            if (lowerName === "cinnamon-settings") rawName = "System Settings";
            else if (lowerName === "nemo") rawName = "Files";
            else if (lowerName === "firefox web browser" || lowerName === "mozilla firefox") rawName = "Firefox";
            else if (lowerName === "google chrome") rawName = "Chrome";
            else if (lowerName === "brave web browser") rawName = "Brave";
            else if (lowerName.startsWith("libreoffice ")) rawName = rawName.substring(12);

            this._activeAppName = rawName.charAt(0).toUpperCase() + rawName.slice(1);
        }

        if (this._appItem && this._appItem.label) {
            this._appItem.label.set_text(this._activeAppName);
        }
        this._rebuildDynamicMenus();
    }

    on_applet_removed_from_panel() {
        if (this._focusSignalId) {
            global.display.disconnect(this._focusSignalId);
            this._focusSignalId = null;
        }
        this._menus.forEach(m => m.destroy());
        if (this.settings) this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new SilkBarApplet(orientation, panelHeight, instanceId);
}
