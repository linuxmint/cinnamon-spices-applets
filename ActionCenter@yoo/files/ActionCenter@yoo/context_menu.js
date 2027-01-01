const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const PopupMenu = imports.ui.popupMenu;
const Mainloop = imports.mainloop;
const Cvc = imports.gi.Cvc;
const ByteArray = imports.byteArray;
const C = require('./constants');
const { _, WIFI_CACHE_FILE } = C;

// 右键菜单：声音 + 网络（静态骨架 init 时建，动态项每次打开时刷新）
function ContextMenu(applet) {
    this._applet = applet;
    this._muteOutItem = null;
    this._muteInItem = null;
    this._wifiSection = null;
}

ContextMenu.prototype = {
    build: function() {
        let applet = this._applet;
        let menu = applet._applet_context_menu;
        let self = this;

        // ---------- 声音 ----------
        this._muteOutItem = new PopupMenu.PopupSwitchIconMenuItem(
            _("Mute output"), false, "audio-volume-muted-symbolic", St.IconType.SYMBOLIC);
        this._muteOutItem.connect('toggled', function(item, state) {
            self._setOutputMuted(state);
        });
        menu.addMenuItem(this._muteOutItem);

        this._muteInItem = new PopupMenu.PopupSwitchIconMenuItem(
            _("Mute input"), false, "audio-input-microphone-symbolic", St.IconType.SYMBOLIC);
        this._muteInItem.connect('toggled', function(item, state) {
            self._setInputMuted(state);
        });
        menu.addMenuItem(this._muteInItem);

        // 输出设备选择（低频功能，收进右键；单设备时自动隐藏）
        this._sinkSubmenu = new PopupMenu.PopupSubMenuMenuItem(_("Output Device"));
        menu.addMenuItem(this._sinkSubmenu);
        this._sinkCount = 0;

        let soundSettings = new PopupMenu.PopupMenuItem(_("Sound Settings"));
        soundSettings.connect('activate', function() {
            applet._spawnDetached(['cinnamon-settings', 'sound']);
        });
        menu.addMenuItem(soundSettings);
        this._soundSettingsItem = soundSettings;

        this._sepSoundNet = new PopupMenu.PopupSeparatorMenuItem();
        menu.addMenuItem(this._sepSoundNet);

        // ---------- 网络：顺序参照 network 官方主菜单 ----------
        // Wired → Wireless → WiFi 列表 → Mobile broadband → 设置项
        this._wiredSwitch = new PopupMenu.PopupSwitchMenuItem(_("Wired"), false);
        this._wiredSwitch.connect('toggled', function(item, state) {
            self._setWired(state);
        });
        menu.addMenuItem(this._wiredSwitch);

        this._wirelessSwitch = new PopupMenu.PopupSwitchMenuItem(_("Wireless"), false);
        this._wirelessSwitch.connect('toggled', function(item, state) {
            self._setWireless(state);
        });
        menu.addMenuItem(this._wirelessSwitch);

        // WiFi 列表区（每次打开重建）
        this._wifiSection = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._wifiSection);

        this._wwanSwitch = new PopupMenu.PopupSwitchMenuItem(_("Mobile broadband"), false);
        this._wwanSwitch.connect('toggled', function(item, state) {
            self._setWwan(state);
        });
        menu.addMenuItem(this._wwanSwitch);

        this._sepNetSettings = new PopupMenu.PopupSeparatorMenuItem();
        menu.addMenuItem(this._sepNetSettings);

        let netSettings = new PopupMenu.PopupMenuItem(_("Network Settings"));
        netSettings.connect('activate', function() {
            applet._spawnDetached(['cinnamon-settings', 'network']);
        });
        menu.addMenuItem(netSettings);
        this._netSettingsItem = netSettings;

        let netConnections = new PopupMenu.PopupMenuItem(_("Network Connections"));
        netConnections.connect('activate', function() {
            applet._spawnDetached(['nm-connection-editor']);
        });
        menu.addMenuItem(netConnections);
        this._netConnectionsItem = netConnections;

        this._sepNetPrinter = new PopupMenu.PopupSeparatorMenuItem();
        menu.addMenuItem(this._sepNetPrinter);

        // 打印机设置（cinnamon-settings 无打印机模块，用 system-config-printer）
        let printerSettings = new PopupMenu.PopupMenuItem(_("Printer Settings"));
        printerSettings.connect('activate', function() {
            applet._spawnDetached(['system-config-printer']);
        });
        menu.addMenuItem(printerSettings);
        this._printerSettingsItem = printerSettings;

        // 通知设置单独一组：和上面（打印机/网络）之间加一条分隔线
        this._sepNotifSettings = new PopupMenu.PopupSeparatorMenuItem();
        menu.addMenuItem(this._sepNotifSettings);

        // 通知设置（直接打开系统通知设置页）
        let notifSettings = new PopupMenu.PopupMenuItem(_("Notification Settings"));
        notifSettings.connect('activate', function() {
            applet._spawnDetached(['cinnamon-settings', 'notifications']);
        });
        menu.addMenuItem(notifSettings);
        this._notifSettingsItem = notifSettings;

        // 每次打开右键菜单时刷新动态项
        this._openStateId = menu.connect('open-state-changed', function(m, open) {
            if (open) self.refresh();
        });

        // 面板启动时预取一份 WiFi 快照存文件，右键打开先显示缓存
        this.prefetchWifiCache();
    },

    destroy: function() {
        this._destroyed = true;
        let menu = this._applet ? this._applet._applet_context_menu : null;
        if (this._openStateId && menu) {
            try { menu.disconnect(this._openStateId); } catch(e) {}
            this._openStateId = 0;
        }
    },

    // 启动时只写缓存，不碰 UI；同时后台真扫一次
    prefetchWifiCache: function() {
        let self = this;
        this._applet._runCmd(['nmcli', 'device', 'wifi', 'rescan'], function() {
            self._fetchWifiLive(function(rows) {
                self._saveWifiCache(rows);
            });
        });
    },

    refresh: function() {
        let applet = this._applet;
        let self = this;
        // 主题刷新只在点"配置…"时做（configureApplet 重写里同步扫），
        // 右键菜单打开不再扫
        this.applyVisibility();
        this._refreshSound();
        this._refreshNetSwitches(); // 先用缓存画，不空等
        this._rebuildWifi();
        this._rebuildSinkList();
        // 后台触发一次真扫（不等结果），下次打开/重试时数据更新
        applet._runCmd(['nmcli', 'device', 'wifi', 'rescan'], function() {});
        // 系统设置里可能刚改过：现查一次，回来若菜单还开着就重绘开关
        if (applet._sysState) {
            applet._sysState.queryNetworkAsync(function() {
                applet._sysState.applyNetworkButtonUI();
                let m = applet._applet_context_menu;
                if (m && m.isOpen) self._refreshNetSwitches();
            });
        }
    },

    // 高亮行文字色跟主题走：深色主题用白，浅色主题用深（右键菜单底是主题色的）
    _highlightTextColor: function() {
        try {
            let ts = this._applet._themeSwitcher;
            if (ts && !ts._isDarkNow()) return '#2e2e2e';
        } catch (e) {}
        return '#ffffff';
    },

    _getShow: function(key, def) {
        try {
            let s = this._applet._settings;
            if (!s) return def;
            return s.getValue(key);
        } catch(e) {
            return def;
        }
    },

    // 按工具设置控制右键菜单各项显隐（设置变更时由 applet 主动调用）
    applyVisibility: function() {
        if (!this._sinkSubmenu) return;
        let showSound = this._getShow('show-context-sound', true);
        let showMuteOut = showSound && this._getShow('show-context-mute-output', true);
        let showMuteIn = showSound && this._getShow('show-context-mute-input', true);
        let showNet = this._getShow('show-context-network', true);
        let showWired = showNet && this._getShow('show-context-wired', true);
        let showWireless = showNet && this._getShow('show-context-wireless', true);
        let showWwan = showNet && this._getShow('show-context-wwan', false);
        let showPrinter = this._getShow('show-context-printer', true) &&
                          this._applet._hasPrinterTool !== false;
        let showNotif = this._getShow('show-context-notif-settings', true);

        this._muteOutItem.actor.visible = showMuteOut;
        this._muteInItem.actor.visible = showMuteIn;
        this._sinkSubmenu.actor.visible = showSound && this._sinkVisible(this._sinkCount);
        this._soundSettingsItem.actor.visible = showSound;

        this._wiredSwitch.actor.visible = showWired;
        this._wirelessSwitch.actor.visible = showWireless;
        this._wifiSection.actor.visible = showWireless;
        this._wwanSwitch.actor.visible = showWwan;
        this._netSettingsItem.actor.visible = showNet;
        this._netConnectionsItem.actor.visible = showNet;
        if (this._printerSettingsItem)
            this._printerSettingsItem.actor.visible = showPrinter;
        if (this._notifSettingsItem)
            this._notifSettingsItem.actor.visible = showNotif;
        if (this._sepNetPrinter)
            this._sepNetPrinter.actor.visible = showNet && (showPrinter || showNotif);
        // 通知设置上面的分隔线：上面还有内容（打印机/网络设置）才画，
        // 否则通知设置就是第一项，不用分隔线
        if (this._sepNotifSettings)
            this._sepNotifSettings.actor.visible = showNotif && (showNet || showPrinter);

        let anyNetChild = showWired || showWireless || showWwan;
        this._sepSoundNet.actor.visible = showSound && (showNet && anyNetChild);
        this._sepNetSettings.actor.visible = showNet && anyNetChild;
    },

    // ==================== 声音 ====================
    _getInput: function() {
        try {
            let applet = this._applet;
            if (!applet._control) return null;
            if (applet._control.get_state() !== Cvc.MixerControlState.READY) return null;
            return applet._control.get_default_source();
        } catch(e) {
            return null;
        }
    },

    _refreshSound: function() {
        let applet = this._applet;
        // 输出
        if (applet._output) {
            this._muteOutItem.setToggleState(applet._output.is_muted);
            this._muteOutItem.actor.reactive = true;
        } else {
            this._muteOutItem.setToggleState(false);
            this._muteOutItem.actor.reactive = false;
        }
        // 输入（无麦克风时禁用；尊重显示开关，applyVisibility 之后跑，别擅自 show）
        let showMuteIn = this._getShow('show-context-mute-input', true);
        let input = showMuteIn ? this._getInput() : null;
        if (input) {
            this._muteInItem.setToggleState(input.is_muted);
            this._muteInItem.actor.reactive = true;
            this._muteInItem.actor.show();
        } else {
            this._muteInItem.setToggleState(false);
            this._muteInItem.actor.reactive = false;
            if (!showMuteIn) this._muteInItem.actor.hide();
        }
    },

    _setOutputMuted: function(muted) {
        let applet = this._applet;
        if (!applet._output) return;
        try {
            applet._output.change_is_muted(muted);
        } catch(e) {}
    },

    _setInputMuted: function(muted) {
        let input = this._getInput();
        if (!input) return;
        try {
            input.change_is_muted(muted);
        } catch(e) {}
    },

    // 输出设备子菜单可见性：多设备必显；单设备看用户设置
    _sinkVisible: function(count) {
        if (count > 1) return true;
        if (count === 1) return this._getShow('show-context-sink-single', false);
        return false;
    },

    // 输出设备子菜单：单设备默认藏起整项（可设置强制显示）
    _rebuildSinkList: function() {
        let applet = this._applet;
        let self = this;
        this._pinMenuFocus();
        this._sinkSubmenu.menu.removeAll();
        let rows = (applet._volumeCtrl && this._getShow('show-context-sound', true))
            ? applet._volumeCtrl.getSinkList() : [];
        this._sinkCount = rows.length;
        this._sinkSubmenu.actor.visible =
            this._getShow('show-context-sound', true) && this._sinkVisible(rows.length);
        if (rows.length === 0) return;
        for (let i = 0; i < rows.length; i++) {
            (function(r) {
                let label = r.desc + (r.muted ? "  ·  " + _("Muted") : "");
                if (r.active) {
                    // 当前默认：✓ 标识，不可点，高亮字区别于置灰项（颜色跟主题）
                    let it = new PopupMenu.PopupMenuItem("✓  " + label, { reactive: false });
                    it.label.set_style('color: ' + self._highlightTextColor() + ';');
                    self._sinkSubmenu.menu.addMenuItem(it);
                } else {
                    let it = new PopupMenu.PopupMenuItem("     " + label);
                    it.connect('activate', function() {
                        applet._volumeCtrl.setDefaultSink(r.sink);
                    });
                    self._sinkSubmenu.menu.addMenuItem(it);
                }
            })(rows[i]);
        }
    },

    // ==================== 网络开关（顺序同官方） ====================
    _refreshNetSwitches: function() {
        if (this._destroyed) return;
        let applet = this._applet;
        let self = this;
        let net = applet._cachedNetwork;

        // 有线：无设备时禁用
        if (net.hasWiredDevice) {
            this._wiredSwitch.setToggleState(net.hasWired);
            this._wiredSwitch.actor.reactive = true;
        } else {
            this._wiredSwitch.setToggleState(false);
            this._wiredSwitch.actor.reactive = false;
        }

        // 无线：无设备时禁用
        if (net.wifiDevice) {
            this._wirelessSwitch.setToggleState(net.wifiEnabled);
            this._wirelessSwitch.actor.reactive = true;
        } else {
            this._wirelessSwitch.setToggleState(false);
            this._wirelessSwitch.actor.reactive = false;
        }

        // 移动宽带：现查 WWAN 射频状态；无设备时禁用
        applet._runCmd(['nmcli', '-t', '-f', 'WWAN', 'g'], function(out) {
            let enabled = out.trim() === 'enabled';
            if (net.wwanDevice) {
                self._wwanSwitch.setToggleState(enabled);
                self._wwanSwitch.actor.reactive = true;
            } else {
                self._wwanSwitch.setToggleState(false);
                self._wwanSwitch.actor.reactive = false;
            }
        });
    },

    _setWired: function(connected) {
        let applet = this._applet;
        let self = this;
        let iface = applet._cachedNetwork.wiredIface;
        if (!iface) return;
        if (connected) {
            applet._runCmd(['nmcli', 'device', 'connect', iface], function() {
                self._resyncMainNetwork();
            });
        } else {
            applet._runCmd(['nmcli', 'device', 'disconnect', iface], function() {
                self._resyncMainNetwork();
            });
        }
    },

    _setWireless: function(enabled) {
        let applet = this._applet;
        let self = this;
        // 乐观占位：关→立刻显示 Wi-Fi 已关闭；开→显示扫描中。不等 2 秒后的重同步。
        this._showWifiPlaceholder(enabled ? _("Scanning…") : _("Wi-Fi is off"));
        applet._runCmd(['nmcli', 'radio', 'wifi', enabled ? 'on' : 'off'], function() {
            self._resyncMainNetwork();
        });
    },

    // 开着重建内容前先把键盘焦点钉在稳定的菜单 actor 上：
    // 否则 removeAll 销毁的恰是焦点所在行，焦点掉出菜单 →
    // PopupMenuManager._onKeyFocusChanged 直接整菜单 close（已实锤）。
    _pinMenuFocus: function() {
        try {
            let menu = this._applet._applet_context_menu;
            if (menu && menu.isOpen && menu.actor && !menu.actor.is_finalized()) {
                menu.actor.grab_key_focus();
            }
        } catch (e) {}
    },

    // 重建内容后对菜单盒子所有孩子逐项 queue_relayout：
    // Clutter 会缓存每个 actor 的尺寸请求，WiFi 列表宽窄变化时，
    // 常驻行（开关等，从不销毁）拿着过期缓存，菜单背景都缩了它们还按旧宽度画，
    // 看起来就是"选项伸出菜单外"。core 自己的 _menuQueueRelayout 只在有背景图时才跑，
    // 兜不住，只能这里手动来一遍（已实测：不做必现，做了收敛）。
    _relayoutMenuItems: function() {
        try {
            let menu = this._applet._applet_context_menu;
            if (!menu || !menu.box) return;
            let kids = menu.box.get_children();
            for (let i = 0; i < kids.length; i++) {
                try { kids[i].queue_relayout(); } catch (e) {}
            }
            try { menu.actor.queue_relayout(); } catch (e2) {}
        } catch (e) {}
    },

    // WiFi 列表占位行（applet 已移除就直接返回，延时回调里调它防野指针）
    _showWifiPlaceholder: function(label) {
        if (this._destroyed) return;
        this._pinMenuFocus();
        this._wifiSection.removeAll();
        this._wifiSection.addMenuItem(new PopupMenu.PopupMenuItem(label, { reactive: false }));
        this._relayoutMenuItems();
    },

    _setWwan: function(enabled) {
        let applet = this._applet;
        let self = this;
        applet._runCmd(['nmcli', 'radio', 'wwan', enabled ? 'on' : 'off'], function() {
            Mainloop.timeout_add(1000, function() {
                self._refreshNetSwitches();
                return false;
            });
        });
    },

    // 同步主菜单的网络开关显示 + 重建 WiFi 列表（菜单保持展开）
    _resyncMainNetwork: function() {
        let applet = this._applet;
        let self = this;
        Mainloop.timeout_add(2000, function() {
            if (applet._sysState) {
                applet._sysState.queryNetworkAsync(function() {
                    applet._sysState.applyNetworkButtonUI();
                    self._refreshNetSwitches();
                    self._rebuildWifi();
                });
            }
            return false;
        });
    },
    // 先验证 WiFi 能力（网卡是否还在 + 射频是否开），再决定是否展示缓存快照：
    // USB 网卡拔掉后 nmcli 返回空列表，旧实现直接画缓存 → 菜单里一直留着上一次的网络。
    _rebuildWifi: function() {
        let self = this;
        this._checkWifiReady(function(hasDevice, enabled) {
            if (self._destroyed) return;
            if (!hasDevice) {
                self._showWifiPlaceholder(_("No Wi-Fi adapter"));
                return;
            }
            if (!enabled) {
                self._showWifiPlaceholder(_("Wi-Fi is off"));
                return;
            }
            let cached = self._loadWifiCache();
            if (cached.rows.length > 0) {
                self._renderWifiRows(cached.rows);
            } else {
                self._pinMenuFocus();
                self._wifiSection.removeAll();
                self._wifiSection.addMenuItem(
                    new PopupMenu.PopupMenuItem(_("Scanning…"), { reactive: false }));
                self._relayoutMenuItems();
            }
            self._wifiRetries = 0;
            self._fetchAndRenderWifi();
        });
    },

    // 能力探测：DEVICE,TYPE 里还有没有无线网卡 + 射频开关是否 enabled。
    // 两个查询无依赖并发跑；查询失败（超时/缺 nmcli）按无能力处理，不展示缓存。
    _checkWifiReady: function(callback) {
        let applet = this._applet;
        let hasDevice = false, enabled = false, done = 0;
        let join = function() {
            if (++done < 2) return;
            callback(hasDevice, enabled);
        };
        applet._runCmd(['env', 'LC_ALL=C', 'nmcli', '-t', '-f', 'DEVICE,TYPE', 'device'], function(out) {
            let lines = (out || '').split('\n');
            for (let i = 0; i < lines.length; i++) {
                let idx = lines[i].lastIndexOf(':');
                if (idx > 0 && lines[i].substr(idx + 1).trim() === 'wifi') {
                    hasDevice = true;
                    break;
                }
            }
            join();
        });
        applet._runCmd(['env', 'LC_ALL=C', 'nmcli', '-t', '-f', 'WIFI', 'g'], function(out) {
            enabled = (out || '').trim() === 'enabled';
            join();
        });
    },

    // 拉活数据并渲染；无网卡直接占位；空结果 + 菜单还开着 → 3 秒后重试
    //（射频刚开扫描滞后），最多 4 次
    _fetchAndRenderWifi: function() {
        let self = this;
        this._fetchWifiLive(function(rows, hasWifiDevice) {
            if (self._destroyed) return;
            // 探测与拉取之间网卡被拔掉：立即换成占位，不进重试、不落缓存
            if (!hasWifiDevice) {
                self._wifiRetries = 0;
                self._showWifiPlaceholder(_("No Wi-Fi adapter"));
                return;
            }
            if (rows.length > 0) {
                self._wifiRetries = 0;
                self._saveWifiCache(rows);
                self._renderWifiRows(rows);
                return;
            }
            let menu = self._applet._applet_context_menu;
            if (self._wifiRetries < 4 && menu && menu.isOpen) {
                self._wifiRetries++;
                Mainloop.timeout_add(3000, function() {
                    let m2 = self._applet._applet_context_menu;
                    if (m2 && m2.isOpen) self._fetchAndRenderWifi();
                    return false;
                });
                return; // 保持 Scanning… 占位，不闪"未找到"
            }
            self._wifiRetries = 0;
            self._renderWifiRows(rows); // 重试完还是空才是真没网
        });
    },

    _loadWifiCache: function() {
        try {
            let file = Gio.File.new_for_path(WIFI_CACHE_FILE);
            if (!file.query_exists(null)) return { rows: [] };
            let [ok, content] = file.load_contents(null);
            if (!ok || !content) return { rows: [] };
            let data = JSON.parse(ByteArray.toString(content));
            return { rows: data.rows || [] };
        } catch(e) {
            return { rows: [] };
        }
    },

    _saveWifiCache: function(rows) {
        // 空结果不覆盖好缓存（射频刚开时扫描为空是正常的）
        if (!rows || rows.length === 0) return;
        try {
            let file = Gio.File.new_for_path(WIFI_CACHE_FILE);
            file.replace_contents(JSON.stringify({ rows: rows }),
                null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch(e) {}
    },

    // 活数据：当前扫描列表 + WiFi 设备真实状态决定"已连接"。
    // 不能用 connection show --active：正在激活/等待密码的连接也在其中，
    // 密码还没输列表就误显示"已连接"；扫描的 IN-USE * 在关联中（握手未完成）
    // 同样会打出来。只有设备 STATE=connected（激活完成）才可信。
    // 读上次扫描缓存（--rescan no）：快且稳，重扫中的空表不会污染显示。
    // 前两步无依赖，并发跑（原来串行最坏 30 秒超时叠加）
    _fetchWifiLive: function(callback) {
        let applet = this._applet;
        let self = this;
        let listOut = null, devOut = null, done = 0;
        let join = function() {
            if (++done < 2) return;
            let rows = self._parseWifiList(listOut || '');
            // 设备列表：DEVICE:TYPE:STATE:CONNECTION（terse，连接名中的冒号转义为 \:）
            // 只认 TYPE=wifi 且 STATE=connected 的行
            let profile = '';
            let hasWifiDevice = false;
            let dlines = (devOut || '').split('\n');
            for (let i = 0; i < dlines.length; i++) {
                let line = dlines[i];
                if (!line.trim()) continue;
                let tmp = line.replace(/\\:/g, '\x00');
                let parts = tmp.split(':');
                if (parts.length < 4) continue;
                let type = parts[1].replace(/\x00/g, ':');
                let state = parts[2].replace(/\x00/g, ':');
                if (type !== 'wifi') continue;
                hasWifiDevice = true;
                if (state === 'connected') {
                    profile = parts.slice(3).join(':').replace(/\x00/g, ':').trim();
                    break;
                }
            }
            // 设备没真正连上：清掉扫描里的 * 标记，一律显示未连接
            if (!profile) {
                for (let i = 0; i < rows.length; i++) rows[i].inUse = false;
                callback(rows, hasWifiDevice);
                return;
            }
            applet._runCmd(['nmcli', '-t', '-f', '802-11-wireless.ssid', 'connection', 'show', profile], function(ssidOut) {
                let m = ssidOut.match(/^802-11-wireless\.ssid:(.*)$/m);
                let activeSsid = m ? m[1].trim() : '';
                // 配置查不到 SSID 时也宁可不标，不回退到扫描的 *
                for (let i = 0; i < rows.length; i++) {
                    rows[i].inUse = (activeSsid !== '' && rows[i].ssid === activeSsid);
                }
                callback(rows, hasWifiDevice);
            });
        };
        applet._runCmd(['nmcli', '-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', 'no'], function(out) {
            listOut = out; join();
        });
        // STATE 是 NM 枚举值不随语言变化，仍统一锁 LC_ALL=C 防万一
        applet._runCmd(['env', 'LC_ALL=C', 'nmcli', '-t', '-f', 'DEVICE,TYPE,STATE,CONNECTION', 'device'], function(out) {
            devOut = out; join();
        });
    },

    _renderWifiRows: function(rows) {
        if (this._destroyed) return;
        let self = this;
        let sectionActor = this._wifiSection.actor;
        this._pinMenuFocus();
        this._wifiSection.removeAll();
        if (rows.length === 0) {
            this._wifiSection.addMenuItem(
                new PopupMenu.PopupMenuItem(_("No Wi-Fi networks found"), { reactive: false }));
        } else {
            // 已连接的置顶
            rows.sort(function(a, b) {
                if (a.inUse && !b.inUse) return -1;
                if (b.inUse && !a.inUse) return 1;
                return b.signal - a.signal;
            });
            // 最多显示 8 个
            let shown = rows.slice(0, 8);
            for (let i = 0; i < shown.length; i++) {
                (function(r) {
                    let label = r.ssid + (r.signal >= 0 ? "  ·  " + r.signal + "%" : "");
                    if (r.inUse) {
                        // 已连接：✓ + Connected 标识，不可点；高亮字区别于置灰项（颜色跟主题）
                        let it = new PopupMenu.PopupMenuItem("✓  " + label + "  ·  " + _("Connected"), { reactive: false });
                        it.label.set_style('color: ' + self._highlightTextColor() + ';');
                        self._wifiSection.addMenuItem(it);
                    } else {
                        let it = new PopupMenu.PopupMenuItem("     " + label);
                        it.connect('activate', function() {
                            self._connectWifi(r);
                        });
                        self._wifiSection.addMenuItem(it);
                    }
                })(shown[i]);
            }
        }
        // 淡入 + 下滑（只碰 opacity/translation；height tween 会卡死，已弃用）。
        // 变化小/开关关掉则跳过。失败兜底保证不隐身。
        if (!this._applet._smoothOn || !this._applet._smoothOn()) return;
        try {
            sectionActor.remove_all_transitions();
            sectionActor.opacity = 0;
            sectionActor.translation_y = 6;
            sectionActor.ease({
                opacity: 255, translation_y: 0,
                duration: 250, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: function() {
                    sectionActor.opacity = 255;
                    sectionActor.translation_y = 0;
                }
            });
        } catch(e) {
            try { sectionActor.opacity = 255; sectionActor.translation_y = 0; } catch(e2) {}
        }
        this._relayoutMenuItems();
    },

    // 解析 nmcli terse 输出；SSID 中的冒号被转义为 \:，从右往左切分
    _parseWifiList: function(out) {
        let rows = [];
        let seen = {};
        let lines = out.split('\n');
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            if (!line.trim()) continue;
            // 临时替换转义冒号，切完再恢复
            let tmp = line.replace(/\\:/g, '\x00');
            let parts = tmp.split(':');
            if (parts.length < 4) continue;
            // terse 下 IN-USE 为 '*'（老版本为 'yes'），空表示未连接
            let inUse = (parts[0] === '*' || parts[0] === 'yes');
            let security = parts[parts.length - 1].replace(/\x00/g, ':').trim();
            let signal = parseInt(parts[parts.length - 2]);
            let ssid = parts.slice(1, parts.length - 2).join(':').replace(/\x00/g, ':');
            if (!ssid || seen[ssid]) continue;
            seen[ssid] = true;
            rows.push({
                ssid: ssid,
                inUse: inUse,
                signal: isNaN(signal) ? -1 : signal,
                security: security
            });
        }
        return rows;
    },

    // 统一直连：有保存配置 NM 会自动用；成功输出含 successfully activated，
    // 失败（如无保存的加密网络且无密码代理）才跳网络设置。
    // nmcli 输出跟随系统语言，必须 LC_ALL=C 锁定英文再匹配
    //（成功信息走 stdout，_runCmd 只回传 stdout，失败时自然无匹配）
    _connectWifi: function(row) {
        let applet = this._applet;
        applet._runCmd(['env', 'LC_ALL=C', 'nmcli', 'device', 'wifi', 'connect', row.ssid], function(out) {
            if (out.indexOf('successfully activated') === -1) {
                applet._spawnDetached(['cinnamon-settings', 'network']);
            }
        });
    }
};
module.exports = ContextMenu;
