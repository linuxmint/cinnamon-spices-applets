const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const Mainloop = imports.mainloop;
const Cvc = imports.gi.Cvc;
const Slider = imports.ui.slider;
const Main = imports.ui.main;
const Settings = imports.ui.settings;

const MprisController = require('./mpris_controller');
const BrightnessController = require('./brightness_controller');
const VolumeController = require('./volume_controller');
const ToggleManager = require('./toggle_manager');
const SystemState = require('./system_state');
const PowerMenuMod = require('./power_menu');
const ThemeSwitcherMod = require('./theme_switcher');
const FocusModeMod = require('./focus_mode');
const RefreshRateMod = require('./refresh_rate');
const ContextMenuMod = require('./context_menu');
const TopButtonsMod = require('./top_buttons');
const PanelIconMod = require('./panel_icon');
const MenuOrderMod = require('./menu_order');
const ThemeOptionsMod = require('./theme_options');
const ResourceMonitorMod = require('./resource_monitor');
const UpdateManagerMod = require('./update_manager');
const Platform = require('./platform');
const C = require('./constants');
const { UUID, _, MENU_CONTENT_WIDTH } = C;

// 调试开关：true 时输出 QS icon 等高频诊断日志，默认关闭

const IGNORE_CLOSE_MS = 500;

function MyApplet(metadata, orientation, panel_height, instanceId) {
    this._init(metadata, orientation, panel_height, instanceId);
}

