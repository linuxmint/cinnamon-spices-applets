// update_manager.js — 顶栏"更新管理器"按钮的数据层。
// 定期跑 scripts/update_check.py（APT + Cinnamon spice + Flatpak，口径同 mintupdate
// 托盘），把可用更新数推给按钮：无更新用普通盾牌图标 + "更新管理器"提示，
// 有更新用带圆点图标 + "N 项更新可用"提示。点击打开 mintupdate 窗口。
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Mainloop = imports.mainloop;
const Gettext = imports.gettext;
const ByteArray = imports.byteArray;
const C = require('./constants');
const { UUID, UPDATE_POLL_INTERVAL_SEC, UPDATE_FIRST_DELAY_SEC } = C;

const ICON_UPDATES = ['mintupdate-updates-available-symbolic',
                      'software-update-available-symbolic'];
const ICON_NORMAL = ['mintupdate-up-to-date-symbolic',
                     'system-software-update-symbolic'];

function UpdateManagerController(applet) {
    this._applet = applet;
    this._count = 0;
    this._timerId = 0;
    this._pollId = 0;
    this._guardId = 0;
    this._inFlight = false;
    this._lastRefreshAt = 0;
    this._started = false;
    this._icon = null;
    this._tip = null;
    this._trayHidden = false;
    this._trayInitPending = false;
    this._trayOriginal = null;
    this._openGraceUntil = 0;
}

