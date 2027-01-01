// @ts-check
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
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

function _variantToString(variant) {
    if (!variant)
        return null;
    try {
        return variant.get_string()[0];
    } catch (err) {
        try {
            return variant.unpack();
        } catch (innerErr) {
            return null;
        }
    }
}

function _getAttr(model, index, name, typeStr) {
    try {
        let attributeValue = model.get_item_attribute_value(index, name, GLib.VariantType.new(typeStr));
        return attributeValue;
    } catch (err) {
        return null;
    }
}

function _activateAction(actionName, targetVariant, actionGroups) {
    if (!actionName)
        return;
    let dot = actionName.indexOf(".");
    if (dot < 0)
        return;
    let actionNamespace = actionName.substring(0, dot);
    let name = actionName.substring(dot + 1);
    let group = actionGroups[actionNamespace];
    let has = false;
    if (group) {
        try { has = group.has_action(name); } catch (err) { has = false; }
    }
    if (group && !has) {
        try {
            let acts = group.list_actions();
            let compact = name.replace(/-/g, "").toLowerCase();
            for (let actionIndex = 0; actionIndex < acts.length; actionIndex++) {
                if (acts[actionIndex].replace(/-/g, "").toLowerCase() === compact) {
                    name = acts[actionIndex];
                    has = true;
                    break;
                }
            }
        } catch (err) {}
    }

    let gtk = actionGroups && actionGroups._gtk;
    let dbusPath = null;
    if (gtk && gtk.busName) {
        if (actionNamespace === "win")
            dbusPath = gtk.winPath;
        else if (actionNamespace === "app")
            dbusPath = gtk.appPath;
        else if (actionNamespace === "unity")
            dbusPath = gtk.unityPath;
    }

    if (dbusPath) {
        let doActivate = (resolvedName) => {
            try {
                let body = GLib.Variant.new_tuple([
                    GLib.Variant.new_string(resolvedName),
                    GLib.Variant.new_array(
                        GLib.VariantType.new("v"),
                        targetVariant ? [GLib.Variant.new_variant(targetVariant)] : []
                    ),
                    GLib.Variant.new("a{sv}", {})
                ]);
                Gio.DBus.session.call(
                    gtk.busName,
                    dbusPath,
                    "org.gtk.Actions",
                    "Activate",
                    body,
                    null,
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null,
                    null
                );
            } catch (err) {
                global.logWarning("globalmenu dbus Activate(" + actionName + "): " + err);
            }
        };

        if (has) {
            doActivate(name);
            return;
        }

        try {
            Gio.DBus.session.call(
                gtk.busName,
                dbusPath,
                "org.gtk.Actions",
                "DescribeAll",
                null,
                GLib.VariantType.new("(a{s(bgav)})"),
                Gio.DBusCallFlags.NONE,
                1000,
                null,
                (connection, asyncResult) => {
                    let resolvedName = name;
                    try {
                        let desc = connection.call_finish(asyncResult);
                        let map = desc.deep_unpack()[0];
                        let keys = Object.keys(map);
                        let compact = name.replace(/-/g, "").toLowerCase();
                        for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
                            if (keys[keyIndex].replace(/-/g, "").toLowerCase() === compact) {
                                resolvedName = keys[keyIndex];
                                break;
                            }
                        }
                    } catch (err) {}
                    doActivate(resolvedName);
                }
            );
            return;
        } catch (err) {
            global.logWarning("globalmenu dbus Activate(" + actionName + "): " + err);
        }
    }

    if (!group) {
        group = actionGroups["unity"] || actionGroups["dbusmenu"] || actionGroups["app"] || actionGroups["win"];
        if (group && actionNamespace !== "dbusmenu" && actionNamespace !== "unity") {
            try {
                group.activate_action(actionName, targetVariant);
                return;
            } catch (err) {}
        }
    }
    if (!group)
        return;
    try {
        group.activate_action(name, targetVariant);
    } catch (err) {
        global.logWarning("globalmenu activate_action(" + actionName + "): " + err);
    }
}

function _stripMnemonic(label) {
    if (!label)
        return "";
    return String(label).replace(/_/g, "");
}

/**
 * @param {any} item
 * @param {string} kind "check" or "radio"
 * @param {boolean} isActive
 */
