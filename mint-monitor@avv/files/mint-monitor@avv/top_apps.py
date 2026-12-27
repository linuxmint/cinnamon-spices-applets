"""Sample the selected preview's process counters outside Cinnamon."""

import ipaddress
import json
import os
import re
import subprocess
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import NamedTuple

PROC = Path('/proc')
PAGE_SIZE = os.sysconf('SC_PAGE_SIZE')
INTERVAL = 2


class Process(NamedTuple):
    name: str
    parent: int
    start: int
    cpu: int
    rss: int


def process_stat(text):
    end = text.rfind(')')
    name = text[text.index('(') + 1:end]
    fields = text[end + 2:].split()
    if int(fields[20]) == 0:
        return None
    return Process(name, int(fields[1]), int(fields[19]),
                   int(fields[11]) + int(fields[12]), max(0, int(fields[21])) * PAGE_SIZE)


def processes(owners=None):
    pending = (set(owners) if owners is not None else
               {int(entry.name) for entry in PROC.iterdir() if entry.name.isdecimal()})
    seen = {0, os.getpid()}
    result = {}
    while pending:
        pid = pending.pop()
        if pid in seen:
            continue
        seen.add(pid)
        try:
            process = process_stat((PROC / str(pid) / 'stat').read_text(errors='replace'))
            if process:
                result[pid] = process
                if owners is not None:
                    pending.add(process.parent)
        except (OSError, ValueError, IndexError):
            continue
    return result


def app_name(pid, table, windows, fallback):
    seen = set()
    while pid not in seen:
        if pid in windows:
            return windows[pid]
        if pid not in table:
            break
        seen.add(pid)
        pid = table[pid].parent
    return fallback


def ranked(totals):
    return [{'name': name, 'value': value} for name, value in
            sorted(totals.items(), key=lambda item: (-item[1], item[0].casefold()))[:3] if value > 0]


def cpu_total():
    fields = (PROC / 'stat').read_text().splitlines()[0].split()
    return sum(map(int, fields[1:9]))


def disk_counters(table):
    result = {}
    for pid, proc in table.items():
        try:
            fields = dict(line.split(':', 1) for line in (PROC / str(pid) / 'io').read_text().splitlines())
            counters = (int(fields['read_bytes']), int(fields['write_bytes']))
            result[pid] = (proc.start, counters)
        except (OSError, KeyError, ValueError):
            continue
    return result


def is_loopback(endpoint):
    address = endpoint.rsplit(':', 1)[0].strip('[]').split('%', 1)[0]
    try:
        ip = ipaddress.ip_address(address)
        return (getattr(ip, 'ipv4_mapped', None) or ip).is_loopback
    except ValueError:
        return False


def tcp_counters(output):
    result = {}
    for line in output.splitlines():
        columns = line.split(maxsplit=4)
        if len(columns) < 5 or any(map(is_loopback, columns[2:4])):
            continue
        inode = re.search(r'\bino:(\d+)', line)
        owners = re.findall(r'\("([^"]+)",pid=(\d+),fd=', line)
        if not inode or not owners:
            continue
        name, pid = min(owners, key=lambda owner: int(owner[1]))
        fields = dict(re.findall(r'\b(bytes_received|bytes_sent):(\d+)', line))
        counters = (int(fields.get('bytes_received', 0)), int(fields.get('bytes_sent', 0)))
        result[int(inode[1])] = ((int(pid), name), counters)
    return result


def network_snapshot():
    result = subprocess.run(
        ['ss', '-HtinpeO', 'state', 'established'], capture_output=True,
        text=True, errors='replace', timeout=1, check=True,
    )
    return tcp_counters(result.stdout)


def rate_delta(old, new, channels, elapsed):
    if old is None or elapsed <= 0 or old[0] != new[0]:
        return 0
    return sum(max(0, new[1][index] - old[1][index]) for index in channels) / elapsed


def ram_top(table, windows):
    totals = defaultdict(int)
    for pid, proc in table.items():
        totals[app_name(pid, table, windows, proc.name)] += proc.rss
    return ranked(totals)


def cpu_top(table, windows, previous, total_delta):
    totals = defaultdict(float)
    if total_delta > 0:
        for pid, proc in table.items():
            old = previous.get(pid)
            if old and proc.start == old.start:
                totals[app_name(pid, table, windows, proc.name)] += max(0, proc.cpu - old.cpu) * 100 / total_delta
    return ranked(totals)


def io_top(mode, table, windows, previous, current, channels, elapsed):
    totals = defaultdict(float)
    for key, entry in current.items():
        value = rate_delta(previous.get(key), entry, channels, elapsed)
        if value <= 0:
            continue
        if mode == 'net':
            pid, fallback = entry[0]
        else:
            pid, fallback = key, table[key].name
        totals[app_name(pid, table, windows, fallback)] += value
    return ranked(totals)


def publish(rows=None, unavailable=False):
    print(json.dumps({'apps': rows or [], 'unavailable': unavailable}), flush=True)


def monitor(mode, channels, windows):
    previous = None
    previous_total = 0
    previous_time = 0
    while True:
        started = time.monotonic()
        try:
            if mode == 'net':
                current = network_snapshot()
                table = processes({owner[0] for owner, _ in current.values()}) if previous is not None else {}
                total = 0
            else:
                table = processes()
                current = disk_counters(table) if mode == 'disk' else table
                total = cpu_total() if mode == 'cpu' else 0
            sampled = time.monotonic()

            if mode == 'ram':
                publish(ram_top(table, windows))
            elif previous is not None:
                rows = (cpu_top(table, windows, previous, total - previous_total)
                        if mode == 'cpu' else
                        io_top(mode, table, windows, previous, current, channels, sampled - previous_time))
                publish(rows)
            previous, previous_total, previous_time = current, total, sampled
        except (OSError, subprocess.SubprocessError, ValueError):
            previous = None
            publish(unavailable=True)
        time.sleep(max(1, INTERVAL - (time.monotonic() - started)))


if __name__ == '__main__':
    mode, raw_channels, raw_windows = sys.argv[1:]
    channels = [int(value) for value in raw_channels.split(',') if value]
    windows = {int(pid): name for pid, name in json.loads(raw_windows).items()}
    monitor(mode, channels, windows)
