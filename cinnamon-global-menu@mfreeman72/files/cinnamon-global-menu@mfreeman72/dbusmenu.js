// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-
//
// A small client for the com.canonical.dbusmenu protocol.
//
// Cinnamon ships imports.ui.dbusMenu, but its menu item class calls a method on
// `this` before the superclass constructor runs, which throws on the JavaScript
// engine used by Cinnamon 6.x.  This module implements what the panel needs:
// read the menu layout, follow layout and property changes, and send clicks and
// open/close notifications back to the application.

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const MENU_IFACE = 'com.canonical.dbusmenu';

// An application may register a menu before it serves it, and serve it empty
// while it is being built: Firefox registers its window with the registrar
// first and has the menu object a moment later.  Both are retried at this
// interval, this many times, so the panel waits for the menu instead of
// deciding the window has none.
const RETRY_INTERVAL_MS = 500;
const RETRY_ATTEMPTS = 20;

const INTERFACE_XML = `
<node>
    <interface name="com.canonical.dbusmenu">
        <method name="GetLayout">
            <arg type="i" name="parentId" direction="in"/>
            <arg type="i" name="recursionDepth" direction="in"/>
            <arg type="as" name="propertyNames" direction="in"/>
            <arg type="u" name="revision" direction="out"/>
            <arg type="(ia{sv}av)" name="layout" direction="out"/>
        </method>
        <method name="GetGroupProperties">
            <arg type="ai" name="ids" direction="in"/>
            <arg type="as" name="propertyNames" direction="in"/>
            <arg type="a(ia{sv})" name="properties" direction="out"/>
        </method>
        <method name="Event">
            <arg type="i" name="id" direction="in"/>
            <arg type="s" name="eventId" direction="in"/>
            <arg type="v" name="data" direction="in"/>
            <arg type="u" name="timestamp" direction="in"/>
        </method>
        <method name="AboutToShow">
            <arg type="i" name="id" direction="in"/>
            <arg type="b" name="needUpdate" direction="out"/>
        </method>
        <signal name="LayoutUpdated">
            <arg type="u" name="revision" direction="out"/>
            <arg type="i" name="parent" direction="out"/>
        </signal>
        <signal name="ItemsPropertiesUpdated">
            <arg type="a(ia{sv})" name="updatedProps" direction="out"/>
            <arg type="a(ias)" name="removedProps" direction="out"/>
        </signal>
    </interface>
</node>`;

const MenuProxy = Gio.DBusProxy.makeProxyWrapper(INTERFACE_XML);

// Proxy replies are usually unpacked to plain JavaScript values, but nested
// variants can survive; handle both.
function unwrap(value) {
    return (value && typeof value.deep_unpack === 'function') ? value.deep_unpack() : value;
}

function unwrapProperties(properties) {
    const result = {};
    for (const key in properties)
        result[key] = unwrap(properties[key]);
    return result;
}

// Modifier names, as GTK writes them between angle brackets.
const SHORTCUT_MODIFIERS = {
    control: 'Primary', ctrl: 'Primary', primary: 'Primary',
    shift: 'Shift',
    alt: 'Alt', mod1: 'Alt',
    super: 'Super', mod4: 'Super', meta: 'Super', win: 'Super',
};

// Keys whose character GTK spells with a name.  Chrome sends the Escape key
// as the control character itself, and draws it as nothing at all if it is
// taken as text (the Tools menu of Chrome, Shift+Esc).  The marks a keyboard
// has but GTK does not name by their character are here too: without them,
// "<Primary><Shift>," cannot be read at all, and the row shows the name of
// the key that GTK uses instead of a shortcut.
const SHORTCUT_KEY_NAMES = {
    '+': 'plus', '-': 'minus', ' ': 'space',
    ',': 'comma', '.': 'period', ';': 'semicolon', '/': 'slash',
    '\\': 'backslash', '[': 'bracketleft', ']': 'bracketright',
    '`': 'grave', '=': 'equal', '\'': 'apostrophe',
    '\u0008': 'BackSpace', '\u0009': 'Tab', '\u000a': 'Return',
    '\u000d': 'Return', '\u001b': 'Escape', '\u007f': 'Delete',
};

