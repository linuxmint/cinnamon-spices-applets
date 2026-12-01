// 顶栏按钮子模块：可移动磁盘二级菜单。
// 从 top_buttons.js 拆出（只搬位置不改逻辑）：跟随 Main.placesManager 的挂载变化。
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Pango = imports.gi.Pango;
const C = require('./constants');
const { _, SUBMENU_ROW_WIDTH } = C;

function DrivesMenu(applet, kit) {
    this._applet = applet;
    this._kit = kit;
    this._driveSection = null;
    this._driveVisible = false;
    this._mountsId = 0;
}

DrivesMenu.prototype = {
    init: function() {
        let self = this;
        try {
            this._mountsId = Main.placesManager.connect('mounts-updated', function() {
                if (self._driveVisible) self._buildDriveBox();
            });
        } catch (e) {
            global.logError("QS drives watch: " + e.message);
        }
    },

    _removableMounts: function() {
        let out = [];
        try {
            let mounts = Main.placesManager.getMounts();
            for (let i = 0; i < mounts.length; i++) {
                try {
                    if (mounts[i].isRemovable()) out.push(mounts[i]);
                } catch (e) {}
            }
        } catch (e) {}
        return out;
    },

    toggle: function() {
        let applet = this._applet;
        if (!this._driveSection) {
            this._buildDriveBox();
        }
        applet._startIgnoreClose();
        this._driveVisible = !this._driveVisible;
        if (this._driveVisible) {
            this._kit.hideOthers('drive');
            this._buildDriveBox();
            applet._animateSubmenu(this._driveSection.actor, true);
        } else {
            applet._animateSubmenu(this._driveSection.actor, false);
        }
    },

    _buildDriveBox: function() {
        let applet = this._applet;
        let self = this;
        this._driveSection = this._kit.dropSection(this._driveSection);
        let box = this._kit.box();
        this._kit.header(box, "drive-removable-media-symbolic", _("Removable Drives"));
        let mounts = this._removableMounts();
        let inner = this._kit.scrollWrap(box);
        if (mounts.length === 0) {
            this._kit.row(inner, _("No removable drives"), function() {});
        }
        for (let i = 0; i < mounts.length; i++) {
            (function(place) {
                let rowStyle = 'spacing: 6px; padding: 6px 12px; border-radius: 8px; width: ' + SUBMENU_ROW_WIDTH + 'px; max-width: ' + SUBMENU_ROW_WIDTH + 'px;';
                let row = new St.BoxLayout({ vertical: false, style: rowStyle });
                let lbl = new St.Label({
                    text: place.name,
                    style: 'font-size: 13px;',
                    style_class: 'ac-text',
                    y_align: Clutter.ActorAlign.CENTER,
                    x_align: Clutter.ActorAlign.START,
                    x_expand: true
                });
                try {
                    if (lbl.clutter_text) lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                } catch (e) {}
                row.add_child(lbl);
                let eject = new St.Button({ reactive: true, style: 'padding: 4px;' });
                eject.set_child(new St.Icon({
                    icon_name: 'media-eject-symbolic', icon_size: 14,
                    style_class: 'ac-faint'
                }));
                eject.connect('clicked', function() {
                    try { place.remove(); } catch (e) { global.logError("QS eject: " + e.message); }
                });
                row.add_child(eject);
                self._kit.buttonize(inner, row, rowStyle, function() {
                    try { place.launch({ timestamp: global.get_current_time() }); } catch (e) {}
                    applet._ignoreClose = false;
                    applet.menu.close();
                });
            })(mounts[i]);
        }
        this._kit.row(box, _("Open file manager"), function() {
            applet._ignoreClose = false;
            applet.menu.close();
            try {
                let homeFile = Gio.file_new_for_path(GLib.get_home_dir());
                Gio.app_info_launch_default_for_uri(homeFile.get_uri(), null);
            } catch (e) {
                applet._spawnDetached(['nemo']);
            }
        }.bind(this));
        this._driveSection = this._kit.wrapSubmenu(box);
        if (this._driveVisible) {
            try { this._driveSection.actor.show(); } catch (e) {}
        }
    },
    destroy: function() {
        try {
            if (this._mountsId && Main.placesManager) {
                Main.placesManager.disconnect(this._mountsId);
            }
        } catch (e) {}
        this._mountsId = 0;
    }
};
module.exports = DrivesMenu;