function _applyOrnament(item, kind, isActive) {
    if (!item || typeof item.setOrnament !== "function" || !PopupMenu.OrnamentType)
        return;
    try {
        item.setOrnament(
            kind === "radio" ? PopupMenu.OrnamentType.DOT : PopupMenu.OrnamentType.CHECK,
            !!isActive
        );
    } catch (err) {}
}

function _matchActionName(group, name) {
    try {
        if (group.has_action(name))
            return name;
        let acts = group.list_actions();
        let compact = name.replace(/-/g, "").toLowerCase();
        for (let actionIndex = 0; actionIndex < acts.length; actionIndex++) {
            if (acts[actionIndex].replace(/-/g, "").toLowerCase() === compact)
                return acts[actionIndex];
        }
    } catch (err) {}
    return null;
}

/**
 * Stateful action -> check (boolean state) or radio (state equals menu target).
 * @returns {{kind: string, isActive: boolean}|null}
 */
function _readToggle(group, name, targetVar) {
    let state = null;
    try {
        state = group.get_action_state(name);
    } catch (err) {
        return null;
    }
    if (!state)
        return null;
    try {
        if (targetVar)
            return { kind: "radio", isActive: state.equal(targetVar) };
        if (state.get_type_string() === "b")
            return { kind: "check", isActive: state.get_boolean() };
    } catch (err) {}
    return null;
}

/**
 * Show check/radio state for a GMenu item and keep it current while the item lives.
 */
function _bindToggleState(item, actionName, targetVar, actionGroups) {
    if (!actionName || !actionGroups)
        return;
    let dot = actionName.indexOf(".");
    if (dot < 0)
        return;
    let group = actionGroups[actionName.substring(0, dot)];
    if (!group || typeof group.get_action_state !== "function")
        return;
    let baseName = actionName.substring(dot + 1);

    let refresh = () => {
        let name = _matchActionName(group, baseName);
        if (!name)
            return;
        let toggle = _readToggle(group, name, targetVar);
        if (toggle)
            _applyOrnament(item, toggle.kind, toggle.isActive);
    };
    refresh();

    let signalIds = [];
    let signalNames = ["action-added", "action-state-changed"];
    for (let signalIndex = 0; signalIndex < signalNames.length; signalIndex++) {
        try {
            signalIds.push(group.connect(signalNames[signalIndex], () => {
                try { refresh(); } catch (err) {}
            }));
        } catch (err) {}
    }
    item.connect("destroy", () => {
        for (let idIndex = 0; idIndex < signalIds.length; idIndex++) {
            try { group.disconnect(signalIds[idIndex]); } catch (err) {}
        }
        signalIds = [];
    });
}

/**
 * Lazy-fill a popup from a Gio.DBusMenuModel submenu link.
 */
