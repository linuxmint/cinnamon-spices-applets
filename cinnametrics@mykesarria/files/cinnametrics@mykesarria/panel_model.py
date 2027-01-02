# SPDX-License-Identifier: GPL-3.0-or-later
"""Pure helpers for the native preferences editor. No file I/O or collection."""
from copy import deepcopy
from uuid import uuid4
import re
import unicodedata

LIMIT = 64
FORMATS = {
    'bytes': [0, 2, 3, 4, 8, 9], 'percent': [0, 1],
    'temperature': [0, 5], 'rate': [0, 6], 'text': [0],
    'rpm': [0, 7], 'iops': [0, 7], 'number': [0, 7], 'frequency': [0, 7], 'power': [0, 7],
    'voltage': [0, 7], 'current': [0, 7], 'energy': [0, 7], 'duration': [0, 7],
    'dbm': [0, 7], 'mbps': [0, 7], 'latency': [0, 7],
}

def _integer(value, low, high, fallback):
    try:
        number = float(value)
        return max(low, min(high, int(number + 0.5 if number >= 0 else number - 0.5)))
    except (TypeError, ValueError, OverflowError):
        return fallback


def _text(value, limit):
    return value.strip()[:limit] if isinstance(value, str) else ''


def rows(value):
    """The stored layout, cleaned with the applet's rules (normalizePanelLayout):
    an edited or badly imported file must not keep the settings window from
    opening, since restoring the defaults happens there."""
    result, used = [], set()
    for raw in value[:LIMIT] if isinstance(value, list) else []:
        metric = _text(raw.get('metric'), 1024) if isinstance(raw, dict) else ''
        if not metric:
            continue
        uid = raw.get('uid')
        if not isinstance(uid, str) or not re.fullmatch('[A-Za-z0-9_-]{1,120}', uid):
            uid = 'legacy-%d' % len(result)
        base, copies = uid, 0
        while uid in used:
            copies += 1
            uid = '%s-copy-%d' % (base[:105], copies)
        used.add(uid)
        row = deepcopy(raw)
        shown = raw.get('showLabel') is True
        row.update(uid=uid, metric=metric, enabled=raw.get('enabled') is not False,
                   label=_text(raw.get('label'), 80), showLabel=shown,
                   labelMode=_integer(raw.get('labelMode'), 0, 2, int(shown)),
                   icon=_integer(raw.get('icon'), 0, 3, 0), format=_integer(raw.get('format'), 0, 9, 0),
                   precision=_integer(raw.get('precision'), -1, 3, -1))
        result.append(row)
    return result


def catalog(value):
    """Usable metric definitions only, always with a text label."""
    return [dict(item, label=_text(item.get('label'), 1024)) for item in (value if isinstance(value, list) else [])
            if isinstance(item, dict) and item.get('id') and isinstance(item['id'], str)]


def default_precision(metric):
    # -1 means inherit the global precision profile. Technical metric kinds are
    # still formatted with their own sensible precision by the runtime.
    return -1


def new_row(metric):
    return dict(uid='metric-' + uuid4().hex, metric=metric, enabled=True,
                label='', labelMode=0, showLabel=False, icon=0, format=0,
                precision=default_precision(metric))


def add_metric(value, metric):
    """Re-enable existing hidden copies at the end. Do not create duplicates."""
    layout = rows(value)
    matches = [r for r in layout if r.get('metric') == metric]
    if any(r.get('enabled', True) for r in matches):
        return layout, matches[0]['uid']
    if matches:
        for row in matches:
            row['enabled'] = True
        return [r for r in layout if r.get('metric') != metric] + matches, matches[0]['uid']
    if len(layout) >= LIMIT:
        raise ValueError('limit')
    row = new_row(metric)
    return layout + [row], row['uid']


def update_row(value, uid, fields):
    layout = rows(value)
    for row in layout:
        if row.get('uid') == uid:
            # A stale edit must never change row identity, source, order or visibility.
            row.update({k: v for k, v in fields.items()
                        if k in ('label', 'labelMode', 'showLabel', 'icon', 'format', 'precision')})
            return layout
    raise ValueError('removed')


def move_row(value, uid, direction):
    layout = rows(value)
    for i, row in enumerate(layout):
        if row.get('uid') == uid:
            j = i + (-1 if direction < 0 else 1)
            if 0 <= j < len(layout):
                layout[i], layout[j] = layout[j], layout[i]
            break
    return layout


def reorder_rows(value, uids):
    """Order rows by the given uids (e.g. after a drag and drop). Rows missing
    from uids (added elsewhere meanwhile) keep their relative order at the end;
    unknown uids are ignored, so a stale view cannot drop or invent rows."""
    layout = rows(value)
    by_uid = {row.get('uid'): row for row in layout}
    ordered, seen = [], set()
    for uid in uids:
        if uid in by_uid and uid not in seen:
            ordered.append(by_uid[uid]); seen.add(uid)
    return ordered + [row for row in layout if row.get('uid') not in seen]


def set_visible(value, uid, visible):
    layout = rows(value)
    for row in layout:
        if row.get('uid') == uid:
            row['enabled'] = bool(visible)
    return layout


def remove_row(value, uid):
    return [r for r in rows(value) if r.get('uid') != uid]


def hide_all(value):
    layout = rows(value)
    for row in layout:
        row['enabled'] = False
    return layout


def default_layout():
    return [new_row(metric) for metric in (
        'cpu.total.usage', 'memory.used.percent', 'temperature.cpu.average',
        'network.selected.download', 'network.selected.upload')]


def matches_search(definition, query):
    """Every word, in any order, in the name or the group. Batteries, GPUs and disks
    are named after their model, so "battery" is only present in the group."""
    text = search_key('%s %s' % (definition.get('label', ''), definition.get('group', '')))
    return all(word in text for word in search_key(query).split())


def search_key(value):
    return ''.join(c for c in unicodedata.normalize('NFKD', str(value))
                   if not unicodedata.combining(c)).casefold()


def allowed_formats(definition):
    # Kind is authoritative, including for a stale/imported catalog.
    kind = definition.get('kind')
    return FORMATS.get(kind, [0]) if isinstance(kind, str) else [0]
