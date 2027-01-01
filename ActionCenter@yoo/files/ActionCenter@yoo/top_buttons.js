// 顶部状态行：电池 + 可配置快捷按钮；四个子菜单模块的装配器。
// 子菜单逻辑已拆到同目录：notif_center.js / color_picker.js / drives_menu.js /
// favorites_menu.js；二级菜单的互斥显隐承载下沉到 submenu_kit.js（registerSubmenu /
// hideOthers），子模块之间不互相 require，避免 CJS 循环依赖。
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const XApp = imports.gi.XApp;
const C = require('./constants');
const SubmenuKit = require('./submenu_kit');
const NotifCenter = require('./notif_center');
const ColorPicker = require('./color_picker');
const DrivesMenu = require('./drives_menu');
const FavoritesMenu = require('./favorites_menu');
const RecentFilesMenu = require('./recent_files_menu');
const { _, MENU_CONTENT_WIDTH } = C;

// 固定顺序：电池打头，弹性空白殿后（新用户默认值；老用户缺失自动补齐）。
// 槽位：电池占 2 格，弹性空白占 0 格，其余占 1 格，上限 8 格。
const BUTTON_ORDER = ['battery', 'spacer', 'removable', 'favorites',
                      'screenshot', 'lock', 'power',
                      'notifications', 'updates', 'settings', 'colorpicker',
                      'neofetch', 'recent'];
const TOPBAR_MAX_SLOTS = 8;

function TopButtons(applet) {
    this._applet = applet;
    this._kit = new SubmenuKit(applet);
    // 子模块：通知中心/铃铛、取色器、可移动磁盘、收藏夹
    this._notif = new NotifCenter(applet, this._kit);
    this._color = new ColorPicker(applet);
    this._drives = new DrivesMenu(applet, this._kit);
    this._favs = new FavoritesMenu(applet, this._kit);
    this._recent = new RecentFilesMenu(applet, this._kit);
    // 各子菜单在 kit 注册表里登记自己，供 hideOthers 互斥收放
    this._registerSubmenu('notif', this._notif, '_notifVisible', '_notifSection');
    this._registerSubmenu('drive', this._drives, '_driveVisible', '_driveSection');
    this._registerSubmenu('fav', this._favs, '_favVisible', '_favSection');
    this._registerSubmenu('recent', this._recent, '_recentVisible', '_recentSection');
    this._statusTips = [];
}

// 子菜单与 kit 的对接：登记可见性/收起动作。
// 字段名各子模块自己定（_notifVisible/_driveVisible/_favVisible …），
// 这里按名传入；收起动作与原 _hideOthers 一致：直接 hide()，不走动画。
function _reg(mod, visField, secField) {
    return {
        isVisible: function() { return !!mod[visField]; },
        hide: function() {
            if (!mod[visField]) return;
            mod[visField] = false;
            let sec = mod[secField];
            if (sec && sec.actor) {
                try { sec.actor.hide(); } catch (e) {}
            }
        },
    };
}

