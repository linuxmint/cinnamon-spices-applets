// HealthTick 計時狀態機（純邏輯，不依賴 Cinnamon／Clutter／GLib）。
// 對應上游 upstream/Sources/AppState.swift（v1.6.32）的核心流程：
//   working → alerting → breaking → waiting → working，另有 paused、snooze、跳過、長休息、預告通知、狀態還原。
//
// 設計：
//  - 不內建計時器。呼叫端（applet）每秒呼叫 tick()；時間一律由 ports.now() 提供，因此可確定性測試，
//    睡眠喚醒後 tick() 依牆鐘時間重算，與上游一致。
//  - 所有副作用經 ports 注入：db（資料服務）、ui（遮罩／通知／音效）、now、today、random。
//  - sessionId 對狀態機是不透明值。真實 db 轉接層若是非同步，須回傳可排隊的 ticket 物件（見 README 備註）。
//  - 安靜時段／工作日／工作時間：由選用的 ports.quiet() 提供 {reasons, remaining(reasons)}；每次 tick 檢查，
//    有未被略過的原因就收掉目前階段並暫停，原因消失即開始新的工作段（對應上游 checkQuietHours）。
//  - 不含：節假日、跨日處理（restore 時跨日只做簡化重置）、設定自動儲存。徽章由資料服務判定。
//
// 與上游的刻意差異：startBreak/onBreakDone 也會呼叫 saveTimerState（以 "alerting" 持久化），
// 使休息中崩潰後重啟能回到「休息已到期」，而不是還原成舊的 working 狀態。

var Phase = {
    WORKING: 'working',
    ALERTING: 'alerting',
    BREAKING: 'breaking',
    WAITING: 'waiting',
    PAUSED: 'paused',
};

var DEFAULT_CONFIG = {
    workMinutes: 60,
    breakSeconds: 120,
    breakConfirm: true,
    dailyGoal: 8,
    reminders: [],
    longBreakEnabled: false,
    longBreakInterval: 4,
    longBreakSeconds: 900,
    preBreakNoticeEnabled: false,
    preBreakNoticeSeconds: 60,
    preBreakNoticeLongSeconds: 120,
    autoPauseOnGoal: false,
};

