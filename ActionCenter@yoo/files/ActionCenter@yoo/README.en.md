# ActionCenter

> An all-in-one Quick Settings panel for the Cinnamon desktop

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0.html)
[![Cinnamon](https://img.shields.io/badge/Cinnamon-5.4%E2%80%936.8-blue.svg)](https://cinnamon-spices.linuxmint.com/)
[![Version](https://img.shields.io/badge/version-1.3.0-green.svg)](metadata.json)

**简体中文**: [README.md](README.md)

---

## 📑 Table of Contents

- [💡 Introduction](#-introduction)
- [✨ Features](#-features)
- [📖 Usage](#-usage)
- [⚙️ Configuration](#-configuration)
- [🧩 Module Details](#-module-details)
- [📦 Dependencies](#-dependencies)
- [⚠️ Limitations & Known Issues](#-limitations--known-issues)
- [📄 License](#-license)

---

## 💡 Introduction

ActionCenter is a Cinnamon panel applet that recreates Ubuntu's Quick Settings popup. Click the
panel icon to open a quick settings panel that brings together media controls, volume and
brightness sliders, network/Bluetooth status, system toggles, a resource overview, notifications
and battery status. A power menu button sits in the top bar, and right-clicking the panel icon
opens the full sound/network menu.

- **Left-click** the panel icon → quick settings menu
- **Right-click** the panel icon → sound output/input devices, wired/wireless/WWAN switches,
  and the Wi-Fi list
- All state (network, Bluetooth, battery, player, volume, brightness) refreshes continuously —
  event-driven first, with polling as a backstop

Current version **1.3.0**, supporting Cinnamon 5.4–6.8.

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| 🎵 Media control | Album art, title, artist, clickable progress bar; play/pause, previous/next, player chooser |
| 🔊 Volume | Default output volume slider with mute awareness and volume-reactive icon; click the icon to mute |
| ☀️ Brightness (three backends) | Built-in display prefers CSD D-Bus → `brightnessctl` fallback; external monitors use `ddcutil`; per-display submenu |
| 🌐 Network & Bluetooth | Status rows show connection state and signal strength; click a row to toggle Wi-Fi/Bluetooth, click the arrow for settings |
| 🎛️ Quick toggles | Power mode, night light, dark style, airplane mode (Wi-Fi + Bluetooth only) |
| ⏻ Power menu | Two modes: system shutdown dialog / full menu (suspend, switch user, log out, restart, shut down) |
| 🎨 Dark/light adaptation | Samples the GTK, icon, cursor and Cinnamon themes to detect the actual lightness and restyles the menu |
| 📊 Resource overview | CPU, RAM, disk, GPU, network, uptime; an optional standalone window can stay on the desktop |
| 🔔 Notification center | Bell button opens a compact list, or switch to a card-style notification section; supports clearing |
| 🔝 Top bar buttons | Battery, screenshot, lock, settings, removable drives, favorites, color picker, spacer, custom commands |
| 🖼️ Panel icon (three forms) | Theme-tinted icon / themed icon name / custom image file |
| 🗂️ Section ordering | Show/hide and reorder six sections without restarting Cinnamon |
| 🌈 Color picker | Full-screen pick and copy the hex value; X11-only, hidden on Wayland |
| 💾 Removable drives | Lists mounted removable drives and opens or ejects them |
| ⭐ Favorites | XApp favorites, launch with one click |
| 1️⃣ Single instance | `max-instances: 1`, so panels never stack |

---

## 📖 Usage

### 🖥️ Panel and Main Menu

Click the panel icon to open the menu. From top to bottom (each section can be reordered or
hidden in Settings):

1. **Top bar buttons**: shortcut icons (battery, screenshot, lock, settings, notifications,
   drives, favorites, etc.)
2. **Media player**: the active player (the whole section hides when no player is running)
3. **Volume / brightness sliders**: the brightness icon opens a per-display submenu
4. **Resource overview** (off by default): CPU / RAM / disk / GPU / network / uptime
5. **Status and toggles**: network row, Bluetooth row, toggle grid (2×2 by default, optionally
   including Do Not Disturb and High Refresh Mode)
6. **Notifications**: compact bell list, or the card-style notification section

The battery button opens Cinnamon's power settings. The gear button (hidden by default) opens the
applet settings; right-clicking the panel icon opens the sound/network/printer/notification
settings menu.

### 🎵 Media Control

- A Python daemon (`scripts/mpris_monitor.py`) reads player state over MPRIS and writes
  `~/.cache/ActionCenter@yoo/players.json`; the applet only reads that cache and never talks to
  D-Bus directly
- Multiple players are supported: click the player chooser row to expand the list and switch the
  control target
- Click the progress bar to seek; album art is downloaded from the URL the player provides and
  cached
- The section hides when the player exits or misses heartbeats for more than 12 seconds; if the
  daemon exits it is respawned automatically (after 5 consecutive failures it gives up until the
  applet is reloaded)

### 🔊 Volume and Brightness

- **Volume**: dragging applies immediately; the icon shows muted state, and clicking it toggles mute
- **Brightness**: writes are debounced over 250 ms; the built-in display falls back from CSD to
  `brightnessctl`, and CSD writes are verified by reading back before switching backends; external
  monitors use `ddcutil`
- Click the brightness icon to open the per-display submenu; the row hides itself when no backend
  is available
- On some firmware `ddcutil` hangs: reads time out after 3 seconds, and after a failure that
  display is skipped for the rest of the session (cached values are used) so opening the menu never
  stalls

### 🌐 Network and Bluetooth

- The network row shows Wi-Fi/wired state and signal strength; when connected to Wi-Fi the title
  shows the network name directly (e.g. "MyHome_5G", end-ellipsized if too long) and the status
  line reads "Connected · 80% signal"; click the row to toggle Wi-Fi, click the arrow to open
  network settings
- The Bluetooth row shows switch and connection state; when a device is connected the title shows
  its name directly (e.g. "Headphones", end-ellipsized if too long) and the status line reads
  "Connected · 60% battery" when the device reports battery; click the row to toggle Bluetooth,
  click the arrow to open Bluetooth settings
- The panel icon's right-click menu opens the Wi-Fi list, which can rescan and connect nearby
  networks; networks that need a password are handed over to Cinnamon's network settings
- If `nmcli` / `bluetoothctl` is missing, the corresponding row shows "No tool" and is disabled
  instead of failing silently

### 📊 Resource Overview

Off by default; enable it under **Settings → Basic → Sections**. When enabled:

- Polling only runs while the main menu is open (CPU/RAM/network every 2 s, disk every 30 s,
  uptime every 1 s) and stops when the menu closes
- The GPU row only appears when an AMD (sysfs) or NVIDIA (`nvidia-smi`) backend is present;
  Intel integrated graphics are not supported
- Click the chart button on the right of the section to open a standalone window (a separate GTK
  process with a native title bar that can be dragged and closed)

### 🔔 Notification Center

Notification data comes from Cinnamon's MessageTray. By default the top bar notification button
opens a compact list (newest first, title + body) with per-item clearing, clear-all and a shortcut
to notification settings.

Switch the notification section to **notification center mode** under **Settings → Basic →
Sections** to show cards inline in the menu; **Settings → Section Settings → Notifications**
controls the "Clear all" button and the list height limit.

### 🌈 Color Picker (X11)

Click the top bar color picker button to enter pick mode; the cursor becomes a crosshair and
clicking anywhere copies the hex value to the clipboard:

- `Esc` cancels; clicking the picker button again during picking also cancels and restarts
- If the pointer is grabbed by another program, a "another app is holding the mouse" hint is shown
  instead of waiting silently
- X11 only (the button hides automatically on Wayland)

### 💾 Removable Drives and Favorites

- Removable drives: lists mounted removable devices; click to open in the file manager, use the
  button on the right to eject. With no devices it shows "No removable drives" plus an
  "Open file manager" entry
- Favorites: reads the XApp favorites list; click an entry to launch it

### ⭐ Custom Buttons

Add custom command buttons under **Settings → Top Buttons** (up to 8 slots in total):

- Name and icon are configurable; the icon may be a theme icon name or an absolute image path
- Commands run through `sh -c`, so arguments and pipes work; make sure the command is safe
- Buttons can be edited or deleted at any time

### 🗂️ Section Ordering

**Settings → Basic → Sections** lets you enable/disable and reorder the six sections (top bar,
player, sliders, resources, toggles, notifications). Saved changes take effect the next time the
menu opens; no Cinnamon restart is required.

---

## ⚙️ Configuration

The settings window has seven pages.

### 🧰 Basic

| Option | Description | Default |
|--------|-------------|---------|
| Panel Icon | Empty = tint with the theme; may be a themed icon name or an absolute image path | Empty |
| Panel Icon Height | Icon height in pixels; 0 = auto | 0 |
| Sections | Show/hide and order of the six sections | Default order |
| Enable Animation Effects | Expand/collapse animation for submenus | On |

### 🔝 Top Buttons

| Option | Description | Default |
|--------|-------------|---------|
| Visible Buttons | Two-column manager for enabled buttons, order and custom commands | See below |
| Submenu Position | Whether inline submenus open below (top panel) or above (bottom panel) the top bar buttons | Below |
| Submenu Max Height | Maximum height of inline submenus (120–600 px) | 200 |
| Screenshot Command | Command executed by the screenshot button | `gnome-screenshot --interactive` |
| Power Mode | On: system shutdown dialog; Off: full power menu | Off |

Enabled by default (in default order): notifications, removable drives, favorites, screenshot,
spacer, lock, power. Hidden by default: battery, settings, color picker. The top bar holds at most
8 slots (the spacer costs 0, the battery costs 2).

### 🎛️ Toggle Switches

| Option | Description | Default |
|--------|-------------|---------|
| Icon Button Style | Turn Power Mode / Night Light / Dark Mode / Airplane Mode (plus Do Not Disturb and High Refresh Mode when available) into icon-only rectangular buttons, up to six per row, stretched evenly across the full row width; network and Bluetooth keep their wide rows | Off |
| Show Power Mode Toggle | Power mode switch in the 2×2 grid | On |
| Show Night Light Toggle | Night light switch | On |
| Show Dark Mode Toggle | Dark style switch | On |
| Show Airplane Mode Toggle | Airplane mode switch | On |
| Show Do Not Disturb Toggle | Notifications stop popping up banners and stop playing sounds while on, but are still collected into the notification list | On |
| Show High Refresh Mode Toggle | Switches the active output between Normal Mode and High Refresh Mode (X11 only) | On |

### 🔧 Switch Settings

| Option | Description | Default |
|--------|-------------|---------|
| Normal Mode | Target rate for the normal state (dropdown built from the rates the display supports) | 60 Hz |
| High Refresh Mode | Target rate for the high-refresh state (same) | 120 Hz |
| GTK Light / GTK Dark Theme | GTK themes used when switching dark mode | Empty (auto) |
| Icon Light / Icon Dark Theme | Icon themes (same) | Empty (auto) |
| Cursor Light / Cursor Dark Theme | Cursor themes (same) | Empty (auto) |
| Cinnamon Light / Cinnamon Dark Theme | Cinnamon themes (same) | Empty (auto) |

When a theme is left empty the current system theme is used automatically. Filled-in names must
match the names shown in the Themes settings.

### 🖱️ Context Menu

| Option | Description | Default |
|--------|-------------|---------|
| Show Sound Items | Output/input device list in the context menu | On |
| Show Output / Input Mute Switch | Mute checkboxes in the sound menu | Off |
| Show Output Selector With Single Device | Keep the device selector even with only one output | Off |
| Show Network Items | Network switches and the Wi-Fi list | On |
| Show Wired / Wireless | Corresponding switches in the network menu | On |
| Show Mobile Broadband Switch | WWAN switch (disabled automatically when no device exists) | Off |
| Show Printer Settings Item | Printer entry in the context menu | On |
| Show Notification Settings Item | Notification settings entry in the context menu | On |

### 🧩 Section Settings

| Option | Description | Default |
|--------|-------------|---------|
| Show Brightness / Show Volume | The two rows inside the slider section | On |
| Show Slider Background | Turn off to drop the background highlight and vertical padding for a compact slider layout | On |
| Resource: CPU / RAM / Disk / GPU / Network | Individual rows of the resource overview | On |
| Resource: Separator / Uptime | Separator and uptime row | On |
| Show Clear Button | "Clear all" button in the notification section (effective in notification center mode) | Off |
| Notification Center Max Height | Height limit of the notification section (120–600 px) | 200 |

> Section masters (`Resource overview`, `Notification center mode`, `Player module`, etc.) live in
> **Basic → Sections**.

### 📝 Notes

Lists dependency notes under "Display Brightness", "Printer" and "System Tools", and provides an
"Open README" button that renders this document in a browser (the Chinese and English versions
link to each other).

---

## 🧩 Module Details

| Module | Responsibility |
|--------|----------------|
| `applet.js` | Orchestration: module wiring, settings bindings, menu construction, subprocess helpers (`_runCmd` / `_spawnDetached`) |
| `constants.js` | Single source of truth for constants (UUID, menu widths, cache paths, top bar slots) |
| `platform.js` | Runtime capability layer: session type, command availability (with sbin fallback), env injection, icon fallback chain |
| `mpris_controller.js` | Media: daemon lifecycle/watchdog, `players.json` watching, command writing, cover download |
| `brightness_controller.js` | Brightness: three-backend detection and fully asynchronous read/write, write verification, debounce, multiple displays |
| `volume_controller.js` | Cvc volume wrapper (slider, mute, icon, output device list) |
| `system_state.js` | Network/Bluetooth/battery state: D-Bus events first, 12-second polling as backstop |
| `theme_switcher.js` | Dark style/night light/airplane/power mode: gsettings + rfkill + powerprofilesctl |
| `focus_mode.js` | Do Not Disturb: intercepts notification display, silent but still collected |
| `refresh_rate.js` | High refresh: parses xrandr output/rates, switches to the nearest supported rate |
| `toggle_manager.js` | Builds the quick toggle grid and the network/Bluetooth status rows and keeps them in sync |
| `power_menu.js` | Power submenu (system dialog / full mode) |
| `context_menu.js` | Right-click menu: sound devices, network switches, Wi-Fi list, printer |
| `top_buttons.js` | Builds the top bar buttons and assembles their submenus |
| `notif_center.js` | Notification center (MessageTray integration, item list and count, clearing) |
| `resource_monitor.js` | Resource overview (procfs + GIO + AMD sysfs / NVIDIA) |
| `color_picker.js` | Screen color picker (Python subprocess, X11-only) |
| `drives_menu.js` | Removable drive list (open/eject) |
| `favorites_menu.js` | XApp favorites |
| `panel_icon.js` | Panel icon in three forms (tint / themed icon / file) |
| `menu_order.js` | Rank-based insertion order for menu sections |
| `theme_options.js` | Scans installed themes at startup and asynchronously updates the theme dropdowns |
| `submenu_kit.js` | Shared inline-submenu kit (mutual exclusion, animation, scroll height) |
| `section_manager.py` | Settings widget for section ordering |
| `topbar_manager.py` | Settings widget for top bar buttons and custom commands |
| `custom_command_dialog.py` | Custom command editor dialog |
| `readme_button.py` | "Open README" button on the Notes page (renders Markdown) |
| `scripts/mpris_monitor.py` | MPRIS daemon: writes state every 4 s, polls the command file every 0.5 s |
| `scripts/res_monitor_window.py` | Standalone resource monitor window (separate GTK process) |
| `scripts/scan_themes.py` | Scans installed themes for the settings dropdowns |
| `scripts/pick_point.py` | Pointer picker helper (X11) |

Runtime cache lives in `~/.cache/ActionCenter@yoo/` (player state, command queue, Wi-Fi cache,
etc.). It can be deleted at any time; the applet recreates it automatically.

---

## 📦 Dependencies

### 🚀 Runtime

| Dependency | Purpose | Required |
|------------|---------|----------|
| Cinnamon 5.4–6.8 | Runtime environment | Yes |
| Python 3 + `dbus-python` + PyGObject | MPRIS daemon, color picker, resource window, settings widgets | Yes |
| `python3-gi` (GTK 3) | Color picker window, resource window, settings widgets | Yes |
| `brightnessctl` | Built-in display brightness fallback | Recommended |
| `ddcutil` | External monitor brightness (requires i2c permission) | Optional |
| NetworkManager / `nmcli` | Network state, Wi-Fi scanning and connecting | Recommended |
| BlueZ / `bluetoothctl` | Bluetooth state and control | Recommended |
| UPower | Battery status | Optional |
| `rfkill` | Airplane mode | Optional |
| `power-profiles-daemon` | Power mode toggle | Optional |
| `curl` | Album art download | Recommended |
| XApp (`gir1.2-xapp-1.0`) | Favorites (preinstalled on Mint) | Recommended |
| `cinnamon-settings` | Status rows jump to the matching settings page | Recommended |

### 🧰 Optional

| Dependency | Purpose |
|------------|---------|
| `gnome-screenshot` | Default screenshot command (configurable in Settings) |
| `system-config-printer` | Printer entry |
| `cinnamon-session-quit` | Log out / restart / shut down in full power mode |
| `loginctl` (systemd) | Suspend (preferred; falls back to `systemctl suspend`) |
| `dm-tool` | Switch user; degrades to Lock Screen when absent |
| `cinnamon-screensaver-command` | Lock screen |
| `python3-markdown` | README rendering for the Notes button (a built-in renderer is the fallback) |
| `nvidia-smi` | NVIDIA GPU row |
| AMD GPU (kernel sysfs) | AMD GPU row; nothing to install |

### 🖥️ Brightness Backend Install Commands (Mint / Ubuntu / Debian)

Built-in display fallback backend (recommended):

```bash
sudo apt install brightnessctl
```

External monitors (DDC/CI) — dependencies and permission setup:

```bash
# 1. Install ddcutil (pulls in i2c-tools, which provides the i2c group)
sudo apt install ddcutil

# 2. Add the current user to the i2c group for sudo-free monitor access
sudo usermod -aG i2c $USER

# 3. Load the i2c-dev kernel module and enable it at boot
sudo modprobe i2c-dev
echo i2c-dev | sudo tee /etc/modules-load.d/i2c-dev.conf
```

**Log out and back in** for the i2c group to take effect, then run `ddcutil detect` to
verify your external monitors are recognized. Once detected, click the brightness slider
icon in this applet to expand per-monitor sliders.

---

## ⚠️ Limitations & Known Issues

- **Color picker is X11-only**: it relies on X11 root-window picking and the button hides itself
  on Wayland; with mixed per-monitor scaling the picked coordinates may land on a neighboring screen
- **External monitor brightness**: ddcutil only, requires i2c permission; some firmware hangs or
  rejects writes. After a read failure that display is disabled for the session (cached values are
  used) and retried after the applet is reloaded
- **Airplane mode**: controls Wi-Fi and Bluetooth only and does not act on hardware rfkill hard blocks
- **Do Not Disturb**: intercepts the display step — incoming notifications do not pop up banners and do
  not play a sound, but they are still collected into the notification list (including this panel's
  own notification center). The state persists across restarts and is not reset when the applet
  is removed
- **Refresh rate**: X11 only (`xrandr`) and applies to the first active output (primary preferred);
  the item is hidden on Wayland. The dropdown is rebuilt from the rates that output actually
  supports (at startup and when settings open); the configured value is a target and the nearest
  rate at the current resolution is used
- **Full power mode**: log out / restart / shut down call `cinnamon-session-quit --no-prompt` and
  skip the confirmation dialog; suspend prefers `loginctl` and falls back to `systemctl`; without
  `dm-tool`, "Switch User" honestly degrades to Lock Screen
- **Resource overview**: polls only while the menu is open; GPU supports AMD/NVIDIA, Intel
  integrated graphics are not supported; NVIDIA requires `nvidia-smi` and adds polling overhead
- **Notification center**: built on Cinnamon's internal MessageTray, not standard D-Bus
  notifications; notification history is not kept
- **Custom buttons**: commands run through `sh -c`; you are responsible for their safety and runtime
- **Top bar slots**: at most 8 (the battery costs 2, the spacer costs 0); extra buttons are not shown
- **Single instance**: only one ActionCenter instance can run at a time

---

## 📄 License

Released under the [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html) license.
