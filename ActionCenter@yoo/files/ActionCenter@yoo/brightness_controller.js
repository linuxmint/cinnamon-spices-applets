const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Mainloop = imports.mainloop;
const PopupMenu = imports.ui.popupMenu;
const Slider = imports.ui.slider;
const Pango = imports.gi.Pango;
const C = require('./constants');
const { _, MENU_CONTENT_WIDTH, SUBMENU_BOX_WIDTH, SUBMENU_ROW_WIDTH } = C;

// CSD 背光接口（同官方 power applet）：免 root、走系统背光驱动，笔记本内屏首选
const CSD_SCREEN_BUS = 'org.cinnamon.SettingsDaemon.Power.Screen';
const CSD_SCREEN_PATH = '/org/cinnamon/SettingsDaemon/Power';
const CSD_SCREEN_IFACE = 'org.cinnamon.SettingsDaemon.Power.Screen';
// 写后回验容差（百分点）：Set 回值/重读与目标差超此值视为未生效，换后端
const VERIFY_TOLERANCE = 6;

function BrightnessController(applet) {
    this._applet = applet;
    this._csdChecked = false;
    this._csdProxyObj = null;
}

// 亮度三后端：内屏走 CSD D-Bus（首选）→ brightnessctl（兜底），外屏走 ddcutil。
// 写操作 250ms 防抖合并；内屏写后回读校验，未生效自动换后端（最多 fallback 一次）。
BrightnessController.prototype = {
// CSD Screen 代理（懒初始化 + 能力探针）：GetPercentage 能读即本机有背光。
// 结果缓存，会话内只探一次；无背光的机器（如台式机）这里返回 null。
    _csdProxy: function() {
    if (this._csdChecked) return this._csdProxyObj;
    this._csdChecked = true;
    try {
        let conn = Gio.bus_get_sync(Gio.BusType.SESSION, null);
        let proxy = Gio.DBusProxy.new_sync(conn,
            Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS,
            null, CSD_SCREEN_BUS, CSD_SCREEN_PATH, CSD_SCREEN_IFACE, null);
        let res = proxy.call_sync('GetPercentage', null,
            Gio.DBusCallFlags.NONE, 2000, null);
        if (res) {
            this._csdProxyObj = proxy;
            global.log("QS brightness: CSD Screen backend available");
        }
    } catch (e) {
        global.log("QS brightness: CSD Screen unavailable: " + e.message);
    }
    return this._csdProxyObj;
},

// CSD 读（0..1），失败返回 null
    _csdGet: function() {
    try {
        let proxy = this._csdProxy();
        if (!proxy) return null;
        let res = proxy.call_sync('GetPercentage', null,
            Gio.DBusCallFlags.NONE, 2000, null);
        if (!res) return null;
        let v = res.deep_unpack()[0];
        if (typeof v !== 'number') return null;
        return Math.max(0, Math.min(1, v / 100));
    } catch (e) {
        return null;
    }
},

// CSD 写（1..100），返回系统实际接受的值，失败返回 null
    _csdSet: function(pct) {
    try {
        let proxy = this._csdProxy();
        if (!proxy) return null;
        let res = proxy.call_sync('SetPercentage',
            new GLib.Variant('(u)', [pct]),
            Gio.DBusCallFlags.NONE, 2000, null);
        if (!res) return null;
        return res.deep_unpack()[0];
    } catch (e) {
        global.logError("QS brightness CSD set: " + e.message);
        return null;
    }
},

// 内屏当前该用哪个后端：CSD 优先，失败粘滞降级到 brightnessctl
    _backendOf: function(display) {
    if (display.type !== 'internal') return 'ddcutil';
    if (display._csdFailed) return 'brightnessctl';
    return this._csdProxy() ? 'csd' : 'brightnessctl';
},
// 探测可用显示器列表。**全程异步**并做会话级缓存：
//  ddcutil 在 I2C 无权限/坞站/坏固件上会挂住数秒到数十秒，同步跑在主线程
//  会冻结整个面板（原来用 spawn_command_line_sync，注释却写"扔后台"）。
//  结果回调给调用方；三后端全无则回调空数组，调用方据此隐藏亮度行。
    detectAllDisplaysAsync: function(callback) {
    let self = this;
    if (this._detectCache) {
        Mainloop.idle_add(function() { callback(self._detectCache); return false; });
        return;
    }
    let displays = [];
    let hasCsd = false;

    // 内置屏：直接读 /sys/class/backlight（不需要子进程）
    let backlights = [];
    try {
        let dir = GLib.Dir.open('/sys/class/backlight', 0);
        if (dir) {
            let names = [];
            // read_name 每次调用都推进游标，一次循环只能调一次，
            // 写在 while 条件里会把每隔一个条目白白消费掉
            let n;
            while ((n = dir.read_name())) names.push(n);
            dir.close();
            for (let i = 0; i < names.length; i++) {
                if (GLib.file_test('/sys/class/backlight/' + names[i] + '/brightness',
                                   GLib.FileTest.EXISTS)) {
                    backlights.push(names[i]);
                }
            }
        }
    } catch (e) {
        global.logError("QS detect backlight: " + e.message);
    }

    let afterBrightnessctl = function() {
        // 外接屏：ddcutil 慢，走项目自己的异步封装（Gio.Subprocess + 超时），
        // 不再在主线程 spawn_sync；工具已知缺失时直接跳过不白跑
        if (self._applet._hasDdc === false) {
            if (displays.length === 0) {
                global.log("QS brightness: no backend available, hiding slider");
            }
            self._detectCache = displays;
            callback(displays);
            return;
        }
        self._applet._runCmd(['timeout', '8', 'ddcutil', 'detect', '--brief'],
            function(out) {
                if (out && out.trim()) {
                    self._parseDdcutilBrief(out, displays);
                }
                if (displays.length === 0) {
                    global.log("QS brightness: no backend available, hiding slider");
                }
                self._detectCache = displays;
                callback(displays);
            });
    };

    if (backlights.length === 0) {
        // 没有内置屏：ddcutil 一条路
        hasCsd = false;
        afterBrightnessctl();
        return;
    }

    try { hasCsd = !!this._csdProxy(); } catch (e) { hasCsd = false; }
    if (hasCsd) {
        displays.push({
            id: 'internal', type: 'internal',
            name: _("Built-in Display"),
            connector: null, num: null,
            backend: 'csd', _csdFailed: false
        });
        afterBrightnessctl();
        return;
    }
    // 没 CSD 才需要问 brightnessctl（已知缺失就不白跑）
    if (self._applet._hasBrtCtl === false) { afterBrightnessctl(); return; }
    self._applet._runCmd(['brightnessctl', 'max'], function(out) {
            let maxVal = parseInt((out || '').trim()) || 0;
            if (maxVal > 0) {
                displays.push({
                    id: 'internal', type: 'internal',
                    name: _("Built-in Display"),
                    connector: null, num: null,
                    backend: 'brightnessctl', _csdFailed: false
                });
            }
            afterBrightnessctl();
        });
},

// ddcutil detect --brief 输出解析（供异步探测复用）
    _parseDdcutilBrief: function(text, displays) {
    let lines = String(text).split('\n');
    let current = null;
    for (let li = 0; li < lines.length; li++) {
        let line = lines[li];
        let dm = line.match(/^Display\s+(\d+)/);
        if (dm) {
            if (current) displays.push(current);
            current = {
                id: 'ddc-' + dm[1], type: 'ddcutil',
                num: parseInt(dm[1]),
                name: 'Display ' + dm[1], connector: null
            };
        } else if (current) {
            let cm = line.match(/DRM connector:\s+(\S+)/);
            if (cm) current.connector = cm[1].replace(/^card\d+-/, '');
            let mm = line.match(/Monitor:\s+(.+)/);
            if (mm) {
                let parts = mm[1].split(':');
                if (parts.length >= 2 && parts[1].trim()) {
                    current.name = parts[1].trim();
                }
            }
        }
    }
    if (current) displays.push(current);
},

    buildBrightnessUI: function(displays) {
        let applet = this._applet;
        // 探测已全部异步化（见 detectAllDisplaysAsync），这里只消费结果
        applet._displays = displays || this._detectCache || [];
        if (applet._displays.length === 0) {
            applet._primarySlider = null;
            applet._brightnessSection = null;
            return;
        }

        applet._primaryDisplay = this.findPrimaryDisplay(applet._displays);
        for (let d of applet._displays) {
            applet._brightnessCache[d.id] = 0.5;
        }

        let briItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        briItem.actor.add_style_class_name('quick-settings-slider-item');

        let briBox = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            style: 'spacing: 10px; padding: 6px 10px;'
        });
        briBox.set_width(MENU_CONTENT_WIDTH);
        briBox.add_style_class_name('ac-box');

        applet._brightnessIconBtn = new St.Button({
            style_class: 'quick-settings-icon-inline-btn',
            reactive: true, can_focus: true
        });
        applet._brightnessIconBtn.set_child(new St.Icon({
            icon_name: "display-brightness-symbolic",
            icon_size: 16, style_class: 'ac-icon'
        }));
        applet._brightnessIconBtn.connect('clicked', function() { applet._brightnessCtrl.toggleBrightnessMenu(); });
        // 悬停提示随二级菜单开合切换：点它是展开/收起全部显示器的亮度列表
        applet._attachHoverTip(applet._brightnessIconBtn, function() {
            return applet._brightnessVisible
                ? _("Hide All Display Brightness")
                : _("Show All Display Brightness");
        });
        briBox.add_child(applet._brightnessIconBtn);

        applet._primarySlider = new Slider.Slider(0.5);
        applet._primarySlider.actor.x_expand = true;
        briBox.add_child(applet._primarySlider.actor);
        applet._markSliderFallback(applet._primarySlider);
        applet._primarySlider.connect('value-changed', function(s, v) {
            applet._brightnessCtrl.onDisplayBrightnessChanged(applet._primaryDisplay, v);
            if (applet._primaryDisplay.slider) {
                applet._updatingBrightness = true;
                try { applet._primaryDisplay.slider.setValue(v); } catch (e) {}
                applet._updatingBrightness = false;
            }
        });

        applet._addSliderTooltip(applet._primarySlider, '%');
        briItem.addActor(briBox, { span: -1, expand: true });
        applet._menuOrder.insertOrdered('brightness', briItem);
        applet._briItem = briItem;
        // 亮度行的背景/留白由 applet._applySliderAppearance 统一控制（音量行同款）
        applet._briSliderBox = briBox;
        try { applet._applySliderAppearance(); } catch (e) {}

        // 亮度二级菜单：内联盒子模式（同选择器/关机菜单，不撑主菜单）
        let briBox2 = new St.BoxLayout({
            vertical: true,
            style: 'margin: 4px 6px; padding: 4px; border-radius: 10px; width: ' +
                SUBMENU_BOX_WIDTH + 'px; max-width: ' + SUBMENU_BOX_WIDTH + 'px;'
        });
        briBox2.add_style_class_name('ac-box brightness-submenu');
        applet._brightnessBox = briBox2;
        for (let d of applet._displays) {
            this.buildDisplayRow(d);
        }
        let briWrapper = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        briWrapper.addActor(briBox2, { span: -1 });
        briWrapper.actor.hide();
        applet._menuOrder.insertOrdered('brightnessSection', briWrapper);
        applet._brightnessSection = briWrapper;

        Mainloop.timeout_add(800, function() {
            applet._brightnessCtrl.refreshAllBrightnessAsync();
            return false;
        });
    },

    // 主显示器判定：xrandr 也没必要同步跑（--query 在多屏/扩展坞上偶发慢），
    // 探测阶段已经异步过，这里用 Meta 的当前时间（窗口所在屏）近似即可；
    // 拿不到就走"内置屏优先、否则第一台"。
    getPrimaryConnector: function() {
        try {
            let meta = imports.ui.meta;
            if (meta && meta.get_current_time) {
                // Meta 没有直接暴露"当前屏连接器"，退而用当前时间所属 monitor index
                // 与显示列表顺序对齐（多屏场景可能选错一台，但不会阻塞面板）
                return null;
            }
        } catch (e) {}
        return null;
    },

    findPrimaryDisplay: function(displays) {
        if (!displays || displays.length === 0) return null;
        for (let i = 0; i < displays.length; i++) {
            if (displays[i].type === 'internal') return displays[i];
        }
        return displays[0];
    },

    buildDisplayRow: function(display) {
        let applet = this._applet;
        // 内联滑块行（同选择器模式）
        let box = new St.BoxLayout({
            vertical: false, x_expand: true,
            style: 'spacing: 8px; padding: 8px 12px; width: ' + SUBMENU_ROW_WIDTH +
                'px; max-width: ' + SUBMENU_ROW_WIDTH + 'px;'
        });

        box.add_child(new St.Icon({
            icon_name: display.type === 'internal'
                ? 'computer-symbolic' : 'video-display-symbolic',
            icon_size: 14, style_class: 'ac-icon',
            y_align: Clutter.ActorAlign.CENTER
        }));

        let nameLabel = new St.Label({
            text: display.name,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'ac-text'
        });
        nameLabel.set_width(100);
        try {
            if (nameLabel.clutter_text) {
                nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            }
        } catch (e) {}
        box.add_child(nameLabel);

        let slider = new Slider.Slider(applet._brightnessCache[display.id] || 0.5);
        slider.actor.x_expand = true;
        slider.actor.style = 'min-width: 100px;';
        box.add_child(slider.actor);
        slider.connect('value-changed', function(s, v) {
            applet._brightnessCtrl.onDisplayBrightnessChanged(display, v);
            if (display === applet._primaryDisplay && applet._primarySlider) {
                applet._updatingBrightness = true;
                try { applet._primarySlider.setValue(v); } catch (e) {}
                applet._updatingBrightness = false;
            }
        });
        display.slider = slider;

        applet._brightnessBox.add_child(box);
        applet._markSliderFallback(slider);
    },

    // 开菜单时按需重探：外接屏列表为空（开机没插、后插上）或 CSD 曾降级过，
    // 就异步重探一次并重建列表。探测本身是异步的，不会卡主线程。
    // 不常驻轮询 —— 只在真的要开这个菜单时才付这个代价。
    _reprobeIfStale: function(onDone) {
        let applet = this._applet;
        let displays = applet._displays || [];
        let noDisplays = displays.length === 0;
        let csdDown = displays.some(function(d) { return d._csdFailed; });
        let probing = false;
        if (noDisplays || csdDown) {
            probing = true;
            this._detectCache = null;          // 强制真探一次
            try {
                this.detectAllDisplaysAsync(function(fresh) {
                    if (!fresh || fresh.length === 0) {
                        try { if (onDone) onDone(); } catch (e) {}
                        return;
                    }
                    try {
                        applet._displays = fresh;
                        this._rebuildRowsFor(fresh);
                    } catch (e) {
                        global.logError("QS brightness reprobe: " + e.message);
                    }
                    try { if (onDone) onDone(); } catch (e) {}
                }.bind(this));
            } catch (e) {
                probing = false;
            }
        }
        if (!probing) {
            try { if (onDone) onDone(); } catch (e) {}
        }
    },

    // 重探后重建各显示器行（primary 行 + 二级菜单里的每台屏）
    _rebuildRowsFor: function(displays) {
        let applet = this._applet;
        let primary = this.findPrimaryDisplay(displays);
        if (primary) applet._primaryDisplay = primary;
        if (applet._brightnessBox) {
            let old = applet._brightnessBox.get_children();
            for (let i = 0; i < old.length; i++) {
                try { applet._brightnessBox.remove_child(old[i]); } catch (e) {}
                try { old[i].destroy(); } catch (e) {}
            }
            for (let i = 0; i < displays.length; i++) {
                this.buildDisplayRow(displays[i]);
            }
        }
        if (applet._primarySlider && applet._primaryDisplay) {
            try { this.refreshAllBrightnessAsync(); } catch (e) {}
        }
    },

    toggleBrightnessMenu: function() {
        let applet = this._applet;
        if (!applet._brightnessSection) return;

        applet._startIgnoreClose();

        applet._brightnessVisible = !applet._brightnessVisible;
        if (applet._brightnessVisible) {
            // 打开前按需重探（可能刚插了外接屏，或 CSD 恢复了）
            if (!applet._brightnessReprobeBusy) {
                applet._brightnessReprobeBusy = true;
                let self = this;
                Mainloop.timeout_add(300, function() {
                    self._reprobeIfStale(function() {
                        applet._brightnessReprobeBusy = false;
                    });
                    return false;
                });
            }
            if (applet._powerMenuVisible && applet._powerSection) {
                applet._powerMenuVisible = false;
                applet._powerSection.actor.hide();
            }
            if (applet._topBtns) applet._topBtns.hideOtherSubmenus('brightness');
            if (applet._mprisController) applet._mprisController._collapseChooser();
            applet._animateSubmenu(applet._brightnessSection.actor, true);
            Mainloop.timeout_add(200, function() {
                applet._brightnessCtrl.refreshAllBrightnessAsync();
                return false;
            });
        } else {
            applet._animateSubmenu(applet._brightnessSection.actor, false);
        }
    },

    // 亮度读取（异步）：callback(v)，v 为 0..1 或 null（失败，调用方跳过）。
    // 子进程全部走 _runCmd（Gio.Subprocess + 超时），主线程不再 spawn_sync——
    // ddcutil 在坏固件上会挂数秒，同步跑会冻结整个面板。
    // 读到新值前 UI 维持 applet._brightnessCache 里的旧值。
    readBrightnessAsync: function(display, callback) {
        let applet = this._applet;
        if (display.type === 'internal') {
            // CSD 优先：读失败就地降级，下次直接走 brightnessctl
            if (this._backendOf(display) === 'csd') {
                let v = this._csdGet();
                if (v !== null) { callback(v); return; }
                display._csdFailed = true;
                global.log("QS brightness: CSD read failed, fallback to brightnessctl");
            }
            if (applet._hasBrtCtl === false) { callback(null); return; }
            applet._runCmd(['brightnessctl', 'get'], function(curOut) {
                let cur = parseInt(String(curOut || '').trim());
                if (isNaN(cur)) { callback(null); return; }
                applet._runCmd(['brightnessctl', 'max'], function(maxOut) {
                    let max = parseInt(String(maxOut || '').trim());
                    callback(max > 0 ? cur / max : null);
                }, 5000);
            }, 5000);
        } else if (display.type === 'ddcutil') {
            if (applet._hasDdc === false) { callback(null); return; }
            // ddcutil 可能挂：timeout 3s 兜底，超时/无输出后本会话不再试这台屏
            // （_ddcBlocked），免得每次开亮度二级菜单都白等一轮
            if (display._ddcBlocked) {
                callback(applet._brightnessCache[display.id]);
                return;
            }
            applet._runCmd(
                ['timeout', '3', 'ddcutil', '--display', String(display.num),
                 '--sleep-multiplier', '0.1', 'getvcp', '10'],
                function(out) {
                    let text = String(out || '');
                    if (!text.trim()) {
                        display._ddcBlocked = true;
                        global.log("QS brightness: ddcutil display " + display.num +
                                   " read failed, disabled for this session");
                        callback(applet._brightnessCache[display.id]);
                        return;
                    }
                    let m = text.match(
                        /current value\s*=\s*(\d+).*?max value\s*=\s*(\d+)/);
                    if (m) {
                        let cur = parseInt(m[1]), max = parseInt(m[2]);
                        if (max > 0) { callback(cur / max); return; }
                    }
                    callback(null);
                }, 6000);
        } else {
            callback(null);
        }
    },

    onDisplayBrightnessChanged: function(display, v) {
        let applet = this._applet;
        if (applet._updatingBrightness) return;
        if (!display) return;
        let self = this;

        applet._brightnessCache[display.id] = v;

        if (applet._brightnessDebounce[display.id]) {
            GLib.source_remove(applet._brightnessDebounce[display.id]);
        }
        applet._brightnessDebounce[display.id] = GLib.timeout_add(
            // 250ms 防抖：ddcutil 一次写回要几百毫秒，拖动时合并为最终值写一次
            GLib.PRIORITY_DEFAULT, 250, function() {
                applet._brightnessDebounce[display.id] = 0;
                let pct = Math.round(v * 100);
                if (pct < 1) pct = 1;
                if (pct > 100) pct = 100;

                if (display.type === 'internal' && self._backendOf(display) === 'csd') {
                    // CSD 写：回值即系统接受值，先比一次
                    let ret = self._csdSet(pct);
                    if (ret !== null && Math.abs(ret - pct) <= VERIFY_TOLERANCE) return GLib.SOURCE_REMOVE;
                    if (ret === null) {
                        // 写入异常：直接降级写一次，不再排回验（读也一定失败）
                        display._csdFailed = true;
                        global.log("QS brightness: CSD write failed, fallback to brightnessctl");
                        if (applet._hasBrtCtl !== false) {
                            applet._spawnDetached(['brightnessctl', 'set', pct + '%']);
                        }
                        return GLib.SOURCE_REMOVE;
                    }
                    // 回值不符：350ms 后重读确认，避免背光渐变中的误判。
                    // 带写序号：快拖时新写会让旧回验直接过期，不拿旧目标判新状态
                    display._writeSeq = (display._writeSeq || 0) + 1;
                    let mySeq = display._writeSeq;
                    Mainloop.timeout_add(350, function() {
                        if (display._csdFailed || mySeq !== display._writeSeq) return false;
                        let cur = self._csdGet();
                        let ok = cur !== null && Math.abs(cur * 100 - pct) <= VERIFY_TOLERANCE;
                        if (!ok) {
                            display._csdFailed = true;
                            global.log("QS brightness: CSD set unverified (want " + pct +
                                "%, got " + (cur === null ? "n/a" : Math.round(cur * 100) + "%") +
                                "), fallback to brightnessctl");
                            if (applet._hasBrtCtl !== false) {
                                applet._spawnDetached(['brightnessctl', 'set', pct + '%']);
                            }
                        }
                        return false;
                    });
                } else if (display.type === 'internal') {
                    if (applet._hasBrtCtl !== false) {
                        applet._spawnDetached(['brightnessctl', 'set', pct + '%']);
                    }
                } else if (applet._hasDdc !== false) {
                    // 写走 _spawnDetached（argv 数组 + 引号转义），timeout 8s 兜底：
                    // ddcutil 写在坏固件上同样可能挂住
                    applet._spawnDetached(
                        ['timeout', '8', 'ddcutil', '--display', String(display.num),
                         '--sleep-multiplier', '0.1', 'setvcp', '10', String(pct)]);
                }
                return GLib.SOURCE_REMOVE;
            });
    },

    refreshAllBrightnessAsync: function() {
        let applet = this._applet;
        let idx = 0;
        let displays = applet._displays;
        let self = this;
        let step = function() {
            if (idx >= displays.length) return false;
            let d = displays[idx++];
            try {
                self.readBrightnessAsync(d, function(v) {
                    // 读失败就跳过本项（不写缓存不碰 UI）
                    if (v !== null && v !== undefined) {
                        applet._brightnessCache[d.id] = v;
                        self.applyBrightnessToUI(d, v);
                    }
                });
            } catch (e) { global.logError("QS refreshBrightness: " + e.message); }
            if (idx < displays.length) {
                Mainloop.timeout_add(80, step);
            }
            return false;
        };
        step();
    },

    applyBrightnessToUI: function(d, v) {
        let applet = this._applet;
        if (d.slider) {
            applet._updatingBrightness = true;
            try { d.slider.setValue(v); } catch (e) {}
            applet._updatingBrightness = false;
        }
        if (d === applet._primaryDisplay && applet._primarySlider) {
            applet._updatingBrightness = true;
            try { applet._primarySlider.setValue(v); } catch (e) {}
            applet._updatingBrightness = false;
        }
    }
};
module.exports = BrightnessController;