/**
 * shortcutAccel:
 * The shortcut of a dbusmenu item, as an accelerator GTK understands, or ''.
 *
 * dbusmenu sends a shortcut as a list of chords, and a chord as the names of
 * the keys to press together: [["Control", "Shift", "t"]] is Ctrl+Shift+T.
 * Chrome and Firefox both send this form.  An exporter that sends the
 * accelerator itself as one string is passed through unchanged.
 */
function shortcutAccel(shortcut) {
    if (!Array.isArray(shortcut) || !shortcut.length)
        return '';

    if (typeof shortcut[0] === 'string')
        return shortcut[0];

    const chord = shortcut[0];
    if (!Array.isArray(chord) || !chord.length)
        return '';

    const modifiers = [];
    let key = '';

    for (const part of chord) {
        if (typeof part !== 'string' || !part)
            continue;

        // A modifier can name the side of the keyboard it is on (Control_L).
        const name = part.replace(/_[LR]$/, '');
        const modifier = SHORTCUT_MODIFIERS[name.toLowerCase()];

        if (modifier) {
            if (!modifiers.includes(modifier))
                modifiers.push(modifier);
            continue;
        }

        key = SHORTCUT_KEY_NAMES[name] || name;
    }

    if (!key)
        return '';

    // A letter is written in lower case: the Shift is a modifier of its own,
    // and GTK would read a capital letter as one more Shift.
    if (key.length === 1)
        key = key.toLowerCase();

    return modifiers.map(modifier => '<' + modifier + '>').join('') + key;
}

/**
 * toBytes:
 * The bytes of an "ay" property, however the proxy unpacked it.
 */
function toBytes(value) {
    if (!value)
        return null;
    if (value instanceof Uint8Array)
        return value;
    if (typeof value.deep_unpack === 'function')
        return toBytes(value.deep_unpack());
    if (typeof value.length === 'number')
        return Uint8Array.from(value);
    return null;
}

/**
 * MenuItem:
 * One node of a menu tree, with the dbusmenu properties the panel uses.
 */
var MenuItem = class MenuItem {
    constructor(id, properties) {
        this.id = id;
        this.properties = properties || {};
        this.children = [];
        this._readIcon();
    }

    _readIcon() {
        // Qt applications whose icons come from their own resources (MuseScore)
        // send the image itself, a PNG, in "icon-data" instead of an icon name.
        // The bytes stay off the tree the panel compares; a fingerprint of them
        // stays on it, so a changed icon still redraws the menu.
        const data = toBytes(this.properties['icon-data']);
        delete this.properties['icon-data'];
        Object.defineProperty(this, 'iconData',
            { value: data, writable: true, configurable: true });
        this.iconKey = data ? GLib.compute_checksum_for_data(GLib.ChecksumType.MD5, data) : '';
    }

    /**
     * applyProperties:
     * Take the properties the application changed and forget the ones it
     * removed, without reading the menu again.
     *
     * An application sends one signal for every item it changes - DaVinci
     * Resolve sends one for each row of a menu it is about to show - and
     * reading the whole menu on each of them keeps its own user interface busy
     * (its window goes black for a moment).  This is why a change is applied
     * where it lands.
     */
    applyProperties(properties, removed) {
        let icon = false;

        for (const name in properties || {}) {
            if (name === 'icon-data')
                icon = true;
            this.properties[name] = properties[name];
        }

        for (const name of removed || []) {
            if (name === 'icon-data')
                icon = true;
            delete this.properties[name];
        }

        if (icon)
            this._readIcon();
    }

    /**
     * setProperties:
     * Replace the item's properties with a fresh set from the application.
     *
     * Used when one menu is read again: the item keeps its identity, so the
     * panel can update its row in place instead of building the menu again.
     */
    setProperties(properties) {
        this.properties = properties || {};
        this._readIcon();
    }

    get label() {
        const value = this.properties.label;
        if (typeof value !== 'string')
            return '';

        // Qt appends the item's shortcut to its label ("Quit\tCtrl+Q"); the
        // label itself is the part before the tab.
        return value.split('\t')[0];
    }

    get type() {
        return this.properties.type || '';
    }

    get childrenDisplay() {
        return this.properties['children-display'] || '';
    }

    get enabled() {
        return this.properties.enabled !== false;
    }

    get visible() {
        return this.properties.visible !== false;
    }

    get toggleType() {
        return this.properties['toggle-type'] || '';
    }

    get toggleState() {
        const value = this.properties['toggle-state'];
        return value === 1 || value === true;
    }

    get accel() {
        if (this.properties.accel)
            return this.properties.accel;

        // The shortcut the application published, as the keys to press.  The
        // accelerator is used, so the panel follows the keyboard layout and
        // the shortcut settings of the user.
        const accel = shortcutAccel(this.properties.shortcut);
        if (accel)
            return accel;

        // The shortcut a Qt application put into the label, if any.
        const label = this.properties.label;
        if (typeof label !== 'string')
            return '';
        const tab = label.indexOf('\t');
        return tab === -1 ? '' : label.slice(tab + 1).trim();
    }

    get iconName() {
        return this.properties['icon-name'] || '';
    }
};

