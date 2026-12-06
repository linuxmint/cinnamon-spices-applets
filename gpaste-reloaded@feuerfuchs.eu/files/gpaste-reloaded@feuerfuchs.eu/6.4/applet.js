const uuid = "gpaste-reloaded@feuerfuchs.eu";

const Util          = imports.misc.util;
const St            = imports.gi.St;
const GLib          = imports.gi.GLib;
const Clutter       = imports.gi.Clutter;
const Main          = imports.ui.main;
const PopupMenu     = imports.ui.popupMenu;
const Applet        = imports.ui.applet;
const Settings      = imports.ui.settings;
const ModalDialog   = imports.ui.modalDialog;
const SignalManager = imports.misc.signalManager;

let GPaste; // Will be assigned in entry point

// Motion (ms)
const ROW_TIME      = 220;
const ROW_STAGGER   = 16;
const ANIMATED_ROWS = 14;
const COLLAPSE_TIME = 180;
const SCROLL_TIME   = 160;

// Automatic paste: delay so the focus is back in the window, and the keys to send
const PASTE_DELAY   = 160;
const PASTE_KEYS    = {
    'ctrl-v':       [Clutter.KEY_Control_L, Clutter.KEY_v],
    'shift-insert': [Clutter.KEY_Shift_L,   Clutter.KEY_Insert],
    'ctrl-shift-v': [Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_v]
};

const _                        = require('./__init__')._;
const GPasteSearchItem         = require('./GPasteSearchItem');
const GPasteHistoryItem        = require('./GPasteHistoryItem');
const GPasteHistoryListItem    = require('./GPasteHistoryListItem');
const GPasteNewItemDialog      = require('./GPasteNewItemDialog');
const GPasteNotInstalledDialog = require('./GPasteNotInstalledDialog');

//
// Entry point
// ------------------------------------------------------------------------------------------------------

function main(metadata, orientation, panel_height, instance_id) {
    try {
        GPaste = imports.gi.GPaste;
        
        return new GPasteApplet(orientation, panel_height, instance_id);
    } catch(e) {
        return new GPasteFallbackApplet(orientation, panel_height, instance_id);
    }
};

//
// Debug logging
// ------------------------------------------------------------------------------------------------------
function debugLog(...args) {
   // Un-comment the line blow to enable debug logging
   //global.log(...args);
}

class GPasteFallbackApplet extends Applet.TextApplet {
    constructor(orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        
        try {
            //
            // Applet icon

            this.set_applet_label(_("[GPaste is not installed]"));

            //
            // Dialogs

            this.dExplanation = new GPasteNotInstalledDialog.GPasteNotInstalledDialog();
            //this.dExplanation.open(global.get_current_time());
        }
        catch (e) {
            global.logError(e);
        }
    }

    on_applet_clicked(event) {
        this.dExplanation.open(global.get_current_time());
    }
}

//
// Applet
// ------------------------------------------------------------------------------------------------------

