const Applet = imports.ui.applet;
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const Meta = imports.gi.Meta;
const Settings = imports.ui.settings;
const Cinnamon = imports.gi.Cinnamon;
const Main = imports.ui.main;
const Tooltips = imports.ui.tooltips;
const GLib = imports.gi.GLib;
const Gettext = imports.gettext;

Gettext.bindtextdomain("ow-workspace-switcher@ansori", GLib.get_home_dir() + "/.local/share/locale");

function _(text) {
    return Gettext.dgettext("ow-workspace-switcher@ansori", text);
}

class OWWorkspaceSwitcher extends Applet.Applet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this.refreshIdleId = 0;

        // Bind Settings
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instance_id);
        this.settings.bind("theme", "theme", this._queueRefreshApplet);
        this.settings.bind("overview_mode", "overview_mode", this._queueRefreshApplet);
        this.settings.bind("show_indicator", "show_indicator", this._queueRefreshApplet);
        this.settings.bind("indicator_style", "indicator_style", this._queueRefreshApplet);
        this.settings.bind("use_custom_size", "use_custom_size", this._queueRefreshApplet);
        this.settings.bind("custom_height", "custom_height", this._queueRefreshApplet);
        this.settings.bind("custom_width", "custom_width", this._queueRefreshApplet);
        this.settings.bind("use_custom_opacity", "use_custom_opacity", this._queueRefreshApplet);
        this.settings.bind("custom_opacity", "custom_opacity", this._queueRefreshApplet);
        
        // Bind Custom Wallpapers (1 to 10 dynamically)
        this.settings.bind("enable_custom_wallpapers", "enable_custom_wallpapers", this._onWallpaperChanged);
        for (let i = 1; i <= 10; i++) {
            this.settings.bind(`bg_file_${i}`, `bg_file_${i}`, this._onWallpaperChanged);
        }

        // Listen to Desktop Background changes
        this.bgSettings = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.background' });
        this.bgSettingsId = this.bgSettings.connect('changed::picture-uri', () => this._queueRefreshApplet());

        this.wm = global.workspace_manager;
        this.windowTracker = Cinnamon.WindowTracker.get_default();
        
        this.wmSignals = [];
        this.displaySignals = [];
        this.wsSignals = [];
        
        this.actor.set_style_class_name('ow-workspace-switcher-applet');
        this.mainBox = new St.BoxLayout();
        this.actor.add(this.mainBox);
        this.workspaceButtons = [];

        this._connectSignals();
        this._updateDesktopBackground();
        this.refreshApplet();
    }

    _connectSignals() {
        this.wmSignals.push(this.wm.connect('notify::n-workspaces', () => this._onWorkspacesChanged()));
        this.wmSignals.push(this.wm.connect('workspace-switched', () => {
            this._updateDesktopBackground();
            this._queueRefreshApplet();
        }));
        
        this.displaySignals.push(global.display.connect('notify::focus-window', () => this._queueRefreshApplet()));
        this.displaySignals.push(global.display.connect('restacked', () => this._queueRefreshApplet()));

        this._connectWorkspaceSignals();
    }

    _connectWorkspaceSignals() {
        this._disconnectWorkspaceSignals();
        for (let i = 0; i < this.wm.n_workspaces; i++) {
            let ws = this.wm.get_workspace_by_index(i);
            this.wsSignals.push({ ws: ws, id: ws.connect('window-added', () => this._queueRefreshApplet()) });
            this.wsSignals.push({ ws: ws, id: ws.connect('window-removed', () => this._queueRefreshApplet()) });
        }
    }

    _disconnectWorkspaceSignals() {
        if (this.wsSignals) {
            for (let s of this.wsSignals) {
                s.ws.disconnect(s.id);
            }
        }
        this.wsSignals = [];
    }

    _onWorkspacesChanged() {
        this._connectWorkspaceSignals();
        this._queueRefreshApplet();
    }

    _onWallpaperChanged() {
        this._updateDesktopBackground();
        this._queueRefreshApplet();
    }

    _queueRefreshApplet() {
        if (this.refreshIdleId) return;

        this.refreshIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.refreshIdleId = 0;
            this.refreshApplet();
            return GLib.SOURCE_REMOVE;
        });
    }

    _getWorkspaceWallpaper(index) {
        if (!this.enable_custom_wallpapers) return null;
        
        let fileVar = this[`bg_file_${index + 1}`];
        if (fileVar && fileVar !== "") {
            return fileVar.startsWith('file://') ? fileVar : 'file://' + fileVar;
        }
        return null;
    }

    _updateDesktopBackground() {
        if (!this.enable_custom_wallpapers) return;

        let activeIndex = this.wm.get_active_workspace_index();
        let customBg = this._getWorkspaceWallpaper(activeIndex);

        if (customBg) {
            let currentBg = this.bgSettings.get_string('picture-uri');
            if (currentBg !== customBg) {
                this.bgSettings.set_string('picture-uri', customBg);
            }
        }
    }

    refreshApplet() {
        let styleClass = `ow-workspace-switcher ow-workspace-switcher-${this.theme}`;
        if (this.mainBox.style_class !== styleClass) {
            this.mainBox.style_class = styleClass;
        }

        let mainBoxStyle = '';
        if (this.use_custom_opacity) {
            let alpha = this.custom_opacity / 100;
            if (this.theme === 'dark') {
                mainBoxStyle = `background-color: rgba(45, 48, 56, ${alpha}); border: 1px solid rgba(20, 22, 26, ${alpha});`;
            } else {
                mainBoxStyle = `background-color: rgba(235, 238, 242, ${alpha}); border: 1px solid rgba(180, 185, 190, ${alpha});`;
            }
        }
        if (this._mainBoxStyle !== mainBoxStyle) {
            this._mainBoxStyle = mainBoxStyle;
            this.mainBox.set_style(mainBoxStyle);
        }

        let globalBgUri = this.bgSettings.get_string('picture-uri');
        let activeIndex = this.wm.get_active_workspace_index();

        while (this.workspaceButtons.length > this.wm.n_workspaces) {
            let entry = this.workspaceButtons.pop();
            this.mainBox.remove_child(entry.button);
            entry.tooltip.destroy();
            entry.button.destroy();
        }

        for (let i = 0; i < this.wm.n_workspaces; i++) {
            if (!this.workspaceButtons[i]) {
                let entry = this._createWorkspaceItem(i);
                this.workspaceButtons.push(entry);
                this.mainBox.add_child(entry.button);
            }

            let isActive = (i === activeIndex);
            this._updateWorkspaceItem(this.workspaceButtons[i], i, isActive, globalBgUri);
        }
    }

    _createWorkspaceItem(index) {
        let button = new St.Bin({
            reactive: true,
            track_hover: false,
            style_class: 'ow-ws-button'
        });
        button.set_style(
            'background: transparent; ' +
            'background-color: transparent; ' +
            'background-image: none; ' +
            'border: none; ' +
            'border-image: none; ' +
            'box-shadow: none; ' +
            'padding: 0px; ' +
            'margin: 0px'
        );
        button.connect('button-release-event', (actor, event) => {
            if (event.get_button() === 1) {
                let ws = this.wm.get_workspace_by_index(index);
                if (ws) ws.activate(global.get_current_time());
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        let wrapper = new St.BoxLayout({ vertical: true, style_class: 'ow-ws-wrapper' });
        let box = new St.Bin();
        let dimmerBin = new St.Bin({ x_fill: true, y_fill: true });
        let centerBin = new St.Bin({ x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE, x_fill: true, y_fill: true });
        let indicatorArea = new St.Bin({ style_class: 'ow-ws-indicator-area', x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
        let label = new St.Label({ text: (index + 1).toString() });

        dimmerBin.set_child(centerBin);
        box.set_child(dimmerBin);
        wrapper.add_child(box);
        wrapper.add_child(indicatorArea);
        button.set_child(wrapper);

        let tooltip = new Tooltips.Tooltip(button, '');
        return {
            button: button,
            tooltip: tooltip,
            tooltipText: '',
            box: box,
            boxStyle: null,
            dimmerBin: dimmerBin,
            dimmerEnabled: null,
            centerBin: centerBin,
            centerContent: undefined,
            label: label,
            labelTheme: null,
            contentApp: null,
            icon: null,
            indicatorArea: indicatorArea,
            indicatorKey: null,
            indicatorWidget: null,
            indicatorAttached: false
        };
    }

    _updateWorkspaceItem(entry, index, isActive, globalBgUri) {
        let tooltipText = '';
        if (!isActive) {
            let workspaceName = null;
            try {
                workspaceName = Main.getWorkspaceName(index);
            } catch (e) {
                workspaceName = null;
            }

            if (typeof workspaceName !== 'string' || workspaceName.trim() === '') {
                workspaceName = (index + 1).toString();
            }

            tooltipText = _("Click to %s").format(workspaceName);
        }
        if (entry.tooltipText !== tooltipText) {
            entry.tooltipText = tooltipText;
            entry.tooltip.set_text(tooltipText);
        }

        let boxStyleClass = `ow-ws-box ow-ws-box-${this.theme}`;
        if (isActive) boxStyleClass += ' ow-ws-box-active';
        if (!this.show_indicator) boxStyleClass += ' ow-ws-box-no-indicator';
        if (entry.box.style_class !== boxStyleClass) {
            entry.box.style_class = boxStyleClass;
        }

        let boxStyle = "";
        if (this.use_custom_size) {
            boxStyle += `height: ${this.custom_height}px; width: ${this.custom_width}px; `;
        }

        let boxBgUri = this.enable_custom_wallpapers
            ? (this._getWorkspaceWallpaper(index) || globalBgUri)
            : null;
        if (this.overview_mode && boxBgUri) {
            boxStyle += `background-image: url("${boxBgUri}"); background-size: cover; background-position: center;`;
        }
        if (entry.boxStyle !== boxStyle) {
            entry.boxStyle = boxStyle;
            entry.box.set_style(boxStyle);
        }

        let dimmerEnabled = this.overview_mode && !!boxBgUri;
        if (entry.dimmerEnabled !== dimmerEnabled) {
            entry.dimmerEnabled = dimmerEnabled;
            if (dimmerEnabled) {
                entry.dimmerBin.add_style_class_name('ow-ws-dimmer');
            } else {
                entry.dimmerBin.remove_style_class_name('ow-ws-dimmer');
            }
        }

        let desiredContent = null;
        if (this.overview_mode) {
            let ws = this.wm.get_workspace_by_index(index);
            let windows = ws.list_windows();

            let validWindows = windows.filter(w =>
                !w.is_skip_taskbar() &&
                w.window_type !== Meta.WindowType.DESKTOP && 
                !w.minimized
            );

            // Exclude windows that are on all workspaces (sticky) if there are other local windows,
            // or prioritize native workspace windows so sticky windows don't duplicate icons across all workspaces.
            let localWindows = validWindows.filter(w => !w.is_on_all_workspaces());
            let targetWindows = localWindows.length > 0 ? localWindows : validWindows;

            if (targetWindows.length > 0) {
                let topmostWin = targetWindows[0];
                if (targetWindows.length > 1) {
                    let sortedWindows = global.display.sort_windows_by_stacking(targetWindows);
                    topmostWin = sortedWindows[sortedWindows.length - 1];
                }

                let app = this.windowTracker.get_window_app(topmostWin);
                if (app) {
                    if (entry.contentApp !== app || !entry.icon) {
                        entry.contentApp = app;
                        entry.icon = app.create_icon_texture(16);
                    }
                    desiredContent = entry.icon;
                } else {
                    entry.contentApp = null;
                    entry.icon = null;
                }
            } else {
                entry.contentApp = null;
                entry.icon = null;
            }
        } else {
            entry.contentApp = null;
            entry.icon = null;
            let labelStyleClass = `ow-ws-label ow-ws-label-${this.theme}`;
            if (entry.labelTheme !== this.theme) {
                entry.labelTheme = this.theme;
                entry.label.set_style_class_name(labelStyleClass);
            }
            desiredContent = entry.label;
        }

        if (entry.centerContent !== desiredContent) {
            entry.centerContent = desiredContent;
            entry.centerBin.set_child(desiredContent);
        }

        entry.indicatorArea.visible = this.show_indicator;
        if (this.show_indicator) {
            let indicatorKey = `${this.theme}:${this.indicator_style}`;
            if (entry.indicatorKey !== indicatorKey) {
                if (entry.indicatorAttached) {
                    entry.indicatorArea.set_child(null);
                    entry.indicatorAttached = false;
                }
                entry.indicatorKey = indicatorKey;
                if (this.indicator_style === 'triangle') {
                    entry.indicatorWidget = new St.Label({ text: '▲', style_class: `ow-ws-triangle-${this.theme}` });
                } else if (this.indicator_style === 'circle_filled') {
                    entry.indicatorWidget = new St.Bin({ style_class: `ow-ws-circle-filled-${this.theme}` });
                } else if (this.indicator_style === 'circle_empty') {
                    entry.indicatorWidget = new St.Bin({ style_class: `ow-ws-circle-empty-${this.theme}` });
                }
            }
            if (isActive) {
                if (!entry.indicatorAttached) {
                    entry.indicatorArea.set_child(entry.indicatorWidget);
                    entry.indicatorAttached = true;
                }
            } else if (entry.indicatorAttached) {
                entry.indicatorArea.set_child(null);
                entry.indicatorAttached = false;
            }
        } else if (entry.indicatorAttached) {
            entry.indicatorArea.set_child(null);
            entry.indicatorAttached = false;
        }
    }

    on_applet_removed_from_panel() {
        if (this.refreshIdleId) {
            GLib.source_remove(this.refreshIdleId);
            this.refreshIdleId = 0;
        }

        for (let entry of this.workspaceButtons) {
            entry.tooltip.destroy();
        }
        this.workspaceButtons = [];

        if (this.bgSettingsId) {
            this.bgSettings.disconnect(this.bgSettingsId);
        }
        for (let s of this.wmSignals) {
            this.wm.disconnect(s);
        }
        for (let s of this.displaySignals) {
            global.display.disconnect(s);
        }
        this._disconnectWorkspaceSignals();
        this.settings.finalize();
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new OWWorkspaceSwitcher(metadata, orientation, panel_height, instance_id);
}
