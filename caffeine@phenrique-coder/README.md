# Caffeine (Cinnamon Applet)

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Cinnamon](https://img.shields.io/badge/Cinnamon-6.0%20--%206.8-87cf3e.svg)](https://github.com/linuxmint/cinnamon)

> **[Leia em Português (pt-BR)](README_pt.md)**

A native **Cinnamon panel applet** for Linux Mint that keeps your monitor awake and prevents system suspend on both **X11** and **Wayland** — with timer presets, startup activation, fullscreen & application detection, battery protection, and an animated coffee cup icon.

## Screenshots

![Caffeine for Cinnamon](screenshot.png)

| Panel & Context Menu | Settings |
| :---: | :---: |
| ![Panel & Context Menu](screenshots/panel-menu.png) | ![Settings](screenshots/settings-general.png) |

## Features

- **Dual X11 & Wayland Support**: Uses native `org.gnome.SessionManager` D-Bus inhibition alongside `systemd-inhibit` (`idle` / `sleep`) so your screen stays awake reliably on both X11 and Wayland sessions.
- **Flexible Power & Screen Modes**:
  - Keep screen awake & prevent sleep
  - Keep screen awake only (allow sleep)
  - Prevent sleep only (allow screen to turn off)
- **Start Enabled on Login**: Automatically activates Caffeine when you turn on your computer and log in, with configurable startup delay and duration.
- **Quick Panel Controls & Timers**:
  - **Left-click**: Instant toggle using your default duration.
  - **Middle-click**: Quick 30-minute timer (or turns off if active).
  - **Right-click**: Context menu with status, presets (`15 min`, `30 min`, `1 hour`, `2 hours`, `4 hours`, `Indefinite`), quick startup toggle, **Configure...**, and a rich **About** modal.
  - **Optional Countdown Label**: Displays the remaining time directly next to the panel icon.
  - **Global Keyboard Shortcut**: Configurable keybinding to toggle Caffeine anytime.
- **Smart Automation**:
  - **Fullscreen Detection**: Automatically keeps the screen awake while watching videos or playing games in fullscreen, and turns off when exiting fullscreen (unless manually enabled).
  - **Watched Applications**: Automatically activates while any configured app (e.g., `vlc`, `mpv`, `obs`, `steam`) is running.
  - **Battery & Power Protection**: Automatically turns off Caffeine when unplugged or when battery charge drops below a configurable threshold.
- **Animated Realistic & Symbolic Icons**: Choose between a 3D porcelain coffee cup with animated rising steam, a crisp symbolic icon that adapts to your panel theme, or custom icons.
- **Internationalization**: English, Portuguese (Brazil & Portugal), Spanish, French, German, Italian, Dutch, Russian, and Simplified Chinese.

## Requirements

- Linux Mint / Cinnamon **6.0 – 6.8**
- `systemd-inhibit` (included in standard `systemd` installations)
- `gettext` (`msgfmt`) for compiling translations

## Installation

### From source (Development / Local symlink)

```bash
git clone https://github.com/phenrique-coder/Caffeine-Cinnamon.git
cd Caffeine-Cinnamon
chmod +x install.sh
./install.sh
```

Then open **System Settings → Applets**, search for **Caffeine**, and add it to your panel.

### Uninstall

```bash
./install.sh --uninstall
```

### Build a release `.zip`

```bash
chmod +x package.sh
./package.sh
```

The validated archive will be generated in `dist/caffeine@phenrique-coder-v<version>.zip`.

## License

This project is licensed under the **GNU General Public License v3.0** — see the [LICENSE](LICENSE) file for details.
