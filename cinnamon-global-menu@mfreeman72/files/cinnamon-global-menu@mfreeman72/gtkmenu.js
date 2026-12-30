// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-
//
// Menus of GTK applications.
//
// GTK3 applications built on GtkApplication publish their menu bar as a
// GMenuModel over D-Bus (org.gtk.Menus) rather than as a dbusmenu: the model
// lives at "<window object path>/menus/menubar" on the application's bus name,
// and its items activate actions from org.gtk.Actions on the window or the
// application object path.
//
// LibreOffice uses exactly this interface, which is why it hides its own menu
// bar as soon as something owns com.canonical.AppMenu.Registrar: it expects the
// shell to pick the menu model up from there.
//
// Gio.DBusMenuModel does not load reliably inside a Cinnamon applet, so the
// org.gtk.Menus subscription protocol is spoken directly: Start() on
// subscription 0 returns the top level model and references further models,
// which are fetched the same way until nothing new is referenced.
//
// A menu item is a set of attribute dictionaries.  Plain attributes are opaque
// to us except for the few listed below; links to other models are attribute
// names starting with ":section" or ":submenu" (GTK appends ",<id>" to them)
// whose values are (subscription, menu) pairs.

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

// Only the icon theme is needed from GTK; Cinnamon itself already loads GTK 3.
imports.gi.versions.Gtk = '3.0';
const Gtk = imports.gi.Gtk;

// Cinnamon applets log through the global object; this file is also loaded by
// plain gjs during development, where that object does not exist.
function log(message) {
    if (typeof global !== 'undefined' && global.log)
        global.log(message);
    else
        printerr(message);
}

// An icon is only used when the panel's icon theme has it.  Applications
// sometimes publish an icon name that names nothing here - Xiphos marks menu
// items as stock items and gives them their label as stock id - and St would
// draw its "image missing" placeholder for it instead of an icon.
let iconTheme = null;
const iconNameCache = new Map();

var themeIconName = function(names) {
    if (iconTheme === null) {
        try {
            iconTheme = Gtk.IconTheme.get_default();
        } catch (e) {
            iconTheme = null;
        }
    }

    for (const name of names) {
        if (!name)
            continue;

        // Only available names are remembered: a name that is missing now may
        // appear with the next icon theme.  (The default icon theme object
        // follows a theme change by itself.)
        if (iconNameCache.has(name)) {
            if (iconNameCache.get(name))
                return name;
            continue;
        }

        let usable = false;
        try {
            usable = iconTheme !== null && iconTheme.lookup_icon(name, 16, 0) !== null;
        } catch (e) {
            usable = false;
        }

        if (usable) {
            iconNameCache.set(name, true);
            return name;
        }
    }

    return null;
};

// Menu labels use "_" to mark a mnemonic and "__" for a literal underscore,
// which a plain menu label cannot show.
function displayLabel(label) {
    if (!label)
        return '';
    if (label.indexOf('_') === -1)
        return label;
    return label.replace(/__/g, '\u0000').replace(/_/g, '').replace(/\u0000/g, '_');
}

// The checked state of a stateful action, or null when its state is not a
// check state.  appmenu-gtk3-module exports a widget menu bar as one action per
// item and leaves toggle-state out of the menu model: a boolean action is a
// check item, and in a radio group the chosen item has a non-empty string
// state while the others have an empty one.
function actionCheckState(value) {
    if (!value || typeof value.get_type_string !== 'function')
        return null;
    const type = value.get_type_string();
    if (type === 'b')
        return value.get_boolean();
    if (type === 's')
        return value.get_string()[0] !== '';
    return null;
}

const MENUS_IFACE = 'org.gtk.Menus';
const ACTIONS_IFACE = 'org.gtk.Actions';

// A menu that links to itself, or a menu tree deeper than this, would recurse
// forever; real menus are never this deep.
const MAX_DEPTH = 12;

