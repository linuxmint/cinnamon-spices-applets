"""徽章（對齊上游 AppState.allBadges／allTotalBadges；名稱改為繁體）。

連續徽章依「最長連續達標天數」解鎖，累計徽章依「累計打卡次數」解鎖；解鎖後不會收回。
"""
from .i18n import N_, _
from .stats import max_streak_days

STREAK_BADGES = [
    (3, "👣", N_("First Steps")), (7, "🌱", N_("Beginner")), (14, "🌿", N_("Habit Forming")), (21, "🌳", N_("Three-Week Pro")),
    (30, "🛡️", N_("Health Guardian")), (50, "⭐", N_("Half-Century Pact")), (60, "💪", N_("Iron Will")), (90, "👑", N_("Quarter Champion")),
    (100, "🏆", N_("Legendary Persistence")), (180, "💎", N_("Half-Year Star")), (365, "🐉", N_("Legend of the Year")),
]
TOTAL_BADGES = [
    (10, "📌", N_("Getting Started")), (20, "✌️", N_("Hitting Stride")), (50, "🎖️", N_("Half-Century Mark")), (100, "💯", N_("Hundred Milestone")),
    (200, "🎯", N_("Double Century")), (500, "🚀", N_("Road to 500")), (1000, "🌟", N_("Master of a Thousand")), (2000, "🔥", N_("Peak of Two Thousand")),
    (5000, "🏅", N_("Legend of Five Thousand")),
]


def _badge(kind, days, icon, name):
    desc = _("Daily goal met %d days in a row") % days if kind == "streak" else _("%d check-ins in total") % days
    return {"kind": kind, "days": days, "icon": icon, "name": _(name), "desc": desc}


def all_badges():
    return ([_badge("streak", *b) for b in STREAK_BADGES] + [_badge("total", *b) for b in TOTAL_BADGES])


def progress(db):
    """(最長連續天數, 累計打卡數)"""
    total = db._db.execute("SELECT COUNT(*) FROM records").fetchone()[0]
    return max_streak_days(db), total


def newly_unlocked(old, new):
    """old／new 皆為 progress() 的結果；回傳這次跨過門檻的徽章（連續徽章在前）。"""
    out = []
    for b in all_badges():
        i = 0 if b["kind"] == "streak" else 1
        if new[i] >= b["days"] > old[i]:
            out.append(b)
    return out


def status(db):
    """所有徽章與是否已解鎖，另含下一個目標。"""
    ms, total = progress(db)
    items = []
    for b in all_badges():
        value = ms if b["kind"] == "streak" else total
        items.append({**b, "earned": value >= b["days"], "left": max(0, b["days"] - value)})
    return {"max_streak": ms, "total": total, "items": items}
