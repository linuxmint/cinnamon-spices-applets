// @ts-check
const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const SignalManager = imports.misc.signalManager;
const Gettext = imports.gettext;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const Cinnamon = imports.gi.Cinnamon;
const Mainloop = imports.mainloop;
const Extension = imports.ui.extension;

const UUID = "globalmenu@Obsidian-Jackal";

let Me = null;
if (typeof Extension.getCurrentExtension === "function")
    Me = Extension.getCurrentExtension();
if (!Me || !Me.imports) {
    let path = imports.ui.appletManager.appletMeta[UUID].path;
    if (imports.searchPath.indexOf(path) < 0)
        imports.searchPath.unshift(path);
    Me = { imports: imports };
}

const menuSource = Me.imports.menuSource;
const menuBuilder = Me.imports.menuBuilder;

Gettext.bindtextdomain(UUID, GLib.build_filenamev([GLib.get_user_data_dir(), "locale"]));

/**
 * @param {string} str
 * @returns {string}
 */
function _(str) {
    let translated = Gettext.dgettext(UUID, str);
    if (translated !== str)
        return translated;
    return Gettext.gettext(str);
}

// Settings-schema strings for xgettext / cinnamon-xlet-makepot.
_("Show application name");
_("Use bold application name");
_("Maximum application name length");
_("characters");

const GTK_PROP_SIGNALS = [
    "notify::gtk-unique-bus-name",
    "notify::gtk-menubar-object-path",
    "notify::gtk-app-menu-object-path",
    "notify::gtk-application-object-path",
    "notify::gtk-window-object-path"
];

