const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const Pango = imports.gi.Pango;
const Util = imports.misc.util;
const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const ModalDialog = imports.ui.modalDialog;

const UUID = "ShutdownMenu-change@yoo";

// 默认图标
const DEFAULT_PANEL_ICON = "system-shutdown";
const DEFAULT_PANEL_ICON_SYMBOLIC = "system-shutdown-symbolic";
const DEFAULT_CUSTOM_ICON = "application-x-executable";
const FALLBACK_ICON = "image-missing";
// 自定义项名称为此值且命令为空时，渲染为分隔线
const SEPARATOR_ROW_NAME = "-";
// 场景文件路径（相对用户数据目录）
const SCENES_REL_PATH = '/ShutdownMenu-change@yoo/scenes.json';
// 面板符号图标大小读取失败时的兜底值
const FALLBACK_PANEL_ICON_SIZE = 16;
// 自定义项超过此数量时启用滚动容器
const CUSTOM_LIST_SCROLL_THRESHOLD = 20;
// 名称截断的兜底值（设置未绑定时使用）
const DEFAULT_MENU_LABEL_MAX_CHARS = 30;
const DEFAULT_GRID_LABEL_MAX_CHARS = 12;
// 菜单重建防抖延迟（ms）
const REBUILD_DEBOUNCE_MS = 80;
// 应用场景后恢复 _suppressRebuild 的延迟（ms），需大于 REBUILD_DEBOUNCE_MS
const SUPPRESS_RESTORE_DELAY_MS = 200;
// 应用场景后延迟重新打开菜单的等待时间（ms）
const MENU_REOPEN_DELAY_MS = 100;

// 首次运行时注入的默认自定义项（用户可随时删除）
const DEFAULT_CUSTOM_ITEM = {
    name: "Neofetch",
    icon: "linuxmint-logo-badge-symbolic",
    command: "x-terminal-emulator -e bash -c 'neofetch; exec bash'",
    type: "command",
    pinned: true
};

// 与 widgets.py 的 DEFAULT_SNAPSHOT 保持一致；应用"默认场景"时使用
// scroll_switch / middle_click_action 是全局设置，不进场景
const DEFAULT_SNAPSHOT = {
    'panel_icon': 'system-shutdown-symbolic',
    'icon_size': 0,
    'quit': true,
    'quit_icon': 'system-shutdown',
    'quit_cmd': 'cinnamon-session-quit --power-off',
    'show_separator': true,
    'log_out': true,
    'log_out_icon': 'system-log-out',
    'log_out_cmd': 'cinnamon-session-quit --logout',
    'screen_lock': true,
    'screen_lock_icon': 'system-lock-screen',
    'screen_lock_cmd': 'cinnamon-screensaver-command --lock',
    'custom_items': [Object.assign({}, DEFAULT_CUSTOM_ITEM)],
    'custom_position': 0,
    'show_custom_separator': true,
    'menu_text_size': 0,
    'menu_icon_size': 24,
    'menu_label_max_chars': 16,
    'grid_label_max_chars': 12,
    'custom_grid_mode': false,
    'custom_grid_hide_builtin': false,
    'custom_grid_columns': 3,
    'custom_grid_cell_width': 0,
    'custom_grid_cell_height': 0,
    'custom_grid_show_label': false,
    'custom_grid_icon_size': 40,
    'custom_grid_label_spacing': 6,
};

// 场景快照键 → applet 类属性名映射（保存 / 应用 / 脏检查共用）
// scroll_switch / middle_click_action 是全局设置，不进场景，故不在此表内
const SCENE_PROP_MAP = {
    'quit': 'quit_enable',
    'quit_icon': 'quit_icon',
    'quit_cmd': 'quit_cmd',
    'show_separator': 'show_separator',
    'log_out': 'log_out_enable',
    'log_out_icon': 'log_out_icon',
    'log_out_cmd': 'log_out_cmd',
    'screen_lock': 'screen_lock_enable',
    'screen_lock_icon': 'screen_lock_icon',
    'screen_lock_cmd': 'screen_lock_cmd',
    'custom_items': 'custom_items',
    'custom_position': 'custom_position',
    'show_custom_separator': 'show_custom_separator',
    'menu_text_size': 'menu_text_size',
    'menu_icon_size': 'menu_icon_size',
    'menu_label_max_chars': 'menu_label_max_chars',
    'grid_label_max_chars': 'grid_label_max_chars',
    'custom_grid_mode': 'custom_grid_mode',
    'custom_grid_columns': 'custom_grid_columns',
    'custom_grid_show_label': 'custom_grid_show_label',
    'custom_grid_icon_size': 'custom_grid_icon_size',
    'custom_grid_hide_builtin': 'custom_grid_hide_builtin',
    'custom_grid_label_spacing': 'custom_grid_label_spacing',
    'custom_grid_cell_width': 'custom_grid_cell_width',
    'custom_grid_cell_height': 'custom_grid_cell_height',
    'panel_icon': 'panel_icon',
    'icon_size': 'icon_size',
};

// 国际化：翻译文件位于 ~/.local/share/locale/<lang>/LC_MESSAGES/<UUID>.mo
Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + "/locale");
function _(str) {
    return Gettext.dgettext(UUID, str);
}

// 把过长的名称截断到 maxChars 个字符
// 无效的 maxChars 会回退到 defaultLimit
function truncateLabel(text, maxChars, defaultLimit) {
    if (!text) return '';
    let limit = parseInt(maxChars, 10);
    if (isNaN(limit) || limit <= 0) {
        limit = defaultLimit || DEFAULT_MENU_LABEL_MAX_CHARS;
    }
    let s = String(text);
    if (s.length <= limit) return s;
    return s.substring(0, limit - 1) + '…';
}

function MyApplet(metadata, orientation, panel_height, instanceId) {
    this._init(metadata, orientation, panel_height, instanceId);
}

