// SPDX-License-Identifier: GPL-2.0-or-later
// Tray Overflow - https://github.com/electricar/tray-overflow
// Copyright (C) 2026 electricar
// Smart Tray is derived from Tray Overflow 2.1 and the Cinnamon tray applets.

const Applet = imports.ui.applet;
const AppletManager = imports.ui.appletManager;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Tooltips = imports.ui.tooltips;
const SignalManager = imports.misc.signalManager;
const Mainloop = imports.mainloop;
const Cinnamon = imports.gi.Cinnamon;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Gdk = imports.gi.Gdk;
const Gtk = imports.gi.Gtk;
const XApp = imports.gi.XApp;
const Meta = imports.gi.Meta;

const HORIZONTAL_STYLE = "padding-left: 2px; padding-right: 2px; padding-top: 0; padding-bottom: 0";
const VERTICAL_STYLE = "padding-left: 0; padding-right: 0; padding-top: 2px; padding-bottom: 2px";

// Icons for the panel button (first one the icon theme has is used).
const BUTTON_ICONS = {
    dots: ["view-more-symbolic", "view-more-horizontal-symbolic", "open-menu-symbolic"],
    grid: ["view-app-grid-symbolic", "view-grid-symbolic", "view-app-grid"]
};

// How long an icon may stay unidentified before it is shown under its name.
const SETTLE_TIMEOUT_MS = 3000;
const PLACEMENT_KEYS = ["hidden-list", "shown-list", "icon-order"];

// Use the native importer on 6.8. The 6.6 loader injects its own local
// resolver and clears its cache on reload. imports.applets keeps stale code.
const Me = imports.ui.extension.getCurrentExtension?.();
const loadModule = Me ? name => Me.imports[name] : require;
const {AppNames, isPending, prettyName, isProgramId, isUnstableName, nativeId, sortableName,
       buildTrayProgramMap, legacyName, isBattleNet} = loadModule("identity");
const {RecorderIcon, TrayIcon, LegacyIcon, enableKeyboard, isPlainKey} = loadModule("icons");
const {TrayPopup} = loadModule("popup");
const {TrayDrag} = loadModule("drag");

class SmartTrayApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this.uuid = metadata.uuid;
        this.orientation = orientation;
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this.actor.remove_style_class_name("applet-box");
        this.actor.set_important(true);

        this.settings = new Settings.AppletSettings(this, this.uuid, instanceId);
        this.settings.bind("hide-new-icons", "hideNewIcons", null);
        this.settings.bind("icon-color-mode", "iconColorMode", () => {
            for (let entry of Object.values(this.entries)) entry.icon?.updateColors();
        });
        this.settings.bind("columns", "columns", () => this.popup.layout());
        this.settings.bind("overflow-icon-size", "overflowIconSize", () => this._refreshIcons());
        this.settings.bind("debug-log", "debugLog", null);
        this.settings.bind("button-icon", "buttonIcon", () => this._setChevronIcon());
        this.settings.bind("use-custom-icon", "useCustomIcon", () => this._setChevronIcon());
        this.settings.bind("button-custom-icon", "buttonCustomIcon", () => this._setChevronIcon());
        this.settings.bind("show-count", "showCount", () => this.popup.layout());
        this.settings.bind("open-on-hover", "openOnHover", () => this._onOpenOnHoverChanged());
        this.settings.bind("hover-delay", "hoverDelay", null);
        this.settings.bind("close-delay", "closeDelay", null);

        this._appNames = new AppNames();
        this.entries = Object.create(null);
        this._legacy = new Map();
        this._nextKey = 0;
        this._handoff = null;
        this._removed = false;
        this._cancel = new Gio.Cancellable();

        this.signals = new SignalManager.SignalManager(null);

        // Cinnamon recreates generic arrays on every profile reload. Compare
        // their contents and apply all changes once, after the last key.
        let placementChanged = false;
        for (let key of PLACEMENT_KEYS) {
            this.signals.connect(this.settings, "changed::" + key, (_, name, before, after) => {
                if (JSON.stringify(before) !== JSON.stringify(after)) placementChanged = true;
            });
        }
        this.signals.connect(this.settings, "settings-changed", () => {
            if (!placementChanged) return;
            placementChanged = false;
            this._placeAll({rememberOrder: false});
        });

        // Panel: [^] [visible icons ...] [recording indicator]
        let vertical = orientation == St.Side.LEFT || orientation == St.Side.RIGHT;
        this.manager_container = new St.BoxLayout({ vertical: vertical, style: vertical ? VERTICAL_STYLE : HORIZONTAL_STYLE });
        this.manager_container.add_style_class_name("smart-tray-panel");
        global.focus_manager.add_group(this.manager_container);
        this.actor.add_actor(this.manager_container);

        // The panel button: icon, plus optionally the number of hidden icons.
        this._chevronIcon = new St.Icon({ icon_type: St.IconType.SYMBOLIC });
        this._chevronCount = new St.Label({ style_class: "applet-label", y_align: Clutter.ActorAlign.CENTER, visible: false });
        this._chevron = new St.BoxLayout({ style_class: "applet-box", reactive: true, track_hover: true });
        enableKeyboard(this._chevron, this, () => this.menu.toggle());
        this._chevron.add_actor(this._chevronIcon);
        this._chevron.add_actor(this._chevronCount);
        this._chevron.connect("enter-event", () => this._onChevronEnter());
        this._chevron.connect("leave-event", () => this._cancelHoverOpen());
        this._chevronTooltip = new Tooltips.Tooltip(this._chevron, "");
        this.manager_container.add_actor(this._chevron);
        this._setChevronIcon();

        this._recorder = Main.screenRecorder ? new RecorderIcon(this) : null;
        if (this._recorder) this.manager_container.add_actor(this._recorder.actor);

        this.drag = new TrayDrag(this);
        this.popup = new TrayPopup(this);
        this.menu = this.popup.menu;
        this.menuManager = this.popup.manager;

        this.monitor = new XApp.StatusIconMonitor();
        this.signals.connect(this.monitor, "icon-added", (m, proxy) => this._onIconAdded(proxy));
        this.signals.connect(this.monitor, "icon-removed", (m, proxy) => this._onIconRemoved(proxy));

        this.signals.connect(Gtk.IconTheme.get_default(), "changed", () => this._refreshIcons());
        this.signals.connect(global.settings, "changed::panel-edit-mode", () => this._onPanelEditModeChanged());
        // Icons other applets display themselves (e.g. the network applet's).
        this.signals.connect(Main.systrayManager, "changed", () => this._placeAll());
        // Listen to the panel directly: the applet holds symbolic and full-colour icons.
        this.signals.connect(this.panel, "icon-size-changed", () => this._refreshIcons());
        this.signals.connect(global, "scale-changed", () => this._onScaleChanged());
        try {
            this.signals.connect(Cinnamon.AppSystem.get_default(), "installed-changed", () => {
                this._appNames.invalidate();
                for (let entry of Object.values(this.entries)) this._updateIconName(entry);
                this.popup.refresh();
            });
        } catch (e) { /* ignore */ }
    }

    _displayName(id) {
        if (id.startsWith("xembed:")) {
            let role = prettyName(id);
            let entry = Object.values(this.entries).find(e => e.id === id);
            return entry?.name || this._appNames.lookup(role) || legacyName(role, "") || role;
        }
        return this._appNames.lookup(id) || prettyName(id);
    }

    _updateIconName(entry) {
        if (!entry.icon) return;
        let native = entry.proxy?.name?.trim();
        let name = isUnstableName(native) ? entry.name : prettyName(native);
        entry.icon.actor.accessible_name = name?.trim() || this._displayName(entry.id).trim() || prettyName("untitled");
    }

    _log(msg) {
        if (this.debugLog) global.log("Smart Tray: " + msg);
    }

    /* ---------- settings ---------- */

    _getList(key) {
        let v = this.settings.getValue(key);
        return Array.isArray(v) ? v.filter(id => typeof id === "string" && id) : [];
    }

    // Do not store preferences under a shared placeholder for unrelated apps.
    _isHidden(id) {
        if (isPending(id)) {
            let entry = Object.values(this.entries).find(e => e.id === id);
            return entry?.pendingHidden ?? !this._getList("shown-list").includes("untitled");
        }
        return this._getList("hidden-list").includes(id);
    }

    _hasSettings(id) {
        return this._getList("hidden-list").includes(id) ||
               this._getList("shown-list").includes(id);
    }

    _setHidden(id, hidden) {
        if (isPending(id)) {
            let entry = Object.values(this.entries).find(e => e.id === id);
            if (entry) entry.pendingHidden = hidden;
            this._placeAll();
            return;
        }
        let hiddenList = this._getList("hidden-list").filter(n => n !== id);
        let shownList = this._getList("shown-list").filter(n => n !== id);
        if (hidden) hiddenList.push(id);
        else shownList.push(id);
        this.settings.setValue("hidden-list", hiddenList);
        this.settings.setValue("shown-list", shownList);

        this._placeAll();
    }

    _forgetIds(ids) {
        if (!ids.length) return;
        // Cinnamon 6.6 saves the whole profile synchronously on every setValue.
        let forgotten = new Set(ids);
        for (let key of PLACEMENT_KEYS) {
            let list = this._getList(key);
            let kept = list.filter(id => !forgotten.has(id));
            if (kept.length !== list.length) this.settings.setValue(key, kept);
        }
    }

    // Copy placement when switching from a temporary id to a stable one.
    _mergeInto(from, to) {
        let hidden = this._getList("hidden-list");
        let shown = this._getList("shown-list");

        if (hidden.includes(to) || shown.includes(to)) return;
        if (hidden.includes(from)) this.settings.setValue("hidden-list", [...hidden, to]);
        else if (shown.includes(from)) this.settings.setValue("shown-list", [...shown, to]);
    }

    on_show_all_clicked() {
        this.setAllHidden(false);
    }

    setAllHidden(hidden) {
        let all = this.popup.apps().map(app => app.id).filter(id => !isPending(id));
        for (let entry of Object.values(this.entries)) {
            if (isPending(entry.id)) entry.pendingHidden = hidden;
        }
        this.settings.setValue("hidden-list", hidden ? all : []);
        this.settings.setValue("shown-list", hidden ? [] : all);
        this._placeAll();
    }

    /* ---------- icons coming and going ---------- */

    // Cinnamon owns these actors. Like systray@cinnamon.org, detach them
    // before redisplay and let the dispatcher manage the X11 selection.
    on_applet_added_to_panel() {
        // Check instances after Cinnamon has updated the panels and applets.
        // A newly enabled applet can also finish loading asynchronously.
        let sync = () => this._syncTrays();
        this.signals.connect_after(global.settings, "changed::enabled-applets", sync);
        this.signals.connect_after(global.settings, "changed::panels-enabled", sync);
        this.signals.connect(Main.layoutManager, "monitors-changed", sync);
        this.signals.connect(imports.ui.extension.Type.APPLET, "extension-loaded", sync);
        this.signals.connect(imports.ui.extension.Type.APPLET, "extension-unloaded", sync);
        sync();
    }

    _clearLegacy() {
        for (let entry of this._legacy.values()) {
            this._destroyEntry(entry);
            delete this.entries[entry.key];
        }
        this._legacy.clear();
        this._afterPlacementChange();
    }

    _syncTrays() {
        if (this._removed) return;
        // Cinnamon keeps definitions for panels on disconnected monitors.
        let running = uuid => AppletManager.getRunningInstancesForUuid(uuid).length > 0;
        let stock = running("systray@cinnamon.org");
        let other = running("xapp-status@cinnamon.org") || running("tray-overflow@electricar");
        this.popup.notice.visible = other || stock;
        if (this._otherXApp !== other) {
            this._otherXApp = other;
            if (this._recorder) this._recorder.actor.visible = !other && Main.screenRecorder.recording;
            this._placeAll();
        }

        // A Cinnamon.TrayIcon can only have one parent. Leave it with
        // System Tray until that applet is removed.
        if (Meta.is_wayland_compositor() || !Main.statusIconDispatcher) return;
        if (stock && this.dispatcher) {
            this.signals.disconnect(null, this.dispatcher);
            this.dispatcher = null;
            this._clearLegacy();
        }
        if (stock || this.dispatcher) return;
        this.dispatcher = Main.statusIconDispatcher;
        this.signals.connect(this.dispatcher, "status-icon-added", (_, icon, role) => {
            if (this._legacy.has(icon)) return;
            let key = "legacy-" + this._nextKey++;
            let entry = {key, role, legacy: icon, name: legacyName(role, icon.title)};
            this.entries[key] = entry;
            this._legacy.set(icon, entry);
            let unknown = role === "unknown" || isUnstableName(role);
            this._settle(entry, unknown ? ":pending-" + key : "xembed:" + role);
            if (role.startsWith("steam_app_")) {
                entry.lookup = new Gio.Cancellable();
                isBattleNet(role, entry.lookup).then(found => {
                    if (!found || this._removed || this._legacy.get(icon) !== entry) return;
                    entry.name = "Battle.net";
                    this._updateIconName(entry);
                    this.popup.refresh();
                }).catch(() => this._log("Steam lookup failed"));
            }
        });
        this.signals.connect(this.dispatcher, "status-icon-removed", (_, icon) => {
            let entry = this._legacy.get(icon);
            if (!entry) return;
            this._destroyEntry(entry);
            this._legacy.delete(icon);
            delete this.entries[entry.key];
            this._afterPlacementChange();
        });
        this.signals.connect(this.dispatcher, "before-redisplay", () => {
            // A cached System Tray may be added before our settings callback.
            this._syncTrays();
            if (this.dispatcher) this._clearLegacy();
        });
        // The dispatcher often still owns the tray after the stock applet
        // is removed. Starting it twice loses already-running X11 icons.
        // Match the X screen used by Cinnamon's NaTrayManager, not a monitor index.
        let selection = "_NET_SYSTEM_TRAY_S" + imports.gi.GdkX11.x11_get_default_screen();
        let owner = Gdk.selection_owner_get(Gdk.Atom.intern(selection, false));
        if (owner && owner.get_window_type() !== Gdk.WindowType.FOREIGN) {
            this.dispatcher.redisplay();
        } else {
            this.dispatcher.start(this.actor.get_parent().get_parent());
        }
        // The stock applet consumes this flag on addition to reuse Cinnamon's
        // live manager. Its callback may run first on the next panel change.
        global.trayReloading = true;
        this._orientTray();
    }

    _orientTray() {
        if (this.dispatcher) this.dispatcher.set_tray_orientation(this.manager_container.vertical
            ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL);
    }

    _key(proxy) {
        return proxy.get_name() + proxy.get_object_path();
    }

    _onIconAdded(proxy) {
        let key = this._key(proxy);
        if (this.entries[key]) return;

        let entry = {
            key: key,
            proxy: proxy,
            role: "",          // the name the icon has right now (lower case)
            id: null,          // the id settings are stored under, once known
            progId: null,      // program id, kept through any later renames
            settled: false,
            idSeq: 0,
            icon: null,
            settleTimer: 0,
            propsId: 0
        };
        this.entries[key] = entry;

        entry.propsId = proxy.connect("g-properties-changed", (p, changed) => {
            let props = changed.deep_unpack();
            if ("Name" in props) this._identify(entry);
            if ("IconName" in props && this.popup.editor.visible) this.popup.refresh();
            if ("Visible" in props) this._layoutGridLater();
        });

        this._log("XApp icon added");
        this._identify(entry);
    }

    _onIconRemoved(proxy) {
        let entry = this.entries[this._key(proxy)];
        if (!entry) return;

        this._log("XApp icon removed");
        this._destroyEntry(entry);
        delete this.entries[entry.key];
        this._afterPlacementChange();
    }

    _destroyEntry(entry) {
        entry.lookup?.cancel();
        if (this._handoff?.entry === entry) this.closeOverflow();
        if (entry.settleTimer) {
            Mainloop.source_remove(entry.settleTimer);
            entry.settleTimer = 0;
        }
        if (entry.propsId) {
            entry.proxy.disconnect(entry.propsId);
            entry.propsId = 0;
        }
        if (entry.icon) {
            if (this.drag.entry === entry) this.drag.cancel();
            entry.icon.destroy();
            entry.icon = null;
        }
    }

    /* ---------- identifying icons ----------
     * An icon is only shown once we know which app it belongs to (usually a
     * few milliseconds); until then it is invisible, so nothing flashes in
     * the panel while apps start. */

    _identify(entry) {
        entry.role = (entry.proxy.name || "").toLowerCase();
        // A dedicated panel applet may claim or release an icon when its
        // name changes, even when its saved program ID stays the same.
        if (this._shouldDisplay(entry) !== !!entry.icon) {
            this._place(entry);
            this._afterPlacementChange();
        } else {
            this._updateIconName(entry);
        }

        if (entry.progId) return;

        entry.nativeId = nativeId(entry.role);
        entry.idSeq++;
        entry.waitingForMap = false;

        if (!entry.settled && !entry.settleTimer) {
            entry.settleTimer = Mainloop.timeout_add(SETTLE_TIMEOUT_MS, () => {
                entry.settleTimer = 0;
                if (!entry.settled) this._settle(entry, entry.nativeId || ":pending-" + this._nextKey++);
                return GLib.SOURCE_REMOVE;
            });
        }

        if (!entry.role) return;
        entry.waitingForMap = true;
        this._scheduleResolve();
    }

    _scheduleResolve() {
        if (this._resolveId) return;
        this._resolveId = Mainloop.timeout_add(250, () => {
            this._resolveId = 0;
            this._resolveFromTrayService().catch(() => this._log("Icon lookup failed"));
            return GLib.SOURCE_REMOVE;
        });
    }

    async _resolveFromTrayService() {
        let waiting = Object.values(this.entries).filter(e => e.waitingForMap)
            .map(entry => ({entry, seq: entry.idSeq, name: sortableName(entry.proxy.name)}));
        if (!waiting.length) return;
        for (let {entry} of waiting) entry.waitingForMap = false;
        let map = await buildTrayProgramMap(new Set(waiting.map(w => w.name)), this._cancel);
        if (this._removed) return;

        for (let {entry, seq, name} of waiting) {
            if (this.entries[entry.key] !== entry || seq !== entry.idSeq) continue;
            // Keep the first stable native name across status/title changes.
            // A later verified program ID can still replace it.
            let program = map.get(name);
            if (program) this._settle(entry, program);
            else if ((!entry.id || isPending(entry.id)) && entry.nativeId)
                this._settle(entry, entry.nativeId);
        }
    }

    _settle(entry, id) {
        if (entry.settleTimer) {
            Mainloop.source_remove(entry.settleTimer);
            entry.settleTimer = 0;
        }
        if (isProgramId(id)) entry.progId = id;

        let oldId = entry.id;
        if (oldId !== id) {
            this._log(entry.legacy ? "XEmbed icon identified" : "XApp icon identified");
            this._adoptId(entry, oldId, id);
        }
        entry.settled = true;

        // Check for a saved slot after ID migration and before _place adds one.
        let hideNew = this.hideNewIcons && !this._getList("icon-order").includes(id);
        if (!isPending(id) && !this._hasSettings(id) && (entry.pendingHidden !== undefined || hideNew)) {
            let key = entry.pendingHidden === false ? "shown-list" : "hidden-list";
            this.settings.setValue(key, [...this._getList(key), id]);
        }

        this._place(entry);
        this._afterPlacementChange();
    }

    /* Give an icon its final id. Settings saved under the previous id, or
     * under other names the same app had before (older versions stored
     * names that apps change while running), are folded into it. */
    _adoptId(entry, oldId, newId) {
        let inUse = new Set(Object.values(this.entries).filter(e => e !== entry && e.id).map(e => e.id));
        let leftovers = [];
        let order = this._getList("icon-order");

        if (isProgramId(newId)) {
            let labels = new Set([prettyName(newId)]);
            if (entry.nativeId) labels.add(prettyName(entry.nativeId));
            let known = new Set([...this._getList("hidden-list"), ...this._getList("shown-list"), ...order]);
            leftovers = Array.from(known).filter(id =>
                id !== newId && id !== oldId && !isPending(id) && !isProgramId(id) && !id.startsWith("xembed:") &&
                !inUse.has(id) && labels.has(prettyName(id)));
        }

        // Keep the slot when a native icon acquires its permanent program id.
        if (!isPending(newId) && !order.includes(newId)) {
            let index = order.findIndex(id => !isPending(id) && !inUse.has(id) &&
                (id === oldId || leftovers.includes(id)));
            if (index !== -1) {
                order[index] = newId;
                this.settings.setValue("icon-order", order);
            }
        }

        // An existing program preference wins over a temporary name.
        if (oldId && !isPending(oldId) && !inUse.has(oldId)) leftovers.unshift(oldId);
        for (let id of leftovers) this._mergeInto(id, newId);
        this._forgetIds(leftovers);

        entry.id = newId;
        if (leftovers.length) this._log("Merged previous icon preferences");
    }

    /* ---------- placing icons: panel, overflow, or nowhere ---------- */

    _ignoredByOtherApplet(entry) {
        try {
            return Main.systrayManager.getRoles().indexOf(entry.role) != -1;
        } catch (e) {
            return false;
        }
    }

    _shouldDisplay(entry) {
        return entry.settled && (entry.legacy || !this._otherXApp) && !this._ignoredByOtherApplet(entry);
    }

    _place(entry, {rememberOrder = true} = {}) {
        if (!this._shouldDisplay(entry)) {
            if (entry.icon) {
                if (this._handoff?.entry === entry) this.closeOverflow();
                if (this.drag.entry === entry) this.drag.cancel();
                entry.icon.destroy();
                entry.icon = null;
            }
            return;
        }

        let where = this._isHidden(entry.id) ? "overflow" : "panel";
        if (rememberOrder && !isPending(entry.id)) {
            let order = this._getList("icon-order");
            if (!order.includes(entry.id)) this.settings.setValue("icon-order", [entry.id, ...order]);
        }
        if (!entry.icon) entry.icon = entry.legacy ? new LegacyIcon(this, entry) : new TrayIcon(this, entry);
        this._updateIconName(entry);
        let actor = entry.icon.actor;
        let target = where === "panel" ? this.manager_container : this.popup.grid;
        let parent = actor.get_parent();
        if (parent !== target) {
            if (this.drag.entry === entry) this.drag.cancel();
            if (parent) parent.remove_child(actor);
            entry.icon.setOverflow(where === "overflow");
            if (where === "panel") this.manager_container.add_actor(actor);
            // The popup grid attaches the hidden icons.
        }
    }

    _placeAll(options) {
        for (let entry of Object.values(this.entries)) this._place(entry, options);
        this._afterPlacementChange();
    }

    _afterPlacementChange() {
        this._sortPanel();
        this.popup.layout();
        this.popup.refresh();
    }

    moveIcon(entry, hidden, at) {
        let id = entry.id;
        if (id === at) return;
        if (isPending(id) || isPending(at)) {
            if (entry.icon.inOverflow !== hidden) this._setHidden(id, hidden);
            return;
        }
        let order = this._getList("icon-order");
        if (entry.icon.inOverflow === hidden) {
            if (!at) return;
            // Swap exactly two slots, even if other apps are currently closed.
            if (!order.includes(id)) order.push(id);
            if (!order.includes(at)) order.push(at);
            let from = order.indexOf(id), to = order.indexOf(at);
            [order[from], order[to]] = [at, id];
            this.settings.setValue("icon-order", order);
            this._afterPlacementChange();
        } else {
            // Crossing between the panel and popup moves just the dragged app.
            order = order.filter(key => key !== id);
            order.splice(Math.max(0, order.indexOf(at)), 0, id);
            this.settings.setValue("icon-order", order);
            this._setHidden(id, hidden);
        }
    }

    ordered(hidden) {
        let ranks = new Map(this._getList("icon-order").map((id, i) => [id, i]));
        let rank = id => ranks.get(id) ?? ranks.size;
        return Object.values(this.entries)
            .filter(e => e.icon && e.icon.inOverflow === hidden)
            .sort((a, b) => rank(a.id) - rank(b.id) ||
                GLib.utf8_collate(this._displayName(a.id).toLowerCase(), this._displayName(b.id).toLowerCase()));
    }

    _sortPanel() {
        let inPanel = this.ordered(false);

        this.manager_container.set_child_at_index(this._chevron, 0);
        let i = 1;
        for (let e of inPanel) this.manager_container.set_child_at_index(e.icon.actor, i++);
        if (this._recorder) this.manager_container.set_child_at_index(this._recorder.actor, -1);
    }

    _layoutGridLater() {
        if (this._layoutId) return;
        this._layoutId = Mainloop.idle_add(() => {
            this._layoutId = 0;
            this.popup.layout();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refreshIcons() {
        for (let entry of Object.values(this.entries)) {
            if (entry.icon) entry.icon.refresh();
        }
        if (this._recorder) this._recorder.refresh();
        this._setChevronIcon();
        this.popup.layout();
    }

    _setChevronIcon() {
        let icon = this._chevronIcon;
        let style = this.buttonIcon || "arrow";
        let custom = (this.buttonCustomIcon || "").trim();

        if (this.useCustomIcon && custom) {
            let type = custom.match(/symbolic/) ? St.IconType.SYMBOLIC : St.IconType.FULLCOLOR;
            icon.icon_type = type;
            icon.gicon = custom.includes("/")
                ? new Gio.FileIcon({ file: Gio.File.new_for_path(custom) })
                : new Gio.ThemedIcon({ name: custom });
            icon.icon_size = this.getPanelIconSize(type);
            return;
        }

        icon.icon_type = St.IconType.SYMBOLIC;
        icon.icon_size = this.getPanelIconSize(St.IconType.SYMBOLIC);

        if (BUTTON_ICONS[style]) {
            icon.gicon = Gio.ThemedIcon.new_from_names(BUTTON_ICONS[style]);
            return;
        }

        // Arrow pointing to where the popup opens.
        let name = "pan-up-symbolic";
        switch (this.orientation) {
            case St.Side.TOP: name = "pan-down-symbolic"; break;
            case St.Side.LEFT: name = "pan-end-symbolic"; break;
            case St.Side.RIGHT: name = "pan-start-symbolic"; break;
        }
        icon.icon_name = name;
    }

    /* ---------- popup input ---------- */

    // Cinnamon calls this filter only while a menu has the grab.
    menuEventFilter(event) {
        if (!this.menu.isOpen) return false;
        let panel = this.manager_container;
        if (event.type() === Clutter.EventType.BUTTON_PRESS) {
            // Pinned icons are in the menu's focus scope, but clicking one should
            // still dismiss the popup without activating the app.
            let source = event.get_source();
            if (!panel.contains(source) || this._chevron.contains(source)) return false;
            this.closeOverflow();
            return true;
        }
        if (event.type() !== Clutter.EventType.KEY_PRESS || this.drag.active || !isPlainKey(event)) return false;
        let onPanel = panel.contains(event.get_source());
        if (onPanel && event.get_key_symbol() === Clutter.KEY_Escape) {
            this.closeOverflow();
            return true;
        }
        if (event.get_key_symbol() !== Clutter.KEY_F6) return false;
        if (onPanel) this.menu.actor.navigate_focus(null, Gtk.DirectionType.TAB_FORWARD, false);
        else panel.navigate_focus(this._chevron, Gtk.DirectionType.TAB_FORWARD, true);
        return true;
    }

    _onChevronEnter() {
        if (this.drag.active || !this.openOnHover || this.menu.isOpen || global.settings.get_boolean("panel-edit-mode")) return;
        this._cancelHoverOpen();
        this._hoverId = Mainloop.timeout_add(Math.max(1, this.hoverDelay || 0), () => {
            this._hoverId = 0;
            if (!this.drag.active && this._chevron.hover && !this.menu.isOpen) this.menu.open(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHoverOpen() {
        if (this._hoverId) {
            Mainloop.source_remove(this._hoverId);
            this._hoverId = 0;
        }
    }

    _onOpenOnHoverChanged() {
        this._cancelHoverOpen();
        if (this.openOnHover && this.menu.isOpen) this._startLeaveWatch();
        else this._stopLeaveWatch();
    }

    // While the popup is open in hover mode, close it once the pointer has
    // been outside the popup and the button for a moment - but never while
    // an app's menu (opened from the popup) is showing.
    _startLeaveWatch() {
        this._stopLeaveWatch();
        let outsideSince = 0;
        this._leaveId = Mainloop.timeout_add(150, () => {
            if (!this.menu.isOpen || !this.openOnHover) {
                this._leaveId = 0;
                return GLib.SOURCE_REMOVE;
            }
            let focus = global.stage.key_focus;
            if (this._handoff || this.drag.active || (focus && focus !== this.menu.actor &&
                (this.menu.actor.contains(focus) || this.manager_container.contains(focus)))) {
                outsideSince = 0;
                return GLib.SOURCE_CONTINUE;
            }

            let [px, py] = global.get_pointer();
            let inside = this._pointerInsidePopup(px, py) || this._pointerInside(this._chevron, px, py);
            let now = GLib.get_monotonic_time();

            if (inside) {
                outsideSince = 0;
            } else if (!outsideSince) {
                outsideSince = now;
            } else if (now - outsideSince > Math.max(100, this.closeDelay || 500) * 1000) {
                this._leaveId = 0;
                this.closeOverflow();
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopLeaveWatch() {
        if (this._leaveId) {
            Mainloop.source_remove(this._leaveId);
            this._leaveId = 0;
        }
    }

    _onScaleChanged() {
        if (this._scaleId) Mainloop.source_remove(this._scaleId);
        this._scaleId = Mainloop.timeout_add(1500, () => {
            this._scaleId = 0;
            this._refreshIcons();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onPanelEditModeChanged() {
        let reactive = !global.settings.get_boolean("panel-edit-mode");
        this._chevron.can_focus = reactive;
        if (!reactive) {
            this.drag.cancel();
            this._cancelHoverOpen();
            this.closeOverflow();
        }
        for (let entry of Object.values(this.entries)) {
            if (entry.icon) entry.icon.actor.can_focus = entry.icon.actor.reactive = reactive;
        }
    }

    /* ---------- the popup stays open while an app's menu is shown ----------
     * The popup holds the pointer while it's open, and an app can only show
     * its menu once we let go. So on click we release the grab but keep the
     * popup visible, then watch the app's menu:
     *  - no menu within 700 ms -> it was an "open the app" click: close
     *  - menu closed with the pointer still over the popup and no new
     *    window focused (Esc, or a click back into the popup) -> grab again
     *  - menu closed otherwise (item chosen, clicked elsewhere) -> close */

    closeOverflow() {
        this._endHandOff();
        this.menu.close(false);
    }

    handOff(entry) {
        this._endHandOff();
        let proxy = entry.proxy;

        let mgr = this.menuManager;
        if (!this.menu.isOpen || typeof mgr._ungrab !== "function" || typeof mgr._grab !== "function") {
            this.closeOverflow();
            return;
        }
        try {
            mgr._ungrab();
        } catch (e) {
            this.closeOverflow();
            return;
        }

        let h = {
            entry, proxy,
            menuSeen: false,
            focusAtMenu: null,
            menuWindows: new Set(),
            sigs: new SignalManager.SignalManager(null),
            noMenuTimer: 0,
            doneTimer: 0,
            maxTimer: 0
        };
        this._handoff = h;

        const MENU_TYPES = [Meta.WindowType.DROPDOWN_MENU, Meta.WindowType.POPUP_MENU, Meta.WindowType.MENU];
        let sawMenu = () => {
            if (!h.menuSeen) {
                h.menuSeen = true;
                h.focusAtMenu = global.display.focus_window;
            }
        };

        // Any app menu shows up as a popup window ...
        h.sigs.connect(global.display, "window-created", (display, win) => {
            if (!MENU_TYPES.includes(win.get_window_type())) return;
            sawMenu();
            h.menuWindows.add(win);
            h.sigs.connect(win, "unmanaged", () => {
                h.menuWindows.delete(win);
                this._checkHandOffDone();
            });
        });
        // ... and XApp icons also report it as a property.
        if (proxy) h.sigs.connect(proxy, "g-properties-changed", () => {
            if (proxy.primary_menu_is_open || proxy.secondary_menu_is_open) sawMenu();
            this._checkHandOffDone();
        });
        h.sigs.connect(this.menu, "open-state-changed", (m, open) => {
            if (!open) this._endHandOff();
        });

        h.noMenuTimer = Mainloop.timeout_add(700, () => {
            h.noMenuTimer = 0;
            if (this._handoff === h && !h.menuSeen) this.closeOverflow();
            return GLib.SOURCE_REMOVE;
        });
        h.maxTimer = Mainloop.timeout_add_seconds(120, () => {
            h.maxTimer = 0;
            if (this._handoff === h) this.closeOverflow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _handOffMenuOpen(h) {
        let propOpen = false;
        try {
            propOpen = h.proxy && (h.proxy.primary_menu_is_open || h.proxy.secondary_menu_is_open);
        } catch (e) { /* icon gone */ }
        return h.menuWindows.size > 0 || propOpen;
    }

    _checkHandOffDone() {
        let h = this._handoff;
        if (!h || !h.menuSeen || h.doneTimer || this._handOffMenuOpen(h)) return;

        // The window and the property don't change in a fixed order.
        h.doneTimer = Mainloop.timeout_add(150, () => {
            h.doneTimer = 0;
            if (this._handoff !== h || this._handOffMenuOpen(h)) return GLib.SOURCE_REMOVE;

            let fw = global.display.focus_window;
            let focusChanged = fw && fw !== h.focusAtMenu;
            let [px, py] = global.get_pointer();
            let inside = this._pointerInsidePopup(px, py);

            this._endHandOff();
            if (focusChanged || !inside) this.closeOverflow();
            else this._regrab();
            return GLib.SOURCE_REMOVE;
        });
    }

    _pointerInsidePopup(px, py) {
        return this._pointerInside(this.menu.actor, px, py);
    }

    _pointerInside(actor, px, py) {
        if (!actor || !actor.visible) return false;
        let [ax, ay] = actor.get_transformed_position();
        let [aw, ah] = actor.get_transformed_size();
        return px >= ax && px <= ax + aw && py >= ay && py <= ay + ah;
    }

    _regrab() {
        let mgr = this.menuManager;
        if (!this.menu.isOpen) return;
        try {
            if (!mgr.grabbed) mgr._grab();
            if (mgr.grabbed) this.menu.actor.grab_key_focus();
            else this.menu.close(false);
        } catch (e) {
            this.menu.close(false);
        }
    }

    _endHandOff() {
        let h = this._handoff;
        if (!h) return;
        this._handoff = null;
        for (let t of ["noMenuTimer", "doneTimer", "maxTimer"]) {
            if (h[t]) {
                Mainloop.source_remove(h[t]);
                h[t] = 0;
            }
        }
        h.sigs.disconnectAllSignals();
        h.menuWindows.clear();
    }

    /* ---------- lifecycle ---------- */

    on_applet_clicked() {
        this.menu.toggle();
    }

    on_orientation_changed(orientation) {
        this.orientation = orientation;
        let vertical = orientation == St.Side.LEFT || orientation == St.Side.RIGHT;
        this.manager_container.vertical = vertical;
        this._orientTray();
        this.manager_container.style = vertical ? VERTICAL_STYLE : HORIZONTAL_STYLE;
        if (this.menu.setOrientation) this.menu.setOrientation(orientation);
        this._refreshIcons();
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        global.focus_manager.remove_group(this.manager_container);
        this._cancel.cancel();
        this.drag.cancel();
        this.closeOverflow();
        this._cancelHoverOpen();
        this._stopLeaveWatch();
        this._endHandOff();
        this.signals.disconnectAllSignals();

        for (let id of [this._resolveId, this._layoutId, this._scaleId]) {
            if (id) Mainloop.source_remove(id);
        }
        this._resolveId = this._layoutId = this._scaleId = 0;

        for (let entry of Object.values(this.entries)) this._destroyEntry(entry);
        this._legacy.clear();
        this.entries = {};

        if (this._recorder) {
            this._recorder.destroy();
            this._recorder = null;
        }
        this.popup.destroy();
        this._chevronTooltip.destroy();
        this.monitor = null;
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new SmartTrayApplet(metadata, orientation, panelHeight, instanceId);
}
