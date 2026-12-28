const Main = imports.ui.main
const Applet = imports.ui.applet
const Settings = imports.ui.settings
const SignalManager = imports.misc.signalManager
const Cinnamon = imports.gi.Cinnamon
const Gio = imports.gi.Gio
const St = imports.gi.St
const Extension = imports.ui.extension
const ThemeButtons = Extension.getCurrentExtension().imports.themeButtons.ThemeButtons

const APPNAME = 'Maximus Tittle Buttons'
const tracker = Cinnamon.WindowTracker.get_default()
const UUID = 'maximus-title-buttons@hanspr'

class MyApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        try {
            super(orientation, panelHeight, instanceId)
            this.metadata = metadata
            this.uuid = metadata.uuid
            this.orientation = orientation
            this.panelHeight = panelHeight
            this.instanceId = instanceId
            this.appletPath = metadata.path
            this.hide_applet_label(false)
            this.bindSettings()
            this.initButtons()
            this.connectSignals()
            setTimeout(() => {
                this.initialized = true
            }, 500)
        } catch (e) {
            global.logError(e)
        }
    }

    initButtons() {
        let buttons = this.buttons_style.split(":")
        if (this.checkButton(buttons, "maximize") || this.checkButton(buttons, "minimize") || this.checkButton(buttons, "close")) {
            this.loadTheme()
        }
        this.button = []
        this.createButtons(this.buttons_style)
        this.on_panel_edit_mode_changed
        this.setButtons("hide")
    }

    bindSettings() {
        this.settings = new Settings.AppletSettings(this, this.uuid, this.instanceId)

        this.settings.bind("buttons-style", "buttons_style", this.on_settings_changed)
        this.settings.bind("buttons-theme", "buttonsTheme", this.on_settings_changed)
        this.settings.bind("use-theme-buttons", "useThemeButtons", this.on_settings_changed)
        this.settings.bind("only-maximized", "onlyMaximized", this.on_settings_changed)
        this.settings.bind("hide-buttons", "hideButtons", this.on_settings_changed)
    }

    connectSignals() {
        this.signalManager = new SignalManager.SignalManager(null)

        this.signalManager.connect(Main.themeManager, "theme-set", this._onDesktopThemeChanged, this)
        this._watchThemeSettings()
        this.signalManager.connect(global.settings, 'changed::panel-edit-mode', this.on_panel_edit_mode_changed, this)
        this.signalManager.connect(global.window_manager, 'size-change', () => {
            let w = global.display.focus_window
            if (w) {
                this._showButtons(w)
            }
        }, this)

        this.signalManager.connect(global.display, 'notify::focus-window', () => {
            let w = global.display.focus_window
            if (w) {
                this._showButtons(w)
            }
        }, this)
        this.signalManager.connect(global.screen, 'window-monitor-changed', () => {
            let w = global.display.focus_window
            if (w) {
                this._onMonitorChange(w, w.get_monitor)
            }
        }, this)
        this.signalManager.connect(global.screen, 'monitors-changed', () => {
            let w = global.display.focus_window
            if (w == null) {
                this.setButtons("hide")
            } else {
                this._showButtons(w)
            }
        }, this)
    }

    _onMonitorChange(w, monitorIndex) {
        if (monitorIndex != this.panel.monitorIndex) {
            //console.log("set icon other monitor")
            this.updateWindowIcon(this._getTopWindowFromMonitor(this.panel.monitorIndex))
        }
        this._showButtons(w)
    }

    _getTopWindowFromMonitor(monitorIndex) {
        const panelMonitorIndex = this.panel.monitorIndex
        const windows = global.get_window_actors();
        for (let i = windows.length - 1; i > 0; i--) {
            if (panelMonitorIndex != windows[i].metaWindow.get_monitor() || windows[i].metaWindow.get_window_type() > 10 || windows[i].metaWindow.get_window_type() == 1) {
                continue
            }
            return tracker.get_window_app(windows[i].metaWindow).create_icon_texture(20)
        }
        const icon = new St.Icon({
            icon_name: "video-display",
            icon_type: St.IconType.SYMBOLIC,
            style: "icon-size:20px;"
        })
        return icon
    }

    on_panel_edit_mode_changed() {
        let reactive = !global.settings.get_boolean("panel-edit-mode")

        let b = this.buttons_style.split(":")
        for (let i = 0; i < b.length; ++i) {
            this.button[b[i]].reactive = reactive
        }
    }

    getCssPath(theme) {
        let cssPath = this.appletPath + "/themes/" + theme + "/style.css"
        return cssPath
    }

    _stylesheetExists(path) {
        try {
            return Gio.File.new_for_path(path).query_exists(null)
        } catch (e) {
            return false
        }
    }

    _watchThemeSettings() {
        let watch = (schema, key) => {
            try {
                let settings = new Gio.Settings({ schema_id: schema })
                this.signalManager.connect(settings, "changed::" + key, this._onDesktopThemeChanged, this)
                if (!this._themeSettingObjects)
                    this._themeSettingObjects = []
                this._themeSettingObjects.push(settings)
            } catch (e) {
                global.log("maximus-buttons: not watching " + schema + " " + key)
            }
        }
        watch("org.cinnamon.desktop.interface", "gtk-theme")
        watch("org.gnome.desktop.interface", "gtk-theme")
        watch("org.gnome.desktop.interface", "color-scheme")
    }

    _onDesktopThemeChanged() {
        if (!this.initialized || !this.useThemeButtons)
            return
        this.on_settings_changed()
    }

    // Used only when the GTK theme does not say how big its title buttons are.
    _themeButtonSize() {
        return 16
    }

    _releaseStylesheet() {
        if (!this._loadedStylesheet)
            return
        try {
            let theme = St.ThemeContext.get_for_stage(global.stage).get_theme()
            theme.unload_stylesheet(this._loadedStylesheet)
        } catch (e) {
            global.logError(e)
        }
        this._loadedStylesheet = null
    }

    loadTheme() {
        this.actor.set_style_class_name("window-buttons")
        // Sheets loaded earlier in this Cinnamon process stay active and
        // share the .minimize / .close selectors. A new sheet does not
        // reliably replace them, so the buttons are painted inline below.
        this._releaseStylesheet()

        this._themeButtons = null
        this._faces = null
        this._showRestore = false
        let cssPath = null
        let label = this.buttonsTheme
        if (this.useThemeButtons) {
            try {
                this._themeButtons = ThemeButtons.prepare({
                    buttonSize: this._themeButtonSize(),
                    instanceId: this.instanceId
                })
                if (this._themeButtons) {
                    cssPath = this._themeButtons.cssPath
                    label = this._themeButtons.themeName
                }
            } catch (e) {
                global.logError("maximus-buttons: failed to read the current theme buttons: " + e)
            }
            if (!cssPath) {
                global.log("maximus-buttons: current theme has no button images, using the Default buttons")
                cssPath = this.getCssPath("default")
                label = "default"
            }
        }
        if (!cssPath) {
            cssPath = this.getCssPath(this.buttonsTheme)
            label = this.buttonsTheme
            if (!this._stylesheetExists(cssPath)) {
                cssPath = this.getCssPath("default")
                label = "default"
            }
        }

        try {
            let described = ThemeButtons.describe(cssPath)
            this._faces = ThemeButtons.publish(described, this.instanceId)
        } catch (e) {
            global.logError("maximus-buttons: could not prepare button images: " + e)
            this._faces = null
        }
        if (!this._faces && label != "default") {
            try {
                let described = ThemeButtons.describe(this.getCssPath("default"))
                this._faces = ThemeButtons.publish(described, this.instanceId)
                label = "default"
            } catch (e) {
                global.logError(e)
            }
        }
        if (this._faces) {
            this._faces.label = label
            global.log("maximus-buttons: showing " + label + " buttons at " + this._faces.width + "x" + this._faces.height)
        } else {
            global.log("maximus-buttons: no button images to show")
        }
        this.oldTheme = this.buttonsTheme
    }

    _paintButton(name) {
        let button = this.button ? this.button[name] : null
        if (!button || !this._faces)
            return
        let kind = name
        if (name == "maximize" && this._showRestore && this._faces.images.restore && this._faces.images.restore.normal)
            kind = "restore"
        let set = this._faces.images[kind]
        if (!set || !set.normal)
            return
        let file = set.normal
        if (button._mbPressed && set.active)
            file = set.active
        else if (button.hover && set.hover)
            file = set.hover
        let width = this._faces.width
        let height = this._faces.height
        let side = this._faces.sideMargin
        if (side == null)
            side = 2
        button.style = [
            "width: " + width + "px",
            "height: " + height + "px",
            "min-width: " + width + "px",
            "min-height: " + height + "px",
            "max-width: " + width + "px",
            "max-height: " + height + "px",
            "margin: 0px " + side + "px",
            "padding: 0px",
            "border-width: 0px",
            "border-radius: 0px",
            "background-color: transparent",
            "background-size: contain",
            "background-repeat: no-repeat",
            'background-image: url("' + file + '")'
        ].join("; ")
    }

    _watchButton(button, name) {
        button.track_hover = true
        button.connect("notify::hover", () => {
            this._paintButton(name)
        })
        button.connect("button-release-event", () => {
            button._mbPressed = false
            this._paintButton(name)
        })
        button.connect("leave-event", () => {
            button._mbPressed = false
            this._paintButton(name)
        })
        this._paintButton(name)
    }

    _syncMaximizeIcon(window) {
        let button = this.button["maximize"]
        if (!button || !this._faces)
            return
        let maximized = false
        if (this.useThemeButtons && this._faces.images.restore && this._faces.images.restore.normal) {
            try {
                if (window && window.get_maximized && window.get_maximized())
                    maximized = true
                if (!maximized && window && window.is_fullscreen && window.is_fullscreen())
                    maximized = true
            } catch (e) {
                maximized = false
            }
        }
        if (this._showRestore == maximized)
            return
        this._showRestore = maximized
        this._paintButton("maximize")
    }

    on_applet_removed_from_panel() {
        this._releaseStylesheet()
        if (this.signalManager)
            this.signalManager.disconnectAllSignals()
    }

    createButtons(buttonsStyle) {
        buttonsStyle = buttonsStyle.split(":")
        for (let i = 0; i < buttonsStyle.length; ++i) {
            let buttonName = buttonsStyle[i] + "Button"
            if (this[buttonName])
                this[buttonName]()
        }
    }

    iconButton() {
        this.button["icon"] = new St.Button({
            name: "iconButton",
            style_class: "window-list-item",
            reactive: true
        })
        this.actor.add(this.button["icon"])
    }

    minimizeButton() {
        this.button["minimize"] = new St.Button({
            name: "windowButton",
            style_class: "minimize window-button",
            reactive: true
        })
        this.actor.add(this.button["minimize"])
        this._watchButton(this.button["minimize"], "minimize")
        this.button["minimize"].connect("button-press-event", (actor, event) => {
            this.button["minimize"]._mbPressed = true
            this._paintButton("minimize")
            let button = event.get_button()
            if (button == 1) {
                this.minimizeWindow()
                return true
            } else if (button == 3) {
                this._applet_context_menu.toggle()
            }
            return true
        })
    }

    minimizeWindow() {
        if (this.button["minimize"].opacity < 255) {
            return false
        }
        let activeWindow = global.display.focus_window
        let app = tracker.get_window_app(activeWindow)
        if (!app) {
            return
        } else {
            activeWindow.minimize()
        }
    }

    maximizeButton() {
        this.button["maximize"] = new St.Button({
            name: "windowButton",
            style_class: "maximize window-button",
            reactive: true
        })
        this.actor.add(this.button["maximize"])
        this._watchButton(this.button["maximize"], "maximize")
        this.button["maximize"].connect("button-press-event", (actor, event) => {
            this.button["maximize"]._mbPressed = true
            this._paintButton("maximize")
            let button = event.get_button()
            if (button == 1) {
                this.maximizeWindow()
                return true
            } else if (button == 3) {
                this._applet_context_menu.toggle()
            }
            return true
        })
    }

    maximizeWindow() {
        if (this.button["minimize"].opacity < 255) {
            return false
        }
        let activeWindow = global.display.focus_window
        if (activeWindow) {
            let app = tracker.get_window_app(activeWindow)
            if (!app) {
                return
            } else {
                if (activeWindow.get_maximized()) {
                    activeWindow.unmaximize(3)
                } else {
                    activeWindow.maximize(3)
                }
            }
        }

    }

    closeButton() {
        this.button["close"] = new St.Button({
            name: "windowButton",
            style_class: "close window-button",
            reactive: true
        })
        this.actor.add(this.button["close"])
        this._watchButton(this.button["close"], "close")
        this.button["close"].connect("button-press-event", (actor, event) => {
            this.button["close"]._mbPressed = true
            this._paintButton("close")
            let button = event.get_button()
            if (button == 1) {
                this.closeWindow()
                return true
            }
            return true
        })
    }

    closeWindow() {
        if (this.button["minimize"].opacity < 255) {
            return false
        }
        let activeWindow = global.display.focus_window
        let app = tracker.get_window_app(activeWindow)

        if (app) {
            activeWindow.delete(global.get_current_time())
        }

    }

    updateWindowIcon(this_icon) {
        if (this.button["icon"] == undefined) {
            return
        }
        if (this_icon != undefined) {
            this.button["icon"].set_child(this_icon)
            return
        }
        let activeWindow = global.display.focus_window
        if (activeWindow) {
            if (activeWindow.get_monitor() != this.panel.monitorIndex) {
                return
            }
            let app = tracker.get_window_app(activeWindow)
            if (app) {
                let icon = tracker.get_window_app(activeWindow).create_icon_texture(20)
                this.button["icon"].set_child(icon)
            } else {
                let icon = new St.Icon({
                    icon_name: "video-display",
                    icon_type: St.IconType.SYMBOLIC,
                    style: "icon-size:20px;"
                })
                this.button["icon"].set_child(icon)
            }
        } else {
            let icon = new St.Icon({
                icon_name: "video-display",
                icon_type: St.IconType.SYMBOLIC,
                style: "icon-size:20px;"
            })
            this.button["icon"].set_child(icon)
        }
    }

    _showButtons(w) {
        if (!w) {
            return
        }
        if (w.get_monitor() != this.panel.monitorIndex) {
            this.setButtons("hide")
            return
        }
        //console.log("WINDOW TYPE = ", w.get_window_type())
        if (w.get_window_type() >= 5 || w.get_window_type() == 1) {
            this.setButtons("hide")
            return
        }
        this._syncMaximizeIcon(w)
        if (this.onlyMaximized == true) {
            this.onlyMaximize(w)
        } else {
            this.setButtons("show", w.get_window_type())
        }
    }

    on_settings_changed() {
        this.actor.destroy_all_children()
        let buttons = this.buttons_style.split(":")
        if (this.checkButton(buttons, "maximize") || this.checkButton(buttons, "minimize") || this.checkButton(buttons, "close")) {
            this.loadTheme()
        }
        this.button = []
        this.createButtons(this.buttons_style)
        this._showButtons(global.display.focus_window)
    }

    checkButton(arr, obj) {
        for (var i = 0; i < arr.length; i++) {
            if (arr[i] == obj) {
                return true
            }
        }
        return null
    }

    onlyMaximize(w) {
        let app = tracker.get_window_app(w)
        if (app && w.get_maximized()) {
            this.setButtons("show", w.get_window_type())
        } else {
            this.setButtons("hide")
        }
    }

    setButtons(what, wtype) {
        let buttons = this.buttons_style.split(":")
        let skip = 0
        if (what == "show") {
            skip = 255
        }
        if (wtype == undefined) {
            wtype = 0
        }
        for (let i = 0; i < buttons.length; ++i) {
            if (buttons[i] == "icon") {
                this.updateWindowIcon()
                continue
            }
            if (buttons[i] == undefined || this.button[buttons[i]] == undefined || (this.button[buttons[i]].opacity == skip && wtype == 0)) {
                continue
            }
            let show = true
            if (wtype > 0 && buttons[i] != "close") {
                show = false
            }
            if (what == "show" && show) {
                if (this.hideButtons == "hide") {
                    this.button[buttons[i]].show()
                }
                this.button[buttons[i]].opacity = 255
            } else {
                if (this.hideButtons == "hide") {
                    this.button[buttons[i]].hide()
                    this.button[buttons[i]].opacity = 0
                } else if (this.hideButtons == "dim") {
                    this.button[buttons[i]].opacity = 100
                } else {
                    this.button[buttons[i]].opacity = 0
                }
            }
        }
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new MyApplet(metadata, orientation, panelHeight, instanceId)
}