MyApplet.prototype = {
    __proto__: Applet.IconApplet.prototype,

    _init: function(metadata, orientation, panel_height, instanceId) {
        Applet.IconApplet.prototype._init.call(this, orientation);

        try {
            // 菜单重建防抖计时器 ID；0 表示无待执行任务
            this._rebuildMenuId = 0;
            // 图标主题查询结果缓存，切换主题时整体清空
            this._iconThemeCache = {};
            // 场景文件缓存 {mtime, data}，避免每次打开右键菜单都读盘
            this._scenesCache = null;
            // 面板符号图标大小的内存缓存；0 表示需要重新读取
            this._panelIconSizeCache = 0;
            // 当前激活的场景名称，用于胶囊高亮
            this._activeSceneName = null;
            // 隐藏桌面图标前记住的 desktop-layout，恢复显示时用
            this._savedDesktopLayout = null;
            // 自定义项末尾分隔线的 actor（菜单末尾时隐藏）
            this._trailingCustomSep = null;

            this.menuManager = new PopupMenu.PopupMenuManager(this);
            this.menu = new Applet.AppletPopupMenu(this, orientation);
            this.menuManager.addMenu(this.menu);

            this._loadStylesheet();

            this.settings = new Settings.AppletSettings(this, UUID, instanceId);
            this._initSceneMenu();
            this.bindSettings();

            // 绑定完成后才能安全读取设置，此时决定是否注入默认自定义项
            this._initCustomItems();

            // 主题变化时清空缓存，避免旧结果被复用
            this._iconTheme = Gtk.IconTheme.get_default();
            this._iconTheme.connect('changed', () => {
                this._iconThemeCache = {};
            });

            // 读取 Cinnamon 面板设置，用于 icon_size=0 时自动跟随面板图标大小
            try {
                this._panelSettings = new Gio.Settings({ schema_id: 'org.cinnamon' });
                this._panelSettings.connect('changed::panel-symbolic-icon-size', () => {
                    this._panelIconSizeCache = 0;
                    let s = parseInt(this.icon_size, 10);
                    if (isNaN(s) || s <= 0) {
                        this._updateIconSize();
                    }
                });
            } catch (e) {
                this._panelSettings = null;
            }

            this._updatePanelIcon();
            this.set_applet_tooltip(_("Shutdown Menu"));

            this.createMenu();

            this.actor.connect('scroll-event', this._on_scroll_event.bind(this));

            this._scenesMonitor = null;
            this._setupScenesFileMonitor();
        }
        catch (e) {
            global.logError(e);
        }
    },

    // 从面板移除时清理资源（防泄漏）
    on_applet_removed_from_panel: function() {
        if (this._rebuildMenuId) {
            try { GLib.source_remove(this._rebuildMenuId); } catch (e) {}
            this._rebuildMenuId = 0;
        }
        if (this._scenesMonitor) {
            try { this._scenesMonitor.cancel(); } catch (e) {}
            this._scenesMonitor = null;
        }
        if (this._sceneSubmenu) {
            try { this._sceneSubmenu.destroy(); } catch (e) {}
            this._sceneSubmenu = null;
        }
        try {
            let cssFile = Gio.file_new_for_path(
                this.metadata.path + '/applet.css');
            let themeContext = St.ThemeContext.get_for_stage(global.stage);
            let theme = themeContext.get_theme();
            theme.unload_stylesheet(cssFile);
        } catch (e) {}
    },

    // 绑定所有设置项
    // menuBound 里的项：变更后触发 _rebuildMenu（防抖）
    // 其余项：变更后各自调用专门的回调，或不回调
    bindSettings: function() {
        let menuBound = [
            ["quit", "quit_enable"],
            ["quit_icon", "quit_icon"],
            ["quit_cmd", "quit_cmd"],
            ["show_separator", "show_separator"],
            ["log_out", "log_out_enable"],
            ["log_out_icon", "log_out_icon"],
            ["log_out_cmd", "log_out_cmd"],
            ["screen_lock", "screen_lock_enable"],
            ["screen_lock_icon", "screen_lock_icon"],
            ["screen_lock_cmd", "screen_lock_cmd"],
            ["custom_items", "custom_items"],
            ["custom_position", "custom_position"],
            ["show_custom_separator", "show_custom_separator"],
            ["custom_list_scroll_enable", "custom_list_scroll_enable"],
            ["custom_list_max_height", "custom_list_max_height"],
            ["menu_text_size", "menu_text_size"],
            ["menu_icon_size", "menu_icon_size"],
            ["menu_label_max_chars", "menu_label_max_chars"],
            ["grid_label_max_chars", "grid_label_max_chars"],
            ["scene_nav_count", "scene_nav_count"],
            ["custom_grid_mode", "custom_grid_mode"],
            ["custom_grid_columns", "custom_grid_columns"],
            ["custom_grid_show_label", "custom_grid_show_label"],
            ["custom_grid_icon_size", "custom_grid_icon_size"],
            ["custom_grid_hide_builtin", "custom_grid_hide_builtin"],
            ["custom_grid_label_spacing", "custom_grid_label_spacing"],
            ["custom_grid_cell_width", "custom_grid_cell_width"],
            ["custom_grid_cell_height", "custom_grid_cell_height"],
        ];
        menuBound.forEach(([key, prop]) => {
            this.settings.bindProperty(Settings.BindingDirection.IN, key, prop, this._rebuildMenu, null);
        });

        this.settings.bindProperty(Settings.BindingDirection.IN,
            "panel_icon", "panel_icon", this._updatePanelIcon, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "icon_size", "icon_size", this._updateIconSize, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "scroll_switch", "scroll_switch", null, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "middle_click_action", "middle_click_action", null, null);

        // 这两个只作数据存储，不需要回调
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "custom_items_initialized", "custom_items_initialized", null, null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "show_default_in_context", "show_default_in_context", null, null);

        // 内部设置：活跃场景名，用于胶囊高亮（设置界面也可写入）
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "_active_scene_name", "_active_scene_name", (key) => {
                this._activeSceneName = this._active_scene_name || null;
                if (this._segScenes) {
                    this._updateCapsuleHighlight(this._segScenes);
                }
            }, null);
    },

    // 首次运行时把默认的 Neofetch 项写入 custom_items
    // 用 custom_items_initialized 标记已初始化，用户删除后不会再自动加回
    _initCustomItems: function() {
        if (this.custom_items_initialized) return;

        // 老用户升级上来的情况：已有自定义项就不动
        if (this.custom_items && this.custom_items.length > 0) {
            this.custom_items_initialized = true;
            this.settings.setValue("custom_items_initialized", true);
            return;
        }

        let defaults = [Object.assign({}, DEFAULT_CUSTOM_ITEM)];
        this.custom_items = defaults;
        this.settings.setValue("custom_items", defaults);
        this.custom_items_initialized = true;
        this.settings.setValue("custom_items_initialized", true);
    },

    // 加载自定义 CSS 样式表
    _loadStylesheet: function() {
        try {
            let cssFile = Gio.file_new_for_path(this.metadata.path + '/applet.css');
            let themeContext = St.ThemeContext.get_for_stage(global.stage);
            let theme = themeContext.get_theme();
            theme.load_stylesheet(cssFile);
        } catch (e) {}
    },

    // 同步检查文件是否存在（仅用于本地图标路径，代价可接受）
    _fileExists: function(path) {
        try {
            Gio.file_new_for_path(path).query_info(
                'standard::*', Gio.FileQueryInfoFlags.NONE, null);
            return true;
        } catch (e) {
            return false;
        }
    },

    // 根据图标名或路径构造 GIcon，供 St.Icon 使用
    _resolveGIcon: function(iconName) {
        if (!iconName) return null;
        if (GLib.path_is_absolute(iconName)) {
            if (!this._fileExists(iconName)) return null;
            return new Gio.FileIcon({ file: Gio.file_new_for_path(iconName) });
        }
        return new Gio.ThemedIcon({ name: iconName });
    },

    // 更新面板图标：支持空字符串（隐藏）、图标名、绝对路径、symbolic 变体
    _updatePanelIcon: function() {
        let iconName = this.panel_icon || DEFAULT_PANEL_ICON;
        if (iconName === '') {
            this._applet_icon_box.hide();
            return;
        }
        this._applet_icon_box.show();

        this._setPanelIcon(iconName);
        this._updateIconSize();
    },

    _setPanelIcon: function(iconName) {
        let isPath = GLib.path_is_absolute(iconName);
        let isSymbolic = iconName.includes('-symbolic');
        let exists = isPath ? this._fileExists(iconName) : this._iconThemeHasIcon(iconName);

        if (!exists) {
            this.set_applet_icon_symbolic_name(DEFAULT_PANEL_ICON_SYMBOLIC);
            return;
        }

        if (isPath) {
            if (isSymbolic) this.set_applet_icon_symbolic_path(iconName);
            else this.set_applet_icon_path(iconName);
        } else {
            if (isSymbolic) this.set_applet_icon_symbolic_name(iconName);
            else this.set_applet_icon_name(iconName);
        }
    },

    // 带缓存的图标主题查询
    _iconThemeHasIcon: function(iconName) {
        if (Object.prototype.hasOwnProperty.call(this._iconThemeCache, iconName)) {
            return this._iconThemeCache[iconName];
        }
        let iconInfo = this._iconTheme.lookup_icon(iconName, 24, Gtk.IconLookupFlags.FORCE_SIZE);
        let exists = iconInfo !== null;
        this._iconThemeCache[iconName] = exists;
        return exists;
    },

    // 应用图标大小：
    // - icon_size > 0：使用用户指定值
    // - icon_size == 0：跟随 Cinnamon 面板的"符号图标大小"
    _updateIconSize: function() {
        let size = parseInt(this.icon_size, 10);
        if (isNaN(size) || size <= 0) {
            size = this._getPanelSymbolicIconSize();
        }
        if (size > 0) {
            this._applet_icon.set_icon_size(size);
        }
    },

    // 读取 Cinnamon 面板的符号图标大小；读取失败时回退到默认值
    _getPanelSymbolicIconSize: function() {
        if (this._panelIconSizeCache > 0) {
            return this._panelIconSizeCache;
        }
        let size = FALLBACK_PANEL_ICON_SIZE;
        try {
            if (!this._panelSettings) {
                this._panelSettings = new Gio.Settings({ schema_id: 'org.cinnamon' });
            }
            let v = this._panelSettings.get_int('panel-symbolic-icon-size');
            if (v > 0) size = v;
        } catch (e) {}
        this._panelIconSizeCache = size;
        return size;
    },

    // ============================================================
    // 场景胶囊导航栏
    // ============================================================

    // 胶囊导航栏：分段显示场景名，点击切换时保持菜单打开
    _setupScenesFileMonitor: function() {
        try {
            let path = GLib.get_user_data_dir() + SCENES_REL_PATH;
            let file = Gio.file_new_for_path(path);
            this._scenesMonitor = file.monitor_file(
                Gio.FileMonitorFlags.NONE, null);
            this._scenesMonitor.connect('changed', (monitor, file, other, event) => {
                if (event === Gio.FileMonitorEvent.CHANGED ||
                    event === Gio.FileMonitorEvent.CREATED) {
                    if (this._suppressRebuild) return;
                    if (!this.menu) return;
                    this._scenesFileMtime = 0;
                    this._scenesCache = null;
                    if (this._sceneCapsuleSection) {
                        try {
                            this.menu.removeMenuItem(this._sceneCapsuleSection);
                        } catch (e) {}
                        try { this._sceneCapsuleSection.destroy(); }
                        catch (e) {}
                        this._sceneCapsuleSection = null;
                    }
                    this._segBtns = null;
                    this._segWrappers = null;
                    this._segScenes = null;
                    this._addSceneNavBar();
                }
            });
        } catch (e) {
            global.logError('ShutdownMenu-change: scenes monitor error: ' + e.message);
        }
    },

    _addSceneNavBar: function() {
        let count = parseInt(this.scene_nav_count, 10);
        if (isNaN(count) || count <= 0) return;

        // removeAll() 会销毁旧 section，引用一并清理
        this._sceneCapsuleSection = null;

        this._scenesFileMtime = 0;
        this._scenesCache = null;

        // 读取场景文件
        let scenes = [];
        try {
            let path = GLib.get_user_data_dir() + SCENES_REL_PATH;
            let file = Gio.file_new_for_path(path);

            let [ok, contents] = file.load_contents(null);
            if (!ok) return;
            let text = '';
            try {
                text = new TextDecoder('utf-8').decode(contents);
            } catch (e) {
                text = imports.byteArray.ByteArray.toString(contents);
            }
            let data = JSON.parse(text);
            if (!Array.isArray(data)) return;
            scenes = data.filter(p => p && p.name);
        } catch (e) {
            return;
        }
        if (scenes.length === 0) return;

        scenes = scenes.slice(0, count);

        let textSize = parseInt(this.menu_text_size, 10);
        if (isNaN(textSize) || textSize <= 0) textSize = 0;

        // 从 settings 读激活场景名，保证设置界面切换后高亮正确
        let activeIdx = -1;
        try {
            this._activeSceneName = this._active_scene_name || null;
        } catch (e) {}
        if (this._activeSceneName) {
            for (let i = 0; i < scenes.length; i++) {
                if (scenes[i].name === this._activeSceneName) {
                    activeIdx = i;
                    break;
                }
            }
        }

        let capsuleWidth = Math.max(180, 100 + scenes.length * 55);
        let capsuleRadius = 14;

        let outerBox = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER
        });
        outerBox.set_style(
            'border-radius: ' + capsuleRadius + 'px; ' +
            'min-width: ' + capsuleWidth + 'px; max-width: ' + capsuleWidth + 'px; ' +
            'min-height: 32px; ' +
            'border: 1px solid rgba(255,255,255,0.15); ' +
            'background-color: rgba(0,0,0,0.15); ' +
            'background-image: none;'
        );
        let hbox = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_expand: true
        });

        // 保存引用，供点击时原地刷新高亮
        let segBtns = [];
        let segWrappers = [];

        scenes.forEach((preset, idx) => {
            let isActive = (idx === activeIdx);

            // wrapper：负责背景色和圆角，被胶囊 clip_path 裁切
            let wrapper = new St.BoxLayout({
                vertical: true,
                x_expand: true,
                y_expand: true,
                style: 'min-height: 30px;'
            });

            // 按钮：透明，仅处理点击和悬停
            let btn = new St.Button({
                x_expand: true,
                y_expand: true,
                can_focus: true
            });
            btn.set_style('background-image: none; border: none; background-color: transparent; min-height: 28px;');

            let label = new St.Label({
                text: preset.name,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true
            });
            try {
                label.get_clutter_text().set_ellipsize(Pango.EllipsizeMode.END);
            } catch (e) {}
            if (textSize > 0) {
                label.set_style('font-size: ' + textSize + 'px;');
            }
            btn.set_child(label);

            // wrapper 背景色函数（全圆角：clip 只能裁矩形，圆角靠各段自身实现）
            function wrapperStyle(bg) {
                let br = 'border-radius: ' + capsuleRadius + 'px;';
                return 'background-image: none; border: none; min-height: 30px;' +
                    ' background-color: ' + bg + ';' + br;
            }

            wrapper.set_style(wrapperStyle(
                isActive ? 'rgba(255,255,255,0.3)' : 'transparent'));

            btn._enterId = btn.connect('enter-event', () => {
                wrapper.set_style(wrapperStyle(
                    isActive ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.1)'));
            });
            btn._leaveId = btn.connect('leave-event', () => {
                wrapper.set_style(wrapperStyle(
                    isActive ? 'rgba(255,255,255,0.3)' : 'transparent'));
            });

            btn.connect('clicked', () => {
                this._confirmSceneSwitch(preset);
            });

            wrapper.add_child(btn);
            hbox.add_child(wrapper);
            segBtns.push(btn);
            segWrappers.push(wrapper);
        });

        outerBox.add_child(hbox);

        let section = new PopupMenu.PopupMenuSection();
        section.actor.add_actor(outerBox);

        // 存储胶囊引用，供刷新时使用
        this._sceneCapsuleSection = section;
        this._segBtns = segBtns;
        this._segWrappers = segWrappers;
        this._segScenes = scenes;
        this._capsuleRadius = capsuleRadius;

        // 始终插入位置 0（菜单顶部），避免刷新后跑到末尾
        try {
            this.menu.addMenuItem(section, 0);
        } catch (e) {
            this.menu.addMenuItem(section);
        }
    },

    // 原地更新胶囊高亮状态，不重建胶囊，避免菜单收起
    _updateCapsuleHighlight: function(scenes) {
        if (!this._segWrappers || !this._segBtns) return;
        let r = this._capsuleRadius || 14;

        let foundInCapsule = false;
        if (this._activeSceneName) {
            for (let j = 0; j < scenes.length; j++) {
                if (scenes[j] && scenes[j].name === this._activeSceneName) {
                    foundInCapsule = true;
                    break;
                }
            }
        }

        for (let i = 0; i < this._segWrappers.length; i++) {
            let isActive = foundInCapsule &&
                (scenes[i] && scenes[i].name === this._activeSceneName);

            let br = 'border-radius: ' + r + 'px;';

            let bg = isActive ? 'rgba(255,255,255,0.3)' : 'transparent';
            let wrapper = this._segWrappers[i];
            wrapper.set_style(
                'background-image: none; border: none; min-height: 30px;' +
                ' background-color: ' + bg + ';' + br
            );

            // 闭包捕获的是旧 isActive，重连悬停事件才能刷新
            let w = wrapper;
            let a = isActive;
            let btn = this._segBtns[i];
            btn.disconnect(btn._enterId);
            btn.disconnect(btn._leaveId);
            btn._enterId = btn.connect('enter-event', () => {
                w.set_style(
                    'background-image: none; border: none; min-height: 30px;' +
                    ' background-color: ' + (a ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.1)') + ';' + br
                );
            });
            btn._leaveId = btn.connect('leave-event', () => {
                w.set_style(
                    'background-image: none; border: none; min-height: 30px;' +
                    ' background-color: ' + (a ? 'rgba(255,255,255,0.3)' : 'transparent') + ';' + br
                );
            });
        }
    },

    // 检测当前激活的场景：逐一比对保存的快照与当前设置
    // 返回匹配的场景索引，无匹配返回 -1
    _findActiveScene: function(scenes) {
        for (let i = 0; i < scenes.length; i++) {
            let preset = scenes[i];
            if (!preset || !preset.data) continue;
            try {
                let snapshot = JSON.parse(preset.data);
                let match = true;
                let curItems = this.custom_items || [];
                let savItems = snapshot['custom_items'] || [];
                if (curItems.length !== savItems.length) {
                    match = false;
                } else {
                    for (let key in snapshot) {
                        // 交互行为是全局设置，不参与场景匹配
                        if (key === 'scroll_switch' ||
                            key === 'middle_click_action') {
                            continue;
                        }
                        if (key === 'custom_items') {
                            // 长度已比过，逐项比 name + command 避免完整 JSON 序列化
                            for (let j = 0; j < curItems.length; j++) {
                                let c = curItems[j] || {};
                                let s = savItems[j] || {};
                                if (c.name !== s.name || c.command !== s.command ||
                                    c.icon !== s.icon || c.pinned !== s.pinned) {
                                    match = false;
                                    break;
                                }
                            }
                        } else {
                            if (this[key] !== snapshot[key]) {
                                match = false;
                                break;
                            }
                        }
                        if (!match) break;
                    }
                }
                if (match) return i;
            } catch (e) {
                continue;
            }
        }
        return -1;
    },

    // 刷新胶囊高亮：移除旧胶囊，重建新胶囊（含新的高亮状态）
    _refreshSceneCapsule: function() {
        if (this._sceneCapsuleSection) {
            try { this.menu.removeMenuItem(this._sceneCapsuleSection); }
            catch (e) {}
            try { this._sceneCapsuleSection.destroy(); } catch (e) {}
            this._sceneCapsuleSection = null;
        }
        this._segBtns = null;
        this._segWrappers = null;
        this._segScenes = null;
        this._scenesFileMtime = 0;
        this._scenesCache = null;
        this._addSceneNavBar();
    },

    // ============================================================
    // 主菜单构建
    // ============================================================

    // 构建主菜单
    // 结构： [胶囊导航栏] [间距] [自定义项 section] [分隔线] [内置项 section] [分隔线]
    // 自定义项可在内置项之上或之下，由 custom_position 决定
    createMenu: function() {
        if (!this.menu) return;
        this.menu.removeAll();
        // 菜单宽度始终大于胶囊，留出边距
        this.menu.actor.set_style('min-width: 320px;');

        this._addSceneNavBar();

        // 胶囊与自定义项之间的间距（场景切换时仅显隐，不重建）
        this._capsuleSpacer = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        this._capsuleSpacer.actor.set_style('min-height: 4px; padding: 0;');
        this.menu.addMenuItem(this._capsuleSpacer);

        // 自定义项 / 内置项 section（场景切换时局部重建，保持菜单打开）
        this._customSection = new PopupMenu.PopupMenuSection();
        this._builtinSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._customSection);
        this.menu.addMenuItem(this._builtinSection);

        // 组间分隔线：用普通菜单项包裹，避免 Cinnamon 自动隐藏逻辑接管显隐
        // 直接挂到 menu.box，不走 addMenuItem；顺序由 _updateMenuSections 维护
        this._groupSepAbove = this._newSeparatorItem();
        this._groupSepBelow = this._newSeparatorItem();
        this.menu.box.add_child(this._groupSepAbove.actor);
        this.menu.box.add_child(this._groupSepBelow.actor);

        this._updateMenuSections();
    },

    _addSeparatorIf: function(condition, parent) {
        if (condition) {
            (parent || this.menu).addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
    },

    // 自定义分隔线：把分隔线绘制区装进普通菜单项
    // 不用 PopupSeparatorMenuItem：Cinnamon 会自动隐藏 section 首尾的分隔线
    // 包裹层去内边距：线宽与原生分隔线一致
    _newSeparatorItem: function() {
        let holder = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        holder._isCustomSeparator = true;
        holder.actor.set_style('padding: 0;');
        let sep = new PopupMenu.PopupSeparatorMenuItem();
        holder.addActor(sep.actor, { span: -1, expand: true });
        return holder;
    },

    _addBuiltinItems: function(parent) {
        if (this.quit_enable) {
            this._createMenuItem(_("Quit"), this.quit_icon, this.quit_cmd, parent);
            // 末尾不留线：只有后面还有内置项时才加分隔线
            if (this.log_out_enable || this.screen_lock_enable) {
                this._addSeparatorIf(this.show_separator, parent);
            }
        }
        if (this.log_out_enable) {
            this._createMenuItem(_("Log out"), this.log_out_icon, this.log_out_cmd, parent);
        }
        if (this.screen_lock_enable) {
            this._createMenuItem(_("Screen Lock"), this.screen_lock_icon, this.screen_lock_cmd, parent);
        }
    },

    _addCustomItems: function(parent) {
        // 重置末尾分隔线追踪（各模式重建时更新）
        this._trailingCustomSep = null;
        if (this.custom_grid_mode) {
            this._addCustomItemsGrid(parent);
        } else {
            this._addCustomItemsList(parent);
        }
    },

    // 场景切换时局部重建菜单分区（自定义项 + 内置项 + 组间分隔线），保持菜单打开
    _updateMenuSections: function() {
        if (!this.menu || !this._customSection || !this._builtinSection) return;

        // 临时禁用菜单关闭：销毁子元素触发的 leave-event 会导致菜单收起
        // 覆盖 close 方法为空操作，重建后恢复
        let savedClose = this.menu.close;
        this.menu.close = function() {};

        try {
            let hasCustom = this.custom_items && this.custom_items.some(
                item => item && item.name && item.pinned !== false &&
                (item.name === SEPARATOR_ROW_NAME ? !item.command : item.command)
            );
            let hideBuiltin = this.custom_grid_hide_builtin;
            let hasBuiltin = !hideBuiltin &&
                (this.quit_enable || this.log_out_enable || this.screen_lock_enable);
            let customAbove = (this.custom_position === 0);
            let showSep = this.show_custom_separator && hasBuiltin;

            this._rebuildSection(this._customSection,
                () => this._addCustomItems(this._customSection));
            this._rebuildSection(this._builtinSection,
                () => this._addBuiltinItems(this._builtinSection));

            // 按自定义项位置重排（直接操作 box，不动 Length 和已连接信号）
            // 注意：add_child 会把隐藏的 actor 重新显示，所以显隐必须在重排之后设置
            let box = this.menu.box;
            let actors = [
                this._customSection.actor,
                this._groupSepAbove.actor,
                this._builtinSection.actor,
                this._groupSepBelow.actor
            ];
            actors.forEach(a => { try { box.remove_child(a); } catch (e) {} });
            let order = customAbove ? actors : [
                this._builtinSection.actor,
                this._groupSepBelow.actor,
                this._customSection.actor,
                this._groupSepAbove.actor
            ];
            order.forEach(a => { try { box.add_child(a); } catch (e) {} });

            this._builtinSection.actor.visible = hasBuiltin;
            this._groupSepAbove.actor.visible = !!(customAbove && hasCustom && showSep);
            this._groupSepBelow.actor.visible = !!(!customAbove && hasCustom && showSep);

            this._hideTrailingSeparator();

            if (this._capsuleSpacer) {
                this._capsuleSpacer.actor.visible =
                    this.scene_nav_count > 0 && (hasCustom || !hideBuiltin);
            }
        } finally {
            this.menu.close = savedClose;
        }
    },

    // 清空 section 内容并重填
    _rebuildSection: function(section, fillFn) {
        let children = section.actor.get_children();
        for (let i = children.length - 1; i >= 0; i--) {
            children[i].destroy();
        }
        fillFn();
    },

    // 整个菜单最下方一项如果是分隔线则隐藏
    _hideTrailingSeparator: function() {
        let kids = [];
        try {
            kids = this.menu.box.get_children();
        } catch (e) {
            return;
        }
        let last = null;
        for (let i = kids.length - 1; i >= 0; i--) {
            try {
                if (kids[i].visible) {
                    last = kids[i];
                    break;
                }
            } catch (e) {}
        }
        if (!last) return;
        let dlg = null;
        try {
            dlg = last._delegate;
        } catch (e) {}
        // 组分隔线 holder 兜底（正常不会出现在末尾）
        if (dlg && dlg._isCustomSeparator) {
            last.visible = false;
            return;
        }
        if (last === this._customSection.actor && this._trailingCustomSep) {
            try {
                this._trailingCustomSep.visible = false;
            } catch (e) {}
        }
    },

    // ============================================================
    // 列表模式
    // ============================================================

    // 将 actor 包装进 ScrollView，统一滚动条事件处理
    // overlay-scrollbars：滚动条悬浮于内容上层，不占位，静止时自动隐藏
    _wrapInScrollView: function(actor, maxHeight) {
        let scrollView = new St.ScrollView({
            style_class: 'vfade menu-applications-scrollbox',
            overlay_scrollbars: true
        });
        scrollView.add_actor(actor);
        scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        scrollView.set_clip_to_allocation(true);
        scrollView.set_mouse_scrolling(true);
        scrollView.style = 'max-height: ' + maxHeight + 'px;';

        try {
            let vscroll = scrollView.get_vscroll_bar();
            vscroll.connect('scroll-start', () => { this.menu.passEvents = true; });
            vscroll.connect('scroll-stop', () => { this.menu.passEvents = false; });
        } catch (e) {}

        return scrollView;
    },

    // 列表模式入口：按数量分流到普通列表或滚动容器
    _addCustomItemsList: function(parent) {
        let visibleItems = this.custom_items.filter(item =>
            item && item.name && item.pinned !== false &&
            (item.name === SEPARATOR_ROW_NAME ? !item.command : item.command)
        );

        let enableScroll = this.custom_list_scroll_enable !== false;
        if (enableScroll && visibleItems.length > CUSTOM_LIST_SCROLL_THRESHOLD) {
            this._addCustomItemsListScroll(visibleItems, parent);
        } else {
            this._addCustomItemsListPlain(visibleItems, parent);
        }
    },

    // 普通列表：标准菜单项，支持键盘导航
    // section 整体销毁时不逐个触发 mouse-leave，避免菜单收起
    _addCustomItemsListPlain: function(items, parent) {
        let section = new PopupMenu.PopupMenuSection();

        // 用内部 section 承载菜单项（PopupMenuItem 需要 addMenuItem）
        let innerSection = new PopupMenu.PopupMenuSection();

        items.forEach(item => {
            if (!item || !item.name) return;
            if (item.pinned === false) return;

            if (item.name === SEPARATOR_ROW_NAME && !item.command) {
                let holder = this._newSeparatorItem();
                innerSection.addMenuItem(holder);
                this._trailingCustomSep = holder.actor;
                return;
            }

            if (item.command) {
                this._createMenuItem(item.name, item.icon || DEFAULT_CUSTOM_ICON, item.command, innerSection);
                this._trailingCustomSep = null;
            }
        });

        // 应用自定义项最大高度：仅在开启滚动时包 ScrollView
        let maxHeight = parseInt(this.custom_list_max_height, 10);
        let enableScroll = this.custom_list_scroll_enable !== false;
        if (enableScroll && !isNaN(maxHeight) && maxHeight > 100) {
            let scrollView = this._wrapInScrollView(innerSection.actor, maxHeight);
            section.actor.add_actor(scrollView);
        } else {
            section.actor.add_actor(innerSection.actor);
        }

        (parent || this.menu).addMenuItem(section);
    },

    // 滚动列表（参考 Cinnamenu 的 AppsView 结构）
    _addCustomItemsListScroll: function(items, parent) {
        try {
            let maxHeight = parseInt(this.custom_list_max_height, 10);
            if (isNaN(maxHeight) || maxHeight < 100) maxHeight = 400;

            let iconSize = this.menu_icon_size || 24;
            let textSize = parseInt(this.menu_text_size, 10);
            let labelLimit = this.menu_label_max_chars;

            let innerBox = new St.BoxLayout({ vertical: true });

            items.forEach(item => {
                if (item.name === SEPARATOR_ROW_NAME && !item.command) {
                    let holder = this._newSeparatorItem();
                    innerBox.add(holder.actor, { x_fill: true });
                    this._trailingCustomSep = holder.actor;
                    return;
                }
                if (!item.command) return;
                if (item.pinned === false) return;

                // 横跨整行：x_align + x_expand 需同时设置
                let button = new St.Button({
                    style_class: 'popup-menu-item',
                    can_focus: true,
                    x_expand: true,
                    x_align: Clutter.ActorAlign.FILL
                });

                let hbox = new St.BoxLayout({
                    x_expand: true,
                    style: 'spacing: 8px; padding: 4px 8px;'
                });

                let gicon = this._resolveGIcon(item.icon || DEFAULT_CUSTOM_ICON);
                let icon = gicon
                    ? new St.Icon({ gicon: gicon, icon_size: iconSize })
                    : new St.Icon({ icon_name: FALLBACK_ICON, icon_size: iconSize });
                hbox.add_child(icon);

                let label = new St.Label({
                    text: truncateLabel(item.name, labelLimit,
                                        DEFAULT_MENU_LABEL_MAX_CHARS),
                    y_align: Clutter.ActorAlign.CENTER,
                    x_expand: true
                });
                try {
                    label.get_clutter_text().set_ellipsize(Pango.EllipsizeMode.END);
                } catch (e) {}
                if (!isNaN(textSize) && textSize > 0) {
                    label.set_style('font-size: ' + textSize + 'px;');
                }
                hbox.add_child(label);

                button.set_child(hbox);
                button.connect('clicked', () => {
                    Util.trySpawnCommandLine(item.command);
                    this.menu.close();
                });

                button.connect('enter-event', () => {
                    if (!button.has_style_pseudo_class('active')) {
                        button.add_style_pseudo_class('active');
                    }
                });
                button.connect('leave-event', () => {
                    if (button.has_style_pseudo_class('active')) {
                        button.remove_style_pseudo_class('active');
                    }
                });

                innerBox.add(button, { x_fill: true });
                this._trailingCustomSep = null;
            });

            let scrollView = this._wrapInScrollView(innerBox, maxHeight);

            let section = new PopupMenu.PopupMenuSection();
            section.actor.add_actor(scrollView);
            (parent || this.menu).addMenuItem(section);
        } catch (e) {
            global.logError('ShutdownMenu-change list scroll error: ' + e.message);
            this._addCustomItemsListPlain(items, parent);
        }
    },

    // ============================================================
    // 网格模式
    // ============================================================

    // 网格模式忽略分隔线；项数超阈值且启用滚动时才包 ScrollView
    _addCustomItemsGrid: function(parent) {
        let items = this.custom_items.filter(item =>
            item && item.name && item.command && item.pinned !== false
        );
        if (items.length === 0) return;

        try {
            let cols = this.custom_grid_columns || 4;
            let showLabel = this.custom_grid_show_label;
            let iconSize = this.custom_grid_icon_size || this.menu_icon_size || 32;
            let textSize = parseInt(this.menu_text_size, 10);
            let labelLimit = this.grid_label_max_chars;

            // 0 表示自适应（由内容决定尺寸）
            let cellWidth = parseInt(this.custom_grid_cell_width, 10);
            if (isNaN(cellWidth) || cellWidth < 0) cellWidth = 0;
            let cellHeight = parseInt(this.custom_grid_cell_height, 10);
            if (isNaN(cellHeight) || cellHeight < 0) cellHeight = 0;

            let spacing = parseInt(this.custom_grid_label_spacing, 10);
            if (isNaN(spacing) || spacing < 0) spacing = 6;

            // ---- 网格本体 ----
            let gridBox = new St.Bin({
                style_class: 'menu-applications-grid-box',
                x_fill: true,
                y_expand: true
            });
            let gridLayout = new Clutter.Actor({
                layout_manager: new Clutter.GridLayout({
                    column_homogeneous: true,
                    row_homogeneous: false
                })
            });
            gridBox.set_child(gridLayout);
            let gridMgr = gridLayout.layout_manager;

            let column = 0;
            let rownum = 0;

            items.forEach((item) => {
                let button = new St.Button({
                    style_class: 'popup-menu-item',
                    can_focus: true,
                    x_expand: true,
                    y_expand: true
                });
                if (cellWidth > 0) button.set_width(cellWidth);
                if (cellHeight > 0) button.set_height(cellHeight);

                let vbox = new St.BoxLayout({
                    vertical: true,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    style: 'padding: 4px; spacing: ' + spacing + 'px;'
                });

                let gicon = this._resolveGIcon(item.icon || DEFAULT_CUSTOM_ICON);
                let icon = gicon
                    ? new St.Icon({ gicon: gicon, icon_size: iconSize })
                    : new St.Icon({ icon_name: FALLBACK_ICON, icon_size: iconSize });
                vbox.add_child(icon);

                if (showLabel) {
                    let label = new St.Label({
                        text: truncateLabel(item.name, labelLimit,
                                            DEFAULT_GRID_LABEL_MAX_CHARS),
                        x_align: Clutter.ActorAlign.CENTER
                    });
                    try {
                        label.get_clutter_text().set_ellipsize(Pango.EllipsizeMode.END);
                    } catch (e) {}
                    if (!isNaN(textSize) && textSize > 0) {
                        label.set_style('font-size: ' + textSize + 'px;');
                    }
                    vbox.add_child(label);
                }

                button.set_child(vbox);

                button.connect('clicked', () => {
                    Util.trySpawnCommandLine(item.command);
                    this.menu.close();
                });

                // Cinnamon 菜单项的悬停高亮用 active 伪类（非 hover）
                button.connect('enter-event', () => {
                    if (!button.has_style_pseudo_class('active')) {
                        button.add_style_pseudo_class('active');
                    }
                });
                button.connect('leave-event', () => {
                    if (button.has_style_pseudo_class('active')) {
                        button.remove_style_pseudo_class('active');
                    }
                });

                gridMgr.attach(button, column, rownum, 1, 1);

                column++;
                if (column >= cols) {
                    column = 0;
                    rownum++;
                }
            });

            let enableScroll = this.custom_list_scroll_enable !== false;
            let maxHeight = parseInt(this.custom_list_max_height, 10);
            if (isNaN(maxHeight) || maxHeight < 100) maxHeight = 0;
            let needsScroll = enableScroll && maxHeight > 0;

            let section = new PopupMenu.PopupMenuSection();

            if (needsScroll) {
                let wrapperBox = new St.BoxLayout({ vertical: true });
                wrapperBox.add(gridBox, { x_fill: true });

                // 外层：bugfixBox（规避 GitHub issue #11760）
                let bugfixBox = new St.BoxLayout({
                    style: 'padding: 0px; margin: 0px; spacing: 0px;'
                });
                bugfixBox.add_actor(wrapperBox);

                let scrollView = this._wrapInScrollView(bugfixBox, maxHeight);

                section.actor.add_actor(scrollView);
            } else {
                // 不需要滚动：直接显示网格
                section.actor.add_actor(gridBox);
            }

            (parent || this.menu).addMenuItem(section);
        } catch (e) {
            global.logError('ShutdownMenu-change grid error: ' + e.message);
            this._addCustomItemsList(parent);
        }
    },

    // ============================================================
    // 通用菜单项
    // ============================================================

    _createMenuItem: function(displayName, iconName, command, parent) {
        let menuItem = new PopupMenu.PopupBaseMenuItem();
        let size = this.menu_icon_size || 24;

        let gicon = this._resolveGIcon(iconName);
        let icon = gicon
            ? new St.Icon({ gicon: gicon, icon_size: size })
            : new St.Icon({ icon_name: FALLBACK_ICON, icon_size: size });
        menuItem.addActor(icon);

        let label = new St.Label({
            text: truncateLabel(displayName, this.menu_label_max_chars,
                                DEFAULT_MENU_LABEL_MAX_CHARS),
            y_align: Clutter.ActorAlign.CENTER
        });
        // 强制使用省略号（防止字体不支持 '…' 时显示异常）
        try {
            label.get_clutter_text().set_ellipsize(Pango.EllipsizeMode.END);
        } catch (e) {}
        let textSize = parseInt(this.menu_text_size, 10);
        if (!isNaN(textSize) && textSize > 0) {
            label.set_style('font-size: ' + textSize + 'px;');
        }
        menuItem.addActor(label, { expand: true });

        menuItem._command = command;
        menuItem.connect("activate", () => {
            Util.trySpawnCommandLine(command);
            this.menu.close();
        });
        (parent || this.menu).addMenuItem(menuItem);
    },

    on_applet_clicked: function(event) {
        this.menu.toggle();
    },

    on_applet_middle_clicked: function(event) {
        let action = this.middle_click_action || "nothing";
        this._performAction(action);
    },

    _performAction: function(action) {
        let actions = {
            "show_desktop": () => {
                global.workspace_manager.toggle_desktop(global.get_current_time());
            },
            "show_expo": () => {
                if (Main.expo && !Main.expo.animationInProgress) Main.expo.toggle();
            },
            "show_scale": () => {
                if (Main.overview && !Main.overview.animationInProgress) Main.overview.toggle();
            },
            "toggle_desktop_icons": () => this._toggleDesktopIcons(),
        };
        let fn = actions[action];
        if (fn) fn();
    },

    // 通过 desktop-layout 切换桌面图标显示（保留右键菜单）
    // 不用 show-desktop-icons：它会让 nemo-desktop 退出，连右键菜单一起消失
    _toggleDesktopIcons: function() {
        try {
            let nemoSettings = new Gio.Settings({ schema_id: "org.nemo.desktop" });
            // 兼容之前版本把 show-desktop-icons 设成 false 的用户，先恢复桌面接管
            try {
                if (!nemoSettings.get_boolean("show-desktop-icons")) {
                    nemoSettings.set_boolean("show-desktop-icons", true);
                }
            } catch (e) {}
            let current = nemoSettings.get_string("desktop-layout");
            let showing = (current === "false::false");
            if (showing) {
                let restore = this._savedDesktopLayout;
                if (!restore || restore === "false::false") {
                    restore = "true::false";
                }
                nemoSettings.set_string("desktop-layout", restore);
                // nemo-desktop 可能已退出，尝试拉起；已在运行时它会自行退出，不影响
                try {
                    Util.spawnCommandLine("nemo-desktop");
                } catch (e) {}
            } else {
                this._savedDesktopLayout = current;
                nemoSettings.set_string("desktop-layout", "false::false");
            }
        } catch (e) {
            global.log("ShutdownMenu-change: failed to toggle desktop icons: " + e.message);
        }
    },

    // 滚轮事件：悬停时切换工作区（需 scroll_switch 开启）
    _on_scroll_event: function(actor, event) {
        if (!this.scroll_switch) {
            return true;
        }
        if (this.menu && this.menu.isOpen) {
            return true;
        }

        let direction = event.get_scroll_direction();
        // 忽略触摸板的平滑滚动
        if (direction == Clutter.ScrollDirection.SMOOTH) {
            return true;
        }

        let wsManager = global.workspace_manager;
        let current_index = wsManager.get_active_workspace_index();
        let n_workspaces = wsManager.n_workspaces;

        if (n_workspaces < 2) {
            return true;
        }

        if (direction == Clutter.ScrollDirection.UP) {
            let target_index = (current_index - 1 + n_workspaces) % n_workspaces;
            wsManager.get_workspace_by_index(target_index).activate(global.get_current_time());
        }
        else if (direction == Clutter.ScrollDirection.DOWN) {
            let target_index = (current_index + 1) % n_workspaces;
            wsManager.get_workspace_by_index(target_index).activate(global.get_current_time());
        }
        return true;
    },

    // ============================================================
    // 场景预设（右键菜单）
    // ============================================================

    // 注册右键菜单的 open 事件，每次展开时重建 Scenes 子菜单
    // 这样无需依赖 DBus 通知，也能看到最新保存的场景
    _initSceneMenu: function() {
        this._applet_context_menu.connect('open-state-changed', (menu, open) => {
            if (open) this._buildSceneSubmenu();
        });

        this._buildSceneSubmenu();
    },

    // 从 ~/.local/share/ShutdownMenu-change@yoo/scenes.json 读取场景
    // 带 mtime 缓存，文件未变时直接返回上次的解析结果
    _readScenesFile: function() {
        try {
            let path = GLib.get_user_data_dir() + SCENES_REL_PATH;
            let file = Gio.file_new_for_path(path);
            let info;
            try {
                info = file.query_info('time::modified',
                    Gio.FileQueryInfoFlags.NONE, null);
            } catch (e) {
                this._scenesCache = { mtime: 0, data: [] };
                return [];
            }
            let mtime = info.get_attribute_uint64('time::modified');
            if (this._scenesCache && this._scenesCache.mtime === mtime) {
                return this._scenesCache.data;
            }
            let [ok, contents] = file.load_contents(null);
            if (!ok) return [];
            let text = '';
            try {
                text = new TextDecoder('utf-8').decode(contents);
            } catch (e) {
                text = imports.byteArray.ByteArray.toString(contents);
            }
            let data = JSON.parse(text);
            if (!Array.isArray(data)) data = [];
            this._scenesCache = { mtime: mtime, data: data };
            return data;
        } catch (e) {
            return [];
        }
    },

    // 销毁旧子菜单并重建（先 removeMenuItem 再 destroy，否则残留引用）
    // 子菜单内容 = [默认场景（可选）] + 已保存的场景
    _buildSceneSubmenu: function() {
        if (this._sceneSubmenu) {
            try { this._applet_context_menu.removeMenuItem(this._sceneSubmenu); }
            catch (e) {}
            try { this._sceneSubmenu.destroy(); }
            catch (e) {}
            this._sceneSubmenu = null;
        }

        let presets = this._readScenesFile();

        this._sceneSubmenu = new PopupMenu.PopupSubMenuMenuItem(_("Scenes"));

        let entries = [];
        if (this.show_default_in_context !== false) {
            entries.push({ name: _("Default"), _isDefault: true });
        }
        presets.forEach(p => {
            if (p && p.name) entries.push(p);
        });

        if (entries.length === 0) {
            let item = new PopupMenu.PopupMenuItem(_("No scenes saved"));
            item.setSensitive(false);
            this._sceneSubmenu.menu.addMenuItem(item);
        } else {
            entries.forEach(p => {
                let item = new PopupMenu.PopupMenuItem(p.name);
                item.connect('activate', () => this._confirmSceneSwitch(p));
                this._sceneSubmenu.menu.addMenuItem(item);
            });
        }

        // 位置 0 = 最顶；不支持位置参数时回退到末尾
        try {
            this._applet_context_menu.addMenuItem(this._sceneSubmenu, 0);
        } catch (e) {
            this._applet_context_menu.addMenuItem(this._sceneSubmenu);
        }
    },

    // 从当前类属性构造场景快照对象（键与场景文件一致）
    _currentSnapshot: function() {
        let snap = {};
        for (let key in SCENE_PROP_MAP) {
            snap[key] = this[SCENE_PROP_MAP[key]];
        }
        return snap;
    },

    // 只遍历 ref（已保存场景）的键，忽略 ref 中不存在的键，避免老场景文件误判
    // custom_items 逐项比 name/icon/command/pinned，其余键直接比
    _snapshotEquals: function(ref, cur) {
        for (let key in ref) {
            if (key === 'scroll_switch' || key === 'middle_click_action') continue;
            if (key === 'custom_items') {
                let r = ref[key] || [];
                let c = cur[key] || [];
                if (r.length !== c.length) return false;
                for (let j = 0; j < r.length; j++) {
                    let ri = r[j] || {};
                    let ci = c[j] || {};
                    if (ri.name !== ci.name || ri.command !== ci.command ||
                        ri.icon !== ci.icon || ri.pinned !== ci.pinned) {
                        return false;
                    }
                }
            } else if (cur[key] !== ref[key]) {
                return false;
            }
        }
        return true;
    },

    // 当前设置是否与"当前激活场景"的快照不一致（即存在未保存的修改）
    // 激活场景名为空时以 DEFAULT_SNAPSHOT 为基准；激活场景已不存在则视为不脏
    _isSceneDirty: function() {
        let activeName = '';
        try { activeName = this._active_scene_name || ''; } catch (e) {}
        let ref;
        if (!activeName) {
            ref = DEFAULT_SNAPSHOT;
        } else {
            let scenes = this._readScenesFile();
            let found = null;
            for (let i = 0; i < scenes.length; i++) {
                if (scenes[i] && scenes[i].name === activeName) {
                    found = scenes[i];
                    break;
                }
            }
            if (!found) return false;
            try {
                ref = JSON.parse(found.data || '{}');
            } catch (e) {
                return false;
            }
        }
        return !this._snapshotEquals(ref, this._currentSnapshot());
    },

    // 把当前设置覆盖保存到"当前激活场景"；无激活场景或找不到对应场景时返回 false
    _saveCurrentToActiveScene: function() {
        let activeName = '';
        try { activeName = this._active_scene_name || ''; } catch (e) {}
        if (!activeName) return false;

        let scenes = this._readScenesFile();
        let idx = -1;
        for (let i = 0; i < scenes.length; i++) {
            if (scenes[i] && scenes[i].name === activeName) {
                idx = i;
                break;
            }
        }
        if (idx < 0) return false;

        try {
            scenes[idx].data = JSON.stringify(this._currentSnapshot());
            if (!this._writeScenesFile(scenes)) return false;
            this._scenesCache = null;
            return true;
        } catch (e) {
            global.logError('ShutdownMenu-change: save to active scene failed: ' + e.message);
            return false;
        }
    },

    // 覆盖写入场景文件（UTF-8），返回是否成功
    // TextEncoder 需 GJS >= 1.58，老环境回退到 byteArray，与读取侧回退方式对齐
    _writeScenesFile: function(scenes) {
        let path = GLib.get_user_data_dir() + SCENES_REL_PATH;
        let file = Gio.file_new_for_path(path);
        let text = JSON.stringify(scenes);
        let bytes;
        try {
            bytes = new TextEncoder().encode(text);
        } catch (e) {
            bytes = imports.byteArray.ByteArray.fromString(text);
        }
        try {
            let [ok] = file.replace_contents(bytes, null, false,
                Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            if (!ok) {
                global.logError('ShutdownMenu-change: failed to write scenes file: ' + path);
                return false;
            }
        } catch (e) {
            global.logError('ShutdownMenu-change: failed to write scenes file: ' + e.message);
            return false;
        }
        // 与 Python 侧一致：场景文件仅用户可读写（目录 0700 由 Python 侧保证）
        try {
            file.set_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_MODE, 0o600,
                Gio.FileQueryInfoFlags.NONE, null);
        } catch (e) {}
        return true;
    },

    // 用文件中的最新内容替换传入的 preset
    // 胶囊按钮 / 右键子菜单会把场景数据快照在构建菜单时，保存后不会自动刷新，
    // 必须在使用前重新读盘，否则会应用旧快照（表现为"保存了但切回来修改又没了"）
    _resolveSceneData: function(preset) {
        if (!preset || !preset.name || preset._isDefault) return preset;
        let scenes = this._readScenesFile();
        for (let i = 0; i < scenes.length; i++) {
            if (scenes[i] && scenes[i].name === preset.name) return scenes[i];
        }
        return preset;
    },

    // 切换场景入口：检测到未保存修改时先弹确认框
    // 选项：保存并切换（仅当有激活场景）/ 放弃修改并切换 / 取消
    _confirmSceneSwitch: function(preset) {
        preset = this._resolveSceneData(preset);
        if (!this._isSceneDirty()) {
            this._applyScene(preset);
            return;
        }

        let activeName = '';
        try { activeName = this._active_scene_name || ''; } catch (e) {}
        let targetName = (preset && preset.name) ? preset.name : _("Default");

        // 先收起弹出菜单，避免与模态框冲突
        try { this.menu.close(); } catch (e) {}

        let dialog = new ModalDialog.ModalDialog();
        let dismiss = () => { try { dialog.close(); } catch (e) {} };

        let content = new St.BoxLayout({
            vertical: true,
            style: 'padding: 8px 12px; spacing: 6px; max-width: 360px;'
        });
        content.add_child(new St.Label({
            text: _("Current settings have unsaved changes."),
            style: 'font-weight: bold;'
        }));
        content.add_child(new St.Label({
            text: _("Switching scenes will discard them.") + ' → ' + targetName,
            style: 'color: rgba(255,255,255,0.7);'
        }));
        dialog.contentLayout.add_child(content);

        let buttons = [];
        if (activeName) {
            buttons.push({
                label: _("Save and switch"),
                action: () => {
                    dismiss();
                    if (!this._saveCurrentToActiveScene()) {
                        global.logError('ShutdownMenu-change: failed to save settings to scene "' + activeName + '"');
                    }
                    this._applyScene(preset);
                },
                focused: true
            });
        }
        buttons.push({
            label: _("Discard and switch"),
            action: () => {
                dismiss();
                this._applyScene(preset);
            }
        });
        buttons.push({
            label: _("Cancel"),
            action: () => dismiss(),
            key: Clutter.KEY_Escape
        });
        dialog.setButtons(buttons);

        dialog.open();
    },

    // 应用场景：先同步类属性与设置值，再局部更新菜单（保持打开）
    // 注意 IN 方向绑定不会自动同步类属性，必须手动赋值
    _applyScene: function(preset) {
        let snapshot;
        if (preset && preset._isDefault) {
            snapshot = DEFAULT_SNAPSHOT;
        } else {
            try {
                snapshot = JSON.parse(preset.data || '{}');
            } catch (e) {
                return;
            }
        }
        // 抑制菜单重建，避免 settings.setValue 触发 _rebuildMenu -> createMenu 导致菜单收起
        let wasSuppressed = this._suppressRebuild;
        this._suppressRebuild = true;
        try {
            let propMap = SCENE_PROP_MAP;
            for (let key in snapshot) {
                // 兼容老场景文件：交互行为键不再应用（现为全局设置）
                if (key === 'scroll_switch' || key === 'middle_click_action') {
                    continue;
                }
                let prop = propMap[key];
                if (prop) {
                    this[prop] = snapshot[key];
                }
                try {
                    this.settings.setValue(key, snapshot[key]);
                } catch (e) {
                }
            }
            // icon_size 可能变了，清缓存防止旧值生效
            if ('icon_size' in snapshot) {
                this._panelIconSizeCache = 0;
            }
            this._updatePanelIcon();
            this._activeSceneName = preset.name || null;
            try {
                this.settings.setValue('_active_scene_name', preset.name || '');
            } catch (e) {}
            // 局部更新菜单分区，不重建整个菜单
            this._updateMenuSections();
            // 显式刷新胶囊高亮（callback 可能有异步延迟，这里兜底）
            if (this._segScenes) {
                this._updateCapsuleHighlight(this._segScenes);
            }
            // 延迟重新打开菜单，防止内容变化导致菜单收起
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, MENU_REOPEN_DELAY_MS, () => {
                try {
                    if (this.menu && !this.menu.isOpen) {
                        this.menu.open();
                    }
                } catch (e) {}
                return GLib.SOURCE_REMOVE;
            });
        } finally {
            // 恢复 _suppressRebuild（仅当调用前未抑制时）
            if (!wasSuppressed) {
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, SUPPRESS_RESTORE_DELAY_MS, () => {
                    this._suppressRebuild = false;
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    },

    // 菜单重建防抖：REBUILD_DEBOUNCE_MS 内的多次调用合并为一次
    // 场景应用时会有多个设置同时变更，避免重复构建菜单
    _rebuildMenu: function() {
        if (this._suppressRebuild) return;
        if (this._rebuildMenuId) {
            GLib.source_remove(this._rebuildMenuId);
            this._rebuildMenuId = 0;
        }
        this._rebuildMenuId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REBUILD_DEBOUNCE_MS, () => {
            this._rebuildMenuId = 0;
            // 触发时可能已进入抑制（如场景应用中途），二次检查
            if (this._suppressRebuild) return GLib.SOURCE_REMOVE;
            this.createMenu();
            return GLib.SOURCE_REMOVE;
        });
    }
};

function main(metadata, orientation, panel_height, instanceId) {
    return new MyApplet(metadata, orientation, panel_height, instanceId);
}