const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const MessageTray = imports.ui.messageTray;

// 勿扰模式：不弹横幅、不响提示音，但通知仍进入通知列表。
//
// 不能用 org.cinnamon.desktop.notifications / display-notifications：
// 那个开关为 false 时 messageTray 会把待显示通知直接 destroy（见
// messageTray.js _updateState），通知不会进列表，与"静默收录"相反。
//
// 这里改为在显示环节截停：临时接管 MessageTray 实例的 _showNotification，
// 走完原流程（取队首、挂进 bin）后立即按"已显示并隐藏"收尾，
// 由 _hideNotificationCompleted 发出 notify-applet-update → 列表收到通知。
// 横幅恒为 opacity 0，声音用 soundManager.play 的同步空实现挡掉。
// 只在勿扰模式开启时接管，关闭/卸载时原样还原。
function FocusModeController(applet) {
    this._applet = applet;
    this._on = false;
    this._tray = null;
    this._patchedFn = null;
    this._origShow = null;
}

FocusModeController.prototype = {
    __proto__: null,

    available: function() {
        try {
            let tray = Main.messageTray;
            return !!(tray && typeof tray._showNotification === 'function' &&
                      MessageTray.State && typeof MessageTray.State.HIDDEN === 'number');
        } catch (e) {
            return false;
        }
    },

    isOn: function() {
        return this._on;
    },

    // 开启/关闭。返回 false 表示接管失败（调用方不改变开关外观）
    set: function(on) {
        if (on === this._on) return true;
        if (on) {
            if (!this._patch()) return false;
            this._on = true;
        } else {
            this._on = false;
            this._unpatch();
        }
        try { this._applet._settings.setValue('focus-mode-active', this._on); } catch (e) {}
        global.log("QS focus: " + (this._on ? "on (banners muted, list kept)" : "off"));
        return true;
    },

    toggle: function() {
        if (!this.set(!this._on)) return;
        this.syncUi();
    },

    syncUi: function() {
        try { this._applet._toggleMgr.setToggleState('focus', this._on); } catch (e) {}
    },

    // applet 启动时按持久化的状态接管（_init 里调），失败则退回关闭
    restore: function() {
        let want = false;
        try {
            if (this._applet._settings) want = !!this._applet._settings.getValue('focus-mode-active');
        } catch (e) {}
        if (!want) { this.syncUi(); return; }
        if (!this._patch()) {
            this._persist(false);
            this.syncUi();
            return;
        }
        this._on = true;
        this.syncUi();
    },

    _persist: function(on) {
        try {
            if (this._applet._settings) {
                this._applet._settings.setValue('focus-mode-active', on);
            }
        } catch (e) {
            global.logError("QS focus persist: " + e.message);
        }
    },

    _patch: function() {
        if (this._patchedFn) return true;
        if (!this.available()) return false;
        let tray = Main.messageTray;
        let self = this;
        let orig = tray._showNotification;
        let patched = function() {
            if (!self._on || self._patchedFn !== patched) return orig.call(this);
            try {
                FocusModeController._suppressOne(this, orig);
            } catch (e) {
                global.logError("QS focus intercept: " + e.message);
                try { orig.call(this); } catch (e2) {}
            }
        };
        this._origShow = orig;
        this._patchedFn = patched;
        this._tray = tray;
        tray._showNotification = patched;
        return true;
    },

    _unpatch: function() {
        let tray = this._tray;
        if (tray && this._patchedFn && tray._showNotification === this._patchedFn) {
            tray._showNotification = this._origShow;
        }
        this._tray = null;
        this._patchedFn = null;
        this._origShow = null;
    },

    // 卸载时只还原方法，不动持久化状态：勿扰模式要跨重载/注销保持
    destroy: function() {
        this._on = false;
        this._unpatch();
    }
};

// 截停一条通知：原流程跑完（拿到队首通知、放进隐藏的 bin），
// 立刻按"显示完成并已隐藏"收尾，让列表收到通知；全程不出声、不显示。
FocusModeController._suppressOne = function(tray, orig) {
    let sm = Main.soundManager;
    let hadPlay = !!(sm && typeof sm.play === 'function');
    let origPlay = hadPlay ? sm.play : null;
    try {
        if (hadPlay) sm.play = function() {};
        orig.call(tray);
    } finally {
        if (hadPlay) sm.play = origPlay;
    }
    // 停掉横幅的淡入动画（onComplete 会再去挂自动隐藏计时）
    try { tray._notificationBin.remove_all_transitions(); } catch (e) {}
    if (tray.bottomPositionSignal) {
        try { tray._notificationBin.disconnect(tray.bottomPositionSignal); } catch (e2) {}
        tray.bottomPositionSignal = 0;
    }
    // 直接进入 HIDDEN：_hideNotificationCompleted 发 notify-applet-update，
    // 通知被列表收下；同时把 _notificationBin 隐藏、child 置空
    tray._hideNotificationCompleted();
    // 队列里还有积压时接着处理（正常路径只在下一个通知到来时才重算状态）
    if (tray._notificationQueue && tray._notificationQueue.length > 0 &&
        tray._notificationState === MessageTray.State.HIDDEN) {
        Mainloop.idle_add(function() {
            try { tray._updateState(); } catch (e) {}
            return false;
        });
    }
};

module.exports = { FocusModeController: FocusModeController };
