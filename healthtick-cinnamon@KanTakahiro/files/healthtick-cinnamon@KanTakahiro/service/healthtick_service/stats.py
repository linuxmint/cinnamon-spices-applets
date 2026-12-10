"""統計查詢。語意對齊上游 Database.swift（streakDays／maxStreakDays／completionRate／rangeWorkMinutes）。

連續打卡與上游相同：只走「有打卡紀錄的日子」，沒有任何紀錄的日子不會中斷連續；
有紀錄但未達標才會中斷。今天尚未達標視為進行中，不中斷。
所有 SQL 皆參數化。
"""
from datetime import timedelta

from .db import parse_iso

HEAT_DAYS = 30
BAR_DAYS = 7


def _today(db):
    return db._clock().astimezone().date()


def _day_goals(db, order):
    """每個有紀錄的日子：(date, 打卡數, 當日目標)。目標取當天最後一個 session 的 daily_goal，沒有就用目前設定。"""
    fallback = int(db.get_config("daily_goal", "8") or 8)
    return db._db.execute(
        "SELECT r.date, r.cnt, COALESCE((SELECT daily_goal FROM sessions s WHERE s.date = r.date "
        "ORDER BY s.id DESC LIMIT 1), ?) "
        "FROM (SELECT date, COUNT(*) AS cnt FROM records GROUP BY date) r "
        f"ORDER BY r.date {order}", (fallback,)).fetchall()


def streak_days(db):
    today = _today(db).isoformat()
    streak = 0
    for date, cnt, goal in _day_goals(db, "DESC"):
        if date == today and cnt < goal:
            continue
        if cnt >= goal:
            streak += 1
        else:
            break
    return streak


def max_streak_days(db):
    best = cur = 0
    for _date, cnt, goal in _day_goals(db, "ASC"):
        cur = cur + 1 if cnt >= goal else 0
        best = max(best, cur)
    return best


def _counts_since(db, start):
    return {d: c for d, c in db._db.execute(
        "SELECT date, COUNT(*) FROM records WHERE date >= ? GROUP BY date", (start.isoformat(),))}


def _series(db, days):
    today = _today(db)
    counts = _counts_since(db, today - timedelta(days=days - 1))
    out = []
    for i in range(days - 1, -1, -1):
        d = (today - timedelta(days=i)).isoformat()
        out.append([d, counts.get(d, 0)])
    return out


def _completion(db, start, goal):
    """(達標天數, 經過天數)；經過天數含今天。"""
    today = _today(db)
    done = sum(1 for c in _counts_since(db, start).values() if c >= goal)
    return done, (today - start).days + 1


def _work_minutes(db, days):
    """近 days 天每日工作分鐘：只算已結束的工作段，實際經過時間不超過設定值。"""
    today = _today(db)
    start = today - timedelta(days=days - 1)
    mins = {}
    for date, ws, we, cfg in db._db.execute(
            "SELECT date, work_start, work_end, work_minutes FROM sessions WHERE date >= ? AND work_end IS NOT NULL",
            (start.isoformat(),)):
        try:
            elapsed = int((parse_iso(we) - parse_iso(ws)).total_seconds() // 60)
        except ValueError:
            continue
        mins[date] = mins.get(date, 0) + min(max(0, elapsed), cfg)
    return [[(today - timedelta(days=i)).isoformat(), mins.get((today - timedelta(days=i)).isoformat(), 0)]
            for i in range(days - 1, -1, -1)]


def build_stats(db):
    goal = int(db.get_config("daily_goal", "8") or 8)
    today = _today(db)
    monday = today - timedelta(days=today.weekday())
    total, active, first = db._db.execute(
        "SELECT COUNT(*), COUNT(DISTINCT date), MIN(date) FROM records").fetchone()
    best = db._db.execute(
        "SELECT date, COUNT(*) AS c FROM records GROUP BY date ORDER BY c DESC, date DESC LIMIT 1").fetchone()
    wd, wt = _completion(db, monday, goal)
    md, mt = _completion(db, today.replace(day=1), goal)
    return {
        "today": today.isoformat(),
        "goal": goal,
        "today_count": db.count_for_date(today.isoformat()),
        "streak": streak_days(db),
        "max_streak": max_streak_days(db),
        "week_done": wd, "week_total": wt,
        "month_done": md, "month_total": mt,
        "total": total, "active_days": active,
        "avg_daily": round(total / active, 1) if active else 0,
        "best_date": best[0] if best else "", "best_count": best[1] if best else 0,
        "first_date": first or "",
        "last7": _series(db, BAR_DAYS),
        "last30": _series(db, HEAT_DAYS),
        "work30": _work_minutes(db, HEAT_DAYS),
    }
