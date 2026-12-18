// 顶栏按钮子模块：最近文件二级菜单（Gtk.RecentManager）。
// 仿 favorites_menu.js 结构：列出系统最近使用的文件，点击用默认应用打开。
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const Gtk = imports.gi.Gtk;
const Pango = imports.gi.Pango;
const C = require('./constants');
const { _, SUBMENU_ROW_WIDTH } = C;

function RecentFilesMenu(applet, kit) {
    this._applet = applet;
    this._kit = kit;
    this._recentSection = null;
    this._recentVisible = false;
    this._recentManager = null;
}

RecentFilesMenu.prototype = {

    init: function() {
        try {
            this._recentManager = Gtk.RecentManager.get_default();
        } catch (e) {
            global.logError("QS recent: " + e.message);
            this._recentManager = null;
        }
    },

    toggle: function() {
        let applet = this._applet;
        if (!this._recentSection) {
            this._buildRecentBox();
        }
        applet._startIgnoreClose();
        this._recentVisible = !this._recentVisible;
        if (this._recentVisible) {
            this._kit.hideOthers('recent');
            this._buildRecentBox();
            applet._animateSubmenu(this._recentSection.actor, true);
        } else {
            applet._animateSubmenu(this._recentSection.actor, false);
        }
    },

    _buildRecentBox: function() {
        let applet = this._applet;
        let self = this;
        this._recentSection = this._kit.dropSection(this._recentSection);
        let box = this._kit.box();
        this._kit.header(box, "document-open-recent-symbolic", _("Recent Files"));
        let items = [];
        try {
            if (this._recentManager) items = this._recentManager.get_items() || [];
        } catch (e) {}
        let inner = this._kit.scrollWrap(box);
        if (items.length === 0) {
            this._kit.row(inner, _("No recent files"), function() {});
        }
        // 只列前 12 条，避免菜单过长
        let shown = items.slice(0, 12);
        for (let i = 0; i < shown.length; i++) {
            (function(info) {
                let uri = '', display = '';
                try { uri = info.get_uri(); } catch (e) {}
                try { display = info.get_display_name() || uri; } catch (e) {}
                if (!uri) return;
                let rowStyle = 'spacing: 6px; padding: 6px 12px; border-radius: 8px; width: ' +
                    SUBMENU_ROW_WIDTH + 'px; max-width: ' + SUBMENU_ROW_WIDTH + 'px;';
                let row = new St.BoxLayout({ vertical: false, style: rowStyle });
                let icon = null;
                try {
                    let mime = info.get_mime_type();
                    if (mime) {
                        let gicon = Gio.content_type_get_icon(mime);
                        icon = St.TextureCache.get_default().load_gicon(null, gicon, 20);
                    }
                } catch (e) {}
                if (icon) row.add_child(icon);
                let lbl = new St.Label({
                    text: display,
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
                self._kit.buttonize(inner, row, rowStyle, function() {
                    // 优先 Gio.AppInfo 走默认应用，失败回退 xdg-open
                    try {
                        Gio.AppInfo.launch_default_for_uri(uri, null);
                    } catch (e) {
                        try {
                            applet._spawnDetached(['xdg-open', uri]);
                        } catch (e2) {
                            global.logError("QS recent launch: " + e.message);
                        }
                    }
                    applet._ignoreClose = false;
                    applet.menu.close();
                });
            })(shown[i]);
        }
        this._recentSection = this._kit.wrapSubmenu(box);
        if (this._recentVisible) {
            try { this._recentSection.actor.show(); } catch (e) {}
        }
    },

    destroy: function() {
        this._recentManager = null;
    }
};
module.exports = RecentFilesMenu;