class GPasteApplet extends Applet.IconApplet {
    constructor(orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        
        try {
            //
            // Applet icon

            this.set_applet_icon_symbolic_name("xsi-edit-paste-symbolic");
            this.set_applet_tooltip(_("GPaste clipboard"));
            Main.systrayManager.registerRole("gpaste-applet", uuid);

            //
            // Context menu items

            this.cmitemUI            = new PopupMenu.PopupIconMenuItem(_("GPaste Main Program"), "xsi-edit-paste-symbolic", St.IconType.SYMBOLIC);
            this.cmitemUI.connect('activate', () => this.openUI());

            this.cmsep               = new PopupMenu.PopupSeparatorMenuItem();

            this.cmitemSelectHistory = new PopupMenu.PopupSubMenuMenuItem(_("Select History"));

            //
            // Primary menu

            this.menuManager          = new PopupMenu.PopupMenuManager(this);
            this.menu                 = new Applet.AppletPopupMenu(this, orientation);
            this.menuManager.addMenu(this.menu);

            this.mitemTrack           = new PopupMenu.PopupSwitchMenuItem(_("Track clipboard changes"), true);
            this.mitemTrack.connect('toggled', () => this.toggleDaemon());

            this.mitemSearch          = new GPasteSearchItem.GPasteSearchItem();
            this.mitemSearch.connect('text-changed', (a, text) =>  this.search(text));

            this.msepTop              = new PopupMenu.PopupSeparatorMenuItem();

            // Pinned texts and history rows share one scrollable list
            this.mitemPinnedTitle     = new PopupMenu.PopupMenuItem(_("Pinned"), { reactive: false });
            this.mitemPinnedTitle.actor.add_style_class_name('gpaste-section-title');
            this.msecPinned           = new PopupMenu.PopupMenuSection();
            this.msepPinned           = new PopupMenu.PopupSeparatorMenuItem();
            this.msecHistory          = new PopupMenu.PopupMenuSection();

            this.mitemHistoryIsEmpty  = new PopupMenu.PopupMenuItem(_("(Empty)"));
            this.mitemHistoryIsEmpty.setSensitive(false);

            this.mitemNoSearchResults = new PopupMenu.PopupMenuItem(_("(No results)"));
            this.mitemNoSearchResults.setSensitive(false);

            this.msepBottom           = new PopupMenu.PopupSeparatorMenuItem();

            this.mitemNewItem         = new PopupMenu.PopupIconMenuItem(_("New item"), "list-add", St.IconType.SYMBOLIC);
            this.mitemNewItem.connect('activate', () => this.showNewItemDialog());

            this.mitemEmptyHistory    = new PopupMenu.PopupIconMenuItem(_("Empty history"), "edit-clear-all", St.IconType.SYMBOLIC);
            this.mitemEmptyHistory.connect('activate', () => this.emptyHistory());

            this.msepBottom2          = new PopupMenu.PopupSeparatorMenuItem();

            this.mitemUI              = new PopupMenu.PopupIconMenuItem(_("GPaste Main Program"), "edit-paste", St.IconType.SYMBOLIC);
            this.mitemUI.connect('activate', () => this.openUI());

            //
            // Dialogs

            this.dNewItem             = new GPasteNewItemDialog.GPasteNewItemDialog(text => {
                this._client.add(text, (client, result) => {
                    this._client.add_finish(result);
                });
            });

            //
            // Applet settings

            this._appletSettings = new Settings.AppletSettings(this, uuid, instance_id);

            this._appletSettings.bind("always-show-icon",      "alwaysShowIcon",      this._onDisplaySettingsUpdated);
            this._appletSettings.bind("display-track-switch",  "displayTrackSwitch",  this._onDisplaySettingsUpdated);
            this._appletSettings.bind("display-new-item",      "displayNewItem",      this._onDisplaySettingsUpdated);
            this._appletSettings.bind("display-searchbar",     "displaySearchBar",    this._onDisplaySettingsUpdated);
            this._appletSettings.bind("display-gpaste-ui",     "displayGPasteUI",     this._onDisplaySettingsUpdated);
            this._appletSettings.bind("display-empty-history", "displayEmptyHistory", this._onDisplaySettingsUpdated);
            this._appletSettings.bind("reverse-history-order", "reverseHistory", this._onDisplaySettingsUpdated);
            this._appletSettings.bind("show-pinned",           "showPinned",          this._onDisplaySettingsUpdated);
            this._appletSettings.bind("pinned-items",          "pinnedItems",         () => this._render());
            this._appletSettings.bind("show-image-previews",   "showImagePreviews",   this._onDisplaySettingsUpdated);
            this._appletSettings.bind("image-preview-size",    "imagePreviewSize",    this._onDisplaySettingsUpdated);
            this._appletSettings.bind("max-list-height",       "maxListHeight",       this._onDisplaySettingsUpdated);
            this._appletSettings.bind("animate",               "animate");
            this._appletSettings.bind("auto-paste",            "autoPaste");
            this._appletSettings.bind("paste-keys",            "pasteKeys");

            this._appletSettings.bind("kb-show-history", "kbShowHistory", this._onKeybindingUpdated);
            this._onKeybindingUpdated();

            //
            // Create GPaste Client

            this._clientSettings   = new GPaste.Settings();
            this._historyName      = "";
            this._history          = [];        // Current history: [{ uuid, value }], newest first
            this._itemInfo         = new Map(); // uuid -> { kind, path } of items that may not be plain text
            this._historyDirty     = true;
            this._loadSerial       = 0;
            this._query            = "";
            this._historyItems     = [];        // Pool of history rows
            this._pinnedItems      = [];        // Pool of pinned rows
            this._historyListItems = [];
            this._timeouts         = new Set();
            this._signalManager    = new SignalManager.SignalManager(null);

            GPaste.Client.new( (obj, result) => {
                this._client = GPaste.Client.new_finish(result);

                //
                // Watch client signals

                // Client
                this._signalManager.connect(this._client, 'update',         this._onClientUpdate.bind(this));
                this._signalManager.connect(this._client, 'show-history',   this._onClientShowHistory.bind(this));
                this._signalManager.connect(this._client, 'switch-history', this._onClientSwitchHistory.bind(this));
                this._signalManager.connect(this._client, 'tracking',       this._onClientTracking.bind(this));
                this._signalManager.connect(this._client, 'delete-history', this._onClientDeleteHistory.bind(this));

                // Client settings
                this._signalManager.connect(this._clientSettings, 'changed::max-displayed-history-size', () => this._render());
                this._signalManager.connect(this._clientSettings, 'changed::element-size', () => this._render());

                //
                // Init

                // Get tracking status
                this.mitemTrack.setToggleState(this._client.is_active());

                // Get current history name
                this._client.get_history_name( (client, result) => {
                    this._historyName = this._client.get_history_name_finish(result);

                    // Get history list
                    this._client.list_histories(this._onClientHistoriesListed.bind(this));

                    // Load history and populate applet
                    this._populateMenus();
                    this.refresh();
                });
            });

            //
            // Events

            this.menu.connect('open-state-changed', (menu, open) => {
                if (open) {
                    this._updateListHeight();
                    this._scrollTo(0, false);
                    if (this.displaySearchBar) {
                        global.stage.set_key_focus(this.mitemSearch.entry);
                    }
                    if (this._historyDirty) {
                        this._hideRows();
                        this.refresh(() => this._animateRowsIn());
                    } else {
                        this._animateRowsIn();
                    }
                    this.actor.visible = true;
                } else {
                    this.mitemSearch.reset();
                    this.actor.visible = this.alwaysShowIcon;
                }
            });

            // Keyboard: arrows, Enter, Escape and Alt+1..9 from the search field, typing from any row
            this.mitemSearch.entry.clutter_text.connect('key-press-event', this._onSearchKeyPress.bind(this));
            this.menu.actor.connect('key-press-event', (actor, event) => this._onMenuKeyPress(event));

            this._panelEditModeID = global.settings.connect('changed::panel-edit-mode', () => this._on_panel_edit_mode_changed());
        }
        catch (e) {
            global.logError(e);
        }
    }

