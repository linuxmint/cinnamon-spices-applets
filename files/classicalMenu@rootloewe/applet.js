const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Util = imports.misc.util;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const Gettext = imports.gettext;
const CMenu = imports.gi.CMenu;
const DocInfo = imports.misc.docInfo;

const UUID = "classicalMenu@rootloewe";

imports.searchPath.push(
    GLib.get_home_dir() + '/.local/share/cinnamon/applets/classicalMenu@rootloewe'
);
const Resize = imports.resize;
const PopupResizeHandler = Resize.PopupResizeHandler;
const ZONE_SIZE = Resize.ZONE_SIZE;

Gettext.bindtextdomain("cinnamon", "/usr/share/locale");

function _(str) {
    return Gettext.dgettext("cinnamon", str);
}

const DEFAULT_ORDER = ["applications", "favorites", "places", "system"];
const MIN_APP_WIDTH = 160;
const MIN_APP_HEIGHT = 160;
const MENU_CHROME_WIDTH = 235;
const MENU_CHROME_HEIGHT = 12;
const CATEGORY_WIDTH = 150;
const ROW_HEIGHT = 28;
const APP_WIDTH = 280;
const APP_HEIGHT = 400;
const RECENT_LIMIT = 20;
const CATEGORY_ICON_SIZE = 16;
const APPLICATION_ICON_SIZE = 24;

const ACCENT_COLORS = {
    blue: "#3584e4",
    teal: "#2190a4",
    green: "#3a944a",
    yellow: "#c88800",
    orange: "#ed5b00",
    red: "#e62d42",
    pink: "#d56199",
    purple: "#9141ac",
    slate: "#6f8396"
};

const TREE_ITEM_INVALID = CMenu.TreeItemType.INVALID;
const TREE_ITEM_ENTRY = CMenu.TreeItemType.ENTRY;
const TREE_ITEM_DIRECTORY = CMenu.TreeItemType.DIRECTORY;

let _appFavorites = null;
function getFavorites() {
    if (!_appFavorites) {
        _appFavorites = imports.ui.appFavorites.getAppFavorites();
    }
    return _appFavorites;
}

let _session = null;
function getSession() {
    if (!_session) {
        try {
            _session = new imports.misc.gnomeSession.SessionManager();
        } catch (e) {
            global.logError(UUID + ": SessionManager doesn't exists: " + e);
        }
    }
    return _session;
}

function appInfoOf(app) {
    return (app.get_app_info && app.get_app_info()) || app;
}

function makeIcon(value, fallback, size) {
    const text = (value || "").trim();
    const theme = Gtk.IconTheme.get_default();

    if (text.length > 0) {
        let file = null;

        if (text.indexOf("file://") === 0) {
            file = Gio.File.new_for_uri(text);
        } else if (text.indexOf("/") === 0) {
            file = Gio.File.new_for_path(text);
        }

        if (file && file.query_exists(null)) {
            return new St.Icon({
                gicon: Gio.FileIcon.new(file),
                icon_type: St.IconType.FULLCOLOR,
                icon_size: size
            });
        }

        if (theme.has_icon(text)) {
            return new St.Icon({
                icon_name: text,
                icon_type: St.IconType.FULLCOLOR,
                icon_size: size
            });
        }
    }

    const name = (fallback && theme.has_icon(fallback))
        ? fallback
        : "application-x-executable";

    return new St.Icon({
        icon_name: name,
        icon_type: St.IconType.FULLCOLOR,
        icon_size: size
    });
}

function launchUri(uri) {
    try {
        Gio.AppInfo.launch_default_for_uri(uri, null);
    } catch (e) {
        Util.spawnCommandLine("xdg-open " + GLib.shell_quote(uri));
    }
}

function localizedDirName(path) {
    return Gio.File.new_for_path(path).get_basename();
}

function ClassicMenuApplet(metadata, orientation, panelHeight, instanceId) {
    this._init(metadata, orientation, panelHeight, instanceId);
}