var GtkMenuClient = class GtkMenuClient {
    /**
     * constructor:
     * @busName (string): bus name of the application
     * @menuPath (string): object path of the exported menu bar model
     * @actionPaths (object): { window: object path, app: object path }
     * @onChange (function): called whenever the model changed
     * @options (object): { retries } — how often a missing model is retried
     */
    constructor(busName, menuPath, actionPaths, onChange, options) {
        this._busName = busName;
        this._menuPath = menuPath;
        this._windowActions = (actionPaths && actionPaths.window) || menuPath;
        this._appActions = (actionPaths && actionPaths.app) || this._windowActions;
        this._onChange = onChange;
        this._retryLimit = (options && options.retries) || 12;

        this._models = new Map();   // "sub:menu" -> array of item attribute dictionaries
        this._entries = new Map();  // generated item id -> action name
        this._items = new Map();    // generated item id -> item of the current tree
        this._actionInfo = new Map();  // "path name" -> parameter signature
        this._actionStates = new Map(); // "path name" -> checked state from action
        this._actionNames = new Set();  // "path name" of every action a group holds
        this._actionGroups = new Set();   // paths whose actions were read
        this._actionsRequested = new Set();  // paths asked about, once
        this._actionsLoaded = false;   // whether those groups answered
        this._nextId = 1;
        this._root = { children: [] };

        this._requested = new Set();
        this._signalIds = [];
        this._destroyed = false;
        this._reloadId = 0;
        this._retryId = 0;
        this._retries = 0;

        this._layout = null;       // button-row layout of a widget popover, or null
        this._layoutPath = GtkMenuClient.layoutPathFor(menuPath);
        this._layoutText = '';

        this._subscribe();
        this._request([0]);
        this._fetchLayout();
    }

    static layoutPathFor(menuPath) {
        const prefix = '/org/cinnamon/GlobalMenu/options/';
        if (typeof menuPath !== 'string' || menuPath.indexOf(prefix) !== 0)
            return null;
        return '/org/cinnamon/GlobalMenu/layout/' + menuPath.slice(prefix.length);
    }

    getRoot() {
        return this._root;
    }

    /**
     * getItem:
     * The item of the current tree with @id, or undefined.  The menu bar uses
     * it to bind its rows to the new tree after a reload, so their shortcut,
     * enabled state and check mark can be updated in place.
     */
    getItem(id) {
        return this._items.get(id);
    }

    get layout() {
        return this._layout;
    }

    // The GTK4 Options module exports the button rows of a widget popover (a
    // row of buttons inside the popover) next to the menu model.  An older
    // module, or the GTK3 one, has no such object: the menus work as before.
    _fetchLayout() {
        if (this._destroyed || !this._layoutPath)
            return;

        Gio.DBus.session.call(
            this._busName, this._layoutPath,
            'org.cinnamon.GlobalMenu.Layout', 'GetLayout', null,
            new GLib.VariantType('(s)'), Gio.DBusCallFlags.NONE, 500, null,
            (conn, res) => {
                if (this._destroyed)
                    return;

                let text = '';
                try {
                    [text] = conn.call_finish(res).deep_unpack();
                } catch (e) {
                    text = '';
                }
                text = text || '';
                if (text === this._layoutText)
                    return;

                this._layoutText = text;
                let parsed = null;
                if (text) {
                    try {
                        parsed = JSON.parse(text);
                    } catch (e) {
                        parsed = null;
                    }
                }
                this._layout = (parsed && parsed.version === 1
                    && Array.isArray(parsed.groups)) ? parsed : null;
                if (this._onChange)
                    this._onChange();
            });
    }

    aboutToShow() {
        // GMenuModel has no "about to show" notification; items stay up to date
        // through org.gtk.Menus.Changed instead.
    }

    cancelRefresh() {
        // The menu model is not read on demand, so there is nothing to cancel.
    }

    cancelSubtreeRefreshes() {
        // The menu model is not read on demand, so there is nothing to cancel.
    }

    /**
     * sendEvent:
     * The applet reports clicks through the same interface it uses for dbusmenu
     * items.  Only "clicked" means anything here.
     */
    sendEvent(id, event) {
        if (this._destroyed || event !== 'clicked')
            return;

        const entry = this._entries.get(id);
        if (!entry)
            return;

        const actionTarget = this._actionTarget(entry.action);

        // An action with a target needs that target as its parameter, and a
        // stateful action with no target usually needs the state to move to.
        // Not every one does: a boolean state can come from an action that
        // takes no parameter at all (Mines' "Use Question Flags"), and sending
        // it one is an error.  The action group says which it is.
        this._describe(actionTarget, signature => {
            let parameters = [];

            if (entry.target)
                parameters = [entry.target];
            else if (entry.toggle && signature === 'b')
                parameters = [new GLib.Variant('b', !entry.state)];

            Gio.DBus.session.call(
                this._busName, actionTarget.path, ACTIONS_IFACE, 'Activate',
                new GLib.Variant('(sava{sv})', [actionTarget.name, parameters, {}]),
                null, Gio.DBusCallFlags.NONE, -1, null,
                (conn, res) => {
                    try {
                        conn.call_finish(res);
                    } catch (e) {
                        // An action that quits the application disconnects it
                        // before it can answer.
                        if (!/org\.freedesktop\.DBus\.Error\.(NoReply|ServiceUnknown|NameHasNoOwner)/
                                .test(e.message || ''))
                            log(`Global Menu: activating ${entry.action} failed: ${e.message}`);
                    }
                });
        });
    }

    /**
     * _describe:
     * The parameter signature of an action ('' when it takes none), read from
     * the action group once per action and remembered.
     */
    _describe(actionTarget, callback) {
        const key = `${actionTarget.path} ${actionTarget.name}`;
        if (this._actionInfo.has(key)) {
            callback(this._actionInfo.get(key));
            return;
        }

        Gio.DBus.session.call(
            this._busName, actionTarget.path, ACTIONS_IFACE, 'DescribeAll', null,
            new GLib.VariantType('(a{s(bgav)})'), Gio.DBusCallFlags.NONE, 500, null,
            (conn, res) => {
                if (this._destroyed)
                    return;

                let actions = null;
                try {
                    [actions] = conn.call_finish(res).deep_unpack();
                } catch (e) {
                    actions = null;
                }

                if (actions) {
                    for (const name in actions) {
                        const [, signature] = actions[name];
                        this._actionInfo.set(`${actionTarget.path} ${name}`,
                            signature || '');
                    }
                }

                callback(this._actionInfo.get(key) || '');
            });
    }

    /**
     * _runsAction:
     * Whether an entry that names @action can run anything.
     *
     * GTK draws an entry whose action the application does not have as an
     * insensitive heading: GNOME Calculator labels its "Number format" group
     * with the action name "false", which no action group holds, and its own
     * menu shows it greyed out.  The panel can only tell such a heading from a
     * command by asking the application's action groups what they contain, so
     * it does that for the tree it just built (see _loadActions) and draws the
     * entry the way the application does instead of as a row that fails when
     * it is clicked.  An entry with no action at all is a heading as well.
     */
    _runsAction(action) {
        if (!action)
            return false;

        // Until the groups have answered, an entry is assumed to work: a menu
        // must not lose its rows while that answer is on its way.
        if (!this._actionsLoaded)
            return true;

        const target = this._actionTarget(action);
        if (!this._actionGroups.has(target.path))
            return true;   // the group did not answer, so nothing is known

        // appmenu-gtk3-module answers to the plain name of an action whose
        // item says "unity.<name>"; older exports keep the prefix, and both are
        // the same action.
        return this._actionNames.has(`${target.path} ${target.name}`)
            || this._actionNames.has(`${target.path} unity.${target.name}`);
    }

    /**
     * _loadActions:
     * Read the actions of every action group the tree's entries name, once.
     *
     * Only a group that answers is taken as complete; an application that
     * exports no actions leaves its entries clickable as they were, rather
     * than greying all of them.
     */
    _loadActions() {
        const paths = new Set();
        for (const entry of this._entries.values()) {
            const target = this._actionTarget(entry.action);
            if (!this._actionsRequested.has(target.path))
                paths.add(target.path);
        }

        if (paths.size === 0) {
            this._actionsLoaded = true;
            return;
        }

        let pending = paths.size;
        for (const path of paths) {
            this._actionsRequested.add(path);

            Gio.DBus.session.call(
                this._busName, path, ACTIONS_IFACE, 'DescribeAll', null,
                new GLib.VariantType('(a{s(bgav)})'), Gio.DBusCallFlags.NONE, 500, null,
                (conn, res) => {
                    let actions = null;
                    try {
                        [actions] = conn.call_finish(res).deep_unpack();
                    } catch (e) {
                        actions = null;
                    }

                    // A group that answers with nothing has not said which
                    // actions it holds.  LibreOffice exports its menu before
                    // its actions exist, and taking that empty answer as the
                    // whole truth would grey every row as a heading.
                    if (actions && Object.keys(actions).length > 0) {
                        this._actionGroups.add(path);
                        for (const name in actions) {
                            const [, signature, state] = actions[name];
                            const key = `${path} ${name}`;
                            this._actionNames.add(key);
                            this._actionInfo.set(key, signature || '');
                            const checked = path === this._menuPath
                                && Array.isArray(state) && state.length === 1
                                ? actionCheckState(state[0]) : null;
                            if (checked !== null)
                                this._actionStates.set(key, checked);
                        }
                    }

                    if (this._destroyed || --pending > 0)
                        return;

                    this._actionsLoaded = true;
                    // The entries that name an action their group does not have
                    // are headings: they are drawn again now that it is known.
                    this._rebuild();
                });
        }
    }

    destroy() {
        this._destroyed = true;

        if (this._reloadId) {
            GLib.source_remove(this._reloadId);
            this._reloadId = 0;
        }
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }
        for (const id of this._signalIds)
            Gio.DBus.session.signal_unsubscribe(id);
        this._signalIds = [];
        this._models.clear();
        this._entries.clear();
        this._items.clear();
        this._actionInfo.clear();
        this._actionStates.clear();
        this._actionNames.clear();
        this._actionGroups.clear();
    }

    // -------------------------------------------------------------------
    // org.gtk.Menus
    // -------------------------------------------------------------------

    _subscribe() {
        const conn = Gio.DBus.session;

        this._signalIds.push(conn.signal_subscribe(
            this._busName, MENUS_IFACE, 'Changed', this._menuPath, null,
            Gio.DBusSignalFlags.NONE, () => this._scheduleReload()));

        this._signalIds.push(conn.signal_subscribe(
            this._busName, MENUS_IFACE, 'Ended', this._menuPath, null,
            Gio.DBusSignalFlags.NONE, () => {
                this._models.clear();
                this._rebuild();
            }));

        this._signalIds.push(conn.signal_subscribe(
            this._busName, ACTIONS_IFACE, 'Changed', this._menuPath, null,
            Gio.DBusSignalFlags.NONE,
            (c, sender, path, iface, signal, params) => {
                if (this._destroyed)
                    return;
                const changes = params.get_child_value(2);
                let updated = false;
                for (let i = 0; i < changes.n_children(); i++) {
                    const pair = changes.get_child_value(i);
                    const name = pair.get_child_value(0).deep_unpack();
                    const checked = actionCheckState(
                        pair.get_child_value(1).get_variant());
                    const key = `${this._menuPath} ${name}`;
                    if (checked !== null
                            && this._actionStates.get(key) !== checked) {
                        this._actionStates.set(key, checked);
                        updated = true;
                    }
                }
                if (updated)
                    this._rebuild();
            }));

        // The application may exit, or be replaced, while its menu is shown.
        this._signalIds.push(conn.signal_subscribe(
            'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
            '/org/freedesktop/DBus', null, Gio.DBusSignalFlags.NONE,
            (c, sender, path, iface, signal, params) => {
                const [name, oldOwner, newOwner] = params.deep_unpack();
                if (name === this._busName && !newOwner) {
                    this._models.clear();
                    this._rebuild();
                }
            }));
    }

    _scheduleReload() {
        if (this._destroyed || this._reloadId)
            return;
        this._reloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
            this._reloadId = 0;
            this._reload();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Start over from the top level, keeping whatever is shown until the
    // replacement arrives.
    _reload() {
        if (this._destroyed)
            return;
        this._models.clear();
        this._requested.clear();

        // A new model can name new actions: LibreOffice makes a fresh action
        // group each time it builds a menu, so names read for the old model
        // would no longer match and every row would look like a heading.
        this._actionsLoaded = false;
        this._actionInfo.clear();
        this._actionStates.clear();
        this._actionsRequested.clear();
        this._actionNames.clear();
        this._actionGroups.clear();

        this._request([0]);
        this._fetchLayout();
    }

    // The menu model can appear a moment after the window does, so a failed
    // fetch is retried rather than leaving the applet empty for good.
    _scheduleRetry() {
        if (this._destroyed || this._retryId || this._retries >= this._retryLimit)
            return;
        this._retries++;
        this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._retryId = 0;
            this._reload();
            return GLib.SOURCE_REMOVE;
        });
    }

    _request(ids) {
        if (this._destroyed)
            return;

        // A model may reference a menu the application never sends; asking for
        // it again would loop forever, so every subscription is started once.
        const fresh = [];
        for (const id of ids) {
            if (this._requested.has(id))
                continue;
            this._requested.add(id);
            fresh.push(id);
        }

        if (!fresh.length)
            return;

        Gio.DBus.session.call(
            this._busName, this._menuPath, MENUS_IFACE, 'Start',
            new GLib.Variant('(au)', [fresh]), new GLib.VariantType('(a(uuaa{sv}))'),
            Gio.DBusCallFlags.NONE, 2000, null,
            (conn, res) => {
                if (this._destroyed)
                    return;

                let reply;
                let unpacked;
                try {
                    reply = conn.call_finish(res);
                    unpacked = reply.deep_unpack()[0];
                } catch (e) {
                    // Nothing exported yet, or the application went away.
                    this._rebuild();
                    this._scheduleRetry();
                    return;
                }

                this._retries = 0;

                const rawItems = reply.get_child_value(0);
                const missing = [];

                for (let i = 0; i < unpacked.length; i++) {
                    const [sub, menu, groups] = unpacked[i];
                    const rawGroups = rawItems.get_child_value(i).get_child_value(2);

                    const items = [];
                    const links = [];
                    for (let g = 0; g < groups.length; g++) {
                        const itemLinks = this._readLinks(rawGroups.get_child_value(g));
                        items.push({
                            attributes: this._attributes(groups[g]),
                            links: itemLinks,
                            raw: rawGroups.get_child_value(g),
                        });
                        links.push(...itemLinks);
                    }

                    this._models.set(`${sub}:${menu}`, items);

                    for (const link of links) {
                        // Ask each subscription only once: a model may reference
                        // a menu the application never sends, and asking again
                        // would loop forever.
                        if (this._models.has(`${link.sub}:${link.menu}`))
                            continue;
                        if (this._requested.has(link.sub))
                            continue;
                        if (missing.indexOf(link.sub) === -1)
                            missing.push(link.sub);
                    }
                }

                if (missing.length) {
                    this._request(missing);
                    return;
                }

                this._rebuild();
            });
    }

    // -------------------------------------------------------------------
    // Model -> item tree
    // -------------------------------------------------------------------

    _rebuild() {
        if (this._destroyed)
            return;

        this._entries.clear();
        this._items.clear();
        this._nextId = 1;
        this._root = { children: this._buildChildren(0, 0, 0, new Set()) };
        this._loadActions();

        if (this._onChange)
            this._onChange();
    }

    _buildChildren(sub, menu, depth, seen) {
        const key = `${sub}:${menu}`;
        const items = this._models.get(key);
        if (!items || depth > MAX_DEPTH || seen.has(key))
            return [];

        const nextSeen = new Set(seen);
        nextSeen.add(key);

        const children = [];
        let sections = 0;

        for (const { attributes, links, raw } of items) {
            const section = links.find(link => link.type === 'section');
            if (section) {
                if (sections++ > 0)
                    children.push(this._separator());
                children.push(...this._buildChildren(
                    section.sub, section.menu, depth + 1, nextSeen));
                continue;
            }

            const submenu = links.find(link => link.type === 'submenu');
            if (submenu) {
                children.push({
                    type: 'submenu',
                    id: 0,
                    action: attributes.action || '',
                    label: displayLabel(attributes.label),
                    visible: true,
                    enabled: attributes.enabled !== false,
                    childrenDisplay: 'submenu',
                    children: this._buildChildren(
                        submenu.sub, submenu.menu, depth + 1, nextSeen),
                    iconName: this._iconName(raw),
                });
                continue;
            }

            if (!attributes.label && !attributes.action)
                continue;  // an empty filler item

            const toggle = attributes['toggle-state'];
            const toggleType = attributes['toggle-type'];
            let type = toggleType === 'radio'
                ? 'radio'
                : ((toggle === 0 || toggle === 1) ? 'checkmark' : 'none');
            let state = toggle === 1;
            if (type === 'none' && attributes.action
                    && attributes.action.indexOf('unity.') === 0) {
                const stateKey = `${this._menuPath} ${attributes.action.slice(6)}`;
                if (this._actionStates.has(stateKey)) {
                    type = 'checkmark';
                    state = this._actionStates.get(stateKey);
                }
            }
            const item = {
                type: 'item',
                id: this._register(attributes, raw, type, state),
                action: attributes.action || '',
                label: displayLabel(attributes.label),
                visible: true,
                enabled: attributes.enabled !== false
                    && this._runsAction(attributes.action),
                childrenDisplay: 'none',
                children: [],
                accel: attributes.accel || '',
                iconName: this._iconName(raw),
                toggleType: type,
                toggleState: state,
            };
            children.push(item);
            if (item.id)
                this._items.set(item.id, item);
        }

        return children;
    }

    _separator() {
        return {
            type: 'separator',
            id: 0,
            label: '',
            visible: true,
            enabled: true,
            childrenDisplay: 'none',
            children: [],
        };
    }

    /**
     * _iconName:
     * The icon of an item, as a name St.Icon can show.  GTK sends the "icon"
     * attribute as a serialized GIcon; themed icons, which menu icons almost
     * always are, carry a name that can be used as is.
     */
    _iconName(rawGroup) {
        const value = this._rawAttribute(rawGroup, 'icon');

        if (value === null)
            return null;
        if (value.get_type_string() === 's') {
            const [name] = value.get_string();
            return themeIconName([name]);
        }

        try {
            const icon = Gio.icon_deserialize(value);
            if (icon instanceof Gio.ThemedIcon) {
                // The list carries fallbacks (a symbolic variant, among them);
                // the first one the panel can draw is the one to use.
                return themeIconName(icon.get_names());
            }
        } catch (e) {
            // An icon this client cannot draw; the row simply has none.
        }
        return null;
    }

    /**
     * _attributes:
     * Turn an unpacked attribute dictionary into plain values: gjs leaves the
     * contents of a variant in place, so strings and numbers have to be taken
     * out of their wrappers.
     */
    _attributes(dict) {
        const attributes = {};
        for (const key in dict) {
            const value = dict[key];
            attributes[key] = (value && typeof value.deep_unpack === 'function')
                ? value.deep_unpack() : value;
        }
        return attributes;
    }

    /**
     * _register:
     * Remember what activating an item means: its action, the target to pass as
     * the parameter, and its check state for toggles that carry no target.
     */
    _register(attributes, rawGroup, toggleType, toggleState) {
        if (!attributes.action)
            return 0;

        const id = this._nextId++;

        this._entries.set(id, {
            action: attributes.action,
            target: this._rawAttribute(rawGroup, 'target'),
            toggle: toggleType === 'checkmark' || toggleType === 'radio',
            state: !!toggleState,
        });
        return id;
    }

    /**
     * _rawAttribute:
     * The attribute value as the variant it was sent as.  deep_unpack() turns a
     * variant into a plain value and loses its type, which the D-Bus call needs.
     */
    _rawAttribute(group, name) {
        if (!group || group.get_type_string() !== 'a{sv}')
            return null;

        for (let i = 0; i < group.n_children(); i++) {
            const pair = group.get_child_value(i);
            // GJS returns [text, length] from get_string() on a dictionary key.
            if (pair.get_child_value(0).deep_unpack() !== name)
                continue;

            const value = pair.get_child_value(1);
            if (value.get_type_string() !== 'v')
                return null;

            return value.get_variant();
        }

        return null;
    }

    /**
     * _readLinks:
     * Collect the ":section" and ":submenu" entries of one attribute
     * dictionary.  GTK appends ",<id>" to those attribute names, so they are
     * matched by prefix.
     *
     * The values are read as variants rather than through deep_unpack(), which
     * turns the (subscription, menu) pair into an empty object.  Every access
     * is type checked: calling a child function on the wrong variant type is a
     * fatal GLib error that takes Cinnamon down with it.
     */
    _readLinks(group) {
        const links = [];
        if (group.get_type_string() !== 'a{sv}')
            return links;

        for (let i = 0; i < group.n_children(); i++) {
            const pair = group.get_child_value(i);
            const key = pair.get_child_value(0).deep_unpack();
            if (key.indexOf(':section') !== 0 && key.indexOf(':submenu') !== 0)
                continue;

            const value = pair.get_child_value(1);
            if (value.get_type_string() !== 'v')
                continue;

            const inner = value.get_variant();
            if (inner.get_type_string() !== '(uu)')
                continue;

            links.push({
                type: key.indexOf(':submenu') === 0 ? 'submenu' : 'section',
                sub: inner.get_child_value(0).get_uint32(),
                menu: inner.get_child_value(1).get_uint32(),
            });
        }

        return links;
    }

    // -------------------------------------------------------------------
    // org.gtk.Actions
    // -------------------------------------------------------------------

    /**
     * _actionTarget:
     * An action name says which object exports it.  GTK itself uses "win." and
     * "app." prefixes; appmenu-gtk3-module exports the actions of an in-window
     * menu bar on the menu object under a "unity." prefix, which is not part of
     * the action name it answers to.
     */
    _actionTarget(action) {
        if (action.indexOf('unity.') === 0)
            return { path: this._menuPath, name: action.slice(6) };
        if (action.indexOf('app.') === 0)
            return { path: this._appActions, name: action.slice(4) };
        if (action.indexOf('win.') === 0)
            return { path: this._windowActions, name: action.slice(4) };
        return { path: this._windowActions, name: action };
    }
};
