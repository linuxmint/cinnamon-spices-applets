const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Pango = imports.gi.Pango;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const C = require('./constants');
const { _, TOGGLE_WIDTH, TOGGLE_HEIGHT, TOGGLE_ICON_HEIGHT, ARROW_WIDTH,
        MENU_CONTENT_WIDTH } = C;

function ToggleManager(applet) {
    this._applet = applet;
}

// 开关网格：网络/蓝牙（含右侧箭头）与四个常规开关共用 createToggleRow，
// 差异只在有无 onSettings；行内 _icon/_nameLabel/_statusLabel 引用供外部更新。
ToggleManager.prototype = {
    // 图标按钮模式：四个常规开关（性能/夜灯/深色/飞行）显示为方形图标按钮，
    // 网络与蓝牙行保持原样（它们有状态文字和右侧箭头，压成方块表达不了）
    _iconMode: function() {
        try {
            if (this._applet._settings) return !!this._applet._settings.getValue('toggle-icon-mode');
        } catch (e) {}
        return false;
    },

    buildToggleGrid: function() {
        let applet = this._applet;

        let container = new St.BoxLayout({
            vertical: true,
            style: 'spacing: 6px;'
        });
        container.set_width(MENU_CONTENT_WIDTH);

        applet._toggleButtons = {};
        // 结构行（图标钮行 / 两列行）登记：全隐时整行一起隐藏，
        // 否则空行仍参与 BoxLayout 的 spacing（图标钮行还带固定行高）→ 留白
        this._gridRows = [];

        let topRow = new St.BoxLayout({
            vertical: false, style: 'spacing: 6px;'
        });
        topRow.add_child(this.createToggleRow({
            id: 'network',
            iconName: 'network-wireless-symbolic',
            label: _("Network"),
            onClick: function() { applet.onNetworkClick(); },
            onSettings: function() { applet.openWifiSettings(); }
        }));
        topRow.add_child(this.createToggleRow({
            id: 'bluetooth',
            iconName: 'bluetooth-symbolic',
            label: _("Bluetooth"),
            onClick: function() { applet.onBluetoothClick(); },
            onSettings: function() { applet.openBluetoothSettings(); }
        }));
        container.add_child(topRow);

        let regular = [
            { id: 'performance', icon: 'power-profile-balanced-symbolic',
              label: _("Power Mode"),   cb: function() { applet._themeSwitcher.togglePerformanceMode(); } },
            { id: 'nightlight',  icon: 'night-light-symbolic',
              label: _("Night Light"),  cb: function() { applet._themeSwitcher.toggleNightLight(); } },
            { id: 'darkmode',    icon: 'preferences-desktop-appearance-symbolic',
              label: _("Dark Mode"),   cb: function() { applet._themeSwitcher.toggleDarkMode(); } },
            { id: 'airplane',    icon: 'airplane-mode-symbolic',
              label: _("Airplane Mode"), cb: function() { applet._themeSwitcher.toggleAirplaneMode(); } }
        ];
        // 勿扰模式 / 高刷切换：控制器各自不可用时（Wayland、无 xrandr、
        // 缺 notifications schema）不出现，避免点了没反应
        if (applet._focusMode && applet._focusMode.available()) {
            regular.push({ id: 'focus', icon: 'user-busy-symbolic',
                label: _("Do Not Disturb"),
                cb: function() { applet._focusMode.toggle(); } });
        }
        if (applet._refreshRate && applet._refreshRate.available()) {
            regular.push({ id: 'refresh', icon: 'view-reveal-symbolic',
                label: _("High Refresh Mode"),
                cb: function() { applet._refreshRate.toggle(); } });
        }
        // 按 toggle-order 排序 + 按 show-toggle-* 过滤隐藏项
        try {
            let orderRows = applet._settings.getValue('toggle-order') || [];
            let order = [];
            for (let i = 0; i < orderRows.length; i++) {
                let r = orderRows[i];
                if (Array.isArray(r) && r.length > 0) order.push(String(r[0]));
                else if (typeof r === 'string') order.push(r);
            }
            let shown = {};
            let filtered = [];
            for (let i = 0; i < regular.length; i++) {
                let tid = regular[i].id;
                let showKey = 'show-toggle-' + tid;
                // 先查显式 show-toggle-* 设置，没有则默认显示
                let visible;
                try { visible = applet._settings.getValue(showKey); } catch (e) { visible = true; }
                if (visible !== false) { filtered.push(regular[i]); shown[tid] = true; }
            }
            let idMap = {};
            for (let i = 0; i < filtered.length; i++) idMap[filtered[i].id] = filtered[i];
            let reordered = [];
            for (let i = 0; i < order.length; i++) {
                if (shown[order[i]]) { reordered.push(idMap[order[i]]); shown[order[i]] = false; }
            }
            for (let k in shown) { if (shown[k] && idMap[k]) reordered.push(idMap[k]); }
            regular = reordered;
        } catch (eOrd) {
            global.logError("QS toggle-order: " + eOrd.message);
        }

        if (this._iconMode()) {
            // 长方形图标按钮：每行 cols 个（默认 6），按钮均分整行宽度，
            // 左右边缘与网络/蓝牙行严格对齐（不用固定边长 + 伸缩空件，避免缝隙忽大忽小）
            let cols = 6;
            try {
                let c = applet._settings.getValue('toggle-icon-cols');
                if (c >= 3 && c <= 8) cols = c;
            } catch (eCols) {}
            for (let start = 0; start < regular.length; start += cols) {
                let sqRow = new St.BoxLayout({
                    vertical: false, style: 'spacing: 6px;'
                });
                sqRow.set_width(MENU_CONTENT_WIDTH);
                let end = Math.min(start + cols, regular.length);
                for (let q = start; q < end; q++) {
                    sqRow.add_child(this.createIconToggle({
                        id: regular[q].id,
                        iconName: regular[q].icon,
                        label: regular[q].label,
                        onClick: regular[q].cb
                    }));
                }
                sqRow.set_height(TOGGLE_ICON_HEIGHT);
                container.add_child(sqRow);
                this._gridRows.push(sqRow);
            }
        } else {
            for (let i = 0; i < regular.length; i += 2) {
                let rowBox = new St.BoxLayout({
                    vertical: false, style: 'spacing: 6px;'
                });
                rowBox.add_child(this.createToggleRow({
                    id: regular[i].id,
                    iconName: regular[i].icon,
                    label: regular[i].label,
                    onClick: regular[i].cb
                }));
                if (i + 1 < regular.length) {
                    rowBox.add_child(this.createToggleRow({
                        id: regular[i + 1].id,
                        iconName: regular[i + 1].icon,
                        label: regular[i + 1].label,
                        onClick: regular[i + 1].cb
                    }));
                }
                container.add_child(rowBox);
                this._gridRows.push(rowBox);
            }
        }

        let item = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        item.addActor(applet._wrapCentered(container), { span: -1, expand: true });
        if (applet._menuOrder) applet._menuOrder.insertOrdered('toggle', item);
        else applet.menu.addMenuItem(item);
        applet._toggleItem = item;

        // 勿扰模式/高刷是运行态开关：构建完立刻按真实状态上色
        try { if (applet._focusMode) applet._focusMode.syncUi(); } catch (e) {}
        try { if (applet._refreshRate) applet._refreshRate.sync(); } catch (e2) {}
    },

    createToggleRow: function(config) {
        let applet = this._applet;
        let row = new St.BoxLayout({
            vertical: false,
            style_class: 'quick-settings-toggle',
            style: 'spacing: 0;',
            x_expand: false
        });
        row.set_width(TOGGLE_WIDTH);
        row.set_height(TOGGLE_HEIGHT);

        let mainBtnWidth = config.onSettings ? TOGGLE_WIDTH - ARROW_WIDTH : TOGGLE_WIDTH;
        let mainBtn = new St.Button({
            style_class: 'quick-settings-toggle-main',
            reactive: true, can_focus: true
        });
        mainBtn.set_width(mainBtnWidth);
        mainBtn.set_height(TOGGLE_HEIGHT);

        let hbox = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 10px; padding: 0 ' + (config.onSettings ? '0 0 12px' : '12px') + ';'
        });
        hbox.set_width(mainBtnWidth);
        hbox.set_height(TOGGLE_HEIGHT);

        let icon = new St.Icon({
            icon_name: config.iconName, icon_size: 16,
            style_class: 'ac-icon',
            y_align: Clutter.ActorAlign.CENTER
        });
        hbox.add_child(icon);

        let labelBox = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER
        });
        // 名称可能替换成连接名（Wi-Fi SSID / 蓝牙设备名），行宽只有 ~97px，
        // 开末尾省略号截断
        let nameLabel = new St.Label({
            text: config.label,
            style_class: 'quick-settings-toggle-label',
            x_align: Clutter.ActorAlign.START,
            x_expand: true
        });
        try { nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END; } catch (e) {}
        // 状态行改成横盒：文本 + 可选小图标 + 数值三段（蓝牙 "已连接 · [电池图标] 60%"）
        let statusBox = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 4px;',
            x_align: Clutter.ActorAlign.START,
            x_expand: true,
            visible: false
        });
        let statusLabel = new St.Label({
            text: '',
            style_class: 'quick-settings-toggle-status',
            x_align: Clutter.ActorAlign.START
        });
        try { statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END; } catch (e) {}
        let statusIcon = new St.Icon({
            icon_name: 'battery-good-symbolic', icon_size: 12,
            style_class: 'quick-settings-toggle-status',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false
        });
        let statusValue = new St.Label({
            text: '',
            style_class: 'quick-settings-toggle-status',
            x_align: Clutter.ActorAlign.START,
            visible: false
        });
        statusBox.add_child(statusLabel);
        statusBox.add_child(statusIcon);
        statusBox.add_child(statusValue);
        labelBox.add_child(nameLabel);
        labelBox.add_child(statusBox);
        hbox.add_child(labelBox);
        // 关掉纵向填充，否则 y_align CENTER 被拉伸顶掉，空状态行时文字偏上
        try { hbox.child_set_property(labelBox, 'y-fill', false); } catch(e) {}

        mainBtn.set_child(hbox);
        mainBtn.connect('clicked', function() {
            if (config.onClick) {
                try { config.onClick(); }
                catch (e) { global.logError("QS onClick: " + e.message); }
            }
        });
        row.add_child(mainBtn);

        if (config.onSettings) {
            let arrowBtn = new St.Button({
                style_class: 'quick-settings-arrow-btn',
                reactive: true, can_focus: true
            });
            arrowBtn.set_width(ARROW_WIDTH);
            arrowBtn.set_height(TOGGLE_HEIGHT);

            // 图标直接作为按钮子节点，St.Button 默认将其居中
            arrowBtn.set_child(new St.Icon({
                icon_name: 'pan-end-symbolic',
                icon_size: 16,
                style_class: 'ac-faint'
            }));
            arrowBtn.connect('clicked', function() {
                if (config.onSettings) {
                    try { config.onSettings(); }
                    catch (e) { global.logError("QS onSettings: " + e.message); }
                }
            });
            row.add_child(arrowBtn);
        }

        row._icon = icon;
        row._nameLabel = nameLabel;
        row._statusLabel = statusLabel;
        row._statusBox = statusBox;
        row._statusIcon = statusIcon;
        row._statusValue = statusValue;
        row._mainBtn = mainBtn;

        applet._toggleButtons[config.id] = row;
        return row;
    },

    // 长方形图标按钮：整块即点击区域，图标居中，无文字。
    // 宽度由行内 x_expand 均分，高度固定；复用 .quick-settings-toggle 的配色，只加圆角
    createIconToggle: function(config) {
        let applet = this._applet;
        let btn = new St.Button({
            style_class: 'quick-settings-toggle quick-settings-toggle-sq',
            reactive: true, can_focus: true,
            x_expand: true
        });
        btn.set_height(TOGGLE_ICON_HEIGHT);
        btn.set_child(new St.Icon({
            icon_name: config.iconName,
            icon_size: 20,
            style_class: 'ac-icon',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER
        }));
        btn.connect('clicked', function() {
            if (config.onClick) {
                try { config.onClick(); }
                catch (e) { global.logError("QS onClick: " + e.message); }
            }
        });
        this._attachTooltip(btn, config.label);
        btn._mainBtn = btn;
        btn._icon = btn.get_child();
        applet._toggleButtons[config.id] = btn;
        return btn;
    },

    // 图标按钮没有文字，悬停时补一条浮动提示（与顶栏按钮同一套写法）。
    // 提示条挂在 Main.uiGroup，登记到 applet._floatingTips 统一在卸载时销毁
    _attachTooltip: function(btn, text) {
        let applet = this._applet;
        if (!text) return;
        let tip = new St.Label({
            style: 'padding: 2px 8px; border-radius: 4px; background-color: rgba(0,0,0,0.8); color: #fff; font-size: 12px;',
            text: text, visible: false
        });
        Main.uiGroup.add_child(tip);
        applet._registerFloating(tip);
        if (!this._tips) this._tips = [];
        this._tips.push(tip);

        btn.connect('enter-event', function() {
            let [bx, by] = btn.get_transformed_position();
            let tw = tip.get_width();
            if (tw <= 0) {
                try { tw = tip.get_preferred_width(-1)[1]; } catch (e) { tw = 0; }
            }
            let th = tip.get_height();
            if (th <= 0) {
                try { th = tip.get_preferred_height(-1)[1]; } catch (e) { th = 0; }
            }
            let x = Math.round(bx + btn.get_width() / 2 - tw / 2);
            let y = by + btn.get_height() + 4;
            // 靠近屏幕底部时改到按钮上方，避免提示被裁掉
            let mon = Main.layoutManager.primaryMonitor;
            if (mon && y + th > mon.y + mon.height) y = by - th - 4;
            if (mon) {
                x = Math.max(mon.x + 4, Math.min(x, mon.x + mon.width - tw - 4));
            }
            tip.set_position(x, y);
            tip.show();
        });
        btn.connect('leave-event', function() { tip.hide(); });
    },

    // 切换「图标按钮」设置后整体重建（行/图标按钮结构不同，无法原地改样式）
    rebuildGrid: function() {
        let applet = this._applet;
        // 上一轮的浮动提示条要一起销毁（它们不在菜单项树里，删菜单项带不走）
        if (this._tips) {
            for (let i = 0; i < this._tips.length; i++) {
                try { applet._markFloatingDead(this._tips[i]); } catch (e) {}
                try { this._tips[i].destroy(); } catch (e2) {}
            }
            this._tips = [];
        }
        if (applet._toggleItem) {
            try { applet.menu.removeMenuItem(applet._toggleItem); } catch (e) {}
            try { applet._toggleItem.actor.destroy(); } catch (e) {}
            applet._toggleItem = null;
        }
        this.buildToggleGrid();
        this.applyToggleVisibility();
        // 新控件初始为未激活态，立刻用系统状态补一次（否则要等 12s 轮询）
        try { applet._applyToolAvailability(); } catch (e2) {}
        try { if (applet._sysState) applet._sysState.pollUpdate(); } catch (e3) {}
    },

    // 启用/禁用某一开关（无硬件时禁用并提示）
    setRowEnabled: function(id, enabled, statusText) {
        let row = this._applet._toggleButtons[id];
        if (!row) return;
        if (row._mainBtn) {
            row._mainBtn.reactive = enabled;
            row._mainBtn.opacity = enabled ? 255 : 140;
        }
        if (statusText !== undefined && row._statusLabel) {
            row._statusLabel.set_text(statusText);
            // 可见性挂在状态盒上（图标/数值随盒整体显隐）；置灰提示不带图标
            if (row._statusIcon) row._statusIcon.visible = false;
            if (row._statusValue) row._statusValue.visible = false;
            if (row._statusBox) row._statusBox.visible = (statusText !== '');
            else row._statusLabel.visible = (statusText !== '');
        }
    },

    // 行上色：只写背景强调色，文字走 CSS 的深浅两套（不看强调色亮度）
    _paintRow: function(row, accent) {
        let actor = row.actor || row;
        actor.set_style('spacing: 0; background-color: ' + accent + ';');
    },

    _clearRow: function(row) {
        let actor = row.actor || row;
        actor.set_style('spacing: 0;');
    },

    setToggleState: function(id, active) {
        let b = this._applet._toggleButtons[id];
        if (!b) return;
        let actor = b.actor || b;
        if (!actor.has_style_class_name) return;
        if (active) {
            if (!actor.has_style_class_name('active')) actor.add_style_class_name('active');
            // 激活背景用主题强调色（CSS 里的蓝只当回退，inline 优先）
            try {
                let accent = (this._applet._accentColor) ? this._applet._accentColor() : '#3584e4';
                this._paintRow(b, accent);
            } catch (e) {}
        } else {
            if (actor.has_style_class_name('active')) actor.remove_style_class_name('active');
            try { this._clearRow(b); } catch (e) {}
        }
    },

    // 主题切换后已激活的开关重刷强调色（_applyMenuTheme 里调）
    refreshActiveBg: function() {
        let btns = this._applet._toggleButtons;
        if (!btns) return;
        let accent = '#3584e4';
        try {
            accent = (this._applet._accentColor) ? this._applet._accentColor() : accent;
        } catch (e) {}
        for (let id in btns) {
            try {
                let b = btns[id];
                let actor = b.actor || b;
                if (actor && actor.has_style_class_name && actor.has_style_class_name('active')) {
                    this._paintRow(b, accent);
                }
            } catch (e2) {}
        }
    },

    // 保留方法签名不破坏外部调用。开关隐藏已在 buildToggleGrid 构建阶段
    // 按 show-toggle-* 过滤完成（隐藏开关的按钮根本不创建），这里只做
    // 行隐藏守卫——万一某个已有行的按钮全被禁用时整行藏掉不留空占位。
    applyToggleVisibility: function() {
        let rows = this._gridRows || [];
        for (let r = 0; r < rows.length; r++) {
            let any = false;
            let kids = rows[r].get_children();
            for (let k = 0; k < kids.length; k++) {
                if (kids[k].visible) { any = true; break; }
            }
            rows[r].visible = any;
        }
    }
};
module.exports = ToggleManager;
