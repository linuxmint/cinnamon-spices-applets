// org.healthtick.Service 的非同步 D-Bus 客戶端，介面對齊 StateMachine 的 ports.db。
// 所有呼叫皆非同步、不阻塞合成器；失敗只記日誌並呼叫 onError，不丟例外。
//
// session id：startSession() 回傳「ticket」。D-Bus 回覆前，依賴該 session 的呼叫
// （endWork／startBreak／endBreak）會排隊，回覆後依序送出；StateMachine 把 ticket 當不透明值。
// 計數（今日完成／今日跳過）由本地快取同步回答，寫入後再非同步向服務對帳。

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

var BUS_NAME = 'org.healthtick.Service';
var OBJECT_PATH = '/org/healthtick/Service';
var IFACE = 'org.healthtick.Service1';
const TIMEOUT_MS = 5000;

var DbClient = class DbClient {
    constructor(conn, onError) {
        this._conn = conn;
        this._onError = onError || (() => {});
        this._count = 0;
        this._skips = 0;
    }

    call(method, params, replyType, cb) {
        this._conn.call(BUS_NAME, OBJECT_PATH, IFACE, method, params,
            replyType ? new GLib.VariantType(replyType) : null, Gio.DBusCallFlags.NONE, TIMEOUT_MS, null,
            (conn, res) => {
                try {
                    const reply = conn.call_finish(res);
                    if (cb) cb(null, reply.deepUnpack());
                } catch (e) {
                    this._onError(`${method}: ${e.message}`);
                    if (cb) cb(e);
                }
            });
    }

    // ---- 計數對帳 ----
    refreshCounts(cb) {
        this.call('TodayCount', null, '(i)', (e, r) => { if (!e) this._count = r[0]; });
        this.call('TodaySkipCount', null, '(i)', (e, r) => { if (!e) this._skips = r[0]; if (cb) cb(); });
    }
    todayCount() { return this._count; }
    todaySkipCount() { return this._skips; }

    // ---- session ----
    startSession(workMinutes, breakSeconds, dailyGoal) {
        const ticket = { id: null, failed: false, pending: [] };
        this.call('StartSession', GLib.Variant.new_tuple([
            GLib.Variant.new_int32(workMinutes), GLib.Variant.new_int32(breakSeconds), GLib.Variant.new_int32(dailyGoal)]),
        '(x)', (e, r) => {
            if (e) { ticket.failed = true; ticket.pending = []; return; }
            ticket.id = r[0];
            const q = ticket.pending; ticket.pending = [];
            for (const fn of q) fn(ticket.id);
        });
        return ticket;
    }

    _withSession(ticket, fn) {
        if (!ticket || ticket.failed) return;
        if (ticket.id !== null) fn(ticket.id); else ticket.pending.push(fn);
    }

    endWork(t) { this._withSession(t, id => this.call('EndWork', GLib.Variant.new_tuple([GLib.Variant.new_int64(id)]), null)); }
    startBreak(t) { this._withSession(t, id => this.call('StartBreak', GLib.Variant.new_tuple([GLib.Variant.new_int64(id)]), null)); }

    endBreak(t, actualSeconds, skipped) {
        if (skipped) this._skips++;
        this._withSession(t, id => this.call('EndBreak', GLib.Variant.new_tuple([
            GLib.Variant.new_int64(id),
            GLib.Variant.new_int32(actualSeconds === null || actualSeconds === undefined ? -1 : actualSeconds),
            GLib.Variant.new_boolean(!!skipped)]), null, () => this.refreshCounts()));
    }

    addRecord() {
        this._count++;
        this.call('AddRecord', GLib.Variant.new_tuple([GLib.Variant.new_string('')]), null, () => this.refreshCounts());
    }

    closeTodayOrphanSessions() { this.call('CloseTodayOrphanSessions', null, null); }

    // ---- 計時狀態 ----
    saveTimerState(phase, targetEpoch, pausedRemaining) {
        this.call('SaveTimerState', GLib.Variant.new_tuple([
            GLib.Variant.new_string(phase), GLib.Variant.new_int64(targetEpoch), GLib.Variant.new_int64(pausedRemaining)]), null);
    }
    clearTimerState() { this.call('ClearTimerState', null, null); }

    /** 非同步；cb(saved|null)，saved = {phase, pausedRemaining|null, saveDate}。 */
    loadTimerState(cb) {
        this.call('LoadTimerState', null, '(sxxs)', (e, r) => {
            if (e) return cb(null);
            cb({ phase: r[0], pausedRemaining: r[2] < 0 ? null : Number(r[2]), saveDate: r[3] });
        });
    }

    getConfig(key, def, cb) {
        this.call('GetConfig', GLib.Variant.new_tuple([GLib.Variant.new_string(key), GLib.Variant.new_string(def)]), '(s)',
            (e, r) => cb(e ? def : r[0]));
    }
    getAllConfig(cb) { this.call('GetAllConfig', null, '(a{ss})', (e, r) => cb(e ? null : r[0])); }
    setConfig(key, value, cb) {
        this.call('SetConfig', GLib.Variant.new_tuple([GLib.Variant.new_string(key), GLib.Variant.new_string(String(value))]),
            null, cb);
    }
};

/**
 * 確保服務在執行：bus 上已有人持有名稱（例如上一個 applet 實例啟動的）就直接沿用，否則自己啟動子行程。
 * argv 為 null 時不啟動。cb(ok)。回傳 {stop()}：只結束由本函式啟動的子行程，沿用的不動。
 */
var ensureService = function(conn, argv, env, cb) {
    let proc = null;
    let done = false;
    let watchId = 0;
    let timeoutId = 0;
    const finish = ok => {
        if (done) return;
        done = true;
        if (watchId) { Gio.bus_unwatch_name(watchId); watchId = 0; }
        if (timeoutId) { GLib.source_remove(timeoutId); timeoutId = 0; }
        cb(ok);
    };
    const spawnFallback = () => {
        if (done) return;
        if (!argv) return finish(false);
        try {
            const launcher = new Gio.SubprocessLauncher({ flags: Gio.SubprocessFlags.NONE });
            for (const k in env) launcher.setenv(k, env[k], true);
            proc = launcher.spawnv(argv);
        } catch (e) { finish(false); }
    };
    watchId = Gio.bus_watch_name_on_connection(conn, BUS_NAME, Gio.BusNameWatcherFlags.NONE,
        () => finish(true), null);
    // 名稱已被持有 → watch 回呼會 finish(true)；否則啟動子行程
    conn.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
        GLib.Variant.new_tuple([GLib.Variant.new_string(BUS_NAME)]), new GLib.VariantType('(b)'),
        Gio.DBusCallFlags.NONE, 2000, null, (c, res) => {
            try {
                if (c.call_finish(res).deepUnpack()[0] || done) return;
            } catch (e) { return finish(false); }
            spawnFallback();
        });
    timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => { timeoutId = 0; finish(false); return GLib.SOURCE_REMOVE; });
    return {
        stop() {
            // applet 移除時：取消等待中的 watch／逾時計時器，並結束自己啟動的子行程（沿用的服務不動）
            if (watchId) { Gio.bus_unwatch_name(watchId); watchId = 0; }
            if (timeoutId) { GLib.source_remove(timeoutId); timeoutId = 0; }
            done = true;
            if (proc) { proc.force_exit(); proc = null; }
        },
    };
};
