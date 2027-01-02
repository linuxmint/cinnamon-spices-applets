# Tray Overflow

A system tray with the Windows-style **^ overflow**: choose per app which tray icons stay in the panel and which are tucked away in a popup.

## Features

- **Panel or popup, per app.** Hidden icons work as usual in the popup: left/right click, scrolling, and the app's menu opens while the popup stays open.
- **Show in panel when its icon changes:** a hidden app moves into the panel when its icon changes (unread badge, updates available …) and goes back once it looks normal again. Mint Update is pre-configured.
- **Stable across restarts,** also for Electron and Flatpak apps: icons are recognised by the program behind them.
- **No flicker at login:** an icon only appears once it's clear which app it belongs to.
- **Panel button:** arrow, three dots, grid or a custom icon, optionally with the number of hidden icons. Can open on hover and close when the mouse leaves.
- **Optional Windows 11 mode:** new tray icons go into the overflow automatically.

## Setup

Tray Overflow **replaces the XApp Status Applet** (Cinnamon's standard tray):

1. Right-click the panel → **Applets**.
2. Remove **XApp Status Applet** from the panel.
3. Add **Tray Overflow** and, in panel edit mode, drag it to where your tray was.

Old-style tray icons (XEmbed: some Wine and very old apps) are not handled by Tray Overflow; they keep appearing in the separate **System Tray** applet.

## Usage

- Click **^** to see hidden icons.
- Open **Icons shown in the panel** (in the popup, or right-click the ^) and set each app to **Panel** or **Hidden**.
- For a hidden app, switch on **Show in panel when its icon changes** while its icon looks normal (e.g. no unread messages). While it's in the panel because of a change, **This look is normal** or **Ignore this look** teach it more looks; **Re-learn** starts over.
- **Ctrl + right-click** on any tray icon opens Tray Overflow's own menu.

## Troubleshooting

Turn on **Write details to the log** in the settings, then open Looking Glass (**Alt+F2**, `lg`, Enter) → **Log** and look for lines starting with `Tray Overflow:`.

## Credits

Written with the help of Claude (Anthropic). The panel part (icon display, click and scroll forwarding, recording indicator) is based on Linux Mint's XApp Status applet.
