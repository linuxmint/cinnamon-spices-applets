const Applet = imports.ui.applet;
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const ModalDialog = imports.ui.modalDialog;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Util = imports.misc.util;

const ABOUT_URL = "https://www.xlets.ca";
const ABOUT_ICON_SIZE = 64;

let UUID;
function _(str) {
    return Gettext.dgettext(UUID, str);
}

function MyApplet(metadata, orientation, panel_height, instance_id) {
    this._init(metadata, orientation, panel_height, instance_id);
}

MyApplet.prototype = {
    __proto__: Applet.TextIconApplet.prototype,

    _init: function(metadata, orientation, panel_height, instance_id) {
        Applet.TextIconApplet.prototype._init.call(this, orientation, panel_height, instance_id);

        this.metadata = metadata;
        UUID = metadata.uuid;
        Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

        this.hide_applet_icon();
        this.set_applet_label(">_");
        this._applet_label.set_style("color: #ffffff; background-color: transparent; font-family: 'P052', 'URW Palladio L', serif; font-weight: bold; font-style: normal; font-size: 2.4em; padding: 0 4px;");
        this.set_applet_tooltip(_("Click here to open Terminal"));

        this._aboutUsItem = new PopupMenu.PopupIconMenuItem(_("About Us"), "dialog-information", St.IconType.SYMBOLIC);
        this._aboutUsItem.connect("activate", () => this._showAboutUsDialog());
        this._applet_context_menu.addMenuItem(this._aboutUsItem);
    },

    on_applet_clicked: function(event) {
        Util.spawnCommandLine("x-terminal-emulator");
    },

    _createAboutIcon: function() {
        const iconPath = GLib.build_filenamev([this.metadata.path, "icon.png"]);
        if (GLib.file_test(iconPath, GLib.FileTest.EXISTS)) {
            return new St.Icon({
                gicon: new Gio.FileIcon({ file: Gio.file_new_for_path(iconPath) }),
                icon_size: ABOUT_ICON_SIZE,
                icon_type: St.IconType.FULLCOLOR,
                x_align: Clutter.ActorAlign.CENTER
            });
        }

        return new St.Icon({
            icon_name: "utilities-terminal",
            icon_size: ABOUT_ICON_SIZE,
            icon_type: St.IconType.FULLCOLOR,
            x_align: Clutter.ActorAlign.CENTER
        });
    },

    _openUrl: function(url) {
        try {
            Gio.app_info_launch_default_for_uri(url, global.create_app_launch_context());
        } catch (e) {
            Util.spawn(["gio", "open", url]);
        }
    },

    _showAboutUsDialog: function() {
        const dialog = new ModalDialog.ModalDialog();

        const contentBox = new St.BoxLayout({
            style_class: "message-dialog-content",
            vertical: true,
            x_expand: true
        });
        contentBox.add_child(this._createAboutIcon());

        const titleLabel = new St.Label({
            style_class: "message-dialog-title",
            text: _("About Us"),
            x_align: Clutter.ActorAlign.CENTER
        });
        contentBox.add_child(titleLabel);

        const linkLabel = new St.Label({
            style: "color: #ffffff;",
            x_align: Clutter.ActorAlign.CENTER
        });
        linkLabel.clutter_text.set_markup(
            "<u>" + GLib.markup_escape_text(_("Visit us at www.xlets.ca"), -1) + "</u>"
        );

        const linkButton = new St.Button({
            style: "color: #ffffff;",
            child: linkLabel,
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER
        });

        let cursorChanged = false;
        const resetCursor = () => {
            if (cursorChanged) {
                global.unset_cursor();
                cursorChanged = false;
            }
        };
        linkButton.connect("enter-event", () => {
            global.set_cursor(Cinnamon.Cursor.POINTING_HAND);
            cursorChanged = true;
        });
        linkButton.connect("leave-event", resetCursor);
        linkButton.connect("destroy", resetCursor);
        linkButton.connect("clicked", () => {
            resetCursor();
            dialog.close();
            this._openUrl(ABOUT_URL);
        });
        contentBox.add_child(linkButton);

        dialog.contentLayout.add_child(contentBox);
        dialog.setButtons([
            {
                label: _("Close"),
                action: () => dialog.close(),
                key: Clutter.KEY_Escape,
                default: true
            }
        ]);
        dialog.open();
    }
};

function main(metadata, orientation, panel_height, instance_id) {
    return new MyApplet(metadata, orientation, panel_height, instance_id);
}
