# DayNight Theme Sync (Cinnamon Applet)

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Cinnamon](https://img.shields.io/badge/Cinnamon-6.0%20--%206.8-87cf3e.svg)](https://github.com/linuxmint/cinnamon)

> **[Leia em Português (pt-BR)](README_pt.md)**

A native **Cinnamon panel applet** for Linux Mint that switches your entire desktop between **Light** and **Dark** setups with one click, a global shortcut, Cinnamon Night Light sync, or a fixed schedule — complete with a smooth full-screen crossfade transition.

## Screenshots

![DayNight Theme Sync — Light & Dark Modes](screenshot.png)

| Light Mode | Dark Mode |
| :---: | :---: |
| ![Light Mode](screenshots/general-light.png) | ![Dark Mode](screenshots/general-dark.png) |

## Features

- **Custom Animated Panel Icons**: Choose between custom full-color Sun & Moon icons or monochrome symbolic icons, with a smooth rotation/scale animation on switch.
- **Smooth Screen Crossfade**: Captures the screen before applying theme changes and smoothly crossfades once the panel and apps finish repainting, so all windows switch uniformly at once.
- **Flexible Panel Controls**:
  - **Left-click**: Instant Light/Dark toggle (or opens the quick status menu, configurable).
  - **Middle-click**: Performs the opposite action.
  - **Right-click**: Standard Cinnamon context menu + quick access to **Configure...**.
  - **Global Keyboard Shortcut**: Configurable shortcut (default `<Super><Alt>d`).
- **Smart Automation**:
  - **Manual only**
  - **Follow Cinnamon Night Light** (via native `org.cinnamon.SettingsDaemon.Color` D-Bus)
  - **Fixed schedule** (custom Light and Dark times)
  - Manual overrides are respected until the next real transition.
- **System Themes with Live Preview**:
  - Switches **Applications (GTK)**, **Desktop (Cinnamon)**, **Icons**, **Cursor**, and `color-scheme` (`org.x.apps.portal` + `org.gnome.desktop.interface` for GTK4/Flatpak apps).
  - Dynamically populated dropdowns of installed themes, live preview when selecting themes, and one-click **Capture current system themes** buttons.
- **Day/Night Wallpaper Sync**: Single image per mode or native Cinnamon slideshow folders (compatible with Cinnamon 6.0–6.8+).
- **Dynamic Third-Party App Sync**: Automatically detects which supported apps are installed on your machine and lists their installed themes in dropdowns:
  - **VS Code**
  - **Antigravity IDE**
  - **Zed Editor**
  - **Alacritty**, **Kitty**, and **Ghostty**
- **Screen Brightness Sync**: Adjusts screen backlight in real time via native `org.cinnamon.SettingsDaemon.Power.Screen` D-Bus.
- **Custom Shell Commands**: Run your own scripts or commands when switching to Light or Dark mode.
- **Internationalization**: English (default) and Brazilian Portuguese (`pt_BR`).

## Requirements

- Linux Mint / Cinnamon **6.0 – 6.8**
- `gettext` (`msgfmt`) for compiling optional translations

## Installation

### From source (Development / Local symlink)

```bash
git clone https://github.com/phenrique-coder/DayNight-Theme-Sync-Cinnamon.git
cd DayNight-Theme-Sync-Cinnamon
chmod +x install.sh
./install.sh
```

Then open **System Settings → Applets**, search for **DayNight Theme Sync**, and add it to your panel.

### Uninstall

```bash
./install.sh --uninstall
```

### Build a release `.zip`

```bash
chmod +x package.sh
./package.sh
```

The validated archive will be generated in `dist/daynight-theme-sync@phenrique-coder-v<version>.zip`.

## Contributing & Security

- Contributions, bug reports, and translations are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md).
- To report a security vulnerability, see [SECURITY.md](SECURITY.md).
- Release history is tracked in [CHANGELOG.md](CHANGELOG.md).

## License

This project is licensed under the **GNU General Public License v3.0** — see the [LICENSE](LICENSE) file for details.