    /*
     * Compares the current GPaste version with the given version string (only first 2 digits).
     * -1 = older, 0 = same, 1 = newer
     */
    _compareVersion(version) {
        version          = version.split(".");
        const curVersion = this._client.get_version().split(".");
        const maxLen     = Math.min(curVersion.length, version.length);

        for (let i = 0; i < maxLen; ++i) {
            const cv = parseInt(curVersion[i], 10);
            const v  = parseInt(version[i],    10);
            if (cv == v) {
                continue;
            }
            return ((cv < v) ? -1 : 1);
        }
        return 0;
    }

    /*
     * Applet settings were changed
     */
    _onDisplaySettingsUpdated() {
        this.mitemSearch.reset();

        this.actor.visible = this.alwaysShowIcon;
        this.mitemTrack.actor.visible        = this.displayTrackSwitch;
        this.msepTop.actor.visible           = this.displayTrackSwitch;
        this.mitemSearch.actor.visible       = this.displaySearchBar;

        this.msepBottom.actor.visible        = this.displayNewItem || this.displayGPasteUI || this.displayEmptyHistory;
        this.mitemNewItem.actor.visible      = this.displayNewItem;
        this.mitemEmptyHistory.actor.visible = this.displayEmptyHistory;

        this.msepBottom2.actor.visible       = this.displayGPasteUI;
        this.mitemUI.actor.visible           = this.displayGPasteUI;

        this._onSettingsUpdated();
    }


    /*
     * Add all necessary menu items to the menus
     */
    _populateMenus() {
        //
        // Context menu

        let i = -1;
        if (this._compareVersion("3.18") != -1) {
            this._applet_context_menu.addMenuItem(this.cmitemUI, ++i);
            this._applet_context_menu.addMenuItem(this.cmsep, ++i);
        }
        this._applet_context_menu.addMenuItem(this.cmitemSelectHistory, ++i);
        this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(), ++i);

        //
        // Primary menu

        this.menu.addMenuItem(this.mitemTrack);
        this.menu.addMenuItem(this.mitemSearch);

        this.menu.addMenuItem(this.msepTop);

