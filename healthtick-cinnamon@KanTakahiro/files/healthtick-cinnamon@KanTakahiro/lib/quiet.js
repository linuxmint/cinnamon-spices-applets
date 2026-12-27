// 安靜時段／工作日／工作時間判斷（純邏輯，不依賴 Cinnamon／GLib）。對應上游 QuietHourPeriod 與 AppState 的
// currentActiveQuietReasons／updateQuietRemaining。星期一律用上游的 Calendar.weekday：1=週日 … 7=週六。
//
// 刻意不含：節假日（上游依中國國務院行事曆網路同步，與本專案目標環境不符，尚未決定替代方案）。

var REASON_NON_WORK_DAY = 'non_work_day';
var REASON_OUTSIDE_HOURS = 'outside_work_hours';

function parseHM(s) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
    if (!m) return null;
    const h = parseInt(m[1], 10), min = parseInt(m[2], 10);
    return h <= 23 && min <= 59 ? h * 60 + min : null;
}

function minutesOf(date) { return date.getHours() * 60 + date.getMinutes(); }
function weekdayOf(date) { return date.getDay() + 1; }

function periodActive(p, date) {
    if (p.weekdays && p.weekdays.length && !p.weekdays.includes(weekdayOf(date))) return false;
    const s = parseHM(p.start), e = parseHM(p.end);
    if (s === null || e === null) return false;
    const now = minutesOf(date);
    return s <= e ? (now >= s && now < e) : (now >= s || now < e);   // s>e：跨午夜
}

/** 從現在起到下一次 hhmm（分鐘數）的秒數；若此刻剛好等於則為隔天。 */
function secondsUntil(date, targetMin) {
    let diff = targetMin * 60 - (minutesOf(date) * 60 + date.getSeconds());
    if (diff <= 0) diff += 86400;
    return diff;
}

/** 資料服務的 config（字串）→ 安靜時段設定。壞掉的 JSON 一律退回預設，不丟例外。 */
function parseQuietConfig(c) {
    const json = (k, d) => { try { const v = JSON.parse(c[k]); return v === null || v === undefined ? d : v; } catch (e) { return d; } };
    let periods = json('quiet_hours', []);
    periods = Array.isArray(periods) ? periods.filter(p => p && typeof p.start === 'string' && typeof p.end === 'string') : [];
    let days = json('work_days', [2, 3, 4, 5, 6]);
    days = Array.isArray(days) ? days.filter(d => Number.isInteger(d) && d >= 1 && d <= 7) : [2, 3, 4, 5, 6];
    return {
        periods,
        workDays: days,
        workHoursEnabled: c.work_hours_enabled === '1',
        workStart: c.work_start_time || '09:00',
        workEnd: c.work_end_time || '18:00',
    };
}

/** 此刻有效的安靜原因（字串陣列，供「略過」比對）。 */
function activeReasons(q, date) {
    const r = [];
    if (!q.workDays.includes(weekdayOf(date))) r.push(REASON_NON_WORK_DAY);
    for (const p of q.periods) if (periodActive(p, date)) r.push(`qh:${p.start}-${p.end}`);
    if (q.workHoursEnabled && !periodActive({ start: q.workStart, end: q.workEnd }, date)) r.push(REASON_OUTSIDE_HOURS);
    return r;
}

/** 目前有效（且未被略過）的原因中，最近一個結束的時間點距現在幾秒；沒有則 0。 */
function remainingSeconds(q, date, reasons) {
    const ends = [];
    for (const p of q.periods) {
        if (reasons.includes(`qh:${p.start}-${p.end}`)) { const e = parseHM(p.end); if (e !== null) ends.push(secondsUntil(date, e)); }
    }
    if (reasons.includes(REASON_OUTSIDE_HOURS)) { const s = parseHM(q.workStart); if (s !== null) ends.push(secondsUntil(date, s)); }
    if (reasons.includes(REASON_NON_WORK_DAY)) {
        ends.push(86400 - (minutesOf(date) * 60 + date.getSeconds()));   // 到午夜
    }
    return ends.length ? Math.min(...ends) : 0;
}

/** StateMachine ports.quiet 的實作：{reasons, remaining}。remaining 以全部有效原因計（略過的由狀態機自行處理）。 */
function evaluate(q, date) {
    const reasons = activeReasons(q, date);
    return { reasons, remainingOf: rs => remainingSeconds(q, date, rs) };
}