function _attachLazyGtkSubmenuFill(menu, parentModel, itemIndex, fallbackSubmenu, actionGroups, label, submenuAction) {
    let subChangedId = 0;
    let parentChangedId = 0;
    let sectionWatches = [];
    let watchedSub = null;
    let clearWatches = () => {
        if (subChangedId && watchedSub) {
            try { watchedSub.disconnect(subChangedId); } catch (err) {}
        }
        if (parentChangedId && parentModel) {
            try { parentModel.disconnect(parentChangedId); } catch (err) {}
        }
        for (let watchIndex = 0; watchIndex < sectionWatches.length; watchIndex++) {
            try { sectionWatches[watchIndex].model.disconnect(sectionWatches[watchIndex].id); } catch (err) {}
        }
        subChangedId = 0;
        parentChangedId = 0;
        sectionWatches = [];
        watchedSub = null;
    };
    menu.connect("open-state-changed", (popupMenu, isOpen) => {
        if (!isOpen) {
            clearWatches();
            return;
        }
        try {
            if (submenuAction)
                _activateAction(submenuAction, null, actionGroups);

            let bindSub = (live) => {
                if (subChangedId && watchedSub) {
                    try { watchedSub.disconnect(subChangedId); } catch (err) {}
                }
                subChangedId = 0;
                watchedSub = live || null;
                if (!watchedSub)
                    return;
                subChangedId = watchedSub.connect("items-changed", () => {
                    try { sync(); } catch (err) {}
                });
            };
            let watchSections = (live) => {
                for (let watchIndex = 0; watchIndex < sectionWatches.length; watchIndex++) {
                    try { sectionWatches[watchIndex].model.disconnect(sectionWatches[watchIndex].id); } catch (err) {}
                }
                sectionWatches = [];
                if (!live)
                    return;
                let sectionCount = 0;
                try { sectionCount = live.get_n_items(); } catch (err) { sectionCount = 0; }
                for (let sectionIndex = 0; sectionIndex < sectionCount; sectionIndex++) {
                    let sectionModel = null;
                    try { sectionModel = live.get_item_link(sectionIndex, Gio.MENU_LINK_SECTION); } catch (err) { sectionModel = null; }
                    if (!sectionModel)
                        continue;
                    let id = sectionModel.connect("items-changed", () => {
                        try { sync(); } catch (err) {}
                    });
                    sectionWatches.push({ model: sectionModel, id: id });
                }
            };
            let sync = () => {
                let live = null;
                try {
                    live = parentModel.get_item_link(itemIndex, Gio.MENU_LINK_SUBMENU);
                } catch (err) { live = null; }
                if (!live)
                    live = fallbackSubmenu;
                popupMenu.removeAll();
                fillPopupFromModel(popupMenu, live, actionGroups);
                if (live !== watchedSub)
                    bindSub(live);
                watchSections(live);
                return live;
            };
            sync();
            if (parentChangedId) {
                try { parentModel.disconnect(parentChangedId); } catch (err) {}
                parentChangedId = 0;
            }
            parentChangedId = parentModel.connect("items-changed", () => {
                try { sync(); } catch (err) {}
            });
        } catch (err) {
            global.logWarning("globalmenu fill submenu(" + label + "): " + err);
        }
    });
}

/**
 * Fill a PopupMenu from a GMenuModel (recursive).
 * @param {any} menu
 * @param {any} model
 * @param {import('./menuSource').ActionGroups|object} actionGroups
 */
function fillPopupFromModel(menu, model, actionGroups) {
    if (!model)
        return;

    let itemCount = model.get_n_items();
    for (let itemIndex = 0; itemIndex < itemCount; itemIndex++) {
        let section = model.get_item_link(itemIndex, Gio.MENU_LINK_SECTION);
        let submenu = model.get_item_link(itemIndex, Gio.MENU_LINK_SUBMENU);

        if (section) {
            if (menu._getMenuItems && menu._getMenuItems().length > 0)
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            fillPopupFromModel(menu, section, actionGroups);
            continue;
        }

        let labelVar = _getAttr(model, itemIndex, Gio.MENU_ATTRIBUTE_LABEL, "s");
        let label = _stripMnemonic(_variantToString(labelVar)) || "";

        if (submenu) {
            let subItem = new PopupMenu.PopupSubMenuMenuItem(label);
            let submenuAction = _variantToString(_getAttr(model, itemIndex, "submenu-action", "s"));
            _attachLazyGtkSubmenuFill(
                subItem.menu, model, itemIndex, submenu, actionGroups, label, submenuAction
            );
            menu.addMenuItem(subItem);
            continue;
        }

        let actionVar = _getAttr(model, itemIndex, Gio.MENU_ATTRIBUTE_ACTION, "s");
        let actionName = _variantToString(actionVar);
        let targetVar = null;
        try {
            targetVar = model.get_item_attribute_value(
                itemIndex, Gio.MENU_ATTRIBUTE_TARGET, GLib.VariantType.new("*")
            );
        } catch (err) {
            targetVar = null;
        }

        let hiddenVar = _getAttr(model, itemIndex, "hidden-when", "s");
        let hiddenWhen = _variantToString(hiddenVar);
        if (hiddenWhen === "action-missing" && actionName) {
            let dotIndex = actionName.indexOf(".");
            let actionNamespace = dotIndex >= 0 ? actionName.substring(0, dotIndex) : null;
            let localActionName = dotIndex >= 0 ? actionName.substring(dotIndex + 1) : actionName;
            let actionGroup = (actionNamespace && actionGroups[actionNamespace]) || actionGroups["dbusmenu"];
            let gtk = actionGroups && actionGroups._gtk;
            let canDbus = gtk && gtk.busName && (
                (actionNamespace === "win" && gtk.winPath) ||
                (actionNamespace === "app" && gtk.appPath) ||
                (actionNamespace === "unity" && gtk.unityPath)
            );
            if (!canDbus && actionGroup && !actionGroup.has_action(localActionName) && !actionGroup.has_action(actionName))
                continue;
        }

        if (!label && !actionName)
            continue;

        let item = new PopupMenu.PopupMenuItem(label || actionName || "");
        _bindToggleState(item, actionName, targetVar, actionGroups);
        let enabledVar = _getAttr(model, itemIndex, "action-enabled", "b");
        if (enabledVar) {
            try {
                item.setSensitive(enabledVar.get_boolean());
            } catch (err) {}
        }

        item.connect("activate", () => {
            try {
                let win = global.display.get_focus_window();
                if (win)
                    Main.activateWindow(win);
            } catch (err) {}
            _activateAction(actionName, targetVar, actionGroups);
        });
        menu.addMenuItem(item);
    }
}

