const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Mainloop = imports.mainloop;
const ByteArray = imports.byteArray;
const C = require('./constants');
const { AIRPLANE_STATE_FILE, CACHE_DIR } = C;

function ThemeSwitcher(applet) {
    this._applet = applet;
    // use-light-mode 关闭时，记录进入深色模式前的系统主题，
    // 切回浅色时直接还原（不读 light-*-theme 配置）
    this._preDarkThemes = null;
    // Gio.Settings 建一次复用：创建背后是 D-Bus 开销，别每次现建。
    // 四个全部 try：缺 schema 的精简/裁剪系统上不该拖垮整个面板（构造在
    // applet.js 里是裸调用，一旦抛错后面顶栏/右键/滑块全不构建）。
    let mk = function(id) {
        try {
            return new Gio.Settings({ schema_id: id });
        } catch (e) {
            global.logError("QS settings schema " + id + ": " + e.message);
            return null;
        }
    };
    this._desktopSettings = mk('org.cinnamon.desktop.interface');
    this._colorSettings = mk('org.cinnamon.settings-daemon.plugins.color');
    this._cinnamonSettings = mk('org.cinnamon.theme');
    // xapp 门户 Dark mode（系统设置→主题→设置里的同款开关，老系统可能没有该 schema）
    this._portalSettings = mk('org.x.apps.portal');
}