UpdateManagerController.prototype = {
    __proto__: null,

    // 首次延迟启动，避开 applet 初始化高峰；ID 登记，destroy 时逐个移除
    start: function() {
        if (this._started) return;
        this._started = true;
        let self = this;
        this._timerId = Mainloop.timeout_add(UPDATE_FIRST_DELAY_SEC * 1000, function() {
            self._timerId = 0;
            self.refresh();
            self._pollId = Mainloop.timeout_add(UPDATE_POLL_INTERVAL_SEC * 1000, function() {
                self.refresh();
                return true;
            });
            return false;
        });
    },

    _scriptPath: function() {
        try {
            let dir = (this._applet._appletMetadata && this._applet._appletMetadata.path)
                ? this._applet._appletMetadata.path
                : GLib.get_user_data_dir() + '/cinnamon/applets/' + UUID;
            return dir + '/scripts/update_check.py';
        } catch (e) {
            return null;
        }
    },

    refresh: function() {
        if (this._inFlight) return;
        let script = this._scriptPath();
        if (!script) return;
        this._inFlight = true;
        this._lastRefreshAt = Date.now();
        let self = this;
        // spice 缓存过期时脚本会联网刷新，给足超时（正常 3 秒内返回）
        this._applet._runCmd(['python3', script], function(out) {
            self._inFlight = false;
            let data = null;
            try { data = JSON.parse((out || '').trim()); } catch (e) {}
            if (!data || typeof data.total !== 'number') return;
            self._count = data.total;
            self._applyUI();
            // 轮询顺带兜底：托盘进程若被重新拉起（如从菜单启动），再次清掉
            self._enforceTrayHidden();
        }, 90000);
    },

    // 打开菜单时调用：装上更新后不必等下一次 10 分钟轮询，但也不能每次开合都跑
    //（脚本约 3 秒），默认 15 秒内只允许一次
    refreshIfStale: function(minIntervalSec) {
        let now = Date.now();
        if (now - this._lastRefreshAt < (minIntervalSec || 15) * 1000) return;
        this.refresh();
    },

    // 顶栏按钮重建时重新绑定新 actor；旧 actor 已销毁，更新时 try 包住
    bindUI: function(icon, tip) {
        this._icon = icon;
        this._tip = tip;
        this._applyUI();
    },

    _applyUI: function() {
        let hasUpdates = this._count > 0;
        let platform = this._applet._platform;
        if (this._icon) {
            try {
                this._icon.set_icon_name(platform.icon(
                    hasUpdates ? ICON_UPDATES : ICON_NORMAL,
                    hasUpdates ? 'software-update-available-symbolic'
                               : 'system-software-update-symbolic'));
            } catch (e) {}
        }
        if (this._tip) {
            try { this._tip.set_text(this._tooltipText(hasUpdates)); } catch (e) {}
        }
    },

    _tooltipText: function(hasUpdates) {
        if (!hasUpdates) return C._("Update Manager");
        try {
            return Gettext.dngettext(UUID, "%d update available",
                                     "%d updates available", this._count)
                           .replace('%d', String(this._count));
        } catch (e) {
            return this._count + C._(" updates available");
        }
    },

    // ===== 系统托盘接管 =====
    // 顶栏按钮可见时把 mintupdate 的 hide-systray 置 true（托盘只在有更新/出错时出现，
    // 常态不显示）；按钮隐藏/移除时把用户原来的值写回去。
    // 原值存缓存文件：applet 重载后仍能知道"是不是我们改的"，不会把用户自己的设置当成原值。
    _traySettings: function() {
        try {
            return new Gio.Settings({ schema_id: 'com.linuxmint.updates' });
        } catch (e) {
            return null;
        }
    },

    _loadTrayState: function() {
        try {
            let f = Gio.File.new_for_path(C.MINTUPDATE_SYSTRAY_FILE);
            if (!f.query_exists(null)) return null;
            let [ok, data] = f.load_contents(null);
            if (!ok || !data) return null;
            let d = JSON.parse(ByteArray.toString(data));
            return (typeof d.original === 'boolean') ? d : null;
        } catch (e) {
            return null;
        }
    },

    _saveTrayState: function(original, shouldRun) {
        try {
            let f = Gio.File.new_for_path(C.MINTUPDATE_SYSTRAY_FILE);
            f.replace_contents(JSON.stringify({
                original: original, shouldRun: !!shouldRun }),
                null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (e) {}
    },

    _clearTrayState: function() {
        try {
            let f = Gio.File.new_for_path(C.MINTUPDATE_SYSTRAY_FILE);
            if (f.query_exists(null)) f.delete(null);
        } catch (e) {}
    },

    // 有更新管理器窗口时不杀进程（可能正在装更新）；只处理纯托盘进程
    _mintupdateWindowOpen: function() {
        try {
            let actors = global.get_window_actors();
            for (let i = 0; i < actors.length; i++) {
                let mw = actors[i].meta_window;
                if (!mw) continue;
                let cls = '';
                try { cls = String(mw.get_wm_class() || '').toLowerCase(); } catch (e) {}
                if (!cls) { try { cls = String(mw.get_wm_class_instance() || '').toLowerCase(); } catch (e2) {} }
                if (cls.indexOf('mintupdate') !== -1) return true;
            }
        } catch (e) {}
        return false;
    },

    // hide-systray 只在"没有更新"时隐藏托盘；有更新时 mintupdate 仍会显示图标。
    // 按钮在顶栏时直接停掉托盘进程，才能做到"完全不出现"。
    _enforceTrayHidden: function() {
        if (!this._trayHidden) return;
        // 刚点按钮拉起窗口时给 15 秒宽限，避免窗口还没映射就被当成纯托盘进程杀掉
        if (Date.now() < this._openGraceUntil) return;
        if (this._mintupdateWindowOpen()) return;
        this._applet._spawnDetached(['pkill', '-x', 'mintupdate']);
    },

    // 恢复时按原状态拉起托盘实例（与登录自启用同一个 launcher）；
    // 先确认没有别的实例在跑，避免开两个
    _launchTray: function() {
        let applet = this._applet;
        applet._runCmd(['pgrep', '-x', 'mintupdate'], function(out) {
            if ((out || '').trim()) return;
            applet._spawnDetached(['mintupdate-launcher']);
        }, 5000);
    },

    // 更新管理器是否配置为登录自启（决定关闭按钮后要不要把托盘拉回来）。
    // 用户自启覆盖项优先，其次系统 autostart。
    _autostartEnabled: function() {
        try {
            let user = Gio.File.new_for_path(
                GLib.get_user_config_dir() + '/autostart/mintupdate.desktop');
            if (user.query_exists(null)) {
                let [ok, data] = user.load_contents(null);
                if (ok && data) {
                    let txt = ByteArray.toString(data);
                    if (/^\s*Hidden\s*=\s*true/mi.test(txt)) return false;
                    if (/^\s*X-GNOME-Autostart-enabled\s*=\s*false/mi.test(txt)) return false;
                }
                return true;
            }
            return Gio.File.new_for_path('/etc/xdg/autostart/mintupdate.desktop')
                .query_exists(null);
        } catch (e) {
            return false;
        }
    },

    // 托盘守卫：关掉管理器窗口后进程会留在托盘，60 秒内再清一次，
    // 避免图标在两次更新检查之间（最长 10 分钟）一直挂着
    _startGuard: function() {
        if (this._guardId) return;
        let self = this;
        this._guardId = Mainloop.timeout_add(60000, function() {
            self._enforceTrayHidden();
            return true;
        });
    },

    _stopGuard: function() {
        if (!this._guardId) return;
        try { Mainloop.source_remove(this._guardId); } catch (e) {}
        this._guardId = 0;
    },

    syncTray: function(hidden) {
        this._trayHidden = hidden;
        let s = this._traySettings();
        if (!s) return;
        let self = this;
        try {
            if (hidden) {
                let state = this._loadTrayState();
                if (state) {
                    if (!s.get_boolean('hide-systray')) s.set_boolean('hide-systray', true);
                    this._startGuard();
                    this._enforceTrayHidden();
                    return;
                }
                if (this._trayInitPending) return;
                this._trayInitPending = true;
                // 首次接管：先确认托盘进程是否在跑，只有原本就在跑，恢复时才拉起
                this._applet._runCmd(['pgrep', '-x', 'mintupdate'], function(out) {
                    self._trayInitPending = false;
                    if (!self._trayHidden) return;
                    let running = !!(out || '').trim();
                    // 记住用户原值（即使已经是 true，恢复时也原样写回）。
                    // shouldRun 同时看进程与自启配置：applet 可能比 mintupdate 先启动，
                    // 只按进程判断会把"本应自启"误记成不需要恢复。
                    let shouldRun = running || self._autostartEnabled();
                    self._saveTrayState(s.get_boolean('hide-systray'), shouldRun);
                    if (!s.get_boolean('hide-systray')) s.set_boolean('hide-systray', true);
                    self._startGuard();
                    if (shouldRun) self._enforceTrayHidden();
                }, 5000);
            } else {
                this._stopGuard();
                let state = this._loadTrayState();
                if (!state) return;   // 没接管过：不动用户设置
                // 只回写我们改过的值；用户中途手动改过 hide-systray 就不覆盖
                if (s.get_boolean('hide-systray')) {
                    s.set_boolean('hide-systray', state.original);
                }
                this._clearTrayState();
                this._trayOriginal = null;
                if (state.shouldRun) this._launchTray();
            }
        } catch (e) {
            this._trayInitPending = false;
            global.logError("QS update tray: " + e.message);
        }
    },

    open: function() {
        let applet = this._applet;
        applet._ignoreClose = false;
        this._openGraceUntil = Date.now() + 15000;
        try { applet.menu.close(); } catch (e) {}
        applet._spawnDetached(['mintupdate']);
    },

    // 按钮从顶栏移除时停掉轮询；再次启用时 start() 会重新拉起
    stop: function() {
        if (this._timerId) {
            try { Mainloop.source_remove(this._timerId); } catch (e) {}
            this._timerId = 0;
        }
        if (this._pollId) {
            try { Mainloop.source_remove(this._pollId); } catch (e) {}
            this._pollId = 0;
        }
        this._started = false;
    },

    destroy: function() {
        // applet 被移除且按钮本来在接管托盘：恢复用户原设置，避免托盘永久消失
        this.syncTray(false);
        this.stop();
        this._stopGuard();
        this._icon = null;
        this._tip = null;
    }
};

module.exports = UpdateManagerController;
