# Tech Control

A lightweight Cinnamon panel applet that shows system resource usage and offers
quick maintenance actions.

## Features

- **Panel indicator**: memory percentage, with warning and error icons when
  memory usage reaches 75% and 88%.
- **Tooltip**: memory and CPU temperature summary.
- **Menu** (left click):
  - RAM usage, free memory and total memory.
  - ZRAM usage and capacity.
  - Root filesystem free space.
  - CPU temperature from `hwmon` (with `thermal_zone` fallback).
  - **Free page cache**: runs `sync` and drops caches via `pkexec`.
  - **Clean APT cache**: confirms first, then runs `apt-get clean` and
    `apt-get -y autoremove` via `pkexec`.
  - **Switch Performance / Aesthetic mode**: toggles Cinnamon animations.
  - **Create backup**: saves a `dconf dump` of `/org/cinnamon/` to
    `~/.local/state/tech-control@tech-0s/backup.conf`.

The right-click menu keeps Cinnamon's standard actions, such as **About** and
**Remove**.

## Requirements

- Cinnamon 6.6 or newer.
- `pkexec` (PolicyKit) for the cache and APT actions.
- `dconf` for creating the Cinnamon settings backup.
- `apt-get` for the APT cache action (Linux Mint / LMDE).

## Restoring a backup

```bash
dconf load /org/cinnamon/ < ~/.local/state/tech-control@tech-0s/backup.conf
```

![Tech Control](screenshot.png)
