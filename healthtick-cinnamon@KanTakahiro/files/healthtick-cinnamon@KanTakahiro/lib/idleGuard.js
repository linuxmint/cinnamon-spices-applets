// 休息中偵測鍵鼠操作 → 暫停倒數（取代上游每秒輪詢 CGEventSource）。
// 語意（對應 BreakOverlay.monitorTick）：休息開始後 GRACE_MS 內不判定；之後使用者 3 秒內有操作就 hold，
// 停手滿 IDLE_MS 就 release。
// PoC 實測：add_user_active_watch 一次性、add_idle_watch 常駐 —— idle watch 只註冊一次，active watch 於 idle 後重註冊。
// 全部相依經注入（monitor、timeout），可用假物件測試。

var GRACE_MS = 4000;
var IDLE_MS = 3000;

var IdleGuard = class IdleGuard {
    /**
     * @param monitor Meta.IdleMonitor（add_idle_watch / add_user_active_watch / remove_watch / get_idletime）
     * @param setTimeout (ms, fn) => cancel()
     * @param hooks {hold(), release()}
     */
    constructor(monitor, setTimeout, hooks) {
        this._m = monitor;
        this._setTimeout = setTimeout;
        this._hooks = hooks;
        this._watches = new Set();
        this._activeId = 0;
        this._cancelGrace = null;
        this._running = false;
    }

    get running() { return this._running; }

    start() {
        this.stop();
        this._running = true;
        // 寬限期內不判定（避免按下「開始休息」的那一下就被當成操作）
        this._cancelGrace = this._setTimeout(GRACE_MS, () => {
            this._cancelGrace = null;
            if (!this._running) return;
            const idleId = this._m.add_idle_watch(IDLE_MS, () => {
                if (!this._running) return;
                this._hooks.release();
                this._armActive();
            });
            this._watches.add(idleId);
            // 註冊時已經在操作中（idle watch 只在「跨過門檻」時才響）
            if (this._m.get_idletime() < IDLE_MS) this._hooks.hold();
            this._armActive();
        });
    }

    _armActive() {
        if (this._activeId || !this._running) return;
        this._activeId = this._m.add_user_active_watch(() => {
            this._activeId = 0;     // 一次性：已失效
            if (this._running) this._hooks.hold();
        });
        this._watches.add(this._activeId);
    }

    stop() {
        this._running = false;
        if (this._cancelGrace) { this._cancelGrace(); this._cancelGrace = null; }
        for (const id of this._watches) this._m.remove_watch(id);   // 必須全部移除，否則洩漏（PoC 教訓）
        this._watches.clear();
        this._activeId = 0;
    }
};