/**
 * MenuClient:
 * Reads the menu of one application over D-Bus.
 *
 * @busName: the application's bus name (usually its unique name)
 * @busPath: the object path it exported the menu on
 * @onChanged: called whenever the application changed its menu
 */
var MenuClient = class MenuClient {
    constructor(busName, busPath, onChanged, onItemsUpdated) {
        this._busName = busName;
        this._busPath = busPath;
        this._onChanged = onChanged || function () {};
        this._onItemsUpdated = onItemsUpdated || null;
        this._root = new MenuItem(0, {});
        this._proxy = null;
        this._refreshId = 0;
        this._refreshParents = new Set();
        this._refreshBusy = false;
        this._retryId = 0;
        this._proxyAttempts = 0;
        this._emptyAttempts = 0;
        this._destroyed = false;
        this._lastLayout = null;
        this._items = new Map();
        this._notifyId = 0;
        this._signalIds = [];
        this._errorLogged = false;
        this._aboutToShowBusy = false;
        this._queuedAboutToShow = null;

        this._openProxy();
    }

    getRoot() {
        return this._root;
    }

    /**
     * getItem:
     * The item of the current tree with @id, or undefined.
     */
    getItem(id) {
        return this._items.get(id);
    }

    /**
     * Connect to the application's menu object, retrying while it does not
     * exist yet.  Without the retry a window that registered its menu before
     * the object was exported stayed without menus until the focus changed.
     */
    _openProxy() {
        if (this._destroyed)
            return;

        this._proxy = new MenuProxy(
            Gio.DBus.session, this._busName, this._busPath,
            (proxy, error) => {
                if (this._destroyed)
                    return;
                if (error) {
                    this._proxy = null;
                    this._retryProxy(error.message);
                    return;
                }
                this._connectSignals();
                this._proxyAttempts = 0;
                this.refresh();
            });
    }

    _retryProxy(message) {
        if (this._retryId)
            return;

        if (this._proxyAttempts >= RETRY_ATTEMPTS) {
            global.log('Global Menu: cannot read menus of ' + this._busName + ': ' + message);
            return;
        }

        this._proxyAttempts++;
        this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_INTERVAL_MS, () => {
            this._retryId = 0;
            this._openProxy();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * refresh:
     * Read the menu again, or only the subtree of @parentId.
     *
     * Reading a single menu after AboutToShow keeps a large menu bar cheap:
     * DaVinci Resolve's holds 1683 rows, and reading and rebuilding all of
     * them just because one menu was shown took about a second before its
     * shortcuts and greyed rows appeared.  The subtree is merged into the
     * existing items, so their identity is kept and the rows of an open menu
     * can be updated in place.
     */
    refresh(parentId, onDone) {
        if (!this._proxy || this._destroyed) {
            if (onDone)
                onDone();
            return;
        }

        parentId = parentId || 0;
        let finished = false;
        const done = () => {
            if (finished)
                return;
            finished = true;
            if (onDone)
                onDone();
        };

        this._proxy.GetLayoutRemote(parentId, -1, [], (result, error) => {
            if (this._destroyed) {
                done();
                return;
            }
            if (error) {
                if (parentId !== 0) {
                    // An exporter may only serve the whole tree from the root.
                    this.refresh(0, done);
                    return;
                }
                // The window registered a menu that is not being served yet:
                // ask again shortly, as for one that is still empty.
                if (this._emptyAttempts < RETRY_ATTEMPTS) {
                    this._retryEmpty();
                } else if (!this._errorLogged) {
                    this._errorLogged = true;
                    global.log('Global Menu: reading the menu of ' + this._busName +
                               ' failed: ' + error.message);
                }
                done();
                return;
            }
            this._errorLogged = false;
            const layout = unwrap(result[1]);

            if (parentId !== 0) {
                const parent = this._items.get(parentId);
                if (parent && layout && layout[0] === parentId) {
                    this._reconcile(parent, layout);
                    this._emptyAttempts = 0;
                    this._notifyIfChanged();
                    done();
                    return;
                }
                // The menu is gone, or the answer was another node: read the
                // whole tree, which repairs the top level as well.
                this.refresh(0, done);
                return;
            }

            this._items = new Map();
            const root = this._build(layout);

            // A menu that is served but still empty is being filled in; ask
            // again shortly rather than show nothing.
            if (root.children.length === 0)
                this._retryEmpty();
            else
                this._emptyAttempts = 0;

            this._root = root;
            this._notifyIfChanged();
            done();
        });
    }

    /**
     * _reconcile:
     * Put a freshly read subtree into an item that already exists.
     *
     * Items whose ids are still there are updated in place and keep their
     * identity; added items are built, and removed ones are forgotten.
     */
    _reconcile(item, node) {
        const [, properties, children] = node;
        item.setProperties(unwrapProperties(properties));

        const oldById = new Map();
        for (const child of item.children || [])
            oldById.set(child.id, child);

        const next = [];
        for (const childNode of children || []) {
            const childLayout = unwrap(childNode);
            const id = childLayout[0];
            const existing = oldById.get(id);
            if (existing) {
                oldById.delete(id);
                this._reconcile(existing, childLayout);
                next.push(existing);
            } else {
                next.push(this._build(childLayout));
            }
        }

        for (const child of oldById.values())
            this._forget(child);
        item.children = next;
    }

    _forget(item) {
        this._items.delete(item.id);
        for (const child of item.children || [])
            this._forget(child);
    }

    /**
     * _notifyIfChanged:
     * Redraw the panel when the tree really differs.  Applications send a
     * change for every little thing; the panel is not redrawn for the same
     * tree twice.
     */
    _notifyIfChanged() {
        let text;
        try {
            text = JSON.stringify(this._root);
        } catch (e) {
            // The description is only used to skip a redraw that would change
            // nothing.  If it cannot be made, the panel is redrawn: an update
            // that never arrives is worse than one that is not needed.
            this._lastLayout = null;
            this._onChanged();
            return;
        }

        if (text === this._lastLayout)
            return;
        this._lastLayout = text;
        this._onChanged();
    }

    /**
     * _applyUpdates:
     * Put a signal's property changes into the tree.
     *
     * Returns TRUE when the tree has to be read again: an item the signal does
     * not know (it was just added) changed, or an item became a submenu.
     */
    _applyUpdates(updated, removed) {
        let readAgain = false;
        const changed = [];

        for (const entry of updated || []) {
            const id = entry[0];
            const item = this._items.get(id);
            const properties = unwrapProperties(entry[1]);

            if (item === undefined) {
                readAgain = true;
                continue;
            }
            if ('children-display' in properties)
                readAgain = true;
            item.applyProperties(properties, null);
            changed.push(id);
        }

        for (const entry of removed || []) {
            const id = entry[0];
            const item = this._items.get(id);

            if (item !== undefined) {
                item.applyProperties(null, unwrap(entry[1]));
                changed.push(id);
            }
        }

        if (changed.length && this._onItemsUpdated)
            this._onItemsUpdated(changed);

        return readAgain;
    }

    /**
     * _scheduleNotify:
     * One redraw for a burst of changes, not one for each of them.
     */
    _scheduleNotify() {
        if (this._notifyId || this._destroyed)
            return;

        this._notifyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
            this._notifyId = 0;
            this._notifyIfChanged();
            return GLib.SOURCE_REMOVE;
        });
    }

    _retryEmpty() {
        if (this._retryId || this._emptyAttempts >= RETRY_ATTEMPTS)
            return;

        this._emptyAttempts++;
        this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_INTERVAL_MS, () => {
            this._retryId = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    sendEvent(id, eventId, data, timestamp) {
        if (!this._proxy || this._destroyed)
            return;
        this._proxy.EventRemote(id, eventId, data || new GLib.Variant('i', 0), timestamp || 0,
            () => {});
    }

    aboutToShow(id, accept) {
        if (!this._proxy || this._destroyed)
            return;
        // Only one query may be on its way to the application at a time.
        // DaVinci Resolve does not answer a query quickly, and overlapping
        // queries for menus that were already left can leave it holding the
        // keyboard for the whole desktop.  The latest waiting query replaces
        // an older one: the older menu is no longer on the screen then.
        if (this._aboutToShowBusy) {
            this._queuedAboutToShow = { id, accept };
            return;
        }
        this._sendAboutToShow(id, accept);
    }

    _sendAboutToShow(id, accept) {
        this._aboutToShowBusy = true;
        this._proxy.AboutToShowRemote(id, (result, error) => {
            this._aboutToShowBusy = false;
            if (!this._destroyed) {
                if (!error && result && result[0] && (!accept || accept()))
                    this._scheduleRefresh(id);

                const next = this._queuedAboutToShow;
                this._queuedAboutToShow = null;
                if (next && (!next.accept || next.accept()))
                    this._sendAboutToShow(next.id, next.accept);
            }
        });
    }

    /**
     * cancelRefresh:
     * Drop a subtree read that has not started yet, for a menu that closed.
     */
    cancelRefresh(parentId) {
        if (parentId)
            this._refreshParents.delete(parentId);
    }

    /**
     * cancelSubtreeRefreshes:
     * Drop all pending subtree reads.  A whole-tree read is kept.
     */
    cancelSubtreeRefreshes() {
        for (const parentId of Array.from(this._refreshParents)) {
            if (parentId !== 0)
                this._refreshParents.delete(parentId);
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._refreshId) {
            GLib.source_remove(this._refreshId);
            this._refreshId = 0;
        }
        this._refreshParents.clear();
        this._refreshBusy = false;
        this._aboutToShowBusy = false;
        this._queuedAboutToShow = null;
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }
        if (this._notifyId) {
            GLib.source_remove(this._notifyId);
            this._notifyId = 0;
        }
        if (this._proxy) {
            for (const id of this._signalIds)
                this._proxy.disconnectSignal(id);
            this._signalIds = [];
            this._proxy = null;
        }
        this._root = new MenuItem(0, {});
        this._lastLayout = null;
    }

    _connectSignals() {
        this._signalIds.push(this._proxy.connectSignal('LayoutUpdated',
            () => this._scheduleRefresh()));
        // A property update is applied where it lands: the application that
        // sends one for every row keeps its menu in memory here.
        this._signalIds.push(this._proxy.connectSignal('ItemsPropertiesUpdated',
            (proxy, sender, parameters) => {
                if (this._applyUpdates(parameters[0], parameters[1]))
                    this._scheduleRefresh();
                else
                    this._scheduleNotify();
            }));
    }

    /**
     * _scheduleRefresh:
     * Read the whole tree, or only @parentId's menu, after a short pause that
     * puts a burst of changes into one read.  Reads run one after another, so
     * a subtree read can never race with a whole-tree read.
     */
    _scheduleRefresh(parentId) {
        if (this._destroyed)
            return;

        parentId = parentId || 0;
        if (parentId === 0) {
            this._refreshParents.clear();
            this._refreshParents.add(0);
        } else if (!this._refreshParents.has(0)) {
            this._refreshParents.add(parentId);
        }
        this._kickRefresh();
    }

    _kickRefresh() {
        if (this._destroyed || this._refreshId || this._refreshBusy
                || this._refreshParents.size === 0)
            return;
        this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
            this._refreshId = 0;
            this._runNextRefresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _runNextRefresh() {
        if (this._destroyed || this._refreshBusy || this._refreshParents.size === 0)
            return;

        const parents = Array.from(this._refreshParents);
        let parentId;
        if (parents.includes(0)) {
            parentId = 0;
            this._refreshParents.clear();
        } else {
            parentId = parents[0];
            this._refreshParents.delete(parentId);
        }

        this._refreshBusy = true;
        this.refresh(parentId, () => {
            this._refreshBusy = false;
            if (this._destroyed)
                return;
            if (this._refreshParents.size > 0)
                this._kickRefresh();
        });
    }

    _build(node) {
        const [id, properties, children] = node;
        const item = new MenuItem(id, unwrapProperties(properties));
        this._items.set(id, item);
        for (const child of children || [])
            item.children.push(this._build(unwrap(child)));
        return item;
    }
};
