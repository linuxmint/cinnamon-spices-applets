#!/usr/bin/python3
"""Prints when the apps with the given .desktop files were installed, as {path: unix time}.

A file's own date changes with every upgrade, so the package manager's log comes first. It only goes
back so far: a package it never saw being installed was there before the log began.
"""
import glob
import gzip
import json
import os
import subprocess
import sys
from datetime import datetime


def read_log():
    installed, start = {}, None
    for path in glob.glob("/var/log/dpkg.log*"):
        try:
            with (gzip.open if path.endswith(".gz") else open)(path, "rt", errors="replace") as log:
                for line in log:
                    part = line.split()
                    if len(part) < 4:
                        continue
                    try:
                        time = int(datetime.fromisoformat(f"{part[0]} {part[1]}").timestamp())
                    except ValueError:
                        continue
                    start = min(start or time, time)
                    if part[2] == "install":
                        name = part[3].split(":")[0]
                        installed[name] = max(installed.get(name, 0), time)
        except OSError:
            pass
    return installed, start


def packages(paths):
    out = subprocess.run(["dpkg-query", "-S", *paths], capture_output=True, text=True).stdout if paths else ""
    owners = {}
    for line in out.splitlines():
        owner, _, path = line.partition(": ")
        owners[path] = owner.split(",")[0].split(":")[0]
    return owners


def created(path):
    out = subprocess.run(["stat", "-c", "%W %Y", path], capture_output=True, text=True).stdout.split()
    birth, modified = (int(x) for x in out) if len(out) == 2 else (0, 0)
    return birth or modified


paths = [p for p in sys.argv[1:] if os.path.exists(p)]
try:
    owners = packages(paths)
except OSError:  # not a dpkg system
    owners = {}
installed, log_start = read_log()
dates = {}
for path in paths:
    owner = owners.get(path)
    if owner in installed:
        dates[path] = installed[owner]
    elif owner and log_start:
        dates[path] = min(created(path), log_start)
    else:
        dates[path] = created(path)
print(json.dumps(dates))