// 模块地图（实现见同目录各 controller/manager 文件，applet.js 只做编排）：
//   mpris_controller    播放器 UI + daemon 启停/看门狗
//   brightness_controller 显示器探测 + 亮度读写 + 亮度滑块行构建
//   volume_controller   Cvc 音量读写换算
//   toggle_manager      开关网格构建 + 可见性/使能
//   system_state        电池/网络/蓝牙轮询 → 开关 UI
//   power_menu          关机二级菜单（两种模式）
//   theme_switcher      暗色/夜灯/飞行/性能
//   context_menu        面板图标右键菜单
//   panel_icon          面板图标四形态（tint/stock/文件）+ zone 尺寸
//   menu_order          菜单定点插入顺序（rank 算法）
//   theme_options       主题下拉选项同步（schema 文件 + 运行态）
//   constants           UUID/宽度/路径唯一真相源
MyApplet.prototype = {
    __proto__: Applet.IconApplet.prototype,

    _init: function(metadata, orientation, panel_height, instanceId) {
        // 三个参数必须全部透传，否则基类拿不到 instance_id，
        // this.panel 无法同步赋值（_getPanelInfo 被迫延迟）
        Applet.IconApplet.prototype._init.call(this, orientation, panel_height, instanceId);

        this._appletMetadata = metadata;

        // 运行环境能力层（会话类型/命令可用性，见 platform.js）
        this._platform = new Platform();
        // 会话类型标记：取色器依赖 X11（xeventkey 系），Wayland 下隐藏入口
        // 而不是点了静默失败。环境变量缺失（老发行版/异常启动）按非 Wayland 处理。
        this._isWayland = this._platform.sessionType() === 'wayland';
        if (this._isWayland) global.log("QS session: Wayland detected, X11-only features hidden");
        // 更新管理器按钮的硬依赖：mintupdate 不存在时整个按钮不建
        this._hasMintupdate = this._platform.has('mintupdate');

        // 显示/顺序/主题选项三个小模块只依赖 applet 引用，放前面供 _init 全程用
        this._panelIcon = new PanelIconMod(this);
        this._menuOrder = new MenuOrderMod(this);
        this._themeOptions = new ThemeOptionsMod(this);

        try {
            this.set_applet_icon_symbolic_name("preferences-system-symbolic");
            this.set_applet_tooltip(_("ActionCenter"));
        } catch (e) { global.logError("QS icon: " + e.message); }

        this._origSetStyle = this._setStyle.bind(this);
        let self = this;
        this._setStyle = function() {
            if (self._customIconActive) return;
            self._origSetStyle();
        };

        try {
            this._panelSettings = new Gio.Settings({ schema_id: 'org.cinnamon' });
            this._panelIcon.applyPanelIconSize();
            try {
                this._panelZoneSizeId = this._panelSettings.connect('changed::panel-zone-symbolic-icon-sizes', function() {
                    self._panelIcon.applyPanelIconSize();
                });
            } catch (e) { global.logError("QS panelSettings connect: " + e.message); }
        } catch (e) {
            this._panelSettings = null;
        }

        try {
            this.menuManager = new PopupMenu.PopupMenuManager(this);
            this.menu = new Applet.AppletPopupMenu(this, orientation);
            this.menuManager.addMenu(this.menu);
            // 右键菜单挂在 Cinnamon 基类独立的 _menuManager 上（core applet.js
            // 自建），与这里的 menuManager 互不感知：任一侧打开都不会收起另一
            // 侧（电源二级菜单展开时右键面板图标最明显，两菜单同屏）。
            // 两个方向显式互斥。
            try {
                this._ctxMenuOpenId = this._applet_context_menu.connect('open-state-changed', function(menu, open) {
                    if (open && self.menu && self.menu.isOpen) {
                        try { self.menu.close(); } catch (e3) {}
                    }
                });
            } catch (e2) {}
            try {
                this._mainMenuVsCtxId = this.menu.connect('open-state-changed', function(menu, open) {
                    if (open && self._applet_context_menu && self._applet_context_menu.isOpen) {
                        try { self._applet_context_menu.close(); } catch (e3) {}
                    }
                });
            } catch (e2) {}
            // 主题切换重算深浅（另有开菜单重算兜底，见 DEVNOTES）
            try {
                this._menuThemeId = this.menu.connect('open-state-changed', function(m, open) {
                    if (open) {
                        try { self._applyMenuTheme(); } catch (e2) {}
                    } else if (self._iconMode === 'tint' && self._tintSrc) {
                        // 面板 applet 的激活态可能影响 symbolic 前景色；关闭时也要
                        // 重取，否则图标会停在打开菜单时的颜色（Mint-L 为纯白）。
                        try { self._panelIcon.refreshTintedPanelIcon(self._tintSrc); } catch (e2) {}
                    }
                });
            } catch (e2) {}
            // 每次打开菜单顺手刷新可用更新数（15 秒节流），
            // 这样装完更新再开菜单，顶栏按钮的圆点/计数能马上同步
            try {
                this._menuUpdateId = this.menu.connect('open-state-changed', function(m, open) {
                    if (open && self._updateMgr) {
                        try { self._updateMgr.refreshIfStale(15); } catch (e2) {}
                    }
                });
            } catch (e2) {}
            try {
                if (Main.themeManager) {
                    // 延迟 500ms：等新样式表加载完再实测（见 DEVNOTES）
                    this._themeSetId = Main.themeManager.connect('theme-set', function() {
                        Mainloop.timeout_add(500, function() {
                            try { self._applyMenuTheme(); } catch (e3) {}
                            return false;
                        });
                    });
                }
            } catch (e4) {}
            // GTK 控件主题（含 Mint-Y 颜色变体）变化不发 theme-set、不重载 St 主题，
            // 但 St 的 palette 是构造 St.Theme 时从 GTK 快照的 → 菜单文字色停在旧值，
            // 只有重启才会更新。自行监听并补一次 Main.loadTheme()（等于把重启时
            // 发生的事搬进会话内），防抖避免连换多个变体时反复全量重载。
            //
            // 注意：Main.loadTheme() 会创建全新的 St.Theme，但只加载 Cinnamon 主主题的
            // cinnamon.css。Applet 的 stylesheet.css 是 extension.js 在 theme-set 信号
            // 里挂到 St.Theme 上的——theme-set 只在"桌面主题"变化时发，GTK 主题变化
            // 不触发。所以 Main.loadTheme() 后新 St.Theme 里没有 .quick-settings-icon-button、
            // .actioncenter-light 等自定义类定义 → 顶栏按钮样式全灭。
            // 必须在 Main.loadTheme() 之后手动把 stylesheet.css 加载到新 St.Theme 里。
            try {
                this._ifaceSettings = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.interface' });
                this._gtkThemeId = this._ifaceSettings.connect('changed::gtk-theme', function() {
                    if (self._gtkThemeTimer) Mainloop.source_remove(self._gtkThemeTimer);
                    self._gtkThemeTimer = Mainloop.timeout_add(400, function() {
                        self._gtkThemeTimer = 0;
                        try { Main.loadTheme(); } catch (e3) {}
                        // 手动把 applet stylesheet 加载到新 St.Theme（主主题 + 样式表一起上）
                        try {
                            let tctx = St.ThemeContext.get_for_stage(global.stage);
                            let newTheme = tctx.get_theme();
                            let ssPath = self._appletMetadata.path + '/stylesheet.css';
                            if (GLib.file_test(ssPath, GLib.FileTest.EXISTS)) {
                                newTheme.load_stylesheet(ssPath);
                            }
                        } catch (e6) {}
                        try { self._applyMenuTheme(); } catch (e4) {}
                        return false;
                    });
                });
            } catch (e5) {
                this._ifaceSettings = null;
                global.logError("QS gtk-theme watch: " + e5.message);
            }
        } catch (e) {
            global.logError("QS menu: " + e.message + "\n" + e.stack);
            return;
        }

        // 主题扫描与刷新率档位扫描都会重写 settings-schema.json，
        // 串行执行避免两个读-改-写互相覆盖
        let selfOpt = this;
        this._themeOptions.update(function() {
            try {
                if (selfOpt._refreshRate && selfOpt._settings) selfOpt._refreshRate.updateOptions();
            } catch (e) { global.logError("QS refresh options: " + e.message); }
        });

        try {
            this._settings = new Settings.AppletSettings(this, UUID, instanceId);
            this._bindSettings();
            this._watchSettingsFile();
            // 自带 symbolic 图标挂进图标主题搜索路径，之后按名取，系统自动重着色
            try {
                let appletDir = (this._appletMetadata && this._appletMetadata.path)
                    ? this._appletMetadata.path
                    : GLib.get_user_data_dir() + "/cinnamon/applets/" + UUID;
                Gtk.IconTheme.get_default().append_search_path(appletDir + "/icons");
            } catch (e) {
                global.logError("QS icon theme path: " + e.message);
            }
            this._panelIcon.applyPanelIcon();
        } catch (e) {
            global.logError("QS settings: " + e.message);
            this._settings = null;
        }

        this._ignoreClose = false;
        try {
            let origClose = this.menu.close.bind(this.menu);
            this.menu.close = function() {
                if (self._ignoreClose) {
                    return;
                }
                origClose();
            };
        } catch (e) {
            global.logError("QS wrap menu.close: " + e.message);
        }

        this._powerMenuVisible = false;
        this._brightnessVisible = false;
        this._updatingVolume = false;
        this._updatingBrightness = false;

        this._cachedNetwork = { hasWired: false, hasWifi: false, wifiEnabled: false,
            hasWiredDevice: false, wifiDevice: false, wwanDevice: false, wiredIface: '', signal: null };
        this._cachedBluetooth = { powered: false, connected: false };
        this._cachedAirplane = false;
        this._networkQueryInFlight = false;
        this._bluetoothQueryInFlight = false;

        try {
            this._control = new Cvc.MixerControl({ name: 'ActionCenter Volume' });
            let volumeCtrl = new VolumeController(this);
            this._volumeCtrl = volumeCtrl;
            this._controlStateId = this._control.connect('state-changed', function() { volumeCtrl.onControlStateChanged(); });
            this._control.open();
            this._volumeMax = 65536;
        } catch (e) {
            global.logError("QS cvc: " + e.message);
            this._control = null;
        }

        this._displays = [];
        this._brightnessCache = {};
        this._brightnessDebounce = {};
        this._primaryDisplay = null;
        this._primarySlider = null;
        this._brightnessSection = null;
        this._brightnessCtrl = new BrightnessController(this);

        this._toggleMgr = new ToggleManager(this);
        this._sysState = new SystemState(this);
        this._powerMenu = new PowerMenuMod(this);
        // 这三个构造原本是裸的：任一抛错 _init 就停在这里，顶栏/右键/滑块/开关/
        // 轮询/通知中心全部不构建（面板只剩空菜单）。逐个 try，坏一个降级一个。
        try {
            this._themeSwitcher = new ThemeSwitcherMod(this);
        } catch (e) {
            this._themeSwitcher = null;
            global.logError("QS themeSwitcher: " + e.message + "\n" + e.stack);
        }
        // 勿扰模式（gsettings 通知开关）与高刷切换（xrandr）
        try {
            this._focusMode = new FocusModeMod.FocusModeController(this);
        } catch (e) {
            this._focusMode = null;
            global.logError("QS focusMode: " + e.message + "\n" + e.stack);
        }
        try {
            this._refreshRate = new RefreshRateMod.RefreshRateController(this);
        } catch (e) {
            this._refreshRate = null;
            global.logError("QS refreshRate: " + e.message + "\n" + e.stack);
        }
        try {
            this._topBtns = new TopButtonsMod(this);
        } catch (e) {
            this._topBtns = null;
            global.logError("QS topButtons: " + e.message + "\n" + e.stack);
        }
        try {
            this._resMon = new ResourceMonitorMod(this);
        } catch (e) {
            this._resMon = null;
            global.logError("QS resourceMonitor: " + e.message + "\n" + e.stack);
        }
        // 更新管理器按钮的数据层（可用更新数轮询，UI 由 top_buttons 绑定）
        try {
            this._updateMgr = new UpdateManagerMod(this);
        } catch (e) {
            this._updateMgr = null;
            global.logError("QS updateManager: " + e.message + "\n" + e.stack);
        }
        try { if (this._themeSwitcher) this._themeSwitcher.watchSettings(); }
        catch (e) { global.logError("QS theme watch: " + e.message); }
        try { if (this._topBtns) this._topBtns.initNotifications(); } catch (e) { global.logError("QS notif init: " + e.message); }
        try { if (this._topBtns) this._topBtns.initDrives(); } catch (e) { global.logError("QS drives init: " + e.message); }
        try { if (this._topBtns) this._topBtns.initFavorites(); } catch (e) { global.logError("QS fav init: " + e.message); }
        try { if (this._topBtns) this._topBtns.initRecentFiles(); } catch (e) { global.logError("QS recent init: " + e.message); }
        try { this._contextMenu = new ContextMenuMod(this); this._contextMenu.build(); }
        catch (e) { global.logError("QS context menu: " + e.message + "\n" + e.stack); }

        // 构建顺序即菜单从上到下顺序；轮询/MPRIS 放最后，前面的 UI 先出来
        try { this._buildStatusRow(); }  catch (e) { global.logError("QS _buildStatusRow: " + e.message + "\n" + e.stack); }
        try { this._powerMenu.buildPowerMenu(); }  catch (e) { global.logError("QS _buildPowerMenu: " + e.message + "\n" + e.stack); }
        try { this._buildSliders(); }    catch (e) { global.logError("QS _buildSliders: " + e.message + "\n" + e.stack); }
        try { if (this._resMon) this._resMon.build(); } catch (e) { global.logError("QS resMon build: " + e.message + "\n" + e.stack); }
        try { this._toggleMgr.buildToggleGrid(); } catch (e) { global.logError("QS _buildToggleGrid: " + e.message + "\n" + e.stack); }
        try { this._toggleMgr.applyToggleVisibility(); } catch (e) { global.logError("QS applyToggleVisibility: " + e.message); }
        try { this._applyToolAvailability(); } catch (e) { global.logError("QS toolAvailability: " + e.message); }
        // 勿扰模式是持久化状态：开关网格建好后按上次状态重新接管通知显示
        try { if (this._focusMode) this._focusMode.restore(); } catch (e) { global.logError("QS focus restore: " + e.message); }
        try { this._sysState.initPolling(); } catch (e) { global.logError("QS _initStatePolling: " + e.message + "\n" + e.stack); }
        try { this._initMpris(); }      catch (e) { global.logError("QS _initMpris: " + e.message + "\n" + e.stack); }
        try { if (this._topBtns) this._topBtns.buildNotifCenter(); } catch (e) { global.logError("QS buildNotifCenter: " + e.message + "\n" + e.stack); }
        // 先重排（applyOrder 内部 remove+add 会把 actor.visible 重置为 true），
        // 再设显隐 → 保证 visible=false 不被后续步骤冲掉
        try { if (this._menuOrder) this._menuOrder.applyOrder(); } catch (e) { global.logError("QS applyOrder: " + e.message); }
        try { this._applySectionVisibility(); } catch (e) { global.logError("QS sectionVisibility: " + e.message); }
        try { this._applyMenuTheme(); } catch (e) { global.logError("QS _applyMenuTheme: " + e.message); }

        global.log("QS init done");
    },

    _bindSettings: function() {
        if (!this._settings) return;
        // 存 handler id，移除时逐个断开，防止重载累积
        this._settingsIds = this._settingsIds || [];
        let on = function(signal, fn) {
            try { this._settingsIds.push(this._settings.connect(signal, fn)); } catch(e) {}
        }.bind(this);

        on('changed::panel-icon', function() {
            this._panelIcon.applyPanelIcon();
        }.bind(this));
        on('changed::panel-icon-height', function() {
            this._panelIcon.applyPanelIcon();
        }.bind(this));

        // 空 panel-icon = 主题自适应 symbolic 图标，见 panel_icon.js
        // （截图命令 / 自动跟随都按需现读，无需变更回调）
        on('changed::show-player', function() {
            this._applyShowPlayer();
        }.bind(this));

        let toggles = ['performance', 'nightlight', 'darkmode', 'airplane', 'focus', 'refresh'];
        for (let i = 0; i < toggles.length; i++) {
            on('changed::show-toggle-' + toggles[i], function() {
                // rebuildGrid：构建时已按 show-toggle-* 过滤，隐藏开关的按钮根本不会创建；
                // 不能再依赖 applyToggleVisibility() 切 btn.visible
                this._toggleMgr.rebuildGrid();
            }.bind(this));
        }
        // 行式/图标按钮是两套结构，切换样式需重建整个开关版块
        on('changed::toggle-icon-mode', function() {
            this._toggleMgr.rebuildGrid();
        }.bind(this));
        on('changed::toggle-icon-cols', function() {
            this._toggleMgr.rebuildGrid();
        }.bind(this));
        on('changed::toggle-order', function() {
            this._toggleMgr.rebuildGrid();
        }.bind(this));

        on('changed::power-mode', function() {
            this._powerMenu.rebuildPowerMenu();
        }.bind(this));

        // 右键菜单显隐 + 顶部按钮（个数/显隐变更即重建状态行）
        let ctxKeys = ['show-context-sound', 'show-context-mute-output', 'show-context-mute-input',
                       'show-context-network',
                       'show-context-wired', 'show-context-wireless', 'show-context-wwan',
                       'show-context-printer', 'show-context-sink-single',
                       'show-context-notif-settings'];
        for (let i = 0; i < ctxKeys.length; i++) {
            on('changed::' + ctxKeys[i], function() {
                if (this._contextMenu) this._contextMenu.applyVisibility();
            }.bind(this));
        }
        // 顶栏按钮：schema 里所有 show-topbtn-* 都要绑定，漏一个就"设置里改了、
        // 面板没反应、只能重启 Cinnamon"（AppletSettings.setValue 不发信号，
        // 靠文件轮询调 _checkSettings 后走 changed:: 这条链）。
        // has-battery 也要：检测到/失去电池会改变按钮集合。
        let topKeys = ['show-section-topbar', 'submenu-position', 'submenu-max-height',
                       'show-notif-section', 'show-notif-clear',
                       'show-topbtn-battery', 'show-topbtn-spacer',
                       'show-topbtn-removable',
                       'show-topbtn-favorites', 'show-topbtn-screenshot',
                       'show-topbtn-settings',
                       'show-topbtn-lock', 'show-topbtn-power',
                       'show-topbtn-notifications', 'show-topbtn-colorpicker',
                       'has-battery',
                       'custom-buttons', 'topbar-order'];
        for (let i = 0; i < topKeys.length; i++) {
            on('changed::' + topKeys[i], function() {
                if (this._topBtns) this._topBtns.rebuild();
            }.bind(this));
        }
        // 兜底：schema 里以后新增的 show-topbtn-* 自动补上绑定，
        // 免得又出现"设置里勾了、面板没反应、只能重启"这种漏绑。
        try {
            let dir = (this._appletMetadata && this._appletMetadata.path)
                ? this._appletMetadata.path
                : GLib.get_user_data_dir() + "/cinnamon/applets/" + UUID;
            let f = Gio.file_new_for_path(dir + '/settings-schema.json');
            let [ok, data] = f.load_contents(null);
            if (ok && data) {
                let ByteArray = imports.byteArray;
                let schema = JSON.parse(ByteArray.toString(data));
                // 本项目的 settings-schema.json 是**扁平**结构（键直接挂在根对象，
                // 没有 keys 子对象），按 schema.keys 取会永远是空 → 兜底形同虚设。
                let keys = (schema && schema.keys) ? Object.keys(schema.keys)
                        : Object.keys(schema || {}).filter(function(k) {
                            return ['layout', 'version', 'uuid', 'name',
                                    'description', 'type'].indexOf(k) === -1;
                        });
                for (let i = 0; i < keys.length; i++) {
                    let k = keys[i];
                    if (k.indexOf('show-topbtn-') !== 0) continue;
                    if (topKeys.indexOf(k) !== -1) continue;
                    topKeys.push(k);
                    on('changed::' + k, function() {
                        if (this._topBtns) this._topBtns.rebuild();
                    }.bind(this));
                }
            }
        } catch (e) {
            global.logError("QS topbar keys scan: " + e.message);
        }
        // 版块显隐：滑块/开关整组只切 actor 可见（内容不动）；顶栏走 rebuild（连带关机菜单）
        let sectionKeys = ['show-section-sliders', 'show-brightness', 'show-volume',
                           'slider-background',
                           'show-section-toggles', 'show-section-resource',
                           'res-cpu', 'res-ram', 'res-disk', 'res-gpu', 'res-net', 'res-sep', 'res-uptime'];
        for (let i = 0; i < sectionKeys.length; i++) {
            on('changed::' + sectionKeys[i], function() {
                this._applySectionVisibility();
                // resource 子版块开关（CPU/RAM/Disk/Net/Uptime）联动刷新
                if (this._resMon) {
                    try { this._resMon._applySubVisibility(); } catch (e) {}
                }
            }.bind(this));
        }
        // 版块排序：只搬 actor 顺序，内容不动
        let orderKeys = ['order-topbar', 'order-player', 'order-sliders', 'order-resource', 'order-toggles', 'order-notif'];
        for (let i = 0; i < orderKeys.length; i++) {
            on('changed::' + orderKeys[i], function() {
                if (this._menuOrder) this._menuOrder.applyOrder();
            }.bind(this));
        }
        // 顶栏按钮/通知中心：不能同时开启，但可以都不启用。
        // 用户打开一端，另一端强制关闭；关闭一端时不动另一端。
        // 注意程序 setValue 不发射 changed（只有设置界面改动才发射），所以这里直接写对端，
        // 不会循环触发；rebuild 里的归一化兜底外部直接改配置的漂移。
        let syncNotifMode = function(changedKey) {
            try {
                if (changedKey === 'show-topbtn-notifications') {
                    if (this._settings.getValue('show-topbtn-notifications')) {
                        this._settings.setValue('show-notif-section', false);
                    }
                } else {
                    if (this._settings.getValue('show-notif-section')) {
                        this._settings.setValue('show-topbtn-notifications', false);
                    }
                }
            } catch (e) {}
            if (this._topBtns) this._topBtns.rebuild();
        }.bind(this);
        this._syncNotifMode = syncNotifMode;
        on('changed::show-topbtn-notifications', function() {
            syncNotifMode('show-topbtn-notifications');
        }.bind(this));
        on('changed::show-notif-section', function() {
            syncNotifMode('show-notif-section');
        }.bind(this));
    },

    // 配置文件外部写入兜底：xlet-settings 经 dbus 的推送在 Cinnamon 重启后可能永久断连
    // （届时小组件写入只落盘，applet 收不到 changed）。有变就走官方 _checkSettings
    // 做 diff+发射；原生推送正常时二次调用无变化，天然幂等。
    // 判变直接比**文件内容**（十几 KB，2 秒一次可忽略）：之前比 mtime 的
    // tv_sec + size，同一秒内写入且总长不变的改动（例如仅交换等长 token）
    // 会完全漏检，表现为"设置改了面板不动、重启才好"。
    _watchSettingsFile: function() {
        let self = this;
        let cfgPaths = [];
        try {
            cfgPaths.push(GLib.build_filenamev(
                [GLib.get_user_config_dir(), "cinnamon", "spices", UUID, UUID + ".json"]));
            cfgPaths.push(GLib.get_home_dir() + "/.cinnamon/configs/" + UUID + "/" + UUID + ".json");
        } catch (e) {
            return;
        }
        let sigOf = function() {
            try {
                for (let i = 0; i < cfgPaths.length; i++) {
                    let f = Gio.file_new_for_path(cfgPaths[i]);
                    if (!f.query_exists(null)) continue;
                    let [ok, data] = f.load_contents(null);
                    if (!ok || !data) continue;
                    return cfgPaths[i] + ":" + imports.byteArray.toString(data);
                }
            } catch (e) {}
            return "";
        };
        let lastSig = sigOf();
        if (this._settingsWatchId) {
            try { Mainloop.source_remove(this._settingsWatchId); } catch (e) {}
        }
        this._settingsWatchId = 0;
        try {
            this._settingsWatchId = Mainloop.timeout_add_seconds(2, function() {
                try {
                    if (!self._settings) return true;
                    let sig = sigOf();
                    if (sig && sig !== lastSig) {
                        lastSig = sig;
                        // 官方 diff+发射入口（dbus remoteUpdate 调的也是它）
                        self._settings._checkSettings();
                    }
                } catch (e) {}
                return true;
            });
        } catch (e) {}
    },

    _applyShowPlayer: function() {
        if (!this._settings) return;
        let show = this._settings.getValue('show-player');
        if (this._mprisController) {
            if (show) {
                // poll 定时器已在跑就别再 init（否则泄漏叠加）；停了才重建
                if (!this._mprisController._pollId) {
                    this._mprisController.init();
                }
                this._mprisController.updateUI();
            } else {
                this._mprisController.destroy();
                // 数组也清掉：重开时 updateUI 先按空画，poll 回来再填，不闪旧信息
                this._mprisController._players = [];
                if (this._mprisController._playerWrapper) {
                    try {
                        if (this._mprisController._playerWrapper.actor.get_parent()) {
                            this._mprisController._playerWrapper.actor.get_parent().remove_child(this._mprisController._playerWrapper.actor);
                        }
                    } catch(e) {}
                    this._mprisController._playerWrapper = null;
                }
                if (this._mprisController._chooserWrapper) {
                    try {
                        if (this._mprisController._chooserWrapper.actor.get_parent()) {
                            this._mprisController._chooserWrapper.actor.get_parent().remove_child(this._mprisController._chooserWrapper.actor);
                        }
                    } catch(e) {}
                    this._mprisController._chooserWrapper = null;
                }
            }
        }
        // 播放器显隐/重建后按版块排序归位
        try { if (this._menuOrder) this._menuOrder.applyOrder(); } catch (e) {}
    },

    // 版块显隐：滑块组（音量+亮度行）与开关网格只切 actor 可见；
    // 顶栏/播放器/通知走各自重建路径（不断信号与状态）
    _applySectionVisibility: function() {
        let get = function(k, d) {
            try {
                if (this._settings) return !!this._settings.getValue(k);
            } catch (e) {}
            return d;
        }.bind(this);
        let sliders = get('show-section-sliders', true);
        if (this._volumeItem) {
            try { this._volumeItem.actor.visible = sliders && get('show-volume', true); } catch (e) {}
        }
        if (this._briItem) {
            try { this._briItem.actor.visible = sliders && get('show-brightness', true); } catch (e) {}
        }
        let toggles = get('show-section-toggles', true);
        if (this._toggleItem) {
            try { this._toggleItem.actor.visible = toggles; } catch (e) {}
        }
        let resource = get('show-section-resource', false);
        if (this._resMon && this._resMon._menuItem) {
            try { this._resMon._menuItem.actor.visible = resource; } catch (e) {}
        }
        if (this._resMon && !resource) {
            try { this._resMon._stopPolling(); } catch (e) {}
        } else if (this._resMon && resource && this.menu && this.menu.isOpen) {
            try { this._resMon._startPolling(); } catch (e) {}
        }
        // resource 子版块的开关（usage/uptime）
        if (this._resMon) {
            try { this._resMon._applySubVisibility(); } catch (e) {}
        }
        this._applySliderAppearance();
    },

    // 滑块外观：关闭「显示滑块背景」后去掉背景高亮与上下 padding，
    // 两行滑块紧凑排列。音量/亮度共用，任一处设置变更即时生效
    _applySliderAppearance: function() {
        let bg = true;
        try {
            if (this._settings) bg = this._settings.getValue('slider-background') !== false;
        } catch (e) {}
        let pairs = [[this._volSliderBox, this._volumeItem],
                     [this._briSliderBox, this._briItem]];
        for (let i = 0; i < pairs.length; i++) {
            let box = pairs[i][0], item = pairs[i][1];
            if (!box) continue;
            try {
                if (bg) {
                    box.add_style_class_name('ac-box');
                    box.set_style('spacing: 10px; padding: 6px 10px;');
                } else {
                    box.remove_style_class_name('ac-box');
                    // 只压上下 padding，左右留 10px 让滑块不贴菜单边缘
                    box.set_style('spacing: 10px; padding: 0 10px;');
                }
            } catch (e2) {}
            try {
                if (item && item.actor) {
                    // 紧凑时压掉菜单项的上下 margin（样式表 .ac-slider-compact）
                    if (bg) item.actor.remove_style_class_name('ac-slider-compact');
                    else item.actor.add_style_class_name('ac-slider-compact');
                }
            } catch (e3) {}
        }
    },

    _startIgnoreClose: function() {
        this._ignoreClose = true;
        let self = this;
        Mainloop.timeout_add(IGNORE_CLOSE_MS, function() {
            self._ignoreClose = false;
            return false;
        });
    },

    // 动画总开关（设置 → 基础 → 平滑菜单）：读不到设置时默认开
    _smoothOn: function() {
        try { return !this._settings || this._settings.getValue('smooth-animation'); }
        catch(e) { return true; }
    },

    // 二级菜单展开方向：'above' = 在按钮行上方展开（底部面板用）。
    // 供 submenu_kit 判断插入位置、menu_order 判断归位顺序、本文件判动画方向
    _submenuAbove: function() {
        try {
            return String(this._settings.getValue('submenu-position')) === 'above';
        } catch (e) {
            return false;
        }
    },

    // 二级菜单展开/收起动画：淡入 + 下滑（只碰 opacity/translation，见 DEVNOTES）
    _animateSubmenu: function(box, show) {
        if (!box) return;
        // 'above' 模式下二级菜单从上方滑入（与视觉方向一致）；
        // 亮度/播放器二级没有该标记，保持原来的下滑
        let dy = 6;
        try { if (box._acAbove) dy = -6; } catch (e) {}
        if (!this._smoothOn()) {
            try { show ? box.show() : box.hide(); } catch(e2) {}
            return;
        }
        try {
            box.remove_all_transitions();
            if (show) {
                box.show();
                box.opacity = 0;
                box.translation_y = dy;
                box.ease({
                    opacity: 255, translation_y: 0,
                    duration: 250, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: function() {
                        box.opacity = 255;
                        box.translation_y = 0;
                    }
                });
            } else {
                if (!box.visible) return;
                box.ease({
                    opacity: 0,
                    duration: 180, mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    onComplete: function() {
                        box.hide();
                        box.opacity = 255;
                        box.translation_y = 0;
                    }
                });
            }
        } catch (e) {
            // 动画失败就退回直接显隐（并复位透明度，防止半隐身）
            try { box.opacity = 255; box.translation_y = 0; show ? box.show() : box.hide(); } catch(e2) {}
        }
    },

    // 菜单跟主题：实测菜单 actor 渲染色算亮度（深浅类见 DEVNOTES）
    _applyMenuTheme: function() {
        // 主题可能刚被换掉，滑块配色兜底重新判定
        this._sliderColorsCache = null;
        try {
            if (!this.menu || !this.menu.actor || this.menu.actor.is_finalized()) return;
            let light = null;
            try {
                let c = this.menu.actor.get_theme_node().get_color('color');
                let lum = (2126 * c.red + 7152 * c.green + 722 * c.blue) / 10000 / 255;
                light = Math.abs(1 - lum) > 0.5;
            } catch (e) { light = null; }
            if (light === null) {
                // 实测失败才回退到名启发式
                light = !(this._themeSwitcher && this._themeSwitcher._isDarkNow());
            }
            if (light) {
                if (!this.menu.actor.has_style_class_name('actioncenter-light')) {
                    this.menu.actor.add_style_class_name('actioncenter-light');
                }
            } else {
                this.menu.actor.remove_style_class_name('actioncenter-light');
            }
            // 面板图标跟随（状态位仍放 applet 上，干活的是 panel_icon 模块）
            // tint 不以深浅翻转为刷新条件：同明度换色变体（如 Aqua→Teal）ink
            // 也会变，以前此时被跳过导致图标卡旧色；refreshTintedPanelIcon
            // 内部按 ink+mtime+高度 去重，无变化时近乎零成本
            let lightChanged = (this._menuLight === undefined || this._menuLight !== light);
            this._menuLight = light;
            try {
                if (this._iconMode === 'tint' && this._tintSrc) {
                    this._panelIcon.refreshTintedPanelIcon(this._tintSrc);
                } else if (lightChanged && this._iconMode !== 'tint') {
                    this._applet_icon = null;
                    this._panelIcon.applyPanelIcon();
                }
            } catch (e3) {}
            // 主题变了强调色也要重取，已激活的开关重刷背景
            //（面板图标已是 symbolic，系统自动重着色，无需处理）
            this._accentCache = null;
            if (this._toggleMgr) {
                try { this._toggleMgr.refreshActiveBg(); } catch (e2) {}
            }
            try { this._refreshSliderFallback(); } catch (e5) {}
        } catch (e) {}
    },

    // 主题强调色：实测标准选中类底色，读不到回退 #3584e4（见 DEVNOTES）
    _accentColor: function() {
        if (this._accentCache) return this._accentCache;
        let color = '#3584e4';
        // 主题缺颜色时整套走保底配色：强调色也固定用保底蓝，避免主题绿
        // 与保底滑块蓝混在一起（见 _themeColorsComplete）
        if (!this._themeColorsComplete()) {
            this._accentCache = color;
            return color;
        }
        let targets = [
            ['calendar-today', 'selected'],
            ['toggle-switch', 'checked']
        ];
        try {
            for (let i = 0; i < targets.length; i++) {
                let tmp = null;
                try {
                    tmp = new St.Label({ text: 'x', style_class: targets[i][0] });
                    tmp.add_style_pseudo_class(targets[i][1]);
                    Main.uiGroup.add_child(tmp);
                    let bg = tmp.get_theme_node().get_background_color();
                    if (bg && bg.alpha > 100) {
                        color = 'rgba(' + bg.red + ',' + bg.green + ',' + bg.blue + ',' + (bg.alpha / 255).toFixed(3) + ')';
                        Main.uiGroup.remove_child(tmp);
                        try { tmp.destroy(); } catch (e2) {}
                        tmp = null;
                        break;
                    }
                } catch (e3) {}
                try {
                    if (tmp) {
                        Main.uiGroup.remove_child(tmp);
                        tmp.destroy();
                    }
                } catch (e4) {}
            }
        } catch (e) {}
        this._accentCache = color;
        return color;
    },

    // 探测主题是否给工具菜单配齐了所需颜色（临时节点，不依赖滑块上屏）。
    // 导轨色与已选段色两项齐全才算齐全；缺任一项则整套改挂 .ac-slider-fallback，
    // 强调色也退回保底蓝，不做主题色与保底色混搭。
    // Mint-X 等只在 .popup-slider-menu-item 下定义颜色，通用选择器取不到 → false
    _themeColorsComplete: function() {
        if (this._sliderColorsCache !== undefined && this._sliderColorsCache !== null) {
            return this._sliderColorsCache;
        }
        let has = false;
        let tmp = null;
        try {
            tmp = new St.Widget({ style_class: 'slider' });
            Main.uiGroup.add_child(tmp);
            let node = tmp.get_theme_node();
            // get_color 在属性缺失时返回全透明色（alpha 0）
            let t = node.get_color('-slider-background-color');
            let a = node.get_color('-slider-active-background-color');
            has = !!(t && t.alpha > 0 && a && a.alpha > 0);
        } catch (e) { has = false; }
        try { if (tmp) { Main.uiGroup.remove_child(tmp); tmp.destroy(); } } catch (e2) {}
        this._sliderColorsCache = has;
        return has;
    },

    // 单个滑块：主题缺任一项颜色时整套挂兜底类（滑块创建时即时调用）
    _markSliderFallback: function(slider) {
        let actor = slider && (slider.actor || slider);
        if (!actor || !actor.add_style_class_name) return;
        try {
            if (this._themeColorsComplete()) actor.remove_style_class_name('ac-slider-fallback');
            else actor.add_style_class_name('ac-slider-fallback');
        } catch (e) {}
    },

    // 菜单主题应用后重判一次（切换 Cinnamon 主题时纠正已存在的滑块）
    _refreshSliderFallback: function() {
        let list = [];
        if (this._volumeSlider) list.push(this._volumeSlider);
        if (this._primarySlider) list.push(this._primarySlider);
        if (this._displays) {
            for (let i = 0; i < this._displays.length; i++) {
                let s = this._displays[i] && this._displays[i].slider;
                if (s) list.push(s);
            }
        }
        let seeker = this._mprisController && this._mprisController._seeker;
        if (seeker) list.push(seeker);
        for (let j = 0; j < list.length; j++) this._markSliderFallback(list[j]);
    },

    _wrapCentered: function(child) {
        let bin = new St.Bin({
            x_expand: true,
            x_fill: false,
            x_align: Clutter.ActorAlign.CENTER
        });
        bin.set_child(child);
        return bin;
    },

    // 浮层统一登记：先剪掉已经销毁的条目，再 push。
    // 原来三处直接 push，而状态行每次 rebuild 都重新 push 一批 tooltip，
    // 数组只在下 applet 时清空 → 长会话 + 频繁改设置就无界增长。
    _registerFloating: function(actor) {
        if (!actor) return;
        if (!this._floatingTips) this._floatingTips = [];
        // 用显式的 _qsDead 标记判断"我们自己销毁掉了"，不能用 get_stage()：
        // 这些提示条默认 visible:false，未映射时 get_stage() 返回 null，
        // 会把活着的条目也一起剪掉。
        let alive = [];
        for (let i = 0; i < this._floatingTips.length; i++) {
            let a = this._floatingTips[i];
            if (a === actor || a._qsDead) continue;
            alive.push(a);
        }
        alive.push(actor);
        this._floatingTips = alive;
    },

    // 销毁浮层前先标记，下一次登记时就会被剪掉（否则长会话无界增长）
    _markFloatingDead: function(actor) {
        try { if (actor) actor._qsDead = true; } catch (e) {}
    },

    _addSliderTooltip: function(slider, suffix) {
        let tooltip = new St.Label({
            style: 'padding: 2px 8px; border-radius: 4px; background-color: rgba(0,0,0,0.8); color: #fff; font-size: 12px;',
            visible: false
        });
        Main.uiGroup.add_child(tooltip);
        // 登记，移除时统一销毁，防止 Main.uiGroup 上的幽灵 actor
        this._registerFloating(tooltip);

        let updateTooltip = function(s, v) {
            let pct = Math.round(v * 100);
            tooltip.set_text(pct + suffix);
            let sliderWidth = slider.actor.get_width();
            let x = Math.round(v * sliderWidth) - 20;
            let [sx, sy] = slider.actor.get_transformed_position();
            tooltip.set_position(sx + x, sy - 30);
        };

        slider.connect('drag-begin', function() { tooltip.show(); updateTooltip(slider, slider._value); });
        slider.connect('value-changed', updateTooltip);
        slider.connect('drag-end', function() { tooltip.hide(); });
    },

    // 图标按钮的悬停提示（音量/亮度滑块左侧图标用）。
    // text 传字符串或函数——传函数时在每次 hover 时取当前状态文案
    // （如静音/取消静音、展开/收起）。浮层挂 Main.uiGroup 并登记，
    // applet 卸载时统一销毁；菜单收起时也要藏掉，否则会留在屏幕上。
    _attachHoverTip: function(btn, text) {
        if (!btn || !text) return;
        // 同一按钮重复挂会叠加浮层与 menu 信号，加个一次性标记
        if (btn._qsHoverTip) return;
        btn._qsHoverTip = true;
        let tip = new St.Label({
            style: 'padding: 2px 8px; border-radius: 4px; background-color: rgba(0,0,0,0.8); color: #fff; font-size: 12px;',
            text: '', visible: false
        });
        Main.uiGroup.add_child(tip);
        this._registerFloating(tip);
        if (!this._hoverTips) this._hoverTips = [];
        this._hoverTips.push(tip);

        btn.connect('enter-event', function() {
            let label = (typeof text === 'function') ? text() : text;
            if (!label) return;
            tip.set_text(label);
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
            // 贴近屏幕底部时改到按钮上方，避免提示被裁掉
            let mon = Main.layoutManager.primaryMonitor;
            if (mon && y + th > mon.y + mon.height) y = by - th - 4;
            if (mon) x = Math.max(mon.x + 4, Math.min(x, mon.x + mon.width - tw - 4));
            tip.set_position(x, y);
            tip.show();
        });
        btn.connect('leave-event', function() { tip.hide(); });
        // 菜单收起时鼠标可能没触发 leave-event，统一兜底隐藏
        try {
            this.menu.connect('open-state-changed', function(menu, open) {
                if (!open) tip.hide();
            });
        } catch (e) {}
    },

    // 10 秒超时：子进程挂死时强制回调空串，避免 _networkQueryInFlight 等标志永久卡死
    _runCmd: function(argv, callback, timeoutMs) {
        let done = false;
        let timerId = 0;
        let proc = null;
        let finish = function(stdout) {
            if (done) return;
            done = true;
            if (timerId) { Mainloop.source_remove(timerId); timerId = 0; }
            callback(stdout);
        };
        timerId = Mainloop.timeout_add(timeoutMs || 10000, function() {
            timerId = 0;
            try { if (proc) proc.force_exit(); } catch(e) {}
            global.logError("QS _runCmd timeout: " + argv.join(' '));
            finish('');
            return false;
        });
        try {
            proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
            proc.communicate_utf8_async(null, null, function(p, res) {
                if (timerId) { Mainloop.source_remove(timerId); timerId = 0; }
                let stdout = '';
                try {
                    let [, out] = p.communicate_utf8_finish(res);
                    stdout = out || '';
                } catch (e) {
                    global.logError("QS _runCmd finish: " + e.message);
                }
                finish(stdout);
            });
        } catch (e) {
            if (timerId) { Mainloop.source_remove(timerId); timerId = 0; }
            global.logError("QS _runCmd spawn: " + e.message);
            finish('');
        }
    },

    _spawnDetached: function(argv) {
        try {
            let parts = [];
            for (let i = 0; i < argv.length; i++) {
                let a = String(argv[i]).replace(/'/g, "'\\''");
                parts.push("'" + a + "'");
            }
            let cmd = parts.join(' ') + ' >/dev/null 2>&1 < /dev/null &';
            // 不直接用 Util.spawn：sh 瞬间退出，无人 reap 会漏僵尸；
            // 这里拿 pid 配 child_watch + close（截图那处同款修法）
            let [ok, pid] = GLib.spawn_async(null, ['sh', '-c', cmd], null,
                GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD, null);
            if (ok) {
                try {
                    GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, function(p, status) {
                        try { GLib.spawn_close_pid(pid); } catch (e2) {}
                        return false;
                    });
                } catch (e3) {}
            }
            return true;
        } catch (e) {
            global.logError("QS _spawnDetached: " + e.message);
            return false;
        }
    },

    // 状态行（含电池 + 顶部按钮）实现见 top_buttons.js，这里只做转发
    _buildStatusRow: function() {
        if (this._topBtns) this._topBtns.buildStatusRow();
    },

    // 缺失的外部命令：初始化普查一次，缺谁禁谁（tooltip 写原因），
    // 别等用户点了才静默失败。截图命令用户可配，不管。
    _applyToolAvailability: function() {
        // platform.has：PATH + sbin 目录回退（powerprofilesctl 等在部分发行版不在用户 PATH）
        let self = this;
        let has = function(prog) { return self._platform.has(prog); };
        this._hasPpTool = has('powerprofilesctl');
        this._hasBtTool = has('bluetoothctl');
        this._hasBlueman = has('blueman-manager');
        this._hasPrinterTool = has('system-config-printer');
        this._hasRfkill = has('rfkill');
        // nmcli 是网络行的硬依赖，缺失时整行降级（原来不查，点了无声失败）
        this._hasNmcli = has('nmcli');
        // 亮度链路预检：brightnessctl 是内屏 CSD 故障后的唯一兜底，ddcutil 独占外屏。
        // 消费方一律用 === false 判定（未知/未跑时不误杀），缺失即跳过对应分支
        this._hasBrtCtl = has('brightnessctl');
        this._hasDdc = has('ddcutil');
        if (!this._hasPpTool && this._toggleMgr) {
            try { this._toggleMgr.setRowEnabled('performance', false, _("No tool")); } catch (e) {}
        }
        if (!this._hasRfkill && this._toggleMgr) {
            try { this._toggleMgr.setRowEnabled('airplane', false, _("No tool")); } catch (e) {}
        }
    },

    _buildSliders: function() {
        let self = this;

        // Volume
        let volItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        volItem.actor.add_style_class_name('quick-settings-slider-item');

        let volBox = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            style: 'spacing: 10px; padding: 6px 10px;'
        });
        volBox.set_width(MENU_CONTENT_WIDTH);
        volBox.add_style_class_name('ac-box');

        this._volumeIcon = new St.Icon({
            icon_name: "audio-volume-medium-symbolic",
            icon_size: 16, style_class: 'ac-icon'
        });
        this._volumeIconBtn = new St.Button({
            style_class: 'quick-settings-icon-inline-btn',
            reactive: true, can_focus: true
        });
        this._volumeIconBtn.set_child(this._volumeIcon);
        this._volumeIconBtn.connect('clicked', function() { self._volumeCtrl.toggleMute(); });
        // 悬停提示随静音状态切换文案：静音时点它是"取消静音"
        this._attachHoverTip(this._volumeIconBtn, function() {
            let muted = false;
            try { muted = self._output && self._output.is_muted; } catch (e) {}
            return muted ? _("Unmute") : _("Mute");
        });
        volBox.add_child(this._volumeIconBtn);

        this._volumeSlider = new Slider.Slider(0.5);
        this._volumeSlider.actor.x_expand = true;
        volBox.add_child(this._volumeSlider.actor);
        this._markSliderFallback(this._volumeSlider);

        volItem.addActor(volBox, { span: -1, expand: true });
        this._menuOrder.insertOrdered('volume', volItem);
        this._volumeItem = volItem;
        this._volSliderBox = volBox;
        this._applySliderAppearance();
        this._volumeSlider.connect('value-changed', function(s, v) { self._volumeCtrl.onVolumeChanged(v); });
        this._addSliderTooltip(this._volumeSlider, '%');

        // 无默认输出（Cvc 不可用 / 无声卡 / PipeWire 未起）：整行藏掉。
        // 原来只是回调里静默 return，用户看到一个拖了没反应的死滑块。
        // Cvc 的默认输出是异步就绪的，所以延后一拍再判。
        Mainloop.timeout_add(600, function() {
            try {
                let out = self._control ? self._control.get_default_sink() : null;
                if (out || self._control &&
                    self._control.get_state() === Cvc.MixerControlState.READY) {
                    return false;
                }
                // 行藏掉即可：滑块不可见，hover 提示也就不会再触发
                if (self._volumeItem) self._volumeItem.actor.visible = false;
            } catch (e) {}
            return false;
        });

        // 亮度探测真异步（ddcutil 慢，同步会冻结整个面板）+ 会话级缓存，
        // 探测结果到了再插行
        try {
            self._brightnessCtrl.detectAllDisplaysAsync(function(displays) {
                try {
                    if (!displays || displays.length === 0) {
                        global.log("QS _buildSliders: no displays usable, skipping");
                        return;
                    }
                    self._displays = displays;
                    self._brightnessCtrl.buildBrightnessUI(displays);
                } catch (e) {
                    global.logError("QS buildBrightnessUI: " + e.message + "\n" + e.stack);
                }
            });
        } catch (e) {
            global.logError("QS detectAllDisplays: " + e.message);
        }
    },

    _initMpris: function() {
        this._mprisController = new MprisController(this);
        // 启动期就按 show-player 初值决定要不要起 daemon：原来无条件 init()，
        // 关掉播放器的用户照样常驻一个 python3 + D-Bus 流量；而且播放器一旦出现，
        // updateUI 照样把 UI 插进菜单（该设置只在 changed 回调里生效）。
        this._applyShowPlayer();
    },

    onNetworkClick: function() {
        if (this._hasNmcli === false) return;
        let enabled = this._cachedNetwork.wifiEnabled;
        GLib.spawn_command_line_async('nmcli radio wifi ' + (enabled ? 'off' : 'on'));
        this._cachedNetwork.wifiEnabled = !enabled;
        if (enabled) {
            // 正在关闭：立刻清除陈旧的 wifi 连接状态，UI 马上给出"已关闭"反馈
            //（有线连接不受影响，仍正常显示）
            this._cachedNetwork.hasWifi = false;
        }
        this._sysState.applyNetworkButtonUI();
        let self = this;
        // 延时重查一次：等 NM 状态落定后校准（点击时已做乐观更新）
        Mainloop.timeout_add(2000, function() {
            self._sysState.queryNetworkAsync(function() { self._sysState.applyNetworkButtonUI(); });
            return false;
        });
    },

    onBluetoothClick: function() {
        let powered = this._cachedBluetooth.powered;
        let self = this;
        if (powered) {
            GLib.spawn_command_line_async('bluetoothctl power off');
            this._cachedBluetooth.powered = false;
            this._cachedBluetooth.connected = false;
            this._sysState.applyBluetoothButtonUI();
            // 蓝牙协议栈反应慢：关 1 秒、开 3 秒后再重查校准（点击时已做乐观更新）
            Mainloop.timeout_add(1000, function() {
                self._sysState.queryBluetoothAsync(function() { self._sysState.applyBluetoothButtonUI(); });
                return false;
            });
        } else {
            // 先解 rfkill 再开电：经 _runCmd 串行，不拼 shell 字符串
            this._runCmd(['rfkill', 'unblock', 'bluetooth'], function() {
                self._spawnDetached(['bluetoothctl', 'power', 'on']);
            });
            this._cachedBluetooth.powered = true;
            this._cachedBluetooth.connected = false;
            this._sysState.applyBluetoothButtonUI();
            Mainloop.timeout_add(3000, function() {
                self._sysState.queryBluetoothAsync(function() { self._sysState.applyBluetoothButtonUI(); });
                return false;
            });
        }
    },

    openWifiSettings: function() {
        this._ignoreClose = false;
        this.menu.close();
        let self = this;
        Mainloop.timeout_add(300, function() {
            // 打开网络设置面板，可选择连接哪个网络
            self._spawnDetached(['cinnamon-settings', 'network']);
            return false;
        });
    },

    openBluetoothSettings: function() {
        this._ignoreClose = false;
        // blueman 没装就没辙（cinnamon-settings 没有蓝牙模块），静默跳过并记日志
        if (this._hasBlueman === false) {
            global.log("QS bluetooth settings: blueman-manager not installed");
            return;
        }
        this.menu.close();
        let self = this;
        Mainloop.timeout_add(300, function() {
            self._spawnDetached(['blueman-manager']);
            return false;
        });
    },

    _takeScreenshot: function() {
        this._ignoreClose = false;
        let cmd = 'gnome-screenshot';
        if (this._settings) cmd = this._settings.getValue('screenshot-command') || cmd;
        try {
            let [ok, argv] = GLib.shell_parse_argv(cmd);
            if (ok && argv.length > 0) {
                let [started, pid] = GLib.spawn_async(null, argv, null,
                    GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD, null);
                // DO_NOT_REAP_CHILD 必须配 child_watch，否则每次截图漏一个僵尸进程
                if (started) {
                    try {
                        // 回调里必须 spawn_close_pid 释放 pid 句柄（GLib 语义：
                        // 不 reap 的 child 由我们负责收尾），否则真句柄泄漏
                        GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, function(cpPid) {
                            try { GLib.spawn_close_pid(cpPid); } catch (e3) {}
                            return false;
                        });
                    } catch (e2) {}
                }
            }
        } catch (e) {
            global.logError("QS screenshot: " + e.message);
        }
        this.menu.close();
    },

    // 资源监控 Python GTK 独立窗口：由 resource_monitor 标题行按钮触发。
    // 完全复用 top_buttons 顶栏按钮模式：同步 close + 同步 spawnDetached
    // （spawnDetached 内部是 GLib.spawn_async，不阻塞主线程）。
    // 必须先设 _ignoreClose = false（menu.close 的包装逻辑依赖它）。
    _openResourceWindow: function() {
        let script = null, python = null;
        try {
            let dir = (this._appletMetadata && this._appletMetadata.path)
                ? this._appletMetadata.path
                : GLib.get_user_data_dir() + "/cinnamon/applets/ActionCenter@yoo";
            script = dir + '/scripts/res_monitor_window.py';
        } catch (e) { script = 'scripts/res_monitor_window.py'; }
        try { python = GLib.find_program_in_path('python3'); } catch (e) {}
        if (!python) python = '/usr/bin/python3';
        this._ignoreClose = false;
        this.menu.close();
        try { this._spawnDetached([python, script]); } catch (e) {}
    },

    _openSettings: function() {
        this._ignoreClose = false;
        // 主题扫描异步做，扫完再开设置窗口（原来是 spawn_sync，慢盘上会冻结面板）。
        // 回调里 this 丢失，必须捕获 self（原来裸引用 applet → ReferenceError，
        // 设置按钮点了没反应）。
        try {
            let self = this;
            this._themeOptions.update(function() {
                self._spawnDetached(['cinnamon-settings']);
                try { self.menu.close(); } catch (e) {}
            });
        } catch(e) {
            global.logError("QS open settings: " + e.message);
            this._spawnDetached(['cinnamon-settings']);
            this.menu.close();
        }
    },
    _lockScreen: function() {
        this._ignoreClose = false;
        this._spawnDetached(['cinnamon-screensaver-command', '--lock']);
        this.menu.close();
    },

    on_applet_added_to_panel: function() {
        // 此时 actor 已挂到 panel 上，才能定位所在区域 → 重算默认图标尺寸
        try { this._panelIcon.applyPanelIcon(); } catch(e) {}
    },

    on_panel_height_changed: function() {
        this._panelIcon.applyPanelIcon();
    },

    // 右键→配置：唯一的主题刷新入口。先同步扫推 schema，再调父类打开对话框。
    // 面板右键菜单是 Cinnamon 拼的"配置…"项，点它必经这里，不存在收不到通知的问题。
    configureApplet: function(tab) {
        if (typeof tab !== "number") tab = 0;
        let self = this;
        // 主题扫描异步（update 内部按需扫），父类紧接着开对话框；
        // 首开可能还是上次的列表，齿轮按钮那条路才是"扫完再开"的干净路径。
        try {
            this._themeOptions.update(function() {
                try { if (self._refreshRate) self._refreshRate.updateOptions(); } catch (e) {}
            });
        } catch (e) {
            global.logError("QS configure themes: " + e.message);
        }
        try {
            Applet.Applet.prototype.configureApplet.call(this, tab);
        } catch (e2) {
            global.logError("QS configure open: " + e2.message);
        }
    },

    on_applet_clicked: function() {
        this._ignoreClose = false;
        // 所有二级菜单收起（含关机/亮度/通知/磁盘/收藏）
        if (this._topBtns) {
            try { this._topBtns.hideAllSubmenus(); } catch (e) {}
            // 通知中心归位（后建的播放器等异步项可能把它顶离两端）+ 刷新内容/时间
            try { this._topBtns.buildNotifCenter(); } catch (e) {}
            // 版块排序归位（异步插入可能打乱顺序，只搬 actor 不动内容）
            try { if (this._menuOrder) this._menuOrder.applyOrder(); } catch (e) {}
        } else {
            if (this._powerSection && this._powerMenuVisible) {
                this._powerMenuVisible = false;
                this._powerSection.actor.hide();
            }
            if (this._brightnessSection && this._brightnessVisible) {
                this._brightnessVisible = false;
                this._brightnessSection.actor.hide();
            }
        }
        if (this._mprisController) this._mprisController._collapseChooser();
        this.menu.toggle();
    },

    on_applet_removed_from_panel: function() {
        // 销毁挂在 Main.uiGroup 上的悬浮提示框
        if (this._floatingTips) {
            for (let i = 0; i < this._floatingTips.length; i++) {
                try { this._floatingTips[i].destroy(); } catch(e) {}
            }
            this._floatingTips = [];
        }
        if (this._contextMenu) {
            try { this._contextMenu.destroy(); } catch(e) {}
            this._contextMenu = null;
        }
        if (this._menuThemeId && this.menu) {
            try { this.menu.disconnect(this._menuThemeId); } catch(e) {}
            this._menuThemeId = 0;
        }
        if (this._ctxMenuOpenId && this._applet_context_menu) {
            try { this._applet_context_menu.disconnect(this._ctxMenuOpenId); } catch(e) {}
            this._ctxMenuOpenId = 0;
        }
        if (this._mainMenuVsCtxId && this.menu) {
            try { this.menu.disconnect(this._mainMenuVsCtxId); } catch(e) {}
            this._mainMenuVsCtxId = 0;
        }
        if (this._menuUpdateId && this.menu) {
            try { this.menu.disconnect(this._menuUpdateId); } catch(e) {}
            this._menuUpdateId = 0;
        }
        if (this._themeSetId && Main.themeManager) {
            try { Main.themeManager.disconnect(this._themeSetId); } catch(e) {}
            this._themeSetId = 0;
        }
        if (this._gtkThemeId && this._ifaceSettings) {
            try { this._ifaceSettings.disconnect(this._gtkThemeId); } catch (e) {}
            this._gtkThemeId = 0;
        }
        if (this._gtkThemeTimer) {
            try { Mainloop.source_remove(this._gtkThemeTimer); } catch (e) {}
            this._gtkThemeTimer = 0;
        }
        // 断开本模块所有信号：settings 变更、panel 尺寸、Cvc，防重载累积
        if (this._settingsWatchId) {
            try { Mainloop.source_remove(this._settingsWatchId); } catch (e) {}
            this._settingsWatchId = 0;
        }
        if (this._settings && this._settingsIds) {
            for (let i = 0; i < this._settingsIds.length; i++) {
                try { this._settings.disconnect(this._settingsIds[i]); } catch(e) {}
            }
            this._settingsIds = [];
        }
        if (this._panelSettings && this._panelZoneSizeId) {
            try { this._panelSettings.disconnect(this._panelZoneSizeId); } catch(e) {}
            this._panelZoneSizeId = 0;
        }
        if (this._volumeCtrl) {
            try { this._volumeCtrl.detachAll(); } catch(e) {}
        }
        if (this._sysState) {
            // destroy 内含 poll 定时器 + UPower/BlueZ/NM 信号订阅的清理
            try { this._sysState.destroy(); } catch(e) {}
            this._sysState = null;
        }
        if (this._themeSwitcher) {
            try { this._themeSwitcher.destroy(); } catch(e) {}
            this._themeSwitcher = null;
        }
        if (this._focusMode) {
            // destroy 里会恢复通知开关（避免卸载后一直静音）
            try { this._focusMode.destroy(); } catch(e) {}
            this._focusMode = null;
        }
        if (this._refreshRate) {
            try { this._refreshRate.destroy(); } catch(e) {}
            this._refreshRate = null;
        }
        if (this._topBtns) {
            try { this._topBtns.destroy(); } catch(e) {}
            this._topBtns = null;
        }
        if (this._resMon) {
            try { this._resMon.destroy(); } catch(e) {}
            this._resMon = null;
        }
        if (this._updateMgr) {
            try { this._updateMgr.destroy(); } catch(e) {}
            this._updateMgr = null;
        }
        if (this._mprisController) {
            this._mprisController.destroy();
            this._mprisController = null;
        }
        for (let k in this._brightnessDebounce) {
            if (this._brightnessDebounce[k]) {
                try { GLib.source_remove(this._brightnessDebounce[k]); } catch (e) {}
            }
        }
        if (this._control) {
            if (this._controlStateId) {
                try { this._control.disconnect(this._controlStateId); } catch(e) {}
                this._controlStateId = 0;
            }
            try { this._control.close(); } catch (e) {}
        }
    }
};

function main(metadata, orientation, panel_height, instanceId) {
    return new MyApplet(metadata, orientation, panel_height, instanceId);
}