ClassicMenuApplet.prototype = {
    __proto__: Applet.Applet.prototype,

    _init: function (metadata, orientation, panelHeight, instanceId) {
        Applet.Applet.prototype._init.call(
            this,
            orientation,
            panelHeight,
            instanceId
        );
        
        this._addEditMenuContextItem();
        this.orientation = orientation;
        this.arrowSide = (orientation === St.Side.TOP)
            ? St.Side.TOP
            : St.Side.BOTTOM;

        this.menus = {};
        this.buttons = {};
        this._menuManager = null;

        this._categories = [];
        this._categoryRows = [];
        this._currentCategory = null;
        this._tree = null;
        this._categoryBox = null;
        this._applicationBox = null;
        this._applicationScroll = null;

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);
        this.settings.bind(
            "show-applications",
            "showApplications",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-recent-files", 
            "showRecentFiles",
            this._onRecentFilesChanged.bind(this)
        );
        this.settings.bind(
            "search-bar-placement",
            "searchBarPlacement",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-search-bar",
            "showSearchBar",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "category-icon-size",
            "categoryIconSize",
            this._onIconSizeChanged.bind(this)
        );
        this.settings.bind(
            "application-icon-size",
            "applicationIconSize",
            this._onIconSizeChanged.bind(this)
        );
        this.settings.bind(
            "bar-custom",
            "menuCustom",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "bar-icon",
            "menuIcon",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "bar-icon-size",
            "menuIconSize",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "bar-label",
            "menuLabel",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-favorites",
            "showFavorites",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "favorites-icon-size",
            "favoritesIconSize",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-places",
            "showPlaces",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "places-icon-size",
            "placesIconSize",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "custom-place-paths",
            "customPlacePaths",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-custom-place",
            "showCustomPlace",
            this._rebuild.bind(this));
                for (let i = 1; i <= 5; i++) {
                    this.settings.bind(`custom-place-path-${i}`,
                        `customPlacePath${i}`,
                        this._rebuild.bind(this));
                };

        this.settings.bind(
            "show-personal-folder",
            "showPersonalFolder",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-desktop",
            "showDesktop",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-documents",
            "showDocuments",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-downloads",
            "showDownloads",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-music",
            "showMusic",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-pictures",
            "showPictures",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-videos",
            "showVideos",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-system",
            "showSystem",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "system-icon-size",
            "systemIconSize",
            this._rebuild.bind(this)
        );
        this.settings.bind("menu-app-width", "menuAppWidth", null);
        this.settings.bind("menu-app-height", "menuAppHeight", null);


        this.actor.set_style("background-color: transparent;");
        this._rebuild();
    },

    _rebuild: function () {
        this._destroyMenus();

        if (this.bar) {
            this.actor.remove_actor(this.bar);
            this.bar.destroy();
            this.bar = null;
        }

        this._menuManager = new PopupMenu.PopupMenuManager(this);

        this.bar = new St.BoxLayout({
            style_class: "classicmenu-bar",
            style: "spacing: 0px;",
            reactive: false,
            track_hover: false
        });
        this.actor.add_actor(this.bar);

        const visible = {
            applications: this.showApplications,
            favorites: this.showFavorites,
            places: this.showPlaces,
            system: this.showSystem
        };

        const labels = {
            applications: _("Applications"),
            favorites: _("Favorites"),
            places: _("Places"),
            system: _("System")
        };

        const defaultIcon = "linuxmint-logo-filled-ring";

        for (let key of DEFAULT_ORDER) {
            if (!visible[key]) {
                continue;
            }

            const isApp = key === "applications";
            const iconValue = isApp
                ? (this.menuCustom ? this.menuIcon : defaultIcon)
                : null;
            const label = isApp && this.menuCustom && this.menuLabel
                ? this.menuLabel
                : labels[key];
            const iconSize = isApp ? this.menuIconSize : 16;

            this._addButton(key, iconValue, label, isApp, iconSize);
        }
    },

    _addButton: function (key, iconValue, label, showIcon, iconSize) {
        const button = new St.BoxLayout({
            style_class: "classicmenu-bar-button popup-menu-item",
            style: "margin: 0px; padding: 0px 8px;",
            reactive: true,
            track_hover: true,
            can_focus: true
        });

        const box = new St.BoxLayout({
            style_class: "classicmenu-bar-box",
            style: "spacing: 4px;"
        });

        if (showIcon) {
            box.add_actor(
                makeIcon(
                    iconValue,
                    "linuxmint-logo-filled-ring",
                    iconSize || 16
                )
            );
        }

        box.add_actor(new St.Label({
            text: label,
            y_align: Clutter.ActorAlign.CENTER
        }));

        button.add_actor(box);

        button.connect("enter-event", () => {
            button.add_style_pseudo_class("active");
        });

        button.connect("leave-event", () => {
            button.remove_style_pseudo_class("active");
        });

        button.connect("button-press-event", (actor, event) => {
            if (global.settings.get_boolean("panel-edit-mode")) {
                return false;
            }

            if (event.get_button() !== 1) {
                return false;
            }

            this._toggleMenu(key);
            return true;
        });

        this.bar.add_actor(button);
        this.buttons[key] = button;
        this._buildMenu(key);
    },

    _buildMenu: function (key) {
        const menu = new PopupMenu.PopupMenu(this.buttons[key], this.arrowSide);
        menu.actor.add_style_class_name("classicmenu-menu");
        Main.uiGroup.add_actor(menu.actor);
        menu.actor.hide();
    
        this.menus[key] = menu;
        this._menuManager.addMenu(menu);
    
        if (key === "applications") {
            menu._resizeHandler = new PopupResizeHandler(
                menu.actor,
                () => this.orientation,
                (width, height, final) =>
                    this._onMenuResized(menu, width, height, final),
                () => (this.menuAppWidth || APP_WIDTH) +
                    CATEGORY_WIDTH + MENU_CHROME_WIDTH,
                () => (this.menuAppHeight || APP_HEIGHT) +
                    this._getChromeHeight(),
                () => MIN_APP_WIDTH + CATEGORY_WIDTH + MENU_CHROME_WIDTH,
                () => MIN_APP_HEIGHT + this._getChromeHeight()
            );
    
            this._buildApplications(menu);
        } else if (key === "favorites") {
            this._buildFavorites(menu);
        } else if (key === "places") {
            this._buildPlaces(menu);
        } else if (key === "system") {
            this._buildSystem(menu);
        }
    },
    
    _buildApplications: function (menu) {
        this._categories = [];
        this._categoryRows = [];
        this._currentCategory = null;
    
        const layout = new St.BoxLayout({
            vertical: true,
            style: "spacing: 6px; padding: 6px;"
        });
    
        const columns = new St.BoxLayout({
            vertical: false,
            style: "spacing: 8px;"
        });
    
        const appWidth = this.menuAppWidth || APP_WIDTH;
        const appHeight = this.menuAppHeight || APP_HEIGHT;
    
        this._categoryBox = new St.BoxLayout({
            vertical: true,
            x_expand: false
        });
    
        this._categoryScroll = new St.ScrollView({
            x_fill: true,
            y_fill: true,
            style_class: "vfade"
        });
        this._categoryScroll.set_policy(
            St.PolicyType.NEVER,
            St.PolicyType.NEVER
        );
        this._categoryScroll.set_size(CATEGORY_WIDTH, appHeight);
        this._categoryScroll.add_actor(this._categoryBox);
    
        this._applicationScroll = new St.ScrollView({
            x_fill: true,
            y_fill: true,
            style_class: "vfade"
        });
        this._applicationScroll.set_policy(
            St.PolicyType.NEVER,
            St.PolicyType.AUTOMATIC
        );
        this._applicationScroll.set_size(appWidth, appHeight);
    
        this._applicationBox = new St.BoxLayout({ vertical: true });
        this._applicationBox.set_width(appWidth - 12);
        this._applicationScroll.add_actor(this._applicationBox);
    
        const showSearch = this.showSearchBar === true;
        const searchOnTop = this.searchBarPlacement === "top";
    
        if (showSearch) {
            this._searchEntry = this._createSearchEntry();
        } else {
            this._searchEntry = null;
        }
    
        if (showSearch && searchOnTop) {
            layout.add_actor(this._searchEntry);
        }
    
        columns.add_actor(this._categoryScroll);
        columns.add_actor(this._applicationScroll);
        layout.add_actor(columns);
    
        if (showSearch && !searchOnTop) {
            layout.add_actor(this._searchEntry);
        }
    
        menu.addActor(layout);
    
        menu.connect("open-state-changed", (popupMenu, isOpen) => {
            if (isOpen) {
                this._applyMenuSize(menu);
    
                if (this._searchEntry) {
                    this._searchEntry.set_text("");
                }
                this._loadCategories();
                if (this._categories.length > 0) {
                    this._activateCategory(this._categories[0]);
                }
            }
        });
    
        this._loadCategories();
        global.log(
            UUID + " search: show=" + this.showSearchBar +
            " placement=" + this.searchBarPlacement
        );
    },

    _loadCategories: function () {
        try {
            this._categories = [];
            this._tree = CMenu.Tree.new(
                "cinnamon-applications.menu",
                CMenu.TreeFlags.SORT_DISPLAY_NAME
            );
            this._tree.load_sync();

            this._tree.connect("changed", () => {
                this._loadCategories();
            });

            const iterator = this._tree.get_root_directory().iter();
            let itemType;

            while ((itemType = iterator.next()) !== TREE_ITEM_INVALID) {
                if (itemType === TREE_ITEM_DIRECTORY) {
                    const directory = iterator.get_directory();

                    if (directory.get_is_nodisplay()) {
                        continue;
                    }

                    this._categories.push({
                        name: directory.get_name(),
                        directory: directory
                    });
                }
            }

            this._categories.sort((a, b) => a.name.localeCompare(b.name));

            this._categories.unshift({
                name: _("All Applications"),
                directory: null,
                iconName: "view-grid-symbolic",
                isAllApplications: true
            });
            
            if (this.showRecentFiles) {
                this._categories.push({
                    name: _("Recent Files"),
                    directory: null,
                    iconName: "document-open-recent-symbolic",
                    isRecent: true
                });
            }
            
            this._buildCategoryRows();
        } catch (e) {
            global.logError(
                UUID + ": Categories could not load: " +
                e + "\n" + (e.stack || "")
            );
            this._showMenuError(_("Menu could not load."));
        }
    },

    _buildCategoryRows: function () {
        this._clearBox(this._categoryBox);
        this._categoryRows = [];

        for (const category of this._categories) {
            this._addCategoryRow(category);
        }
    },

    _addCategoryRow: function (category) {
        const row = new St.BoxLayout({
            style_class: "popup-menu-item classicmenu-category",
            style: "height: " + ROW_HEIGHT +
                "px; padding: 2px 6px; spacing: 8px;",
            reactive: true,
            track_hover: true,
            x_expand: true
        });

        row.connect("enter-event", () => {
            this._activateCategory(category);
        });

        row.add_actor(this._makeCategoryIcon(category));
        row.add_actor(new St.Label({
            text: category.name,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true
        }));

        this._categoryRows.push({
            category: category,
            row: row
        });
        this._categoryBox.add_actor(row);
    },

    _activateCategory: function (category) {
        this._currentCategory = category;

        for (const entry of this._categoryRows) {
            if (entry.category === category) {
                entry.row.add_style_pseudo_class("active");
            } else {
                entry.row.remove_style_pseudo_class("active");
            }
        }

        this._showCategoryContent(category);
    },

    _addEditMenuContextItem: function () {
        if (!this._applet_context_menu) {
            return;
        }
    
        const separator = new PopupMenu.PopupSeparatorMenuItem();
        const editItem = new PopupMenu.PopupIconMenuItem(
            _("Edit menu"),
            "document-edit",
            St.IconType.FULLCOLOR
        );
    
        editItem.connect("activate", () => {
            Util.spawnCommandLine("cinnamon-menu-editor");
        });
    
        this._applet_context_menu.addMenuItem(separator, 0);
        this._applet_context_menu.addMenuItem(editItem, 1);
    },
    
    _makeCategoryIcon: function (category) {
        if (category.iconName) {
            return new St.Icon({
                icon_name: category.iconName,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: CATEGORY_ICON_SIZE
            });
        }

        const gicon = category.directory
            ? category.directory.get_icon()
            : null;

        if (gicon) {
            return new St.Icon({
                gicon: gicon,
                icon_type: St.IconType.FULLCOLOR,
                icon_size: CATEGORY_ICON_SIZE
            });
        }

        return new St.Icon({
            icon_name: "folder",
            icon_type: St.IconType.FULLCOLOR,
            icon_size: CATEGORY_ICON_SIZE
        });
    },

    _collectApplications: function (category) {
        const apps = [];
        const seen = new Set();

        const walk = (directory) => {
            const iterator = directory.iter();
            let itemType;

            while ((itemType = iterator.next()) !== TREE_ITEM_INVALID) {
                if (itemType === TREE_ITEM_ENTRY) {
                    const info = iterator.get_entry().get_app_info();

                    if (info && info.should_show() && !seen.has(info.get_id())) {
                        seen.add(info.get_id());
                        apps.push(info);
                    }
                } else if (itemType === TREE_ITEM_DIRECTORY) {
                    walk(iterator.get_directory());
                }
            }
        };

        if (category.isAllApplications) {
            walk(this._tree.get_root_directory());
        } else if (category.directory) {
            walk(category.directory);
        }

        apps.sort((a, b) => a.get_name().localeCompare(b.get_name()));
        return apps;
    },

    _showCategoryContent: function (category) {
        if (category.isRecent) {
            this._showRecentItems();
        } else {
            this._showApplications(this._collectApplications(category));
        }
    },

    _getAccentColor: function () {
        try {
            const settings = new Gio.Settings({ schema_id: "org.gnome.desktop.interface" });
            return ACCENT_COLORS[settings.get_string("accent-color")] || "#3d7dd6";
        } catch (e) {
            return "#3d7dd6";
        }
    },

    _launchMenuEditor: function () {
        Util.spawnCommandLine("cinnamon-menu-editor");
    },
    
    _showRecentItems: function () {
        this._clearBox(this._applicationBox);

        const size = this.applicationIconSize;
        const privacy = new Gio.Settings({ schema_id: "org.cinnamon.desktop.privacy" });

        if (!privacy.get_boolean("remember-recent-files")) {
            this._applicationBox.add_actor(new St.Label({
                text: _("Recent files are disabled in privacy settings"),
                style: "padding: 8px;"
            }));
            return;
        }

        const recents = DocInfo.getDocManager()._infosByTimestamp
            .filter(info => !info.name.startsWith("."))
            .slice(0, RECENT_LIMIT);

        if (recents.length === 0) {
            this._applicationBox.add_actor(new St.Label({
                text: _("No recent files"),
                style: "padding: 8px;"
            }));
            return;
        }

        for (const info of recents) {
            const row = this._makeRow(info.createIcon(size), info.name);

            row.connect("button-press-event", (actor, event) => {
                if (event.get_button() !== 1) {
                    return false;
                }
                Gio.AppInfo.launch_default_for_uri(info.uri, null);
                this.menus.applications.close();
                return true;
            });

            this._applicationBox.add_actor(row);
        }

        const clearRow = this._makeRow(
            new St.Icon({ icon_name: "edit-clear", icon_type: St.IconType.SYMBOLIC, icon_size: 22 }),
            _("Clear list")
        );

        clearRow.connect("button-press-event", (actor, event) => {
            if (event.get_button() !== 1) {
                return false;
            }
            new Gtk.RecentManager().purge_items();
            this._showRecentItems();
            return true;
        });

        this._applicationBox.add_actor(clearRow);
    },

    _clearRecentItems: function () {
        Gtk.RecentManager.get_default().purge_items();
        this._showRecentItems();
    },

    _onIconSizeChanged: function () {
        if (!this._categoryBox) {
            return;
        }
    
        this._buildCategoryRows();
    
        if (this._currentCategory) {
            this._activateCategory(this._currentCategory);
        }
    },

    _showApplications: function (applications) {
        this._clearBox(this._applicationBox);

        for (const info of applications) {
            const gicon = info.get_icon();
            const icon = gicon
                ? new St.Icon({
                    gicon: gicon,
                    icon_type: St.IconType.FULLCOLOR,
                    icon_size: APPLICATION_ICON_SIZE
                })
                : new St.Icon({
                    icon_name: "application-x-executable",
                    icon_size: APPLICATION_ICON_SIZE
                });

            const row = this._makeRow(icon, info.get_name() || "");

            row.connect("button-press-event", (actor, event) => {
                if (event.get_button() !== 1) {
                    return false;
                }

                info.launch([], null);
                this.menus.applications.close();
                return true;
            });

            this._applicationBox.add_actor(row);
        }
    },

    _makeRow: function (icon, text) {
        const row = new St.BoxLayout({
            style_class: "popup-menu-item classicmenu-category",
            style: "height: " + ROW_HEIGHT +
                "px; padding: 2px 6px; spacing: 8px;",
            reactive: true,
            track_hover: true,
            x_expand: true
        });

        row.connect("enter-event", () => {
            row.add_style_pseudo_class("active");
        });
        row.connect("leave-event", () => {
            row.remove_style_pseudo_class("active");
        });

        row.add_actor(icon);
        row.add_actor(new St.Label({
            text: text,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true
        }));

        return row;
    },

    _createSearchEntry: function () {
        const accent = this._getAccentColor();
        const normalBorder = "border: 1px solid rgba(255, 255, 255, 0.2);";
        const focusBorder = "border: 1px solid " + accent + ";";

        const entry = new St.Entry({
            name: "classicmenu-search-entry",
            hint_text: _("Search Applications..."),
            track_hover: true,
            can_focus: true,
            x_expand: true
        });
    
        entry.clutter_text.connect("text-changed", () => {
            this._onSearchChanged(entry.get_text());
        });
     
        entry.clutter_text.connect("key-focus-in", () => {
            global.log(UUID + " focus in, color=" + accent);
            entry.set_style(focusBorder);
        });
        entry.clutter_text.connect("key-focus-out", () => {
            entry.set_style(normalBorder);
        });

        this._searchEntry = entry;
        return entry;
    },

    _onSearchChanged: function (text) {
        const query = (text || "").trim().toLowerCase();
    
        if (query.length === 0) {
            if (this._currentCategory) {
                this._showCategoryContent(this._currentCategory);
            }
            return;
        }
    
        const all = this._collectApplications({ isAllApplications: true });
        const matches = all.filter(info =>
            (info.get_name() || "").toLowerCase().indexOf(query) !== -1
        );
        this._showApplications(matches);
    },
    
    _showMenuError: function (message) {
        this._clearBox(this._categoryBox);
        this._categoryBox.add_actor(new St.Label({
            text: message,
            style: "padding: 8px;"
        }));
    },

    _clearBox: function (box) {
        if (!box) {
            return;
        }

        for (const child of box.get_children()) {
            box.remove_actor(child);
            child.destroy();
        }
    },

    _buildFavorites: function (menu) {
        const favs = getFavorites().getFavorites();

        if (favs.length === 0) {
            this._fillItem(menu, _("No favorites"), null, null, false);
            return;
        }

        for (let app of favs) {
            const info = appInfoOf(app);
            const iconObj = info.get_icon ? info.get_icon() : null;
            const icon = iconObj
                ? iconObj.to_string()
                : "application-x-executable";

            const item = new PopupMenu.PopupIconMenuItem(
                info.get_name(),
                icon,
                St.IconType.FULLCOLOR
            );

            if (item._icon) {
                item._icon.set_icon_size(this.favoritesIconSize);
            }

            item.connect("activate", () =>
                app.open_new_window
                    ? app.open_new_window(-1)
                    : info.launch([], null)
            );

            menu.addMenuItem(item);
        }
    },

    _buildPlaces: function (menu) {
        const home = GLib.get_home_dir();
        const special = (type, fallback) =>
            GLib.get_user_special_dir(type) || (home + "/" + fallback);

        const addPlace = (label, icon, uri) => {
            const item = this._fillItem(
                menu,
                label,
                icon,
                () => launchUri(uri),
                true
            );

            if (item._icon) {
                item._icon.set_icon_size(this.placesIconSize);
            }
        };

        const basePlaces = [];

        if (this.showPersonalFolder) {
            basePlaces.push([_("Home"), "user-home", "file://" + home]);
        }

        if (this.showDesktop) {
            basePlaces.push([
                _("Desktop"),
                "user-desktop",
                "file://" + special(
                    GLib.UserDirectory.DIRECTORY_DESKTOP,
                    "Desktop"
                )
            ]);
        }

        basePlaces.push([_("Computer"), "computer", "computer:///"]);
        basePlaces.push([_("File System"), "drive-harddisk", "file:///"]);
        basePlaces.push([_("Recent Files"), "document-open-recent", "recent:///"]);

        const dirDefs = [
            [
                this.showDocuments,
                GLib.UserDirectory.DIRECTORY_DOCUMENTS,
                "Documents",
                "folder-documents"
            ],
            [
                this.showPictures,
                GLib.UserDirectory.DIRECTORY_PICTURES,
                "Pictures",
                "folder-pictures"
            ],
            [
                this.showMusic,
                GLib.UserDirectory.DIRECTORY_MUSIC,
                "Music",
                "folder-music"
            ],
            [
                this.showVideos,
                GLib.UserDirectory.DIRECTORY_VIDEOS,
                "Videos",
                "folder-videos"
            ],
            [
                this.showDownloads,
                GLib.UserDirectory.DIRECTORY_DOWNLOAD,
                "Downloads",
                "folder-download"
            ]
        ];

        const dirPlaces = dirDefs
            .filter(([enabled]) => enabled)
            .map(([enabled, type, fallback, icon]) => {
                const path = special(type, fallback);
                return [localizedDirName(path), icon, "file://" + path];
            });

        for (let [label, icon, uri] of basePlaces) {
            addPlace(label, icon, uri);
        }

        if (dirPlaces.length > 0) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            for (let [label, icon, uri] of dirPlaces) {
                addPlace(label, icon, uri);
            }
        }

        this._addCustomPlaces(menu);
    },
    
    _addCustomPlaces(menu) {
        for (let i = 1; i <= 5; i++) {
            let path = this.settings.getValue("custom-place-path-" + i);
            if (!path || path.trim() === "")
                continue;

            let dir = Gio.File.new_for_path(path.trim());
            let info;
            try {
                info = dir.query_info("standard::display-name,standard::type",
                                      Gio.FileQueryInfoFlags.NONE, null);
            } catch (e) {
                continue;
            }
            if (info.get_file_type() !== Gio.FileType.DIRECTORY)
                continue;

            const item = this._fillItem(
                menu,
                info.get_display_name(),
                "folder",
                () => Gio.AppInfo.launch_default_for_uri(dir.get_uri(), null),
                true
            );

            if (item._icon) {
                item._icon.set_icon_size(this.placesIconSize);
            }
        }
    },
    
    _buildSystem: function (menu) {
        const add = (label, icon, callback) => {
            const item = this._fillItem(
                menu,
                label,
                icon,
                callback,
                true
            );

            if (item._icon) {
                item._icon.set_icon_size(this.systemIconSize);
            }
        };

        add(_("System Settings"), "preferences-system", () =>
            Util.spawnCommandLine("cinnamon-settings")
        );
        add(_("Terminal"), "utilities-terminal", () =>
            Util.spawnCommandLine(
                "gnome-terminal --maximize --show-menubar"
            )
        );

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        add(_("Lock Screen"), "system-lock-screen", () =>
            Util.spawnCommandLine("cinnamon-screensaver-command --lock")
        );
        add(_("Switch User"), "system-switch-user", () =>
            Util.spawnCommandLine("dm-tool switch-to-greeter")
        );
        add(_("Log Out"), "system-log-out", () => 
            Util.spawnCommandLine(
                "cinnamon-session-quit --logout --no-prompt")
        );

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        add(_("Restart"), "system-reboot", () =>
            Util.spawnCommandLine("systemctl reboot")
        );
        add(_("Shut Down"), "system-shutdown", () =>
            Util.spawnCommandLine("systemctl power-off --no-wall")
        );

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        add(_("Help"), "help-browser", () =>
            Util.spawnCommandLine("yelp")
        );
        add(_("About Cinnamon"), "help-about", () =>
            Util.spawnCommandLine("cinnamon-settings info")
        );
    },

    _fillItem: function (menu, label, icon, callback, showIcon) {
        const item = (showIcon && icon)
            ? new PopupMenu.PopupIconMenuItem(
                label,
                icon,
                St.IconType.FULLCOLOR
            )
            : new PopupMenu.PopupMenuItem(label);

        if (callback) {
            item.connect("activate", () => callback());
        }

        menu.addMenuItem(item);
        return item;
    },

    _logout: function () {
        const session = getSession();

        if (session) {
            try {
                session.LogoutRemote(0);
                return;
            } catch (e) {
                global.logError(
                    UUID + ": Logout über Session fehlgeschlagen: " + e
                );
            }
        }

        Util.spawnCommandLine(
            "cinnamon-session-quit --logout --no-prompt"
        );
    },

    _toggleMenu: function (key) {
        const menu = this.menus[key];

        if (menu) {
            menu.toggle();
        }
    },

    on_applet_clicked: function () {
        const key = this.menus.applications
            ? "applications"
            : Object.keys(this.menus)[0];

        if (key) {
            this._toggleMenu(key);
        }
    },

    _destroyMenus: function () {
        if (this._menuManager) {
            for (let key in this.menus) {
                this._menuManager.removeMenu(this.menus[key]);
            }
            this._menuManager = null;
        }

        for (let key in this.menus) {
            this.menus[key].destroy();
        }

        this.menus = {};
        this.buttons = {};
        this._categories = [];
        this._categoryRows = [];
        this._currentCategory = null;
        this._tree = null;
        this._categoryBox = null;
        this._applicationBox = null;
        this._applicationScroll = null;
    },

    on_applet_removed_from_panel: function () {
        this.settings.finalize();
        this._destroyMenus();

        if (this.bar) {
            this.actor.remove_actor(this.bar);
            this.bar.destroy();
            this.bar = null;
        }
    },
        
    _onRecentFilesChanged: function () {
        if (!this._categoryBox) {
            return;
        }
        const previousName = this._currentCategory ? this._currentCategory.name : null;
        this._loadCategories();
        const restored = this._categories.find(c => c.name === previousName);
        this._activateCategory(restored || this._categories[0]);
    },

    _onMenuResized: function (menu, width, height, final) {
        if (!isFinite(width) || !isFinite(height)) {
            global.log("menuResized: ungültige Werte " + width + "x" + height);
            return;
        }
    
        const appWidth = Math.max(MIN_APP_WIDTH,
            Math.round(width - CATEGORY_WIDTH - MENU_CHROME_WIDTH));
        const appHeight = Math.max(MIN_APP_HEIGHT,
            Math.round(height - this._getChromeHeight()));
    
        this.menuAppWidth = appWidth;
        this.menuAppHeight = appHeight;
    
        this._applyMenuSize(menu);
    
        global.log("menuResized: app=" + appWidth + "x" + appHeight +
                   " final=" + final);
    
        if (final) {
            this.settings.setValue("menu-app-width", appWidth);
            this.settings.setValue("menu-app-height", appHeight);
        }
    },
    
    _getChromeHeight: function () {
        let extra = 0;
        if (this._searchEntry) {
            extra += this._searchEntry.get_preferred_height(-1)[1];
            extra += 6;
        }
        return MENU_CHROME_HEIGHT + extra + 12;
    },

    _applyMenuSize: function (menu) {
        const appWidth = this.menuAppWidth || APP_WIDTH;
        const appHeight = this.menuAppHeight || APP_HEIGHT;
        const chromeH = this._getChromeHeight();
    
        menu.actor.set_size(
            appWidth + CATEGORY_WIDTH + MENU_CHROME_WIDTH,
            appHeight + chromeH
        );
    
        this._categoryScroll.set_size(CATEGORY_WIDTH, appHeight);
        this._applicationScroll.set_size(appWidth, appHeight);
        this._applicationBox.set_width(appWidth - 12);
    },  

};

function main(metadata, orientation, panelHeight, instanceId) {
    return new ClassicMenuApplet(metadata, orientation, panelHeight, instanceId);
}
