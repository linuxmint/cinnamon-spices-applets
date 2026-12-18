// 内联子菜单公共套件：关机 / 通知 / 磁盘 / 收藏四个二级菜单共用同一套盒子。
// 固定宽度（外盒 336 / 行内容 312），不参与主菜单宽度计算。
// St 实测为 content-box（box-sizing 无效）：style width = 内容宽，总占宽 = width + padding。
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Pango = imports.gi.Pango;
const PopupMenu = imports.ui.popupMenu;
const Mainloop = imports.mainloop;
const C = require('./constants');
const { SUBMENU_BOX_WIDTH, SUBMENU_ROW_WIDTH } = C;


function SubmenuKit(applet) {
    this._applet = applet;
}

SubmenuKit.prototype = {
    setting: function(key, def) {
        try {
            let s = this._applet._settings;
            if (!s) return def;
            return s.getValue(key);
        } catch (e) {
            return def;
        }
    },

    // 外盒：圆角底色
    box: function() {
        let box = new St.BoxLayout({
            vertical: true,
            style: 'margin: 4px 6px; padding: 4px; border-radius: 10px; width: ' +
                SUBMENU_BOX_WIDTH + 'px; max-width: ' + SUBMENU_BOX_WIDTH + 'px;'
        });
        box.add_style_class_name('ac-box');
        return box;
    },

    // 标头：图标 + 粗体标题（透明底）
    header: function(box, iconName, text, iconSize) {
        let row = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 10px; padding: 6px 12px; width: ' + SUBMENU_ROW_WIDTH +
                'px; max-width: ' + SUBMENU_ROW_WIDTH + 'px;'
        });
        row.add_child(new St.Icon({
            icon_name: iconName, icon_size: iconSize || 16,
            style_class: 'ac-icon',
            y_align: Clutter.ActorAlign.CENTER
        }));
        row.add_child(new St.Label({
            text: text,
            style: 'font-weight: bold; font-size: 14px;',
            style_class: 'ac-text',
            y_align: Clutter.ActorAlign.CENTER
        }));
        box.add_child(row);
    },

    // 行悬浮高亮（所有自定义行共用；行本身非 reactive 吃不到 CSS :hover，
    // 必须挂在 reactive 的按钮上按当前主题现算）
    rowHover: function(btn, row, rowStyle) {
        let applet = this._applet;
        btn.connect('enter-event', function() {
            let light = false;
            try { light = applet.menu.actor.has_style_class_name('actioncenter-light'); } catch (e) {}
            row.set_style(rowStyle + ' background-color: ' +
                (light ? 'rgba(0,0,0,0.09);' : 'rgba(255,255,255,0.12);'));
        });
        btn.connect('leave-event', function() { row.set_style(rowStyle); });
    },

    // 纯文本行（左对齐 + 超长省略 + 悬浮高亮）。
    // opts.closeMenu=true（关机菜单）：先关主菜单再 idle 执行动作；
    // 否则只执行动作（调用方自己决定关不关菜单）。
    row: function(box, label, onActivate, opts) {
        let applet = this._applet;
        let closeMenu = opts && opts.closeMenu;
        let rowStyle = 'spacing: 6px; padding: 8px 12px; border-radius: 6px; width: ' +
            SUBMENU_ROW_WIDTH + 'px; max-width: ' + SUBMENU_ROW_WIDTH + 'px;';
        let row = new St.BoxLayout({ vertical: false, style: rowStyle });
        let lbl = new St.Label({
            text: label,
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
        let btn = new St.Button({ reactive: true, can_focus: true, x_expand: true,
            style: 'padding: 0; border-width: 0;' });
        btn.set_child(row);
        this.rowHover(btn, row, rowStyle);
        if (closeMenu) {
            btn.connect('clicked', function() {
                applet._ignoreClose = false;
                applet.menu.close();
                Mainloop.idle_add(onActivate);
            });
        } else {
            btn.connect('clicked', function() {
                try { onActivate(); } catch (e) { global.logError("QS submenu row: " + e.message); }
            });
        }
        box.add_child(btn);
        return btn;
    },

    // 把已建好的自定义行（图标/附加按钮等）包成悬浮按钮：磁盘/收藏行用。
    // onClicked 只管业务（如顺手关菜单），异常自吞并记日志。
    buttonize: function(parent, row, rowStyle, onClicked) {
        let btn = new St.Button({ reactive: true, can_focus: true, x_expand: true,
            style: 'padding: 0; border-width: 0;' });
        btn.set_child(row);
        this.rowHover(btn, row, rowStyle);
        btn.connect('clicked', function() {
            try { onClicked(); } catch (e) { global.logError("QS submenu row: " + e.message); }
        });
        parent.add_child(btn);
        return btn;
    },

    // 可变选项的滚动外框：超出用户设定的最大高度出纵向滚动条。
    // 标头/固定操作行放外层不进滚动；外层不再包滚动（嵌套滚动条互打架）。
    // heightKey 覆盖默认的高度设置键（通知中心用自己的）。
    scrollWrap: function(outer, heightKey) {
        let h = 300;
        try { h = parseInt(this.setting(heightKey || 'submenu-max-height', 300)) || 300; } catch (e) {}
        if (h < 120) h = 120;
        if (h > 600) h = 600;
        let scroll = new St.ScrollView({
            x_fill: true, y_fill: false,
            style: 'max-height: ' + h + 'px;'
        });
        // 滚动条平时隐藏、鼠标进滚动区才显。CSS 的 :hover 对 ScrollView 不可靠，
        // 所以下面用 JS 挂 enter/leave 写透明度，CSS 只留最小宽（.ac-autoscroll）。
        try { scroll.add_style_class_name('ac-autoscroll'); } catch (e) {}
        try { scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC); } catch (e) {}
        try {
            let vbar = scroll.get_vscroll_bar();
            if (vbar) {
                vbar.opacity = 0;
                scroll.connect('enter-event', function() {
                    try { vbar.opacity = 255; } catch (e) {}
                });
                scroll.connect('leave-event', function() {
                    try { vbar.opacity = 0; } catch (e) {}
                });
            }
        } catch (e) {}
        let inner = new St.BoxLayout({ vertical: true, x_expand: true,
            style: 'spacing: 2px;' });
        scroll.add_actor(inner);
        outer.add_child(scroll);
        return inner;
    },

    // 分隔线
    separator: function(box) {
        box.add_child(new St.Widget({
            style: 'height: 1px; width: ' + (SUBMENU_BOX_WIDTH - 24) +
                'px; max-width: ' + (SUBMENU_BOX_WIDTH - 24) + 'px; margin: 4px 12px;',
            style_class: 'ac-sep'
        }));
    },

    // 包成无响应菜单项并插到指定位置，初始隐藏
    wrap: function(box, pos) {
        let applet = this._applet;
        let wrapper = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        wrapper.addActor(box, { span: -1 });
        wrapper.actor.hide();
        try {
            let n = applet.menu._getMenuItems().length;
            if (pos < 0 || pos >= n) applet.menu.addMenuItem(wrapper);
            else applet.menu.addMenuItem(wrapper, pos);
        } catch (e) {
            applet.menu.addMenuItem(wrapper);
        }
        return wrapper;
    },

    // 二级菜单相对顶栏按钮行的方向（设置 → 顶栏按钮 → 子菜单 → 显示位置）。
    // 'above' 供底部面板使用：子菜单插在按钮行之前，视觉上朝按钮上方展开。
    above: function() {
        try { return this._applet._submenuAbove(); } catch (e) { return false; }
    },

    // 通知/磁盘/收藏/关机四个二级菜单统一插入按钮行旁边：
    // 'below'（默认）插在按钮行之后，'above' 插在其之前。
    // 位置在这里只是初始落点；菜单打开时 applyOrder 会按同一方向整体归位。
    wrapSubmenu: function(box) {
        let applet = this._applet;
        let above = this.above();
        let pos = -1;
        try {
            let items = applet.menu._getMenuItems();
            if (applet._statusItem && applet._statusItem.actor) {
                for (let i = 0; i < items.length; i++) {
                    if (items[i] === applet._statusItem) {
                        pos = above ? i : i + 1;
                        break;
                    }
                }
            }
        } catch (e) {}
        let wrapper = this.wrap(box, pos);
        // 展开动画方向跟着走（applet._animateSubmenu 读此标记）
        try { wrapper.actor._acAbove = above; } catch (e) {}
        return wrapper;
    },


    // ============ 二级菜单承载（下沉自 top_buttons.js）============
    // 四个子菜单（通知/磁盘/收藏/取色）各注册一条记录，开一个先关掉其余，
    // 避免子模块之间互相 require（那会形成循环依赖，CJS 拿到半成品 exports）。
    registerSubmenu: function(id, rec) {
        this._submenus = this._submenus || {};
        this._submenus[id] = rec;
    },

    unregisterSubmenu: function(id) {
        if (this._submenus) delete this._submenus[id];
    },

    // 通知中心版块是否启用（铃铛与通知中心互斥时用）。
    // 默认 false：与原 top_buttons._centerOn 语义一致（取不到键按关处理）
    centerOn: function() {
        try {
            return !!this.setting('show-notif-section', false);
        } catch (e) {
            return false;
        }
    },

    // 打开 id 之外的都收起来；'none' = 全收
    hideOthers: function(except) {
        let applet = this._applet;
        let subs = this._submenus || {};
        for (let id in subs) {
            if (id === except) continue;
            let rec = subs[id];
            try {
                if (rec.isVisible && rec.isVisible()) rec.hide();
            } catch (e) {}
        }
        // 这几个挂在 applet 上（不在本 kit 的注册表里）
        if (except !== 'power' && applet._powerMenuVisible && applet._powerSection) {
            applet._powerMenuVisible = false;
            try { applet._powerSection.actor.hide(); } catch (e) {}
        }
        if (except !== 'brightness' && applet._brightnessVisible && applet._brightnessSection) {
            applet._brightnessVisible = false;
            try { applet._brightnessSection.actor.hide(); } catch (e) {}
        }
        if (except !== 'chooser' && applet._mprisController) {
            try { applet._mprisController._collapseChooser(); } catch (e) {}
        }
    },

    hideAll: function() {
        this.hideOthers('none');
    },

    // 旧 section 安全销毁（调用方：this._xSection = kit.dropSection(this._xSection)）
    dropSection: function(section) {
        if (section) {
            try {
                if (section.actor.get_parent()) {
                    section.actor.get_parent().remove_child(section.actor);
                }
                section.destroy();
            } catch (e) {}
        }
        return null;
    }
};
module.exports = SubmenuKit;
