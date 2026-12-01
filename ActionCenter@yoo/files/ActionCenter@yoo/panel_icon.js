// 面板图标：zone 尺寸、自适应 tint、主题图标名、自定义文件四种形态。
// 默认走自带 SVG tint（面板 symbolic 前景色实色化），深浅切换自动跟随，无需换文件。
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const GdkPixbuf = imports.gi.GdkPixbuf;
const ByteArray = imports.byteArray;
const C = require('./constants');
const { UUID } = C;

function PanelIcon(applet) {
    this._applet = applet;
}

PanelIcon.prototype = {
    appletDir: function() {
        let applet = this._applet;
        return (applet._appletMetadata && applet._appletMetadata.path)
            ? applet._appletMetadata.path
            : GLib.get_user_data_dir() + "/cinnamon/applets/" + UUID;
    },

    getZoneIconSize: function() {
        let applet = this._applet;
        try {
            if (!applet._panelSettings) return 0;
            let panel = applet.panel;
            if (!panel) return 0;
            let leftBox = panel._leftBox, centerBox = panel._centerBox, rightBox = panel._rightBox;
            if (!leftBox || !centerBox || !rightBox) return 0;
            let zone = null;
            if (applet._panelLocation) {
                if (applet._panelLocation === leftBox) zone = 'left';
                else if (applet._panelLocation === centerBox) zone = 'center';
                else if (applet._panelLocation === rightBox) zone = 'right';
            }
            if (!zone) return 0;
            let zones = JSON.parse(applet._panelSettings.get_string('panel-zone-symbolic-icon-sizes'));
            if (!zones || zones.length === 0) return 0;
            let entry = null;
            for (let i = 0; i < zones.length; i++) {
                if (zones[i].panelId === panel.panelId) { entry = zones[i]; break; }
            }
            if (!entry) entry = zones[0];
            let size = parseInt(entry[zone]) || 0;
            if (size <= 0) size = parseInt(entry.left || entry.center || entry.right) || 0;
            return size;
        } catch(e) {
            return 0;
        }
    },

    applyPanelIcon: function() {
        let applet = this._applet;
        if (!applet._settings) return;
        let filename = applet._settings.getValue('panel-icon') || '';

        let appletDir = this.appletDir();
        let bundled = [appletDir + "/icons/panel-icon.png",
                       appletDir + "/icons/panel-icon-dark.png"];
        let path = GLib.path_is_absolute(filename) ? filename : (appletDir + "/" + filename);

        if (!filename || bundled.indexOf(path) !== -1) {
            if (filename) {
                try { applet._settings.setValue('panel-icon', ''); } catch (e) {}
            }
            this.refreshTintedPanelIcon(appletDir + "/icons/panel-icon.svg");
            return;
        }

        // 文件存在优先：相对名先拼好再验，无斜杠文件名（如 panel-icon.svg）
        // 不能直接当图标名，否则 SVG 永远进不了 tint 流程
        if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
            // SVG 走 tint（主题字色实色化），PNG 等走原通道
            if (/\.svg$/i.test(path)) {
                this.refreshTintedPanelIcon(path);
                return;
            }
        } else if (filename.indexOf('/') === -1) {
            let found = false;
            try {
                found = Gtk.IconTheme.get_default().has_icon(filename);
            } catch (e) {}
            applet._customIconActive = false;
            applet._iconMode = 'stock';
            try {
                applet.set_applet_icon_symbolic_name(found ? filename : 'preferences-system');
            } catch (e2) {}
            this.sizeStockIcon();
            return;
        }

        let height = parseInt(applet._settings.getValue('panel-icon-height')) || 0;
        if (height <= 0) {
            height = this.getZoneIconSize();
        }
        if (height <= 0) height = 22;

        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) {
            applet.set_applet_icon_symbolic_name('preferences-system');
            applet._customIconActive = false;
            applet._iconMode = 'stock';
            return;
        }

        let ratio = 1;
        try {
            let pb = GdkPixbuf.Pixbuf.new_from_file(path);
            if (pb) {
                let origW = pb.get_width();
                let origH = pb.get_height();
                if (origH > 0) ratio = origW / origH;
            }
        } catch(e) { global.logError("QS icon pixbuf", e); }

        let scaledW = Math.round(height * ratio);
        applet._customIconActive = true;

        if (!applet._customIconWidget) {
            applet._customIconWidget = new St.Bin({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: false,
                y_expand: false
            });
        }

        applet._customIconWidget.set_width(scaledW);
        applet._customIconWidget.set_height(height);

        let cache = St.TextureCache.get_default();
        applet._iconMode = 'file';
        applet._iconLoadSeq = (applet._iconLoadSeq || 0) + 1;
        let mySeq = applet._iconLoadSeq;
        let self = this;
        cache.load_image_from_file_async(path, scaledW, height, function(c, handle, actor) {
            if (mySeq !== applet._iconLoadSeq) return;
            if (actor) {
                actor.set_size(scaledW, height);
                applet._customIconWidget.set_child(actor);
            }
        });

        applet._applet_icon_box.set_child(applet._customIconWidget);
        applet._applet_icon_box.set_fill(false, false);
        applet._applet_icon_box.set_alignment(St.Align.MIDDLE, St.Align.MIDDLE);
    },

    sizeStockIcon: function() {
        let applet = this._applet;
        try {
            let height = parseInt(applet._settings.getValue('panel-icon-height')) || 0;
            if (height > 0 && applet._applet_icon) {
                applet._applet_icon.set_icon_size(height);
            } else {
                this.applyPanelIconSize();
            }
        } catch (e) {}
    },

    themeInkHex: function() {
        let applet = this._applet;
        let hx = function(v) {
            let h = Math.round(Math.max(0, Math.min(255, v))).toString(16);
            return h.length === 1 ? '0' + h : h;
        };
        // 面板和菜单可以一深一浅（如 Mint-L：黑面板、浅菜单），面板图标必须取
        // 面板侧 symbolic 前景色，不能拿菜单文字色。actor 的 color 与系统
        // symbolic 图标同源；主题重建期间读不到颜色时返回 null，不猜主题色。
        let actors = [applet.actor,
                      applet.panel && applet.panel.actor];
        for (let i = 0; i < actors.length; i++) {
            try {
                let actor = actors[i];
                if (!actor || actor.is_finalized()) continue;
                let c = actor.get_theme_node().get_color('color');
                if (c && c.alpha > 0) {
                    return '#' + hx(c.red) + hx(c.green) + hx(c.blue);
                }
            } catch (e) {}
        }
        return null;
    },

    refreshTintedPanelIcon: function(svgPath) {
        let applet = this._applet;
        try {
            if (!svgPath || !GLib.file_test(svgPath, GLib.FileTest.EXISTS)) return;
            let ink = this.themeInkHex();
            // 菜单开合/主题重建会让 theme node 短暂透明。此时保留上次实测色，
            // 不能用白色兜底重建并删掉正确缓存；首次也读不到就保留原生 symbolic。
            if (!ink) ink = applet._tintInk;
            if (!ink) return;
            applet._tintInk = ink;
            let mtime = 0;
            try {
                let info = Gio.File.new_for_path(svgPath)
                    .query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
                mtime = info.get_modification_date_time().to_unix();
            } catch (e) {}
            let height = 0;
            try { height = parseInt(applet._settings.getValue('panel-icon-height')) || 0; } catch (e7) {}
            if (height <= 0) height = this.getZoneIconSize();
            if (height <= 0) height = 22;
            // 高度也要进 key：初始化时 zone 未就绪按 22 建的，
            // 面板加上去/高度一改就得重建，否则永远卡旧尺寸
            let key = svgPath + '|' + ink + '|' + mtime + '|' + height;
            // 缓存去重只在"面板当前显示的确实就是这个 tint 图标"时成立。
            // 否则：自定义文件/主题名 → 换回默认时 _tintKey 恰好没变（上次就是
            // 这个默认图标），早退导致面板上还挂着旧 widget 的子图——这就是
            // "换回默认不即时生效"的根因
            if (key === applet._tintKey
                && applet._iconMode === 'tint'
                && applet._customIconWidget
                && applet._applet_icon_box
                && applet._applet_icon_box.get_child() === applet._customIconWidget) return;
            applet._tintKey = key;
            applet._tintSrc = svgPath;

            let file = Gio.File.new_for_path(svgPath);
            let [ok, content] = file.load_contents(null);
            if (!ok || !content) return;
            let text = ByteArray.toString(content);
            text = text.replace(/currentColor/g, ink);
            text = text.replace(/#bebebe/gi, ink);

            try {
                GLib.mkdir_with_parents(C.CACHE_DIR, 0o755);
            } catch (e2) {}
            let hex = ink.replace('#', '').toLowerCase();
            let tmpPath = C.CACHE_DIR + "/panel-icon-" + hex + ".svg";
            try {
                let tmp = Gio.File.new_for_path(tmpPath);
                tmp.replace_contents(text, null, false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            } catch (e3) {
                global.logError("QS tint write: " + e3.message);
                return;
            }
            try {
                let dir = Gio.File.new_for_path(C.CACHE_DIR);
                let en = dir.enumerate_children('standard::name',
                    Gio.FileQueryInfoFlags.NONE, null);
                if (en) {
                    let info = null;
                    let want = "panel-icon-" + hex + ".svg";
                    while ((info = en.next_file(null)) !== null) {
                        try {
                            let n = info.get_name();
                            if (/^panel-icon-[0-9a-f]{6}\.svg$/.test(n) && n !== want) {
                                Gio.File.new_for_path(C.CACHE_DIR + "/" + n).delete(null);
                            }
                        } catch (e4) {}
                    }
                    try { en.close(null); } catch (e5) {}
                }
            } catch (e6) {}

            let ratio = 3.75;
            try {
                let vw = text.match(/viewBox="[\d.\-]+\s+[\d.\-]+\s+([\d.]+)\s+([\d.]+)"/);
                if (vw) {
                    let w = parseFloat(vw[1]), h = parseFloat(vw[2]);
                    if (h > 0 && w > 0) ratio = w / h;
                } else {
                    let wm = text.match(/<svg[^>]*width="([\d.]+)"/);
                    let hm = text.match(/<svg[^>]*height="([\d.]+)"/);
                    if (wm && hm) {
                        let w = parseFloat(wm[1]), h = parseFloat(hm[1]);
                        if (h > 0 && w > 0) ratio = w / h;
                    }
                }
            } catch (e8) {}
            let scaledW = Math.round(height * ratio);

            applet._customIconActive = true;
            applet._iconMode = 'tint';
            if (!applet._customIconWidget) {
                applet._customIconWidget = new St.Bin({
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    x_expand: false,
                    y_expand: false
                });
            }
            applet._customIconWidget.set_width(scaledW);
            applet._customIconWidget.set_height(height);

            let cache = St.TextureCache.get_default();
            applet._iconLoadSeq = (applet._iconLoadSeq || 0) + 1;
            let mySeq = applet._iconLoadSeq;
            cache.load_image_from_file_async(tmpPath, scaledW, height, function(c, handle, actor) {
                if (mySeq !== applet._iconLoadSeq) return;
                if (actor) {
                    actor.set_size(scaledW, height);
                    applet._customIconWidget.set_child(actor);
                }
            });
            applet._applet_icon_box.set_child(applet._customIconWidget);
            applet._applet_icon_box.set_fill(false, false);
            applet._applet_icon_box.set_alignment(St.Align.MIDDLE, St.Align.MIDDLE);
        } catch (e) {
            global.logError("QS tint icon: " + e.message);
        }
    },

    applyPanelIconSize: function() {
        let applet = this._applet;
        try {
            if (applet._customIconActive) return;
            if (!applet._panelSettings) return;
            let size = this.getZoneIconSize() || 24;
            if (size > 0 && applet._applet_icon) {
                applet._applet_icon.set_icon_size(size);
            }
        } catch (e) {}
    }
};
module.exports = PanelIcon;