        // Pinned texts and history, in a list that scrolls once it is taller than the set height
        this.msecList = new PopupMenu.PopupMenuSection();
        this.msecList.addMenuItem(this.mitemPinnedTitle);
        this.msecList.addMenuItem(this.msecPinned);
        this.msecList.addMenuItem(this.msepPinned);
        this.msecList.addMenuItem(this.msecHistory);
        this.msecList.addMenuItem(this.mitemHistoryIsEmpty);
        this.msecList.addMenuItem(this.mitemNoSearchResults);
        this.menu.addMenuItem(this.msecList);

        this._scroll = new St.ScrollView({
            style_class:       'gpaste-history-scroll vfade',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC
        });
        this.menu.box.remove_child(this.msecList.actor);
        this._scroll.add_actor(this.msecList.actor);
        this.menu.box.insert_child_above(this._scroll, this.msepTop.actor);

        this.menu.addMenuItem(this.msepBottom);

        this.menu.addMenuItem(this.mitemNewItem);
        this.menu.addMenuItem(this.mitemEmptyHistory);

        if (this._compareVersion("3.18.2") != -1) {
            this.menu.addMenuItem(this.msepBottom2);
            this.menu.addMenuItem(this.mitemUI);
        }

        //
        // Hide disabled menu items

        this._onDisplaySettingsUpdated();
    }

    _onKeybindingUpdated () {
        Main.keybindingManager.addHotKey("show-history-" + this.instance_id, this.kbShowHistory, () => {
            if (!Main.overview.visible && !Main.expo.visible) {
                this.menu.toggle();
            }
        });
    }

    /*
     * Getters
     */
    get client() {
        return this._client;
    }

    get clientSettings() {
       return this._clientSettings;
    }

    get contextMenu() {
        return this._applet_context_menu;
    }

    /*
     * Number of characters shown per row (GPaste's "element-size" setting)
     */
    get textLength() {
        return this._clientSettings.get_element_size();
    }

    //
    // History
    // ---------------------------------------------------------------------------------

    /*
     * Reload the current history from GPaste, then redraw the list
     */
    refresh (then) {
        if (!this._client) {
            return;
        }

        const serial = ++this._loadSerial;
        const done = (history) => {
            if (serial != this._loadSerial) {
                return; // A newer load has started
            }
            this._history      = history;
            this._historyDirty = false;

            // Forget what is known about items that are gone
            const uuids = new Set(history.map(entry => entry.uuid));
            for (const uuid of this._itemInfo.keys()) {
                if (!uuids.has(uuid)) {
                    this._itemInfo.delete(uuid);
                }
            }

            this._render();
            if (then) {
                then();
            }
        };

        if (typeof this._client.get_history !== 'function') {
            this._loadByIndex(done);
            return;
        }

        // One call for the whole history: rows and search need no further round trip
        this._client.get_history((client, result) => {
            let items;
            try {
                items = client.get_history_finish(result);
            } catch (e) {
                global.logError(e);
                this._loadByIndex(done);
                return;
            }
            if (items.length > 0 && typeof items[0].get_uuid !== 'function') {
                this._loadByIndex(done);
                return;
            }
            done(items.map(item => ({ uuid: item.get_uuid(), value: item.get_value() })));
        });
    }

    /*
     * Fallback: read the displayed part of the history one item at a time
     */
    _loadByIndex(done) {
        this._client.get_history_size(this._historyName, (client, result) => {
            const size  = Math.min(client.get_history_size_finish(result),
                                   this._clientSettings.get_max_displayed_history_size());
            const items = new Array(size);
            let   left  = size;

            if (size == 0) {
                done([]);
                return;
            }
            for (let i = 0; i < size; ++i) {
                client.get_element_at_index(i, (c, res) => {
                    try {
                        const item = c.get_element_at_index_finish(res);
                        items[i] = { uuid: item.get_uuid(), value: item.get_value() };
                    } catch (e) {
                        global.logError(e);
                    }
                    if (--left == 0) {
                        done(items.filter(item => !!item));
                    }
                });
            }
        });
    }

    /*
     * Kind and file of an item whose text says it may be an image or a password (null until known)
     */
    getItemInfo(entry) {
        if (!entry.uuid || !entry.value.startsWith('[')) {
            return null;
        }

        let info = this._itemInfo.get(entry.uuid);
        if (info) {
            return info;
        }

        info = { kind: 0, path: null };
        this._itemInfo.set(entry.uuid, info);

        this._client.get_element_kind(entry.uuid, (client, result) => {
            try {
                info.kind = client.get_element_kind_finish(result);
            } catch (e) {
                return;
            }
            if (info.kind != GPasteHistoryItem.KIND_IMAGE) {
                this._queueRender();
                return;
            }
            client.get_raw_element(entry.uuid, (c, res) => {
                try {
                    info.path = c.get_raw_element_finish(res);
                } catch (e) {
                    global.logError(e);
                }
                this._queueRender();
            });
        });

        return info;
    }

    _queueRender() {
        if (this._renderQueued) {
            return;
        }
        this._renderQueued = true;
        this._addTimeout(0, () => {
            this._renderQueued = false;
            this._render();
        });
    }

    /*
     * Show the history (filtered by the search words) and the pinned texts
     */
    _render() {
        if (!this._client || !this.msecList) {
            return;
        }

        const words   = this._query.toLowerCase().split(/\s+/).filter(word => word.length > 0);
        const matches = text => {
            const lower = text.toLowerCase();
            return words.every(word => lower.includes(word));
        };
        const current = this._history.length > 0 ? this._history[0] : null;

        const pinnedTexts = Array.isArray(this.pinnedItems) ? this.pinnedItems : [];
        this._pinnedSet   = new Set(pinnedTexts);

        //
        // History

        const limit = this._clientSettings.get_max_displayed_history_size();
        const shown = [];
        for (const entry of this._history) {
            if (shown.length >= limit) {
                break;
            }
            if (words.length == 0 || matches(entry.value)) {
                shown.push(entry);
            }
        }
        if (this.reverseHistory) {
            shown.reverse();
        }

        this._fillRows(this._historyItems, this.msecHistory, false, shown, Math.max(limit, 0),
                       entry => current != null && entry.uuid == current.uuid, words);

        //
        // Pinned texts

        const pinned = this.showPinned ? pinnedTexts.filter(text => words.length == 0 || matches(text)) : [];
        this._fillRows(this._pinnedItems, this.msecPinned, true, pinned.map(text => ({ uuid: null, value: text })),
                       pinned.length, entry => current != null && entry.value == current.value, words);

        this.mitemPinnedTitle.actor.visible = pinned.length > 0;
        this.msepPinned.actor.visible       = pinned.length > 0;

        //
        // Placeholders

        if (words.length == 0) {
            this.mitemNoSearchResults.actor.hide();
            this.mitemHistoryIsEmpty.actor.visible = (shown.length == 0);
        } else {
            this.mitemHistoryIsEmpty.actor.hide();
            this.mitemNoSearchResults.actor.visible = (shown.length == 0 && pinned.length == 0);
        }
    }

    /*
     * Bind a pool of rows to entries, creating rows as needed and dropping those beyond "keep"
     */
    _fillRows(pool, section, pinnedRows, entries, keep, isCurrent, words) {
        while (pool.length < entries.length) {
            const row = new GPasteHistoryItem.GPasteHistoryItem(this, pinnedRows);
            section.addMenuItem(row);
            pool.push(row);
        }
        while (pool.length > Math.max(keep, entries.length)) {
            pool.pop().destroy();
        }
        pool.forEach((row, i) => {
            const entry = (i < entries.length) ? entries[i] : null;
            row.setEntry(entry, words, entry != null && isCurrent(entry));
        });
    }

    /*
     * Visible rows, top to bottom
     */
    _visibleRows() {
        return this._pinnedItems.concat(this._historyItems).filter(row => row.entry && row.actor.visible);
    }

    /*
     * Search the history for the given string (every word must match, in any order)
     */
    search(searchStr) {
        this._query = searchStr;
        this._render();
        this._scrollTo(0, false);
    }

    //
    // Pinned texts
    // ---------------------------------------------------------------------------------

    isPinned(text) {
        return this._pinnedSet ? this._pinnedSet.has(text) : false;
    }

    togglePin(text) {
        const list  = Array.isArray(this.pinnedItems) ? this.pinnedItems.slice() : [];
        const index = list.indexOf(text);
        if (index >= 0) {
            list.splice(index, 1);
        } else {
            list.unshift(text);
        }

        this._appletSettings.setValue("pinned-items", list);
        this.pinnedItems = list;
        this._render();

        if (index < 0) {
            const row = this._pinnedItems.find(r => r.entry && r.entry.value == text);
            if (row) {
                this._easeIn(row.actor);
            }
        }
    }

    //
    // Selecting and pasting
    // ---------------------------------------------------------------------------------

    /*
     * Put the entry in the clipboard, close the menu and paste it if the user asked for it
     */
    activateEntry(entry, pinnedRow) {
        const then = (finish) => (client, result) => {
            try {
                client[finish](result);
            } catch (e) {
                global.logError(e);
                return;
            }
            this._pasteSoon();
        };

        if (pinnedRow) {
            const known = this._history.find(e => e.value == entry.value);
            if (known) {
                this._client.select(known.uuid, then('select_finish'));
            } else {
                this._client.add(entry.value, then('add_finish'));
            }
        } else {
            this._client.select(entry.uuid, then('select_finish'));
        }

        this.menu.close();
    }

    /*
     * Send the paste keys to the window that gets the focus back once the menu is closed
     */
    _pasteSoon() {
        if (!this.autoPaste) {
            return;
        }

        this._addTimeout(PASTE_DELAY, () => {
            const keys = PASTE_KEYS[this.pasteKeys] || PASTE_KEYS['ctrl-v'];
            if (!this._virtualKeyboard) {
                const seat = Clutter.get_default_backend().get_default_seat();
                this._virtualKeyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            }
            const time = Clutter.get_current_event_time();
            keys.forEach(key => this._virtualKeyboard.notify_keyval(time, key, Clutter.KeyState.PRESSED));
            keys.slice().reverse().forEach(key => this._virtualKeyboard.notify_keyval(time, key, Clutter.KeyState.RELEASED));
        });
    }

    //
    // Keyboard
    // ---------------------------------------------------------------------------------

    /*
     * Alt+1 ... Alt+9 select the n-th visible row
     */
    _handleQuickKey(event) {
        const state  = event.get_state();
        const symbol = event.get_key_symbol();
        if ((state & Clutter.ModifierType.MOD1_MASK) == 0) {
            return false;
        }

        let n = -1;
        if (symbol >= Clutter.KEY_1 && symbol <= Clutter.KEY_9) {
            n = symbol - Clutter.KEY_1;
        } else if (symbol >= Clutter.KEY_KP_1 && symbol <= Clutter.KEY_KP_9) {
            n = symbol - Clutter.KEY_KP_1;
        }
        const rows = this._visibleRows();
        if (n < 0 || n >= rows.length) {
            return false;
        }
        rows[n].activate(event);
        return true;
    }

    _onSearchKeyPress(actor, event) {
        const symbol = event.get_key_symbol();

        if (this._handleQuickKey(event)) {
            return Clutter.EVENT_STOP;
        }

        const rows = this._visibleRows();
        if (symbol == Clutter.KEY_Down || symbol == Clutter.KEY_KP_Down) {
            if (rows.length > 0) {
                rows[0].actor.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
        } else if (symbol == Clutter.KEY_Return || symbol == Clutter.KEY_KP_Enter) {
            if (rows.length > 0) {
                rows[0].activate(event);
            }
            return Clutter.EVENT_STOP;
        } else if (symbol == Clutter.KEY_Escape && this.mitemSearch.getText() != "") {
            this.mitemSearch.reset();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    /*
     * Key pressed on a row: move between rows, and send typed text to the search field
     */
    onRowKeyPress(row, event) {
        const symbol = event.get_key_symbol();
        const state  = event.get_state();

        if (this._handleQuickKey(event)) {
            return true;
        }

        const rows  = this._visibleRows();
        const index = rows.indexOf(row);

        if (symbol == Clutter.KEY_Up || symbol == Clutter.KEY_KP_Up) {
            if (index > 0) {
                rows[index - 1].actor.grab_key_focus();
                return true;
            }
            if (index == 0 && this.displaySearchBar) {
                global.stage.set_key_focus(this.mitemSearch.entry);
                this._scrollTo(0, true);
                return true;
            }
        } else if (symbol == Clutter.KEY_Down || symbol == Clutter.KEY_KP_Down) {
            if (index >= 0 && index < rows.length - 1) {
                rows[index + 1].actor.grab_key_focus();
                return true;
            }
        } else if (symbol == Clutter.KEY_Home && rows.length > 0) {
            rows[0].actor.grab_key_focus();
            return true;
        } else if (symbol == Clutter.KEY_End && rows.length > 0) {
            rows[rows.length - 1].actor.grab_key_focus();
            return true;
        } else if (this.displaySearchBar &&
                   (state & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK |
                             Clutter.ModifierType.SUPER_MASK)) == 0) {
            const text = event.get_key_unicode();
            if (text && text.length > 0 && text.charCodeAt(0) >= 32 && text.charCodeAt(0) != 127) {
                const entry = this.mitemSearch.entry;
                entry.set_text(entry.get_text() + text);
                global.stage.set_key_focus(entry);
                entry.clutter_text.set_cursor_position(-1);
                return true;
            }
        }

        return false;
    }

    _onMenuKeyPress(event) {
        return this._handleQuickKey(event) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    //
    // Scrolling and motion
    // ---------------------------------------------------------------------------------

    _updateListHeight() {
        if (!this._scroll) {
            return;
        }
        const monitor = Main.layoutManager.findMonitorForActor(this.actor) || Main.layoutManager.primaryMonitor;
        const height  = Math.round(monitor.height * Math.max(20, Math.min(90, this.maxListHeight)) / 100 / global.ui_scale);
        this._scroll.style = 'max-height: ' + height + 'px;';
    }

    _scrollTo(value, animate) {
        if (!this._scroll) {
            return;
        }
        const adjustment = this._scroll.get_vscroll_bar().get_adjustment();
        if (animate && this.animate && typeof adjustment.ease === 'function') {
            adjustment.ease(value, { duration: SCROLL_TIME, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
        } else {
            adjustment.set_value(value);
        }
    }

    /*
     * Keep a row that got the keyboard focus inside the visible part of the list
     */
    scrollToItem(row) {
        if (!this._scroll) {
            return;
        }

        // Position of the row inside the scrolled list
        let y = 0, actor = row.actor;
        while (actor && actor != this.msecList.actor) {
            y += actor.get_allocation_box().y1;
            actor = actor.get_parent();
        }
        if (!actor) {
            return;
        }

        const adjustment = this._scroll.get_vscroll_bar().get_adjustment();
        const box        = this._scroll.get_allocation_box();
        const viewHeight = box.y2 - box.y1;
        const rowHeight  = row.actor.get_height();
        const current    = adjustment.get_value();
        const margin     = rowHeight;
        let   target     = current;

        if (y - margin < current) {
            target = y - margin;
        } else if (y + rowHeight + margin > current + viewHeight) {
            target = y + rowHeight + margin - viewHeight;
        }
        target = Math.max(0, Math.min(target, adjustment.upper - adjustment.page_size));
        if (target != current) {
            this._scrollTo(target, true);
        }
    }

    /*
     * Rows slide in one after the other when the menu opens
     */
    _animateRowsIn() {
        if (!this.animate) {
            return;
        }
        this._visibleRows().slice(0, ANIMATED_ROWS).forEach((row, i) => {
            const actor = row.actor;
            actor.remove_all_transitions();
            actor.opacity       = 0;
            actor.translation_y = -6;
            actor.ease({
                opacity:       255,
                translation_y: 0,
                delay:         i * ROW_STAGGER,
                duration:      ROW_TIME,
                mode:          Clutter.AnimationMode.EASE_OUT_CUBIC
            });
        });
    }

    /*
     * Rows start hidden while the menu opens with a history that is being read again
     */
    _hideRows() {
        if (!this.animate) {
            return;
        }
        this._visibleRows().slice(0, ANIMATED_ROWS).forEach(row => row.actor.opacity = 0);

        // Should GPaste not answer, show the rows anyway
        this._addTimeout(500, () => {
            this._visibleRows().forEach(row => {
                if (row.actor.opacity == 0 && !row.actor.get_transition('opacity')) {
                    row.actor.opacity = 255;
                }
            });
        });
    }

    _easeIn(actor) {
        if (!this.animate) {
            return;
        }
        actor.remove_all_transitions();
        actor.opacity       = 0;
        actor.translation_x = -12;
        actor.ease({
            opacity:       255,
            translation_x: 0,
            duration:      ROW_TIME,
            mode:          Clutter.AnimationMode.EASE_OUT_CUBIC
        });
    }

    /*
     * Fold a row away, then call "done"
     */
    collapse(actor, done) {
        if (!this.animate) {
            done();
            return;
        }
        actor.remove_all_transitions();
        actor.set_height(actor.get_height());
        actor.ease({
            opacity:   0,
            height:    0,
            duration:  COLLAPSE_TIME,
            mode:      Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: () => done()
        });
    }

    _addTimeout(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
    }

    //
    // Actions
    // ---------------------------------------------------------------------------------

    /*
     * Toggle GPaste's tracking status
     */
    toggleDaemon () {
        this._client.track(this.mitemTrack.state, null);
    }

    /*
     * Select another history
     */
    selectHistory(name) {
        this._client.switch_history(name, (client, result) => {
            this._client.switch_history_finish(result);
        });
    }

    /*
     * Empty the history
     */
    emptyHistory() {
        new ModalDialog.ConfirmDialog(_("Do you really want to empty the current history?"), () => {
            this._client.empty_history(this._historyName, null);
        }).open(global.get_current_time());
    }

    /*
     * Open GPaste's own GUI
     */
    openUI() {
        try {
            GPaste.util_spawn('Ui');
        }
        catch (e) { // Native approach didn't work, try alternative
            Util.spawnCommandLine("gpaste-client ui");
        }
    }

    /*
     *
     */
    showNewItemDialog() {
        this.dNewItem.open(global.get_current_time());
    }

    //
    // Events
    // ---------------------------------------------------------------------------------

    /*
     * The history has changed
     */
    _onClientUpdate(client, action, target, position) {
        debugLog("[" + uuid + "] Client event: _onClientUpdate");

        // While the menu is closed, the history is read again when it opens
        if (this.menu.isOpen) {
            this.refresh();
        } else {
            this._historyDirty = true;
        }
    }

    /*
     * GPaste returned the list of histories
     */
    _onClientHistoriesListed(client, result) {
        debugLog("[" + uuid + "] Client event: _onClientHistoriesListed");

        const histories = this._client.list_histories_finish(result);

        for (let n in this._historyListItems) {
            this._historyListItems[n].destroy();
            delete this._historyListItems[n];
        }

        histories.forEach((name, index) => {
            if (name == "") return;

            const item = new GPasteHistoryListItem.GPasteHistoryListItem(this, name);

            if (name == this._historyName) {
                item.setShowDot(true);
            }

            this.cmitemSelectHistory.menu.addMenuItem(item);
            this._historyListItems[name] = item;
        });
    }

    /*
     * A history was deleted
     */
    _onClientDeleteHistory(client, name) {
        debugLog("[" + uuid + "] Client event: _onClientDeleteHistory");

        for (let n in this._historyListItems) {
            if (n == name) {
                this._historyListItems[n].destroy();
                delete this._historyListItems[n];
            }
        }
    }

    /*
     * Show menu
     */
    _onClientShowHistory() {
        debugLog("[" + uuid + "] Client event: _onClientShowHistory");

        this.menu.open();
    }

    /*
     *
     */
    _onClientSwitchHistory() {
        debugLog("[" + uuid + "] Client event: _onClientSwitchHistory");

        this._client.list_histories(this._onClientHistoriesListed.bind(this));

        this._client.get_history_name((client, result) => {
            this._historyName = this._client.get_history_name_finish(result);

            this.refresh();

            for (let n in this._historyListItems) {
                const item = this._historyListItems[n];
                item.setShowDot(item.histName == this._historyName);
            }
        });
    }

    /*
     * GPaste's tracking status has changed
     */
    _onClientTracking(client, state) {
        debugLog("[" + uuid + "] Client event: _onClientTracking");

        this.mitemTrack.setToggleState(state);
    }

    /*
     * Called whenever settings change that affect how the history is presented
     */
    _onSettingsUpdated() {
        this._render();
    }

    //
    // Overrides
    // ---------------------------------------------------------------------------------

    /*
     * Applet has been removed, disconnect signal handlers
     */
    on_applet_removed_from_panel() {
        debugLog("GPaste applet was removed from panel");

        this._signalManager.disconnectAllSignals();
        Main.keybindingManager.removeHotKey("show-history-" + this.instance_id);
        if (this._panelEditModeID) {
            global.settings.disconnect(this._panelEditModeID);
            this._panelEditModeID = 0;
        }
        this._timeouts.forEach(id => GLib.source_remove(id));
        this._timeouts.clear();
        this._loadSerial++;
        this._virtualKeyboard = null;
        this._appletSettings.finalize();
    }

    /*
     * Applet has been clicked, display menu
     */
    on_applet_clicked(event) {
        this.menu.toggle();
    }

    /*
     * Panel edit mode has been toggled
     */
    _on_panel_edit_mode_changed() {
        this.actor.visible = global.settings.get_boolean('panel-edit-mode') || this.alwaysShowIcon;
    }
};