// Registrar dbusmenu menus use GetLayout (not AppmenuGLibTranslator): walking
// translator GMenuModels SEGVs under GJS GC. Keep stable model/proxy refs across
// focus changes where possible to avoid teardown churn.
class CinnamonGlobalMenuApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);

        this.metadata = metadata;
        this.orientation = orientation;
        this._menuEntries = [];
        this._currentWindow = null;
        this._currentWindowId = 0;
        this._rebuildTimeout = 0;
        this._focusWait = 0;
        this._currentModel = null;
        this._currentDbusProxy = null;
        this._currentMenuKey = null;
        this._currentActionGroups = {};
        this._modelSig = null;
        this._pendingRebuild = false;
        this._unityPath = null;
        this._unityPathCache = {};
        this._retryTimeout = 0;
        this._retryCount = 0;
        this._rebuilding = false;
        this._rebuildToken = 0;

        this._signals = new SignalManager.SignalManager(null);
        this._modelSignals = new SignalManager.SignalManager(null);
        this._proxySignals = new SignalManager.SignalManager(null);

        this.box = new St.BoxLayout({
            style_class: "globalmenu-box",
            reactive: false
        });
        this.actor.add(this.box, {
            y_align: St.Align.MIDDLE,
            y_fill: false,
            expand: true
        });

        this.appLabel = new St.Label({
            style_class: "applet-label globalmenu-app-label",
            y_align: Clutter.ActorAlign.CENTER
        });
        this.box.add_actor(this.appLabel);

        this.placeholder = new St.Label({
            style_class: "applet-label globalmenu-placeholder",
            text: "",
            y_align: Clutter.ActorAlign.CENTER
        });
        this.box.add_actor(this.placeholder);

        this.menuManager = new PopupMenu.PopupMenuManager(this);

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind("show-app-name", "showAppName", this._onSettingsChanged);
        this.settings.bind("desaturate-app-name", "boldAppName", this._onSettingsChanged);
        this.settings.bind("max-app-name-length", "maxAppNameLength", this._onSettingsChanged);

        this._onSettingsChanged();

        this._signals.connect(global.display, "notify::focus-window", () => {
            this._queueRebuild();
        });
        this._tracker = Cinnamon.WindowTracker.get_default();

        this._focusWait = Mainloop.timeout_add(300, () => {
            this._focusWait = 0;
            this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    _disconnectDbusProxy() {
        this._proxySignals.disconnectAllSignals();
        this._currentDbusProxy = null;
    }

    _watchDbusProxy(proxy) {
        this._disconnectDbusProxy();
        this._currentDbusProxy = proxy;
        if (!proxy)
            return;
        try {
            this._proxySignals.connect(proxy, "g-signal", (signalProxy, sender, signalName, params) => {
                if (signalName === "LayoutUpdated" || signalName === "ItemsPropertiesUpdated")
                    this._queueRebuild();
            });
        } catch (err) {}
    }

    _detachCurrentMenu(reason) {
        try { this._disconnectModelSignals(); } catch (err) {}
        try { this._disconnectDbusProxy(); } catch (err) {}
        try { this._clearMenus(); } catch (err) {}
        this._currentModel = null;
        this._currentDbusProxy = null;
        this._currentMenuKey = null;
        this._modelSig = null;
    }

    _onSettingsChanged() {
        this.appLabel.visible = !!this.showAppName;
        this._rebuild();
    }

    on_orientation_changed(orientation) {
        this.orientation = orientation;
        this._rebuild();
    }

    on_applet_removed_from_panel() {
        this._rebuildToken++;
        this._unbindWindow();
        this._detachCurrentMenu("applet-removed");
        this._signals.disconnectAllSignals();
        this._modelSignals.disconnectAllSignals();
        this._proxySignals.disconnectAllSignals();
        if (this._rebuildTimeout) {
            Mainloop.source_remove(this._rebuildTimeout);
            this._rebuildTimeout = 0;
        }
        if (this._focusWait) {
            Mainloop.source_remove(this._focusWait);
            this._focusWait = 0;
        }
        if (this._retryTimeout) {
            Mainloop.source_remove(this._retryTimeout);
            this._retryTimeout = 0;
        }
        this.settings.finalize();
    }

    _queueRebuild() {
        if (this._rebuildTimeout)
            Mainloop.source_remove(this._rebuildTimeout);
        // Debounce hard: focus/title/items-changed can fire dozens of times/sec;
        // tearing down St/PopupMenu that often is unstable in muffin/cogl.
        this._rebuildTimeout = Mainloop.timeout_add(450, () => {
            this._rebuildTimeout = 0;
            if (this._isAnyMenuOpen()) {
                this._pendingRebuild = true;
                return GLib.SOURCE_REMOVE;
            }
            this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    _isAnyMenuOpen() {
        for (let entryIndex = 0; entryIndex < this._menuEntries.length; entryIndex++) {
            try {
                if (this._menuEntries[entryIndex].menu && this._menuEntries[entryIndex].menu.isOpen)
                    return true;
            } catch (err) {}
        }
        return false;
    }

    _modelSignature(model) {
        if (!model)
            return "";
        try {
            let parts = [];
            let itemCount = model.get_n_items();
            for (let itemIndex = 0; itemIndex < itemCount; itemIndex++) {
                let section = model.get_item_link(itemIndex, Gio.MENU_LINK_SECTION);
                if (section) {
                    parts.push("S:" + this._modelSignature(section));
                    continue;
                }
                let labelVar = model.get_item_attribute_value(
                    itemIndex, Gio.MENU_ATTRIBUTE_LABEL, GLib.VariantType.new("s")
                );
                let label = labelVar ? labelVar.get_string()[0] : "";
                parts.push(label || "#");
            }
            return parts.join("|");
        } catch (err) {
            return "err";
        }
    }

    _unbindWindow() {
        if (this._currentWindow)
            this._signals.disconnect(null, this._currentWindow);
        this._currentWindow = null;
        this._currentWindowId = 0;
        this._unityPath = null;
        this._retryCount = 0;
        if (this._retryTimeout) {
            Mainloop.source_remove(this._retryTimeout);
            this._retryTimeout = 0;
        }
    }

    _resolveForFocus(focus, probe, resolved) {
        let menuKey = probe.menuKey;
        if (menuKey && menuKey === this._currentMenuKey &&
            (this._currentModel || this._currentDbusProxy)) {
            return {
                kind: probe.kind,
                source: probe.source,
                busName: probe.busName,
                objectPath: probe.objectPath,
                model: this._currentModel,
                _dbusProxy: this._currentDbusProxy,
                actionGroups: this._currentActionGroups || {}
            };
        }
        if (this._unityPath && resolved.kind === menuSource.MenuKind.MENUMODEL &&
            resolved.busName && resolved.actionGroups && !resolved.actionGroups["unity"]) {
            try {
                resolved.actionGroups["unity"] = Gio.DBusActionGroup.get(
                    Gio.DBus.session, resolved.busName, this._unityPath
                );
            } catch (err) {}
        }
        return resolved;
    }

    _bindWindow(metaWindow) {
        if (this._currentWindow === metaWindow)
            return;

        this._unbindWindow();
        this._currentWindow = metaWindow;
        this._unityPath = null;
        if (!metaWindow)
            return;

        try {
            if (metaWindow.get_id)
                this._currentWindowId = metaWindow.get_id();
        } catch (err) {
            this._currentWindowId = menuSource.guessXid(metaWindow);
        }

        try {
            let xid = metaWindow.get_xwindow ? metaWindow.get_xwindow() : 0;
            let busName = null;
            try { busName = metaWindow.get_gtk_unique_bus_name(); } catch (err) {}
            let cached = xid ? this._unityPathCache[xid >>> 0] : undefined;
            let applyUnity = (unityPath) => {
                if (this._currentWindow !== metaWindow)
                    return;
                if (!unityPath || !busName)
                    return;
                this._unityPath = unityPath;
                try {
                    this._currentActionGroups = this._currentActionGroups || {};
                    this._currentActionGroups["unity"] = Gio.DBusActionGroup.get(
                        Gio.DBus.session, busName, unityPath
                    );
                    this._insertActionGroups(this._currentActionGroups);
                } catch (err) {}
            };
            if (cached !== undefined) {
                applyUnity(cached);
            } else {
                menuSource.fetchUnityObjectPath(xid, (unityPath) => {
                    if (xid)
                        this._unityPathCache[xid >>> 0] = unityPath;
                    applyUnity(unityPath);
                });
            }
        } catch (err) {}

        for (let signalIndex = 0; signalIndex < GTK_PROP_SIGNALS.length; signalIndex++) {
            try {
                this._signals.connect(metaWindow, GTK_PROP_SIGNALS[signalIndex], () => {
                    this._queueRebuild();
                }, null, true);
            } catch (err) {}
        }

        try {
            this._signals.connect(metaWindow, "unmanaged", () => {
                if (this._currentWindow === metaWindow) {
                    this._unbindWindow();
                    this._detachCurrentMenu("window-unmanaged");
                    this._setAppName("");
                }
            }, null, true);
        } catch (err) {}
    }

    _scheduleRetry() {
        if (this._retryCount >= 8)
            return;
        if (this._retryTimeout)
            return;
        this._retryTimeout = Mainloop.timeout_add(250, () => {
            this._retryTimeout = 0;
            this._retryCount++;
            this._rebuild(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _insertActionGroups(actionGroups) {
        let keys = ["app", "win", "unity", "dbusmenu"];
        for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
            let actionNamespace = keys[keyIndex];
            try {
                this.actor.remove_action_group(actionNamespace);
            } catch (err) {}
            if (actionGroups && actionGroups[actionNamespace]) {
                try {
                    this.actor.insert_action_group(actionNamespace, actionGroups[actionNamespace]);
                } catch (err) {}
            }
        }
        this._currentActionGroups = actionGroups || {};
    }

    _disconnectModelSignals() {
        this._modelSignals.disconnectAllSignals();
        this._currentModel = null;
    }

    _clearMenus() {
        for (let entryIndex = 0; entryIndex < this._menuEntries.length; entryIndex++) {
            try {
                let entry = this._menuEntries[entryIndex];
                if (entry.menu) {
                    try { entry.menu.close(false); } catch (closeErr) {}
                }
                entry.destroy();
            } catch (err) {
            }
        }
        this._menuEntries = [];
    }

    _watchModel(model) {
        if (model && model === this._currentModel && this._modelSignals.isConnected("items-changed", model))
            return;
        this._modelSignals.disconnectAllSignals();
        this._currentModel = model;
        if (!model)
            return;

        this._modelSignals.connect(model, "items-changed", () => {
            this._queueRebuild();
        }, null, true);

        try {
            let itemCount = model.get_n_items();
            for (let itemIndex = 0; itemIndex < itemCount; itemIndex++) {
                let section = model.get_item_link(itemIndex, Gio.MENU_LINK_SECTION);
                if (!section)
                    continue;
                this._modelSignals.connect(section, "items-changed", () => {
                    this._queueRebuild();
                }, null, true);
            }
        } catch (err) {}
    }

    _setAppName(text) {
        if (!this.showAppName) {
            this.appLabel.set_text("");
            return;
        }
        let name = text || "";
        let max = this.maxAppNameLength || 24;
        if (name.length > max)
            name = name.substring(0, max - 1) + "…";
        this.appLabel.set_text(name);
    }

    _isIgnoredWindow(focus) {
        if (!focus)
            return true;
        try {
            let windowType = focus.get_window_type();
            if (windowType === Meta.WindowType.DESKTOP ||
                windowType === Meta.WindowType.DOCK ||
                windowType === Meta.WindowType.TOOLBAR ||
                windowType === Meta.WindowType.MENU ||
                windowType === Meta.WindowType.POPUP_MENU ||
                windowType === Meta.WindowType.DROPDOWN_MENU ||
                windowType === Meta.WindowType.TOOLTIP) {
                return true;
            }
        } catch (err) {}
        return false;
    }

    _rebuild(isRetry) {
        let focus = global.display.get_focus_window();

        if (this._isIgnoredWindow(focus)) {
            if (!this._menuEntries.length)
                this._setAppName("");
            return;
        }

        if (!isRetry)
            this._retryCount = 0;

        if (this._rebuilding)
            return;

        if (this._isAnyMenuOpen()) {
            this._pendingRebuild = true;
            return;
        }

        this._rebuilding = true;
        this._pendingRebuild = false;
        let token = ++this._rebuildToken;

        try {
            let sameWindow = (this._currentWindow === focus);
            this._bindWindow(focus);

            let appName = "";
            try {
                if (focus && this._tracker) {
                    let app = this._tracker.get_window_app(focus);
                    if (app)
                        appName = app.get_name();
                }
                if (!appName && focus)
                    appName = focus.get_title() || "";
            } catch (err) {}
            this._setAppName(appName);

            let probe = menuSource.probeWindowMenu(focus);
            let menuKey = probe.menuKey;

            if (sameWindow && menuKey && menuKey === this._currentMenuKey && this._currentModel &&
                probe.kind !== menuSource.MenuKind.DBUSMENU) {
                let sig = this._modelSignature(this._currentModel);
                if (sig === this._modelSig) {
                    this._rebuilding = false;
                    if (this._pendingRebuild)
                        this._queueRebuild();
                    return;
                }
                this._clearMenus();
                this._modelSig = sig;
                this._watchModel(this._currentModel);
                this._menuEntries = menuBuilder.buildPanelMenus(
                    this.box,
                    this.menuManager,
                    this.orientation,
                    this._currentModel,
                    this._currentActionGroups || {}
                );
                this._armMenuCloseHandler();
                this._rebuilding = false;
                if (this._pendingRebuild)
                    this._queueRebuild();
                return;
            }

            let finish = (resolved) => {
                if (token !== this._rebuildToken) {
                    this._rebuilding = false;
                    return;
                }
                try {
                    this._applyResolved(focus, probe, resolved, menuKey, () => {
                        if (token !== this._rebuildToken)
                            return;
                        this._rebuilding = false;
                        if (this._pendingRebuild)
                            this._queueRebuild();
                    });
                } catch (err) {
                    global.logError("globalmenu rebuild: " + err);
                    this._rebuilding = false;
                    if (this._pendingRebuild)
                        this._queueRebuild();
                }
            };

            if (probe.kind === menuSource.MenuKind.MENUMODEL &&
                sameWindow && menuKey === this._currentMenuKey && this._currentModel) {
                finish({
                    kind: probe.kind,
                    source: probe.source,
                    busName: probe.busName,
                    objectPath: probe.objectPath,
                    model: this._currentModel,
                    _dbusProxy: null,
                    actionGroups: this._currentActionGroups || {}
                });
                return;
            }

            menuSource.resolveWindowMenuAsync(focus, (resolved) => {
                finish(resolved);
            });
        } catch (err) {
            global.logError("globalmenu rebuild: " + err);
            this._rebuilding = false;
            if (this._pendingRebuild)
                this._queueRebuild();
        }
    }

    _applyResolved(focus, probe, rawResolved, menuKey, onDone) {
        let done = typeof onDone === "function" ? onDone : () => {};
        let resolved = this._resolveForFocus(focus, probe, rawResolved);
        this._currentMenuKey = (resolved.busName || "") + "|" +
            (resolved.objectPath || resolved.menubarPath || menuKey || "");
        menuKey = this._currentMenuKey;
        if (!(this._currentModel && resolved.model === this._currentModel))
            this._modelSig = null;

        this._clearMenus();

        if (resolved.kind === menuSource.MenuKind.DBUSMENU) {
            this.placeholder.set_text("");
            this._disconnectModelSignals();
            this._currentModel = null;
            this._insertActionGroups({});
            let proxy = resolved._dbusProxy || this._currentDbusProxy;
            let afterProxy = (menuProxy) => {
                this._watchDbusProxy(menuProxy);
                menuBuilder.buildPanelFromDbusmenu(
                    this.box,
                    this.menuManager,
                    this.orientation,
                    menuProxy,
                    (entries) => {
                        this._menuEntries = entries;
                        this._modelSig = "dm:" + this._menuEntries.length;
                        this._armMenuCloseHandler();
                        if (!this._menuEntries.length)
                            this._scheduleRetry();
                        done();
                    }
                );
            };
            if (proxy) {
                afterProxy(proxy);
                return;
            }
            if (resolved.busName && resolved.objectPath) {
                menuSource.createDbusMenuProxyAsync(resolved.busName, resolved.objectPath, (createdProxy) => {
                    resolved._dbusProxy = createdProxy;
                    afterProxy(createdProxy);
                });
                return;
            }
            this._scheduleRetry();
            done();
            return;
        }

        if (!resolved.model) {
            this.placeholder.set_text("");
            this._disconnectModelSignals();
            this._disconnectDbusProxy();
            this._currentModel = null;
            this._modelSig = null;
            this._insertActionGroups({});
            this._scheduleRetry();
            done();
            return;
        }

        this.placeholder.set_text("");
        this._disconnectDbusProxy();
        this._insertActionGroups(resolved.actionGroups);
        this._watchModel(resolved.model);
        this._modelSig = this._modelSignature(resolved.model);

        this._menuEntries = menuBuilder.buildPanelMenus(
            this.box,
            this.menuManager,
            this.orientation,
            resolved.model,
            resolved.actionGroups || this._currentActionGroups
        );
        this._armMenuCloseHandler();
        done();
    }

    _armMenuCloseHandler() {
        for (let entryIndex = 0; entryIndex < this._menuEntries.length; entryIndex++) {
            let entry = this._menuEntries[entryIndex];
            if (!entry.menu || entry._closeArmed)
                continue;
            entry._closeArmed = true;
            try {
                entry.menu.connect("open-state-changed", (menu, open) => {
                    if (!open && this._pendingRebuild)
                        this._queueRebuild();
                });
            } catch (err) {}
        }
    }
}

/**
 * Cinnamon applet entry point.
 * @param {object} metadata
 * @param {number} orientation
 * @param {number} panelHeight
 * @param {number} instanceId
 * @returns {CinnamonGlobalMenuApplet}
 */
function main(metadata, orientation, panelHeight, instanceId) {
    return new CinnamonGlobalMenuApplet(metadata, orientation, panelHeight, instanceId);
}
