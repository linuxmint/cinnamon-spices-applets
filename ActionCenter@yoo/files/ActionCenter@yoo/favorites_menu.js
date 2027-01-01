// 顶栏按钮子模块：收藏夹二级菜单（XApp Favorites）。
// 从 top_buttons.js 拆出（只搬位置不改逻辑）：跟随收藏变化重建列表。
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const Pango = imports.gi.Pango;
const XApp = imports.gi.XApp;
const C = require('./constants');
const { _, SUBMENU_ROW_WIDTH } = C;

function FavoritesMenu(applet, kit) {
    this._applet = applet;
    this._kit = kit;
    this._favSection = null;
    this._favVisible = false;
    this._favorites = null;
    this._favoritesId = 0;
}

FavoritesMenu.prototype = {

    init: function() {
        let self = this;
        try {
            this._favorites = XApp.Favorites.get_default();
            this._favoritesId = this._favorites.connect('changed', function() {
                if (self._favVisible) self._buildFavBox();
            });
        } catch (e) {
            global.logError("QS favorites: " + e.message);
            this._favorites = null;
        }
    },

    toggle: function() {
        let applet = this._applet;
        if (!this._favSection) {
            this._buildFavBox();
        }
        applet._startIgnoreClose();
        this._favVisible = !this._favVisible;
        if (this._favVisible) {
            this._kit.hideOthers('fav');
            this._buildFavBox();
            applet._animateSubmenu(this._favSection.actor, true);
        } else {
            applet._animateSubmenu(this._favSection.actor, false);
        }
    },

    _buildFavBox: function() {
        let applet = this._applet;
        let self = this;
        this._favSection = this._kit.dropSection(this._favSection);
        let box = this._kit.box();
        this._kit.header(box, "xsi-user-favorites-symbolic", _("Favorites"));
        let infos = [];
        try {
            if (this._favorites) infos = this._favorites.get_favorites(null) || [];
        } catch (e) {}
        let inner = this._kit.scrollWrap(box);
        if (infos.length === 0) {
            this._kit.row(inner, _("No favorites yet"), function() {});
        }
        let shown = infos.slice(0, 10);
        for (let i = 0; i < shown.length; i++) {
            (function(info) {
                let rowStyle = 'spacing: 6px; padding: 6px 12px; border-radius: 8px; width: ' + SUBMENU_ROW_WIDTH + 'px; max-width: ' + SUBMENU_ROW_WIDTH + 'px;';
                let row = new St.BoxLayout({ vertical: false, style: rowStyle });
                let icon = null;
                try {
                    let gicon = Gio.content_type_get_icon(info.cached_mimetype);
                    icon = St.TextureCache.get_default().load_gicon(null, gicon, 20);
                } catch (e) {}
                if (icon) row.add_child(icon);
                let lbl = new St.Label({
                    text: info.display_name || info.uri,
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
                    try { self._favorites.launch(info.uri, global.get_current_time()); } catch (e) {}
                    applet._ignoreClose = false;
                    applet.menu.close();
                });
            })(shown[i]);
        }
        this._favSection = this._kit.wrapSubmenu(box);
        if (this._favVisible) {
            try { this._favSection.actor.show(); } catch (e) {}
        }
    },
    destroy: function() {
        try {
            if (this._favoritesId && this._favorites) {
                this._favorites.disconnect(this._favoritesId);
            }
        } catch (e) {}
        this._favoritesId = 0;
        this._favorites = null;
    }
};
module.exports = FavoritesMenu;