TopButtons.prototype = {

    _getShow: function(key, def) {
        try {
            let s = this._applet._settings;
            if (!s) return def;
            return s.getValue(key);
        } catch(e) {
            return def;
        }
    },

    // 自定义按钮（设置 custom-buttons）：[{uid,name,icon,command,show}]
    _customButtons: function() {
        let out = [];
        try {
            let s = this._applet._settings;
            if (!s) return out;
            let rows = s.getValue('custom-buttons') || [];
            for (let i = 0; i < rows.length; i++) {
                let r = rows[i];
                let c = null;
                if (r && typeof r === 'object' && !(r instanceof Array)) {
                    c = { uid: String(r.uid || ''), name: String(r.name || ''),
                          icon: String(r.icon || ''), command: String(r.command || ''),
                          show: !!r.show };
                } else if (r instanceof Array && r.length >= 5) {
                    c = { uid: String(r[0]), name: String(r[1]),
                          icon: String(r[2]), command: String(r[3]),
                          show: !!r[4] };
                }
                if (c && c.uid && c.command) out.push(c);
            }
        } catch (e) {}
        return out;
    },

    // 顶栏显示 token（固定 id / spacer / custom:uid），按 topbar-order 排，
    // 缺失补齐、未知丢弃；电池 2 格、空白 0 格，超 8 格的跳过。
    visibleButtons: function() {
        let out = [];
        let customs = this._customButtons();
        let uids = [];
        for (let i = 0; i < customs.length; i++) uids.push('custom:' + customs[i].uid);
        let known = BUTTON_ORDER.concat(uids);
        let order = [];
        try {
            let s = this._applet._settings;
            let rows = s ? (s.getValue('topbar-order') || []) : [];
            for (let i = 0; i < rows.length; i++) {
                let t = (rows[i] instanceof Array) ? String(rows[i][0]) : String(rows[i]);
                if (known.indexOf(t) !== -1 && order.indexOf(t) === -1) order.push(t);
            }
        } catch (e) {}
        for (let i = 0; i < known.length; i++) {
            if (order.indexOf(known[i]) === -1) order.push(known[i]);
        }
        let bellOn = !this._kit.centerOn();
        let hasBattery = true;
        try { hasBattery = this._getShow('has-battery', true) !== false; } catch (e) {}
        let slots = 0;
        let costOf = function(tok) {
            if (tok === 'battery') return 2;
            if (tok === 'spacer') return 0;
            return 1;
        };
        for (let i = 0; i < order.length; i++) {
            let tok = order[i];
            if (tok === 'notifications' && !bellOn) continue;
            if (tok === 'battery' && !hasBattery) continue;
            // 取色器 X11 专用：Wayland 会话强制隐藏（开关开着也不显示）
            if (tok === 'colorpicker' && this._applet._isWayland) continue;
            // 更新管理器按钮：系统没装 mintupdate 时隐藏
            if (tok === 'updates' && this._applet._hasMintupdate === false) continue;
            if (slots + costOf(tok) > TOPBAR_MAX_SLOTS) continue;
            if (tok === 'spacer') {
                if (this._getShow('show-topbtn-spacer', false)) {
                    out.push(tok);
                }
                continue;
            }
            if (tok.indexOf('custom:') === 0) {
                let uid = tok.substr(7);
                for (let j = 0; j < customs.length; j++) {
                    if (customs[j].uid === uid && customs[j].show) {
                        out.push(tok);
                        slots += 1;
                        break;
                    }
                }
                continue;
            }
            if (this._getShow('show-topbtn-' + tok, true)) {
                out.push(tok);
                slots += costOf(tok);
            }
        }
        return out;
    },

    buildStatusRow: function() {
        let applet = this._applet;
        // 总开关：关则整行（电量+按钮）不建
        if (!this._getShow('show-section-topbar', true)) {
            applet._statusItem = null;
            // 顶栏整行不显示 = 更新按钮不在，系统托盘要还回去
            if (applet._updateMgr) {
                try { applet._updateMgr.syncTray(false); } catch (e) {}
                try { applet._updateMgr.stop(); } catch (e) {}
            }
            return;
        }
        let self = this;

        let outer = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 6px; padding: 2px 0;'
        });
        outer.set_width(MENU_CONTENT_WIDTH);

        // 电池药丸已并入按钮序列（battery 位，动态图标+电量）；弹性空白按位撑开

        // 重建时先销毁上轮的悬浮提示。
        // 两份登记的职责：_statusTips 是本模块的"本轮列表"（重建时按它销毁）；
        // applet._floatingTips 是全局销毁台账（applet 移除时兜底销毁所有浮层）。
        // 登记统一走 applet._registerFloating，销毁前 _markFloatingDead 让台账剪掉。
        if (this._statusTips) {
            for (let i = 0; i < this._statusTips.length; i++) {
                try { applet._markFloatingDead(this._statusTips[i]); } catch (e) {}
                try { this._statusTips[i].destroy(); } catch (e) {}
            }
        }
        this._statusTips = [];
        // applet 移除时统一销毁也走这里登记
        // 浮层登记走 applet 统一入口（带已销毁条目剪枝）

        let defs = {
            battery:       { label: _("Battery"), batteryDyn: true,
                             cb: function() {
                                 applet._ignoreClose = false;
                                 applet.menu.close();
                                 applet._spawnDetached(['cinnamon-settings', 'power']);
                             } },
            notifications: { icon: "actioncenter-notif-empty-symbolic", label: _("Notifications"),
                             cb: function() { self._notif.toggleMenu(); }, notifIcon: true },
            removable:     { icon: "drive-removable-media-symbolic", label: _("Removable Drives"),
                             cb: function() { self._drives.toggle(); } },
            favorites:     { icon: "xsi-user-favorites-symbolic", label: _("Favorites"),
                             cb: function() { self._favs.toggle(); } },
            screenshot:    { icon: "camera-photo-symbolic", label: _("Screenshot"),
                             cb: function() { applet._takeScreenshot(); } },
            settings:      { icon: "preferences-system-symbolic", label: _("Settings"),
                             cb: function() { applet._openSettings(); } },
            lock:          { icon: "system-lock-screen-symbolic", label: _("Lock Screen"),
                             cb: function() { applet._lockScreen(); } },
            power:         { icon: "system-shutdown-symbolic", label: _("Power"),
                             cb: function() { applet._powerMenu.togglePowerMenu(); } },
            colorpicker:   { icon: "actioncenter-color-picker-symbolic", label: _("Color Picker (X11)"),
                             cb: function() { self._color.pick(); } },
            neofetch:      { icon: "linuxmint-logo-badge-symbolic", label: _("Neofetch"),
                             cb: function() { applet._spawnDetached(['sh', '-c', "x-terminal-emulator -e bash -c 'neofetch; exec bash'"]); } },
            recent:        { icon: "document-open-recent-symbolic", label: _("Recent Files"),
                             cb: function() { self._recent.toggle(); } },
            updates:       { icon: "mintupdate-up-to-date-symbolic", label: _("Update Manager"),
                             updatesDyn: true,
                             cb: function() { if (applet._updateMgr) applet._updateMgr.open(); } }
        };

        // 自定义按钮：图标支持主题名或绝对路径，点按跑命令
        let customs = this._customButtons();
        for (let ci = 0; ci < customs.length; ci++) {
            (function(c) {
                defs['custom:' + c.uid] = {
                    label: c.name,
                    customIcon: c.icon,
                    cb: function() { applet._spawnDetached(['sh', '-c', c.command]); }
                };
            })(customs[ci]);
        }

        let shown = this.visibleButtons();
        for (let i = 0; i < shown.length; i++) {
            (function(id) {
                // 弹性空白：撑开左右两组按钮
                if (id === 'spacer') {
                    outer.add_child(new St.Widget({ x_expand: true }));
                    return;
                }
                let d = defs[id];
                if (!d) return;
                let btn = new St.Button({
                    style_class: "quick-settings-icon-button",
                    reactive: true, can_focus: true
                });
                if (id === 'battery') btn.add_style_class_name('ac-batt-btn');
                let hbox = new St.BoxLayout({ vertical: false, style: 'spacing: 2px;' });
                let iconWidget;
                if (d.batteryDyn) {
                    // 电池按钮：动态图标+电量沿用旧变量名，system_state 直接刷
                    applet._batteryIcon = new St.Icon({
                        icon_name: "battery-full-symbolic", icon_size: 16,
                        style_class: 'ac-icon'
                    });
                    applet._batteryLabel = new St.Label({
                        text: "...", y_align: Clutter.ActorAlign.CENTER,
                        style_class: 'ac-text'
                    });
                    hbox.add_child(applet._batteryIcon);
                    hbox.add_child(applet._batteryLabel);
                    iconWidget = null;
                } else if (d.customIcon && d.customIcon.indexOf('/') !== -1) {
                    // 绝对路径图标走文件图标
                    let gicon = null;
                    try {
                        gicon = new Gio.FileIcon({
                            file: Gio.file_new_for_path(d.customIcon) });
                    } catch (e) {}
                    iconWidget = new St.Icon({
                        gicon: gicon, icon_size: 16,
                        style_class: 'ac-icon'
                    });
                } else {
                    iconWidget = new St.Icon({
                        icon_name: d.customIcon || d.icon, icon_size: 16,
                        style_class: 'ac-icon'
                    });
                }
                if (iconWidget) hbox.add_child(iconWidget);
                if (d.notifIcon) {
                    // 未读图标切换（仿官方通知工具，有未读换铃铛+点，不显示数字）
                    self._notif.setBellIcon(iconWidget);
                }
                btn.set_child(hbox);
                btn.connect('clicked', d.cb);

                let tip = new St.Label({
                    style: 'padding: 2px 8px; border-radius: 4px; background-color: rgba(0,0,0,0.8); color: #fff; font-size: 12px;',
                    text: d.label, visible: false
                });
                Main.uiGroup.add_child(tip);
                self._statusTips.push(tip);
                applet._registerFloating(tip);
                btn.connect('enter-event', function() {
                    let [bx, by] = btn.get_transformed_position();
                    tip.set_position(bx + btn.get_width() / 2 - tip.get_width() / 2, by + btn.get_height() + 4);
                    tip.show();
                });
                btn.connect('leave-event', function() { tip.hide(); });

                // 更新管理器：按可用更新数切图标/提示，并启动轮询（幂等）
                if (d.updatesDyn && applet._updateMgr) {
                    applet._updateMgr.bindUI(iconWidget, tip);
                    applet._updateMgr.start();
                }

                outer.add_child(btn);
            })(shown[i]);
        }

        // 更新按钮在顶栏时接管系统托盘图标；被隐藏/被槽位挤掉时停轮询并恢复托盘
        let updatesShown = shown.indexOf('updates') !== -1;
        if (applet._updateMgr) {
            try { applet._updateMgr.syncTray(updatesShown); } catch (e) {}
            if (!updatesShown) {
                try { applet._updateMgr.stop(); } catch (e) {}
            }
        }

        // 按实际可用宽度收窄按钮：CSS 里 32px + 左右各 2px 边距（合计 4px）
        // + 6px 间距，8 个（含电池）刚好等于菜单内容宽 356px，**零余量**——
        // 以后改样式或加按钮就会把最后一个裁掉。这里按真实需求宽度反算每个
        // 按钮该多宽（下限 24px），超出就等比收窄；floor 余数摊给前几个按钮，
        // 保证首尾按钮到菜单边框各留 2px，左右对称。
        let shrinkButtons = function(row) {
            try {
                let kids = row.get_children();
                let btns = [];
                let spacers = 0;
                for (let i = 0; i < kids.length; i++) {
                    let k = kids[i];
                    if (k.constructor && k.constructor.name === 'St_Widget') spacers++;
                    else btns.push(k);
                }
                if (btns.length === 0) return;
                let avail = MENU_CONTENT_WIDTH;
                let spacing = 6;
                let gaps = (kids.length - 1) * spacing;
                // 固定占宽的部件：弹性空白吃掉剩余，先从总量里扣掉
                let fixed = 0;
                let shrinkable = [];
                for (let i = 0; i < btns.length; i++) {
                    let w = btns[i].get_preferred_width(-1)[1];
                    // 电池按钮是 width:auto（图标+百分比），给个下限不参与收窄
                    let isBatt = btns[i].has_style_class_name
                        && btns[i].has_style_class_name('ac-batt-btn');
                    if (isBatt) fixed += Math.max(w, 64);
                    else shrinkable.push(btns[i]);
                }
                if (shrinkable.length === 0) return;
                let per = Math.floor((avail - gaps - fixed) / shrinkable.length) - 4;
                if (per < 24) per = 24;                     // 再多也保底 24
                if (per >= 32) {
                    if (spacers > 0) return;                // 弹性空白吃掉余量
                    // 放得下且没有弹性空白：把余量摊进间距，首尾对称贴边
                    let consumed = fixed + gaps;
                    for (let i = 0; i < btns.length; i++) {
                        let isBatt = btns[i].has_style_class_name
                            && btns[i].has_style_class_name('ac-batt-btn');
                        consumed += (isBatt
                            ? Math.max(btns[i].get_preferred_width(-1)[1], 64) : 32) + 4;
                    }
                    let extra = avail - consumed;
                    if (extra > 0 && kids.length > 1) {
                        let add = Math.floor(extra / (kids.length - 1));
                        if (add > 0) {
                            // set_style 会整体替换样式串，padding 必须带上
                            row.set_style('spacing: ' + (spacing + add) +
                                          'px; padding: 2px 0;');
                        }
                    }
                    return;
                }
                let rem = avail - gaps - fixed - shrinkable.length * (per + 4);
                for (let i = 0; i < shrinkable.length; i++) {
                    let w = per + (i < rem ? 1 : 0);        // floor 余数摊给前几个
                    shrinkable[i].set_style('width: ' + w +
                                            'px; height: 32px; margin: 0 2px;');
                }
            } catch (e) {}
        };
        shrinkButtons(outer);

        let item = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        item.addActor(applet._wrapCentered(outer), { span: -1, expand: true });
        applet.menu.addMenuItem(item, 0);
        applet._statusItem = item;
    },

    // 设置变更后重建状态行（调顺序/显隐即时生效）
    rebuild: function() {
        let applet = this._applet;
        // 互斥归一（防外部直接改配置导致双开）：不能同时开启，都关允许；
        // 双开时关通知中心（顶栏优先）。已互斥时不写（不触发循环）
        try {
            let s = applet._settings;
            if (s) {
                let btn = !!s.getValue('show-topbtn-notifications');
                let center = !!s.getValue('show-notif-section');
                if (btn && center) s.setValue('show-notif-section', false);
            }
        } catch (e) {}
        if (this._statusTips) {
            for (let i = 0; i < this._statusTips.length; i++) {
                try { applet._markFloatingDead(this._statusTips[i]); } catch (e) {}
                try { this._statusTips[i].destroy(); } catch (e) {}
            }
            this._statusTips = [];
        }
        // _floatingTips 里同步摘掉，避免移除时重复 destroy（destroy 本来就 try 包着，双重保险）
        if (applet._statusItem) {
            try {
                if (applet._statusItem.actor.get_parent()) {
                    applet._statusItem.actor.get_parent().remove_child(applet._statusItem.actor);
                }
                applet._statusItem.destroy();
            } catch (e) {}
            applet._statusItem = null;
        }
        this._notifIcon = null;
        try { this.buildStatusRow(); } catch (e) {
            global.logError("QS buildStatusRow: " + e.message + "\n" + e.stack);
        }
        // 总开关联动关机菜单：关则不建，重开则重建（保持原来的展开状态）
        try {
            if (!this._getShow('show-section-topbar', true)) {
                applet._powerMenuVisible = false;
            }
            if (applet._powerMenu) applet._powerMenu.rebuildPowerMenu();
        } catch (e) {
            global.logError("QS rebuild power: " + e.message);
        }
        // 重建后各模块引用的开关 UI 不变（toggle 网格不动）；子菜单 wrapper 若存在则重建内容
        if (this._notifVisible) this._buildNotifBox();
        if (this._driveVisible) this._buildDriveBox();
        if (this._favVisible) this._buildFavBox();
        if (this._recentVisible) this._buildRecentBox();
        // 通知中心内容/位置刷新
        try { this.buildNotifCenter(); } catch (e) {
            global.logError("QS buildNotifCenter: " + e.message + "\n" + e.stack);
        }
    },

    // 子菜单互斥：一次只开一个（关机/亮度/通知/磁盘/收藏 + MPRIS 选择器）。
    // except 可取 'power'/'brightness'/'notif'/'drive'/'fav'/'chooser'，
    // 传 'chooser' 表示正在展开选择器：只藏五个盒子，不收选择器。
    // ==================== 子模块委托（applet.js 的调用面保持不变） ====================
    _registerSubmenu: function(id, mod, visField, secField) {
        this._kit.registerSubmenu(id, _reg(mod, visField, secField));
    },

    initNotifications: function() {
        this._notif.init();
    },

    initDrives: function() {
        this._drives.init();
    },

    initFavorites: function() {
        this._favs.init();
    },

    initRecentFiles: function() {
        this._recent.init();
    },

    buildNotifCenter: function() {
        this._notif.buildCenter();
    },

    pickScreenColor: function() {
        this._color.pick();
    },

    // 其它模块（关机/亮度/播放器选择器）打开自己的子菜单时，收起本模块这四个
    hideOtherSubmenus: function(except) {
        this._kit.hideOthers(except);
    },

    hideAllSubmenus: function() {
        this._kit.hideAll();
    },

    destroy: function() {
        try { this._notif.destroy(); } catch (e) {}
        try { this._drives.destroy(); } catch (e) {}
        try { this._favs.destroy(); } catch (e) {}
        try { this._recent.destroy(); } catch (e) {}
        try { this._color.destroy(); } catch (e) {}
        if (this._statusTips) {
            for (let i = 0; i < this._statusTips.length; i++) {
                try { this._statusTips[i].destroy(); } catch (e) {}
            }
            this._statusTips = [];
        }
    }
};
module.exports = TopButtons;
