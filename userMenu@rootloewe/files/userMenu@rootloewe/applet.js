const AccountsService = imports.gi.AccountsService;
const UserWidget = imports.ui.userWidget;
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
const UUID = "userMenu@rootloewe";

Gettext.bindtextdomain("cinnamon", "/usr/share/locale");

function _(str) {
    return Gettext.dgettext("cinnamon", str);
}

function makeIcon(value, size) {
    const text = (value || "").trim();

    if (text.length === 0) {
        return null;
    }

    const theme = Gtk.IconTheme.get_default();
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

    return null;
}

function ClassicUserMenuApplet(metadata, orientation, panelHeight, instanceId) {
    this._init(metadata, orientation, panelHeight, instanceId);
}

ClassicUserMenuApplet.prototype = {
    __proto__: Applet.Applet.prototype,

    _init: function (metadata, orientation, panelHeight, instanceId) {
        Applet.Applet.prototype._init.call(
            this,
            orientation,
            panelHeight,
            instanceId
        );

        this.arrowSide = (orientation === St.Side.TOP)
            ? St.Side.TOP
            : St.Side.BOTTOM;

        this.menu = null;
        this.button = null;
        this.bar = null;
        this._menuManager = null;

        this._panelAvatar = null;
        this._panelCustomIcon = null;
        this._panelLabel = null;
        this._userIcon = null;
        this.userLabel = null;

        this._user = AccountsService.UserManager
            .get_default()
            .get_user(GLib.get_user_name());

        this._userChangedId = this._user.connect("changed", () => {
            if (this._panelAvatar) {
                this._panelAvatar.update();
            }

            if (this._panelLabel) {
                this._panelLabel.set_text(this._getPanelLabelText());
            }

            if (this._userIcon) {
                this._userIcon.update();
            }

            if (this.userLabel) {
                this.userLabel.set_text(this._getDisplayName());
            }
        });

        this.actor.add_style_class_name("classicmenu-applet");
        this.actor.set_track_hover(true);

        this.actor.connect("enter-event", () => {
            if (this.button) {
                this.button.add_style_pseudo_class("active");
            }
        });

        this.actor.connect("leave-event", () => {
            if (this.button) {
                this.button.remove_style_pseudo_class("active");
            }
        });

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);

        this.settings.bind(
            "show-user-name",
            "showUserName",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "show-user-avatar",
            "showUserAvatar",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "use-custom-icon",
            "useCustomIcon",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "custom-icon",
            "customIcon",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "custom-label",
            "customLabel",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "menu-icon-size",
            "menuIconSize",
            this._rebuild.bind(this)
        );
        this.settings.bind(
            "menu-item-icon-size",
            "menuItemIconSize",
            this._rebuild.bind(this)
        );

        this._rebuild();
    },

    _getDisplayName: function () {
        return this._user.get_real_name() || GLib.get_user_name();
    },

    _getPanelLabelText: function () {
        if (this.useCustomIcon && this.customLabel && this.customLabel.trim().length > 0) {
            return this.customLabel.trim();
        }
        return this._getDisplayName();
    },

    _rebuild: function () {
        this._destroyMenu();

        if (this.bar) {
            this.actor.remove_actor(this.bar);
            this.bar.destroy();
            this.bar = null;
        }

        this._panelAvatar = null;
        this._panelCustomIcon = null;
        this._panelLabel = null;

        this._menuManager = new PopupMenu.PopupMenuManager(this);

        this.bar = new St.BoxLayout({
            style_class: "classicmenu-bar",
            style: "spacing: 0px;",
            reactive: false,
            track_hover: false
        });

        this.actor.add_actor(this.bar);

        this.button = new St.Button({
            style_class: "classicmenu-bar-button popup-menu-item",
            style: "margin: 0px; padding: 0px 8px;",
            reactive: false,
            track_hover: false,
            can_focus: false
        });

        const box = new St.BoxLayout({
            style_class: "classicmenu-bar-box",
            style: "spacing: 4px;"
        });

        if (this.useCustomIcon) {
            const customIconActor = makeIcon(
                this.customIcon,
                this.menuIconSize || 16
            );

            if (customIconActor) {
                this._panelCustomIcon = customIconActor;
                box.add_actor(this._panelCustomIcon);
            }
        } else if (this.showUserAvatar) {
            this._panelAvatar = new UserWidget.Avatar(this._user, {
                iconSize: this.menuIconSize || 16
            });
            this._panelAvatar.update();
            box.add_actor(this._panelAvatar);
        }

        const hasCustomLabel = this.useCustomIcon &&
            this.customLabel && this.customLabel.trim().length > 0;

        if (this.showUserName || hasCustomLabel) {
            this._panelLabel = new St.Label({
                text: this._getPanelLabelText(),
                style_class: "applet-label",
                y_align: Clutter.ActorAlign.CENTER
            });
            box.add_actor(this._panelLabel);
        }

        this.button.set_child(box);
        this.bar.add_actor(this.button);

        this._buildMenu();
    },

    _buildMenu: function () {
        this.menu = new PopupMenu.PopupMenu(this.actor, this.arrowSide);

        Main.uiGroup.add_actor(this.menu.actor);
        this.menu.actor.hide();
        this._menuManager.addMenu(this.menu);

        const userHeader = new PopupMenu.PopupBaseMenuItem({
            reactive: false
        });

        const userBox = new St.BoxLayout({
            style_class: "user-box",
            reactive: false,
            vertical: false
        });

        this._userIcon = new UserWidget.Avatar(this._user, {
            iconSize: 64
        });
        this._userIcon.update();

        this.userLabel = new St.Label({
            text: this._getDisplayName(),
            style_class: "user-label",
            y_align: Clutter.ActorAlign.CENTER
        });

        userBox.add_actor(this._userIcon);
        userBox.add_actor(this.userLabel);
        userHeader.addActor(userBox);

        this.menu.addMenuItem(userHeader);
        this.menu.addMenuItem(
            new PopupMenu.PopupSeparatorMenuItem()
        );

        this._fillItem(_("System Settings"), "preferences-system", () => {
            Util.spawnCommandLine("cinnamon-settings");
        });

        this.menu.addMenuItem(
            new PopupMenu.PopupSeparatorMenuItem()
        );

        this._fillItem(_("Lock Screen"), "system-lock-screen", () => {
            Util.spawnCommandLine("cinnamon-screensaver-command --lock");
        });

        this._fillItem(_("Switch User"), "system-switch-user", () => {
            Util.spawnCommandLine("dm-tool switch-to-greeter");
        });
        
        this._fillItem(_("Restart"), "system-reboot", () => {
            Util.spawnCommandLine("systemctl reboot");
        });

        this._fillItem(_("Log Out"), "system-log-out", () => {
            Util.spawnCommandLine(
                "cinnamon-session-quit --logout --no-prompt");
        });

        this.menu.addMenuItem(
            new PopupMenu.PopupSeparatorMenuItem()
        );

        this._fillItem(_("Shut Down"), "system-shutdown", () => {
            Util.spawnCommandLine("systemctl poweroff --no-wall");
        });
    },

    _fillItem: function (label, icon, callback) {
        const item = new PopupMenu.PopupIconMenuItem(
            label,
            icon,
            St.IconType.FULLCOLOR
        );

        if (item._icon) {
            item._icon.icon_size = this.menuItemIconSize || 16;
        }

        item.connect("activate", () => callback());
        this.menu.addMenuItem(item);

        return item;
    },

    _toggleMenu: function () {
        if (this.menu) {
            this.menu.toggle();
        }
    },

    on_applet_clicked: function () {
        this._toggleMenu();
    },

    _destroyMenu: function () {
        if (this._menuManager && this.menu) {
            this._menuManager.removeMenu(this.menu);
        }

        if (this.menu) {
            this.menu.destroy();
            this.menu = null;
        }

        this._menuManager = null;
        this._userIcon = null;
        this.userLabel = null;
    },

    on_applet_removed_from_panel: function () {
        if (this._user && this._userChangedId) {
            this._user.disconnect(this._userChangedId);
            this._userChangedId = null;
        }

        this.settings.finalize();
        this._destroyMenu();
    }
};

function main(metadata, orientation, panelHeight, instanceId) {
    return new ClassicUserMenuApplet(
        metadata,
        orientation,
        panelHeight,
        instanceId
    );
}
