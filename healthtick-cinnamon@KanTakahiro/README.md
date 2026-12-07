# HealthTick

A sedentary-work reminder for the Cinnamon panel: a work/break timer, break reminders, a global quick-confirm hotkey, and pause-on-activity detection during breaks. It also keeps daily statistics, streaks and badges, and supports work days, work hours and quiet hours.

## Features

- Work/break timer with optional long breaks and a daily goal
- Reminders shown in the panel popup menu (default), as a corner or centered card, or fullscreen
- Quick-confirm hotkey (default `<Super>Return`, configurable or disableable)
- Break countdown pauses when you touch the keyboard or mouse
- Statistics window: 7-day chart, 30-day heatmap, goal rate, streaks and badges
- Work days, work hours and quiet hours
- Interface languages: English, 繁體中文, 简体中文, 日本語 (selectable in the settings)

Reminders are embedded in the panel popup menu by default and never block your input. An optional **Fullscreen** reminder position must be chosen explicitly in the settings window; while it is active, all keyboard and mouse input is blocked for the duration of the break (press Esc 3 times within 2 seconds to end it early).

## Requirements

`python3` and `python3-gi` (installed by default on Linux Mint). The applet starts a small bundled Python service and the settings/statistics windows from its own directory; nothing is installed outside of it.

Your data is stored in `~/.health-tick/data.db`.

## Relationship to upstream

This is an independent Cinnamon reimplementation of [HealthTick](https://github.com/lifedever/health-tick-release) (by lifedever, GPL-3.0). It is not an official upstream product and shares no code with it; the feature design and data format follow upstream. Licensed under GPL-3.0. The icon is taken from upstream's `logo.svg`.

Project home and issue tracker: https://gitlab.com/KanTakahiro/health-tick-cinnamon