/**
 * Build top-level panel buttons from a root GMenuModel.
 * @returns {{actor: any, menu: any, destroy: Function}[]}
 */
function buildPanelMenus(parentActor, menuManager, orientation, model, actionGroups) {
    let entries = [];
    if (!model)
        return entries;

    let itemCount = model.get_n_items();
    for (let itemIndex = 0; itemIndex < itemCount; itemIndex++) {
        let section = model.get_item_link(itemIndex, Gio.MENU_LINK_SECTION);
        if (section) {
            entries = entries.concat(
                buildPanelMenus(parentActor, menuManager, orientation, section, actionGroups)
            );
            continue;
        }

        let submenu = model.get_item_link(itemIndex, Gio.MENU_LINK_SUBMENU);
        let labelVar = _getAttr(model, itemIndex, Gio.MENU_ATTRIBUTE_LABEL, "s");
        let label = _stripMnemonic(_variantToString(labelVar));
        if (!label)
            continue;

        let button = new St.Button({
            style_class: "applet-box globalmenu-button",
            reactive: true,
            can_focus: true,
            track_hover: true,
            label: label
        });
        button.set_y_align(Clutter.ActorAlign.CENTER);

        let menu = new PopupMenu.PopupMenu(button, orientation);
        Main.uiGroup.add_actor(menu.actor);
        menu.actor.hide();
        menuManager.addMenu(menu);

        try {
            let keys = ["app", "win", "unity", "dbusmenu"];
            for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
                if (actionGroups && actionGroups[keys[keyIndex]])
                    menu.actor.insert_action_group(keys[keyIndex], actionGroups[keys[keyIndex]]);
            }
        } catch (err) {}

        if (submenu) {
            let submenuAction = _variantToString(_getAttr(model, itemIndex, "submenu-action", "s"));
            _attachLazyGtkSubmenuFill(
                menu, model, itemIndex, submenu, actionGroups, label, submenuAction
            );
        } else {
            let actionVar = _getAttr(model, itemIndex, Gio.MENU_ATTRIBUTE_ACTION, "s");
            let actionName = _variantToString(actionVar);
            let item = new PopupMenu.PopupMenuItem(label);
            item.connect("activate", () => {
                _activateAction(actionName, null, actionGroups);
            });
            menu.addMenuItem(item);
        }

        button.connect("button-press-event", (actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            menu.toggle();
            return Clutter.EVENT_STOP;
        });

        parentActor.add_actor(button);
        entries.push({
            actor: button,
            menu: menu,
            destroy: () => {
                menuManager.removeMenu(menu);
                menu.destroy();
                button.destroy();
            }
        });
    }

    return entries;
}

function _dbusProp(props, key, fallback) {
    if (!props || props[key] === undefined || props[key] === null)
        return fallback;
    let propValue = props[key];
    try {
        if (propValue instanceof GLib.Variant)
            return propValue.deep_unpack();
    } catch (err) {}
    return propValue;
}

