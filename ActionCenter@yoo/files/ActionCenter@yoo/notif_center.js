// 顶栏按钮子模块：通知。铃铛下拉二级菜单 + 手机式通知中心 + 顶栏铃铛图标切换。
// 从 top_buttons.js 拆出（只搬位置不改逻辑）：只依赖 submenu_kit 与 applet。
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const Pango = imports.gi.Pango;
const MessageTray = imports.ui.messageTray;
const NotificationDestroyedReason = imports.ui.messageTray.NotificationDestroyedReason;
const C = require('./constants');
const { _, SUBMENU_ROW_WIDTH } = C;

function NotifCenter(applet, kit) {
    this._applet = applet;
    this._kit = kit;
    this._notifList = [];
    this._notifIcon = null;
    this._notifCenterSection = null;
    this._notifVisible = false;
    this._notifSection = null;
    this._notifTrayId = 0;
}

NotifCenter.prototype = {
    init: function() {
        let self = this;
        try {
            // 不 +1 就收不到 notify-applet-update（messageTray 注释原话），
            // 瞬态通知还会被直接销毁；移除时配对 -1
            MessageTray.extensionsHandlingNotifications++;
            this._notifTrayId = Main.messageTray.connect('notify-applet-update', function(tray, notification) {
                self._onNotification(notification);
            });
        } catch (e) {
            global.logError("QS notif watch: " + e.message);
        }
    },

    // 状态行建出铃铛按钮时把图标交给本模块，之后未读/已读切换由模块自己管
    setBellIcon: function(iconWidget) {
        this._notifIcon = iconWidget;
        this._updateNotifIcon();
    },

    // 通知只跟踪数据、自绘行，不抢 actor（actor 归官方通知工具，避免两边互偷）。
    _onNotification: function(notification) {
        try {
            if (this._notifList.indexOf(notification) !== -1) return;
            if (notification._destroyed) return;
            let self = this;
            this._notifList.push(notification);
            notification.connect('destroy', function() {
                let i = self._notifList.indexOf(notification);
                if (i !== -1) self._notifList.splice(i, 1);
                self._updateNotifIcon();
                if (self._notifVisible) self._buildNotifBox();
                if (self._kit.centerOn()) self.buildCenter();
            });
            this._updateNotifIcon();
            if (this._notifVisible) this._buildNotifBox();
            if (this._kit.centerOn()) this.buildCenter();
        } catch (e) {
            global.logError("QS notif add: " + e.message);
        }
    },

    // 未读图标切换（仿官方：无通知空铃铛，有未读换铃铛+点，不显示数字）
    _updateNotifIcon: function() {
        try {
            if (!this._notifIcon) return;
            let n = this._notifList.length;
            this._notifIcon.set_icon_name(n > 0 ?
                "actioncenter-notif-new-symbolic" : "actioncenter-notif-empty-symbolic");
        } catch (e) {}
    },

    // 相对时间（手机通知式）：刚刚 / N分钟前 / N小时前 / N天前。
    // 基准取通知自带的 _timestamp（创建/更新时刷新），拿不到就按现在。
    _notifAgo: function(notif) {
        try {
            let t = Date.now();
            try {
                let ts = notif._timestamp;
                if (ts instanceof Date) t = ts.getTime();
                else if (ts) t = parseInt(ts) || Date.now();
            } catch (e) {}
            let m = Math.floor(Math.max(0, Date.now() - t) / 60000);
            if (m < 1) return _("Just now");
            if (m < 60) return _("%d minutes ago").format(m);
            let h = Math.floor(m / 60);
            if (h < 24) return _("%d hours ago").format(h);
            return _("%d days ago").format(Math.floor(h / 24));
        } catch (e) {
            return "";
        }
    },

    toggleMenu: function() {
        let applet = this._applet;
        if (!this._notifSection) {
            this._buildNotifBox();
        }
        applet._startIgnoreClose();
        this._notifVisible = !this._notifVisible;
        if (this._notifVisible) {
            this._kit.hideOthers('notif');
            this._buildNotifBox();
            applet._animateSubmenu(this._notifSection.actor, true);
        } else {
            applet._animateSubmenu(this._notifSection.actor, false);
        }
    },

    // 通知行两种样式：center 手机式大卡片（图标+标题栏+正文+展开），
    // submenu 普通单行选项（标题 + 正文灰字同行 + 右侧时间/箭头）。
    // 定宽 312 不撑菜单；点行清除该条。
    // 读通知标题正文（body 不存在 notification.body 上，在 _bodyUrlHighlighter 文本里）
    _notifTexts: function(notif) {
        let title = '';
        let body = '';
        try { title = notif.title || _("Notification"); } catch (e) {}
        try {
            let hl = notif._bodyUrlHighlighter;
            if (hl && hl.actor) {
                if (hl.actor.clutter_text) body = hl.actor.clutter_text.get_text() || '';
                else if (hl.actor.get_text) body = hl.actor.get_text() || '';
                else if (typeof hl.actor.text === 'string') body = hl.actor.text;
            }
        } catch (e) { body = ''; }
        return { title: title, body: body };
    },

    // 通知中心手机式大卡片：来源图标 + 标题栏（标题左/时间箭头右） + 正文 + 展开。
    // 独立圆角底；定宽 312 不撑菜单；点卡片清除该条。
    _notifCenterCard: function(parent, notif) {
        let self = this;
        let t = this._notifTexts(notif);
        let title = t.title;
        let body = t.body;
        let rowStyle = 'spacing: 8px; padding: 6px 12px; border-radius: 8px; width: ' + SUBMENU_ROW_WIDTH + 'px; max-width: ' + SUBMENU_ROW_WIDTH + 'px;';
        let row = new St.BoxLayout({ vertical: false, style: rowStyle });
        // 卡片底走 CSS 类（跟深浅主题），圆角 inline 加大；悬浮高亮是同一 rowStyle
        // 加 inline 背景，离开恢复（class 底透出），见 stylesheet 注释
        row.add_style_class_name('ac-notif-card');
        rowStyle += ' border-radius: 12px;';
        row.set_style(rowStyle);
        try {
            let srcIcon = null;
            try {
                if (notif.source && notif.source.createNotificationIcon)
                    srcIcon = notif.source.createNotificationIcon();
            } catch (e) {}
            if (srcIcon) {
                try { srcIcon.set_y_align(Clutter.ActorAlign.START); } catch (e) {}
                row.add_child(srcIcon);
            }
        } catch (e) {}
        let col = new St.BoxLayout({ vertical: true, x_expand: true,
            style: 'spacing: 2px;' });
        let titleLbl = new St.Label({
            text: title,
            style: 'font-size: 13px; font-weight: bold;',
            style_class: 'ac-text',
            x_align: Clutter.ActorAlign.START,
            x_expand: true
        });
        try {
            if (titleLbl.clutter_text) titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        } catch (e) {}
        // 超长正文默认收起，时间旁加展开箭头（手机通知式）；展开态记通知上，重建保持
        let longBody = body && body.length > 32;
        let expanded = longBody && notif._qsExpanded === true;
        // 标题栏：标题左 + 时间/箭头右（同一点击区），两端对齐
        let titleBar = new St.BoxLayout({ vertical: false, x_expand: true,
            style: 'spacing: 8px;' });
        titleBar.add_child(titleLbl);
        let timeLbl = new St.Label({
            text: self._notifAgo(notif),
            style: 'font-size: 11px;',
            style_class: 'ac-faint',
            y_align: Clutter.ActorAlign.CENTER
        });
        if (longBody) {
            // 时间和箭头装进同一个按钮：点哪都一样展开/收起
            let expandBtn = new St.Button({ reactive: true,
                style: 'padding: 0 2px; border-width: 0;' });
            let expandBox = new St.BoxLayout({ vertical: false,
                style: 'spacing: 2px;' });
            expandBox.add_child(timeLbl);
            let expandIcon = new St.Icon({
                icon_name: expanded ? 'pan-up-symbolic' : 'pan-down-symbolic',
                icon_size: 12,
                style_class: 'ac-faint',
                y_align: Clutter.ActorAlign.CENTER
            });
            expandBox.add_child(expandIcon);
            expandBtn.set_child(expandBox);
            expandBtn.connect('clicked', function() {
                notif._qsExpanded = !notif._qsExpanded;
                try {
                    expandIcon.set_icon_name(notif._qsExpanded ?
                        'pan-up-symbolic' : 'pan-down-symbolic');
                } catch (e) {}
                try {
                    if (bodyLbl && bodyLbl.clutter_text) {
                        if (notif._qsExpanded) {
                            bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                            bodyLbl.clutter_text.line_wrap = true;
                            // 展开态不取齐，恢复自然高
                            try {
                                titleBar.set_style('spacing: 8px;');
                                bodyLbl.set_style('font-size: 12px;');
                            } catch (e2) {}
                        } else {
                            bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                            bodyLbl.clutter_text.line_wrap = false;
                        }
                    }
                } catch (e) {}
            });
            // 嵌套在行按钮里：吃掉冒泡，免得点时间/箭头把整条通知清掉。
            // connect_after 让 St 自己的按下/弹起先跑完（clicked 照发），再拦冒泡。
            let stopProp = function() { return Clutter.EVENT_STOP; };
            expandBtn.connect_after('button-press-event', stopProp);
            expandBtn.connect_after('button-release-event', stopProp);
            titleBar.add_child(expandBtn);
        } else {
            titleBar.add_child(timeLbl);
        }
        col.add_child(titleBar);
        let bodyLbl = null;
        if (body) {
            bodyLbl = new St.Label({
                text: body,
                style: 'font-size: 12px;',
                style_class: 'ac-faint',
                x_align: Clutter.ActorAlign.START,
                x_expand: true
            });
            try {
                if (bodyLbl.clutter_text) {
                    if (expanded) {
                        bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                        bodyLbl.clutter_text.line_wrap = true;
                    } else {
                        bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                    }
                }
            } catch (e) {}
            col.add_child(bodyLbl);
        }
        row.add_child(col);
        self._kit.buttonize(parent, row, rowStyle, function() {
            try { notif.destroy(NotificationDestroyedReason.DISMISSED); } catch (e) {}
        });
    },

// 铃铛子菜单单行选项：收起时一行（标题 + 正文灰字同行省略 + 右侧时间/箭头），
    // 行内间距/padding 跟 kit.row 的其它子菜单选项完全一致，收起即普通单行高度。
    // 长正文（>32 字）点箭头把正文挪到第二行整行换行，展开态记通知上，重建保持。
    // 无来源图标、无独立底色。定宽 312 不撑菜单；点行清除该条。
    _notifSubmenuRow: function(parent, notif) {
        let self = this;
        let t = this._notifTexts(notif);
        let title = t.title;
        let body = t.body;
        // 子菜单是单行：正文里的显式换行会被 Pango 认成多行（Pango 认 \n），
        // 收起态就撑成 2~3 行、比关机菜单选项高一倍。压成空格，保证永远单行。
        if (body) body = body.replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
        let rowStyle = 'spacing: 6px; padding: 8px 12px; border-radius: 6px; width: ' + SUBMENU_ROW_WIDTH + 'px; max-width: ' + SUBMENU_ROW_WIDTH + 'px;';
        let row = new St.BoxLayout({ vertical: false, style: rowStyle });
        let col = new St.BoxLayout({ vertical: true, x_expand: true,
            style: 'spacing: 2px;' });
        // 第一行：标题 + 正文（收起态）+ 时间/箭头
        let line = new St.BoxLayout({ vertical: false, x_expand: true,
            style: 'spacing: 6px;' });
        let longBody = body && body.length > 32;
        let expanded = longBody && notif._qsExpanded === true;
        let titleLbl = new St.Label({
            text: title,
            // 收起时正文要抢剩余宽度，标题封顶省略；没正文就自己撑满
            style: 'font-size: 13px;' + (body ? ' max-width: 160px;' : ''),
            style_class: 'ac-text',
            x_align: Clutter.ActorAlign.START,
            x_expand: !body,
            y_align: Clutter.ActorAlign.CENTER
        });
        try {
            if (titleLbl.clutter_text) titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        } catch (e) {}
        // 正文：收起在标题右边同行（灰字 + 省略号），展开时挪到第二行整行换行
        let bodyLbl = null;
        if (body) {
            bodyLbl = new St.Label({
                text: body,
                style: 'font-size: 12px;',
                style_class: 'ac-faint',
                x_align: Clutter.ActorAlign.START,
                x_expand: true,
                y_align: expanded ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER
            });
            try {
                if (bodyLbl.clutter_text) {
                    if (expanded) {
                        bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                        bodyLbl.clutter_text.line_wrap = true;
                    } else {
                        bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                    }
                }
            } catch (e) {}
        }
        line.add_child(titleLbl);
        if (bodyLbl && !expanded) line.add_child(bodyLbl);
        // 展开态正文占了第二行，第一行靠这个弹性空位把时间/箭头顶到右边。
        // 空位和正文都插在时间/箭头之前（见 beforeTime），别用 add_child 追加到末尾。
        let spacer = new St.Widget({ x_expand: true });
        if (body && expanded) line.add_child(spacer);
        let timeBtn = null;
        let timeLbl = new St.Label({
            text: self._notifAgo(notif),
            style: 'font-size: 11px;',
            style_class: 'ac-faint',
            y_align: Clutter.ActorAlign.CENTER
        });
        if (longBody) {
            // 时间和箭头装进同一个按钮：点哪都一样展开/收起
            let expandBtn = new St.Button({ reactive: true,
                style: 'padding: 0 2px; border-width: 0;' });
            let expandBox = new St.BoxLayout({ vertical: false,
                style: 'spacing: 2px;' });
            expandBox.add_child(timeLbl);
            let expandIcon = new St.Icon({
                icon_name: expanded ? 'pan-up-symbolic' : 'pan-down-symbolic',
                icon_size: 12,
                style_class: 'ac-faint',
                y_align: Clutter.ActorAlign.CENTER
            });
            expandBox.add_child(expandIcon);
            expandBtn.set_child(expandBox);
            timeBtn = expandBtn;
            expandBtn.connect('clicked', function() {
                notif._qsExpanded = !notif._qsExpanded;
                try {
                    expandIcon.set_icon_name(notif._qsExpanded ?
                        'pan-up-symbolic' : 'pan-down-symbolic');
                } catch (e) {}
                try {
                    if (!bodyLbl) return;
                    if (notif._qsExpanded) {
                        // 正文搬到第二行，整行换行不再截断
                        if (bodyLbl.get_parent() === line) line.remove_child(bodyLbl);
                        col.add_child(bodyLbl);
                        // 空位插在时间/箭头前面，靠它把时间/箭头顶到行尾
                        if (!spacer.get_parent()) beforeTime(spacer);
                        bodyLbl.set_style('font-size: 12px;');
                        bodyLbl.y_align = Clutter.ActorAlign.START;
                        if (bodyLbl.clutter_text) {
                            bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                            bodyLbl.clutter_text.line_wrap = true;
                        }
                    } else {
                        // 收回标题右边同行（必须插在时间/箭头前面，
                        // 否则 add_child 会排成 标题+时间+正文），恢复普通单行高度
                        if (bodyLbl.get_parent() === col) col.remove_child(bodyLbl);
                        beforeTime(bodyLbl);
                        if (spacer.get_parent()) line.remove_child(spacer);
                        bodyLbl.set_style('font-size: 12px;');
                        bodyLbl.y_align = Clutter.ActorAlign.CENTER;
                        if (bodyLbl.clutter_text) {
                            bodyLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                            bodyLbl.clutter_text.line_wrap = false;
                        }
                    }
                } catch (e) {}
            });
            // 嵌套在行按钮里：吃掉冒泡，免得点时间/箭头把整条通知清掉
            let stopProp = function() { return Clutter.EVENT_STOP; };
            expandBtn.connect_after('button-press-event', stopProp);
            expandBtn.connect_after('button-release-event', stopProp);
            line.add_child(expandBtn);
        } else {
            line.add_child(timeLbl);
        }
        // 时间/箭头（或纯时间）始终是 line 的最后一个子级；正文和弹性空位都得插在它前面，
        // 否则 add_child 追加到末尾会排成 标题+时间+正文，或时间/箭头被挤到标题旁。
        let beforeTime = function(actor) {
            let ch = line.get_children();
            let idx = ch.indexOf(timeBtn);
            if (idx < 0) idx = ch.length;
            line.insert_child_at_index(actor, idx);
        };
        col.add_child(line);
        if (bodyLbl && expanded) col.add_child(bodyLbl);
        row.add_child(col);
        self._kit.buttonize(parent, row, rowStyle, function() {
            try { notif.destroy(NotificationDestroyedReason.DISMISSED); } catch (e) {}
        });
    },

    // 手机下拉式通知中心：无标头直接卡片，空时占位；位置由菜单版块排序定，
    // 这里只追加到末尾，统一由 MenuOrder.applyOrder 归位。
    buildCenter: function() {
        let applet = this._applet;
        let self = this;
        this._notifCenterSection = this._kit.dropSection(this._notifCenterSection);
        this._notifCenterSection = null;
        if (!this._kit.centerOn()) return;
        // 空时整个版块隐藏（不显示占位）
        if (this._notifList.length === 0) return;
        let box = this._kit.box();
        // 通知中心外盒不要底色：卡片自己有底，外层只留定位宽（手机通知中心式悬浮卡片）
        try { box.remove_style_class_name('ac-box'); } catch (e) {}
        let inner = this._kit.scrollWrap(box, 'notifcenter-max-height');
        inner.set_style('spacing: 8px;');
        let shown = this._notifList.slice().reverse();
        for (let i = 0; i < shown.length; i++) {
            this._notifCenterCard(inner, shown[i]);
        }
        // 底部圆形清除叉（手机通知中心同款）：空时不显示；开关可藏
        if (shown.length > 0 && this._kit.setting('show-notif-clear', true)) {
            let clearBar = new St.BoxLayout({ vertical: false, x_expand: true,
                style: 'padding: 8px 0 2px;' });
            clearBar.add_child(new St.Widget({ x_expand: true }));
            let xbtn = new St.Button({ reactive: true, can_focus: true,
                style_class: 'ac-notif-clear' });
            xbtn.set_child(new St.Icon({
                icon_name: 'window-close-symbolic', icon_size: 16,
                style_class: 'ac-icon'
            }));
            xbtn.connect('clicked', function() {
                let list = self._notifList.slice();
                for (let j = 0; j < list.length; j++) {
                    try { list[j].destroy(NotificationDestroyedReason.DISMISSED); } catch (e) {}
                }
            }.bind(this));
            clearBar.add_child(xbtn);
            clearBar.add_child(new St.Widget({ x_expand: true }));
            box.add_child(clearBar);
        }
        let pos = 0;
        try {
            pos = applet.menu._getMenuItems().length;
        } catch (e) {}
        this._notifCenterSection = this._kit.wrap(box, pos);
        try { this._notifCenterSection.actor.show(); } catch (e) {}
    },

    _buildNotifBox: function() {
        let applet = this._applet;
        this._notifSection = this._kit.dropSection(this._notifSection);
        let box = this._kit.box();
        let n = this._notifList.length;
        this._kit.header(box, "actioncenter-notif-empty-symbolic",
            n > 0 ? (_("Notifications") + " (" + n + ")") : _("No notifications"));
        let self = this;
        let inner = this._kit.scrollWrap(box);
        // 行间距归零：跟关机菜单一样逐行紧贴，行高 34px 一致（滚动条另算）
        try { inner.set_style('spacing: 0px;'); } catch (e) {}
        // 最新在前；自绘富文本行（标题+正文+来源图标），定宽不撑菜单
        let shown = this._notifList.slice().reverse();
        for (let i = 0; i < shown.length; i++) {
            this._notifSubmenuRow(inner, shown[i]);
        }
        if (n > 0) {
            this._kit.row(box, _("Clear notifications"), function() {
                let list = self._notifList.slice();
                for (let i = 0; i < list.length; i++) {
                    try { list[i].destroy(NotificationDestroyedReason.DISMISSED); } catch (e) {}
                }
            });
        }
        this._kit.row(box, _("Notification Settings"), function() {
            applet._ignoreClose = false;
            applet.menu.close();
            Mainloop.timeout_add(300, function() {
                applet._spawnDetached(['cinnamon-settings', 'notifications']);
                return false;
            });
        }.bind(this));
        this._notifSection = this._kit.wrapSubmenu(box);
        if (this._notifVisible) {
            try { this._notifSection.actor.show(); } catch (e) {}
        }
    },

    // ==================== 屏幕吸管取色 ====================
    // 为什么必须走 scripts/pick_point.py 子进程：CJS 拿不到外壳窗口的 GdkWindow，
    // gdk_seat_grab 只能抓根窗口，事件不会回到 St 的 actor 树（实测点击收不到）。
    // 子进程照 Gpick 的做法：自建 override-redirect 全屏窗口，在自己窗口上抓 seat，
    // 点哪取哪，坐标/颜色由子进程从 stdout 回传，这里只管剪贴板 + 色卡提示。
    // 附带坑：抓取时**不要**自定义光标，改根窗口光标会残留成叉形。
    destroy: function() {
        try {
            if (this._notifTrayId && Main.messageTray) {
                Main.messageTray.disconnect(this._notifTrayId);
            }
        } catch (e) {}
        this._notifTrayId = 0;
        try {
            if (MessageTray.extensionsHandlingNotifications > 0) {
                MessageTray.extensionsHandlingNotifications--;
            }
        } catch (e) {}
        this._notifList = [];
    }
};
module.exports = NotifCenter;