var StateMachine = class StateMachine {
    /**
     * @param ports {now(): ms, today(): 'YYYY-MM-DD', random?(n): int,
     *               db: {startSession, endWork, startBreak, endBreak, addRecord, todayCount, todaySkipCount,
     *                    saveTimerState(phase, targetEpoch|-1, pausedRemaining|-1),
     *                    loadTimerState() -> {phase, pausedRemaining|null, saveDate},
     *                    clearTimerState, closeTodayOrphanSessions},
     *               ui: {showAlert(reminder), showBreak(seconds, isLong, reminder), showWaiting(), hide(),
     *                    notifyPreBreak(secondsLeft, isLong), playAlertSound(), changed?(snapshot)},
     *               quiet?(): {reasons: string[], remaining(reasons): seconds}}
     */
    constructor(ports, config) {
        this.p = ports;
        this.config = Object.assign({}, DEFAULT_CONFIG, config || {});
        this.phase = Phase.WORKING;
        this.remainingSeconds = 0;
        this.snoozeActive = false;
        this.sessionId = null;
        this.completedCycles = 0;
        this.todayDone = 0;
        this.todaySkipCount = 0;
        this.goalAutoStopped = false;
        this.currentReminder = '';
        this.breakTotalSeconds = 0;
        this.breakIsLong = false;
        this._targetMs = 0;
        this._pausedRemaining = 0;
        this._pausedPhase = null;
        this._breakStartMs = null;
        this._heldSinceMs = null;
        this._preBreakNoticeFired = false;
        this._workEnded = false;
        this.inQuiet = false;
        this.quietRemaining = 0;
        this._skippedQuiet = new Set();   // 使用者按「繼續工作」略過的原因（原因消失即移除）
    }

    // ---------- 查詢 ----------
    get upcomingBreakIsLong() {
        const c = this.config;
        return c.longBreakEnabled && c.longBreakInterval > 0 &&
            this.completedCycles > 0 && this.completedCycles % c.longBreakInterval === 0;
    }

    get breakHeld() { return this._heldSinceMs !== null; }

    snapshot() {
        return {
            phase: this.phase,
            remainingSeconds: this.remainingSeconds,
            snoozeActive: this.snoozeActive,
            breakHeld: this.breakHeld,
            breakIsLong: this.breakIsLong,
            breakTotalSeconds: this.breakTotalSeconds,
            todayDone: this.todayDone,
            todaySkipCount: this.todaySkipCount,
            goalAutoStopped: this.goalAutoStopped,
            inQuiet: this.inQuiet,
            quietRemaining: this.quietRemaining,
            overtime: this._skippedQuiet.size > 0,
        };
    }

    // ---------- 驅動 ----------
    tick() {
        if (this.checkQuiet()) return;
        const now = this.p.now();
        if (this.phase === Phase.WORKING) {
            const oldVal = this.remainingSeconds;
            const newVal = Math.max(0, Math.floor((this._targetMs - now) / 1000));
            this.remainingSeconds = newVal;
            this._maybeFirePreBreakNotice(oldVal, newVal);
            if (newVal <= 0) this._onWorkDone();
        } else if (this.phase === Phase.BREAKING && !this.breakHeld) {
            this.remainingSeconds = Math.max(0, Math.floor((this._targetMs - now) / 1000));
            if (this.remainingSeconds <= 0) this._onBreakDone();
        } else {
            return;
        }
        this._changed();
    }

    // ---------- 安靜時段 ----------
    /** 重新評估安靜原因（tick 與設定變更時呼叫）。回傳目前是否處於安靜暫停。 */
    checkQuiet() {
        const q = this.p.quiet && this.p.quiet();
        if (!q) return false;
        this._skippedQuiet = new Set([...this._skippedQuiet].filter(r => q.reasons.includes(r)));
        const pending = q.reasons.filter(r => !this._skippedQuiet.has(r));
        if (pending.length && !this.inQuiet) {
            this._enterQuiet();
        } else if (!pending.length && this.inQuiet) {
            this.inQuiet = false;
            this.quietRemaining = 0;
            this.startWork();
            return false;
        }
        if (this.inQuiet) {
            this.quietRemaining = q.remaining(pending);
            this._changed();
        }
        return this.inQuiet;
    }

    _enterQuiet() {
        const db = this.p.db;
        if (this.phase === Phase.BREAKING) {
            // 乾淨地結束休息：不計完成、不算跳過
            const actual = this._breakStartMs === null ? null : Math.floor((this.p.now() - this._breakStartMs) / 1000);
            this.p.ui.hide();
            if (this.sessionId !== null) db.endBreak(this.sessionId, actual, false);
            this.sessionId = null;
        } else if (this.phase === Phase.ALERTING || this.phase === Phase.WAITING) {
            this.p.ui.hide();
        }
        if (this.sessionId !== null) { this._endWork(); this.sessionId = null; }
        this.inQuiet = true;
        this.snoozeActive = false;
        this.goalAutoStopped = false;
        this._pausedPhase = null;
        this._heldSinceMs = null;
        this._breakStartMs = null;
        this._pausedRemaining = 0;
        this.phase = Phase.PAUSED;
        this.remainingSeconds = 0;
        this._save();
    }

    /** 「繼續工作」：略過目前有效的所有安靜原因（加班）；原因結束後自動失效。 */
    continueWorking() {
        const q = this.p.quiet && this.p.quiet();
        if (!q) return;
        for (const r of q.reasons) this._skippedQuiet.add(r);
        if (this.inQuiet) {
            this.inQuiet = false;
            this.quietRemaining = 0;
            this.startWork();
        } else {
            this._changed();
        }
    }

    // ---------- 工作 ----------
    startWork() {
        this.goalAutoStopped = false;
        this._preBreakNoticeFired = false;
        this.snoozeActive = false;
        this.phase = Phase.WORKING;
        const secs = this.config.workMinutes * 60;
        this._targetMs = this.p.now() + secs * 1000;
        this.remainingSeconds = secs;
        this._openSession();
        this._save();
        this._changed();
    }

    _maybeFirePreBreakNotice(oldVal, newVal) {
        const c = this.config;
        if (!c.preBreakNoticeEnabled || this._preBreakNoticeFired) return;
        const isLong = this.upcomingBreakIsLong;
        const lead = isLong ? c.preBreakNoticeLongSeconds : c.preBreakNoticeSeconds;
        // 「跨過」門檻才通知；跨過的那一刻就是休息時（newVal==0）則不發，休息提醒本身即將出現。
        if (!(lead > 0 && oldVal > lead && newVal <= lead && newVal > 0)) return;
        this._preBreakNoticeFired = true;
        this.p.ui.notifyPreBreak(newVal, isLong);
    }

    _onWorkDone() {
        this.snoozeActive = false;
        this.currentReminder = this._pickReminder();
        this.p.ui.playAlertSound();
        if (this.config.breakConfirm) {
            this.phase = Phase.ALERTING;
            this.remainingSeconds = 0;
            this._save();
            this.p.ui.showAlert(this.currentReminder);
        } else {
            this._startBreak();
        }
    }

    // ---------- 提醒階段的三個出口 ----------
    confirmBreak() {
        if (this.phase !== Phase.ALERTING) return;
        this._startBreak();
        this._changed();
    }

    /** 跳過本次休息：記為 skipped（actual_seconds=0），直接回到工作。 */
    skipBreakFromAlert() {
        if (this.phase !== Phase.ALERTING) return;
        const db = this.p.db;
        this.p.ui.hide();
        if (this.sessionId !== null) {
            this._endWork();
            db.startBreak(this.sessionId);
            db.endBreak(this.sessionId, 0, true);
        }
        this.todaySkipCount = db.todaySkipCount();
        this.startWork();
    }

    /** 稍後提醒：不記任何紀錄、不增加跳過數，session 維持開啟。 */
    snoozeBreakFromAlert(minutes) {
        if (this.phase !== Phase.ALERTING) return;
        this.p.ui.hide();
        this.snoozeActive = true;
        this.phase = Phase.WORKING;
        this._targetMs = this.p.now() + minutes * 60 * 1000;
        this.remainingSeconds = minutes * 60;
        this._save();
        this._changed();
    }

    /** 使用者在提醒到期前已自行休息過。 */
    markBreakCompleted() {
        if (this.phase !== Phase.ALERTING) return;
        const db = this.p.db;
        this.p.ui.hide();
        if (this.sessionId !== null) {
            this._endWork();
            db.startBreak(this.sessionId);
            db.endBreak(this.sessionId, null, false);
        }
        this.completedCycles++;
        db.addRecord();
        this.todayDone = db.todayCount();
        this.sessionId = null;
        this._breakStartMs = null;
        this._afterBreakCycle();
    }

    /** 休息中強制結束（上游「連點三次跳過」）：記為 skipped，實際秒數為已休息時間，回到工作。 */
    forceEndBreak() {
        if (this.phase !== Phase.BREAKING) return;
        const actual = this._breakStartMs === null ? null : Math.floor((this.p.now() - this._breakStartMs) / 1000);
        this._heldSinceMs = null;
        this.p.ui.hide();
        if (this.sessionId !== null) this.p.db.endBreak(this.sessionId, actual, true);
        this.todaySkipCount = this.p.db.todaySkipCount();
        this.startWork();
    }

    manualBreak() {
        if (this.phase !== Phase.WORKING) return;
        if (this.sessionId !== null) this._endWork();
        this._startBreak();
        this._changed();
    }

    // ---------- 休息 ----------
    _startBreak() {
        this.phase = Phase.BREAKING;
        this._heldSinceMs = null;
        this._breakStartMs = this.p.now();
        this.breakIsLong = this.upcomingBreakIsLong;
        const secs = this.breakIsLong ? this.config.longBreakSeconds : this.config.breakSeconds;
        this.remainingSeconds = secs;
        this.breakTotalSeconds = secs;
        this._targetMs = this._breakStartMs + secs * 1000;
        this.currentReminder = this._pickReminder();
        if (this.sessionId !== null) {
            this._endWork();
            this.p.db.startBreak(this.sessionId);
        }
        this._save();
        this.p.ui.showBreak(secs, this.breakIsLong, this.currentReminder);
    }

    /** 休息中偵測到使用者操作：暫停休息倒數（由 IdleMonitor 驅動）。 */
    holdBreak() {
        if (this.phase !== Phase.BREAKING || this.breakHeld) return;
        this._heldSinceMs = this.p.now();
        this._changed();
    }

    /** 使用者停手：恢復休息倒數，暫停期間不計入。 */
    releaseBreak() {
        if (this.phase !== Phase.BREAKING || !this.breakHeld) return;
        this._targetMs += this.p.now() - this._heldSinceMs;
        this._heldSinceMs = null;
        this._changed();
    }

    _onBreakDone() {
        const db = this.p.db;
        this._heldSinceMs = null;
        this.phase = Phase.WAITING;
        this.remainingSeconds = 0;
        const actual = this._breakStartMs === null ? null : Math.floor((this.p.now() - this._breakStartMs) / 1000);
        if (this.sessionId !== null) db.endBreak(this.sessionId, actual, false);
        this.completedCycles++;
        db.addRecord();
        this.todayDone = db.todayCount();
        this._save();
        this.p.ui.showWaiting();
    }

    confirmReturn() {
        if (this.phase !== Phase.WAITING) return;
        this.p.ui.hide();
        this._afterBreakCycle();
    }

    _afterBreakCycle() {
        if (this.config.autoPauseOnGoal && this.todayDone >= this.config.dailyGoal) {
            this.sessionId = null;
            this.goalAutoStopped = true;
            this._pausedPhase = null;
            this.phase = Phase.PAUSED;
            this.remainingSeconds = 0;
            this._save();
            this._changed();
        } else {
            this.startWork();
        }
    }

    resumeFromGoalStop() {
        if (this.phase === Phase.PAUSED && this.goalAutoStopped) this.startWork();
    }

    // ---------- 暫停／重置 ----------
    togglePause() {
        if (this.inQuiet) return;   // 安靜時段不可手動繼續（用 continueWorking）
        if (this.phase === Phase.PAUSED && this._pausedPhase) {
            this.phase = this._pausedPhase;
            this._pausedPhase = null;
            this._targetMs = this.p.now() + this._pausedRemaining * 1000;
            this.remainingSeconds = this._pausedRemaining;
            this._save();
        } else if (this.phase === Phase.WORKING || this.phase === Phase.BREAKING) {
            this._pausedRemaining = this.remainingSeconds;
            this._pausedPhase = this.phase;
            this._heldSinceMs = null;
            this.phase = Phase.PAUSED;
            this._save();
        } else {
            return;
        }
        this._changed();
    }

    reset() {
        if (this.inQuiet) return;
        this.p.ui.hide();
        this._pausedPhase = null;
        this._heldSinceMs = null;
        if (this.sessionId !== null) {
            this._endWork();
            this.sessionId = null;
        }
        this.startWork();
    }

    // ---------- 持久化 ----------
    _save() {
        const db = this.p.db;
        switch (this.phase) {
        case Phase.WORKING:
            // snooze 倒數不是真正的工作時間，持久化成 alerting（重啟後休息即到期）
            db.saveTimerState(this.snoozeActive ? 'alerting' : 'working', -1, this.snoozeActive ? 0 : this.remainingSeconds);
            break;
        case Phase.PAUSED:
            db.saveTimerState('paused', -1, this._pausedRemaining);
            break;
        default:
            db.saveTimerState('alerting', -1, 0);
        }
    }

    /** 啟動時依持久化狀態還原。saved 由呼叫端非同步取得後傳入（省略則呼叫 db.loadTimerState()）。 */
    restore(saved) {
        const db = this.p.db;
        saved = saved || db.loadTimerState();
        if (saved.saveDate && saved.saveDate !== this.p.today()) {
            // 跨日：簡化處理（上游 handleDayChange 另含統計刷新、下班總結等，尚未實作）
            db.clearTimerState();
            this.completedCycles = 0;
            this.startWork();
            return;
        }
        db.closeTodayOrphanSessions();
        const secs = saved.pausedRemaining || 0;
        if (saved.phase === 'working' && secs > 0) {
            this.phase = Phase.WORKING;
            this.remainingSeconds = secs;
            this._targetMs = this.p.now() + secs * 1000;
            this._openSession();
            this._changed();
        } else if (saved.phase === 'paused' && secs > 0) {
            this.phase = Phase.PAUSED;
            this._pausedRemaining = secs;
            this._pausedPhase = Phase.WORKING;
            this.remainingSeconds = secs;
            this._changed();
        } else if (saved.phase === 'alerting') {
            this.currentReminder = this._pickReminder();
            if (this.config.breakConfirm) {
                // 還原的提醒需要自己的 session，之後的跳過／休息／完成才有地方記錄。
                // 工作段立即結束（work_end = work_start，0 分鐘）：真正的工作已記在被關閉的舊 session，不重複計算。
                this._openSession();
                this._endWork();
                this.phase = Phase.ALERTING;
                this.remainingSeconds = 0;
                this._save();
                this.p.ui.showAlert(this.currentReminder);
                this._changed();
            } else {
                this._openSession();
                this._startBreak();
                this._changed();
            }
        } else {
            this.startWork();
        }
    }

    // ---------- 內部 ----------
    _openSession() {
        this.sessionId = this.p.db.startSession(this.config.workMinutes, this.config.breakSeconds, this.config.dailyGoal);
        this._workEnded = false;
    }

    /** 每個 session 只結束一次工作段，避免重複 endWork 覆寫 work_end（會灌水工作分鐘）。 */
    _endWork() {
        if (this.sessionId === null || this._workEnded) return;
        this.p.db.endWork(this.sessionId);
        this._workEnded = true;
    }

    _pickReminder() {
        const r = this.config.reminders;
        if (!r || !r.length) return '';
        const rnd = this.p.random || (n => Math.floor(Math.random() * n));
        return r[rnd(r.length)];
    }

    _changed() {
        if (this.p.ui.changed) this.p.ui.changed(this.snapshot());
    }
};