ThemeSwitcher.prototype = {
    // 主题/夜灯走 gsettings 信号即时刷新（12 秒轮询只当兜底）。
    // 外部改主题（lxappearance/别的小工具）也能立刻反映到开关上。
    watchSettings: function() {
        if (this._themeWatches) return;
        this._themeWatches = [];
        let self = this;
        let watch = function(obj, key, fn) {
            try {
                self._themeWatches.push([obj, obj.connect('changed::' + key, fn)]);
            } catch (e) {
                global.logError("QS theme watch: " + e.message);
            }
        };
        if (!this._desktopSettings) return;
        watch(this._desktopSettings, 'gtk-theme', function() {
            self.updateDarkModeState();
            // 同 applet theme-set：延迟等新样式落定再实测
            Mainloop.timeout_add(500, function() {
                try { self._applet._applyMenuTheme(); } catch (e) {}
                return false;
            });
        });
        watch(this._desktopSettings, 'icon-theme', function() { self.updateDarkModeState(); });
        watch(this._desktopSettings, 'cursor-theme', function() { self.updateDarkModeState(); });
        // 桌面主题（cinnamon theme name）：用户在系统设置改"主题"通常指这个，
        // 漏了监听会导致深色开关高亮与实际不符
        if (this._cinnamonSettings) {
            watch(this._cinnamonSettings, 'name', function() {
                self.updateDarkModeState();
                Mainloop.timeout_add(500, function() {
                    try { self._applet._applyMenuTheme(); } catch (e) {}
                    return false;
                });
            });
        }
        if (this._colorSettings) {
            watch(this._colorSettings, 'night-light-enabled', function() { self.updateNightLightState(); });
        }
    },

    destroy: function() {
        if (this._themeWatches) {
            for (let i = 0; i < this._themeWatches.length; i++) {
                try { this._themeWatches[i][0].disconnect(this._themeWatches[i][1]); } catch (e) {}
            }
            this._themeWatches = null;
        }
    },

    // 深色主题是否已配置：四项 dark-*-theme 中至少一项非空即视为已配置。
    // 全空时禁用深色模式按钮，避免点了无反应（_guessVariant 猜不到的主题会静默失败）。
    _hasDarkConfig: function() {
        try {
            let s = this._applet._settings;
            if (!s) return false;
            return !!(s.getValue('dark-gtk-theme') || s.getValue('dark-icon-theme') ||
                      s.getValue('dark-cursor-theme') || s.getValue('dark-cinnamon-theme'));
        } catch (e) { return false; }
    },

    _isDarkNow: function() {
        // 深色开关亮起 = 四项（应用程序/图标/鼠标/桌面）中【已配置深色目标】的项
        // 全部命中当前系统值；未配置项忽略，任一不匹配即不亮（混杂态不算深色）。
        try {
            let appletSettings = this._applet._settings;
            let curGtk = this._desktopSettings ? this._desktopSettings.get_string('gtk-theme') : '';
            let curIcon = this._desktopSettings ? this._desktopSettings.get_string('icon-theme') : '';
            let curCursor = this._desktopSettings ? this._desktopSettings.get_string('cursor-theme') : '';
            let curCin = '';
            try { if (this._cinnamonSettings) curCin = this._cinnamonSettings.get_string('name'); } catch (e2) {}
            let pairs = [
                [appletSettings ? appletSettings.getValue('dark-gtk-theme') : '', curGtk],
                [appletSettings ? appletSettings.getValue('dark-icon-theme') : '', curIcon],
                [appletSettings ? appletSettings.getValue('dark-cursor-theme') : '', curCursor],
                [appletSettings ? appletSettings.getValue('dark-cinnamon-theme') : '', curCin]
            ];
            let configured = 0, hit = 0;
            for (let i = 0; i < pairs.length; i++) {
                if (pairs[i][0]) {
                    configured++;
                    if (pairs[i][1] === pairs[i][0]) hit++;
                }
            }
            if (configured > 0) return hit === configured;
            // 四项全未配置：回退启发式（名字含 Dark）
            if (/[Dd]ark/.test(curCin || '')) return true;
            if (/[Dd]ark/.test(curGtk || '')) return true;
            return false;
        } catch(e) {
            return false;
        }
    },

    toggleDarkMode: function() {
        // 深色主题未配置时按钮已置灰，这里再加一层守卫防键盘等旁路触发
        if (!this._hasDarkConfig()) return;
        try {
            let goingDark = !this._isDarkNow();
            this.applyDarkStyleTheme(goingDark);
        } catch (e) { global.logError("QS toggleDarkMode: " + e.message); }
        let self = this;
        Mainloop.timeout_add(500, function() { self.updateDarkModeState(); return false; });
    },

    updateDarkModeState: function() {
        try {
            let hasDark = this._hasDarkConfig();
            // 未配置深色主题：按钮置灰并提示，且不显示激活态
            this._applet._toggleMgr.setRowEnabled('darkmode', hasDark,
                hasDark ? '' : _("Dark mode not configured"));
            this._applet._toggleMgr.setToggleState('darkmode', hasDark && this._isDarkNow());
        } catch (e) { global.logError("QS updateDarkModeState: " + e.message); }
    },

    toggleNightLight: function() {
        if (!this._colorSettings) return;
        try {
            let newState = !this._colorSettings.get_boolean('night-light-enabled');
            this._colorSettings.set_boolean('night-light-enabled', newState);
        } catch (e) { global.logError("QS toggleNightLight: " + e.message); }
        let self = this;
        Mainloop.timeout_add(500, function() { self.updateNightLightState(); return false; });
    },

    updateNightLightState: function() {
        if (!this._colorSettings) return;
        try {
            this._applet._toggleMgr.setToggleState('nightlight', this._colorSettings.get_boolean('night-light-enabled'));
        } catch (e) { global.logError("QS updateNightLightState: " + e.message); }
    },

    applyDarkStyleTheme: function(isDark) {
        let appletSettings = this._applet._settings;
        if (!appletSettings || !this._desktopSettings) return;
        // use-light-mode：开启→深色按钮在深/浅配置主题间切换；
        // 关闭→深色按钮在深色主题与「进入深色前的系统主题」间切换
        let useLight = appletSettings.getValue('use-light-mode') !== false;
        // 先备份，写一半抛异常就地回滚，不留"GTK 变了图标没变"的脏状态
        let backup = {};
        try {
            backup.gtk = this._desktopSettings.get_string('gtk-theme');
            backup.icon = this._desktopSettings.get_string('icon-theme');
            backup.cursor = this._desktopSettings.get_string('cursor-theme');
            if (this._cinnamonSettings) backup.cinnamon = this._cinnamonSettings.get_string('name');
            if (this._portalSettings) backup.portal = this._portalSettings.get_string('color-scheme');
        } catch (e0) {}
        if (isDark) {
            if (useLight) {
                // 切到深色前，把尚未配置的浅色主题项记下当前系统值，
                // 作为回切浅色时的还原目标。只写空项，不覆盖用户已选值。
                try {
                    if (!appletSettings.getValue('light-gtk-theme') && backup.gtk)
                        appletSettings.setValue('light-gtk-theme', backup.gtk);
                    if (!appletSettings.getValue('light-icon-theme') && backup.icon)
                        appletSettings.setValue('light-icon-theme', backup.icon);
                    if (!appletSettings.getValue('light-cursor-theme') && backup.cursor)
                        appletSettings.setValue('light-cursor-theme', backup.cursor);
                    if (!appletSettings.getValue('light-cinnamon-theme') && backup.cinnamon)
                        appletSettings.setValue('light-cinnamon-theme', backup.cinnamon);
                } catch (eSave) {
                    global.logError("QS save light theme baseline: " + eSave.message);
                }
            } else {
                // use-light-mode 关闭：记下进入深色前的系统主题，切回浅色时还原
                this._preDarkThemes = {
                    gtk: backup.gtk, icon: backup.icon,
                    cursor: backup.cursor, cinnamon: backup.cinnamon
                };
            }
        }
        try {
            let s = this._desktopSettings;
            // 浅色方向取值：use-light-mode 开启用 light-*-theme 配置；
            // 关闭用进入深色前的系统主题，没有则按规则猜浅色变体
            let gtkTheme;
            if (isDark) {
                gtkTheme = appletSettings.getValue('dark-gtk-theme')
                        || this._guessVariant(s.get_string('gtk-theme'), true, 'gtk');
            } else if (useLight) {
                gtkTheme = appletSettings.getValue('light-gtk-theme')
                        || this._guessVariant(s.get_string('gtk-theme'), false, 'gtk');
            } else {
                gtkTheme = (this._preDarkThemes && this._preDarkThemes.gtk)
                        || this._guessVariant(s.get_string('gtk-theme'), false, 'gtk');
            }
            if (gtkTheme) {
                s.set_string('gtk-theme', gtkTheme);
            }
            let iconTheme;
            if (isDark) {
                iconTheme = appletSettings.getValue('dark-icon-theme')
                         || this._guessVariant(s.get_string('icon-theme'), true, 'icon');
            } else if (useLight) {
                iconTheme = appletSettings.getValue('light-icon-theme')
                         || this._guessVariant(s.get_string('icon-theme'), false, 'icon');
            } else {
                iconTheme = (this._preDarkThemes && this._preDarkThemes.icon)
                         || this._guessVariant(s.get_string('icon-theme'), false, 'icon');
            }
            if (iconTheme) {
                s.set_string('icon-theme', iconTheme);
            }
            let cursorTheme;
            if (isDark) {
                cursorTheme = appletSettings.getValue('dark-cursor-theme')
                           || this._guessVariant(s.get_string('cursor-theme'), true, 'cursor');
            } else if (useLight) {
                cursorTheme = appletSettings.getValue('light-cursor-theme')
                           || this._guessVariant(s.get_string('cursor-theme'), false, 'cursor');
            } else {
                cursorTheme = (this._preDarkThemes && this._preDarkThemes.cursor)
                           || this._guessVariant(s.get_string('cursor-theme'), false, 'cursor');
            }
            if (cursorTheme) {
                s.set_string('cursor-theme', cursorTheme);
            }
            // 桌面主题（系统设置→主题→桌面同款）：整桌深浅跟随，未配置按规则猜
            try {
                if (this._cinnamonSettings) {
                    let curCinnamon = this._cinnamonSettings.get_string('name');
                    let cinnamonTheme;
                    if (isDark) {
                        cinnamonTheme = appletSettings.getValue('dark-cinnamon-theme')
                                     || this._guessVariant(curCinnamon, true, 'cinnamon');
                    } else if (useLight) {
                        cinnamonTheme = appletSettings.getValue('light-cinnamon-theme')
                                     || this._guessVariant(curCinnamon, false, 'cinnamon');
                    } else {
                        cinnamonTheme = (this._preDarkThemes && this._preDarkThemes.cinnamon)
                                     || this._guessVariant(curCinnamon, false, 'cinnamon');
                    }
                    if (cinnamonTheme) {
                        this._cinnamonSettings.set_string('name', cinnamonTheme);
                    }
                }
            } catch (e3) {
                global.logError("QS cinnamon theme: " + e3.message);
            }
            // Libadwaita/xapp 类应用不跟 GTK 主题，只认门户 color-scheme：
            // 深色→prefer-dark，浅色→恢复系统默认（let applications decide）
            try {
                if (this._portalSettings) {
                    this._portalSettings.set_string('color-scheme', isDark ? 'prefer-dark' : 'default');
                }
            } catch (e2) {
                global.logError("QS portal color-scheme: " + e2.message);
            }
        } catch (e) {
            global.logError("QS _applyDarkStyleTheme: " + e.message);
            // 回滚已写入的部分
            try {
                if (backup.gtk !== undefined) this._desktopSettings.set_string('gtk-theme', backup.gtk);
                if (backup.icon !== undefined) this._desktopSettings.set_string('icon-theme', backup.icon);
                if (backup.cursor !== undefined) this._desktopSettings.set_string('cursor-theme', backup.cursor);
                if (backup.cinnamon !== undefined && this._cinnamonSettings) {
                    this._cinnamonSettings.set_string('name', backup.cinnamon);
                }
                if (backup.portal !== undefined && this._portalSettings) {
                    this._portalSettings.set_string('color-scheme', backup.portal);
                }
            } catch (e4) {
                global.logError("QS theme rollback: " + e4.message);
            }
        }
    },

    // 未配置主题名时按规则猜变体：dark 加 -Dark/-dark 后缀找存在的，
    // light 去后缀找存在的。存在性用各类型标志目录校验，找不到返回 ''。
    // kind: gtk（gtk-3.0）/ icon（index.theme）/ cursor（cursors）/ cinnamon（cinnamon）
    _guessVariant: function(cur, wantDark, kind) {
        try {
            if (!cur) return '';
            let dirs = (kind === 'gtk' || kind === 'cinnamon')
                ? ["/usr/share/themes", GLib.get_home_dir() + "/.themes"]
                : ["/usr/share/icons", GLib.get_home_dir() + "/.icons"];
            let ok = function(name) {
                for (let i = 0; i < dirs.length; i++) {
                    let base = dirs[i] + "/" + name;
                    if (kind === 'gtk' && GLib.file_test(base + "/gtk-3.0", GLib.FileTest.IS_DIR)) return name;
                    if (kind === 'icon' && GLib.file_test(base + "/index.theme", GLib.FileTest.EXISTS)) return name;
                    if (kind === 'cursor' && GLib.file_test(base + "/cursors", GLib.FileTest.IS_DIR)) return name;
                    if (kind === 'cinnamon' && GLib.file_test(base + "/cinnamon", GLib.FileTest.IS_DIR)) return name;
                }
                return '';
            };
            if (wantDark) {
                // 已是深色直接用；Mint-Y-Blue → Mint-Y-Dark-Blue 这类中缀也试
                if (/[Dd]ark/.test(cur)) return cur;
                let infix = cur.replace(/^(Mint-Y)(?!-Dark)/, '$1-Dark');
                if (infix !== cur) { let hit = ok(infix); if (hit) return hit; }
                let hit = ok(cur + '-Dark') || ok(cur + '-dark');
                if (hit) return hit;
                return '';
            }
            let stripped = cur.replace(/-Dark$/, '').replace(/-dark$/, '')
                              .replace(/^(Mint-Y)-Dark/, '$1');
            if (stripped !== cur) {
                let hit = ok(stripped);
                if (hit) return hit;
            }
            return '';
        } catch (e) {
            return '';
        }
    },

    // 飞行模式开启前记录的 wifi/蓝牙状态持久化到本地文件，
    // 防止 applet 重载后内存中的记录丢失，关闭飞行模式时按文件还原
    _saveAirplaneSaved: function(wifi, bt) {
        try {
            GLib.mkdir_with_parents(CACHE_DIR, 0o755);
            let file = Gio.File.new_for_path(AIRPLANE_STATE_FILE);
            file.replace_contents(JSON.stringify({ wifi: !!wifi, bt: !!bt }),
                null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (e) {
            global.logError("QS airplane save: " + e.message);
        }
    },

    _loadAirplaneSaved: function() {
        try {
            let file = Gio.File.new_for_path(AIRPLANE_STATE_FILE);
            if (!file.query_exists(null)) return null;
            let [ok, content] = file.load_contents(null);
            if (!ok || !content) return null;
            let data = JSON.parse(ByteArray.toString(content));
            if (typeof data.wifi !== 'boolean' || typeof data.bt !== 'boolean') return null;
            return { wifi: data.wifi, bt: data.bt };
        } catch (e) {
            return null;
        }
    },

    toggleAirplaneMode: function() {
        let applet = this._applet;
        // 硬件 kill-switch 挡着时点了也没用，直接不动作
        if (applet._airplaneHardBlocked) return;
        let newState = !applet._cachedAirplane;

        if (newState) {
            // 开启飞行模式：先刷新记录值（写盘），再一并关闭 wifi/蓝牙，
            // 避免 applet 重载后内存记录丢失
            let wifi = applet._cachedNetwork ? applet._cachedNetwork.wifiEnabled : true;
            let bt = applet._cachedBluetooth ? applet._cachedBluetooth.powered : true;
            applet._airplaneSaved = { wifi: wifi, bt: bt };
            this._saveAirplaneSaved(wifi, bt);
            // rfkill 只接受单个类型，逗号分隔会被拒；分别 block wifi 与蓝牙
            applet._spawnDetached(['rfkill', 'block', 'wifi']);
            applet._spawnDetached(['rfkill', 'block', 'bluetooth']);
            // 乐观更新：网络/蓝牙行立即显示关闭态
            if (applet._cachedNetwork) {
                applet._cachedNetwork.wifiEnabled = false;
                applet._cachedNetwork.hasWifi = false;
            }
            if (applet._cachedBluetooth) {
                applet._cachedBluetooth.powered = false;
                applet._cachedBluetooth.connected = false;
            }
            try { applet._sysState.applyNetworkButtonUI(); } catch (e) {}
            try { applet._sysState.applyBluetoothButtonUI(); } catch (e) {}
        } else {
            // 关闭飞行模式：从本地文件读记录值（内存可能因重载丢失），
            // 先统一解 rfkill，再按记录值决定是否上电
            let saved = this._loadAirplaneSaved();
            if (saved) applet._airplaneSaved = saved;
            else saved = applet._airplaneSaved || { wifi: true, bt: true };
            applet._airplaneSaved = null;
            // 先解 wifi 再解蓝牙（串行），rfkill 不支持逗号分隔类型
            applet._runCmd(['rfkill', 'unblock', 'wifi'], function() {
                applet._runCmd(['rfkill', 'unblock', 'bluetooth'], function() {
                    if (saved.wifi) {
                        applet._spawnDetached(['nmcli', 'radio', 'wifi', 'on']);
                        if (applet._cachedNetwork) applet._cachedNetwork.wifiEnabled = true;
                    } else if (applet._cachedNetwork) {
                        applet._cachedNetwork.wifiEnabled = false;
                    }
                    if (saved.bt) {
                        applet._spawnDetached(['bluetoothctl', 'power', 'on']);
                        if (applet._cachedBluetooth) applet._cachedBluetooth.powered = true;
                    } else if (applet._cachedBluetooth) {
                        applet._cachedBluetooth.powered = false;
                    }
                    try { applet._sysState.applyNetworkButtonUI(); } catch (e) {}
                    try { applet._sysState.applyBluetoothButtonUI(); } catch (e) {}
                    // 协议栈反应慢，延时重查校准
                    Mainloop.timeout_add(2500, function() {
                        try { applet._sysState.queryNetworkAsync(function() {
                            applet._sysState.applyNetworkButtonUI();
                        }); } catch (e) {}
                        try { applet._sysState.queryBluetoothAsync(function() {
                            applet._sysState.applyBluetoothButtonUI();
                        }); } catch (e) {}
                        return false;
                    });
                });
            });
        }

        applet._cachedAirplane = newState;
        applet._toggleMgr.setToggleState('airplane', newState);
        let self = this;
        Mainloop.timeout_add(1500, function() {
            self.updateAirplaneStateAsync();
            return false;
        });
    },

    updateAirplaneStateAsync: function() {
        let applet = this._applet;
        if (applet._hasRfkill === false) return;
        // rfkill list 格式：
        //   1: phy1: Wireless LAN
        //       Soft blocked: yes
        //       Hard blocked: no
        // 设备类型在标题行第三段，没有独立的 "type:" 行
        applet._runCmd(['rfkill', 'list'], function(out) {
            let lines = out.split('\n');
            let hasWifi = false;
            let wifiUnblocked = false;
            let hasBt = false;
            let btUnblocked = false;
            let curWireless = false;
            let curBt = false;
            let curBlocked = false;
            let curHard = false;
            let hardWireless = false;
            let hardBt = false;
            let commit = function() {
                if (curWireless) {
                    hasWifi = true;
                    if (!curBlocked) wifiUnblocked = true;
                    if (curHard) hardWireless = true;
                } else if (curBt) {
                    hasBt = true;
                    if (!curBlocked) btUnblocked = true;
                    if (curHard) hardBt = true;
                }
            };
            for (let i = 0; i < lines.length; i++) {
                let line = lines[i];
                let hm = line.match(/^\d+:\s+\S+:\s+(.+?)\s*$/);
                if (hm) {
                    commit();
                    let t = hm[1].toLowerCase();
                    curWireless = (t.indexOf('wireless') !== -1 || t.indexOf('wlan') !== -1 ||
                                   t.indexOf('wifi') !== -1 || t.indexOf('wwan') !== -1 ||
                                   t.indexOf('wimax') !== -1);
                    curBt = (!curWireless && t.indexOf('bluetooth') !== -1);
                    curBlocked = false;
                    continue;
                }
                let bm = line.match(/Soft blocked:\s+(\S+)/);
                if (bm) {
                    curBlocked = (bm[1] === 'yes');
                    commit();
                    curWireless = false;
                    curBt = false;
                    curBlocked = false;
                }
                // 物理 kill-switch：Hard blocked 时 rfkill block 解不开，
                // 面板要如实显示"物理关闭"并把行置灰，而不是假装能切
                let hbm = line.match(/Hard blocked:\s+(\S+)/);
                if (hbm && hbm[1] === 'yes') {
                    curHard = true;
                }
            }
            commit();

            let hasRadio = hasWifi || hasBt;
            if (!hasRadio) {
                // 无任何无线硬件：禁用开关并提示，而不是卡在"关"态
                applet._cachedAirplane = false;
                applet._toggleMgr.setToggleState('airplane', false);
                applet._toggleMgr.setRowEnabled('airplane', false, _("No device"));
                return;
            }
            let hardBlocked = hardWireless || hardBt;
            applet._airplaneHardBlocked = hardBlocked;
            if (hardBlocked) {
                applet._cachedAirplane = false;
                applet._toggleMgr.setToggleState('airplane', false);
                applet._toggleMgr.setRowEnabled('airplane', false,
                                                _("Hardware switch off"));
                return;
            }
            applet._toggleMgr.setRowEnabled('airplane', true, "");
            let airplane = !wifiUnblocked && !btUnblocked;
            applet._cachedAirplane = airplane;
            applet._toggleMgr.setToggleState('airplane', airplane);
        });
    },

    togglePerformanceMode: function() {
        let applet = this._applet;
        let self = this;
        if (applet._hasPpTool === false) return;
        applet._runCmd(['powerprofilesctl', 'get'], function(out) {
            let cur = out.trim();
            // 只认三个合法值：命令报错回空/乱码时不乱切（否则默认切 performance）
            if (cur !== 'performance' && cur !== 'balanced' && cur !== 'power-saver') return;
            let next = (cur === 'performance') ? 'balanced' : 'performance';
            GLib.spawn_command_line_async('powerprofilesctl set ' + next);
            Mainloop.timeout_add(800, function() {
                self.updatePerformanceStateAsync();
                return false;
            });
        });
    },

    updatePerformanceStateAsync: function() {
        let applet = this._applet;
        if (applet._hasPpTool === false) {
            applet._toggleMgr.setToggleState('performance', false);
            return;
        }
        applet._runCmd(['powerprofilesctl', 'get'], function(out) {
            let cur = out.trim();
            applet._toggleMgr.setToggleState('performance', cur === 'performance');
        });
    }
};
module.exports = ThemeSwitcher;