function fillPopupFromDbusChildren(menu, proxy, children) {
    if (!menu || !children)
        return;
    for (let childIndex = 0; childIndex < children.length; childIndex++) {
        let node = children[childIndex];
        if (!node || node.length < 2)
            continue;
        let id = node[0];
        let props = node[1] || {};
        let nodeChildren = node[2] || [];
        if (_dbusProp(props, "visible", true) === false)
            continue;
        let nodeType = _dbusProp(props, "type", "standard");
        if (nodeType === "separator") {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            continue;
        }
        let label = _stripMnemonic(_dbusProp(props, "label", "") || "");
        let childrenDisplay = _dbusProp(props, "children-display", "");
        let enabled = _dbusProp(props, "enabled", true) !== false;

        if (childrenDisplay === "submenu" || (nodeChildren && nodeChildren.length)) {
            let subItem = new PopupMenu.PopupSubMenuMenuItem(label || " ");
            if (!enabled)
                subItem.setSensitive(false);
            if (nodeChildren && nodeChildren.length)
                fillPopupFromDbusChildren(subItem.menu, proxy, nodeChildren);
            else {
                subItem.menu.connect("open-state-changed", (popupMenu, isOpen) => {
                    if (!isOpen)
                        return;
                    popupMenu.removeAll();
                    menuSource.fetchDbusMenuLayoutAsync(proxy, id, -1, (layout) => {
                        if (layout && layout.children)
                            fillPopupFromDbusChildren(popupMenu, proxy, layout.children);
                    });
                });
            }
            menu.addMenuItem(subItem);
            continue;
        }

        if (!label)
            continue;
        let item = new PopupMenu.PopupMenuItem(label);
        let toggleType = _dbusProp(props, "toggle-type", "");
        if (toggleType === "checkmark" || toggleType === "radio") {
            let toggleState = _dbusProp(props, "toggle-state", -1);
            _applyOrnament(item, toggleType === "radio" ? "radio" : "check", toggleState === 1);
        }
        if (!enabled)
            item.setSensitive(false);
        item.connect("activate", () => {
            try {
                let win = global.display.get_focus_window();
                if (win)
                    Main.activateWindow(win);
            } catch (err) {}
            menuSource.dbusMenuEvent(proxy, id);
        });
        menu.addMenuItem(item);
    }
}

/**
 * Build panel menus from com.canonical.dbusmenu GetLayout (async).
 * @param {(entries: {actor: any, menu: any, destroy: Function}[]) => void} onDone
 */
function buildPanelFromDbusmenu(parentActor, menuManager, orientation, proxy, onDone) {
    if (!proxy) {
        onDone([]);
        return;
    }

    menuSource.fetchDbusMenuLayoutAsync(proxy, 0, 1, (layout) => {
        let entries = [];
        if (!layout || !layout.children || !layout.children.length) {
            onDone(entries);
            return;
        }

        for (let childIndex = 0; childIndex < layout.children.length; childIndex++) {
            let node = layout.children[childIndex];
            if (!node || node.length < 2)
                continue;
            let id = node[0];
            let props = node[1] || {};
            if (_dbusProp(props, "visible", true) === false)
                continue;
            if (_dbusProp(props, "type", "standard") === "separator")
                continue;
            let label = _stripMnemonic(_dbusProp(props, "label", "") || "");
            if (!label)
                continue;

            let button = new St.Button({
                style_class: "applet-box globalmenu-button",
                reactive: true,
                can_focus: true,
                track_hover: true,
                label: label
            });
            button.set_y_align(Clutter.ActorAlign.CENTER);

            let menu = new PopupMenu.PopupMenu(button, orientation);
            Main.uiGroup.add_actor(menu.actor);
            menu.actor.hide();
            menuManager.addMenu(menu);

            let itemId = id;
            menu.connect("open-state-changed", (popupMenu, isOpen) => {
                if (!isOpen)
                    return;
                popupMenu.removeAll();
                menuSource.fetchDbusMenuLayoutAsync(proxy, itemId, -1, (sub) => {
                    if (sub && sub.children)
                        fillPopupFromDbusChildren(popupMenu, proxy, sub.children);
                });
            });

            button.connect("button-press-event", (actor, event) => {
                if (event.get_button() !== 1)
                    return Clutter.EVENT_PROPAGATE;
                menu.toggle();
                return Clutter.EVENT_STOP;
            });

            parentActor.add_actor(button);
            entries.push({
                actor: button,
                menu: menu,
                destroy: () => {
                    menuManager.removeMenu(menu);
                    menu.destroy();
                    button.destroy();
                }
            });
        }

        onDone(entries);
    });
}
